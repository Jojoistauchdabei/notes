// Vergleicht POST /api/mcp des Blood-Servers mit der Node-Vorlage.
//   node compare.mjs /tmp/mcp-server [--fuzz 400] [--seed 1]
// Beide Server laufen mit eigenen Wegwerf-Verzeichnissen; das Modell ist eine lokale Attrappe.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const HERE = import.meta.dirname;
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? Number(process.argv[i + 1]) : fallback; };
const BINARY = process.argv[2];
const FUZZ = arg('--fuzz', 400);
let seed = arg('--seed', 1);
const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return Math.floor((seed / 0x7fffffff) * n) % n; };
const pick = (list) => list[rnd(list.length)];

// ---- Modell-Attrappe ----
let llm = { status: 200, body: '{}' };
const llmSeen = [];
const fake = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c)).on('end', () => {
    llmSeen.push([req.method, req.url, req.headers.authorization, req.headers['content-type'], Buffer.concat(chunks).toString()]);
    res.writeHead(llm.status, { 'Content-Type': 'application/json' });
    res.end(llm.body);
  });
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));

// ---- Server ----
async function freePort() {
  const s = http.createServer();
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const { port } = s.address();
  await new Promise((r) => s.close(r));
  return port;
}
async function start(name, cmd, args, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `fw-mcp-${name}-`));
  const port = await freePort();
  const env = { ...process.env, FW_DATA_DIR: dir, FW_FILES_DIR: path.join(dir, 'files'), FW_ARCHIVE_DIR: path.join(dir, 'archive'), FW_HOST: '127.0.0.1', FW_PORT: String(port),
    FW_SESSION_SECRET: 'x', FW_APP_DIR: dir, TZ: 'Europe/Berlin', DEEPSEEK_BASE_URL: `http://127.0.0.1:${fake.address().port}/v1/`, DEEPSEEK_API_KEY: 'geheim', DEEPSEEK_MODEL: 'test-modell',
    FW_RENDER_HELPER: path.join(HERE, '../../helpers/page-render-cli.js'), FW_PAGE_RENDER: path.join(HERE, '../../.ref/server/page-render.js'), ...extra };
  const child = spawn(cmd, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
  process.on('exit', () => child.kill('SIGKILL'));
  let log = '';
  child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  const s = { name, dir, child, base: `http://127.0.0.1:${port}`, cookie: '', log: () => log };
  for (let i = 0; ; i++) {
    try { await fetch(s.base + '/api/health'); break; } catch { if (i > 100) throw new Error(`${name} startet nicht:\n${log}`); await new Promise((r) => setTimeout(r, 50)); }
  }
  const r = await fetch(s.base + '/api/auth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"email":"a@example.org","password":"passwort123","name":"A"}' });
  s.cookie = r.headers.get('set-cookie').split(';')[0];
  s.user = (await r.json()).user.id;
  await post(s, rpc('tools/call', { name: 'list_documents' }));
  s.db = new DatabaseSync(path.join(dir, 'users', s.user, 'docs.db'));
  s.db.exec('PRAGMA busy_timeout = 5000');
  return s;
}
const rpc = (method, params, id = 1) => JSON.stringify({ jsonrpc: '2.0', id, method, params });
async function post(s, body, url = '/api/mcp', cookie = s.cookie) {
  try {
    const r = await fetch(s.base + url, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body });
    return { status: r.status, type: r.headers.get('content-type'), text: await r.text() };
  } catch (e) { throw new Error(`${s.name} ${url} failed: ${e.message}\n${s.log()}`); }
}

const node = await start('node', process.execPath, [path.join(HERE, '../../.ref/server/index.js')]);
const blood = await start('blood', BINARY, []);
const both = [node, blood];

