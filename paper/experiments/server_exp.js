// RESQORA reference-server experiments: alert latency, load, privacy.
// Runs the project's Node.js/Socket.io reference backend on loopback.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { io } = require('socket.io-client');
const autocannon = require('autocannon');
const jwt = require('/home/claude/srv/node_modules/jsonwebtoken');
const { DatabaseSync } = require('node:sqlite');

const PORT = 4100, BASE = `http://127.0.0.1:${PORT}`;
const TMP = '/home/claude/exp/tmp';
const DB = path.join(TMP, 'exp.db');
const SECRET = 'exp-secret-resqora';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const out = {};

function start() {
  return spawn(process.execPath, ['/home/claude/srv/index.js'], {
    env: { ...process.env, PORT: String(PORT), DB_PATH: DB, UPLOAD_DIR: path.join(TMP, 'up'), PUSH_ENABLED: 'false', JWT_SECRET: SECRET },
    stdio: ['ignore', 'ignore', 'ignore'],
  });
}
async function up() { for (let i = 0; i < 80; i++) { try { if ((await fetch(BASE + '/config')).ok) return; } catch {} await wait(250); } throw new Error('server down'); }
async function api(p, { method = 'GET', token, body } = {}) {
  const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let d = null; try { d = await r.json(); } catch {} return { status: r.status, data: d };
}
const tok = (id, s = SECRET) => jwt.sign({ userId: id }, s, { expiresIn: '1h' });
function connect(userId) {
  return new Promise((res) => { const s = io(BASE, { transports: ['websocket'] }); s.on('connect', () => s.emit('authenticate', { userId })); s.on('authenticated', (a) => res({ s, a })); });
}
const pct = (arr, p) => { const a = [...arr].sort((x, y) => x - y); return a[Math.min(a.length - 1, Math.ceil((p / 100) * a.length) - 1)]; };
const r2 = (x) => Math.round(x * 100) / 100;

