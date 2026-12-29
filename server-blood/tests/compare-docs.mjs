// Vergleicht den Blood-Server mit der Node-Vorlage: gleiche Anfragen an beide,
// Status, Kopfzeilen, Koerper und am Ende die Datenbankinhalte muessen gleich sein.
//
//   blood build -o /tmp/fwdocs/server && node compare.mjs /tmp/fwdocs/server [--rss] [-v]
//
// Beide laufen auf eigenen Ports mit Wegwerf-Verzeichnissen.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BIN = process.argv[2];
const RSS = process.argv.includes('--rss');
const VERBOSE = process.argv.includes('-v');
if (!BIN) { console.error('Aufruf: node compare.mjs <blood-server> [--rss] [-v]'); process.exit(2); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const started = [];

async function start(name, extraEnv = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `fwcmp-${name}-`));
  for (const d of ['data', 'files', 'archive', 'app/dist']) fs.mkdirSync(path.join(dir, d), { recursive: true });
  return launch({ name, dir, extraEnv });
}

async function launch(s) {
  s.port = await freePort();
  const env = {
    PATH: process.env.PATH, FW_PORT: String(s.port), FW_HOST: '127.0.0.1', FW_DATA_DIR: `${s.dir}/data`,
    FW_FILES_DIR: `${s.dir}/files`, FW_ARCHIVE_DIR: `${s.dir}/archive`, FW_APP_DIR: `${s.dir}/app`, FW_SESSION_SECRET: 'x', ...s.extraEnv,
  };
  s.log = '';
  s.proc = s.name === 'node' ? spawn(process.execPath, [path.join(HERE, '../.ref/server/index.js')], { env }) : spawn(path.resolve(BIN), [], { env });
  s.proc.stdout.on('data', (d) => { s.log += d; });
  s.proc.stderr.on('data', (d) => { s.log += d; });
  s.proc.on('exit', (code, sig) => { s.exited = `code=${code} sig=${sig}`; });
  started.push(s);
  s.exited = null;
  for (let i = 0; i < 100; i++) {
    if (s.exited) throw new Error(`${s.name} beendet: ${s.exited}\n${s.log}`);
    try { if ((await raw(s, 'GET', '/api/health')).status === 200) return s; } catch { /* noch nicht bereit */ }
    await sleep(100);
  }
  throw new Error(`${s.name} startet nicht\n${s.log}`);
}

const stop = (s) => new Promise((r) => { if (s.exited) return r(); s.proc.once('exit', r); s.proc.kill('SIGTERM'); setTimeout(() => s.proc.kill('SIGKILL'), 4000).unref(); });

function raw(s, method, target, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : Buffer.isBuffer(body) || typeof body === 'string' ? body : JSON.stringify(body);
    const h = { ...headers };
    if (payload !== undefined) h['Content-Length'] = Buffer.byteLength(payload);
    const req = http.request({ host: '127.0.0.1', port: s.port, method, path: target, headers: h, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(payload);
  });
}

/* ---- Vergleich ---- */
const LIB = 'die HTTP-Bibliothek weist %2F, kaputte %-Folgen und Segmente aus Leerzeichen selbst ab';
let ok = 0, bad = 0, soft = 0;
const near = (n) => Math.abs(n - Date.now()) < 3600_000;
const vars = [new Map(), new Map()]; // je Server: konkreter Wert -> Platzhalter
function normal(text, side) {
  for (const [value, name] of vars[side]) text = text.replaceAll(value, name);
  return text
    .replace(/\b1[0-9]{12}\b/g, (n) => (near(+n) ? '<JETZT>' : n))
    .replace(/2\d{3}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/g, '<ISO>')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/g, '<UUID>');
}
const HEADERS = ['content-type', 'content-length', 'cache-control', 'x-content-type-options', 'etag', 'set-cookie'];
function shape(r, side) {
  const h = {};
  for (const k of HEADERS) if (r.headers[k] !== undefined) h[k] = normal(String(r.headers[k]).replace(/fw_session=[^;]+/, 'fw_session=<T>'), side);
  const json = /json/.test(r.headers['content-type'] || '');
  const body = json ? normal(r.body.toString('utf8'), side) : `sha256:${sha(r.body)}`;
  if (json && body !== r.body.toString('utf8')) delete h['content-length'];
  return { status: r.status, headers: h, body };
}
const short = (x) => { const t = typeof x === 'string' ? x : JSON.stringify(x); return t.length > 600 ? `${t.slice(0, 600)}... (${t.length})` : t; };

function check(name, a, b, known) {
  const [x, y] = [JSON.stringify(a), JSON.stringify(b)];
  if (x === y) { ok++; if (VERBOSE) console.log(`  gleich  ${name}  ${short(x)}`); return true; }
  if (known) { soft++; console.log(`  BEKANNT ${name}: ${known}\n     node  ${short(x)}\n     blood ${short(y)}`); return false; }
  bad++;
  console.log(`  ANDERS  ${name}\n     node  ${short(x)}\n     blood ${short(y)}`);
  return false;
}

let N, B;
const cookies = {}; // Nutzername -> [node, blood]
async function both(name, method, target, body, o = {}) {
  const out = [];
  for (const [i, s] of [N, B].entries()) {
    const pick = (v) => (typeof v === 'function' ? v(i) : v);
    const headers = { ...(o.headers ? pick(o.headers) : {}) };
    const who = o.as === undefined ? 'a' : o.as;
    if (who && cookies[who]) headers.Cookie = cookies[who][i];
    out.push(await raw(s, method, pick(target), pick(body), headers).catch((e) => ({ status: `Abbruch ${e.code}`, headers: {}, body: Buffer.alloc(0) })));
  }
  if (!o.silent) check(name, shape(out[0], 0), shape(out[1], 1), o.known);
  return out;
}
const J = { 'Content-Type': 'application/json' };
const parsed = (rs) => rs.map((r) => JSON.parse(r.body.toString('utf8')));
const put = (name, doc, o) => both(name, 'PUT', '/api/docs', doc, { headers: J, ...o });

