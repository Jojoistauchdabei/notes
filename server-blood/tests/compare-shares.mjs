// Schickt dieselben Anfragen an den Node-Server (.ref/server) und den Blood-Port und
// vergleicht Status und Antworttext samt Feldreihenfolge. Zufaellige Kennungen und Zeiten
// werden je Seite in der Reihenfolge ihres Auftretens benannt.
//   node compare.mjs /tmp/shares-server
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import http from 'node:http';
import net from 'node:net';

const here = dirname(fileURLToPath(import.meta.url));
const binary = process.argv[2] || '/tmp/shares-server';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let same = 0; const diffs = [], expected = [];

const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });

class Side {
  constructor(name, cmd, args) { Object.assign(this, { name, cmd, args, dir: mkdtempSync(join(tmpdir(), `fwcmp-${name}-`)), v: {} }); }
  async start() {
    this.port = await freePort(); this.names = new Map(); this.n = 0;
    mkdirSync(join(this.dir, 'files'), { recursive: true });
    this.proc = spawn(this.cmd, this.args, { stdio: ['ignore', 'ignore', 'pipe'], env: { PATH: process.env.PATH, FW_DATA_DIR: this.dir, FW_FILES_DIR: join(this.dir, 'files'), FW_APP_DIR: this.dir, FW_HOST: '127.0.0.1', FW_PORT: String(this.port), FW_SESSION_SECRET: 'x' } });
    this.err = ''; this.proc.stderr.on('data', (d) => { this.err += d; });
    for (let i = 0; i < 100; i++) { try { await this.req('GET', '/api/health'); return; } catch { await sleep(50); } }
    throw new Error(`${this.name} startet nicht: ${this.err}`);
  }
  async stop() { const gone = new Promise((r) => this.proc.once('exit', r)); this.proc.kill('SIGTERM'); await gone; }
  // Kopf sofort, Rumpf in zwei Teilen: dazwischen laeuft `between`.
  req(method, path, { body, headers = {}, between } = {}) {
    return new Promise((resolve, reject) => {
      const data = body === undefined ? null : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
      const h = { ...headers }; if (data) { h['Content-Type'] = 'application/json'; h['Content-Length'] = data.length; }
      const r = http.request({ host: '127.0.0.1', port: this.port, method, path, headers: h, agent: false }, (res) => {
        const parts = []; res.on('data', (c) => parts.push(c)); res.on('error', reject);
        res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(parts).toString(), headers: res.headers }));
      });
      r.on('error', reject);
      if (!data) return r.end();
      if (!between) return r.end(data);
      r.write(data.subarray(0, 5)); setTimeout(async () => { try { await between(); r.end(data.subarray(5)); } catch (e) { reject(e); } }, 150);
    });
  }
  mask(t) {
    const name = (kind) => (m) => { const k = kind + m; if (!this.names.has(k)) this.names.set(k, `<${kind}${++this.n}>`); return this.names.get(k); };
    return t.replace(/\b[ug]_[0-9a-f]{24,32}\b/g, name('id')).replace(/\bow_[0-9a-f]{32}\b/g, name('copy')).replace(/(?<=["/])s[a-z0-9]{11}(?=["/])/g, name('share'))
      .replace(/"[A-Za-z0-9_-]{43}"/g, name('token')).replace(/Gast [0-9a-f]{6}/g, name('gast')).replace(/\b1[789]\d{11}\b/g, '<ms>');
  }
  sql(q, ...a) { const d = new DatabaseSync(join(this.dir, 'social.db')); try { d.exec('PRAGMA busy_timeout=3000'); return /^select/i.test(q) ? d.prepare(q).all(...a) : d.prepare(q).run(...a); } finally { d.close(); } }
}
const node = new Side('node', process.execPath, [join(here, '../.ref/server/index.js')]);
const blood = new Side('blood', binary, []);
const sides = [node, blood];

// `spec(side)` liefert [method, path, options]; `keep` merkt sich Werte aus der Antwort.
async function both(label, spec, keep, known) {
  const [a, b] = await Promise.all(sides.map(async (s) => {
    const [m, p, o] = spec(s);
    let r; try { r = await s.req(m, p, o); } catch (e) { r = { status: 0, text: e.code || String(e), headers: {} }; }
    if (keep) { try { keep(s.v, JSON.parse(r.text), r); } catch { /* Fehlerantwort */ } }
    return { status: r.status, text: s.mask(r.text), type: r.headers['content-type'], cache: r.headers['cache-control'] };
  }));
  const x = JSON.stringify(a), y = JSON.stringify(b);
  // Gleiche Millisekunde = gleicher Sortierschluessel; die Listen brauchen Abstand.
  await sleep(2);
  if (x === y) { same++; return a; }
  (known ? expected : diffs).push(`${label}${known ? ` [${known}]` : ''}\n   node  ${x.slice(0, 400)}\n   blood ${y.slice(0, 400)}`);
  return a;
}
const must = (label, r, status) => { if (r.status !== status) diffs.push(`${label}: Node antwortet ${r.status}, erwartet ${status}: ${r.text.slice(0, 200)}`); };
const own = (v) => ({ cookie: v.owner });
const bearer = (t) => ({ Authorization: 'Bearer ' + t });
const later = Date.now() + 3600000;

