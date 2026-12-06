import { buildSOSPacket, createPacketFrameAssembler, validateSOSPacket } from './protocol.mjs';
const out = {};
// Same framing as app/services/bluetooth/bleTransport.js (20-byte ATT writes)
const MAX_WRITE_BYTES = 20;
const b64 = (v) => Buffer.from(v, 'utf8').toString('base64');
function chunksFor(packet) {
  const encoded = b64(JSON.stringify(packet));
  let total = 1, size = 0;
  while (true) { size = MAX_WRITE_BYTES - `${total}/${total}:`.length; const n = Math.ceil(encoded.length / size); if (n === total) break; total = n; }
  return Array.from({ length: total }, (_, i) => `${i + 1}/${total}:${encoded.slice(i * size, (i + 1) * size)}`);
}
globalThis.atob ??= (s) => Buffer.from(s, 'base64').toString('binary');
let seed = 7; const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const mk = (msg) => buildSOSPacket({ sosId: 'sos-mh2k9x1-a8f3k2p1', originDeviceId: 'rq-mh2k8zz-4k2j9x0q1w2e', originUserId: 1234, originSenderName: 'Eklavya Yadav', coords: { latitude: 12.971598, longitude: 77.594566, accuracy: 8.5, timestamp: Date.now() }, message: msg });
const cases = [['Empty message', ''], ['Default message (35 chars)', 'I am here. Please come and help me.'], ['150-char message', 'x'.repeat(150)], ['300-char ASCII (max)', 'a'.repeat(300)], ['300-char Devanagari (max)', 'मदद'.repeat(100)]];
out.frames = cases.map(([name, m]) => { const p = mk(m); const j = JSON.stringify(p); const c = chunksFor(p); return { name, jsonBytes: Buffer.byteLength(j), base64Chars: b64(j).length, frames: c.length, payloadPerFrame: 20 - `${c.length}/${c.length}:`.length, wireBytes: c.reduce((a, f) => a + f.length, 0) }; });
// Robustness: shuffled order + random duplicate frames
let ok = 0; const T = 1000; const fails = [];
for (let t = 0; t < T; t++) {
  const p = mk('a'.repeat(Math.floor(rand() * 301)));
  const c = chunksFor(p); const seq = [...c]; for (let i = seq.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [seq[i], seq[j]] = [seq[j], seq[i]]; }
  for (let d = 0; d < 3; d++) seq.splice(Math.floor(rand() * seq.length), 0, c[Math.floor(rand() * c.length)]);
  const a = createPacketFrameAssembler(); let res = null;
  try { for (const f of seq) { const r = a.push(f); if (r) res = r; } } catch (e) { fails.push({ err: e.message, last: c[c.length - 1], n: c.length }); continue; }
  if (res && JSON.stringify(res) === JSON.stringify(p)) ok++;
}
out.reassembly = { trials: T, success: ok, failures: fails.length, failSamples: fails.slice(0, 3) };
// In-order delivery without duplicates, every message length 0..300
let inOrderFail = 0, padSplit = 0; for (let L = 0; L <= 300; L++) { const c = chunksFor(mk('a'.repeat(L))); if (c[c.length-1].split(':')[1].replace(/=/g,'') === '') padSplit++; const a = createPacketFrameAssembler(); try { let r=null; for (const f of c) { const x=a.push(f); if (x) r=x; } if (!r) inOrderFail++; } catch { inOrderFail++; } }
out.lengthSweep = { lengths: 301, inOrderFailures: inOrderFail, finalFramePaddingOnly: padSplit };
// Fault injection
const tests = [];
const tryAll = (frames) => { const a = createPacketFrameAssembler(); try { let r = null; for (const f of frames) { const x = a.push(f); if (x) r = x; } return r ? 'accepted' : 'incomplete (no packet)'; } catch (e) { return 'rejected: ' + e.message; } };
const base = chunksFor(mk('help'));
tests.push(['Missing one frame', tryAll(base.filter((_, i) => i !== 3))]);
const bad = [...base]; bad[2] = bad[2].slice(0, -1) + (bad[2].endsWith('A') ? 'B' : 'A'); tests.push(['Conflicting duplicate frame', tryAll([...base.slice(0, 3), bad[2]])]);
tests.push(['Malformed frame header', tryAll(['x/y:abc'])]);
const hop = { ...mk('help'), hopCount: 1 }; tests.push(['hopCount = 1 (multi-hop) packet', (() => { try { validateSOSPacket(hop); return 'accepted'; } catch (e) { return 'rejected: ' + e.message; } })()]);
const lat = { ...mk('help'), originalLatitude: 123 }; tests.push(['Latitude out of range', (() => { try { validateSOSPacket(lat); return 'accepted'; } catch (e) { return 'rejected: ' + e.message; } })()]);
const longm = { ...mk('help'), message: 'a'.repeat(301) }; tests.push(['301-char message', (() => { try { validateSOSPacket(longm); return 'accepted'; } catch (e) { return 'rejected: ' + e.message; } })()]);
out.faults = tests;