// ---- Vergleich ----
// Zufallskennungen und die aktuelle Uhrzeit unterscheiden sich zwangslaeufig.
function mask(s, text) {
  const ids = new Map();
  const now = Date.now();
  return text.replaceAll(s.user, 'USER')
    .replace(/(?<![0-9a-zA-Z])([ncfpt])([0-9a-f]{12})(?![0-9a-zA-Z])/g, (all, p) => { if (!ids.has(all)) ids.set(all, `${p}#${ids.size}`); return ids.get(all); })
    .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/g, (t) => (Math.abs(Date.parse(t) - now) < 3600e3 ? 'JETZT' : t))
    .replace(/(?<![\d.])[12]\d{12}(?![\d.])/g, (t) => { const d = Math.round((Number(t) - now) / 60e3); return d > -60 * 24 * 400 && d < 60 * 24 * 9000 ? `JETZT${d ? `+${d}min` : ''}` : t; });
}
let checks = 0, failed = 0;
function same(label, a, b) {
  checks++;
  if (a === b) return true;
  failed++;
  if (failed <= 25) {
    let i = 0; while (a[i] === b[i] && i < a.length) i++;
    console.log(`UNTERSCHIED ${label}\n  node : …${JSON.stringify(a.slice(Math.max(0, i - 80), i + 160))}\n  blood: …${JSON.stringify(b.slice(Math.max(0, i - 80), i + 160))}`);
  }
  return false;
}
function comparableTool(name, text) {
  if (name !== 'view_pages') return text;
  const parsed = JSON.parse(text);
  for (const item of parsed.result?.content || []) if (item.type === 'image') item.data = '<renderer-specific-jpeg>';
  return JSON.stringify(parsed);
}
async function raw(label, body, url, cookie) {
  const [a, b] = await Promise.all(both.map((s) => post(s, body, url, cookie === undefined ? s.cookie : cookie)));
  same(label, mask(node, `${a.status} ${a.type} ${a.text}`), mask(blood, `${b.status} ${b.type} ${b.text}`));
  return [a, b];
}
/* args darf eine Funktion sein: gleiche Rolle, aber je Server andere Kennungen. */
async function tool(name, args = {}, label = '') {
  const res = await Promise.all(both.map((s, i) => post(s, rpc('tools/call', { name, arguments: typeof args === 'function' ? args(i) : args }))));
  same(`${name} ${label || JSON.stringify(typeof args === 'function' ? args(0) : args).slice(0, 120)}`, mask(node, `${res[0].status} ${comparableTool(name, res[0].text)}`), mask(blood, `${res[1].status} ${comparableTool(name, res[1].text)}`));
  if (name === 'view_pages') for (const response of res) {
    const body = JSON.parse(response.text);
    if (!body.result || body.result.isError) continue;
    const image = body.result?.content?.find((c) => c.type === 'image');
    if (!image || image.mimeType !== 'image/jpeg' || !Buffer.from(image.data, 'base64').subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) throw new Error('view_pages liefert kein gueltiges JPEG');
  }
  return res.map((r) => { const v = JSON.parse(r.text); return v.result ? v.result.structuredContent : v; });
}
const put = (id, title, content, o = {}) => {
  for (const s of both) s.db.prepare('INSERT OR REPLACE INTO docs (id,title,folder_id,content,created_at,updated_at,deleted_at) VALUES (?,?,?,?,?,?,?)')
    .run(id, title, o.folder ?? null, typeof content === 'string' ? content : JSON.stringify(content), o.created ?? 1600000000000, o.updated ?? 1650000000000, o.deleted ?? null);
};
function database(label) {
  const dump = (s) => mask(s, JSON.stringify([
    s.db.prepare('SELECT * FROM docs ORDER BY rowid').all(), s.db.prepare('SELECT * FROM folders ORDER BY rowid').all(),
    s.db.prepare('SELECT r.sha256, d.rowid AS doc FROM file_refs r LEFT JOIN docs d ON d.id = r.doc_id ORDER BY 1, 2').all(),
  ]));
  same(`Datenbank ${label}`, dump(node), dump(blood));
}
const html = (...boxes) => ({ v: 1, pages: [{ id: 'p1', strokes: [], texts: boxes.map((h, i) => ({ id: 't' + i, x: 0.1, y: 0.1, html: h })), images: [], bg: null }] });

// ---- Protokoll ----
for (const body of ['', '{}', 'null', '[]', '5', '0', '""', '"x"', 'false', '{kaputt', '\ufeff{}', '{"jsonrpc":"2.0"}', '{"jsonrpc":"2.0","method":5,"id":3}', '{"jsonrpc":"1.0","method":"ping","id":"a"}',
  rpc('ping'), '{"jsonrpc":"2.0","method":"ping"}', '{"jsonrpc":"2.0","method":"ping","id":null}', '{"jsonrpc":"2.0","method":"notifications/initialized"}', rpc('initialize', {}), rpc('initialize', { protocolVersion: '2025-06-18' }, 'abc'),
  rpc('initialize', { protocolVersion: { b: 1.50, 2: 'x' } }, { z: 1, 1: 2 }), '{"jsonrpc":"2.0","method":"initialize","id":1.0e2}', rpc('tools/list'), '{"jsonrpc":"2.0","method":"tools/list"}', rpc('gibt/es "nicht"'), rpc('tools/call'), rpc('tools/call', { name: 'x\ud83d' }),
  rpc('tools/call', { name: 5 }), rpc('tools/call', { name: null }), rpc('tools/call', { name: ['login'] }), rpc('tools/call', { name: 'session_info', arguments: [1] }), rpc('tools/call', 'text')]) await raw(`Rumpf ${body.slice(0, 80)}`, body);
await raw('mit Schraegstrich', rpc('ping'), '/api/mcp/');
await raw('ohne Sitzung', rpc('ping'), '/api/mcp', '');
await raw('ungueltiges UTF-8', Buffer.from([0x7b, 0x22, 0x61, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d]));
const TOOLS = JSON.parse((await post(node, rpc('tools/list'))).text).result.tools;
for (const t of TOOLS) {
  await tool(t.name, {}, 'ohne Argumente');
  for (const k of t.inputSchema.required || []) await tool(t.name, Object.fromEntries((t.inputSchema.required).filter((x) => x !== k).map((x) => [x, 'x'])), `ohne ${k}`);
}
await tool('session_info'); await tool('login'); await tool('logout');

