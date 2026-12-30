// Ein einzelner Client darf den Dienst nicht fuer alle lahmlegen. Aufruf: node limits.mjs <binary>
import { spawn } from 'node:child_process'; import fs from 'node:fs'; import http from 'node:http'; import net from 'node:net'; import os from 'node:os'; import path from 'node:path'; import crypto from 'node:crypto';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fwlim-')), port = 19700 + Math.floor(Math.random() * 90), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (const d of ['data', 'files', 'app/dist']) fs.mkdirSync(path.join(dir, d), { recursive: true });
const dist = path.join(dir, 'app/dist'), big = crypto.randomBytes(1 << 20), LARGE = 124;
fs.writeFileSync(path.join(dist, 'index.html'), '<h1>x</h1>'); fs.writeFileSync(path.join(dist, 'eins.wasm'), big);
{ const f = fs.openSync(path.join(dist, 'gross.bin'), 'w'); for (let i = 0; i < LARGE; i++) fs.writeSync(f, big); fs.closeSync(f); }
const slow = http.createServer((q) => { q.resume(); }); await new Promise((r) => slow.listen(0, '127.0.0.1', r)); const silent = `http://127.0.0.1:${slow.address().port}`;
const p = spawn(process.argv[2], [], { env: { PATH: process.env.PATH, FW_HOST: '127.0.0.1', FW_PORT: String(port), FW_DATA_DIR: path.join(dir, 'data'), FW_FILES_DIR: path.join(dir, 'files'), FW_APP_DIR: path.join(dir, 'app'), FW_SESSION_SECRET: 's', FW_ISERV_ALLOW_LOCAL: '1', FW_AI_URL: silent }, stdio: ['ignore', 'ignore', 'inherit'] }); await sleep(600);
process.on('exit', () => p.kill('SIGKILL')); for (const x of ['SIGTERM', 'SIGINT']) process.on(x, () => process.exit(1));
let bad = 0; const ok = (n, c, x = '') => { if (!c) bad++; console.log((c ? '  OK   ' : '  FAIL ') + n + (x === '' ? '' : ' (' + x + ')')); };
const rss = () => +/VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${p.pid}/status`, 'utf8'))[1] >> 10;
const req = (method, u, body, headers = {}, timeout = 20000) => new Promise((res, rej) => { const r = http.request({ host: '127.0.0.1', port, method, path: u, agent: false, headers: { ...(body ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } : {}), ...headers } }, (x) => { const c = []; x.on('data', (d) => c.push(d)); x.on('end', () => res({ status: x.statusCode, headers: x.headers, body: Buffer.concat(c) })); x.on('error', rej); }); r.setTimeout(timeout, () => r.destroy(new Error('Zeit'))); r.on('error', rej); r.end(body); });
const user = async (m) => ({ cookie: (await req('POST', '/api/auth/register', JSON.stringify({ email: m, password: 'passwort1', name: 'N' }))).headers['set-cookie'][0].split(';')[0] });
const health = async () => { const t = performance.now(); const r = await req('GET', '/api/health', undefined, {}, 5000).catch((e) => ({ status: e.message })); return [r.status === 200, `${r.status}, ${(performance.now() - t).toFixed(0)} ms`]; };
const raw = (data) => new Promise((r) => { const c = net.connect(port, '127.0.0.1', () => { if (data) c.write(data); r(c); }); c.on('error', () => r(c)); });
const A = await user('a@x.de'), B = await user('b@x.de'), start = rss();
try {
  let open = await Promise.all(Array.from({ length: 1500 }, () => raw(''))); ok('1500 stumme Verbindungen', ...(await health())); open.forEach((c) => c.destroy()); await sleep(200);

  open = await Promise.all(Array.from({ length: 150 }, () => raw(`GET /api/events HTTP/1.1\r\nHost: x\r\nCookie: ${A.cookie}\r\n\r\n`))); await sleep(500);
  const over = await req('GET', '/api/events', undefined, A, 3000).catch((e) => ({ status: e.message })); ok('Live-Kanaele je Konto begrenzt', over.status === 429, over.status);
  const other = await raw(`GET /api/events HTTP/1.1\r\nHost: x\r\nCookie: ${B.cookie}\r\n\r\n`); const first = await new Promise((r) => { other.once('data', (d) => r(String(d).split('\r\n')[0])); setTimeout(() => r('nichts'), 3000); }); ok('anderes Konto bekommt seinen Kanal', / 200 /.test(first), first); other.destroy(); open.forEach((c) => c.destroy());

  const part = Buffer.alloc(8 << 20, 120), before = rss(); let said = [];
  open = await Promise.all(['/api/docs', '/api/ai/chat', '/', '/api/mcp'].flatMap((u) => Array(5).fill(u)).map(async (u) => { const c = await raw(`POST ${u} HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: ${59 << 20}\r\n\r\n`); c.once('data', (d) => said.push(String(d).split(' ')[1])); for (let i = 0; i < 7 && !c.destroyed; i++) c.write(part); return c; })); await sleep(1500);
  ok('grosse Koerper ohne Anmeldung werden abgelehnt', said.length === 20 && said.every((s) => s === '401' || s === '413'), [...new Set(said)].join()); ok('und belegen keinen Speicher', rss() - before < 60, `+${rss() - before} MB`); open.forEach((c) => c.destroy());
  const text = 'x'.repeat(3 << 20), put = await req('PUT', '/api/docs', JSON.stringify({ id: 'gross', title: 't', content: text }), A); ok('angemeldet geht ein grosses Dokument', put.status === 200, put.status);
  const chunked = await new Promise((res) => { const r = http.request({ host: '127.0.0.1', port, method: 'PUT', path: '/api/docs', headers: { ...A, 'content-type': 'application/json' } }, (x) => { x.resume(); res(x.statusCode); }); r.write('{"id":"c","title":"t","content":"'); r.write('y'.repeat(200000)); r.end('"}'); }); ok('auch ohne Laengenangabe', chunked === 200, chunked);

  const low = rss(); open = []; for (let i = 0; i < 16; i++) { const c = await raw('GET /gross.bin HTTP/1.1\r\nHost: x\r\n\r\n'); c.pause(); open.push(c); } await sleep(1500);
  ok(`16 nicht abgenommene Abrufe von ${LARGE} MB`, rss() - low < 60, `+${rss() - low} MB`); open.forEach((c) => c.destroy());
  const got = await req('GET', '/gross.bin'); ok('grosse Datei kommt unversehrt an', got.body.length === LARGE << 20 && got.body.subarray(-(1 << 20)).equals(big) && got.body.subarray(0, 1 << 20).equals(big), got.body.length);
  const one = await req('GET', '/eins.wasm'), t = performance.now(), again = await req('GET', '/eins.wasm', undefined, { 'if-none-match': one.headers.etag }); ok('Kopfzeilen und 304', one.body.equals(big) && one.headers['content-type'] === 'application/wasm' && one.headers.etag === `W/"${crypto.createHash('sha256').update(big).digest('hex').slice(0, 32)}"` && again.status === 304, `${again.status}, ${(performance.now() - t).toFixed(1)} ms`);
  const head = await req('HEAD', '/gross.bin'); ok('HEAD ohne Inhalt', head.status === 200 && !head.body.length, head.status);
  fs.writeFileSync(path.join(dist, 'eins.wasm'), 'neu'); ok('ausgetauschte Datei bekommt neuen ETag', (await req('GET', '/eins.wasm')).body.toString() === 'neu' && (await req('GET', '/eins.wasm')).headers.etag !== one.headers.etag);

  const quick = http.createServer((q, w) => { now++; peak = Math.max(peak, now); q.resume(); setTimeout(() => { now--; w.writeHead(404); w.end('nein'); }, 400); }); let now = 0, peak = 0; await new Promise((r) => quick.listen(0, '127.0.0.1', r));
  const connect = (who, n, to, ms = 60000) => Array.from({ length: n }, (_, i) => req('POST', '/api/iserv/connect', JSON.stringify({ server: to, username: 'u' + i, password: 'p' }), who, ms).then((r) => r.status, (e) => e.message));
  const good = (await connect(A, 1, `http://127.0.0.1:${quick.address().port}`)[0]);
  for (const n of [13, 40, 100]) { peak = 0; const t0 = performance.now(), all = await Promise.all(connect(A, n, `http://127.0.0.1:${quick.address().port}`)); ok(`${n} schnelle Abrufe gleichzeitig: keiner abgelehnt`, all.every((s) => s === good), `alle ${good}: ${all.filter((s) => s === good).length}, ${(performance.now() - t0).toFixed(0)} ms, ${peak} zugleich`); }
  { const t0 = performance.now(), much = connect(A, 100, `http://127.0.0.1:${quick.address().port}`); await sleep(50); const s = await connect(B, 1, `http://127.0.0.1:${quick.address().port}`)[0], ms = performance.now() - t0; ok('anderes Konto kommt vor der Schlange dran', s === good && ms < 1800, `${s}, ${ms.toFixed(0)} ms`); await Promise.all(much); }
  const flood = connect(A, 150, silent); await sleep(700);
  ok('Dienst antwortet neben 150 haengenden', ...(await health())); const refused = (await Promise.all(flood.map((f) => Promise.race([f, sleep(300).then(() => 'wartet')])))); ok('Ueberzaehlige: sofort 503', refused.filter((s) => s === 503).length === 38, JSON.stringify(refused.reduce((m, c) => (m[c] = (m[c] || 0) + 1, m), {}))); await Promise.all(flood);
  const waiting = Array.from({ length: 40 }, (_, i) => req('POST', '/api/iserv/connect', JSON.stringify({ server: silent, username: 'u' + i, password: 'p' }), A, 60000).then((r) => r.status, () => 0)); await sleep(700);
  const t2 = performance.now(), mine = req('POST', '/api/iserv/connect', JSON.stringify({ server: silent, username: 'b', password: 'p' }), B, 1500).then((r) => r.status, () => 'wartet'); ok('anderes Konto bekommt trotzdem einen Platz fuer Abrufe', (await mine) === 'wartet', (performance.now() - t2).toFixed(0) + ' ms'); ok('Dienst antwortet dabei', ...(await health()));
  const chat = (who) => raw(`POST /api/ai/chat HTTP/1.1\r\nHost: x\r\nCookie: ${who.cookie}\r\nContent-Type: application/json\r\nContent-Length: 52\r\n\r\n{"messages":[{"role":"user","content":"hallo hal"}]}`), code = (c) => new Promise((r) => { c.once('data', (d) => r(String(d).split(' ')[1])); setTimeout(() => r('wartet'), 1200); });
  const codes = await Promise.all(Array.from({ length: 300 }, async () => code(await chat(A)))); ok('KI-Anfragen je Konto begrenzt', codes.filter((c) => c === 'wartet').length === 32, JSON.stringify(codes.reduce((m, c) => (m[c] = (m[c] || 0) + 1, m), {}))); ok('anderes Konto kann chatten', (await code(await chat(B))) === 'wartet');

  const many = await Promise.all(Array.from({ length: 600 }, (_, i) => req('POST', '/api/auth/register', JSON.stringify({ email: 'a@x.de', password: 'falsch' + i, name: '' })).then((r) => r.status === 500 ? r.body.toString() : r.status))); ok('gleichzeitige Datenbankfehler verwechseln nichts', !many.some((m) => typeof m === 'string'), many.find((m) => typeof m === 'string') || '');
  for (let i = 0; i < 6; i++) await req('PUT', '/api/docs', JSON.stringify({ id: 'd' + i, title: 't', content: String(i).repeat(30 << 20) }), B, 60000);
  let after = '', pages = 0, seen = [], most = 0; do { const r = await req('GET', '/api/docs?since=0' + (after && '&after=' + after), undefined, B, 60000), j = JSON.parse(r.body); most = Math.max(most, r.body.length); seen.push(...j.items.map((d) => d.id)); after = j.next || ''; pages++; } while (after && pages < 20);
  ok('viele grosse Dokumente kommen seitenweise', seen.sort().join() === 'd0,d1,d2,d3,d4,d5' && pages > 1 && most < 110 << 20, `${pages} Seiten, hoechstens ${most >> 20} MB`);
  await sleep(500); ok('danach antwortet der Dienst', ...(await health())); console.log(`       RSS am Anfang ${start} MB, am Ende ${rss()} MB`); void waiting;
} catch (e) { bad++; console.log('ABBRUCH', e); }
p.kill('SIGTERM'); await new Promise((r) => p.on('exit', r)); fs.rmSync(dir, { recursive: true, force: true }); process.exit(bad ? 1 : 0);
