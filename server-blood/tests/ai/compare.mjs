// Vergleicht den Blood-Server mit der Node-Vorlage: node test/compare.mjs /tmp/ai-server
// Nutzt nur Loopback, Wegwerf-Verzeichnisse und erfundene Schluessel.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { startMock, wait } from './mock.mjs';

const here = import.meta.dirname, binary = process.argv[2] || '/tmp/ai-server';
const KEY = 'sk-geheim-1234567890';
let passed = 0; const failures = [];
const show = (v) => { const s = typeof v === 'string' ? v : JSON.stringify(v); return s === undefined ? 'undefined' : s.length > 600 ? s.slice(0, 600) + '…' : s; };
function check(name, ok, detail = '') { if (ok) passed++; else { failures.push(name); console.log('ABWEICHUNG', name, detail); } }
const same = (name, a, b) => check(name, JSON.stringify(a) === JSON.stringify(b), `\n  node:  ${show(a)}\n  blood: ${show(b)}`);

const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });

function request(port, method, url, { headers = {}, body, onChunk } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, method, path: url, agent: false, headers: { ...(data !== undefined ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}), ...headers } }, (res) => {
      const parts = [];
      res.on('data', (c) => { parts.push(c); onChunk?.(c, req, res); });
      const end = (cut) => { const raw = Buffer.concat(parts); resolve({ status: res.statusCode, headers: res.headers, raw, text: raw.toString(), cut, json: (() => { try { return JSON.parse(raw); } catch { return undefined; } })() }); };
      res.on('end', () => end(false));
      res.on('error', () => end(true));
    });
    req.on('error', reject);
    // Haengt eine Antwort, soll genau dieser Schritt auffallen.
    const late = setTimeout(() => { resolve({ status: 0, headers: {}, raw: Buffer.alloc(0), text: 'ZEITLIMIT' }); req.destroy(); }, 6000);
    req.on('close', () => clearTimeout(late));
    if (data !== undefined) req.write(data);
    req.end();
  });
}