// ---- Bestand ----
const sha = 'ab'.repeat(32);
put('leer', 'Leer', '');
put('mathe', 'Mathe Übersicht', html('<h1>Brüche</h1><p>Ein <b>Bruch</b> hat Zähler &amp; Nenner. #mathe #schule/klasse-9</p>', '<ul><li><input type="checkbox" data-marker=" "> Üben S. 5</li><li><input type="checkbox" data-marker="x" checked> Lesen</li></ul>', '<a data-wikilink="Bio">x</a> [[Bio|alias]] [[Mathe Übersicht#Teil]] [[Fehlt]] [[constructor]] [[bio]]'), { updated: 1650000000005 });
put('bio', 'Bio', html('<p>Zelle, siehe [[mathe übersicht]] und <i>Straße</i></p>', 'ÄÖÜ ΣΑΣ İstanbul 😀😀 ende'), { folder: 'f1' });
put('Bio-2', 'bio', html('zweites Bio [[Leer]]'), { folder: 'f1' });
put('weg', 'Weg', html('Bruch'), { deleted: 1650000000001 });
put('weg0', 'Null geloescht', html('Bruch [[Weg]]'), { deleted: 0 });
put('alt', '(gelöscht)', html('Bruch'));
put('kaputt', 'Kaputt', '{kaputt');
put('muell', 'Muell danach', JSON.stringify(html('Bruch')) + ' x');
put('zahl', '', '5'); put('nullinhalt', 'Null', 'null'); put('liste', 'Liste', JSON.stringify([{ texts: ['<b>direkt</b> Bruch', 5, null, { html: 7 }] }, null, 5, 'x', { texts: 'y' }]));
put('doppelt', 'Doppelt', '{"pages":[{"texts":["alt"]}],"p\\u0061ges":[{"texts":["neu Bruch"],"te\\u0078ts":["neuer \\u003cb\\u003efett\\u003c/b\\u003e \\ud83d Bruch"]}],"kind":"pdf","9":1,"1":2}');
put('voll', 'Voll', { v: 7, craftType: 'notebook', cards: [], pages: [{ id: 'p1', type: 'text', paper: 'blank', text: 'Hallo', strokes: [{ points: [[0.1, 1e-7, 1.5e21], [100, -0, 0.30000000000000004]] }], neu: 1 }], office: { kind: 'word', key: 'k1' }, drawing: { elements: [{ id: 'e1' }] }, conflictSource: 'c1', zukunft: { a: [1] } });
put('text-only', 'Text', { v: 1, paper: 'blank-a4', pages: [{ id: 'p1', texts: [{ x: 0.1, y: 0.1, fontSize: 17, color: '#0f172a', html: '<h1>Titel &amp; Text</h1><p>Eine kurze Zeile</p>' }], strokes: [], images: [], bg: null }] });
put('seltsam', 'Seltsam', '{"b":1.0,"10":2,"2":3,"__proto__":{"x":1},"v":"4","kind":"eigen","pages":[{"id":"p","texts":{"a":1}}],"reviewLog":[],"deckOptions":{"newPerDay":3}}');
put('bilder', 'Bilder', { v: 1, pages: [{ id: 'a', bg: 'awfile:' + sha, texts: [], images: [{ src: `${'cd'.repeat(32)}.png` }], strokes: [] }] });
const T0 = 1650000000000, DAY = 86400000;
const now = Date.now();
put('deck', 'Vokabeln', { v: 2, pages: [], kind: 'deck', cards: [
  { id: 'k1', front: '<b>Haus</b>', back: 'house', due: 0, reps: 2, interval: 6, ease: 2.5, lastReview: T0, totalReviews: 3, correctReviews: 2, createdAt: 1, updatedAt: 2, fremd: { 2: 1, a: 1.10 } },
  { id: 'k2', front: 'Baum', back: 'tree', due: now + 3 * DAY, lapses: 4, suspended: 0, createdAt: 1, updatedAt: 1, totalReviews: '7', correctReviews: 9, ease: 9 },
  { id: 'k3', front: 5, back: null, suspended: 'ja', createdAt: 'x', due: 'nie', lastReview: 'kaputt' }, { front: ['a', null, 1], ease: 1 }, 'text', [1, 2]],
  deckOptions: { newPerDay: '12.6', maxReviewsPerDay: 99999 },
  reviewLog: [{ t: now, g: 'good', id: 'k1' }, { t: now - DAY, g: 4, id: 5 }, { t: now - 2 * DAY, g: '3' }, { t: now - 4 * DAY, g: 'easy' }, { t: 'x', g: 'good' }, { t: 1, g: 'nix' }, null, 5] });
put('grossdeck', 'Gross', { v: 2, pages: [], kind: 'flashcards', cards: Array.from({ length: 230 }, (_, i) => ({ id: 'g' + i, front: 'Frage ' + i, back: 'Antwort ' + i, createdAt: 1, updatedAt: 1, due: now + (i - 100) * DAY / 10, lapses: i % 5, reps: i % 3, interval: i, totalReviews: i, correctReviews: i >> 1, lastReview: i % 2 ? T0 : null })) });
put('lang', 'Lang', html(...Array.from({ length: 60 }, (_, i) => `<p>${'Wort' + i + ' 😀 '} ${'x'.repeat(170)}</p>`)));
const titles = ['Zebra', 'äpfel', 'Äpfel', 'Apfel', 'apfel', 'Ápfel', '10 Dinge', '9 Dinge', '_intern', '(Klammer)', 'Straße', 'Strasse', 'STRASSE', 'œuvre', 'oeuvre', 'Œuvre', '😀 Emoji', '📚 Buch', 'łódź', 'lodz', 'Ñandú', 'nandu', 'Ωmega', 'Привет', 'a-b', 'a b', 'ab', 'a_b', 'A.B', '„Zitat“', '"Zitat"', '§ 5', '€ Kosten', '½ Liter', 'x²', 'x2', 'ﬁn', 'Übung 1', 'Übung 10', 'Übung 2', 'u\u0308bung 3', '→ Pfeil', '✅ Erledigt', '日本', '中文', ''];
titles.forEach((t, i) => put('titel' + i, t, html('gleichstand')));
for (const s of both) {
  const f = s.db.prepare('INSERT INTO folders (id,name,parent_id,created_at,updated_at,deleted_at) VALUES (?,?,?,?,?,?)');
  f.run('f1', 'Schule', null, 1, 5, null); f.run('f2', 'Privat', 'f1', 1, 5, null); f.run('f3', 'Weg', null, 1, 1, 9); f.run('f4', '(gelöscht)', '', 1, 2, 0); f.run('f5', 'Zukunft', 'f1', 1, now + 100 * DAY, null);
}

