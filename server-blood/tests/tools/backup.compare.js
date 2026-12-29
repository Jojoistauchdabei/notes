'use strict';
/* Vergleicht deploy/lxc/backup.js und restore.js mit den Blood-Programmen auf
 * derselben Fixture: Ausgabe, Exit-Code und kompletter Dateibaum.
 *   node test/backup.compare.js <ordner mit backup.js/restore.js> <ordner mit fw-*> [teil/anzahl]
 * Nur Wegwerfdaten unter mktemp; alle FW_*-Pfade zeigen dorthin. */
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const { spawnSync } = require('child_process');
const { DatabaseSync } = require('node:sqlite');
const [LXC, BIN] = [process.argv[2], process.argv[3]];
const [part, parts] = (process.argv[4] || '1/1').split('/').map(Number);
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-bkcmp-')), R = path.join(T, 'r');
const p = (...a) => path.join(R, ...a);
const stub = path.join(T, 'stub.js'), shim = path.join(T, 'shim.so');
fs.writeFileSync(stub, `const now = Number(process.env.T_NOW_MS);
globalThis.Date = class extends Date { constructor(...a) { a.length ? super(...a) : super(now); } static now() { return now; } };`);
{ const r = spawnSync('clang', ['-O1', '-shared', '-fPIC', '-o', shim, path.join(__dirname, 'shim.c'), '-ldl'], { encoding: 'utf8' }); if (r.status) throw new Error(r.stderr); }
const put = (rel, v, mode = 'WAL') => { fs.mkdirSync(path.dirname(p(rel)), { recursive: true }); const d = new DatabaseSync(p(rel)); d.exec(`PRAGMA journal_mode=${mode}; CREATE TABLE IF NOT EXISTS t(v TEXT); DELETE FROM t`); d.prepare('INSERT INTO t VALUES(?)').run(v); d.close(); };
const raw = (rel, v = '') => { fs.mkdirSync(path.dirname(p(rel)), { recursive: true }); fs.writeFileSync(p(rel), v); };
const live = (rel, v) => { put(rel, 'alt'); const d = new DatabaseSync(p(rel)); d.prepare('UPDATE t SET v=?').run(v); const c = ['', '-wal'].map((x) => [p(rel) + x, fs.readFileSync(p(rel) + x)]); d.close(); for (const [f, b] of c) fs.writeFileSync(f, b); };
const set = (root, name, o = {}) => { put(`${root}/${name}/auth.db`, name); put(`${root}/${name}/users/u1/docs.db`, name); const files = ['auth.db', 'users/u1/docs.db'].map((rel) => ({ rel, size: fs.statSync(p(root, name, rel)).size })); raw(`${root}/${name}/snapshot.json`, o.raw ?? JSON.stringify({ files, ...o.extra })); };
const base = () => { for (const d of ['data', 'out', 'nas', 'target']) fs.mkdirSync(p(d), { recursive: true }); put('data/auth.db', 'auth'); put('data/users/u1/docs.db', 'eins'); };
const cases = [];
const b = (name, setup, ...argsets) => (argsets.length ? argsets : [[]]).forEach((a) => cases.push({ s: 'backup', name, setup, args: typeof a === 'function' ? a : () => ['--data', p('data'), '--out', p('out'), '--remote', p('nas'), ...a] }));
const r = (name, setup, ...argsets) => (argsets.length ? argsets : [[]]).forEach((a) => cases.push({ s: 'restore', name, setup, args: () => ['--source', p('out'), '--data', p('target'), ...a] }));
const S = (d, t = '021700') => `snapshot-${d}T${t}Z`, U = (d) => `unvollstaendig-${d}T021700Z`;
const many = () => { base(); for (const root of ['out', 'nas']) {
  for (const d of ['2025-01-01', '2025-13-01', '2026-02-30', '2026-03-01', '2026-03-06', '2026-03-07', '2026-03-08', '2026-03-19']) set(root, S(d));
  set(root, S('2025-02-01'), { raw: '{' }); set(root, S('2025-02-02'), { raw: 'null' }); set(root, S('2025-02-03'), { raw: '{"files":{}}' }); set(root, S('2025-02-04'), { raw: '{"files":[null]}' });
  set(root, S('2025-02-05'), { raw: '{"files":[{"rel":"auth.db"},{"x":1}]}' }); set(root, S('2025-02-06')); raw(`${root}/${S('2025-02-06')}/users/u1/docs.db-wal`); raw(`${root}/${S('2025-02-06')}/snapshot.json-shm`);
  set(root, S('2025-02-07')); raw(`${root}/${S('2025-02-07')}/users/neu.txt`); set(root, S('2025-02-08')); fs.symlinkSync('/nirgends', p(root, S('2025-02-08'), 'link')); set(root, S('2025-02-09')); fs.mkdirSync(p(root, S('2025-02-09'), 'leer/tief'), { recursive: true });
  set(root, U('2025-03-01'), { extra: { missing: ['users/u2/docs.db', 'x'] } }); set(root, U('2026-03-19'), { extra: { missing: [] } });
  for (const x of [S('2026-03-18'), S('2026-03-19', '000000'), S('2026-03-20'), S('2025-14-01'), U('2025-01-01')]) { raw(`${root}/${x}.partial/auth.db`, 'x'); raw(`${root}/${x}.partial/tief/a`, 'x'); }
  set(root, S('2025-01-01') + '-kopie'); set(root, 'manuell'); raw(`${root}/${S('2025-05-05')}`, 'datei'); fs.symlinkSync(p('data'), p(root, S('2025-06-06'))); put(`${root}/auth.db`, 'undatiert'); put(`${root}/users/u1/docs.db`, 'undatiert'); } };