(async () => {
  fs.rmSync(TMP, { recursive: true, force: true }); fs.mkdirSync(TMP, { recursive: true });
  let srv = start(); await up(); srv.kill(); await wait(800);

  // Seed: victim (id 1), 100 responders within ~1.5 km, 4,900 users over Bengaluru, a stranger far away.
  const db = new DatabaseSync(DB);
  const ins = db.prepare('INSERT INTO users (name, phone, password, is_online, latitude, longitude) VALUES (?,?,?,?,?,?)');
  const V = { lat: 12.9716, lon: 77.5946 };
  let rnd = 42; const rand = () => { rnd = (rnd * 1103515245 + 12345) % 2147483648; return rnd / 2147483648; };
  db.exec('BEGIN');
  ins.run('Victim', '9100000000', 'x', 1, V.lat, V.lon);
  for (let i = 0; i < 100; i++) { const r = 1.4 * Math.sqrt(rand()), t = 2 * Math.PI * rand(); ins.run(`R${i}`, `92${String(i).padStart(8, '0')}`, 'x', 1, V.lat + (r / 111.2) * Math.sin(t), V.lon + (r / (111.2 * Math.cos(V.lat * Math.PI / 180))) * Math.cos(t)); }
  for (let i = 0; i < 4900; i++) ins.run(`U${i}`, `93${String(i).padStart(8, '0')}`, 'x', 1, 12.85 + 0.25 * rand(), 77.45 + 0.30 * rand());
  ins.run('Stranger', '9400000000', 'x', 1, 13.30, 77.90);
  db.exec('COMMIT'); db.close();
  const STRANGER = 5002;
  srv = start(); await up();
  const victimTok = tok(1);

  // ---- E1: SOS-to-alert latency over loopback (same clock for T1 and T3) ----
  out.latency = [];
  for (const N of [1, 10, 50, 100]) {
    const socks = await Promise.all(Array.from({ length: N }, (_, i) => connect(2 + i)));
    const http = [], first = [], last = [];
    for (let trial = 0; trial < 30; trial++) {
      const got = [];
      const handlers = socks.map(({ s }) => { const h = () => got.push(performance.now()); s.once('sos_alert', h); return [s, h]; });
      const t1 = performance.now();
      const r = await api('/sos/trigger', { method: 'POST', token: victimTok, body: { lat: V.lat, lon: V.lon, range: 2 } });
      const tHttp = performance.now();
      const deadline = Date.now() + 5000; while (got.length < N && Date.now() < deadline) await wait(2);
      if (r.status !== 200 || got.length < N) throw new Error(`trial failed N=${N} status=${r.status} got=${got.length}`);
      http.push(tHttp - t1); first.push(Math.min(...got) - t1); last.push(Math.max(...got) - t1);
      handlers.forEach(([s, h]) => s.off('sos_alert', h));
      await api(`/sos/${r.data.sosId}/end`, { method: 'POST', token: victimTok });
      await wait(20);
    }
    out.latency.push({ N, trials: 30, http_p50: r2(pct(http, 50)), http_p95: r2(pct(http, 95)), first_p50: r2(pct(first, 50)), first_p95: r2(pct(first, 95)), all_p50: r2(pct(last, 50)), all_p95: r2(pct(last, 95)) });
    socks.forEach(({ s }) => s.close()); await wait(300);
  }

  // ---- E2: load test of the radius query /nearby (5,002 located users) ----
  { const d2 = new DatabaseSync(DB); d2.exec('UPDATE users SET is_online = 1'); d2.close(); }
  out.load = [];
  for (const c of [10, 50, 100, 200, 400]) {
    const res = await autocannon({ url: `${BASE}/nearby?lat=${V.lat}&lon=${V.lon}&range=2`, connections: c, duration: 10, headers: { Authorization: `Bearer ${victimTok}` } });
    out.load.push({ connections: c, rps: Math.round(res.requests.average), p50: res.latency.p50, p97_5: res.latency.p97_5, p99: res.latency.p99, non2xx: res.non2xx, errors: res.errors, timeouts: res.timeouts, total: res.requests.total });
  }
  const one = await api(`/nearby?lat=${V.lat}&lon=${V.lon}&range=2`, { token: victimTok });
  out.nearbyCount2km = one.data.count;

  // ---- E3: privacy / authorization tests ----
  const P = [];
  const rec = (id, desc, expect, got, pass) => P.push({ id, desc, expect, got: String(got), pass });
  const sos = await api('/sos/trigger', { method: 'POST', token: victimTok, body: { lat: V.lat, lon: V.lon, range: 2 } });
  const sid = sos.data.sosId;
  const shareTok = sos.data.shareToken || sos.data.share_token || (sos.data.trackUrl || sos.data.shareUrl || '').split('/t/')[1];
  let r = await api(`/sos/${sid}`); rec('P1', 'Read SOS without token', '401', r.status, r.status === 401);
  r = await api(`/sos/${sid}`, { token: tok(2, 'wrong-secret') }); rec('P2', 'Read SOS with forged token', '401', r.status, r.status === 401);
  r = await api(`/sos/${sid}`, { token: tok(STRANGER) }); rec('P3', 'Out-of-range user reads active SOS', '403', r.status, r.status === 403);
  r = await api(`/sos/${sid}`, { token: tok(2) }); rec('P4', 'Alerted responder reads active SOS', '200', r.status, r.status === 200);
  r = await api(`/sos/${sid}/arrived`, { method: 'POST', token: tok(STRANGER) }); rec('P5', 'Stranger marks arrival', '403', r.status, r.status === 403);
  r = await api(`/sos/${sid}/end`, { method: 'POST', token: tok(2) }); rec('P6', 'Responder ends victim\'s SOS', '403', r.status, r.status === 403);
  await api(`/sos/${sid}/respond`, { method: 'POST', token: tok(2) });
  await api(`/sos/${sid}/end`, { method: 'POST', token: victimTok });
  r = await api(`/sos/${sid}`, { token: tok(2) }); rec('P7', 'Responder reads SOS after closure', '403/410 (revoked)', r.status, r.status === 403 || r.status === 410);
  r = await api(`/sos/${sid}`, { token: tok(3) }); rec('P8', 'Alerted non-responder reads SOS after closure', '403/410 (revoked)', r.status, r.status === 403 || r.status === 410);
  if (shareTok) { r = await api(`/t/${shareTok}/data`); rec('P9', 'Public link after closure exposes coordinates', 'no coordinates', r.data && r.data.lat != null ? 'coordinates returned' : 'withheld', !(r.data && r.data.lat != null)); }
  else rec('P9', 'Public link after closure exposes coordinates', 'no coordinates', 'share token not returned by API', false);
  const imp = await connect(STRANGER - 1); rec('P10', 'Socket session opened with an unauthenticated user ID', 'rejected', imp.a.success ? 'accepted' : 'rejected', !imp.a.success); imp.s.close();
  out.privacy = P; out.shareTokKeys = Object.keys(sos.data);

  srv.kill();
  fs.writeFileSync('/home/claude/exp/server_results.json', JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