// ---- Lesen ----
for (const a of [{}, { limit: 3 }, { limit: '2' }, { limit: 0 }, { limit: -4 }, { limit: 2.7 }, { limit: 1e9 }, { limit: null }, { limit: 'x' }, { folderId: 'f1' }, { folderId: 'nix' }, { kind: 'flashcards' }, { kind: 'notebook', limit: 4 }, { kind: 'pdf' }, { folderId: 5 }]) await tool('list_documents', a);
await tool('list_folders');
const ids = ['leer', 'mathe', 'bio', 'weg', 'weg0', 'alt', 'kaputt', 'muell', 'zahl', 'nullinhalt', 'liste', 'doppelt', 'voll', 'seltsam', 'bilder', 'deck', 'grossdeck', 'lang', 'nix', '../x'];
for (const id of ids) await tool('get_document', { id });
await tool('get_document', { id: 5 }); await tool('get_document', { id: ['bio'] });
for (const q of ['bruch', 'BRUCH', 'zähler & nenner', 'haus house', 'straße', 'σας', 'i̇stanbul', '😀', 'ende', 'mathe übersicht', 'gibt es nicht', '  ', 'wort59', 'antwort 229', 'frage 7\nfrage', 'a,,1', 'x', 'titel']) for (const limit of [undefined, 2, 1.5]) await tool('search_documents', { query: q, limit });
await tool('search_documents', { query: 5 }); await tool('search_documents', { query: { a: 1 } });
for (const q of ['bruch', 'bruch -mathe', 'mathe OR bio', '#mathe', 'tag:mathe', 'tag:#schule', 'task:üben', 'task-todo:lesen', 'task-done:lesen', 'file:bio', 'PATH:Bio zelle', '"zähler & nenner"', '-"ein bruch"', '-', '"', '""', 'file:', 'tag:', ' OR ', 'a OR OR b', 'gleichstand', 'gleichstand -a', 'haus', 'frage 150', 'antwort 220', 'x²', '#', '😀 wort3', 'ΣΑΣ', '- bruch', 'or', '-tag:mathe bruch', 'file:"mathe übersicht"', '"file:mathe übersicht"']) await tool('advanced_search', { query: q });
for (const limit of [1, 3.9, 0, -1, 500, 'x', null, '7']) await tool('advanced_search', { query: 'gleichstand', limit });
for (const a of [{}, { id: 'bio' }, { id: 'bio', depth: 0 }, { id: 'bio', depth: 2 }, { id: 'bio', depth: 99 }, { id: 'bio', depth: 0.5 }, { id: 'bio', depth: null }, { id: 'bio', depth: 'x' }, { id: 'weg' }, { id: 'nix' }, { id: 'leer', depth: 3 }]) await tool('get_graph', a);
for (const a of [{}, { filter: 'due' }, { filter: 'new' }, { filter: 'all', limit: 2 }, { filter: 'due', limit: 300 }]) for (const deckId of ['deck', 'grossdeck', 'bio', 'nix']) await tool('list_cards', { deckId, ...a });
for (const deckId of ['deck', 'grossdeck', 'bio', 'nix', 'weg']) await tool('deck_stats', { deckId });

// Datumswerte ausserhalb des Bereichs: Suche und Graph ueberspringen sie, andere melden den Fehler.
put('zeit', 'Zeit', html('Bruch [[Bio]]'), { created: 9e15 });
await tool('get_document', { id: 'zeit' }); await tool('advanced_search', { query: 'bruch' }); await tool('get_graph'); await tool('list_documents'); await tool('search_documents', { query: 'bruch' });
for (const s of both) s.db.exec("DELETE FROM docs WHERE id = 'zeit'");
put('nullkarte', 'Nullkarte', { kind: 'deck', cards: [null, { front: 'a' }] });
await tool('get_document', { id: 'nullkarte' }); await tool('search_documents', { query: 'gibt es nicht' }); await tool('advanced_search', { query: 'nullkarte' });
for (const s of both) s.db.exec("DELETE FROM docs WHERE id = 'nullkarte'");