b('normal', base, [], ['--keep', '1'], ['--keep=0'], ['--keep', 'x'], ['--keep', '1.5'], ['--keep', '1e1'], ['--keep='], ['--remote', ''], ['--keep', '99999999999999999999']);
b('viele Saetze', many, [], ['--keep', '1'], ['--keep', '3000'], ['--keep', '0x0d'], ['--keep', 'nein']);
b('ohne Spiegel', () => { base(); fs.rmdirSync(p('nas')); });
b('nur Umgebung', base, () => []);
b('relativer Spiegel', base, () => ['--remote', 'r/nas/../nas/']);
b('Spiegel ist Datei', () => { base(); fs.rmdirSync(p('nas')); raw('nas', 'x'); });
b('Ziel gesperrt', () => { base(); fs.chmodSync(p('out'), 0o555); });
b('Ziel ist Datei', () => { base(); fs.rmdirSync(p('out')); raw('out', 'x'); });
b('Satz schon da', () => { base(); set('out', S('2026-03-20')); });
b('Satz nur auf Spiegel', () => { base(); set('nas', S('2026-03-20')); });
b('unfertiger von eben', () => { base(); fs.mkdirSync(p('out', S('2026-03-20') + '.partial')); });
b('keine Daten', () => { base(); fs.rmSync(p('data'), { recursive: true }); });
b('leere Daten', () => { base(); fs.rmSync(p('data'), { recursive: true }); fs.mkdirSync(p('data')); });
b('gesperrter Ordner', () => { many(); put('data/users/u2/docs.db', 'zwei'); fs.chmodSync(p('data/users/u2'), 0); });
b('gesperrtes data', () => { many(); fs.chmodSync(p('data'), 0); });
b('alles kaputt', () => { many(); raw('data/auth.db', 'x'.repeat(5000)); raw('data/users/u1/docs.db', 'y'); });
b('leere DBs', () => { base(); raw('data/auth.db'); raw('data/x.db'); raw('data/kurz.db', 'SQLite'); raw('data/users/u1/IServ/a.db', 'SQLite format 3\0Rest'); raw('data/users/u1/neben.db', 'text'); });
b('Arten', () => { base(); live('data/users/u2/docs.db', 'im wal'); put('data/social.db', 's', 'DELETE'); put('data/extra/x.db', 'x', 'DELETE'); fs.symlinkSync(p('data/auth.db'), p('data/link.db')); fs.mkdirSync(p('data/ordner.db')); put('data/users/Ä "ö"/docs.db', 'uml'); raw('data/users/u1/IServ/gesperrt.db', 'x'); fs.chmodSync(p('data/users/u1/IServ/gesperrt.db'), 0); });
b('beschaedigte Seiten', () => { base(); const f = p('data/users/u1/docs.db'), x = fs.readFileSync(f); x.fill(7, 4096 + 100); fs.writeFileSync(f, x); });
r('nichts da', base, [], ['--list'], ['--undated'], ['--date', '2026-03-01']);
r('viele Saetze', many, [], ['--list'], ['--undated'], ['--date', '2026-03-07'], ['--date', '2026-03-19T021700Z'], ['--date=2025-03-01'], ['--date', '2025-02-05'], ['--date', '2026-01-01'], ['--date', 'x'], ['--date', '2026-03-1'], ['--date='], ['--date', '--list'], ['--undated', '--date=2026-03-07'], ['--undated', '--list']);
r('Quelle fehlt', () => { base(); fs.rmdirSync(p('out')); });
r('Quelle ist Datei', () => { base(); fs.rmdirSync(p('out')); raw('out'); });
r('nur unbrauchbare', () => { base(); fs.mkdirSync(p('out', S('2026-03-01'))); put('out/auth.db', 'u'); }, [], ['--undated'], ['--list']);
r('nur unfertige', () => { base(); fs.mkdirSync(p('out', S('2026-03-01') + '.partial')); });
r('Quelle ohne WAL-Modus', () => { base(); put('out/auth.db', 'del', 'DELETE'); put('out/b.db', 'wal'); });
r('Quelle mit WAL', () => { base(); live('out/auth.db', 'neu'); live('out/b.db', 'neu'); const f = p('out/b.db-wal'), x = fs.readFileSync(f); x[20] ^= 255; fs.writeFileSync(f, x); live('out/c.db', 'neu'); fs.truncateSync(p('out/c.db-wal'), 40); live('out/d.db', 'neu'); fs.truncateSync(p('out/d.db-wal'), 20); live('out/e.db', 'neu'); fs.appendFileSync(p('out/e.db-wal'), Buffer.alloc(5000, 3)); });
r('Reste am Ziel', () => { many(); for (const x of ['-wal', '-shm', '-journal', '.restore-partial', '.restore-partial-wal']) raw('target/auth.db' + x, 'alt' + x); raw('target/auth.db-wal.vor-restore', 'aelter'); });
r('Ziel gesperrt', () => { many(); fs.chmodSync(p('target'), 0o555); });
r('Datei im Weg', () => { many(); raw('target/users', 'x'); });
r('seltsame Liste', () => { base(); const n = S('2026-03-01'); set('out', n); const size = fs.statSync(p('out', n, 'auth.db')).size; raw(`out/${n}/a.db`, 'text'); raw(`out/${n}/snapshot.json`, JSON.stringify({ files: [{ rel: 'a.db', size: 4, plain: true }, { rel: 'auth.db', size: String(size) }, { rel: 'auth.db', size }, { rel: 'auth.db', size }, {}, { rel: '../../../data/auth.db', size }, { rel: 'fehlt.db', size: 1 }] })); });
r('Eintrag null', () => { base(); set('out', S('2026-03-01'), { raw: '{"files":[null]}' }); }, ['--list']);
r('leere Liste', () => { base(); set('out', S('2026-03-01'), { raw: '{"files":[]}' }); });

