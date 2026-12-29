// Zeit und Speicher von Suche und Graph bei 500 Dokumenten: node bench.mjs /tmp/mcp-server
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';

const HERE = import.meta.dirname;
const status = (pid, key) => Number(new RegExp(`${key}:\\s+(\\d+)`).exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8'))[1]) / 1024;
const port = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const words = 'Bruch Zähler Nenner Zelle Mitose Vokabel Straße Übung Gleichung Dreieck Energie Kraft Masse Revolution Napoleon Gedicht'.split(' ');
let seed = 5; const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
/* Etwa 330 KB je Dokument: 10 Seiten mit Strichen und Text, dazu Verweise. */
const doc = (i) => JSON.stringify({ v: 1, pages: Array.from({ length: 10 }, (_, p) => ({ id: `p${p}`, bg: null, images: [],
  strokes: Array.from({ length: 25 }, () => ({ color: '#111', size: 3, points: Array.from({ length: 30 }, () => ({ x: rnd(10000) / 10, y: rnd(14000) / 10, p: rnd(100) / 100 })) })),
  texts: [{ id: 't', x: 0.1, y: 0.1, html: `<h2>Seite ${p}</h2><p>${Array.from({ length: 120 }, () => words[rnd(words.length)]).join(' ')} #fach${i % 7} <a data-wikilink="Dokument ${rnd(500)}">x</a></p>` }] })) });
const contents = Array.from({ length: 500 }, (_, i) => doc(i));
console.log(`500 Dokumente, zusammen ${(contents.reduce((n, c) => n + c.length, 0) / 1e6).toFixed(0)} MB`);

async function run(name, cmd, args) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-mcp-bench-'));
  const p = await port();
  const child = spawn(cmd, args, { stdio: 'ignore', env: { ...process.env, FW_DATA_DIR: dir, FW_FILES_DIR: dir + '/files', FW_ARCHIVE_DIR: dir + '/archive', FW_HOST: '127.0.0.1', FW_PORT: String(p), FW_APP_DIR: dir } });
  process.on('exit', () => child.kill('SIGKILL'));
  const base = `http://127.0.0.1:${p}`;
  for (let i = 0; i < 100; i++) { try { await fetch(base + '/api/health'); break; } catch { await new Promise((r) => setTimeout(r, 50)); } }
  const reg = await fetch(base + '/api/auth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"email":"a@example.org","password":"passwort123"}' });
  const cookie = reg.headers.get('set-cookie').split(';')[0], user = (await reg.json()).user.id;
  const call = async (tool, a) => { const t = performance.now(); const r = await fetch(base + '/api/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: a } }) }); const text = await r.text(); return [performance.now() - t, text]; };
  await call('list_folders', {});
  const db = new DatabaseSync(path.join(dir, 'users', user, 'docs.db'));
  db.exec('BEGIN'); const ins = db.prepare('INSERT INTO docs (id,title,content,created_at,updated_at) VALUES (?,?,?,1600000000000,?)');
  contents.forEach((c, i) => ins.run('d' + i, 'Dokument ' + i, c, 1600000000000 + i)); db.exec('COMMIT'); db.close();
  const out = { start: status(child.pid, 'VmRSS') }, answers = [];
  for (const [label, tool, a] of [['Suche ohne Treffer', 'search_documents', { query: 'gibtesnicht' }], ['Suche', 'search_documents', { query: 'napoleon' }], ['Suchsprache', 'advanced_search', { query: 'mitose -tag:fach3 OR file:"dokument 7"', limit: 50 }], ['Graph', 'get_graph', {}], ['Liste', 'list_documents', {}]]) {
    const times = [];
    for (let i = 0; i < 7; i++) { const [ms, text] = await call(tool, a); times.push(ms); if (!i) answers.push(text); }
    out[label] = times.sort((x, y) => x - y)[3];
  }
  out.spitze = status(child.pid, 'VmHWM'); out.danach = status(child.pid, 'VmRSS');
  child.kill('SIGTERM'); await new Promise((r) => child.on('exit', r)); fs.rmSync(dir, { recursive: true, force: true });
  console.log(name, Object.fromEntries(Object.entries(out).map(([k, v]) => [k, Math.round(v * 10) / 10])));
  return answers;
}
const a = await run('node ', process.execPath, [path.join(HERE, '../../.ref/server/index.js')]);
const b = await run('blood', process.argv[2], []);
console.log('Antworten gleich:', a.every((x, i) => x === b[i]));