// ---- Seitenansicht ----
const png = createRequire(fs.realpathSync(path.join(HERE, '../../.ref/server/index.js')))('@napi-rs/canvas').createCanvas(200, 283).toBuffer('image/png');
const canvasApi = createRequire(fs.realpathSync(path.join(HERE, '../../.ref/server/index.js')))('@napi-rs/canvas');
const bgCanvas = canvasApi.createCanvas(4, 4); bgCanvas.getContext('2d').fillStyle = '#2244ee'; bgCanvas.getContext('2d').fillRect(0, 0, 4, 4);
const fgCanvas = canvasApi.createCanvas(200, 283); fgCanvas.getContext('2d').fillStyle = '#ee2211'; fgCanvas.getContext('2d').fillRect(0, 0, 200, 283);
const bgRef = 'data:image/png;base64,' + bgCanvas.toBuffer('image/png').toString('base64');
const imageRef = 'data:image/png;base64,' + fgCanvas.toBuffer('image/png').toString('base64');
put('image-only', 'Bild', { v: 1, paper: 'blank-a4', pages: [{ id: 'p1', bg: bgRef, texts: [], strokes: [], images: [{ src: imageRef, x: 0.2, y: 0.2, w: 0.5 }] }] });
put('seiten', 'Seiten', { v: 1, paper: 'lined', pages: Array.from({ length: 45 }, (_, i) => ({ id: 'p' + i, bg: i % 2 ? 'data:image/png;base64,' + png.toString('base64') : null, texts: [{ x: 0.1, y: 0.1, html: `<h1>Seite ${i + 1}</h1><p>Äöü</p>` }], strokes: [{ points: [{ x: 10, y: 10, p: 0.5 }, { x: 300, y: 400, p: 0.7 }], color: '#ff0000', size: 4 }], images: i === 3 ? [{ src: 'awfile:' + sha, x: 0, y: 0, w: 0.5 }] : [] })) });
for (const [fromPage, toPage] of [[1, 3], [1, 45], [41, 99], [45, 45], [46, 50], [3, 2], [0, 2], [1.5, 2], ['2', '3'], [1, 1e300], [1e300, 1e300], ['x', 2], [true, 2]]) await tool('view_pages', { id: 'seiten', fromPage, toPage });
for (const id of ['leer', 'nix', 'liste', 'deck', 'voll', 'bilder']) await tool('view_pages', { id, fromPage: 1, toPage: 2 });
// Textboxen besitzen absichtlich eigene native Blood-Renderpfade; hier vergleichen wir das
// strukturierte Ergebnis und pruefen das Bildformat, ohne verschiedene Rasterizer-JPEGs gleichzusetzen.
const textSheets = await Promise.all(both.map((s) => post(s, rpc('tools/call', { name: 'view_pages', arguments: { id: 'text-only', fromPage: 1, toPage: 1 } }))));
const textEnvelopes = textSheets.map((r) => JSON.parse(r.text));
same('view_pages Text-Metadaten', JSON.stringify(textEnvelopes[0].result.structuredContent), JSON.stringify(textEnvelopes[1].result.structuredContent));
for (const sheet of textEnvelopes) {
  const image = sheet.result.content.find((c) => c.type === 'image');
  if (!image || image.mimeType !== 'image/jpeg' || !Buffer.from(image.data, 'base64').subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) throw new Error('view_pages Text liefert kein JPEG');
}
const textCanvas = canvasApi.createCanvas(1000, 1430);
const textCtx = textCanvas.getContext('2d'); textCtx.drawImage(await canvasApi.loadImage(Buffer.from(textEnvelopes[1].result.content.find((c) => c.type === 'image').data, 'base64')), 0, 0);
const textPixels = textCtx.getImageData(100, 145, 420, 100).data;
let darkText = 0; for (let i = 0; i < textPixels.length; i += 4) if (textPixels[i] < 100 && textPixels[i + 1] < 100) darkText++;
if (darkText < 80) throw new Error('Blood-Renderer hat keinen lesbaren Text gezeichnet');
const imageSheets = await Promise.all(both.map((s) => post(s, rpc('tools/call', { name: 'view_pages', arguments: { id: 'image-only', fromPage: 1, toPage: 1 } }))));
const imageEnvelopes = imageSheets.map((r) => JSON.parse(r.text));
same('view_pages Bild-Metadaten', JSON.stringify(imageEnvelopes[0].result.structuredContent), JSON.stringify(imageEnvelopes[1].result.structuredContent));
for (const sheet of imageEnvelopes) {
  const image = sheet.result.content.find((c) => c.type === 'image');
  if (!image || image.mimeType !== 'image/jpeg' || !Buffer.from(image.data, 'base64').subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) throw new Error('view_pages Bild liefert kein JPEG');
}
const imageCanvas = canvasApi.createCanvas(1000, 1430);
const imageCtx = imageCanvas.getContext('2d'); imageCtx.drawImage(await canvasApi.loadImage(Buffer.from(imageEnvelopes[1].result.content.find((c) => c.type === 'image').data, 'base64')), 0, 0);
const [red, green, blue] = imageCtx.getImageData(400, 416, 1, 1).data;
if (red < 150 || green > 100 || blue > 100) throw new Error(`Blood-Renderer hat die eingebettete Seite nicht composited (${red},${green},${blue})`);

