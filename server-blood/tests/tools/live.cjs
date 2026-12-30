'use strict';
/* Werkzeuge neben einem laufenden Dienst: der GC darf keine Datei loeschen, die gerade wieder
 * eingetragen wird, und der Restore keine geoeffnete Datenbank ersetzen.
 *   node tests/tools/live.cjs <ordner mit fw-gc, fw-backup, fw-restore> <fwserver> */
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const { spawn, spawnSync } = require('child_process'), { DatabaseSync } = require('node:sqlite');
const [BIN, SERVER] = process.argv.slice(2), SCHEMA = fs.readFileSync(path.join(__dirname, '../../../server/schema.sql'), 'utf8');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-live-')), p = (...a) => path.join(T, ...a), wait = (ms) => new Promise((r) => setTimeout(r, ms));
const env = { ...process.env, FW_DATA_DIR: p('data'), FW_FILES_DIR: p('hot'), FW_ARCHIVE_DIR: p('cold'), FW_BACKUP_DIR: p('backup') };
let bad = 0; const ok = (n, c, x = '') => { if (!c) bad++; console.log((c ? '  OK   ' : '  FAIL ') + n + (c ? '' : ' -> ' + x)); };
const sha = (c) => crypto.createHash('sha256').update(c).digest('hex'), OLD = Date.now() - 400 * 86400000;
const file = (s) => p('hot', s.slice(0, 2), s.slice(2, 4), s + '.png');
const user = (name) => { fs.mkdirSync(p('data/users', name), { recursive: true }); const d = new DatabaseSync(p('data/users', name, 'docs.db')); d.exec('PRAGMA journal_mode=WAL;' + SCHEMA + ';CREATE TABLE IF NOT EXISTS docs (id TEXT PRIMARY KEY)'); return d; };
const add = (d, s) => { d.prepare('INSERT INTO files VALUES (?,?,?,?,?,?)').run(s, 1, 'image/png', 'hot', OLD, OLD); fs.mkdirSync(path.dirname(file(s)), { recursive: true }); fs.writeFileSync(file(s), 'x'); };
const gc = () => new Promise((r) => { const c = spawn(path.join(BIN, 'fw-gc'), ['--delete', '--json'], { env }); let out = ''; c.stdout.on('data', (b) => { out += b; }); c.on('close', (code) => r({ code, out })); });
(async () => {
  for (const d of ['data', 'hot', 'cold']) fs.mkdirSync(p(d), { recursive: true });
  const a = user('alice'), b = user('bob'), [used, wieder, weg, fremd] = ['used', 'wieder', 'weg', 'fremd'].map(sha);
  for (const s of [used, wieder, weg, fremd]) add(a, s);
  a.prepare('INSERT INTO file_refs VALUES (?,?)').run(used, 'd1');
  b.prepare('INSERT INTO files VALUES (?,?,?,?,?,?)').run(used, 1, 'image/png', 'hot', OLD, Date.now()); b.prepare('INSERT INTO file_refs VALUES (?,?)').run(used, 'd1');
  // Waehrend der GC wartet, benutzt ein Dokument die Datei wieder.
  a.exec('BEGIN IMMEDIATE'); a.prepare('INSERT INTO file_refs VALUES (?,?)').run(wieder, 'd2'); a.prepare('UPDATE files SET last_used_at=? WHERE sha256=?').run(Date.now(), wieder);
  const run = gc(); await wait(1200);
  ok('waehrend der Schreibsperre ist nichts geloescht', [wieder, weg, fremd].every((s) => fs.existsSync(file(s))));
  b.prepare('INSERT INTO files VALUES (?,?,?,?,?,?)').run(fremd, 1, 'image/png', 'hot', Date.now(), Date.now());
  a.exec('COMMIT'); const r = await run, has = (d, s) => !!d.prepare('SELECT 1 FROM files WHERE sha256=?').get(s);
  ok('wieder benutzte Datei bleibt samt Eintrag', fs.existsSync(file(wieder)) && has(a, wieder), r.out);
  ok('Datei eines anderen Nutzers bleibt', fs.existsSync(file(fremd)) && has(b, fremd), r.out);
  ok('verwaiste Datei ist weg', !fs.existsSync(file(weg)) && !has(a, weg), r.out);
  // Dauerlauf: Dateien wechseln den Besitzer, waehrend der GC laeuft.
  const many = Array.from({ length: 400 }, (_, i) => sha('m' + i)); a.exec('BEGIN'); for (const s of many) add(a, s); a.exec('COMMIT');
  const race = gc(); let taken = 0;
  for (const s of [...many].reverse()) { b.prepare('INSERT OR IGNORE INTO files VALUES (?,?,?,?,?,?)').run(s, 1, 'image/png', 'hot', Date.now(), Date.now()); if (!fs.existsSync(file(s))) { fs.mkdirSync(path.dirname(file(s)), { recursive: true }); fs.writeFileSync(file(s), 'x'); } taken++; if (taken % 20 === 0) await wait(1); }
  await race; const lost = many.filter((s) => !fs.existsSync(file(s)));
  ok('Dauerlauf: keine eingetragene Datei verloren', !lost.length, lost.length + ' von ' + many.length);
  ok('keine beiseitegelegten Reste', !fs.readdirSync(p('hot'), { recursive: true }).some((f) => String(f).endsWith('.geloescht')));
  a.close(); b.close();

  const port = 19600 + Math.floor(Math.random() * 300), start = async () => { const s = spawn(SERVER, [], { env: { ...env, FW_HOST: '127.0.0.1', FW_PORT: String(port), FW_APP_DIR: p('app') }, stdio: 'ignore' }); process.on('exit', () => s.kill('SIGKILL')); await wait(900); await fetch(`http://127.0.0.1:${port}/api/auth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'a@example.org', password: 'passwort123', name: 'N' }) }).catch(() => {}); return s; };
  let s = await start();
  ok('Backup neben dem Server', spawnSync(path.join(BIN, 'fw-backup'), ['--out', p('backup')], { env }).status === 0);
  const restore = () => spawnSync(path.join(BIN, 'fw-restore'), [], { env, encoding: 'utf8' }), before = fs.statSync(p('data/auth.db')).ino;
  let q = restore(); ok('Restore bei laufendem Server bricht ab und aendert nichts', q.status === 1 && /Dienst anhalten/.test(q.stderr) && fs.statSync(p('data/auth.db')).ino === before, q.status + q.stderr + q.stdout);
  const end = new Promise((r2) => s.on('close', r2)); s.kill('SIGTERM'); await end;
  q = restore(); ok('Restore nach dem Anhalten', q.status === 0 && /[1-9] wiederhergestellt, 0 /.test(q.stdout), q.stdout + q.stderr);
  fs.rmSync(T, { recursive: true, force: true }); process.exit(bad ? 1 : 0);
})();
