'use strict';
// Protokoll von fail(): erwartete IServ-Ausfälle einzeilig, alles andere mit Stack.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-outage-'));
process.env.FW_DATA_DIR = tmp;
process.env.FW_SESSION_SECRET = 'test-outage-secret';
process.env.FW_ISERV_ALLOW_LOCAL = '1';
process.env.FW_ISERV_CACHE_MS = '0';
const { server } = require('../index.js');
const iserv = require('../iserv.js');

const SCHOOL = 'http://127.0.0.1:1';
const realFetch = globalThis.fetch;
const json = (body, init) => new Response(JSON.stringify(body), init);
const transport = (code) => Object.assign(new TypeError('fetch failed'), { cause: { code } });
let base, cookie, upstream;

async function call(url, method = 'GET', body) {
  const lines = [];
  const original = console.log;
  console.log = (...a) => lines.push(...a.join(' ').split('\n'));
  try {
    const r = await realFetch(base + url, { method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body && JSON.stringify(body) });
    if (r.headers.get('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0];
    return { status: r.status, body: await r.json(), lines };
  } finally { console.log = original; }
}

test.before(async () => {
  globalThis.fetch = async (url) => { assert.ok(String(url).startsWith(SCHOOL)); return upstream(String(url)); };
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await call('/api/auth/register', 'POST', { email: 'log@example.org', password: 'passwort123', name: 'Log' })).status, 201);
  upstream = () => json({ data: [] }, { headers: { 'set-cookie': 'IServSession=geheim; Path=/' } });
  const connected = await call('/api/iserv/connect', 'POST', { server: SCHOOL, username: 'schueler', password: 'pw-geheim' });
  assert.equal(connected.status, 200, JSON.stringify(connected.body));
});
test.after(() => {
  globalThis.fetch = realFetch;
  server.close(); server.closeAllConnections();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const DNS = 'Die IServ-Adresse konnte nicht aufgelöst werden (DNS). Bitte prüfe die Serveradresse in den Einstellungen oder versuche es später erneut.';
const FILES = 'IServ-Dateien konnten nicht geladen werden: keine Antwort vom IServ-Server.';
const FILE = 'IServ-Datei konnte nicht geladen werden. Bitte IServ erneut verbinden und die Datei noch einmal öffnen.';
const timeout = () => new DOMException('The operation was aborted due to timeout', 'TimeoutError');
const outages = [
  ['ECONNREFUSED', '/api/iserv/files', () => { throw transport('ECONNREFUSED'); }, FILES],
  ['TIMEOUT', '/api/iserv/files', () => { throw timeout(); }, FILES],
  ['CERT_HAS_EXPIRED', '/api/iserv/tasks', () => { throw transport('CERT_HAS_EXPIRED'); }, 'IServ-Aufgabe konnte nicht geladen werden.'],
  ['ENOTFOUND', '/api/iserv/files', () => { throw transport('ENOTFOUND'); }, DNS],
  ['HTTP 503', '/api/iserv/files', () => new Response('', { status: 503 }), 'IServ-Dateiliste nicht erreichbar (HTTP 503).'],
  // Ohne DNS-Sondermeldung: hier darf sich die Antwort ebenfalls nicht ändern.
  ['ENOTFOUND', '/api/iserv/preview', () => { throw transport('ENOTFOUND'); }, FILE],
];
for (const [cause, route, reply, message] of outages) {
  test(`Ausfall ${cause} auf ${route}: genau eine Zeile, Antwort unverändert`, async () => {
    upstream = reply;
    const r = await call(route + '?room=geheim' + (route.endsWith('preview') ? '&path=Files%2Fprivat.pdf' : ''));
    assert.equal(r.status, 502);
    assert.deepEqual(r.body, { error: message });
    assert.deepEqual(r.lines, [`[federwerk] AUSFALL 502 GET ${route} ${message} [${cause}]`]);
  });
}

test('unerwartete Fehler behalten Meldung und vollen Stack', async (t) => {
  const failures = [502, 500, 503].map((status) => Object.assign(new Error('Fehler ' + status), { status }));
  failures.push(new TypeError('kaputt'));
  for (const failure of failures) {
    const mock = t.mock.method(iserv, 'request', async () => { throw failure; });
    const r = await call('/api/iserv/files?room=geheim');
    mock.mock.restore();
    assert.equal(r.status, failure.status || 500);
    assert.deepEqual(r.body, { error: failure.message });
    assert.equal(r.lines.join('\n'), '[federwerk] FEHLER ' + failure.stack);
    assert.ok(r.lines.length > 1);
  }
});

test('unerwartetes Format und Fehler ohne bekannte Ursache sind kein Ausfall', async () => {
  for (const reply of [() => json({ falsch: true }), () => { throw new TypeError('kaputt'); }]) {
    upstream = reply;
    const r = await call('/api/iserv/files');
    assert.equal(r.status, 502);
    assert.match(r.lines[0], /FEHLER Error: IServ-Datei/);
    assert.ok(r.lines.length > 1);
  }
});