// ---- Schreiben ----
const made = [];
for (const a of [{ title: 'Neu' }, { title: ' Rand ', content: '# T\n\n- [ ] a\n- [x] b\n\n**f** *k* `c` [l](u) [[Bio]] [[Bio|B]]' }, { title: 'x'.repeat(201) }, { title: 'x'.repeat(200) }, { title: '😀'.repeat(101) }, { title: 5, content: 7 }, { title: ['a', 'b'], content: { a: 1 } }, { title: '   ' },
  { title: 'H', content: '<p>roh <b>x</b></p>', contentFormat: 'HTML' }, { title: 'T', content: 'a_b_c _d_', contentFormat: 'text' }, { title: 'D', kind: 'flashcards' }, { title: 'F', folderId: 'f1' }, { title: 'F', folderId: ' f1 ' }, { title: 'F', folderId: '  ' }, { title: 'F', folderId: 'f3' }, { title: 'F', folderId: 'nix' },
  { title: 'gross', content: 'x'.repeat(200001) }, { title: 'bild', content: `<img src="awfile:${sha}">`, contentFormat: 'html' }, { title: 'halb\ud83d', content: 'halb \ud83d ende' }, { title: 'e', content: '   ' }, { title: 'z', content: 'a\r\nb\rc\u2028# d' }]) made.push(await tool('create_document', a));
const own = made.filter((m) => m[0].id);
await tool('get_document', (i) => ({ id: own[1][i].id }), 'eben angelegt');
for (const a of [{ title: 'Umbenannt' }, { title: '' }, { title: null }, { title: 'y'.repeat(300) }, { folderId: 'f1' }, { folderId: '' }, { folderId: 'nix' }, { folderId: ' f2 ' }, { content: 'Neue Zeile', append: true }, { content: '', append: true }, { content: null, append: true }, { append: true }, { content: 'ersetzt **alles**' }, { content: '' }]) {
  for (const id of ['voll', 'seltsam', 'mathe', 'liste', 'deck', 'doppelt', 'kaputt', 'muell', 'leer', 'zahl', 'weg']) {
    await tool('update_document', { id, ...a }); database(`nach update ${id} ${JSON.stringify(a).slice(0, 60)}`);
  }
}
for (const a of [{ id: 'bilder' }, { id: 'bilder', title: 'Kopie' }, { id: 'bilder', title: 'z'.repeat(201) }, { id: 'deck' }, { id: 'grossdeck', title: '' }, { id: 'nix' }, { id: 'kaputt' }]) await tool('duplicate_document', a);
put('lt', 'T'.repeat(498), html('x')); await tool('duplicate_document', { id: 'lt' });
for (const a of [{ id: 'bio', folderId: 'f2' }, { id: 'bio' }, { id: 'bio', folderId: 'nix' }, { id: 'nix' }, { id: 'bio', folderId: ' f1 ' }]) await tool('move_document', a);
put('neuer', 'Neuer Stand', html('bleibt'), { updated: now + 10 * DAY }); await tool('update_document', { id: 'neuer', title: 'verliert' });
database('nach Dokumenten');
for (const a of [{ name: ' Neu ' }, { name: 'n'.repeat(80) }, { name: '  ' }, { name: 'U', parentId: 'f1' }, { name: 'U', parentId: 'nix' }, { name: 'U', parentId: ' f1 ' }, { name: 7 }]) { await tool('create_folder', a); await new Promise((r) => setTimeout(r, 5)); }
for (const a of [{ id: 'f1', name: 'Umbenannt' }, { id: 'f3', name: 'x' }, { id: 'nix', name: 'x' }, { id: 'f1', name: '  ' }, { id: 'f5', name: 'verliert' }, { id: 'f4', name: 'zurueck' }]) await tool('rename_folder', a);
await tool('list_folders'); database('nach Ordnern');
await tool('delete_folder', { id: 'f1', moveDocumentsTo: 'nix' }); await tool('delete_folder', { id: 'f1', moveDocumentsTo: 'f2' }); await tool('delete_folder', { id: 'f2' }); await tool('delete_folder', { id: 'f1' });
for (let i = 0; i < 105; i++) put('viele' + i, 'v' + i, '', { folder: 'f4' });
await tool('delete_folder', { id: 'f4' }); database('nach Ordnerloeschen');
for (const s of both) s.db.exec("DELETE FROM docs WHERE id LIKE 'viele%'");
for (const a of [{ id: 'weg0' }, { id: 'weg0' }, { id: 'lt', permanent: true }, { id: 'lt' }, { id: 'nix' }, { id: 'bilder', permanent: 'ja' }]) await tool('delete_document', a);
database('nach Loeschen');

// ---- Karten ----
const decks = [];
for (const a of [{ title: 'Deck' }, { title: 'Deck', cards: [{ front: 'a', back: 'b' }, { front: 5 }, [], {}] }, { title: 'D', cards: 'x' }, { title: 'D', cards: { a: 1 } }, { title: 'D', cards: [1] }, { title: 'D', cards: [{}, null] }, { title: 'D', cards: Array(101).fill({}) }, { title: 'D', cards: null }, { title: 'D', folderId: 'nix', cards: 5 }]) decks.push(await tool('create_deck', a));
for (const a of [{ cards: [{ front: 'neu', back: '<i>new</i>' }] }, { cards: [] }, { cards: 'x' }, { cards: [null] }]) for (const deckId of ['deck', 'bio', 'nix']) await tool('add_cards', { deckId, ...a });
for (const a of [{ cardId: 'k1', front: 'Heim' }, { cardId: 'k1', back: null, suspended: 1 }, { cardId: 'k1', suspended: 0 }, { cardId: 'k3', front: ['x'] }, { cardId: 'nix' }, { cardId: 5 }]) await tool('update_card', { deckId: 'deck', ...a });
for (const grade of ['again', 'hard', 'good', 'easy', 'good', 'hard', 'easy', '3', 4, 'forgot', 'nix', 0, 'hard', 'easy', 'easy', 'easy']) for (const cardId of ['k1', 'k2']) await tool('review_card', { deckId: 'deck', cardId, grade });
await tool('review_card', { deckId: 'deck', cardId: 'nix', grade: 'nix' }); await tool('review_card', { deckId: 'bio', cardId: 'k1', grade: 'good' });
for (const a of [{ cardId: 'k3' }, { cardId: 'k3' }, { cardId: 'nix' }]) await tool('delete_card', { deckId: 'deck', ...a });
await tool('deck_stats', { deckId: 'deck' }); await tool('list_cards', { deckId: 'deck' }); await tool('get_document', { id: 'deck' });
database('nach Karten');