async function account(key, email) {
  const rs = await both(`Konto ${key}`, 'POST', '/api/auth/register', { email, password: 'passwort123', name: 'N' }, { as: null, headers: J, silent: true });
  cookies[key] = rs.map((r) => r.headers['set-cookie'][0].split(';')[0]);
  const ids = parsed(rs).map((v) => v.user.id);
  ids.forEach((id, i) => vars[i].set(id, `<${key}>`));
  return ids;
}

function multipart(fields, mark = 'XyZ-Grenze', tail = '--\r\n') {
  const parts = [];
  for (const [name, value, extra = ''] of fields) parts.push(Buffer.from(`--${mark}\r\nContent-Disposition: form-data; name="${name}"${extra}\r\n\r\n`), Buffer.from(value), Buffer.from('\r\n'));
  parts.push(Buffer.from(`--${mark}${tail}`));
  return Buffer.concat(parts);
}
const upload = (name, fields, o = {}) => both(name, 'POST', '/api/files', multipart(fields, o.mark, o.tail), { headers: { 'Content-Type': o.type || `multipart/form-data; boundary=${o.mark || 'XyZ-Grenze'}` }, as: o.as });
const fileFields = (buf, mime, hash = sha(buf)) => [['sha256', hash], ['mime', mime], ['file', buf, '; filename="b.bin"\r\nContent-Type: application/octet-stream']];