// ---- Radius simulation over a Bengaluru-sized area ----
const LAT0 = 12.85, LAT1 = 13.10, LON0 = 77.45, LON1 = 77.75;
const kmLat = 111.2, kmLon = 111.2 * Math.cos(12.975 * Math.PI / 180);
const area = (LAT1 - LAT0) * kmLat * (LON1 - LON0) * kmLon;
const hav = (a, b, c, d) => { const r = Math.PI / 180, x = (c - a) * r, y = (d - b) * r; const h = Math.sin(x / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin(y / 2) ** 2; return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h)); };
out.areaKm2 = Math.round(area);
out.radius = [];
for (const dens of [2, 5, 10, 25]) {
  const N = Math.round(dens * area);
  const users = Array.from({ length: N }, () => [LAT0 + (LAT1 - LAT0) * rand(), LON0 + (LON1 - LON0) * rand()]);
  for (const R of [0.5, 1, 2, 3]) {
    const counts = [];
    for (let i = 0; i < 500; i++) { // incidents kept 3 km from the border to avoid edge effects
      const ilat = LAT0 + 3 / kmLat + (LAT1 - LAT0 - 6 / kmLat) * rand(), ilon = LON0 + 3 / kmLon + (LON1 - LON0 - 6 / kmLon) * rand();
      let c = 0; for (const [a, b] of users) if (hav(ilat, ilon, a, b) <= R) c++; counts.push(c);
    }
    counts.sort((a, b) => a - b);
    const mean = counts.reduce((a, b) => a + b, 0) / counts.length;
    out.radius.push({ density: dens, users: N, radius: R, mean: +mean.toFixed(1), median: counts[249], zeroPct: +(100 * counts.filter((c) => c === 0).length / counts.length).toFixed(1), expected: +(dens * Math.PI * R * R).toFixed(1) });
  }
}
// ---- Query cost: full Haversine scan (current) vs 1-km grid-cell index ----
out.query = [];
for (const N of [5000, 50000, 500000]) {
  const users = Array.from({ length: N }, () => [LAT0 + (LAT1 - LAT0) * rand(), LON0 + (LON1 - LON0) * rand()]);
  const cell = 1; const key = (a, b) => `${Math.floor(a * kmLat / cell)}:${Math.floor(b * kmLon / cell)}`;
  const grid = new Map(); users.forEach((u, i) => { const k = key(u[0], u[1]); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(i); });
  const qs = Array.from({ length: 200 }, () => [12.9 + 0.15 * rand(), 77.5 + 0.2 * rand()]);
  const R = 2;
  let t = performance.now(); let s1 = 0;
  for (const [a, b] of qs) { for (const [c, d] of users) if (hav(a, b, c, d) <= R) s1++; }
  const scan = (performance.now() - t) / qs.length;
  t = performance.now(); let s2 = 0; const span = Math.ceil(R / cell);
  for (const [a, b] of qs) { const ci = Math.floor(a * kmLat / cell), cj = Math.floor(b * kmLon / cell); for (let i = ci - span; i <= ci + span; i++) for (let j = cj - span; j <= cj + span; j++) { const l = grid.get(`${i}:${j}`); if (l) for (const u of l) if (hav(a, b, users[u][0], users[u][1]) <= R) s2++; } }
  const gridT = (performance.now() - t) / qs.length;
  out.query.push({ users: N, scanMs: +scan.toFixed(3), gridMs: +gridT.toFixed(3), speedup: +(scan / gridT).toFixed(1), sameResults: s1 === s2 });
}
console.log(JSON.stringify(out, null, 1));
import('fs').then((fs) => fs.writeFileSync('ble_radius_results.json', JSON.stringify(out, null, 2)));