// ---- Modell ----
const answer = (content) => ({ status: 200, body: JSON.stringify({ choices: [{ message: { content } }] }) });
for (const mode of [undefined, 'explain', 'socratic', 'solve', 'quiz', 'nix']) { llm = answer('Antwort 😀 "x"'); await tool('ask_tutor', { prompt: 'Was ist ein Bruch? \ud83d', deckId: mode ? 'deck' : undefined, mode }); }
for (const [status, body] of [[500, '{"error":{"message":"voll"}}'], [429, '{"error":"text"}'], [400, '{"error":{"code":5}}'], [503, 'kein json'], [200, 'kein json'], [200, '{"choices":[]}'], [200, '{"choices":[{"message":{"content":["a",1]}}]}'], [200, 'null'], [201, '\ufeff{"choices":[{"message":{"content":"ok"}}]}']]) { llm = { status, body }; await tool('ask_tutor', { prompt: 'p', deckId: 'bio' }, `Status ${status} ${body}`); }
for (const [content, a] of [['[{"front":"a","back":"b"},{"front":"c"}]', {}], ['Text\n```JSON\n{"cards":[{"question":" q ","answer":"r"}]}\n```', { count: 1 }], ['{"flashcards":[{"frontText":"x","backText":0},{"front":0,"back":""}]}', { count: '3.5' }], ['vorn [{"front":"a","back":"b"}] hinten', { deckId: 'deck', sourceDeckId: 'deck' }], ['nichts', {}], ['[]', {}], ['[{"front":"a"}]', { deckId: 'bio' }], ['[{"front":"a"}]', { deckId: 'nix', count: -3 }],
  [JSON.stringify(Array.from({ length: 120 }, (_, i) => ({ front: 'f' + i, back: 'b' }))), { count: 500 }], ['{"cards":{"a":1}}', {}], ['```\n[{"front":"ohne sprache"}]\n```', { count: 0 }]]) { llm = answer(content); await tool('generate_cards', { prompt: 'Thema '.repeat(9), ...a }, content.slice(0, 60)); }
for (let i = 0; i + 1 < llmSeen.length; i += 2) {
  // Beide Server fragen gleichzeitig; die Reihenfolge in der Attrappe ist egal, der Inhalt nicht.
  const [a, b] = [llmSeen[i], llmSeen[i + 1]].map((x) => mask(node, JSON.stringify(x)));
  same(`Modellanfrage ${i / 2}`, a, b);
}
database('nach Modell');

