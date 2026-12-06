import { createClient } from 'npm:@supabase/supabase-js@2';
import { SignJWT, jwtVerify } from 'npm:jose@5';
import bcrypt from 'npm:bcryptjs@2.4.3';
const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const db = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });
const secret = new TextEncoder().encode(serviceKey);
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type', 'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const fail = (message: string, status = 400) => json({ error: message }, status);
const readBody = async (req: Request) => { try { return await req.json(); } catch { return {}; } };
const route = (req: Request) => new URL(req.url).pathname.replace(/^.*\/(?:functions\/v1\/)?api(?=\/|$)/, '') || '/';
const publicApiUrl = (req: Request) => {
  const url = new URL(req.url);
  return `https://${url.host}/functions/v1/api`;
};
const mediaType = (mime: string | null | undefined) => String(mime || '').toLowerCase().startsWith('video/') ? 'video' : 'image';
const mediaExtension = (mime: string) => mime === 'video/quicktime' ? 'mov' : mime === 'video/3gpp' ? '3gp' : mime.split('/')[1] || 'bin';
const publicViewerUrl = (token: string) =>
  `https://eklavya-yadav-1711.github.io/RESQURA/?token=${encodeURIComponent(token)}`;
const issue = (id: number) => new SignJWT({ userId: id }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('30d').sign(secret);
const authUser = async (req: Request) => { const raw = req.headers.get('authorization')?.replace(/^Bearer\s+/i, ''); if (!raw) return null; try { const { payload } = await jwtVerify(raw, secret); return Number(payload.userId) || null; } catch { return null; } };
const requireUser = async (req: Request) => { const id = await authUser(req); if (!id) throw Object.assign(new Error('Invalid or expired token'), { status: 401 }); return id; };
const sosParticipant = async (sosId: number, uid: number) => {
  const { data: sos, error } = await db.from('sos_sessions').select('id,victim_id,status').eq('id', sosId).maybeSingle();
  if (error) throw error;
  if (!sos || sos.status !== 'active') return null;
  if (Number(sos.victim_id) === uid) return sos;
  const { data: responder, error: responderError } = await db.from('sos_responders')
    .select('id').eq('sos_id', sosId).eq('responder_id', uid).in('status', ['alerted', 'responding', 'arrived']).maybeSingle();
  if (responderError) throw responderError;
  return responder ? sos : null;
};
const distanceKm = (aLat: number, aLon: number, bLat: number, bLon: number) => {
  const rad = Math.PI / 180;
  const dLat = (bLat - aLat) * rad, dLon = (bLon - aLon) * rad;
  const h = Math.min(1, Math.max(0,
    Math.sin(dLat / 2) ** 2
    + Math.cos(aLat * rad) * Math.cos(bLat * rad) * Math.sin(dLon / 2) ** 2
  ));
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
};
const SOS_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const NEARBY_LOCATION_MAX_AGE_MS = 15 * 60 * 1000;
const ONLINE_MAX_AGE_MS = 2 * 60 * 1000;
const normalizePhone = (value: unknown) => String(value || '').replace(/\D/g, '');
const emergencyContactRecipients = async (userId: number) => {
  const { data: contacts = [], error: contactsError } = await db.from('emergency_contacts')
    .select('phone').eq('user_id', userId);
  if (contactsError) throw contactsError;
  const phones = [...new Set(contacts.map((contact: any) => normalizePhone(contact.phone))
    .filter((phone: string) => phone.length >= 8 && phone.length <= 15))];
  if (!phones.length) return [];
  const { data: users = [], error: usersError } = await db.from('users')
    .select('id,name,push_token,emergency_phone')
    .in('emergency_phone', phones).neq('id', userId);
  if (usersError) throw usersError;
  return users;
};
const sendExpoPushNotifications = async (messages: unknown[]) => {
  if (!messages.length) return { requested: 0, accepted: 0, failed: 0 };
  try {
    const response = await fetch('https://exp.host/--/api/v2/push/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(messages),
      signal: AbortSignal.timeout(5000),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(`Expo push returned HTTP ${response.status}`);
    const tickets = Array.isArray(result?.data) ? result.data : [];
    const accepted = tickets.filter((ticket: any) => ticket?.status === 'ok').length;
    const failed = messages.length - accepted;
    if (failed) console.error(`Expo accepted ${accepted}/${messages.length} emergency push notifications`);
    return { requested: messages.length, accepted, failed };
  } catch (error) {
    console.error('Expo emergency push request failed:', error);
    return { requested: messages.length, accepted: 0, failed: messages.length };
  }
};
const sosPushMessage = (to: string, victimName: string, message: string, data: Record<string, unknown>) => {
  const summary = String(message || 'Someone nearby needs help').trim();
  const preview = summary.length > 100 ? `${summary.slice(0, 97)}…` : summary;
  return {
    to,
    title: `SOS ALERT · ${victimName} needs help`,
    body: `${preview} · Tap to respond in RESQURA.`,
    sound: 'default',
    priority: 'high',
    channelId: 'sos-alerts',
    data: { type: 'sos_alert', ...data },
  };
};
const expireStaleSOS = async () => {
  const cutoff = new Date(Date.now() - SOS_MAX_AGE_MS).toISOString();
  const { error } = await db.from('sos_sessions')
    .update({ status: 'ended', ended_at: new Date().toISOString() })
    .eq('status', 'active')
    .lte('started_at', cutoff);
  if (error) throw error;
};
const signedImageUrl = async (path: string | null | undefined) => {
  if (!path) return null;
  const { data, error } = await db.storage.from('sos-media').createSignedUrl(path, 3600);
  if (error) throw error;
  return data?.signedUrl || null;
};
const trackingPage = (apiBase: string) => `<!doctype html><html><head>
<meta name="viewport" content="width=device-width,initial-scale=1"><title>RESQORA live emergency</title>
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css">
<style>body{margin:0;background:#0a1628;color:#f8fafc;font:16px system-ui,sans-serif}main{max-width:720px;margin:auto;padding:20px}h1{font-size:22px}#status{color:#cbd5e1;margin-bottom:14px}#map{height:60vh;min-height:320px;border-radius:14px;overflow:hidden}</style>
</head><body><main><h1>RESQORA emergency location</h1><div id="status">Loading live location...</div><div id="map"></div></main>
<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script><script>
const token=new URLSearchParams(location.search).get('token'),endpoint=${JSON.stringify(apiBase)}+'/t/'+encodeURIComponent(token)+'/data',map=L.map('map').setView([20,0],2);L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{attribution:'&copy; OpenStreetMap contributors'}).addTo(map);let victim,responders=[];
async function update(){try{const r=await fetch(endpoint,{cache:'no-store'});if(!r.ok)throw Error();const d=await r.json();document.getElementById('status').textContent=(d.victimName||'Someone')+' needs help. '+(d.message||'');if(victim)map.removeLayer(victim);responders.forEach(x=>map.removeLayer(x));responders=[];if(Number.isFinite(d.lat)&&Number.isFinite(d.lon)){victim=L.circleMarker([d.lat,d.lon],{radius:9,color:'#ef4444',fillOpacity:.9}).addTo(map).bindPopup('Emergency location');const points=[[d.lat,d.lon]];(d.responders||[]).forEach(x=>{if(Number.isFinite(x.lat)&&Number.isFinite(x.lon)){const m=L.circleMarker([x.lat,x.lon],{radius:8,color:'#22c55e',fillOpacity:.9}).addTo(map).bindPopup(x.name||'Responder');responders.push(m);points.push([x.lat,x.lon])}});map.fitBounds(points,{padding:[30,30],maxZoom:15})}if(d.status!=='active')document.getElementById('status').textContent='This emergency has ended.'}catch(e){document.getElementById('status').textContent='This tracking link is unavailable.'}}update();setInterval(update,10000);
</script></body></html>`;
const viewerPath = 'viewer.html';
const ensureViewer = async (apiBase: string) => {
  const bucket = await db.storage.createBucket('sos-public', { public: true });
  if (bucket.error && !/already exists/i.test(bucket.error.message || '')) throw bucket.error;
  const upload = await db.storage.from('sos-public').upload(viewerPath, trackingPage(apiBase), {
    contentType: 'text/html; charset=utf-8',
    cacheControl: '60',
    upsert: true,
  });
  if (upload.error) throw upload.error;
  const metadata = await db.storage.from('sos-public').update(viewerPath, trackingPage(apiBase), {
    contentType: 'text/html; charset=utf-8',
    cacheControl: '60',
    upsert: true,
  });
  if (metadata.error) throw metadata.error;
  return `${supabaseUrl}/storage/v1/object/public/sos-public/${viewerPath}`;
};
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
  const p = route(req);
  try {
    const input = req.method === 'GET' ? Object.fromEntries(new URL(req.url).searchParams) : await readBody(req);
    if (p === '/config' || p.endsWith('/config')) return json({ defaultMessage: 'I am here. Please come and help me.', defaultRangeKm: 2, maxRangeKm: 10, maxMessageLength: 300, maxImageBytes: 5242880, maxVideoBytes: 20971520, maxVideoSeconds: 30, imageEnabled: true, videoEnabled: true, hotlines: { police: '112', ambulance: '108' } });
    const trackingMatch = p.match(/^\/t\/([^/]+)(\/data)?$/);
    if (trackingMatch) {
      const token = trackingMatch[1];
      const { data: tracked } = await db.from('sos_sessions')
        .select('id,status,victim_lat,victim_lon,message,image_url,image_mime_type,started_at,users!sos_sessions_victim_id_fkey(name),sos_responders(id,status,responder_id,users!sos_responders_responder_id_fkey(id,name,latitude,longitude))')
        .eq('share_token', token).maybeSingle();
      if (!tracked) return trackingMatch[2]
        ? fail('Unknown tracking link', 404)
        : new Response('This tracking link is not valid.', { status: 404, headers: { ...cors, 'Content-Type': 'text/plain' } });
      if (!trackingMatch[2]) {
        const viewerUrl = await ensureViewer(publicApiUrl(req));
        return new Response(null, {
          status: 302,
          headers: { ...cors, Location: `${viewerUrl}?token=${encodeURIComponent(token)}`, 'Cache-Control': 'no-store' },
        });
      }
      const { data: publicMessages = [], error: publicMessagesError } = await db.from('sos_messages')
        .select('id,sender_id,body,created_at')
        .eq('sos_id', tracked.id)
        .order('created_at', { ascending: true })
        .limit(100);
      if (publicMessagesError) throw publicMessagesError;
      const publicSenderIds = [...new Set(publicMessages.map((message: any) => message.sender_id))];
      const { data: publicSenders = [], error: publicSendersError } = publicSenderIds.length
        ? await db.from('users').select('id,name').in('id', publicSenderIds)
        : { data: [], error: null };
      if (publicSendersError) throw publicSendersError;
      const publicNames = new Map(publicSenders.map((sender: any) => [sender.id, sender.name]));
      return json({
        status: tracked.status,
        victimName: (tracked.users as any)?.name || 'Someone',
        message: tracked.message,
        lat: Number(tracked.victim_lat),
        lon: Number(tracked.victim_lon),
        startedAt: tracked.started_at,
        alerted: (tracked.sos_responders || []).length,
        imageUrl: await signedImageUrl(tracked.image_url),
        mediaType: mediaType(tracked.image_mime_type),
        messages: publicMessages.map((message: any) => ({
          id: message.id,
          senderName: publicNames.get(message.sender_id) || 'Participant',
          body: message.body,
          createdAt: message.created_at,
        })),
        responders: (tracked.sos_responders || []).map((row: any) => ({
          id: row.users?.id || row.responder_id,
          name: row.users?.name || 'Responder',
          status: row.status,
          lat: Number(row.users?.latitude),
          lon: Number(row.users?.longitude),
          distance: Number.isFinite(Number(row.users?.latitude))
            && Number.isFinite(Number(row.users?.longitude))
            ? distanceKm(
              Number(tracked.victim_lat),
              Number(tracked.victim_lon),
              Number(row.users.latitude),
              Number(row.users.longitude)
            )
            : null,
        })),
      });
    }
    if (p === '/auth/register' && req.method === 'POST') {
      const name = String(input.name || '').trim(), phone = String(input.phone || '').trim(), password = String(input.password || '');
      if (!name || !phone || password.length < 4) return fail('Name, phone and password required');
      const { data: exists } = await db.from('users').select('id').eq('phone', phone).maybeSingle();
      if (exists) return fail('Phone number already registered', 409);
      const { data, error } = await db.from('users').insert({ name, phone, password: await bcrypt.hash(password, 12) }).select('id,name,phone').single();
      if (error) throw error;
      return json({ success: true, token: await issue(data.id), user: data });
    }
    if (p === '/auth/login' && req.method === 'POST') {
      const phone = String(input.phone || '').trim(), password = String(input.password || '');
      const { data } = await db.from('users').select('*').eq('phone', phone).maybeSingle();
      if (!data || !await bcrypt.compare(password, data.password)) return fail('Invalid phone or password', 401);
      return json({ success: true, token: await issue(data.id), user: { id: data.id, name: data.name, phone: data.phone } });
    }
    if (p === '/auth/password' && req.method === 'POST') {
      const accessToken = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '');
      if (!accessToken) return fail('Reset session required', 401);
      const { data: authData, error: authError } = await db.auth.getUser(accessToken);
      if (authError || !authData.user?.email) return fail('Reset session expired', 401);
      const password = String(input.password || '');
      if (password.length < 6) return fail('Password must be at least 6 characters');
      const { error } = await db.from('users')
        .update({ password: await bcrypt.hash(password, 12) })
        .eq('phone', authData.user.email);
      if (error) throw error;
      return json({ success: true });
    }
    const uid = await requireUser(req);
    if (p === '/user/me') { const { data, error } = await db.from('users').select('id,name,phone,emergency_phone,latitude,longitude,is_online').eq('id', uid).single(); if (error) throw error; return json({ user: data }); }
    if (p === '/user/emergency-phone' && req.method === 'GET') {
      const { data, error } = await db.from('users').select('emergency_phone').eq('id', uid).single();
      if (error) throw error;
      return json({ emergencyPhone: data.emergency_phone || '' });
    }
    if (p === '/user/emergency-phone' && req.method === 'POST') {
      const rawPhone = String(input.phone || '').trim();
      const phone = normalizePhone(rawPhone);
      if (rawPhone && (!/^[+()\d\s.-]+$/.test(rawPhone) || phone.length < 8 || phone.length > 15)) {
        return fail('Enter a valid phone number with its country code (8 to 15 digits)');
      }
      const { error } = await db.from('users').update({ emergency_phone: phone || null }).eq('id', uid);
      if (error) throw error;
      return json({ success: true, emergencyPhone: phone });
    }
    if (p === '/user/location' && req.method === 'POST') {
      const lat = Number(input.lat), lon = Number(input.lon);
      if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lon) || lon < -180 || lon > 180) {
        return fail('Valid location required');
      }
      const { error } = await db.from('users')
        .update({
          latitude: lat, longitude: lon, location_updated_at: new Date().toISOString(),
          is_online: true, last_seen: new Date().toISOString(),
        })
        .eq('id', uid);
      if (error) throw error;
      return json({ success: true });
    }
    if (p === '/user/heartbeat' && req.method === 'POST') {
      const { error } = await db.from('users')
        .update({ is_online: true, last_seen: new Date().toISOString() })
        .eq('id', uid);
      if (error) throw error;
      return json({ success: true });
    }
    if (p === '/contacts' && req.method === 'GET') { const { data = [] } = await db.from('emergency_contacts').select('*').eq('user_id', uid).order('created_at'); return json({ contacts: data, max: 5 }); }
    if (p === '/contacts' && req.method === 'POST') {
      const { data, error } = await db.from('emergency_contacts')
        .insert({ user_id: uid, name: String(input.name || '').trim(), phone: String(input.phone || '').trim() })
        .select().single();
      if (error) throw error;
      const { data: contacts = [] } = await db.from('emergency_contacts')
        .select('*').eq('user_id', uid).order('created_at');
      return json({ success: true, contact: data, contacts, max: 5 });
    }
    if (/^\/contacts\/\d+$/.test(p) && req.method === 'DELETE') {
      await db.from('emergency_contacts').delete().eq('id', Number(p.split('/').pop())).eq('user_id', uid);
      const { data: contacts = [] } = await db.from('emergency_contacts')
        .select('*').eq('user_id', uid).order('created_at');
      return json({ success: true, contacts, max: 5 });
    }
    if (p === '/stats') {
      const { data: me, error: meError } = await db.from('users')
        .select('latitude,longitude,last_seen,location_updated_at').eq('id', uid).maybeSingle();
      if (meError) throw meError;
      let othersOnline = 0;
      if (me && me.latitude != null && me.longitude != null
        && Number.isFinite(Number(me.latitude)) && Number.isFinite(Number(me.longitude))
        && Date.now() - new Date(me.location_updated_at).getTime() <= NEARBY_LOCATION_MAX_AGE_MS) {
        const { data: users = [], error: usersError } = await db.from('users')
          .select('id,latitude,longitude,last_seen,is_online')
          .eq('is_online', true)
          .gte('last_seen', new Date(Date.now() - ONLINE_MAX_AGE_MS).toISOString())
          .gte('location_updated_at', new Date(Date.now() - NEARBY_LOCATION_MAX_AGE_MS).toISOString())
          .not('latitude', 'is', null)
          .not('longitude', 'is', null)
          .neq('id', uid);
        if (usersError) throw usersError;
        othersOnline = users.filter((person: any) =>
          distanceKm(
            Number(me.latitude), Number(me.longitude),
            Number(person.latitude), Number(person.longitude)
          ) <= 2
        ).length;
      }
      const { count: active, error: activeError } = await db.from('sos_sessions')
        .select('*', { count: 'exact', head: true })
        .eq('status', 'active')
        .gte('started_at', new Date(Date.now() - SOS_MAX_AGE_MS).toISOString());
      if (activeError) throw activeError;
      return json({ onlineCount: othersOnline, othersOnline, activeSOS: active || 0 });
    }
    if (p === '/sos/trigger' && req.method === 'POST') {
      await expireStaleSOS();
      const lat = Number(input.lat), lon = Number(input.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return fail('Valid location required');
      const { data: old, error: oldError } = await db.from('sos_sessions')
        .select('id')
        .eq('victim_id', uid)
        .eq('status', 'active')
        .gte('started_at', new Date(Date.now() - SOS_MAX_AGE_MS).toISOString())
        .order('started_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (oldError) throw oldError;
      if (old) return fail('You already have an active SOS');
      const shareToken = crypto.randomUUID().replaceAll('-', '');
      const { data, error } = await db.from('sos_sessions').insert({ victim_id: uid, victim_lat: lat, victim_lon: lon, message: String(input.message || 'I am here. Please come and help me.').slice(0, 300), range_km: Math.min(10, Math.max(.1, Number(input.range) || 2)), status: 'active', share_token: shareToken }).select().single();
      if (error) throw error;
      const image = input.image;
      if (image?.dataUri) {
        const match = /^data:([^;]+);base64,(.+)$/s.exec(image.dataUri);
        if (!match || !['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'image/gif', 'video/mp4', 'video/quicktime', 'video/3gpp'].includes(match[1].toLowerCase())) return fail('Unsupported media type');
        const bytes = Uint8Array.from(atob(match[2]), c => c.charCodeAt(0));
        const maxBytes = match[1].toLowerCase().startsWith('video/') ? 20 * 1024 * 1024 : 5 * 1024 * 1024;
        if (bytes.byteLength > maxBytes) return fail(match[1].toLowerCase().startsWith('video/') ? 'Video must be 20 MB or smaller' : 'Image must be 5 MB or smaller');
        const key = `sos/${crypto.randomUUID()}.${mediaExtension(match[1].toLowerCase())}`;
        const upload = await db.storage.from('sos-media').upload(key, bytes, { contentType: match[1], upsert: false });
        if (upload.error) throw upload.error;
        await db.from('sos_sessions').update({ image_url: key, image_mime_type: match[1], image_name: String(image.fileName || key) }).eq('id', data.id).eq('victim_id', uid);
        data.image_url = key; data.image_mime_type = match[1]; data.image_name = String(image.fileName || key);
      }
      // Persist responders so foreground catch-up works even if Realtime or push is unavailable.
      const { data: candidates, error: candidateError } = await db.from('users')
        .select('id,name,latitude,longitude,push_token')
        .gte('location_updated_at', new Date(Date.now() - NEARBY_LOCATION_MAX_AGE_MS).toISOString())
        .neq('id', uid).not('latitude', 'is', null).not('longitude', 'is', null);
      if (candidateError) throw candidateError;
      const range = Number(data.range_km);
      const targets = (candidates || []).filter((user: any) =>
        Number.isFinite(Number(user.latitude)) && Number.isFinite(Number(user.longitude)) &&
        distanceKm(lat, lon, Number(user.latitude), Number(user.longitude)) <= range
      );
      const contactTargets = await emergencyContactRecipients(uid);
      const targetMap = new Map<number, any>();
      targets.forEach((user: any) => targetMap.set(Number(user.id), { ...user, alert_reason: 'nearby' }));
      contactTargets.forEach((user: any) => targetMap.set(Number(user.id), { ...user, alert_reason: 'emergency_contact' }));
      const allTargets = [...targetMap.values()];
      let pushDelivery = { requested: 0, accepted: 0, failed: 0 };
      if (allTargets.length) {
        const { error: responderError } = await db.from('sos_responders').upsert(
          allTargets.map((user: any) => ({
            sos_id: data.id,
            responder_id: user.id,
            status: 'alerted',
            alert_reason: user.alert_reason,
          })),
          { onConflict: 'sos_id,responder_id', ignoreDuplicates: true }
        );
        if (responderError) throw responderError;

        const { data: victim } = await db.from('users').select('name').eq('id', uid).maybeSingle();
        const victimName = victim?.name || 'Someone nearby';
        const messages = allTargets.filter((user: any) => typeof user.push_token === 'string' && /^Expo(nent)?PushToken\[.+\]$/.test(user.push_token))
          .map((user: any) => sosPushMessage(user.push_token, victimName, data.message, {
            sosId: data.id, victimName, location: { lat, lon }, range,
          }));
        pushDelivery = await sendExpoPushNotifications(messages);
      }
      return json({
        success: true,
        sosId: data.id,
        sos: data,
        shareUrl: publicViewerUrl(shareToken),
        alerted: allTargets.length,
        nearbyAlerted: targets.length,
        emergencyContactsAlerted: contactTargets.length,
        pushDelivery,
      });
    }
    if (p === '/sos/relay' && req.method === 'POST') {
      const packet = input.packet;
      if (!packet || packet.protocolVersion !== 1 || packet.packetType !== 'SOS') return fail('Invalid offline SOS packet');
      const relayEventId = String(packet.sosId || '');
      const lat = Number(packet.originalLatitude), lon = Number(packet.originalLongitude);
      if (!/^[a-zA-Z0-9_-]{8,100}$/.test(relayEventId)) return fail('Invalid offline SOS ID');
      if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lon) || lon < -180 || lon > 180) return fail('Invalid original location');
      if (packet.hopCount !== 0 || typeof packet.message !== 'string' || packet.message.length > 300) return fail('Unsupported or malformed offline SOS');
      const originUserId = Number(packet.originUserId);
      if (!Number.isInteger(originUserId) || originUserId <= 0) return fail('Offline SOS has no authenticated origin user');
      const { data: origin, error: originError } = await db.from('users').select('id,name').eq('id', originUserId).maybeSingle();
      if (originError) throw originError;
      if (!origin) return fail('Original sender is not recognized', 403);
      const { data: existing, error: existingError } = await db.from('sos_sessions').select('id,status').eq('relay_event_id', relayEventId).maybeSingle();
      if (existingError) throw existingError;
      if (existing) return json({ success: true, duplicate: true, sosId: existing.id, status: existing.status });
      const { data: sos, error: sosError } = await db.from('sos_sessions').insert({
        victim_id: originUserId,
        origin_user_id: originUserId,
        origin_device_id: String(packet.originDeviceId).slice(0, 120),
        origin_sender_name: String(packet.originSenderName || origin.name || '').slice(0, 80),
        gateway_user_id: uid,
        relay_event_id: relayEventId,
        original_location_captured_at: packet.locationCapturedAt,
        victim_lat: lat,
        victim_lon: lon,
        message: packet.message.trim().slice(0, 300),
        range_km: 2,
        status: 'active',
        share_token: crypto.randomUUID().replaceAll('-', ''),
      }).select().single();
      if (sosError) {
        if (sosError.code === '23505') {
          const { data: duplicate, error: duplicateError } = await db.from('sos_sessions')
            .select('id,status').eq('relay_event_id', relayEventId).maybeSingle();
          if (duplicateError) throw duplicateError;
          if (duplicate) return json({ success: true, duplicate: true, sosId: duplicate.id, status: duplicate.status });
        }
        throw sosError;
      }
      const { data: candidates, error: candidateError } = await db.from('users')
        .select('id,latitude,longitude,push_token')
        .gte('location_updated_at', new Date(Date.now() - NEARBY_LOCATION_MAX_AGE_MS).toISOString())
        .neq('id', originUserId).not('latitude', 'is', null).not('longitude', 'is', null);
      if (candidateError) throw candidateError;
      const targets = (candidates || []).filter((candidate: any) =>
        distanceKm(lat, lon, Number(candidate.latitude), Number(candidate.longitude)) <= 2
      );
      const contactTargets = await emergencyContactRecipients(originUserId);
      const targetMap = new Map<number, any>();
      targets.forEach((candidate: any) => targetMap.set(Number(candidate.id), { ...candidate, alert_reason: 'nearby' }));
      contactTargets.forEach((candidate: any) => targetMap.set(Number(candidate.id), { ...candidate, alert_reason: 'emergency_contact' }));
      const allTargets = [...targetMap.values()];
      let pushDelivery = { requested: 0, accepted: 0, failed: 0 };
      if (allTargets.length) {
        const { error: responderError } = await db.from('sos_responders').upsert(
          allTargets.map((candidate: any) => ({
            sos_id: sos.id,
            responder_id: candidate.id,
            status: 'alerted',
            alert_reason: candidate.alert_reason,
          })),
          { onConflict: 'sos_id,responder_id', ignoreDuplicates: true }
        );
        if (responderError) throw responderError;
        const messages = allTargets.filter((candidate: any) => typeof candidate.push_token === 'string' && /^Expo(nent)?PushToken\[.+\]$/.test(candidate.push_token))
          .map((candidate: any) => sosPushMessage(
            candidate.push_token,
            origin.name || 'Someone nearby',
            sos.message,
            { sosId: sos.id, victimName: origin.name || 'Someone nearby', location: { lat, lon }, range: 2 }
          ));
        pushDelivery = await sendExpoPushNotifications(messages);
      }
      return json({
        success: true,
        duplicate: false,
        sosId: sos.id,
        alerted: allTargets.length,
        nearbyAlerted: targets.length,
        emergencyContactsAlerted: contactTargets.length,
        pushDelivery,
        gatewayUserId: uid,
        originUserId,
      });
    }
    if (p === '/sos/mine/clear' && req.method === 'POST') {
      const { data: cleared, error } = await db.from('sos_sessions')
        .update({ status: 'ended', ended_at: new Date().toISOString() })
        .eq('victim_id', uid)
        .eq('status', 'active')
        .select('id');
      if (error) throw error;
      return json({
        success: true,
        cleared: cleared?.length || 0,
        sosIds: (cleared || []).map((sos: any) => sos.id),
      });
    }
    if (p === '/sos/active') {
      const { data: sessions, error } = await db.from('sos_sessions')
        .select('*,sos_responders(id,responder_id,status,users!sos_responders_responder_id_fkey(id,name,latitude,longitude))')
        .eq('victim_id', uid).eq('status', 'active')
        .gte('started_at', new Date(Date.now() - SOS_MAX_AGE_MS).toISOString())
        .order('started_at', { ascending: false })
        .order('id', { ascending: false });
      if (error) throw error;
      const data = sessions?.[0] || null;
      if (data && !data.share_token) {
        data.share_token = crypto.randomUUID().replaceAll('-', '');
        const { error } = await db.from('sos_sessions').update({ share_token: data.share_token }).eq('id', data.id);
        if (error) throw error;
      }
      const { data: contacts = [], error: contactsError } = await db.from('emergency_contacts')
        .select('*').eq('user_id', uid).order('created_at');
      if (contactsError) throw contactsError;
      const imageUrl = await signedImageUrl(data?.image_url);
      const responders = (data?.sos_responders || []).map((row: any) => ({
        id: row.users?.id || row.responder_id,
        name: row.users?.name || 'Responder',
        status: row.status,
        latitude: row.users?.latitude ?? null,
        longitude: row.users?.longitude ?? null,
        distance: data
          && Number.isFinite(Number(data.victim_lat))
          && Number.isFinite(Number(data.victim_lon))
          && Number.isFinite(Number(row.users?.latitude))
          && Number.isFinite(Number(row.users?.longitude))
          ? distanceKm(
            Number(data.victim_lat),
            Number(data.victim_lon),
            Number(row.users.latitude),
            Number(row.users.longitude)
          )
          : null,
      }));
      return json({
        active: !!data,
        activeSOSCount: sessions?.length || 0,
        sos: data ? { ...data, imageUrl, mediaType: mediaType(data.image_mime_type) } : data,
        shareUrl: data?.share_token ? publicViewerUrl(data.share_token) : null,
        contacts,
        responders,
      });
    }
    if (p === '/sos/incoming') {
      const { data: me, error: meError } = await db.from('users')
        .select('latitude,longitude,last_seen,location_updated_at').eq('id', uid).maybeSingle();
      if (meError) throw meError;
      const hasFreshLocation = Boolean(me
        && me.latitude != null && me.longitude != null
        && Number.isFinite(Number(me.latitude)) && Number.isFinite(Number(me.longitude))
        && Date.now() - new Date(me.location_updated_at).getTime() <= NEARBY_LOCATION_MAX_AGE_MS);

      const { data: activeSOS = [], error: activeError } = await db.from('sos_sessions')
        .select('id,victim_id,victim_lat,victim_lon,message,image_url,image_mime_type,range_km,status,started_at,users!sos_sessions_victim_id_fkey(id,name)')
        .eq('status', 'active')
        .gte('started_at', new Date(Date.now() - SOS_MAX_AGE_MS).toISOString());
      if (activeError) throw activeError;

      const nearby = hasFreshLocation ? activeSOS.filter((sos: any) =>
        sos.victim_id !== uid
        && distanceKm(Number(sos.victim_lat), Number(sos.victim_lon), Number(me.latitude), Number(me.longitude))
          <= Number(sos.range_km)
      ) : [];

      if (nearby.length) {
        const { error: responderError } = await db.from('sos_responders').upsert(
          nearby.map((sos: any) => ({
            sos_id: sos.id,
            responder_id: uid,
            status: 'alerted',
            alert_reason: 'nearby',
          })),
          { onConflict: 'sos_id,responder_id', ignoreDuplicates: true }
        );
        if (responderError) throw responderError;
      }

      const { data: rows = [], error } = await db.from('sos_responders')
        .select('status,alert_reason,sos_sessions!inner(id,victim_id,victim_lat,victim_lon,message,image_url,image_mime_type,range_km,status,started_at,users!sos_sessions_victim_id_fkey(id,name))')
        .eq('responder_id', uid).eq('status', 'alerted');
      if (error) throw error;
      const alerts = await Promise.all(rows.filter((row: any) =>
        row.sos_sessions?.status === 'active'
        && Date.now() - new Date(row.sos_sessions.started_at).getTime() < SOS_MAX_AGE_MS
        && (row.alert_reason === 'emergency_contact'
          || (hasFreshLocation && distanceKm(
            Number(row.sos_sessions.victim_lat), Number(row.sos_sessions.victim_lon),
            Number(me.latitude), Number(me.longitude)
          ) <= Number(row.sos_sessions.range_km)))
      ).map(async (row: any) => {
        const sos = row.sos_sessions, victim = sos.users;
        const location = { lat: Number(sos.victim_lat), lon: Number(sos.victim_lon) };
        return {
          sosId: sos.id,
          startedAt: sos.started_at,
          victim: { id: victim?.id || sos.victim_id, name: victim?.name || 'Someone nearby' },
          message: sos.message,
          imageUrl: await signedImageUrl(sos.image_url),
          mediaType: mediaType(sos.image_mime_type),
          location,
          distance: hasFreshLocation
            ? distanceKm(location.lat, location.lon, Number(me.latitude), Number(me.longitude))
            : null,
          range: Number(sos.range_km),
          responderStatus: row.status,
        };
      }));
      return json({ alerts });
    }
    if (/^\/sos\/\d+$/.test(p)) {
      await expireStaleSOS();
      const { data, error } = await db.from('sos_sessions').select('*,sos_responders(*)').eq('id', Number(p.split('/').pop())).single();
      if (error) throw error;
      return json({ sos: data ? { ...data, imageUrl: await signedImageUrl(data.image_url), mediaType: mediaType(data.image_mime_type) } : data });
    }
    if (/^\/sos\/\d+\/(respond|withdraw|arrived|end)$/.test(p) && req.method === 'POST') {
      const [, , rawId, action] = p.split('/');
      const id = Number(rawId);
      if (action === 'end') {
        const { data, error } = await db.from('sos_sessions')
          .update({ status: 'ended', ended_at: new Date().toISOString() })
          .eq('id', id).eq('victim_id', uid).eq('status', 'active')
          .select('id').maybeSingle();
        if (error) throw error;
        if (!data) return fail('Active SOS not found', 404);
      } else {
        await expireStaleSOS();
        const { data: sos, error: sosError } = await db.from('sos_sessions')
          .select('id,status,started_at,victim_lat,victim_lon,range_km')
          .eq('id', id).maybeSingle();
        if (sosError) throw sosError;
        if (!sos || sos.status !== 'active'
          || Date.now() - new Date(sos.started_at).getTime() >= SOS_MAX_AGE_MS) {
          return fail('This SOS is no longer active', 409);
        }
        const { data: responder, error: responderError } = await db.from('sos_responders')
          .select('id,status,alert_reason').eq('sos_id', id).eq('responder_id', uid).maybeSingle();
        if (responderError) throw responderError;
        if (!responder) return fail('You are not listed as a responder for this SOS', 403);
        if (action === 'withdraw' && responder.status === 'withdrawn') return json({ success: true });
        if (action === 'respond' && responder.status !== 'alerted' && responder.status !== 'withdrawn') {
          return json({ success: true });
        }
        const { error } = await db.from('sos_responders')
          .update({
            status: action === 'respond' ? 'responding' : action === 'arrived' ? 'arrived' : 'withdrawn',
            responded_at: new Date().toISOString(),
          }).eq('id', responder.id);
        if (error) throw error;
      }
      return json({ success: true });
    }
    if (/^\/sos\/\d+\/messages$/.test(p)) {
      const sosId = Number(p.split('/')[2]);
      if (!Number.isInteger(sosId)) return fail('Invalid SOS');
      if (!await sosParticipant(sosId, uid)) return fail('You are not part of this SOS', 403);
      if (req.method === 'GET') {
        const { data: messages = [], error } = await db.from('sos_messages')
          .select('id,sos_id,sender_id,body,created_at')
          .eq('sos_id', sosId).order('created_at', { ascending: true }).limit(100);
        if (error) throw error;
        const senderIds = [...new Set(messages.map((message: any) => message.sender_id))];
        const { data: senders = [], error: senderError } = senderIds.length
          ? await db.from('users').select('id,name').in('id', senderIds)
          : { data: [], error: null };
        if (senderError) throw senderError;
        const names = new Map(senders.map((sender: any) => [sender.id, sender.name]));
        return json({ messages: messages.map((message: any) => ({
          id: message.id, sosId: message.sos_id, senderId: message.sender_id,
          senderName: names.get(message.sender_id) || 'Participant', body: message.body,
          createdAt: message.created_at,
        })) });
      }
      if (req.method === 'POST') {
        const body = String(input.body || '').trim();
        if (!body) return fail('Message cannot be empty');
        if (body.length > 500) return fail('Message must be 500 characters or less');
        const { data: message, error } = await db.from('sos_messages')
          .insert({ sos_id: sosId, sender_id: uid, body }).select('id,sos_id,sender_id,body,created_at').single();
        if (error) throw error;
        const { data: sender, error: senderError } = await db.from('users').select('name').eq('id', uid).maybeSingle();
        if (senderError) throw senderError;
        return json({ message: {
          id: message.id, sosId: message.sos_id, senderId: message.sender_id,
          senderName: sender?.name || 'Participant', body: message.body,
          createdAt: message.created_at,
        } });
      }
    }
    if (p === '/history') {
      const { data = [], error } = await db.from('sos_sessions')
        .select('*,sos_responders(id,responder_id,status,users!sos_responders_responder_id_fkey(id,name,latitude,longitude))')
        .eq('victim_id', uid)
        .order('started_at', { ascending: false })
        .limit(50);
      if (error) throw error;
      const history = await Promise.all(data.map(async (event: any) => ({
        ...event,
        imageUrl: await signedImageUrl(event.image_url),
        mediaType: mediaType(event.image_mime_type),
        responders: (event.sos_responders || []).map((row: any) => ({
          id: row.users?.id || row.responder_id,
          name: row.users?.name || 'Responder',
          status: row.status,
          latitude: row.users?.latitude ?? null,
          longitude: row.users?.longitude ?? null,
        })),
      })));
      return json({ history });
    }
    if (p === '/sos/received') {
      await expireStaleSOS();
      const { data: responderRows = [], error: responderError } = await db.from('sos_responders')
        .select('id,sos_id,status,alert_reason')
        .eq('responder_id', uid)
        .order('id', { ascending: false })
        .limit(50);
      if (responderError) throw responderError;

      const sosIds = responderRows.map((row: any) => row.sos_id);
      if (!sosIds.length) return json({ alerts: [] });

      const { data: sessions = [], error: sessionsError } = await db.from('sos_sessions')
        .select('id,victim_id,victim_lat,victim_lon,message,image_url,image_mime_type,range_km,status,started_at,ended_at,users!sos_sessions_victim_id_fkey(id,name)')
        .in('id', sosIds);
      if (sessionsError) throw sessionsError;

      const sessionsById = new Map(sessions.map((sos: any) => [Number(sos.id), sos]));
      const alerts = [];
      for (const row of responderRows) {
        const sos = sessionsById.get(Number(row.sos_id));
        if (!sos) continue;
        alerts.push({
          id: row.id,
          sosId: sos.id,
          status: sos.status,
          startedAt: sos.started_at,
          endedAt: sos.ended_at,
          active: sos.status === 'active'
            && Date.now() - new Date(sos.started_at).getTime() < SOS_MAX_AGE_MS,
          responderStatus: row.status,
          alertReason: row.alert_reason,
          victim: {
            id: sos.users?.id || sos.victim_id,
            name: sos.users?.name || 'Someone nearby',
          },
          message: sos.message,
          imageUrl: await signedImageUrl(sos.image_url),
          mediaType: mediaType(sos.image_mime_type),
          location: { lat: Number(sos.victim_lat), lon: Number(sos.victim_lon) },
          range: Number(sos.range_km),
        });
      }
      return json({ alerts });
    }
    if (p === '/timer' && req.method === 'GET') { const { data } = await db.from('safety_timers').select('*').eq('user_id', uid).eq('status', 'running').maybeSingle(); return json({ timer: data }); }
    if (p === '/timer/start' && req.method === 'POST') {
      const requestedSeconds = Number(input.seconds);
      const seconds = Number.isFinite(requestedSeconds)
        ? Math.min(86400, Math.max(1, Math.round(requestedSeconds)))
        : Math.min(86400, Math.max(60, (Number(input.minutes) || 10) * 60));
      const { data, error } = await db.from('safety_timers').insert({
        user_id: uid, note: String(input.note || ''),
        expires_at: new Date(Date.now() + seconds * 1000).toISOString(), status: 'running',
      }).select().single();
      if (error) throw error;
      return json({ timer: data });
    }
    if (p === '/timer/expire' && req.method === 'POST') {
      const { data: timer, error: timerError } = await db.from('safety_timers')
        .select('*').eq('user_id', uid).eq('status', 'running').lte('expires_at', new Date().toISOString()).maybeSingle();
      if (timerError) throw timerError;
      if (!timer) return json({ expired: false, timer: null });
      const { data: user, error: userError } = await db.from('users')
        .select('latitude,longitude').eq('id', uid).maybeSingle();
      if (userError) throw userError;
      if (!user || user.latitude == null || user.longitude == null
        || !Number.isFinite(Number(user.latitude)) || !Number.isFinite(Number(user.longitude))) {
        return fail('The safety timer has expired, but there is no valid saved location yet. Enable location and try again.');
      }
      const { data: updated, error: updateError } = await db.from('safety_timers')
        .update({ status: 'expired' }).eq('id', timer.id).eq('status', 'running').select().maybeSingle();
      if (updateError) throw updateError;
      if (!updated) return json({ expired: false, timer: null });
      const lat = Number(user.latitude), lon = Number(user.longitude);
      const { data: sos, error: sosError } = await db.from('sos_sessions').insert({
        victim_id: uid, victim_lat: lat, victim_lon: lon,
        message: timer.note || 'My safety timer expired. Please check on me.',
        range_km: 2, status: 'active', share_token: crypto.randomUUID().replaceAll('-', ''),
      }).select().single();
      if (sosError) throw sosError;
      const { data: candidates, error: candidateError } = await db.from('users')
        .select('id,name,latitude,longitude,push_token')
        .gte('location_updated_at', new Date(Date.now() - NEARBY_LOCATION_MAX_AGE_MS).toISOString())
        .neq('id', uid).not('latitude', 'is', null).not('longitude', 'is', null);
      if (candidateError) throw candidateError;
      const targets = (candidates || []).filter((candidate: any) =>
        distanceKm(lat, lon, Number(candidate.latitude), Number(candidate.longitude)) <= 2
      );
      const contactTargets = await emergencyContactRecipients(uid);
      const targetMap = new Map<number, any>();
      targets.forEach((candidate: any) => targetMap.set(Number(candidate.id), { ...candidate, alert_reason: 'nearby' }));
      contactTargets.forEach((candidate: any) => targetMap.set(Number(candidate.id), { ...candidate, alert_reason: 'emergency_contact' }));
      const allTargets = [...targetMap.values()];
      let pushDelivery = { requested: 0, accepted: 0, failed: 0 };
      if (allTargets.length) {
        const { error: responderError } = await db.from('sos_responders').upsert(
          allTargets.map((candidate: any) => ({
            sos_id: sos.id,
            responder_id: candidate.id,
            status: 'alerted',
            alert_reason: candidate.alert_reason,
          })),
          { onConflict: 'sos_id,responder_id', ignoreDuplicates: true }
        );
        if (responderError) throw responderError;
        const messages = allTargets
          .filter((candidate: any) => typeof candidate.push_token === 'string' && /^Expo(nent)?PushToken\[.+\]$/.test(candidate.push_token))
          .map((candidate: any) => sosPushMessage(
            candidate.push_token,
            'Someone nearby',
            sos.message,
            { sosId: sos.id, victimName: 'Someone nearby', location: { lat, lon }, range: 2 }
          ));
        pushDelivery = await sendExpoPushNotifications(messages);
      }
      return json({
        expired: true,
        timer: null,
        sosId: sos.id,
        alerted: allTargets.length,
        nearbyAlerted: targets.length,
        emergencyContactsAlerted: contactTargets.length,
        pushDelivery,
      });
    }
    if ((p === '/timer/checkin' || p === '/timer/cancel') && req.method === 'POST') { await db.from('safety_timers').update({ status: p.endsWith('cancel') ? 'cancelled' : 'checked_in' }).eq('user_id', uid).eq('status', 'running'); return json({ success: true }); }
    if (p === '/user/push-token' && req.method === 'POST') {
      const token = String(input.token || '').slice(0, 300);
      if (!/^Expo(nent)?PushToken\[.+\]$/.test(token)) return fail('Valid Expo push token required');
      const { error } = await db.from('users').update({ push_token: token }).eq('id', uid);
      if (error) throw error;
      return json({ success: true });
    }
    if (p === '/profile/stats') { const { count } = await db.from('sos_sessions').select('*', { count: 'exact', head: true }).eq('victim_id', uid); return json({ totalSOS: count || 0 }); }
    if (p === '/nearby') {
      const lat = Number(input.lat), lon = Number(input.lon);
      const requestedRange = Number(input.range);
      const range = Math.min(10, Math.max(.1, Number.isFinite(requestedRange) ? requestedRange : 2));
      if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lon) || lon < -180 || lon > 180) {
        return fail('Valid location required');
      }
      const { data = [], error } = await db.from('users')
        .select('id,name,latitude,longitude,last_seen,is_online')
        .gte('location_updated_at', new Date(Date.now() - NEARBY_LOCATION_MAX_AGE_MS).toISOString())
        .not('latitude', 'is', null)
        .not('longitude', 'is', null)
        .neq('id', uid);
      if (error) throw error;
      const people = data.map((person: any) => ({
        id: person.id,
        name: person.name,
        distance: distanceKm(lat, lon, Number(person.latitude), Number(person.longitude)),
        isOnline: person.is_online && Date.now() - new Date(person.last_seen).getTime() <= ONLINE_MAX_AGE_MS,
      }));
      const users = people.filter((person: any) => person.distance <= range);
      return json({
        users,
        onlineCount: users.filter((person: any) => person.isOnline).length,
        range,
        locationFreshnessMinutes: NEARBY_LOCATION_MAX_AGE_MS / 60000,
      });
    }
    if (p === '/nearby/help') {
      const lat = Number(input.lat), lon = Number(input.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return fail('Valid location required', 400);
      return json({
        places: [
          { id: 'emergency-police', name: 'Police emergency line', kind: 'police', lat, lon, distance: 0, address: 'Dial 112 for immediate help', phone: '112', fallback: true },
          { id: 'emergency-ambulance', name: 'Ambulance emergency line', kind: 'hospital', lat, lon, distance: 0, address: 'Dial 108 for medical help', phone: '108', fallback: true },
        ],
        hotlines: [{ label: 'Emergency', number: '112', primary: true }, { label: 'Ambulance', number: '108' }],
        cached: false,
        failed: true,
        fallback: true,
      });
    }
    if (/^\/sos\/\d+\/image$/.test(p) && req.method === 'POST') { const id = Number(p.split('/')[2]), image = input.image; if (!image?.dataUri) return fail('Media required'); const m = /^data:([^;]+);base64,(.+)$/s.exec(image.dataUri); if (!m) return fail('Invalid media'); const mime = m[1].toLowerCase(); if (!['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'image/gif', 'video/mp4', 'video/quicktime', 'video/3gpp'].includes(mime)) return fail('Unsupported media type'); const bytes = Uint8Array.from(atob(m[2]), c => c.charCodeAt(0)); const maxBytes = mime.startsWith('video/') ? 20 * 1024 * 1024 : 5 * 1024 * 1024; if (bytes.byteLength > maxBytes) return fail(mime.startsWith('video/') ? 'Video must be 20 MB or smaller' : 'Image must be 5 MB or smaller'); const key = 'sos/' + crypto.randomUUID() + '.' + mediaExtension(mime); const up = await db.storage.from('sos-media').upload(key, bytes, { contentType: mime, upsert: false }); if (up.error) throw up.error; await db.from('sos_sessions').update({ image_url: key, image_mime_type: mime, image_name: String(image.fileName || key) }).eq('id', id).eq('victim_id', uid); return json({ success: true, imageUrl: key, mediaType: mediaType(mime) }); }
    if (p === '/timer/extend' && req.method === 'POST') { const mins = Math.min(1440, Math.max(1, Number(input.minutes) || 10)); const { data } = await db.from('safety_timers').select('*').eq('user_id', uid).eq('status', 'running').maybeSingle(); if (!data) return fail('No running timer', 404); const until = new Date(new Date(data.expires_at).getTime() + mins * 60000).toISOString(); const { data: timer, error } = await db.from('safety_timers').update({ expires_at: until }).eq('id', data.id).select().single(); if (error) throw error; return json({ success: true, timer }); }
    if (p === '/notifications/send' && req.method === 'POST') { if (req.headers.get('x-job-secret') !== serviceKey) return fail('Unauthorized', 401); const messages = Array.isArray(input.messages) ? input.messages : []; const response = await fetch('https://exp.host/--/api/v2/push/send', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(messages.map((m: any) => ({ to: m.to, title: m.title || 'RESQORA alert', body: m.body || 'Someone nearby needs help', data: m.data || {}, sound: 'default', priority: 'high' }))) }); return json({ sent: messages.length, result: await response.json() }); }
    if (p === '/jobs/timers' && req.method === 'POST') { if (req.headers.get('x-job-secret') !== serviceKey) return fail('Unauthorized', 401); const { data = [] } = await db.from('safety_timers').select('*').eq('status', 'running').lte('expires_at', new Date().toISOString()); for (const timer of data) { await db.from('safety_timers').update({ status: 'expired' }).eq('id', timer.id); await db.from('sos_sessions').insert({ victim_id: timer.user_id, victim_lat: 0, victim_lon: 0, message: timer.note || 'My safety timer expired. Please check on me.', range_km: 2, status: 'active' }); } return json({ expired: data.length }); }
    return fail('Route not found', 404);
  } catch (e) { const err = e as any; console.error(e); return fail(err?.message || 'Request failed', err?.status || 500); }
});