async function account(mail, key) {
  must('Konto ' + mail, await both('Konto ' + mail, () => ['POST', '/api/auth/register', { body: { email: mail, password: 'passwort123', name: 'N' } }], (v, d, r) => { v[key] = r.headers['set-cookie'][0].split(';')[0]; v[key + 'Id'] = d.user.id; }), 201);
}
async function guest(key, input, path = '/api/guest-shares', who = 'owner') {
  must('Einladung ' + key, await both('Einladung ' + key, (s) => ['POST', typeof path === 'function' ? path(s.v) : path, { headers: { cookie: s.v[who] }, body: input }], (v, d) => { v[key] = { inv: d.invitationToken, share: d.share.shareId, copy: d.copy && d.copy.id }; }), 201);
  must('Beitritt ' + key, await both('Beitritt ' + key, (s) => ['POST', '/api/guest/join', { body: { invitationToken: s.v[key].inv } }], (v, d) => { v[key].token = d.token; v[key].until = d.expiresAt; }), 200);
}

try {
  await Promise.all(sides.map((s) => s.start()));
  await account('o@example.org', 'owner'); await account('g@example.org', 'other');

  // ---- Freigaben ----
  const bodies = ['', 'null', '[]', '5', '"x"', '{', '{}', '{"bookId":"b1"}', '{"bookId":7.50}', '{"bookId":["a",["b",null]]}', '{"bookId":{}}', '{"bookId":true,"title":1e21}',
    JSON.stringify({ bookId: 'x'.repeat(65) }), JSON.stringify({ bookId: 'ä'.repeat(64) }), JSON.stringify({ bookId: '😀'.repeat(33) }),
    JSON.stringify({ bookId: 'b', title: '"\\\u0001\u007f\u2028ä😀/<>\n', ownerName: 'ö'.repeat(70), mode: 'edit', pageId: 'p'.repeat(70), snapshot: '{"a":1}' }),
    JSON.stringify({ bookId: 'b', title: 'x'.repeat(200), mode: ['edit'], pageId: 0, expiresAt: 0 }), JSON.stringify({ bookId: 'b', mode: 'EDIT', expiresAt: '' }),
    JSON.stringify({ bookId: 'b', snapshot: 'x'.repeat(512 * 1024 + 1) }), JSON.stringify({ bookId: 'b', snapshot: { a: 1 } }),
    '{"bookId":"b","expiresAt":1e400}', '{"bookId":"b","expiresAt":1.5}', '{"bookId":"b","expiresAt":"abc"}', '{"bookId":"b","expiresAt":true}', '{"bookId":"b","expiresAt":[]}', '{"bookId":"b","expiresAt":-1}',
    `{"bookId":"b","expiresAt":"${later}"}`, `{"bookId":"b","expiresAt":[${later}]}`, `{"bookId":"b","expiresAt":${later}.0}`, '{"bookId":"b","bookId":"zwei"}', '{"bookId":"b","expiresAt":1e19}'];
  for (const b of bodies) await both('POST /api/shares ' + b.slice(0, 90), (s) => ['POST', '/api/shares', { headers: own(s.v), body: b }]);
  await both('ohne Sitzung', () => ['POST', '/api/shares', { body: { bookId: 'b' } }]);
  for (const [k, mode] of [['sr', 'read'], ['se', 'edit'], ['sp', 'read']]) await both('Freigabe ' + k, (s) => ['POST', '/api/shares', { headers: own(s.v), body: { bookId: 'b1', title: 'T', mode, snapshot: '{}' } }], (v, d) => { v[k] = d.share.shareId; });
  for (const p of ['/api/shares/', '/api/shares/x/y', '/api/shares//events', '/api/shares/a%2Fb', '/api/shares/x/events/', '/api/shares/x?y=1', '/api/shares/sunbekannt00']) for (const m of ['GET', 'POST', 'DELETE']) await both(m + ' ' + p, (s) => [m, p, { headers: own(s.v) }], null, p.includes('%2F') && 'HTTP-Schicht weist %2F mit 400 ab');
  const S = (k, rest = '') => (s) => '/api/shares/' + s.v[k] + rest;
  for (const who of ['owner', 'other']) {
    const H = (s) => ({ cookie: s.v[who] });
    await both(who + ' liest', (s) => ['GET', S('sr')(s), { headers: H(s) }]);
    for (const m of ['PUT', 'POST']) await both(who + ' ' + m, (s) => [m, S('sr')(s), { headers: H(s), body: {} }]);
    for (const kind of ['hello', 'heartbeat', 'bye', 'cursor', 'stroke-add', 'stroke-del', 'text-upsert', 'text-del', 'sync-request', 'sync-state', 'sync-chunk', 'boese', '', 5, ['cursor'], ['a', 'b'], null, { a: 1 }])
      for (const k of ['sr', 'se']) await both(`${who} ${k} ${JSON.stringify(kind)}`, (s) => ['POST', S(k, '/events')(s), { headers: H(s), body: { kind, payload: { a: 1 }, userName: 'Ü'.repeat(70), userColor: '#1234567890abcdefgh' } }]);
  }
  for (const pl of ['1.0', '-0', '0', '1e400', '1E3', '0.1e-7', '123456789012345678901234567890', 'true', 'false', 'null', '""', '"roh"', '[]', '[1.50,"\\u00e4\\/\\u2028\\u0007\\b"]', '{"b":1,"10":2,"9":3,"b":{"z":0.30000000000000004}}', '{"":1,"01":2,"4294967294":3,"4294967295":4,"-1":5}'])
    await both('Payload ' + pl, (s) => ['POST', S('se', '/events')(s), { headers: own(s.v), body: `{"kind":"cursor","payload":${pl}}` }]);
  await both('Payload zu gross', (s) => ['POST', S('se', '/events')(s), { headers: own(s.v), body: { kind: 'cursor', payload: 'x'.repeat(256 * 1024 + 1) } }]);
  await both('Payload an der Grenze', (s) => ['POST', S('sp', '/events')(s), { headers: own(s.v), body: { kind: 'cursor', payload: 'ä'.repeat(128 * 1024) } }]);
  for (const q of ['', '?after=0', '?after=3', '?after=abc&limit=2', '?limit=0', '?limit=-5', '?limit=1.5', '?limit=2.0', '?limit=1e9', '?after=1e400', '?after=-1e400&limit=1', '?after=%203%20&limit=+2', '?after=2.5', '?limit=2&limit=5'])
    await both('Ereignisse ' + q, (s) => ['GET', S('se', '/events')(s) + q, { headers: own(s.v) }]);
  await both('Liste', (s) => ['GET', '/api/shares', { headers: own(s.v) }]);
  await both('leere Liste', (s) => ['GET', '/api/shares', { headers: { cookie: s.v.other } }]);
  for (const b of ['{}', 'null', '[]', '{', '{"mode":"edit"}', '{"mode":"quatsch"}', '{"mode":""}', `{"expiresAt":${later}}`, '{"expiresAt":null}', '{"expiresAt":"abc"}', '{"expiresAt":1e400}', '{"expiresAt":1.5}', '{"revoked":0}', '{"revoked":null}'])
    for (const who of ['owner', 'other']) await both(`PATCH ${who} ${b}`, (s) => ['PATCH', S('sp')(s), { headers: { cookie: s.v[who] }, body: b }]);
  await both('PATCH Ablauf vorbei', (s) => ['PATCH', S('sp')(s), { headers: own(s.v), body: { expiresAt: 5 } }]);
  await both('danach abgelaufen', (s) => ['PATCH', S('sp')(s), { headers: own(s.v), body: { expiresAt: later } }]);
  await both('fremd widerrufen', (s) => ['DELETE', S('se')(s), { headers: { cookie: s.v.other } }]);

  // ---- Live-Kanal mit Freigabe ----
  for (const q of ['?share=sunbekannt00', '?share=x%09y']) await both('/api/events' + q, (s) => ['GET', '/api/events' + q, { headers: own(s.v) }]);
  await both('/api/events abgelaufen', (s) => ['GET', '/api/events?share=' + s.v.sp, { headers: own(s.v) }]);
  const live = await Promise.all(sides.map(async (s) => {
    const open = (cookie, q) => new Promise((ok, no) => { const o = { got: '' }; const r = http.get({ host: '127.0.0.1', port: s.port, path: '/api/events' + q, headers: { cookie }, agent: false }, (res) => { o.type = `${res.statusCode} ${res.headers['content-type']}`; res.on('data', (d) => { o.got += d; }); res.on('error', () => {}); o.end = () => r.destroy(); ok(o); }); r.on('error', no); });
    const a = await open(s.v.owner, '?share=' + s.v.se), b = await open(s.v.other, '?channels=share_events&share=' + s.v.se), c = await open(s.v.other, '?channels=share_events&share=' + s.v.sr), d = await open(s.v.owner, '?channels=');
    await sleep(200);
    await s.req('POST', '/api/shares/' + s.v.se + '/events', { headers: { cookie: s.v.other }, body: { kind: 'cursor', payload: {} } });
    await s.req('POST', '/api/shares', { headers: own(s.v), body: { bookId: 'live' } });
    await sleep(300);
    const out = [a, b, c, d].map((o) => { o.end(); return [o.type, ...o.got.split('\n').filter((l) => l.startsWith('data:')).map((l) => s.mask(l))]; });
    return JSON.stringify(out);
  }));
  if (live[0].replaceAll('; charset=utf-8', '') === live[1]) { same++; expected.push('Live-Kanal: Content-Type ohne "; charset=utf-8" (server.blood)'); } else diffs.push(`Live-Kanal\n   node  ${live[0]}\n   blood ${live[1]}`);
  // Gleiche Seite bekommt kein Echo. Ist derselbe Login noch in einem anderen
  // Tab offen, muessen beide Tabs das Event erhalten (gemeinsamer Sync-Stand).
  const pageEcho = await Promise.all(sides.map(async (s) => {
    const open = (client) => new Promise((ok, no) => {
      const o = { got: '' };
      const r = http.get({ host: '127.0.0.1', port: s.port,
        path: `/api/events?channels=share_events&share=${s.v.se}&client=${client}`,
        headers: { cookie: s.v.owner }, agent: false }, (res) => {
        o.type = `${res.statusCode} ${res.headers['content-type']}`;
        res.on('data', (d) => { o.got += d; }); res.on('error', () => {});
        o.end = () => r.destroy(); ok(o);
      });
      r.on('error', no);
    });
    const hasEvent = (o) => o.got.includes('event: share-event\n');
    const wait = async (o, want) => {
      for (let i = 0; i < 20; i++) { if (hasEvent(o) === want) return; await sleep(10); }
    };
    const first = open('0123456789abcdef0123456789abcdef');
    const a = await first; await sleep(100);
    await s.req('POST', '/api/shares/' + s.v.se + '/events', {
      headers: { cookie: s.v.owner, 'X-Federwerk-Client': '0123456789abcdef0123456789abcdef' },
      body: { kind: 'cursor', payload: {} },
    });
    await sleep(200);
    const firstSilent = !hasEvent(a);
    const second = open('fedcba9876543210fedcba9876543210');
    const b = await second; await sleep(100);
    await s.req('POST', '/api/shares/' + s.v.se + '/events', {
      headers: { cookie: s.v.owner, 'X-Federwerk-Client': '0123456789abcdef0123456789abcdef' },
      body: { kind: 'cursor', payload: {} },
    });
    await wait(a, true); await wait(b, true);
    const beforeClose = (b.got.match(/event: share-event\n/g) || []).length;
    a.end(); await sleep(100);
    await s.req('POST', '/api/shares/' + s.v.se + '/events', {
      headers: { cookie: s.v.other }, body: { kind: 'cursor', payload: {} },
    });
    for (let i = 0; i < 20 && (b.got.match(/event: share-event\n/g) || []).length === beforeClose; i++) await sleep(10);
    const secondTabSurvived = (b.got.match(/event: share-event\n/g) || []).length === beforeClose + 1;
    const out = [firstSilent, hasEvent(a), hasEvent(b), secondTabSurvived];
    b.end();
    return out;
  }));
  if (JSON.stringify(pageEcho[0]) === JSON.stringify(pageEcho[1]) && pageEcho[0].every(Boolean)) {
    same++;
  } else diffs.push(`Echo der eigenen Seite\n   node  ${JSON.stringify(pageEcho[0])}\n   blood ${JSON.stringify(pageEcho[1])}`);
  await both('widerrufen', (s) => ['DELETE', S('se')(s), { headers: own(s.v) }]);
  for (const m of ['GET', 'PATCH', 'DELETE']) await both('nach Widerruf ' + m, (s) => [m, S('se')(s), { headers: own(s.v), body: m === 'GET' ? undefined : { revoked: false } }]);
  await both('/api/events widerrufen', (s) => ['GET', '/api/events?share=' + s.v.se, { headers: own(s.v) }]);

  // ---- Gastfreigaben ----
  await account('q@example.org', 'strict');
  const g = { bookId: 'b1', pageId: 'p1', mode: 'read', expiresAt: later, snapshot: '{"strokes":[]}', title: 'G' };
  for (const x of [{ expiresAt: null }, { expiresAt: undefined }, { expiresAt: later + 0.5 }, { expiresAt: Date.now() + 8 * 86400000 }, { expiresAt: 1 }, { mode: 'x' }, { mode: ['read'] }, { pageId: 5 }, { pageId: '' }, { pageId: 'x'.repeat(65) }, { bookId: '' }, { bookId: 'x'.repeat(65) }, { expiresAt: String(later) }])
    await both('Einladung ' + JSON.stringify(x), (s) => ['POST', '/api/guest-shares', { headers: { cookie: s.v.strict }, body: { ...g, ...x } }]);
  for (const x of ['', 'null', '[]', '{']) await both('Einladung ' + x, (s) => ['POST', '/api/guest-shares', { headers: { cookie: s.v.strict }, body: x }]);
  for (let i = 0; i < 6; i++) await both('Tageskontingent ' + i, (s) => ['POST', '/api/guest-shares', { headers: { cookie: s.v.strict }, body: g }]);
  await guest('gr', g); await guest('ge', { ...g, mode: 'edit' }); await guest('gx', g);
  for (const s of sides) if (Math.abs(s.v.ge.until - later) > 0) diffs.push(s.name + ': Sitzung ueberlebt die Einladung');
  await guest('long', { ...g, expiresAt: Date.now() + 6 * 86400000 });
  if (Math.abs(node.v.long.until - blood.v.long.until) > 3000 || blood.v.long.until > Date.now() + 4 * 3600000) diffs.push('Sitzungsdauer weicht ab');
  for (const b of ['', 'null', '[]', '{', '{"invitationToken":5}', '{"invitationToken":""}', JSON.stringify({ invitationToken: 'A'.repeat(43) }), JSON.stringify({ invitationToken: 'A'.repeat(42) + '\n' })]) await both('Beitritt ' + b, () => ['POST', '/api/guest/join', { body: b }]);
  await both('Beitritt zu gross', () => ['POST', '/api/guest/join', { body: { invitationToken: 'A'.repeat(5000) } }], null, 'Node trennt die Verbindung');
  const authz = [undefined, 'Bearer', 'Bearer x', 'bearer T', 'Bearer  T', 'Basic T', 'Bearer T x', 'Bearer T'];
  for (const a of authz) await both('Authorization ' + a, (s) => ['GET', '/api/guest/share', { headers: a === undefined ? {} : { Authorization: a.replace('T', s.v.gr.token) } }]);
  await both('Einladung ist keine Sitzung', (s) => ['GET', '/api/guest/share', { headers: bearer(s.v.gr.inv) }]);
  for (const k of ['gr', 'ge']) for (const p of ['/api/guest/share', '/api/guest/events', '/api/guest/events?share=x&after=0&limit=1', '/api/guest-web/content', '/api/guest-web/status', '/api/guest-office/content', '/api/guest/quatsch', '/api/docs', '/api/files', '/api/shares', '/api/events', '/api/auth/me', '/api/guest-shares', '/api/shared-office', '/api/mcp'])
    for (const m of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) await both(`Gast ${k} ${m} ${p}`, (s) => [m, p, { headers: bearer(s.v[k].token), body: m === 'GET' ? undefined : {} }]);
  const st = { id: 's1', tool: 'pen', width: 1.50, points: [{ x: 1, y: 2.25 }], updatedAt: 9e15 };
  const ev = [
    ['stroke-add', { pageId: 'p1', stroke: st, isOwner: true, sender: 'x' }], ['stroke-add', { pageId: 'fremd', stroke: st }], ['stroke-add', { pageId: 'p1' }], ['stroke-add', { pageId: 'p1', stroke: 'abc' }],
    ['stroke-add', { pageId: 'p1', stroke: { ...st, id: 5 } }], ['stroke-add', { pageId: 'p1', stroke: { ...st, id: 'x'.repeat(129) } }], ['stroke-add', { pageId: 'p1', stroke: { ...st, id: '😀'.repeat(64) } }],
    ['stroke-add', { pageId: 'p1', stroke: { ...st, points: [null] } }], ['stroke-add', { pageId: 'p1', stroke: { ...st, points: [[1, 2]] } }], ['stroke-add', { pageId: 'p1', stroke: { ...st, points: [{ x: '1', y: 2 }] } }], ['stroke-add', { pageId: 'p1', stroke: { ...st, points: {} } }],
    ['stroke-add', { pageId: 'p1', stroke: { ...st, points: Array(20001).fill({ x: 1, y: 1 }) } }], ['stroke-add', { stroke: st }],
    ['text-upsert', { pageId: 'p1', text: { id: 't', html: '<b>ä</b>' } }], ['text-upsert', { pageId: 'p1', text: { id: 't' } }], ['text-upsert', { pageId: 'p1', text: { id: 't', html: 'x'.repeat(20001) } }], ['text-upsert', { pageId: 'p1', text: [] }],
    ['text-del', { pageId: 'p1', ids: ['a'] }], ['text-del', { pageId: 'p1', ids: [1] }], ['stroke-del', { pageId: 'p1', ids: Array(1001).fill('a') }], ['stroke-del', { pageId: 'p1', ids: 'a' }], ['stroke-del', { pageId: 'p1', ids: [] }],
    ['sync-state', {}], ['sync-chunk', null], ['cursor', { x: 1, 5: 1, pageId: 'fremd', isOwner: true }], ['cursor', null], ['cursor', []], ['cursor', 5], ['cursor', 'null'], ['cursor', '{"a":1.0}'], ['cursor', '{'], ['hello', {}], ['nein', {}], [null, {}], [7, {}], [undefined, {}],
  ];
  for (const k of ['gr', 'ge']) for (const [kind, payload] of ev) await both(`Gast ${k} ${JSON.stringify([kind, payload]).slice(0, 90)}`, (s) => ['POST', '/api/guest/events', { headers: bearer(s.v[k].token), body: { kind, payload } }]);
  for (const b of ['', 'null', '[]', '{']) await both('Gastereignis ' + b, (s) => ['POST', '/api/guest/events', { headers: bearer(s.v.ge.token), body: b }]);
  await both('Gastereignis zu gross', (s) => ['POST', '/api/guest/events', { headers: bearer(s.v.ge.token), body: { x: 'x'.repeat(301 * 1024) } }], null, 'Node trennt die Verbindung');
  for (const k of ['gr', 'ge']) await both('Eigentuemer liest Gastereignisse', (s) => ['GET', '/api/shares/' + s.v[k].share + '/events', { headers: own(s.v) }]);
  await both('Gastliste', (s) => ['GET', '/api/guest-shares', { headers: own(s.v) }]);
  await both('Leselink aufwerten', (s) => ['PATCH', '/api/shares/' + s.v.gr.share, { headers: own(s.v), body: { mode: 'edit' } }]);
  must('Leselink bleibt Leselink', await both('Leselink bleibt Leselink', (s) => ['POST', '/api/guest/events', { headers: bearer(s.v.gr.token), body: { kind: 'stroke-add', payload: ev[0][1] } }]), 403);
  await both('Gastliste nach Aufwertung', (s) => ['GET', '/api/guest-shares', { headers: own(s.v) }]);
  await both('herabstufen', (s) => ['PATCH', '/api/shares/' + s.v.ge.share, { headers: own(s.v), body: { mode: 'read' } }]);
  must('Herabstufung wirkt', await both('Herabstufung wirkt', (s) => ['POST', '/api/guest/events', { headers: bearer(s.v.ge.token), body: { kind: 'stroke-add', payload: ev[0][1] } }]), 403);

  // ---- langsame Uploads: Recht erlischt, waehrend der Rumpf noch laeuft ----
  await both('Widerruf waehrend des Uploads', (s) => ['POST', '/api/guest/events', { headers: bearer(s.v.gx.token), body: { kind: 'cursor', payload: {} }, between: () => s.req('DELETE', '/api/shares/' + s.v.gx.share, { headers: own(s.v) }) }]).then((r) => must('Widerruf waehrend des Uploads', r, 403));
  for (const s of sides) if (s.sql('SELECT 1 FROM share_events WHERE share_id=?', s.v.gx.share).length) diffs.push(s.name + ': Ereignis trotz Widerruf gespeichert');
  for (const [p, b] of [['/api/shares', { bookId: 'langsam' }], ['/api/guest-shares', { ...g, bookId: 'langsam' }], ['/api/shared-office', { ...g, bookId: 'langsam', text: 'x' }]]) {
    await both('neue Sitzung', () => ['POST', '/api/auth/login', { body: { email: 'g@example.org', password: 'passwort123' } }], (v, d, r) => { v.temp = r.headers['set-cookie'][0].split(';')[0]; });
    must('Abmeldung waehrend ' + p, await both('Abmeldung waehrend ' + p, (s) => ['POST', p, { headers: { cookie: s.v.temp }, body: b, between: () => s.req('POST', '/api/auth/logout', { headers: { cookie: s.v.temp } }) }]), 401);
  }
  for (const s of sides) if (s.sql("SELECT 1 FROM shares WHERE book_id='langsam'").length) diffs.push(s.name + ': Freigabe trotz Abmeldung');
  for (const s of sides) { s.sql('UPDATE guest_sessions SET expires_at=? WHERE guest_id IN (SELECT guest_id FROM guest_sessions JOIN guest_invites ON guest_invites.token_hash=invite_hash WHERE share_id=?)', Date.now() - 1, s.v.ge.share); s.sql('UPDATE guest_invites SET expires_at=? WHERE share_id=?', Date.now() - 1, s.v.gr.share); }
  for (const k of ['gr', 'ge', 'gx']) { await both('abgelaufen ' + k, (s) => ['GET', '/api/guest/share', { headers: bearer(s.v[k].token) }]); await both('Beitritt nach Ende ' + k, (s) => ['POST', '/api/guest/join', { body: { invitationToken: s.v[k].inv } }]); }

  // ---- Webseite ----
  await account('w@example.org', 'web');
  const web = { bookId: 'w', title: 'Mathe', revision: 4, source: '<h1>Ü</h1>\u2028', expiresAt: later, mode: 'edit', previous: 'secret' };
  for (const x of [{ source: 5 }, { source: undefined }, { source: 'x'.repeat(512 * 1024 + 1) }, { revision: 0 }, { revision: 1.5 }, { revision: '4' }, { bookId: 5 }, { bookId: '' }, { expiresAt: 0 }]) await both('Webfreigabe ' + JSON.stringify(x).slice(0, 60), (s) => ['POST', '/api/guest-web-shares', { headers: { cookie: s.v.web }, body: { ...web, ...x } }]);
  await guest('w', web, '/api/guest-web-shares', 'web');
  await both('GET Webfreigaben', (s) => ['GET', '/api/guest-web-shares', { headers: { cookie: s.v.web } }]);
  for (const p of ['/api/guest-web/content', '/api/guest-web/status', '/api/guest-web/x', '/api/guest/events', '/api/guest/share', '/api/guest-office/content']) for (const m of ['GET', 'POST', 'PUT']) await both(`Webgast ${m} ${p}`, (s) => [m, p, { headers: bearer(s.v.w.token), body: m === 'GET' ? undefined : { source: 'x' } }]);
  await both('Webliste', (s) => ['GET', '/api/guest-shares', { headers: { cookie: s.v.web } }]);
  await both('Webwiderruf', (s) => ['DELETE', '/api/shares/' + s.v.w.share, { headers: { cookie: s.v.web } }]);
  must('Web nach Widerruf', await both('Web nach Widerruf', (s) => ['GET', '/api/guest-web/content', { headers: bearer(s.v.w.token) }]), 403);

  // ---- Textkopie ----
  await account('t@example.org', 'office');
  const doc = { bookId: 'd', title: 'Arbeit', text: 'Anfang ä', mode: 'edit', expiresAt: later, ownerName: 'L', hidden: 'secret' };
  const T = (s) => ({ cookie: s.v.office });
  for (const x of [{ bookId: 5 }, { bookId: '' }, { text: undefined }, { text: 'x'.repeat(512 * 1024 + 1) }, { mode: undefined }, { expiresAt: 5 }]) await both('Kopie ' + JSON.stringify(x).slice(0, 60), (s) => ['POST', '/api/shared-office', { headers: T(s), body: { ...doc, ...x } }]);
  await guest('te', doc, '/api/shared-office', 'office');
  const C = (s, rest = '') => '/api/shared-office/' + s.v.te.copy + rest;
  await guest('tr', { mode: 'read', expiresAt: later }, (v) => '/api/shared-office/' + v.te.copy + '/invite', 'office');
  await both('Kopie ohne Titel', (s) => ['POST', '/api/shared-office', { headers: T(s), body: { ...doc, title: 0, bookId: 'd2' } }]);
  for (const q of ['', '?bookId=', '?bookId=d', '?bookId=nein']) await both('Kopien ' + q, (s) => ['GET', '/api/shared-office' + q, { headers: T(s) }]);
  for (const rest of ['', '/links', '/invite', '/x', '/links/']) for (const m of ['GET', 'POST', 'DELETE']) await both(`Kopie ${m} ${rest}`, (s) => [m, C(s, rest), { headers: T(s), body: m === 'GET' ? undefined : 'null' }]);
  for (const [m, rest, b] of [['GET', ''], ['GET', '/links'], ['PUT', '', { text: 'x', baseRevision: 1 }], ['POST', '/invite', { mode: 'edit', expiresAt: later }]]) must('fremd', await both(`fremdes Konto ${m} ${rest}`, (s) => [m, C(s, rest), { headers: { cookie: s.v.other }, body: b }]), 404);
  await both('kaputte ID', (s) => ['GET', '/api/shared-office/ow_XYZ', { headers: T(s) }]);
  await both('unbekannte ID', (s) => ['GET', '/api/shared-office/ow_' + '0'.repeat(32), { headers: T(s) }]);
  for (const k of ['te', 'tr']) for (const m of ['GET', 'POST', 'DELETE']) await both(`Textgast ${k} ${m}`, (s) => [m, '/api/guest-office/content', { headers: bearer(s.v[k].token), body: m === 'GET' ? undefined : {} }]);
  for (const k of ['te', 'tr']) for (const p of ['/api/guest/events', '/api/guest/share', '/api/guest-web/content', '/api/shared-office', '/api/docs']) await both(`Textgast ${k} ${p}`, (s) => ['GET', p, { headers: bearer(s.v[k].token) }]);
  for (const b of ['', 'null', '{', '{}', { text: 'x' }, { text: 5, baseRevision: 1 }, { text: 'x', baseRevision: '1' }, { text: 'x', baseRevision: 1.5 }, { text: 'x', baseRevision: 0 }, { text: 'x', baseRevision: 9 }, { text: 'Neu "ä"', baseRevision: 1 }, { text: 'x', baseRevision: 1 }])
    for (const k of ['tr', 'te']) await both(`Textgast ${k} PUT ${JSON.stringify(b)}`, (s) => ['PUT', '/api/guest-office/content', { headers: bearer(s.v[k].token), body: b }]);
  for (const b of [{ text: 'alt', baseRevision: 1 }, { text: 'neu', baseRevision: 2 }, { text: 5 }]) await both('Eigentuemer PUT', (s) => ['PUT', C(s), { headers: T(s), body: b }]);
  const race = await Promise.all(sides.map(async (s) => (await Promise.all(Array.from({ length: 12 }, (_, i) => s.req('PUT', '/api/guest-office/content', { headers: bearer(s.v.te.token), body: { text: 'R' + i, baseRevision: 3 } })))).map((r) => r.status).sort().join()));
  if (race[0] === race[1] && race[0].startsWith('200,409')) same++; else diffs.push('Wettlauf ' + race.join(' | '));
  must('Widerruf waehrend Text-Upload', await both('Widerruf waehrend Text-Upload', (s) => ['PUT', '/api/guest-office/content', { headers: bearer(s.v.te.token), body: { text: 'spaet', baseRevision: 4 }, between: () => s.req('DELETE', '/api/shares/' + s.v.te.share, { headers: T(s) }) }]), 403);
  await both('andere Einladung lebt', (s) => ['GET', '/api/guest-office/content', { headers: bearer(s.v.tr.token) }], null, 'Gewinner des Wettlaufs ist Zufall');
  for (const s of sides) s.sql('UPDATE shares SET expires_at=? WHERE share_id=?', Date.now() - 1, s.v.tr.share);
  await both('Ablauf sperrt Textgast', (s) => ['GET', '/api/guest-office/content', { headers: bearer(s.v.tr.token) }]);
  await both('Links nach Ablauf', (s) => ['GET', C(s, '/links'), { headers: T(s) }]);

  // Gespeicherter Zustand: Hashes, Groessen und jede Zeile muessen gleich aussehen.
  for (const q of ['SELECT book_id,owner_name,title,mode,page_id,typeof(expires_at) t,revoked,length(snapshot) n FROM shares ORDER BY rowid', 'SELECT kind,user_color,payload FROM share_events ORDER BY seq', 'SELECT mode,length(token_hash) n FROM guest_invites ORDER BY rowid', 'SELECT source,revision FROM guest_web_snapshots', 'SELECT book_id,title,revision FROM shared_office_documents ORDER BY rowid']) {
    const [a, b] = sides.map((s) => s.mask(JSON.stringify(s.sql(q))));
    if (a === b) same++; else diffs.push(`Datenbank: ${q}\n   node  ${a.slice(0, 600)}\n   blood ${b.slice(0, 600)}`);
  }

  // ---- Ratenbegrenzung, frischer Prozess ----
  await Promise.all(sides.map((s) => s.stop())); await Promise.all(sides.map((s) => s.start()));
  await account('l@example.org', 'limit');
  const plus = { cookie: (s) => ({ cookie: s.v.limit }) };
  for (const k of ['l1', 'l2']) await both('Einladung ' + k, (s) => ['POST', '/api/guest-shares', { headers: plus.cookie(s), body: g }], (v, d) => { v[k] = d.invitationToken; });
  const seq = await Promise.all(sides.map(async (s) => { const out = []; for (let i = 0; i < 125; i++) { const t = i < 32 ? s.v.l1 : i < 40 ? s.v.l2 : 'x'; out.push((await s.req('POST', '/api/guest/join', { body: { invitationToken: t } })).status); } return out.join(); }));
  if (seq[0] === seq[1] && seq[0].endsWith('403,429,429,429,429,429')) same++; else diffs.push(`Beitrittsfolge\n   node  ${seq[0]}\n   blood ${seq[1]}`);

  // Vertrag mit dem Client.
  const client = readFileSync(join(here, '../.ref/js/liveshare.js'), 'utf8');
  const code = new RegExp(/const\s+CODE_RE\s*=\s*\/(\^.*?\$)\//.exec(client)[1]);
  const codes = blood.sql('SELECT share_id FROM shares').map((r) => r.share_id);
  if (codes.length > 20 && codes.every((c) => code.test(c))) same++; else diffs.push('Freigabe-Codes passen nicht zum Client');
} catch (e) { diffs.push('Abbruch: ' + (e.stack || e)); } finally {
  for (const s of sides) { try { await s.stop(); } catch { /* schon beendet */ } rmSync(s.dir, { recursive: true, force: true }); }
}
console.log(`gleich: ${same}, bekannte Abweichungen: ${expected.length}, unerwartet: ${diffs.length}`);
for (const d of expected) console.log(' ~ ' + d);
for (const d of diffs) console.log(' ! ' + d);
if (blood.err) console.log('blood stderr:\n' + [...new Set(blood.err.split('\n'))].slice(0, 15).join('\n'));
process.exitCode = diffs.length ? 1 : 0;