// ---- Zufallstexte ----
const HTML = ['<b>', '</b>', '<strong>', '</STRONG>', '<i>', '</i>', '<em class="a>b">', '</em>', '<code>', '</code>', '<br>', '<BR/>', '<hr', '>', '<', '<p>', '</p>', '</p', '<h2>', '</h2>', '<h7>', '<li>', '<link>', '</li>', '<ul>', '</ul>', '<input data-marker="x">', '<input checked>', '<input data-marker="/" checked>', '<a href="u">', '<a data-wikilink="Ziel" href="v">', '<a data-wikilink="">', '<a href="a>b" x>', '</a>', '&amp;', '&lt;', '&amp;lt;', '&nbsp;', '&NBSP;', '&#39;', '&quot;', '&', ' ', '\n', '\n\n\n', '\t', '\r', 'a', 'ä', '😀', '\u00a0', '\u2028', '[[Bio]]', '#tag', '"', '- ', '\u0000', '\ud83d', '\ude00', '<!-- x -->', '<blockquote>', '<img src="x">'];
const MD = ['**', '*', '_', '__', '`', '```', '```js\n', '# ', '## ', '####### ', '- [ ] ', '* [x] ', '- [X] ', '- ', '[', ']', '[[', ']]', '|', '#', '(', ')', '](', '\n', '\n\n', '\r\n', '\r', ' ', '  ', 'a', 'b', 'wort', 'ä', '😀', '<b>', '&', '"', '\'', '\u2028', '\u00a0', '<ul>', '\ud83d', 'x_y'];
const glue = (parts, n) => Array.from({ length: 1 + rnd(n) }, () => pick(parts)).join('');
for (let i = 0; i < FUZZ; i++) {
  const content = i % 2 ? glue(HTML, 24) : glue(MD, 24);
  await tool('create_document', { title: 'Z' + glue(HTML, 3), content, contentFormat: i % 2 ? 'html' : 'markdown' }, `Zufall ${JSON.stringify(content)}`);
}
database('nach Zufallstexten');
const JSONISH = ['1', '1.0', '-0', '0.1', '1e5', '1E-7', '123456789012345678', '0.000001', '1e400', '1.7976931348623157e308', '"a"', '"\\u00e4\\/\\n"', '"\\ud83d\\ude00"', '"\\ud83d"', '"\\u0000"', 'true', 'null', '[]', '{}', '" "', '0.30000000000000004', '5e-324', '100000000000000000000000', '-1.50'];
const value = (d) => { const k = rnd(d > 3 ? 1 : 4); return k < 2 ? pick(JSONISH) : k === 2 ? `[${Array.from({ length: rnd(4) }, () => value(d + 1)).join(',')}]` : `{${Array.from({ length: rnd(6) }, () => `"${pick(['a', 'b', '1', '10', '02', 'v', 'kind', 'office', 'c\\u0061', 'ca', '__proto__', '😀'])}":${value(d + 1)}`).join(', ')}}`; };
for (let i = 0; i < FUZZ / 2; i++) {
  const text = `{"kind":${pick(['"notebook"', '"pdf"', '"deck"', '"x"', '5'])},"pages":[${value(1)},{"texts":[],"x":${value(1)}}],"cards":[${rnd(3) ? '' : `{"front":${value(2)},"back":${value(2)},"ease":${pick(JSONISH)},"interval":${pick(JSONISH)},"due":${pick(JSONISH)},"lastReview":${pick(JSONISH)},"id":${pick(['"k"', '5', '""'])}}`}],"e":${value(0)},"v":${value(2)}${rnd(4) ? '' : `,"office":${value(2)}`}}`;
  put('jsonzufall', 'J', text);
  // 1e400 ist in Node bis zum Schreiben unendlich, hier schon beim Lesen null.
  if (text.includes('1e400')) { await tool('get_document', { id: 'bio' }); continue; }
  await tool('update_document', { id: 'jsonzufall', content: 'x', append: true }, `JSON-Zufall ${text.slice(0, 200)}`); database(`JSON-Zufall ${text}`);
  await tool('get_document', { id: 'jsonzufall' });
}
for (const s of both) s.db.exec("DELETE FROM docs WHERE id = 'jsonzufall'");
const WORDS = ['a', 'b', 'bruch', 'mathe', 'bio', '-', '"', ' ', ' OR ', 'OR', '#', 'tag:', 'file:', 'task:', 'task-done:', '#tag', 'ä', '😀', 'x', 'zelle', 'wort', '\u00a0', '\n', 'Ziel', '-"', 'z'];
for (let i = 0; i < FUZZ; i++) { const query = glue(WORDS, 7); await tool(i % 3 ? 'advanced_search' : 'search_documents', { query, limit: 1 + rnd(100) }, `Suche ${JSON.stringify(query)}`); }
for (const s of both) s.db.exec('UPDATE docs SET updated_at = 1650000000000 + rowid');
await tool('get_graph'); await tool('list_documents', { kind: 'notebook' });

// ---- Sortierung ----
const CHARS = [...'aAäÄàâæbBcCçdDeEéèêfgGhiIïjklLłmnñNoOöÖøœpqrsSßẞtuUüÜvwxyYÿzZžčšđħ0123456789 -_.,;:!?()[]{}/\\\'"+*=<>|&%$€£§#@~^`´°²³½µ·–—…„“”‚‘’«»•→←✓✅😀📚🎉αβΩωПривет\u0301\u0308\u00a0\u200d\ufe0f'];
for (let round = 0; round < Math.ceil(FUZZ / 40); round++) {
  for (let i = 0; i < 100; i++) put('s' + i, glue(rnd(2) ? CHARS : CHARS.slice(0, 40), 1 + rnd(6)), html('sortierprobe'));
  await tool('advanced_search', { query: 'sortierprobe', limit: 100 }, `Sortierung ${round}`);
}
// Kleinschreibung: 32er-Bloecke gross in den Titel, klein in die Anfrage.
for (let from = 0x80; from < 0x1ea00; from += 32) {
  if ((from >= 0xd800 && from < 0xe000) || (from >= 0x3400 && from < 0xa000) || (from >= 0xac00 && from < 0xd800) || (from >= 0x11a00 && from < 0x16e00) || (from >= 0x17000 && from < 0x1e000)) continue;
  const block = String.fromCodePoint(...Array.from({ length: 32 }, (_, i) => from + i));
  put('gross', 'x' + block, ''); await tool('search_documents', { query: ('x' + block).toLowerCase() }, `Kleinschreibung ab U+${from.toString(16)}`);
}
const IDCHARS = [...'aAbBzZ019_.:-'];
for (const s of both) s.db.exec("DELETE FROM docs");
for (let i = 0; i < 100; i++) put(glue(IDCHARS, 6), 'x', '');
await tool('list_documents', {}, 'gleichzeitige IDs');

console.log(`${checks} Vergleiche, ${failed} Unterschiede`);
for (const s of both) { s.db.close(); s.child.kill('SIGTERM'); }
await Promise.all(both.map((s) => new Promise((r) => { if (s.child.exitCode !== null) r(); else s.child.on('exit', r); })));
if (blood.log().includes('trap')) console.log(blood.log().slice(-2000));
for (const s of both) fs.rmSync(s.dir, { recursive: true, force: true });
fake.closeAllConnections(); fake.close();
process.exit(failed ? 1 : 0);
