// Vergleicht die Stundenplan-Routen von Node (.ref) und Blood gegen eine lokale WebUntis-Attrappe.
// Aufruf: node compare.mjs /tmp/webuntis-server [eingaben|plan|zufall|rest|kreuz ...]
// Die Teile sind unabhaengig und duerfen gleichzeitig laufen; ohne Angabe laufen alle.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BIN = process.argv[2] || '/tmp/webuntis-server';
const PARTS = process.argv.slice(3);
const part = (n) => !PARTS.length || PARTS.includes(n);
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-untis-cmp-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let checks = 0, bad = 0;
const kids = new Set();

function same(label, a, b) {
  checks++;
  if (a === b) return;
  bad++;
  console.log(`ABWEICHUNG ${label}\n  node : ${String(a).slice(0, 700)}\n  blood: ${String(b).slice(0, 700)}`);
}
const ok = (label, cond, info = '') => { checks++; if (!cond) { bad++; console.log('FEHLER', label, info); } };

/* ---- Attrappe: der Schulname waehlt das Verhalten ---- */
let log = [];
const sessions = new Set();
const expired = new Set();
const plans = new Map();
const lesson = (x) => ({ date: 20260105, startTime: 800, endTime: 845, ...x });
const NORMAL = [
  lesson({ startTime: '1300', endTime: '1500', su: 'Physik', code: 'cancelled', id: 9 }),
  lesson({ su: [{ id: 3, name: 'M', longname: 'Mathe' }], te: [{ name: 'Mü' }, { name: 'X' }], ro: [{ name: 'R1' }], kl: [{ name: '5a' }], sg: 'G1', id: 7, substText: 'Raum\nneu', info: 'Test' }),
  lesson({ date: '2026-01-07', startTime: 955, endTime: 1040, su: 'Englisch', code: 'irregular', info: 'x', substText: 'x' }),
];
const fake = http.createServer(async (req, res) => {
  let raw = ''; for await (const c of req) raw += c;
  const school = new URL(req.url, 'http://x').searchParams.get('school') || '';
  const msg = JSON.parse(raw);
  log.push({ url: req.url, verb: req.method, ct: req.headers['content-type'], accept: req.headers.accept, cookie: req.headers.cookie ? 'ja' : 'nein',
    idOk: /^federwerk-[0-9a-f]{12}$/.test(msg.id), body: { ...msg, id: 0, params: msg.params.options ? { options: { ...msg.params.options, id: 0 } } : msg.params } });
  const send = (o, status = 200, h = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...h }); res.end(typeof o === 'string' ? o : JSON.stringify(o)); };
  const answer = (result, h) => send({ jsonrpc: '2.0', id: msg.id, result }, 200, h);
  const error = (code, message) => send({ jsonrpc: '2.0', id: msg.id, error: { code, message } });
  if (msg.method === 'authenticate') {
    if (school.startsWith('status')) return send('x', Number(school.slice(6)), { location: '/anderswo' });
    if (school === 'garbage') return send('<html>');
    if (school === 'liste') return send([]);
    if (school === 'null') return send('null');
    if (school === 'leer') return send('');
    if (school === 'keinresult') return send({ id: 1 });
    if (school === 'errtext') return send({ error: 'kaputt' });
    if (school === 'ohnesitzung') return answer({ personId: 7, personType: 2 });
    if (school === 'person0') return answer({ sessionId: 'a', personId: 0, personType: 2 });
    if (school === 'typ3') return answer({ sessionId: 'a', personId: 1, personType: 3 });
    if (school === 'nullresult') return answer(null, { 'set-cookie': 'JSESSIONID=q' });
    if (school === 'gross') return send('"' + 'x'.repeat(2 * 1024 * 1024) + '"');
    if (school === 'langsam') return;
    if (school === 'abbruch') return req.socket.destroy();
    if (msg.params.password !== 'geheim ü"\\') return error(-8504, 'bad credentials');
    const id = crypto.randomBytes(8).toString('hex'); sessions.add(id);
    if (school === 'imresult') return answer({ sessionId: id, personId: '7', personType: '5' });
    return answer({ personId: 7, personType: 2 }, { 'set-cookie': ['a=b; Path=/', `JSESSIONID="${id}"; Path=/WebUntis; HttpOnly`] });
  }
  const id = /JSESSIONID=(.*)/.exec(req.headers.cookie || '')?.[1];
  if (msg.method === 'logout') { sessions.delete(id); return answer(null); }
  if (!sessions.has(id) || expired.has(id)) return school === 'rpcweg' ? error(-8520, 'not  authenticated') : send('x', 401);
  if (school === 'nie') return error(-8509, 'no right');
  if (school === 'rpcfehler') return error(-7004, 'no allowed date');
  if (school === 'keineliste') return answer({ a: 1 });
  if (school === 'zaeh') await sleep(400);
  answer(plans.get(school) || NORMAL);
});
await new Promise((r) => fake.listen(0, '::', r));
const FP = fake.address().port;
const LOCAL = 'http://127.0.0.1:' + FP;