const rm = (d) => { spawnSync('chmod', ['-R', 'u+rwX', d]); fs.rmSync(d, { recursive: true, force: true }); };
/* Pruefsummen vor dem Lauf: das Salt im WAL ist bei jedem Aufbau zufaellig, deshalb
 * zaehlt bei -wal-Dateien "unveraendert" statt der Pruefsumme. */
function sums() {
  const m = new Map();
  (function walk(d) { let l; try { l = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of l) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else if (e.isFile() && f.endsWith('-wal')) m.set(f, fs.readFileSync(f, 'latin1')); } })(R);
  return m;
}
function state(before) {
  spawnSync('chmod', ['-R', 'u+rwX', R]);
  const out = [];
  (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const f = path.join(d, e.name);
    // Leere Begleiter lebender Quellen: SQLite legt sie beim Lesen an.
    if (e.isDirectory()) { out.push(f + '/'); walk(f); continue; }
    if (!e.isFile()) { out.push(f + '@'); continue; }
    const x = fs.readFileSync(f);
    if (/-shm$/.test(f) && x.length === 32768) { out.push(f); continue; }
    if (before.has(f) && before.get(f) === x.toString('latin1')) { out.push(f + ' unveraendert'); continue; }
    if (x.subarray(0, 15).toString() === 'SQLite format 3' && x.length >= 100) x.fill(0, 92, 100); // Versionsnummer der Bibliothek
    out.push(`${f} ${x.length} ${crypto.createHash('sha1').update(x).digest('hex')}`);
  } })(R);
  return out.join('\n');
}
let bad = 0, n = 0;
try {
  cases.forEach((c, i) => {
    if (i % parts !== part - 1) return;
    rm(R); c.setup();
    const env = { PATH: process.env.PATH, HOME: T, T_NOW_MS: String(Date.parse('2026-03-20T02:17:00.500Z')), FW_DATA_DIR: p('data'), FW_BACKUP_DIR: p('out'), FW_BACKUP_REMOTE: '' };
    // Zweimal am selben Pfad aufbauen: gesperrte Ordner lassen sich nicht kopieren.
    const go = (cmd, a, extra) => { const before = sums(); const q = spawnSync(cmd, a, { env: { ...env, ...extra }, cwd: T, encoding: 'utf8' }); return { code: q.status, signal: q.signal, pid: q.pid, out: q.stdout.replaceAll('probe-' + q.pid, 'probe'), err: q.stderr.split('\n').filter((l) => !/^\s+at |^\s*$|ExperimentalWarning|--trace-warnings|^\s*(errno|code|syscall|path|dest|errcode|errstr|\[cause\])\b|^[{}]/.test(l)).join('\n').replaceAll('probe-' + q.pid, 'probe'), state: state(before) }; };
    const args = c.args();
    const x = go(process.execPath, ['--require', stub, path.join(LXC, c.s + '.js'), ...args], {});
    rm(R); c.setup();
    const y = go(path.join(BIN, 'fw-' + c.s), args, { LD_PRELOAD: shim });
    n++;
    const diff = ['code', 'signal', 'out', 'err', 'state'].filter((k) => x[k] !== y[k]);
    if (diff.length) { bad++; console.log(`ABWEICHUNG ${c.s} ${c.name} [${args.slice(4).join(' ')}]: ${diff}`); for (const k of diff) { const l = String(x[k]).split('\n'), m = String(y[k]).split('\n'); for (const q of l.filter((z) => !m.includes(z)).slice(0, 4)) console.log(`   ${k} node : ${q}`); for (const q of m.filter((z) => !l.includes(z)).slice(0, 4)) console.log(`   ${k} blood: ${q}`); } }
  });
} finally { rm(T); }
console.log(`${n} Laeufe verglichen, ${bad} Abweichungen`);
process.exit(bad ? 1 : 0);