class Server {
  constructor(kind, env) { this.kind = kind; this.env = env; }
  async start() {
    this.mock = await startMock();
    this.port = await freePort();
    this.data = fs.mkdtempSync(path.join(os.tmpdir(), 'fwai-'));
    this.out = '';
    const env = { PATH: process.env.PATH, HOME: this.data, FW_HOST: '127.0.0.1', FW_PORT: String(this.port), FW_DATA_DIR: this.data, FW_FILES_DIR: this.data + '/files', FW_APP_DIR: this.data, FW_SESSION_SECRET: 'x', ...this.env(this) };
    this.proc = this.kind === 'node'
      ? spawn(process.execPath, ['--require', here + '/redirect-fetch.cjs', fs.realpathSync(here + '/../../.ref') + '/server/index.js'], { env, cwd: this.data })
      : spawn(...(this.wrap || [binary, []]), { env, cwd: this.data });
    for (const s of [this.proc.stdout, this.proc.stderr]) s.on('data', (d) => { this.out += d; });
    for (let i = 0; i < 100; i++) { try { await this.call('GET', '/api/health'); return this; } catch { await wait(50); } }
    throw new Error(this.kind + ' startet nicht: ' + this.out);
  }
  call(method, url, o = {}) { return request(this.port, method, url, { ...o, headers: { ...(this.host ? { host: this.host } : {}), ...(this.cookie ? { cookie: this.cookie } : {}), ...o.headers } }); }
  async login(mail = 'a@b.de') {
    const r = await this.call('POST', '/api/auth/register', { body: { email: mail, password: 'passwort1', name: 'A' } });
    this.cookie = r.headers['set-cookie'][0].split(';')[0];
    this.user = r.json.user.id;
  }
  norm(v) {
    if (v === undefined) return undefined;
    return JSON.parse(JSON.stringify(v).replaceAll(this.mock.url, '<mock>').replaceAll(encodeURIComponent(this.mock.url), '<mock>').replaceAll(String(this.port), '<port>')
      .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, '<jwt>').replace(/retry-[0-9a-f-]{36}/g, 'retry-<uuid>').replace(/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/g, '<uuid>')
      .replace(/u_[0-9a-f]{24}/g, '<user>').replace(/[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/g, '<token>').replace(/(?<=[:,[])1[789]\d{11}\b/g, '"<ms>"'));
  }
  chatFiles() {
    const dir = this.data + '/chatgpt';
    if (!fs.existsSync(dir)) return null;
    const files = fs.readdirSync(dir).sort((a, b) => (a === 'host') - (b === 'host'));
    return { mode: (fs.statSync(dir).mode & 0o777).toString(8), files: files.map((f) => [f === 'host' ? f : '<hash:' + f.length + '>', (fs.statSync(dir + '/' + f).mode & 0o777).toString(8), JSON.parse(fs.readFileSync(dir + '/' + f))]) };
  }
  async stop() { this.proc.kill('SIGTERM'); await new Promise((r) => { this.proc.once('exit', r); setTimeout(() => { this.proc.kill('SIGKILL'); r(); }, 9000).unref(); }); this.mock.stop(); fs.rmSync(this.data, { recursive: true, force: true }); }
}

const HEADERS = ['content-type', 'cache-control', 'location', 'set-cookie', 'referrer-policy', 'access-control-allow-origin', 'access-control-allow-headers', 'vary', 'x-accel-buffering'];
const brief = (s, r) => s.norm({ status: r.status, headers: Object.fromEntries(HEADERS.filter((h) => r.headers[h] !== undefined).map((h) => [h, r.headers[h]])), body: r.json ?? r.text });

async function pair(env, run) {
  const a = await new Server('node', env).start(), b = await new Server('blood', env).start();
  const both = async (fn) => [await fn(a), await fn(b)];
  const t = {
    a, b, both,
    /** Gleiche Anfrage an beide; vergleicht Antwort und ausgehende Anfragen. */
    async step(name, method, url, o = {}) {
      const get = (s) => { s.mock.log.length = 0; const v = typeof o === 'function' ? o(s) : o; const u = typeof url === 'function' ? url(s) : url; return s.call(method, u, v); };
      const [x, y] = await both(get);
      same(name, brief(a, x), brief(b, y));
      same(name + ' (ausgehend)', a.norm(a.mock.log), b.norm(b.mock.log));
      return [x, y];
    },
    files(name) { same(name + ' (Dateien)', a.norm(a.chatFiles()), b.norm(b.chatFiles())); },
    set(fn) { fn(a.mock); fn(b.mock); },
  };
  try { await run(t); } finally { await Promise.all([a.stop(), b.stop()]); }
  check('Schlüssel nie im Log', !b.out.includes(KEY) && !b.out.includes('rt-1') && !b.out.includes('at-'), b.out);
  return [a, b];
}

/* ---------------- KI-Chat ---------------- */
const chat = (content, extra = {}) => ({ body: { messages: [{ role: 'user', content }], ...extra } });
async function aiChat() {
  await pair((s) => ({ FW_AI_URL: s.mock.url + '//', FW_AI_KEY: KEY, FW_AI_MODEL: 'm "1"', FW_AI_TEMPERATURE: '0.35' }), async (t) => {
    await t.step('Chat ohne Anmeldung', 'POST', '/api/ai/chat', chat('x'));
    await t.both((s) => s.login());
    await t.step('Chat GET', 'GET', '/api/ai/chat');
    await t.step('Chat', 'POST', '/api/ai/chat', chat('normal:3'));
    await t.step('Chat mit Origin', 'POST', '/api/ai/chat', (s) => ({ ...chat('normal:1'), headers: { origin: 'http://127.0.0.1:' + s.port } }));
    await t.step('Fremde Herkunft', 'POST', '/api/ai/chat', { ...chat('x'), headers: { origin: 'https://evil.example' } });
    await t.step('Anderes Konto', 'POST', '/api/ai/chat', { ...chat('x'), headers: { 'x-federwerk-account': 'u_x' } });
    await t.step('Kontext, Rollen, Bilder', 'POST', '/api/ai/chat', { body: { context: 'Seite 1 "ä"\n\u0001', max_tokens: 5, messages: [
      { role: 'system', content: 's' }, { role: 'assistant', content: 'a\u2028b' }, { role: 'evil', content: ['x', null, 2] }, { role: 'user', content: ' \u00a0 ' }, 5,
      { role: 'user', content: '', images: ['data:image/png;base64,AAAA'] }, { role: 'user', content: 'normal:1', images: ['data:image/webp;base64,BB==', 'data:image/jpeg;base64,CC'] }] } });
    for (const v of [0, '200', 'abc', 1e9, 100.5, -3, null]) await t.step('max_tokens ' + v, 'POST', '/api/ai/chat', chat('normal:1', { max_tokens: v }));
    await t.step('30 Nachrichten', 'POST', '/api/ai/chat', { body: { messages: Array.from({ length: 30 }, (_, i) => ({ content: i === 29 ? 'normal:1' : 'n' + i })) } });
    await t.step('Langer Text', 'POST', '/api/ai/chat', { body: { messages: [{ content: 'ä😀'.repeat(9000) }, { content: 'normal:1' }] } });
    for (const [n, b] of Object.entries({ eintragnull: '{"messages":[null,{"content":"x"}]}', eintragfalsch: '{"messages":[false]}', leer: '', kaputt: '{', null: 'null', liste: '[]', zahl: '1', ohne: '{}', text: '{"messages":"x"}', bildfalsch: '{"messages":[{"images":["http://x/a.png"]}]}', bildnull: '{"messages":[{"images":null}]}', neun: JSON.stringify({ messages: [{ content: 'x', images: Array(9).fill('data:image/png;base64,AA') }] }), gross: JSON.stringify({ messages: [{ content: 'x', images: ['data:image/png;base64,' + 'A'.repeat(4194304)] }] }) }))
      await t.step('Eingabe ' + n, 'POST', '/api/ai/chat', { body: b });
    for (const s of [400, 401, 429, 500, 503]) await t.step('Backend ' + s, 'POST', '/api/ai/chat', chat('status:' + s));
    await t.step('Backend legt auf', 'POST', '/api/ai/chat', chat('drop'));
    await t.step('Backend bricht mittendrin ab', 'POST', '/api/ai/chat', chat('cut'));

    const leak = await t.b.call('POST', '/api/ai/chat', chat('leak'));
    check('Schlüssel aus Backend-Fehler entfernt', leak.status === 502 && !leak.text.includes(KEY) && leak.json.error.endsWith('Falscher Schlüssel: *** Ende'), leak.text);
    const red = await t.b.call('POST', '/api/ai/chat', chat('redirect'));
    check('Weiterleitung wird nicht verfolgt', red.status === 502 && red.json.error === 'KI-Backend antwortet mit HTTP 307', red.text);

    // Teilstuecke kommen einzeln und unveraendert an.
    const timed = await t.both(async (s) => {
      const at = [], start = Date.now();
      const r = await s.call('POST', '/api/ai/chat', { ...chat('slow:6'), onChunk: (c) => at.push([Date.now() - start, c.toString()]) });
      return { at, text: r.text };
    });
    same('Stream Byte für Byte', timed[0].text, timed[1].text);
    const at = timed[1].at;
    check('Teile einzeln', at.length >= 6 && at.slice(1, 6).every(([ms], i) => ms - at[i][0] > 60 && ms - at[i][0] < 400), JSON.stringify(at.map((x) => x[0])));
    check('Erstes Teil sofort', at[0][0] < 100, String(at[0][0]));

    // Abbruch durch den Client, in jeder Phase.
    for (const [name, text, chunk] of [['im Stream', 'slow:200', true], ['vor dem Antwortkopf', 'silent:kopf', false], ['nach dem Kopf ohne Daten', 'silent:body', false]]) {
      for (const s of [t.a, t.b]) {
        const before = s.mock.ai.aborted;
        const sock = net.connect(s.port, '127.0.0.1');
        const body = JSON.stringify(chat(text).body);
        sock.write(`POST /api/ai/chat HTTP/1.1\r\nHost: 127.0.0.1:${s.port}\r\nCookie: ${s.cookie}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
        if (chunk) await new Promise((r) => sock.once('data', r));
        await wait(300);
        const cut = Date.now();
        sock.end();
        for (let i = 0; i < 60 && s.mock.ai.aborted === before; i++) await wait(25);
        check(`Abbruch ${name} (${s.kind})`, s.mock.ai.aborted === before + 1 && s.mock.ai.at - cut < 500, `aborted=${s.mock.ai.aborted - before}`);
      }
    }

    // Lange Streams halten keinen Worker fest.
    const s = t.b, many = Array.from({ length: 24 }, (_, i) => s.call('POST', '/api/ai/chat', chat(i % 2 ? 'slow:12' : 'late:1300')));
    await wait(300);
    const begin = Date.now();
    await Promise.all(Array.from({ length: 20 }, () => s.call('GET', '/api/auth/me')));
    check('20 Anfragen neben 24 Streams', Date.now() - begin < 500, Date.now() - begin + ' ms');
    check('alle 24 Streams vollständig', (await Promise.all(many)).every((r) => r.status === 200 && (r.text.endsWith('[DONE]\n\n') || r.text === 'data: spät\n\n')));

    // Gegendruck: Client liest nicht, der Upstream muss stehen bleiben.
    const total = 1600, rss = () => Number(/VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${s.proc.pid}/status`, 'utf8'))[1]);
    const before = rss();
    s.mock.ai.sent = 0;
    let got = 0, stopped = 0;
    await new Promise((resolve, reject) => {
      const data = JSON.stringify(chat('flood:' + total).body);
      const req = http.request({ host: '127.0.0.1', port: s.port, method: 'POST', path: '/api/ai/chat', agent: false, headers: { cookie: s.cookie, 'content-type': 'application/json', 'content-length': data.length } }, async (res) => {
        res.pause();
        await wait(1500);
        stopped = s.mock.ai.sent;
        check('Gegendruck hält den Upstream an', stopped < 40e6, (stopped / 1e6).toFixed(1) + ' MB gesendet');
        check('Speicher bleibt begrenzt', rss() - before < 12000, `+${rss() - before} KB`);
        await wait(300);
        check('Upstream steht still', s.mock.ai.sent === stopped);
        res.on('data', (c) => { got += c.length; });
        res.on('end', resolve); res.on('error', reject); res.resume();
      });
      req.end(data);
      setTimeout(() => { resolve(); req.destroy(); }, 15000).unref();
    });
    check('100 MB nach Pause vollständig', got === total * 65536, String(got));
    await wait(100);
    check('keine Übertragung bleibt offen', s.mock.ai.open === 0, String(s.mock.ai.open));
    console.log(`  Gegendruck: ${(stopped / 1e6).toFixed(1)} MB unterwegs, RSS ${before} -> ${rss()} KB`);
  });
  await pair(() => ({}), async (t) => { await t.both((s) => s.login()); await t.step('Kein Backend', 'POST', '/api/ai/chat', chat('x')); await t.step('Kein Backend, kaputtes JSON', 'POST', '/api/ai/chat', { body: '{' }); });
  await pair(() => ({ FW_AI_URL: 'http://127.0.0.1:1' }), async (t) => { await t.both((s) => s.login()); await t.step('Backend nicht erreichbar', 'POST', '/api/ai/chat', chat('x')); });
}

/* ---------------- ChatGPT ---------------- */
async function chatgpt() {
  const own = (s, body, headers = {}) => ({ body, headers: { origin: 'http://127.0.0.1:' + s.port, ...headers } });
  await pair((s) => ({ FW_CHATGPT_TEST_URL: s.mock.url, TEST_MOCK: s.mock.url }), async (t) => {
    const p = '/api/ai/chatgpt/';
    await t.step('Status ohne Anmeldung', 'POST', p + 'status', { body: {} });
    await t.both((s) => s.login());
    const act = (name, action, body = {}, headers) => t.step(name, 'POST', p + action, (s) => own(s, typeof body === 'function' ? body(s) : body, headers));
    await act('Status', 'status');
    await act('Falscher Inhaltstyp', 'status', {}, { 'content-type': 'text/plain' });
    await act('Inhaltstyp mit Zeichensatz', 'status', {}, { 'content-type': 'Application/JSON; charset=utf-8' });
    await t.step('Status ohne Herkunft', 'POST', p + 'status', { body: {} });
    await t.step('Start ohne Herkunft', 'POST', p + 'start', { body: { port: 4321 } });
    await t.step('Unbekannte Aktion', 'POST', p + 'foo', { body: {} });
    await t.step('GET auf Aktion', 'GET', p + 'status');
    for (const port of [undefined, 80, 1023.5, 70000, '4321', 2000.5]) await act('Start Port ' + port, 'start', { port });
    await act('Start null', 'start', 'null');
    await act('Senden ohne Verbindung', 'send', { messages: [{ content: 'x' }] });
    await act('Senden ohne Nachrichten', 'send', {});
    await act('Trennen ohne Verbindung', 'disconnect');
    await act('Abschluss ohne Start', 'finish', { state: 'x', code: 'c' });
    const begin = async () => {
      const r = await act('Start', 'start', { port: 4321 });
      [t.a, t.b].forEach((s, i) => { const q = new URL(r[i].json.url).searchParams; s.state = q.get('state'); s.mock.nonce = q.get('nonce'); s.challenge = q.get('code_challenge'); });
      same('Reihenfolge der Parameter', [...new URL(r[0].json.url).searchParams.keys()], [...new URL(r[1].json.url).searchParams.keys()]);
    };
    const end = (name, extra = {}) => act(name, 'finish', (s) => ({ state: s.state, code: 'code +&ä', client_id: 'oaiapp_test', ...extra }));
    await begin(); t.files('nach Start');
    await act('Falscher Zustand', 'finish', { state: 'falsch', code: 'c', client_id: 'oaiapp_test' });
    await end('Abgebrochen', { error: 'access_denied' });
    await end('Zustand schon verbraucht');
    await begin(); await end('Ungültiger Client', { client_id: 'evil' });
    await begin(); await end('Ohne Code', { code: '' }); t.files('ohne Code');
    // id_token in allen kaputten Formen
    const bad = {
      Aussteller: [{ iss: 'https://evil' }], Empfänger: [{ aud: 'oaiapp_x' }], azp: [{ azp: 'oaiapp_x' }], Nonce: [{ nonce: 'n' }], abgelaufen: [{ exp: 1 }], 'ohne sub': [{ sub: '' }],
      Signatur: [{}, { key: t.a.mock.other }], Algorithmus: [{}, { alg: 'none' }], 'HS256': [{}, { alg: 'HS256' }], 'unbekannter Schlüssel': [{}, { kid: 'k9' }], 'EC-Schlüssel': [{}, { kid: 'alt' }],
    };
    for (const [name, [claims, sign = {}]] of Object.entries(bad)) {
      await begin(); t.set((m) => { m.claims = claims; m.sign = sign; }); await end('id_token ' + name);
    }
    t.set((m) => { m.claims = {}; m.sign = {}; m.grant = { id_token: 'kaputt' }; }); await begin(); await end('id_token kein JWT');
    t.set((m) => { m.grant = {}; m.jwks = {}; }); await begin(); await end('JWKS leer');
    t.set((m) => { m.jwks = null; m.grant = { access_token: '' }; }); await begin(); await end('Token ohne Zugang');
    t.set((m) => { m.grant = { refresh_token: undefined }; }); await begin(); await end('Token ohne Erneuerung');
    t.set((m) => { m.grant = { scope: 'openid' }; }); await begin(); await end('Plannutzung abgelehnt'); t.files('abgelehnt');
    await act('Status nach Ablehnung', 'status');
    for (const [s, v] of [[400, { error: 'invalid_grant' }], [401, {}], [403, { error: { code: 'subscription_sharing_user_not_eligible' } }], [403, 'x'], [429, {}], [500, {}], [302, {}], [200, 'kein json']]) {
      t.set((m) => { m.grant = {}; m.tokenReply = [s, v]; }); await begin(); await end('Tokenfehler ' + s + show(v));
    }
    t.set((m) => { m.tokenReply = null; m.claims = { aud: ['x', 'oaiapp_test'], azp: 'oaiapp_test' }; });
    await begin(); await end('Verbunden'); t.files('verbunden');
    await act('Start trotz Verbindung', 'start', { port: 4321 });
    const st = await act('Status verbunden', 'status');
    [t.a, t.b].forEach((s, i) => { s.con = st[i].json.connection; });
    for (const v of [[500, {}], [200, {}], [200, 'x'], [401, {}]]) { t.set((m) => { m.models = v; }); await act('Modelle ' + show(v), 'status'); }
    t.set((m) => { m.models = null; });
    const send = (name, extra = {}) => act(name, 'send', (s) => ({ connection: s.con, model: 'gpt-x', messages: [{ role: 'system', content: 'S' }, { role: 'user', content: '', images: ['data:image/png;base64,AAAA'] }, { role: 'user', content: 'Frage "ü"' }], ...extra }));
    await send('Senden'); await send('Senden ohne Modell', { model: undefined }); await send('Senden alte Verbindung', { connection: 'alt' });
    const line = (o) => 'data: ' + JSON.stringify(o) + '\n';
    for (const v of [[200, line({ type: 'response.completed' })], [200, 'data: [DONE]\n'], [200, line({ type: 'error' })], [200, line({ type: 'response.failed', response: { error: { code: 'usage_limit_reached' } } })], [200, ''], [429, {}], [401, {}], [403, { error: 'subscription_sharing_user_not_eligible' }], [404, {}], [500, {}], [307, {}]]) {
      t.set((m) => { m.answer = v; }); await send('Antwort ' + show(v));
    }
    // Waehrend einer langen Antwort: zweite Anfrage 409, Server bleibt schnell.
    t.set((m) => { m.answer = [200, line({ type: 'response.output_text.delta', delta: 'spät' }) + line({ type: 'response.completed' }), 700]; });
    const res = await t.both(async (s) => {
      const first = s.call('POST', p + 'send', own(s, { connection: s.con, messages: [{ content: 'x' }] }));
      await wait(250);
      const second = await s.call('POST', p + 'status', own(s, {}));
      const r = await first, after = await s.call('POST', p + 'status', own(s, {}));
      return s.norm([second.status, second.json, r.status, r.json, after.status]);
    });
    same('Beschäftigt', ...res);
    t.set((m) => { m.answer = null; });
    // Ablaufende Zugangsdaten
    const expire = () => { for (const s of [t.a, t.b]) for (const f of fs.readdirSync(s.data + '/chatgpt')) if (f !== 'host') { const q = s.data + '/chatgpt/' + f, v = JSON.parse(fs.readFileSync(q)); v.grant.expires = 5; fs.writeFileSync(q, JSON.stringify(v)); } };
    expire(); t.set((m) => { m.grant = { access_token: 'at-neu', refresh_token: 'rt-2', neu: 1 }; }); await act('Erneuern', 'status'); t.files('erneuert');
    expire(); t.set((m) => { m.tokenReply = [500, {}]; }); await act('Erneuern scheitert', 'status'); await send('Senden, Erneuern scheitert'); t.files('nicht erneuert');
    t.set((m) => { m.tokenReply = null; m.grant = {}; m.revoke = 500; }); await act('Trennen scheitert', 'disconnect', (s) => ({ connection: s.con }));
    t.set((m) => { m.revoke = 200; }); await act('Trennen', 'disconnect', (s) => ({ connection: s.con })); t.files('getrennt');
    t.set((m) => { m.claims = { sub: 'user-2' }; }); await begin(); await end('Anderes ChatGPT-Konto');
    t.set((m) => { m.claims = {}; }); await begin(); await end('Wieder verbunden');
    expire(); t.set((m) => { m.tokenReply = [400, { error: { code: 'refresh_token_reused' } }]; }); await act('Erneuerung verbraucht', 'status'); t.files('verbraucht');
    t.set((m) => { m.tokenReply = null; }); await begin(); await end('Erneut verbunden');
    expire(); t.set((m) => { m.grant = { scope: 'openid' }; }); await act('Plan entzogen', 'status'); t.files('entzogen');
    t.set((m) => { m.grant = {}; }); await begin(); await end('Und wieder');

    // Datei des einen Servers im anderen: beide lesen das Format des jeweils anderen.
    const move = (from, to) => { const f = fs.readdirSync(from.data + '/chatgpt').find((x) => x !== 'host'), g = fs.readdirSync(to.data + '/chatgpt').find((x) => x !== 'host'); return [fs.readFileSync(from.data + '/chatgpt/' + f), to.data + '/chatgpt/' + g]; };
    const x = move(t.a, t.b), y = move(t.b, t.a);
    fs.writeFileSync(x[1], x[0]); fs.writeFileSync(y[1], y[0]);
    const sw = await act('Dateien getauscht', 'status');
    check('getauschte Verbindung erkannt', sw.every((r) => r.json.connected && r.json.models.length === 2));
    await t.step('Callback im lokalen Modus', 'GET', p + 'callback?state=a&code=b');
  });

  const hosted = (extra = {}) => (s) => ({ FW_PUBLIC_URL: 'https://fw.example', FW_CHATGPT_ORIGIN: 'https://fw.example', FW_CHATGPT_MODE: 'approved', FW_CHATGPT_PLAN_APPROVED: '1', FW_CHATGPT_CLIENT_ID: 'oaiapp_fest', FW_CHATGPT_TEST_URL: s.mock.url, TEST_MOCK: s.mock.url, ...extra });
  await pair(hosted(), async (t) => {
    for (const s of [t.a, t.b]) s.host = 'fw.example';
    const p = '/api/ai/chatgpt/', o = (body) => ({ body, headers: { origin: 'https://fw.example' } });
    await t.step('Callback ohne Anmeldung', 'GET', p + 'callback?state=a&code=b');
    await t.both((s) => s.login());
    await t.step('Gehostet Status', 'POST', p + 'status', o({}));
    const go = async () => { const r = await t.step('Gehostet Start', 'POST', p + 'start', o({})); [t.a, t.b].forEach((s, i) => { const q = new URL(r[i].json.url).searchParams; s.state = q.get('state'); s.mock.nonce = q.get('nonce'); }); };
    await go();
    await t.step('Abschluss am Callback vorbei', 'POST', p + 'finish', (s) => o({ state: s.state, code: 'c' }));
    await t.step('Callback falscher Host', 'GET', (s) => p + 'callback?state=' + s.state + '&code=b', { headers: { host: 'evil.example' } });
    await t.step('Callback falscher Zustand', 'GET', p + 'callback?state=a&code=b');
    await t.step('Callback fremder Client', 'GET', (s) => p + `callback?state=${s.state}&code=b&client_id=oaiapp_fremd`);
    await go(); t.set((m) => { m.grant = { scope: '' }; });
    await t.step('Callback abgelehnt', 'GET', (s) => p + `callback?state=${s.state}&code=b`);
    await go(); t.set((m) => { m.grant = {}; });
    await t.step('Callback verbunden', 'GET', (s) => p + `callback?state=x&state=${s.state}&code=a%20b%2B`); t.files('gehostet');
    await t.step('Gehostet verbunden', 'POST', p + 'status', o({}));
  });
  await pair(hosted({ FW_CHATGPT_PLAN_APPROVED: '' }), async (t) => {
    for (const s of [t.a, t.b]) s.host = 'fw.example';
    await t.both((s) => s.login());
    for (const a of ['status', 'start', 'finish', 'disconnect']) await t.step('Nicht freigegeben ' + a, 'POST', '/api/ai/chatgpt/' + a, { body: {}, headers: { origin: 'https://fw.example' } });
  });
}

/* ---------------- WorkOS und Kontolöschung ---------------- */
const verified = (extra = {}) => [200, { user: { object: 'user', id: 'user_1', email: 'Neu@B.de', email_verified: true, first_name: 'Ä', last_name: 'B', ...extra }, access_token: 'x.' + Buffer.from('{"sid":"session_1"}').toString('base64url') + '.y', refresh_token: 'y' }];
async function workos() {
  const env = (s) => ({ FW_PUBLIC_URL: 'https://fw.example/', WORKOS_CLIENT_ID: 'client_1', WORKOS_API_KEY: KEY, WORKOS_API_HOSTNAME: '127.0.0.1', WORKOS_API_HTTPS: 'false', WORKOS_API_PORT: new URL(s.mock.url).port, FW_WORKOS_TEST_URL: s.mock.url });
  await pair(env, async (t) => {
    for (const s of [t.a, t.b]) s.host = 'fw.example';
    const p = '/api/auth/workos/';
    await t.step('Login fremder Host', 'GET', p + 'login', { headers: { host: 'evil.example' } });
    await t.step('Login http weitergereicht', 'GET', p + 'login', { headers: { 'x-forwarded-proto': 'http' } });
    await t.step('Login fremde Herkunft', 'GET', p + 'login', { headers: { origin: 'https://evil.example' } });
    await t.step('Login mit Parametern', 'GET', p + 'login?x=1');
    await t.step('Login POST', 'POST', p + 'login', { body: {} });
    const begin = async () => {
      const r = await t.step('Login', 'GET', p + 'login', { headers: { 'x-forwarded-proto': 'https' } });
      [t.a, t.b].forEach((s, i) => { s.state = new URL(r[i].headers.location).searchParams.get('state'); s.proof = r[i].headers['set-cookie'][0].split(';')[0]; });
    };
    // Ohne ip_address: Bloods http-Paket gibt die Gegenstelle nicht heraus (bekannte Abweichung).
    const norm = Server.prototype.norm;
    for (const s of [t.a, t.b]) s.norm = function (v) { const c = norm.call(this, v); if (Array.isArray(c)) for (const e of c) if (e?.body) delete e.body.ip_address; return c; };
    const cb = (name, q = '', headers = {}) => t.step(name, 'GET', (s) => p + 'callback?state=' + s.state + q, (s) => ({ headers: { 'user-agent': 'Test/1 "ä"'.replace('ä', 'a'), cookie: [s.proof, s.cookie].filter(Boolean).join('; '), ...headers } }));
    t.set((m) => { m.workos = [verified()]; });
    await t.step('Callback leer', 'GET', p + 'callback');
    await t.step('Callback unbekannt', 'GET', p + 'callback?state=x&code=c');
    await begin(); await cb('Callback ohne Cookie', '&code=c', { cookie: 'a=b' });
    await cb('Callback doppelter Zustand', '&state=x&code=c');
    await cb('Callback Fehler', '&error=access_denied');
    await cb('Callback verbraucht', '&code=c');
    await begin(); await cb('Callback ohne Code');
    await begin(); await cb('Callback zwei Codes', '&code=a&code=b');
    for (const [name, reply] of Object.entries({ unbestätigt: verified({ email_verified: false }), 'ohne Mail': verified({ email: '' }), 'ohne Nutzer': [200, {}], 'kein JSON': [200, 'x'], 'anderer Typ': [200, { user: {} }, { 'content-type': 'text/plain' }],
      400: [400, { code: 'invalid_grant', message: 'x' }], 401: [401, {}], 302: [302, {}, { location: '/x' }], 'ungültige Mail': verified({ email: 'kaputt' }) })) {
      t.set((m) => { m.workos = [reply]; }); await begin(); await cb('Antwort ' + name, '&code=c');
    }
    t.set((m) => { m.workos = [[503, {}, { 'retry-after': '0' }], [0], verified()]; }); await begin();
    const fresh = await cb('Neue Adresse nach Wiederholung', '&code=c%20%2B%C3%A4');
    check('gleicher Idempotency-Key', [t.a, t.b].every((s) => s.mock.log.length === 3 && new Set(s.mock.log.map((e) => e.once)).size === 1));
    check('Noch kein Konto', fresh.every((x) => x.headers.location === '/#konto-neu' && !x.headers['set-cookie'].join().includes('fw_session')));
    [t.a, t.b].forEach((s, i) => { s.ticket = fresh[i].headers['set-cookie'][1].split(';')[0]; });
    const confirm = (name, body, cookie = true, headers = {}) => t.step(name, 'POST', p + 'confirm', (s) => ({ body, headers: { ...(cookie ? { cookie: s.ticket } : {}), ...headers } }));
    await confirm('Ohne Zustimmung', {}); await confirm('Zustimmung als Text', { consent: 'true' }); await confirm('Ohne Nachweis', { consent: true }, false);
    await confirm('Fremde Herkunft', { consent: true }, true, { origin: 'https://evil.example' }); await confirm('Falscher Typ', { consent: true }, true, { 'content-type': 'text/plain' });
    await t.step('Nachweis ist kein Zustand', 'GET', (s) => p + 'callback?code=c&state=' + encodeURIComponent('new:' + s.ticket.split('=')[1]), (s) => ({ headers: { cookie: s.ticket } }));
    const r = await confirm('Zustimmung', { consent: true }); await confirm('Zustimmung verbraucht', { consent: true });
    [t.a, t.b].forEach((s, i) => { s.cookie = r[i].headers['set-cookie'][0].split(';')[0]; });
    const me = await t.step('Angemeldet', 'GET', '/api/auth/me');
    check('Name übernommen', me.every((x) => x.json.user.name === 'Ä B' && x.json.user.email === 'neu@b.de'), me[1].text);
    [t.a, t.b].forEach((s, i) => { s.user = me[i].json.user.id; });
    await begin(); t.set((m) => { m.workos = [verified({ email: 'fremd@b.de' })]; }); await cb('Anderes Konto bei Anbieter', '&code=c');
    await begin(); const keep = [t.a.cookie, t.b.cookie]; for (const s of [t.a, t.b]) s.cookie = ''; await cb('Zwischendurch abgemeldet', '&code=c'); [t.a.cookie, t.b.cookie] = keep;
    t.set((m) => { m.workos = [verified({ first_name: null, last_name: '' })]; }); await begin(); const re = await cb('Erneut angemeldet', '&code=c');
    await t.step('Alte Sitzung beendet', 'GET', '/api/auth/me');
    [t.a, t.b].forEach((s, i) => { s.cookie = re[i].headers['set-cookie'][0].split(';')[0]; });

    const d = '/api/account/deletion-request', acc = (s, body, headers = {}) => ({ body, headers: { 'x-federwerk-account': s.user, ...headers } });
    await t.step('Löschung ohne Kopfzeile', 'POST', d, (s) => ({ body: { confirmAccountId: s.user } }));
    await t.step('Löschung fremdes Konto', 'POST', d, (s) => acc(s, { confirmAccountId: s.user }, { 'x-federwerk-account': 'u_x' }));
    await t.step('Löschung unbestätigt', 'POST', d, (s) => acc(s, {}));
    await t.step('Löschung null', 'POST', d, (s) => acc(s, 'null'));
    await t.step('Löschung falscher Typ', 'POST', d, (s) => acc(s, { confirmAccountId: s.user }, { 'content-type': 'text/plain' }));
    await t.step('Löschung GET', 'GET', d);
    await t.step('Löschung', 'POST', d, (s) => acc(s, { confirmAccountId: s.user }));
    const { DatabaseSync } = await import('node:sqlite');
    const rows = (s) => { const db = new DatabaseSync(s.data + '/auth.db', { readOnly: true }); const v = db.prepare('SELECT * FROM account_deletion_requests').all(); db.close(); return v; };
    const first = [rows(t.a), rows(t.b)];
    same('Löschung vermerkt', t.a.norm(first[0]), t.b.norm(first[1]));
    await t.step('Löschung doppelt', 'POST', d, (s) => acc(s, { confirmAccountId: s.user }));
    same('Erster Zeitpunkt bleibt', first[1], rows(t.b));
    const big = await t.b.call('POST', d, acc(t.b, { confirmAccountId: t.b.user, x: 'x'.repeat(1100) }));
    check('Löschung zu groß', big.status === 413, big.text);
    // Der Vergleich der ausgehenden Anfragen prueft Adresse und Kennung mit.
    await t.step('Abmelden beendet auch die Anbietersitzung', 'POST', '/api/auth/logout'); await t.step('danach abgemeldet', 'GET', '/api/auth/me');
    await t.step('Doppelt abmelden', 'POST', '/api/auth/logout');
    for (const s of [t.a, t.b]) { s.cookie = ''; }
    await t.step('Löschung ohne Sitzung', 'POST', d, { body: {} });
  });
  await pair(() => ({ FW_PUBLIC_URL: 'http://fw.example', WORKOS_CLIENT_ID: 'c', WORKOS_API_KEY: KEY }), async (t) => { for (const x of ['login', 'callback']) await t.step('WorkOS ohne https ' + x, 'GET', '/api/auth/workos/' + x); });
}

/* ---------------- Betrieb (nur Blood) ---------------- */
async function betrieb() {
  const one = async (env, run, wrap) => { const s = new Server('blood', env); s.wrap = wrap; await s.start(); try { await s.login(); await run(s); } finally { await s.stop(); } };
  const health = async (s) => { const t = Date.now(); const r = await s.call('GET', '/api/health'); return r.status === 200 ? Date.now() - t : 1e9; };
  const gpt = (s, body) => ({ body, headers: { origin: 'http://127.0.0.1:' + s.port } });

  // Selbst signiertes Zertifikat: die Anfrage mit dem Schluessel darf gar nicht erst ankommen.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fwtls-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', dir + '/k', '-out', dir + '/c'], { stdio: 'ignore' });
  let hits = 0;
  const tls = https.createServer({ key: fs.readFileSync(dir + '/k'), cert: fs.readFileSync(dir + '/c') }, (req, res) => { hits++; res.end('data: x\n\n'); });
  await new Promise((r) => tls.listen(0, '127.0.0.1', r));
  const url = 'https://127.0.0.1:' + tls.address().port;
  await one(() => ({ FW_AI_URL: url, FW_AI_KEY: KEY }), async (s) => {
    const r = await s.call('POST', '/api/ai/chat', chat('x'));
    check('Falsches Zertifikat abgelehnt', r.status === 502 && hits === 0, r.text);
  });
  // Gegenprobe: dieselbe Adresse mit vertrautem Zertifikat (CA-Datei nur fuer diesen Prozess ersetzt).
  const ca = fs.realpathSync(execFileSync('curl-config', ['--ca']).toString().trim());
  await one(() => ({ FW_AI_URL: url, FW_AI_KEY: KEY }), async (s) => {
    const r = await s.call('POST', '/api/ai/chat', chat('x'));
    check('Vertrautes Zertifikat angenommen', r.status === 200 && hits === 1, r.text);
  }, ['bwrap', ['--dev-bind', '/', '/', '--ro-bind', dir + '/c', ca, '--die-with-parent', binary]]);
  tls.close(); fs.rmSync(dir, { recursive: true });

  const env = (s) => ({ FW_AI_URL: s.mock.url, FW_AI_KEY: KEY, FW_CHATGPT_TEST_URL: s.mock.url });
  await one(env, async (s) => {
    const p = '/api/ai/chatgpt/', q = new URL((await s.call('POST', p + 'start', gpt(s, { port: 4321 }))).json.url).searchParams;
    s.mock.nonce = q.get('nonce');
    await s.call('POST', p + 'finish', gpt(s, { state: q.get('state'), code: 'c', client_id: 'oaiapp_t' }));
    const con = (await s.call('POST', p + 'status', gpt(s, {}))).json.connection;
    // Client geht waehrend chatgpt/send: das Konto darf nicht dauerhaft "beschaeftigt" bleiben.
    s.mock.answer = [200, 'data: x\n', 3000];
    const body = JSON.stringify({ connection: con, messages: [{ content: 'x' }] });
    const sock = net.connect(s.port, '127.0.0.1');
    sock.write(`POST ${p}send HTTP/1.1\r\nHost: 127.0.0.1:${s.port}\r\nOrigin: http://127.0.0.1:${s.port}\r\nCookie: ${s.cookie}\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\n\r\n${body}`);
    await wait(200);
    check('währenddessen beschäftigt', (await s.call('POST', p + 'status', gpt(s, {}))).status === 409);
    sock.resetAndDestroy();
    await wait(200);
    const freed = (await s.call('POST', p + 'status', gpt(s, {}))).status;
    check('nach Abbruch wieder frei', freed === 200, String(freed));

    // Mehr Streams als ein Konto darf: sauber 429, danach geht es weiter.
    const flood = Array.from({ length: 262 }, () => s.call('POST', '/api/ai/chat', chat('late:900')));
    const codes = (await Promise.all(flood)).map((r) => r.status);
    check('Obergrenze je Konto', codes.filter((c) => c === 200).length === 32 && codes.filter((c) => c === 429 || c === 503).length === 230, JSON.stringify(Object.groupBy(codes, String)).slice(0, 200));
    check('danach wieder frei', (await s.call('POST', '/api/ai/chat', chat('normal:1'))).status === 200);

    // Herunterfahren mit offenem Stream.
    const open = s.call('POST', '/api/ai/chat', chat('silent:body')).catch(() => 0);
    await wait(200);
    const t = Date.now(); s.proc.kill('SIGTERM');
    const code = await new Promise((r) => s.proc.once('exit', (c, sig) => r(sig || c)));
    check('Beendet sich mit offenem Stream', code === 0 && Date.now() - t < 7000, `${code} nach ${Date.now() - t} ms\n${s.out}`);
    await open;
    s.proc.once = (_e, f) => f();
  });

  // Ein einziger Prozessor: ein haengender Stream darf den Server nicht anhalten.
  await one(env, async (s) => {
    const open = [1, 2, 3, 4, 5].map(() => s.call('POST', '/api/ai/chat', chat('late:1200')));
    await wait(200);
    const ms = await health(s);
    check('1 CPU, 5 wartende Streams', ms < 200, ms + ' ms');
    await Promise.all(open);
    // Zum Vergleich, ohne Wertung: ein wartender Aufruf ueber den gemeinsamen Baustein net.send.
    const p = '/api/ai/chatgpt/', q = new URL((await s.call('POST', p + 'start', gpt(s, { port: 4321 }))).json.url).searchParams;
    s.mock.tokenReply = [500, {}, 1500];
    const slow = s.call('POST', p + 'finish', gpt(s, { state: q.get('state'), code: 'c', client_id: 'oaiapp_t' }));
    await wait(200);
    console.log('  1 CPU, 1 wartender net.send: /api/health braucht', await health(s), 'ms');
    await slow;
  }, ['taskset', ['-c', '0', binary]]);
}

const only = process.argv[3];
for (const [name, fn] of Object.entries({ aiChat, chatgpt, workos, betrieb })) if (!only || only === name) { console.log('== ' + name); await fn(); }
console.log(`${passed} gleich, ${failures.length} Abweichungen`);
process.exit(failures.length ? 1 : 0);