/* ---- Server starten ---- */
const freePort = () => new Promise((r) => { const t = http.createServer().listen(0, '127.0.0.1', () => { const { port } = t.address(); t.close(() => r(port)); }); });
async function start(kind, dir, env = {}) {
  const port = await freePort();
  fs.mkdirSync(dir, { recursive: true });
  const base = { PATH: process.env.PATH, HOME: process.env.HOME, LANG: 'de_DE.UTF-8', FW_PORT: String(port), FW_HOST: '127.0.0.1', FW_DATA_DIR: dir,
    FW_FILES_DIR: path.join(dir, 'files'), FW_APP_DIR: dir, FW_SESSION_SECRET: 'geheimes-secret', FW_WEBUNTIS_ALLOW_LOCAL: '1', FW_WEBUNTIS_TIMEOUT_MS: '1200', ...env };
  const kid = kind === 'node' ? spawn('node', [path.join(HERE, '../.ref/server/index.js')], { env: base, stdio: ['ignore', 'pipe', 'pipe'] }) : spawn(BIN, [], { env: base, stdio: ['ignore', 'pipe', 'pipe'] });
  kids.add(kid);
  let out = ''; kid.stdout.on('data', (d) => out += d); kid.stderr.on('data', (d) => out += d);
  const s = { kind, url: `http://127.0.0.1:${port}`, dir, kid, out: () => out, cookie: '' };
  for (let i = 0; ; i++) {
    try { await fetch(s.url + '/api/health'); break; } catch { if (i > 80 || kid.exitCode !== null) throw new Error(kind + ' startet nicht: ' + out); await sleep(100); }
  }
  s.stop = async () => { kids.delete(kid); const gone = new Promise((r) => kid.once('exit', r)); kid.kill('SIGTERM'); await gone; };
  return s;
}
async function call(s, method, p, body, headers = {}) {
  const t0 = Date.now();
  const h = { cookie: s.cookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers };
  const r = await fetch(s.url + p, { method, headers: h, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
  const raw = await r.text();
  const text = raw.replace(/"(fetchedAt|serverNow|updatedAt)":(\d+)/g, (m, k, v) => Number(v) > t0 - 120000 && Number(v) <= Date.now() ? `"${k}":"zeit"` : m);
  return { status: r.status, raw, text, all: `${r.status} ${r.headers.get('content-type')} ${r.headers.get('cache-control')} ${text}`, setCookie: r.headers.get('set-cookie') };
}
async function login(s) {
  const r = await call(s, 'POST', '/api/auth/register', { email: 'a@b.de', password: 'passwort1', name: 'A' });
  s.cookie = r.setCookie.split(';')[0]; s.user = JSON.parse(r.raw).user.id;
  return s;
}
async function pair(name, env) {
  const [n, b] = [await start('node', path.join(ROOT, name + '-n'), env), await start('blood', path.join(ROOT, name + '-b'), env)];
  await login(n); await login(b);
  return { n, b, stop: async () => { await n.stop(); await b.stop(); },
    async both(label, method, p, body, headers) {
      log = []; const x = await call(n, method, p, body, headers); const lx = log;
      log = []; const y = await call(b, method, p, body, headers); const ly = log;
      same(label, x.all, y.all); same(label + ' (Anfragen an WebUntis)', JSON.stringify(lx), JSON.stringify(ly));
      return [x, y];
    } };
}
const PW = 'geheim ü"\\';
const conf = (x = {}) => ({ server: LOCAL, school: 'schule', username: 'schüler', password: PW, ...x });
const C = '/api/timetable/config', T = '/api/timetable/test', P = '/api/timetable/preferences', N = '/api/timetable/current';

try {
  let s;
  /* 1. Routen, Eingaben, Fehler */
  if (part('eingaben')) {
  s = await pair('a');
  await s.both('leer', 'GET', C);
  await s.both('nicht eingerichtet', 'GET', N);
  for (const [m, p] of [['GET', T], ['GET', P], ['DELETE', P], ['PATCH', C], ['POST', N], ['DELETE', N], ['GET', C + 's'], ['GET', '/api/timetable/'], ['GET', '/api/timetable/x']])
    await s.both(`${m} ${p}`, m, p, m === 'PATCH' || m === 'POST' ? {} : undefined);
  for (const ct of ['text/plain', 'application/jsonx', 'application/json;charset=utf-8', 'APPLICATION/JSON'])
    for (const p of [C, T, P, N]) await s.both(`Typ ${ct} ${p}`, 'POST', p, '{}', { 'content-type': ct });
  for (const b of ['', '{', '[]', 'null', '5', '"x"', 'true', '[1]', '\ufeff{}']) for (const p of [C, T, P]) await s.both(`Rumpf ${b} ${p}`, 'POST', p, b);
  for (const b of [{ enabled: 1 }, { enabled: null }, { lessonTimer: 'x' }, { gongEnabled: {} }, { gongDesign: 'zz' }, { gongDesign: null }, { gongDesign: ['hell'] }, { lessonTimer: true, gongEnabled: true, gongDesign: 'ozean', fremd: 1 }, { enabled: false }, {}])
    await s.both('Einstellung ' + JSON.stringify(b), 'PATCH', P, b);
  await s.both('deaktiviert', 'GET', N);
  await s.both('aktiviert', 'PUT', P, { enabled: true });

  for (const x of [{ school: '' }, { school: 'a!b' }, { school: '-a' }, { school: 5 }, { school: 'x'.repeat(101) }, { school: ['liste'] }, { username: '' }, { username: 'a\u0001b' }, { username: 'ü'.repeat(201) }, { username: '😀'.repeat(100) },
    { username: 7 }, { username: null }, { username: ' \u00a0 ' }, { password: '' }, { password: 5 }, { password: 'x'.repeat(501) }, { password: 'falsch' }, { server: null }, { server: '  ' }, { server: 'x'.repeat(301) }, { server: {} }])
    await s.both('Eingabe ' + JSON.stringify(x).slice(0, 60), 'POST', T, conf(x));

  const hosts = ['schule.invalid', 'HTTPS://Schule.INVALID', 'https://schule.invalid:443', 'https://schule.invalid:8443/WebUntis/', 'https://schule.invalid/webuntis/jsonrpc.do///', 'https://schule.invalid/plan', 'https://schule.invalid/x/../WebUntis',
    'https://schule.invalid/%57ebUntis', 'https://schule.invalid/./', 'https://schule.invalid\\WebUntis', 'https://schule.invalid?', 'https://schule.invalid?a=1', 'https://schule.invalid#', 'https://schule.invalid#x', 'https://u@schule.invalid', 'https://:p@schule.invalid', 'https://@schule.invalid', 'https://:@schule.invalid',
    'https:///schule.invalid', 'https://', 'https://:443', 'https://schule.invalid:', 'https://schule.invalid:0', 'https://schule.invalid:65536', 'https://schule.invalid:abc', 'https://sch ule.invalid', 'https://sch\tule.invalid', 'https://sch%20ule.invalid', 'https://sch%75le.invalid', 'https://münchen.invalid', 'https://MÜNCHEN.invalid', 'https://faß.invalid', 'https://xn--mnchen-3ya.invalid', 'https://xn--a.invalid',
    'https://schule。invalid', 'https://a..invalid', 'https://.invalid', 'https://a.invalid.', 'https://a_b.invalid', 'https://-a.invalid', 'https://a<b.invalid', 'https://' + 'a'.repeat(64) + '.invalid', 'https://' + 'a.'.repeat(130) + 'invalid',
    'http://schule.invalid', 'ftp://schule.invalid', 'wss://schule.invalid', 'foo://schule.invalid', 'foo://u@schule.invalid', 'javascript://x', 'file:///etc/passwd', 'data://x', '1http://schule.invalid', 'schule.invalid://x', 'https:schule.invalid', '//schule.invalid', '\u00a0schule.invalid\ufeff', 'http://127.0.0.1@schule.invalid',
    'https://10.0.0.1', 'https://192.168.1.10', 'https://167772161', 'https://0xa000001', 'https://012.0.0.1', 'https://10.1', 'https://1.2.3.4.5', 'https://256.1.1.1', 'https://0', 'https://169.254.169.254', 'https://100.64.0.1', 'https://172.31.0.1', 'https://192.0.0.1', 'https://192.0.2.9', 'https://198.19.0.1', 'https://198.51.100.7', 'https://203.0.113.5', 'https://224.0.0.1', 'https://255.255.255.255', 'https://[::]', 'https://[fe80::1]', 'https://[FD00:0:0::1]', 'https://[ff02::1]', 'https://[2001:db8::1]', 'https://[::ffff:10.0.0.1]', 'https://[::ffff:a00:1]', 'https://[::1', 'https://[::1%25eth0]', 'https://[1:2:3]',
    `http://LOCALHOST:${FP}/WebUntis/`, `http://127.1:${FP}`, `http://0x7f000001:${FP}`, `http://127.0.0.2:${FP}`, `http://[::1]:${FP}`, `http://[0:0::1]:${FP}/`, `http://localhost.:${FP}`, `http://１２７.0.0.1:${FP}`, 'http://127.0.0.1:22', 'http://127.0.0.1:6667', 'http://127.0.0.1:1', 'http://127.0.0.1:2'];
  for (const h of hosts) await s.both('Server ' + h.slice(0, 60), 'PUT', C, conf({ server: h }));

  for (const school of ['status200', 'status204', 'status301', 'status302', 'status304', 'status308', 'status300', 'status400', 'status401', 'status403', 'status404', 'status500', 'status503', 'garbage', 'liste', 'null', 'leer', 'keinresult', 'errtext', 'ohnesitzung', 'person0', 'typ3', 'nullresult', 'gross', 'langsam', 'abbruch', 'imresult'])
    await s.both('Anmeldung ' + school, 'POST', T, conf({ school }));

  await s.stop();
  }

  /* 2. Stundenplan, Cache, abgelaufene Sitzung */
  if (part('plan')) {
  s = await pair('p');
  await s.both('speichern', 'PUT', C, conf());
  await s.both('lesen', 'GET', C);
  await s.both('test mit gespeichertem Passwort', 'POST', T, {});
  for (const q of ['?date=2026-01-05', '?date=2026-01-05', '?date=20260105', '?date=2026-01-05&refresh=1', '?date=2026-01-05&refresh=true', '?date=2026-01-05&refresh=0', '?from=2026-01-05&to=2026-01-18', '?from=2026-01-05&to=2026-01-19', '?from=2026-01-05', '?to=1999-01-01', '?to=2199-01-01', '?date=2026-1-5', '?date=2026-02-30', '?date=0000-01-01', '?date=x', '?date=%20%202026-01-05+', '?date=2026-01-05&to=2025-12-01', '?from=&to=&date=2024-02-29', '', '?refresh=1'])
    await s.both('Plan ' + q, 'GET', N + q);
  for (const id of sessions) expired.add(id);
  await s.both('Sitzung abgelaufen', 'GET', N + '?date=2026-01-06');
  await s.both('Einstellungen verwerfen Cache', 'PUT', P, { enabled: false });
  await s.both('wieder an', 'PUT', P, { enabled: true });
  await s.both('Plan danach', 'GET', N + '?date=2026-01-05');
  await s.both('trennen', 'DELETE', C);
  await s.both('nochmal trennen', 'DELETE', C);
  for (const school of ['rpcweg', 'nie', 'rpcfehler', 'keineliste', 'imresult']) {
    await s.both('speichern ' + school, 'PUT', C, conf({ school }));
    await s.both('Plan ' + school, 'GET', N + '?date=2026-01-05');
    for (const id of sessions) expired.add(id);
    await s.both('Plan danach ' + school, 'GET', N + '?date=2026-01-06');
  }
  /* gleichzeitige Abfragen laufen beim Schulserver nur einmal */
  for (const x of [s.n, s.b]) {
    await call(x, 'PUT', C, conf({ school: 'zaeh' })); log = [];
    const all = await Promise.all([1, 2, 3].map(() => call(x, 'GET', N + '?date=2026-01-05')));
    ok('gebuendelt ' + x.kind, log.length === 2 && all.every((r) => r.status === 200 && r.text === all[0].text), log.length);
  }

  await s.stop();
  }

  /* 3. Zufaellige Stundenlisten (fester Startwert) */
  if (part('zufall')) {
  s = await pair('z');
  let seed = 12345; const rnd = (n) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff, Math.floor(seed / 65536) % n);
  const pickOf = (a) => a[rnd(a.length)];
  const words = ['Mathe', 'mathe', 'Ästhetik', 'Astronomie', 'Öko', 'Oboe', 'Straße', 'Strasse', 'E-Phase', 'E Phase', 'Kunst (AG)', 'Kunst', '1. Stunde', '10', '9', 'Französisch', 'Frankreich', 'ÉCOLE', 'ecole', 'œuvre', '  Sport \n', 'a\u0000b', 'x\u00a0y', '😀 Pause', '', ' ', 'Übung', 'uebung', 'Ça', 'Deutsch/LK', 'Deutsch', 'DEUTSCH', 'ñ', 'cancelled', 'IRREGULAR', '\u2028', '"q"\\', 'Łódź', 'Chor & Band', 'Informatik+'];
  const value = (d = 0) => { switch (rnd(d > 2 ? 7 : 11)) { case 0: case 1: case 2: case 3: return pickOf(words); case 4: return pickOf([0, 1, 1.5, -3, 1e21, 1e-7, 123456789012, 0.1]); case 5: return pickOf([true, false, null]); case 6: return pickOf(words).repeat(1 + rnd(60)).replace(/😀/g, ':)');
    case 7: case 8: return Array.from({ length: rnd(4) }, () => value(d + 1)); default: { const o = {}; for (const k of ['id', 'name', 'longname', 'longName', 'long', 'text', 'displayName', 'z']) if (!rnd(3)) o[k] = value(d + 1); return o; } } };
  for (let i = 0; i < 60; i++) {
    plans.set('fuzz' + i, Array.from({ length: 1 + rnd(40) }, () => {
      const o = {}; for (const k of ['su', 'te', 'ro', 'kl', 'sg', 'code', 'info', 'substText', 'id']) if (rnd(4)) o[k] = value();
      o.date = pickOf([20260105, '20260106', '2026-01-05', ' 20260105 ', 20260105.0, 20261305, null, [20260106], 'x']); if (!rnd(8)) delete o.date;
      o.startTime = pickOf([800, '800', '0800', 945, 0, 2359, 2400, '9:00', '', null, 800, 800, 800]); o.endTime = pickOf([845, '1030', 1030, 1060, 845, 845, ' 845 ']);
      return rnd(30) ? o : pickOf([null, 5, 'x', [], {}]);
    }));
    for (const x of [s.n, s.b]) await call(x, 'PUT', C, conf({ school: 'fuzz' + i }));
    await s.both('Zufall ' + i, 'GET', N + '?from=2026-01-05&to=2026-01-06');
  }
  plans.set('viele', Array.from({ length: 2300 }, (_, i) => lesson({ su: 'S' + (i * 7919) % 2300, startTime: 800 + i % 60 })));
  for (const x of [s.n, s.b]) await call(x, 'PUT', C, conf({ school: 'viele' }));
  await s.both('2000 Stunden hoechstens', 'GET', N + '?date=2026-01-05');
  await s.stop();
  }

  /* 4. ohne lokale Freigabe; Proxy-Variablen duerfen nichts umlenken */
  if (part('rest')) {
  s = await pair('b', { FW_WEBUNTIS_ALLOW_LOCAL: '' });
  for (const h of [LOCAL, 'http://localhost', 'https://localhost', 'https://127.0.0.1', 'https://[::1]', 'https://127.1', 'https://[::ffff:127.0.0.1]', 'https://localhost:' + FP]) await s.both('gesperrt ' + h, 'POST', T, conf({ server: h }));
  await s.stop();

  s = await pair('proxy', { http_proxy: 'http://127.0.0.1:1', https_proxy: 'http://127.0.0.1:1', ALL_PROXY: 'http://127.0.0.1:1' });
  await s.both('Proxy-Umgebung', 'POST', T, conf());
  ok('Proxy-Umgebung erreicht die Attrappe', log.length === 2);
  await s.stop();

  /* 5. Zeitzonen */
  for (const FW_TIMEZONE of ['Pacific/Kiritimati', 'Etc/GMT+12', 'America/Los_Angeles', 'UTC', 'Gibts/Nicht']) {
    s = await pair('tz' + FW_TIMEZONE.replace(/\W/g, ''), { FW_TIMEZONE });
    for (const x of [s.n, s.b]) await call(x, 'PUT', C, conf());
    await s.both('Zone ' + FW_TIMEZONE, 'GET', N);
    await s.stop();
  }

  }

  /* 6. Kreuztest: gleiche Ablage, einmal mit FW_SESSION_SECRET, einmal mit .key-Datei */
  if (part('kreuz')) for (const [name, secret] of [['secret', 'geheimes-secret'], ['datei', '']]) for (const [first, second] of [['node', 'blood'], ['blood', 'node']]) {
    const dir = path.join(ROOT, `kreuz-${name}-${first}`), env = { FW_SESSION_SECRET: secret };
    const label = `Kreuz ${name} ${first}->${second}`;
    let a = await login(await start(first, dir, env));
    ok(label + ' schreiben', (await call(a, 'PUT', C, conf())).status === 200);
    await call(a, 'PUT', P, { gongDesign: 'wald', lessonTimer: true });
    const before = await call(a, 'GET', C); await a.stop();
    const store = path.join(dir, 'webuntis'), files = fs.readdirSync(store).sort();
    const hash = crypto.createHash('sha256').update(a.user).digest('hex');
    ok(label + ' Dateien', files.join() === [...(secret ? [] : ['.key']), hash + '.json', hash + '.prefs.json'].join(), files.join());
    ok(label + ' Rechte', files.every((f) => (fs.statSync(path.join(store, f)).mode & 0o777) === 0o600) && (fs.statSync(store).mode & 0o777) === 0o700);
    ok(label + ' Umschlag', /^\{"v":1,"iv":"[\w+/]{16}","tag":"[\w+/]{22}==","data":"[\w+/]+=*"\}$/.test(fs.readFileSync(path.join(store, hash + '.json'), 'utf8')));
    ok(label + ' Einstellungen', fs.readFileSync(path.join(store, hash + '.prefs.json'), 'utf8') === '{"enabled":true,"lessonTimer":true,"gongEnabled":false,"gongDesign":"wald"}');
    const b = await start(second, dir, env); b.cookie = a.cookie;
    const after = await call(b, 'GET', C);
    ok(label + ' lesbar', JSON.parse(after.raw).config.configured === true && before.raw === after.raw, after.raw);
    ok(label + ' Passwort stimmt', (await call(b, 'GET', N + '?date=2026-01-05')).status === 200);
    ok(label + ' umschreiben', (await call(b, 'PUT', C, { username: 'neu' })).status === 200);
    const mid = await call(b, 'GET', C); await b.stop();
    a = await start(first, dir, env); a.cookie = b.cookie;
    ok(label + ' zurueck', (await call(a, 'GET', C)).raw === mid.raw && (await call(a, 'POST', T, {})).status === 200, mid.raw);
    await a.stop();
    const f = path.join(store, hash + '.json'), env2 = JSON.parse(fs.readFileSync(f, 'utf8'));
    env2.data = (env2.data[0] === 'A' ? 'B' : 'A') + env2.data.slice(1); fs.writeFileSync(f, JSON.stringify(env2));
    for (const k of ['node', 'blood']) { const x = await start(k, dir, env); x.cookie = a.cookie; ok(label + ' manipuliert ' + k, JSON.parse((await call(x, 'GET', C)).raw).config.configured === false); await x.stop(); }
  }
} finally {
  for (const k of kids) k.kill('SIGKILL');
  fake.close(); fake.closeAllConnections();
  fs.rmSync(ROOT, { recursive: true, force: true });
}
console.log(`${PARTS.join(' ') || 'alles'}: ${checks} Vergleiche, ${bad} Abweichungen`);
process.exit(bad ? 1 : 0);