/* ---- Datenbanken ---- */
function rows(s, user, sql, file = `users/${user}/docs.db`) {
  const d = new DatabaseSync(path.join(s.dir, 'data', file), { readOnly: true });
  try { return d.prepare(sql).all().map((r) => ({ ...r })); } finally { d.close(); }
}
function compareDb(name, ids) {
  const tables = {
    docs: 'SELECT id, title, folder_id, content, created_at, updated_at, deleted_at, typeof(created_at) t1, typeof(updated_at) t2, typeof(deleted_at) t3 FROM docs ORDER BY id',
    folders: 'SELECT * FROM folders ORDER BY id',
    file_refs: 'SELECT * FROM file_refs ORDER BY sha256, doc_id',
    files: 'SELECT * FROM files ORDER BY sha256',
    mobile: 'SELECT * FROM mobile_records ORDER BY kind, rowid',
  };
  for (const [t, sql] of Object.entries(tables)) {
    const [a, b] = [N, B].map((s, i) => normal(JSON.stringify(rows(s, ids[i], sql)), i));
    check(`Datenbank ${name}.${t}`, a, b);
  }
}
const tree = (s, sub) => fs.readdirSync(path.join(s.dir, sub), { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(s.dir, path.join(e.parentPath, e.name))).sort();

/* ---- Faelle ---- */
async function docs() {
  console.log('== Dokumente ==');
  const T = 1700000000000;
  await both('ohne Sitzung', 'GET', '/api/docs', undefined, { as: null });
  await both('falsches Konto', 'PUT', '/api/docs', { id: 'x' }, { headers: { ...J, 'X-Federwerk-Account': 'other' } });
  await both('leer', 'GET', '/api/docs');
  await put('anlegen', { id: 'b1', title: 'Heft', content: '{"v":1,"s":"ä€😀\\n\\"\\u2028"}', updatedAt: T });
  await put('anlegen ohne Zeit', { id: 'b2', title: 'Ohne', content: 'x' });
  await put('aelterer Stand', { id: 'b1', title: 'Alt', content: 'ALT', updatedAt: T - 60000 });
  await put('gleiche Zeit schreibt durch', { id: 'b1', title: 'Gleich', content: 'B', updatedAt: T });
  await put('neuer mit Ordner', { id: 'b1', title: 'Neu', folderId: 'f:1', content: 'C', updatedAt: T + 5 });
  await put('Ordner ungueltig', { id: 'b1', title: 'Neu', folderId: '../x', content: 'D', updatedAt: T + 6 });
  await both('unveraendert nach Fehler', 'GET', '/api/docs/b1');
  for (const id of ['', '../t', 'ä', 'a b', 'x'.repeat(64), 'x'.repeat(65), 5, 1.5, 1e3, 0, true, false, null, {}, ['q'], 'A_z.9:-']) await put(`ID ${JSON.stringify(id)}`, { id, content: 'x', updatedAt: T });
  for (const v of ['5', 'abc', 0, null, true, '', 1.5, -5, '12.0', '  7 ', 1e300, 'x1']) await put(`updatedAt ${JSON.stringify(v)}`, { id: 'zeit', content: 'x', updatedAt: v });
  for (const v of [0, null, false, true, '5', 'abc', 7, 1.5, {}]) await put(`deletedAt ${JSON.stringify(v)}`, { id: 'tot', content: 'x', updatedAt: T, deletedAt: v });
  for (const v of [5, 0, 1.25, true, null, { a: 1 }, '', 1e21]) await put(`content ${JSON.stringify(v)}`, { id: 'inh', content: v, updatedAt: T });
  for (const v of [5, 1.0, true, null, {}, 'ä'.repeat(600), 'a'.repeat(499) + '😀x', 'a'.repeat(498) + '😀x', '\u0000\u0001"\\/']) await put(`title ${short(JSON.stringify(v)).slice(0, 20)}`, { id: 'tit', title: v, content: 'x', updatedAt: T });
  const esc = '\b\f\n\r\t"\\/\u0000\u001f\u007f\u2028ä€😀';
  await put('Maskierungen', { id: 'esc', content: esc.repeat(9000), updatedAt: T });
  await both('Maskierungen lesen', 'GET', '/api/docs/esc');
  await put('rohe Maskierungen', '{"id":"esc2","title":"\\u00e4\\ud83d\\ude00\\/","content":"\\ud83d\\ude00\\u00E4\\/\\ud800x\\udc00\\ud800\\u0041","updatedAt":1}');
  await put('doppelte Schluessel', '{"id":"zz","id":"dup","content":"a","content":"b","updatedAt":1,"x":{"id":"nein"}}');
  await put('maskierter Schluessel', '{"\\u0069d":"mask","cont\\u0065nt":"b","updatedAt":1}');
  await put('ungueltiges UTF-8', Buffer.concat([Buffer.from('{"id":"utf","content":"a'), Buffer.from([0xff, 0xc3]), Buffer.from('b","updatedAt":1}')]));
  for (const t of ['', '{', 'null', '5', '"x"', '[]', '{"id":"q"}x', '{"id":"q",}', '\ufeff{"id":"q"}', ' {"id":"ws","updatedAt":1} \n', '{"id":"q","content":"\t"}', '{"id":"q","content":"\\x"}', "{'id':1}"]) await put(`Koerper ${JSON.stringify(t)}`, t);

  console.log('== Konflikte und Wiederholung ==');
  const c = { id: 'k', title: 'T', content: 'eins "zwei"', updatedAt: T };
  await put('erwartet 0, neu', { ...c, expectedUpdatedAt: 0 });
  await put('identischer Retry', { ...c, expectedUpdatedAt: 0 });
  await put('Retry mit anderer Zeit', { ...c, updatedAt: T + 99, expectedUpdatedAt: 7 });
  await put('Retry nur anderer Titel', { ...c, title: 'U', expectedUpdatedAt: 0 });
  await put('Retry ohne Titel', { ...c, title: undefined, expectedUpdatedAt: 0 });
  await put('Retry laengerer Inhalt', { ...c, content: `${c.content}x`, expectedUpdatedAt: 0 });
  await put('Retry kuerzerer Inhalt', { ...c, content: 'eins', expectedUpdatedAt: 0 });
  await put('Retry anderer Ordner', { ...c, folderId: 'f', expectedUpdatedAt: 0 });
  for (const e of [null, String(T), T - 1, T + 1, true, 0]) await put(`expected ${JSON.stringify(e)}`, { ...c, content: 'neu', expectedUpdatedAt: e });
  await put('richtige Revision, alte Uhr', { ...c, content: 'neu', updatedAt: 5, expectedUpdatedAt: T });
  await put('Folgestand', { ...c, content: 'neu2', folderId: 'f', updatedAt: T + 50, expectedUpdatedAt: T + 1 });
  await put('Grabstein per PUT', { ...c, content: 'neu2', folderId: 'f', deletedAt: T + 60, updatedAt: T + 60, expectedUpdatedAt: T + 50 });
  await put('Grabstein-Retry', { ...c, content: 'neu2', folderId: 'f', deletedAt: T + 61, updatedAt: T + 61, expectedUpdatedAt: 3 });
  await put('lebend gegen Grabstein', { ...c, content: 'neu2', folderId: 'f', updatedAt: T + 61, expectedUpdatedAt: 3 });
  await put('wiederbeleben', { ...c, content: 'neu2', folderId: 'f', updatedAt: T + 61, expectedUpdatedAt: T + 60 });
  await put('langer Titel mit Revision', { id: 'lt', title: 'x'.repeat(600), content: 'a', updatedAt: T, expectedUpdatedAt: 0 });
  await put('langer Titel, Retry', { id: 'lt', title: 'x'.repeat(600), content: 'a', updatedAt: T, expectedUpdatedAt: 0 });
  const big = 'ä"'.repeat(70000);
  await put('Retry ueber Stueckgrenzen, anlegen', { id: 'gr', title: '', content: big, updatedAt: T, expectedUpdatedAt: 0 });
  await put('Retry ueber Stueckgrenzen', { id: 'gr', title: '', content: big, updatedAt: T, expectedUpdatedAt: 0 });
  await put('letztes Zeichen anders', { id: 'gr', title: '', content: `${big.slice(0, -1)}x`, updatedAt: T, expectedUpdatedAt: 0 });

  console.log('== Referenzen ==');
  const [h1, h2, h3, h4] = ['1', '2', '3', '4'].map((x) => sha(x));
  await put('Refs', { id: 'r', updatedAt: T, content: JSON.stringify({ a: `awfile:${h1}`, b: `${h2}.png`, c: `${h3}.exe`, d: `awfile:${h1}`, e: `awfile:${h4.toUpperCase()}`, f: `x${h3}.png`, g: h3 }) });
  await put('Refs, geteiltes Anfuehrungszeichen', { id: 'r2', updatedAt: T, content: `"${h1}.jpg"${h2}.pdf"${h3}.txt" "${h4}.jpg` });
  await put('Refs am Ende', { id: 'r3', updatedAt: T, content: `awfile:awfile:${h1}awfile:${h2.slice(1)}` });
  await put('Refs knapp', { id: 'r4', updatedAt: T, content: `"${h4}.webp"` });
  await put('Refs ersetzt', { id: 'r', updatedAt: T + 1, content: `awfile:${h4}` });
  await put('Refs geleert', { id: 'r2', updatedAt: T + 1, content: '' });
  await both('Refs geloescht', 'DELETE', '/api/docs/r3');

  console.log('== Lesen, Loeschen, Seiten ==');
  await both('unbekannt', 'GET', '/api/docs/gibtsnicht');
  await both('ungueltig', 'GET', '/api/docs/a%20b');
  await both('nur Leerzeichen', 'GET', '/api/docs/%20', undefined, { known: LIB });
  await both('zu tief', 'GET', '/api/docs/a/b');
  await both('leeres Segment', 'GET', '/api/docs/');
  await both('Methode', 'POST', '/api/docs', {}, { headers: J });
  await both('Methode PATCH', 'PATCH', '/api/docs/b1', {}, { headers: J });
  await both('loeschen', 'DELETE', '/api/docs/b1');
  await both('nach dem Loeschen', 'GET', '/api/docs/b1');
  await both('Unbekanntes loeschen', 'DELETE', '/api/docs/nie-da');
  await both('ungueltig loeschen', 'DELETE', '/api/docs/a%2fb', undefined, { known: LIB });
  for (const q of ['', '?since=0', `?since=${T}`, `?since=${T}.5`, '?since=abc', '?since=', '?since=-1', '?since=9e15', '?since=%20', '?limit=0', '?limit=-3', '?limit=abc', '?limit=1000000', '?limit=2.9', '?limit=3', '?limit=0.5', '?limit=1e1', '?limit=3&metadata=1', '?metadata=1', '?metadata=true', '?kind=folder', '?limit=2&since=1', '?after=', '?after=!!!', '?after=Li4v', '?after=YQ', '?after=YQ&limit=2', '?after=YQ==&limit=2', '?after=enp6&limit=2', '?limit=3&limit=1', '?since=1+1']) await both(`Seite ${q}`, 'GET', `/api/docs${q}`);
  for (const meta of ['', '&metadata=1']) {
    let next = ['', ''];
    for (let i = 0; i < 40; i++) {
      const rs = await both(`Blaettern${meta} ${i}`, 'GET', (s) => `/api/docs?limit=4${meta}${next[s] ? `&after=${next[s]}` : ''}`);
      next = parsed(rs).map((v) => v.next);
      if (!next[0] || !next[1]) break;
    }
  }
}

async function folders() {
  console.log('== Ordner ==');
  const T = 1700000000000;
  const f = (name, v) => both(name, 'PUT', '/api/folders', v, { headers: J });
  await f('anlegen', { id: 'f1', name: 'Schule', updatedAt: T });
  await f('aelter', { id: 'f1', name: 'Alt', updatedAt: T - 1 });
  await f('gleich alt', { id: 'f1', name: 'Neu', parentId: 'p', updatedAt: T });
  await f('ohne Zeit', { id: 'f2', name: 'x' });
  await f('Eltern ungueltig', { id: 'f3', parentId: '/' });
  await f('Name lang', { id: 'f4', name: 'ö'.repeat(301), updatedAt: T });
  await f('Name Zahl', { id: 'f5', name: 1.0, updatedAt: '17', deletedAt: true });
  await f('Zeit gebrochen', { id: 'f6', updatedAt: 1.5 });
  for (const t of ['', 'null', '[]', '{']) await f(`Koerper ${t}`, t);
  await both('Liste', 'GET', '/api/folders');
  await both('loeschen', 'DELETE', '/api/folders/f1');
  await both('Unbekanntes loeschen', 'DELETE', '/api/folders/neu');
  await both('ungueltig loeschen', 'DELETE', '/api/folders/a%20b');
  await both('Einzeln lesen gibt es nicht', 'GET', '/api/folders/f1');
  await both('Liste danach', 'GET', '/api/folders');
}

async function files() {
  console.log('== Dateien ==');
  const img = crypto.randomBytes(70000), txt = Buffer.from('hallo\r\n--XyZ-Grenz\r\n\r\n'), h = sha(img);
  await both('leere Liste', 'GET', '/api/files');
  await upload('neu', fileFields(img, 'image/png'));
  await upload('Dedupe', fileFields(img, 'image/png'));
  await upload('anderer Typ', fileFields(img, 'image/webp'));
  await upload('Text', fileFields(txt, ' Text/Plain; charset=utf-8 '));
  await upload('ohne Typ', [['sha256', sha('q')], ['file', 'q']]);
  await upload('falscher Hash', fileFields(img, 'image/png', sha('z')));
  await upload('Hash gross', fileFields(img, 'image/png', h.toUpperCase()));
  await upload('Hash fehlt', [['file', 'q']]);
  await upload('Datei leer', fileFields(Buffer.alloc(0), 'image/png'));
  await upload('Datei fehlt', [['sha256', h]]);
  await upload('doppeltes Feld', [['sha256', 'x'], ['sha256', sha('w')], ['file', 'v'], ['file', 'w']]);
  await upload('Grenze in Anfuehrungszeichen', fileFields('u', 'a/b'), { mark: 'g h', type: 'multipart/form-data; BOUNDARY="g h"; x=y' });
  await upload('keine Grenze im Koerper', fileFields('u', 'a/b'), { type: 'multipart/form-data; boundary=anders' });
  await upload('kein multipart', fileFields('u', 'a/b'), { type: 'application/json' });
  await upload('ohne Abschluss', fileFields('t', 'a/b'), { tail: '' });
  await both('leerer Koerper', 'POST', '/api/files', '', { headers: { 'Content-Type': 'multipart/form-data; boundary=x' } });
  await both('abgeschnitten', 'POST', '/api/files', `--x\r\nContent-Disposition: form-data; name="sha256"\r\n\r\n${sha('s')}\r\n--x\r\nContent-Disposition: form-data; name="file"\r\n\r\ns`, { headers: { 'Content-Type': 'multipart/form-data; boundary=x' } });
  await both('lesen', 'GET', `/api/files/${h}`);
  await both('unbekannt', 'GET', `/api/files/${sha('nix')}`);
  await both('kein Hash', 'GET', '/api/files/abc');
  await both('HEAD', 'HEAD', `/api/files/${h}`);
  await both('fremdes Konto', 'GET', `/api/files/${h}`, undefined, { as: 'b' });
  await upload('fremdes Konto laedt hoch', fileFields(img, 'image/png'), { as: 'b' });
  await both('fremdes Konto liest', 'GET', `/api/files/${h}`, undefined, { as: 'b' });
  const at = (s, tier, ext = 'png') => path.join(s.dir, tier, h.slice(0, 2), h.slice(2, 4), `${h}.${ext}`);
  for (const s of [N, B]) { fs.mkdirSync(path.dirname(at(s, 'archive')), { recursive: true }); fs.renameSync(at(s, 'files'), at(s, 'archive')); }
  await both('aus der kalten Ablage', 'GET', `/api/files/${h}`);
  await upload('Dedupe kalt', fileFields(img, 'image/png'));
  for (const s of [N, B]) fs.writeFileSync(at(s, 'archive'), img.subarray(0, 100));
  await both('beschaedigt', 'GET', `/api/files/${h}`);
  for (const s of [N, B]) fs.rmSync(at(s, 'archive'));
  await both('verschwunden', 'GET', `/api/files/${h}`);
  // Zeitstempel verteilen, sonst ist die Reihenfolge der Liste Zufall.
  await both('Liste Laenge', 'GET', '/api/files', undefined, { silent: true }).then((rs) => {
    const items = parsed(rs).map((v, i) => normal(JSON.stringify(v.items.sort((x, y) => (x.sha256 < y.sha256 ? -1 : 1))), i));
    check('Liste', items[0], items[1]);
  });
  check('Dateibaum', [...tree(N, 'files'), ...tree(N, 'archive')], [...tree(B, 'files'), ...tree(B, 'archive')]);
}

async function mobile() {
  console.log('== iPad und Lernstand ==');
  const m = (name, method, p, v, o) => both(name, method, p, v, { headers: J, ...o });
  const N1 = '/api/mobile/notes';
  await m('leer', 'GET', N1);
  await m('anlegen', 'POST', N1, { id: 'n1', b: 1.0, a: [1, { z: 1, 2: 'x', 1: 'y' }], t: 'ä"\n\u2028' });
  await m('ohne ID', 'POST', N1, { a: 1 });
  await m('rohe Zahlen', 'POST', N1, '{"id":"n2","x":[1.0,-0,1e3,1E-7,0.1,12345678901234567890,1.50,-2.5e+3,1e21],"5":1,"1":2,"b":1,"b":2,"01":3,"4294967295":4,"4294967294":5}');
  await m('Surrogat', 'POST', N1, '{"id":"n3","s":"\\ud83d\\ude00\\u00e4\\/"}');
  await m('ergaenzen', 'PATCH', `${N1}/n1`, { b: null, c: 'neu', created: 'egal', updated: 'egal', id: 'fremd' });
  await m('PATCH unbekannt', 'PATCH', `${N1}/nix`, { a: 1 });
  await m('PUT unbekannt', 'PUT', `${N1}/p%C3%A4%20x`, { a: 1, created: '2020-01-01' });
  await m('ID Zahl', 'POST', N1, '{"id":1.50}');
  await m('ID lang', 'POST', N1, { id: 'x'.repeat(201) });
  await m('ID genau 200', 'POST', N1, { id: 'ä'.repeat(200) });
  await m('URI kaputt', 'PUT', `${N1}/%zz`, { a: 1 }, { known: LIB });
  await m('ID mit Schraegstrich', 'DELETE', `${N1}/a%2Fb`, undefined, { known: LIB });
  await m('URI kein UTF-8', 'PUT', `${N1}/%ff`, { a: 1 });
  for (const t of ['', 'null', '[]', '5', '"x"', '{', '{"a":1}}']) await m(`Koerper ${t}`, 'POST', `${N1}/k`, t);
  await m('DELETE ohne ID', 'DELETE', N1);
  await m('DELETE', 'DELETE', `${N1}/n2`);
  await m('DELETE unbekannt', 'DELETE', `${N1}/n2`);
  await m('GET mit ID listet', 'GET', `${N1}/n1`);
  for (const q of ['?per_page=2', '?per_page=2&page=2', '?page=99', '?per_page=0', '?per_page=-4', '?per_page=1x', '?per_page=x&page=x', '?page=-3', '?per_page=1.9', '?page=1e9']) await m(`Seite ${q}`, 'GET', N1 + q);
  for (const k of ['craft_imports', 'ios_devices']) { await m(`${k} anlegen`, 'POST', `/api/mobile/${k}`, { id: 'q', name: k }); await m(`${k} lesen`, 'GET', `/api/mobile/${k}`); }
  await m('unbekannte Art', 'GET', '/api/mobile/andere');
  await m('zu tief', 'GET', `${N1}/a/b`);
  const L = '/api/learn/progress';
  await m('Lernstand leer', 'GET', L);
  await m('Lernstand speichern', 'PUT', L, { 10: 1, 9: 2, x: { due: 1.5 } });
  await m('Lernstand ergaenzen', 'PATCH', L, { 9: 3, y: 1 });
  await m('Lernstand lesen', 'GET', L);
  await m('Lernstand loeschen', 'DELETE', L);
  await m('Lernstand danach', 'GET', L);
  await m('Lernstand PATCH fehlt', 'PATCH', L, { a: 1 });

  console.log('== Kopplung ==');
  const R = '/api/mobile/redeem';
  const code = async () => { const rs = await both('Code', 'POST', '/api/mobile/pair', undefined, { silent: true }); const c = parsed(rs).map((v) => v.code); check('Code-Form', c.map((x) => /^[0-9a-f]{18}$/.test(x)), [true, true]); return c; };
  const red = (name, v, o) => both(name, 'POST', R, v, { headers: J, as: null, ...o });
  await red('unbekannt', { code: 'x' });
  await red('ohne JSON-Typ', '{}', { headers: {} });
  await red('Typ aehnlich', '{}', { headers: { 'Content-Type': 'application/jsonx' } });
  await red('leer', '');
  await red('kaputt', '{');
  await red('zu gross', { code: 'x'.repeat(1100) }, { known: 'Node trennt die Verbindung, Blood antwortet 413' });
  let c = await code();
  await red('einloesen', (i) => ({ code: ` ${c[i].toUpperCase()} ` }));
  await red('zweites Mal', (i) => ({ code: c[i] }));
  c = await code(); const c2 = await code();
  await red('ersetzter Code', (i) => ({ code: c[i] }));
  await red('anderes Konto erwartet', (i) => ({ code: c2[i], owner: 'u_fremd' }));
  await red('dadurch verbraucht', (i) => ({ code: c2[i] }));
  // Eigene alte Sitzung wird abgeloest, eine fremde nicht.
  for (const [who, alive] of [['a2', false], ['b', true]]) {
    if (who === 'a2') { const rs = await both('', 'POST', '/api/auth/login', { email: 'a@example.org', password: 'passwort123' }, { as: null, headers: J, silent: true }); cookies.a2 = rs.map((r) => r.headers['set-cookie'][0].split(';')[0]); }
    c = await code();
    await red(`einloesen mit Sitzung ${who}`, (i) => ({ code: c[i] }), { as: who });
    const rs = await both(`Sitzung ${who} danach`, 'GET', '/api/folders', undefined, { as: who });
    check(`Sitzung ${who} gueltig=${alive}`, rs.map((r) => r.status === 200), [alive, alive]);
  }
}

async function p2p() {
  console.log('== P2P ==');
  const P = '/api/p2p';
  const rs = await both('', 'POST', '/api/auth/login', { email: 'a@example.org', password: 'passwort123' }, { as: null, headers: J, silent: true });
  cookies.p = rs.map((r) => r.headers['set-cookie'][0].split(';')[0]);
  const X = 'A'.repeat(64), Y = 'B'.repeat(64);
  const ask = (name, v, as = 'a', o = {}) => both(name, 'POST', P, v, { headers: J, as, ...o });
  const issue = async (as, role, local, remote) => parsed(await ask('', { action: 'issue', role, local, remote }, as, { silent: true })).map((v) => v.challenge);
  for (const v of [{}, 'null', '[]', '5', '{', '', { action: 'issue' }, { action: 'issue', role: 'x', local: X, remote: Y }, { action: 'issue', role: 'offer', local: X, remote: X }, { action: 'issue', role: 'offer', local: X.toLowerCase(), remote: Y }, { action: 'issue', role: 'offer', local: 5, remote: Y }]) await ask(`abgelehnt ${short(JSON.stringify(v)).slice(0, 60)}`, v);
  const a = await issue('a', 'offer', X, Y), b = await issue('p', 'answer', Y, X), same = await issue('p', 'offer', Y, X), foreign = await issue('b', 'answer', Y, X);
  check('Zufallswert', [a, b].flat().map((x) => /^[A-Za-z0-9_-]{43}$/.test(x)), [true, true, true, true]);
  const pair = (name, action, as, mine, peer) => ask(name, (i) => ({ action, mine: mine[i], peer: peer[i] }), as);
  await pair('fremde Sitzung', 'confirm', 'p', a, b);
  await pair('gleiche Rolle', 'confirm', 'a', a, same);
  await pair('anderes Konto', 'confirm', 'a', a, foreign);
  await pair('selbst', 'confirm', 'a', a, a);
  await pair('unbekannte Aktion', 'zzz', 'a', a, b);
  await pair('bestaetigen', 'confirm', 'a', a, b);
  await pair('doppelt', 'confirm', 'a', a, b);
  await pair('zu frueh', 'check', 'a', a, b);
  await pair('Gegenseite', 'confirm', 'p', b, a);
  await pair('pruefen', 'check', 'a', a, b);
  await pair('pruefen Gegenseite', 'check', 'p', b, a);
  await both('abmelden', 'POST', '/api/auth/logout', undefined, { as: 'p' });
  await pair('nach Abmeldung', 'check', 'a', a, b);
  for (let i = 0; i < 17; i++) { const r = await ask('', { action: 'issue', role: 'offer', local: X, remote: Y }, 'a', { silent: true }); check(`Grenze je Sitzung ${i}`, r[0].status, r[1].status); }
  await both('GET', 'GET', P);
}

/* Fehler mitten im Speichern: Dokument, Refs und Zeitstempel bleiben unveraendert. */
async function atomicity(ids) {
  console.log('== Transaktion ==');
  const A = 'a'.repeat(64), F = 'f'.repeat(64);
  await put('Ausgangsstand', { id: 'tx', title: 'alt', content: `awfile:${A}`, updatedAt: 100, expectedUpdatedAt: 0 });
  const trigger = (sql) => { for (const [i, s] of [N, B].entries()) { const d = new DatabaseSync(path.join(s.dir, 'data/users', ids[i], 'docs.db')); d.exec(sql); d.close(); } };
  trigger(`CREATE TRIGGER fail_refs BEFORE INSERT ON file_refs WHEN NEW.sha256 = '${F}' BEGIN SELECT RAISE(ABORT, 'Index kaputt'); END`);
  const next = { id: 'tx', title: 'neu', content: `awfile:${A} awfile:${F}`, updatedAt: 200, expectedUpdatedAt: 100 };
  await put('Fehler im Referenzindex', next);
  await both('alter Stand steht noch', 'GET', '/api/docs/tx');
  const refs = () => [N, B].map((s, i) => rows(s, ids[i], "SELECT sha256 FROM file_refs WHERE doc_id='tx' ORDER BY 1").map((r) => r.sha256[0]).join(''));
  check('alte Refs stehen noch', refs(), ['a', 'a']);
  trigger('DROP TRIGGER fail_refs');
  await put('Retry danach', next);
  check('neue Refs', refs(), ['af', 'af']);
  // Eine zweite Verbindung schreibt kurz: beide warten statt zu scheitern.
  for (const [i, s] of [N, B].entries()) {
    const d = new DatabaseSync(path.join(s.dir, 'data/users', ids[i], 'docs.db'));
    d.exec('BEGIN IMMEDIATE');
    setTimeout(() => { d.exec('COMMIT'); d.close(); }, 300);
    const t0 = Date.now();
    const r = await raw(s, 'PUT', '/api/docs', { id: 'warte', content: 'x', updatedAt: 1 }, { ...J, Cookie: cookies.a[i] });
    check(`${s.name} wartet auf fremde Sperre`, [r.status, Date.now() - t0 > 150], [200, true]);
  }
}

/* Viele gleichzeitige Schreiber auf dieselbe Revision: genau einer gewinnt. */
async function races() {
  console.log('== Gleichzeitigkeit ==');
  for (const [i, s] of [N, B].entries()) {
    const h = { ...J, Cookie: cookies.a[i] };
    await raw(s, 'PUT', '/api/docs', { id: 'race', content: 'start', updatedAt: 1, expectedUpdatedAt: 0 }, h);
    let rev = 1;
    for (let round = 0; round < 15; round++) {
      const rs = await Promise.all(Array.from({ length: 12 }, (_, k) => raw(s, 'PUT', '/api/docs', { id: 'race', content: `r${round}k${k}${'z'.repeat(20000)}`, updatedAt: 2, expectedUpdatedAt: rev }, h)));
      const won = rs.filter((r) => r.status === 200), lost = rs.filter((r) => r.status === 409);
      const now = JSON.parse((await raw(s, 'GET', '/api/docs/race', undefined, h)).body).doc;
      const w = won.length === 1 && JSON.parse(won[0].body).doc;
      if (won.length !== 1 || lost.length !== 11 || w.content !== now.content || w.updatedAt !== now.updatedAt) { check(`${s.name} Runde ${round}`, [won.length, lost.length], [1, 11]); break; }
      rev = now.updatedAt;
    }
    const buf = crypto.randomBytes(300000);
    const body = multipart(fileFields(buf, 'image/png'));
    const ups = await Promise.all(Array.from({ length: 10 }, () => raw(s, 'POST', '/api/files', body, { 'Content-Type': 'multipart/form-data; boundary=XyZ-Grenze', Cookie: cookies.a[i] })));
    const back = await raw(s, 'GET', `/api/files/${sha(buf)}`, undefined, h);
    check(`${s.name} gleichzeitige Uploads`, [ups.every((r) => r.status === 200 || r.status === 201), ups.filter((r) => r.status === 201).length, sha(back.body) === sha(buf), tree(s, 'files').filter((f) => f.includes('partial')).length], [true, 1, true, 0]);
  }
}

/* Zufaellig verfaelschte Anfragen (fester Startwert): gleiche Antworten, kein Absturz. */
async function fuzz() {
  console.log('== Verfaelschte Eingaben ==');
  let seed = 12345;
  const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
  const bits = ['"', '\\', '{', '}', '[', ']', ',', ':', '\\u00', '\\ud83d', '\\ude00', 'null', '1e5', '-', '0', '\u0000', 'ä', '\r\n', '--XyZ-Grenze', '--', 'name="file"', ' ', '\t', '1.5', '"id"', '"content"', '"expectedUpdatedAt":'].map((x) => Buffer.from(x)).concat([Buffer.from([0xff]), Buffer.from([0xe2, 0x82])]);
  const mutate = (b) => {
    for (let i = rnd(3); i >= 0; i--) {
      const at = rnd(b.length + 1), cut = rnd(4) ? 0 : rnd(12);
      b = Buffer.concat([b.subarray(0, at), rnd(3) ? bits[rnd(bits.length)] : Buffer.alloc(0), b.subarray(Math.min(b.length, at + cut + (rnd(2))))]);
    }
    return b;
  };
  const doc = Buffer.from('{"id":"fz","title":"T\\u00e4","folderId":"f1","content":"a\\"b\\\\c \\ud83d\\ude00 awfile:' + 'c'.repeat(64) + '","updatedAt":5,"expectedUpdatedAt":5,"deletedAt":null}');
  const rec = Buffer.from('{"id":"fz","a":[1,2.50,{"b":null,"1":true}],"s":"x\\n\\u0041","n":-1.5e-9,"created":"c"}');
  const up = multipart(fileFields('fuzz', 'text/plain'));
  const before = bad;
  for (let i = 0; i < 1500 && bad < before + 5; i++) {
    const [name, method, p, b, h] = [
      ['Dokument', 'PUT', '/api/docs', doc, J], ['Datensatz', 'POST', '/api/mobile/notes', rec, J],
      ['Ordner', 'PUT', '/api/folders', Buffer.from('{"id":"fz","name":"N","parentId":null,"updatedAt":5}'), J],
      ['Upload', 'POST', '/api/files', up, { 'Content-Type': 'multipart/form-data; boundary=XyZ-Grenze' }],
      ['P2P', 'POST', '/api/p2p', Buffer.from('{"action":"issue","role":"offer","local":"A","remote":"B"}'), J]][i % 5];
    const body = mutate(b);
    await both(`${name} ${i} ${JSON.stringify(body.toString('latin1'))}`, method, p, body, { headers: h });
  }
}

/* Groessengrenze: genau 64 MB gehen, darueber nicht. */
async function limits() {
  console.log('== Groesse ==');
  const shell = JSON.stringify({ id: 'max', title: '', content: '', updatedAt: 1 });
  const full = (n) => Buffer.from(shell.replace('"content":""', () => `"content":"${'x'.repeat(n - shell.length)}"`));
  const ok64 = await put('genau 64 MB', full(64 << 20), { silent: true });
  check('genau 64 MB', shape(ok64[0], 0), shape(ok64[1], 1));
  await put('64 MB + 1', full((64 << 20) + 1), { known: 'Node trennt die Verbindung, Blood antwortet 413' });
  await put('80 MB', full(80 << 20), { known: 'Node trennt die Verbindung, Blood antwortet 413' });
  await both('danach erreichbar', 'GET', '/api/folders');
  await both('aufraeumen', 'DELETE', '/api/docs/max');
}

/* Beide Server muessen die Daten des anderen lesen koennen. */
async function swap() {
  console.log('== Wechsel des Servers auf demselben Datenbestand ==');
  const read = async (s, i) => { const out = []; for (const p of ['/api/docs', '/api/folders', '/api/mobile/notes', '/api/learn/progress', '/api/docs/esc']) out.push((await raw(s, 'GET', p, undefined, { Cookie: cookies.a[i] })).body.toString()); return out; };
  const before = [await read(N, 0), await read(B, 1)];
  await Promise.all([stop(N), stop(B)]);
  const onNode = await launch({ name: 'blood', dir: N.dir }), onBlood = await launch({ name: 'node', dir: B.dir });
  check('Blood liest Node-Daten', before[0], await read(onNode, 0));
  check('Node liest Blood-Daten', before[1], await read(onBlood, 1));
  await Promise.all([stop(onNode), stop(onBlood)]);
}

/* ---- Speicher ---- */
const only = (process.argv.find((a) => a.startsWith('--only=')) || '').slice(7);
const status = (s, key) => Number(new RegExp(`${key}:\\s+(\\d+)`).exec(fs.readFileSync(`/proc/${s.proc.pid}/status`, 'utf8'))[1]) / 1024;
async function rss() {
  console.log('== Spitzen-RSS (MB) ==');
  // Notizbuch-aehnlich: viele kleine Zahlen und maskierte Anfuehrungszeichen, etwas Umlaut.
  let text = '{"pages":[';
  for (let i = 0; Buffer.byteLength(text) < 1 << 20; i++) text += `{"id":"s${i}","tool":"pen","text":"Übung","points":[[${i}.25,${i * 3 % 997}.5,0.${i % 99}],[${i % 811}.125,3.75,0.5]]},`;
  const content = text.repeat(20);
  const body = JSON.stringify({ id: 'gross', title: 'G', content, updatedAt: 1, expectedUpdatedAt: 0 });
  console.log(`  Inhalt ${(Buffer.byteLength(content) / 1048576).toFixed(1)} MB, Anfrage ${(Buffer.byteLength(body) / 1048576).toFixed(1)} MB`);
  const line = (name, s, base, ms) => console.log(`  ${s.name.padEnd(5)} ${name.padEnd(26)} Spitze ${status(s, 'VmHWM').toFixed(0).padStart(4)}  davor ${base.toFixed(0).padStart(4)}  danach ${status(s, 'VmRSS').toFixed(0).padStart(4)}  ${ms} ms`);
  for (const name of ['node', 'blood'].filter((x) => !only || x === only)) {
    const s = await start(name, process.env.TUNE ? JSON.parse(process.env.TUNE) : {});
    const r0 = await raw(s, 'POST', '/api/auth/register', { email: 'r@example.org', password: 'passwort123', name: 'R' }, J);
    const h = { Cookie: r0.headers['set-cookie'][0].split(';')[0] };
    const step = async (label, f) => {
      const base = status(s, 'VmRSS');
      fs.writeFileSync(`/proc/${s.proc.pid}/clear_refs`, '5'); // Hoechststand zuruecksetzen
      const t0 = Date.now();
      const r = await f();
      line(label, s, base, Date.now() - t0);
      return r;
    };
    const w = await step('PUT neu', () => raw(s, 'PUT', '/api/docs', body, { ...h, ...J }));
    if (w.status !== 200 || JSON.parse(w.body).doc.content !== content) { bad++; console.log('  FEHLER: Antwort stimmt nicht'); }
    await step('PUT identischer Retry', () => raw(s, 'PUT', '/api/docs', body, { ...h, ...J }));
    const g = await step('GET Dokument', () => raw(s, 'GET', '/api/docs/gross', undefined, h));
    if (JSON.parse(g.body).doc.content !== content) { bad++; console.log('  FEHLER: Inhalt stimmt nicht'); }
    await step('Delta-Pull', () => raw(s, 'GET', '/api/docs?since=0', undefined, h));
    const file = crypto.randomBytes(20 << 20);
    await step('Datei hochladen (20 MB)', () => raw(s, 'POST', '/api/files', multipart(fileFields(file, 'application/pdf')), { ...h, 'Content-Type': 'multipart/form-data; boundary=XyZ-Grenze' }));
    await step('Datei lesen (20 MB)', () => raw(s, 'GET', `/api/files/${sha(file)}`, undefined, h));
    await sleep(1500);
    console.log(`  ${s.name.padEnd(5)} Ruhe danach ${status(s, 'VmRSS').toFixed(0)} MB`);
    await stop(s);
  }
}

try {
  if (RSS) await rss();
  else {
    [N, B] = await Promise.all([start('node'), start('blood')]);
    const a = await account('a', 'a@example.org');
    await account('b', 'b@example.org');
    await docs();
    await folders();
    await files();
    await mobile();
    await p2p();
    await atomicity(a);
    await fuzz();
    compareDb('a', a);
    await limits();
    await races();
    await swap();
  }
} catch (e) { bad++; console.log('ABBRUCH', e.stack); for (const s of started) if (s.exited) console.log(`${s.name}: ${s.exited}\n${s.log.slice(-1500)}`); }
for (const s of started) await stop(s);
for (const dir of new Set(started.map((s) => s.dir))) fs.rmSync(dir, { recursive: true, force: true });
console.log(`\ngleich ${ok}, bekannt abweichend ${soft}, anders ${bad}`);
process.exit(bad ? 1 : 0);
