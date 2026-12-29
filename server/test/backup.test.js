'use strict';
// deploy/lxc/backup.js und restore.js: datierte Saetze, Spiegel, Aufraeumen.
// Beide laufen als echte Prozesse; Uhrzeit und Stoerungen kommen per --require.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const LXC = path.join(__dirname, '..', '..', 'deploy', 'lxc');
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-backup-'));
test.after(() => fs.rmSync(base, { recursive: true, force: true }));

const stub = path.join(base, 'stub.js');
fs.writeFileSync(stub, `
const fs = require('fs');
const now = Date.parse(process.env.T_NOW);
globalThis.Date = class extends Date {
  constructor(...a) { a.length ? super(...a) : super(now); }
  static now() { return now; }
};
const { copyFileSync, statfsSync } = fs;
const mode = process.env.T_COPY;
if (mode) fs.copyFileSync = (from, to) => {
  if (!from.endsWith('docs.db')) return copyFileSync(from, to);
  fs.writeFileSync(to, fs.readFileSync(from).subarray(0, 100));
  if (mode === 'kill') process.kill(process.pid, 'SIGKILL');
  if (mode === 'error') throw new Error('Netz weg');
};
fs.statfsSync = (p) => process.env.T_FULL && p === process.env.T_FULL ? { bavail: 10, bsize: 4096 } : statfsSync(p);
`);

function setup(t) {
  const dir = fs.mkdtempSync(path.join(base, 'case-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const f = { data: path.join(dir, 'data'), out: path.join(dir, 'out'), nas: path.join(dir, 'nas'), target: path.join(dir, 'target') };
  for (const d of Object.values(f)) fs.mkdirSync(d);
  put(f.data, 'auth.db', 'auth');
  put(f.data, 'users/u1/docs.db', 'start');
  return f;
}

function put(root, rel, value) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; CREATE TABLE IF NOT EXISTS t (v TEXT); DELETE FROM t');
  db.prepare('INSERT INTO t VALUES (?)').run(value);
  db.close();
}

function get(root, rel = 'users/u1/docs.db') {
  const db = new DatabaseSync(path.join(root, rel), { readOnly: true });
  try { return db.prepare('SELECT v FROM t').get().v; } finally { db.close(); }
}

function run(script, args, env = {}) {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(FW_|T_|NODE_OPTIONS)/.test(k)));
  const r = spawnSync(process.execPath, ['--require', stub, path.join(LXC, script), ...args],
    { encoding: 'utf8', env: { ...clean, T_NOW: '2026-03-20T02:17:00Z', ...env } });
  return { code: r.status, signal: r.signal, text: r.stdout + r.stderr };
}
const backup = (f, now, env, ...extra) => run('backup.js', ['--data', f.data, '--out', f.out, '--remote', f.nas, ...extra], { T_NOW: now, ...env });
const restore = (f, ...extra) => run('restore.js', ['--source', f.out, '--data', f.target, ...extra]);
const ok = (r) => { assert.equal(r.code, 0, r.text); return r; };
const sets = (root) => fs.readdirSync(root).filter((n) => n.startsWith('snapshot-')).sort();
const day = (n) => new Date(Date.UTC(2026, 2, n, 2, 17)).toISOString();
const name = (n) => `snapshot-${day(n).slice(0, 10)}T021700Z`;

test('Zwei Tage ergeben lokal und auf dem Spiegel zwei Saetze mit eigenem Stand', (t) => {
  const f = setup(t);
  ok(backup(f, day(1)));
  put(f.data, 'users/u1/docs.db', 'tag2');
  ok(backup(f, day(2)));
  for (const root of [f.out, f.nas]) {
    assert.deepEqual(sets(root), [name(1), name(2)]);
    assert.equal(get(path.join(root, name(1))), 'start');
    assert.equal(get(path.join(root, name(2))), 'tag2');
    assert.equal(get(path.join(root, name(2)), 'auth.db'), 'auth');
  }
});

test('Aufraeumen behaelt 14 Tage und verschont haendische und undatierte Dateien', (t) => {
  const f = setup(t);
  const foreign = ['auth.db', 'users/u1/docs.db', 'goodnotes-import-before-1.db', 'manuell/snapshot-2025-01-01T000000Z.db',
    'snapshot-2025-01-01/docs.db', 'snapshot-2025-01-01T000000Z-kopie/docs.db', 'snapshot-2025-01-02T000000Z/docs.db'];
  const old = new Date('2025-01-01T00:00:00Z');
  for (const root of [f.out, f.nas]) for (const rel of foreign) { put(root, rel, 'alt'); fs.utimesSync(path.join(root, rel), old, old); }
  for (let n = 1; n <= 16; n++) {
    ok(backup(f, day(n)));
    // Eine dazugelegte Datei schuetzt den ganzen Satz.
    if (n === 1) put(f.out, name(1) + '/meine-kopie.db', 'fremd');
  }
  const own = (root) => sets(root).filter((n) => n.startsWith('snapshot-2026'));
  const kept = Array.from({ length: 14 }, (_, i) => name(i + 3));
  assert.deepEqual(own(f.nas), kept);
  assert.deepEqual(own(f.out), [name(1), ...kept]);
  for (const root of [f.out, f.nas]) for (const rel of foreign) assert.equal(get(root, rel), 'alt', rel);
});

test('Der neueste Satz bleibt trotz Alter, auch wenn die Uhr zurueckspringt', (t) => {
  const f = setup(t);
  ok(backup(f, day(1)));
  ok(backup(f, day(40), {}, '--keep', '1'));
  assert.deepEqual(sets(f.out), [name(40)]);
  ok(backup(f, day(39), {}, '--keep', '1'));
  assert.deepEqual(sets(f.out), [name(39), name(40)]);
});

test('Ungueltiges --keep sichert, loescht nichts und meldet einen Fehler', (t) => {
  const f = setup(t);
  ok(backup(f, day(1)));
  for (const [i, keep] of ['0', 'abc', '1.5'].entries()) {
    const r = backup(f, day(40 + i), {}, '--keep', keep);
    assert.equal(r.code, 1);
    assert.match(r.text, /ganze Zahl/);
  }
  assert.deepEqual(sets(f.out), [name(1), name(40), name(41), name(42)]);
});

test('Unterbrochene Spiegelkopie laesst die alte Kopie stehen und loescht nichts', (t) => {
  const f = setup(t);
  ok(backup(f, day(1)));
  for (const [i, mode] of ['error', 'short', 'kill'].entries()) {
    const r = backup(f, day(30 + i), { T_COPY: mode });
    if (mode === 'kill') assert.equal(r.signal, 'SIGKILL');
    else { assert.equal(r.code, 1); assert.match(r.text, /Spiegeln nach .* fehlgeschlagen/); }
    assert.equal(get(path.join(f.nas, name(1))), 'start');
    assert.ok(sets(f.out).includes(name(1)));
    assert.ok(sets(f.out).includes(name(30 + i)), 'lokaler Satz ist fertig');
  }
  assert.deepEqual(sets(f.nas), [name(1), name(32) + '.partial']);
  // Der Rest des abgeschossenen Laufs verschwindet erst mit Abstand.
  ok(backup(f, day(33)));
  assert.ok(sets(f.nas).includes(name(32) + '.partial'));
  ok(backup(f, day(34)));
  assert.deepEqual(sets(f.nas), [name(33), name(34)]);
});

test('Gescheiterter Snapshot loescht nichts und laesst den Satz vom selben Tag heil', (t) => {
  const f = setup(t);
  ok(backup(f, day(1)));
  ok(backup(f, day(30), {}, '--keep', '99'));
  fs.writeFileSync(path.join(f.data, 'users/u1/docs.db'), 'keine Datenbank, nur Text '.repeat(50));
  const r = backup(f, day(30).replace('02:17', '09:00'));
  assert.equal(r.code, 1);
  for (const root of [f.out, f.nas]) {
    assert.deepEqual(sets(root), [name(1), name(30)]);
    assert.equal(get(path.join(root, name(30))), 'start');
  }
});

test('Zu wenig Platz: klare Meldung, nichts geschrieben, nichts geloescht', (t) => {
  const f = setup(t);
  ok(backup(f, day(1)));
  const local = backup(f, day(30), { T_FULL: f.out });
  assert.equal(local.code, 1);
  assert.match(local.text, /Zu wenig Speicherplatz in .*out/);
  assert.deepEqual(sets(f.out), [name(1)]);
  const mirror = backup(f, day(31), { T_FULL: f.nas });
  assert.equal(mirror.code, 1);
  assert.match(mirror.text, /Zu wenig Speicherplatz in .*nas/);
  assert.deepEqual(sets(f.out), [name(1), name(31)]);
  assert.deepEqual(sets(f.nas), [name(1)]);
});

test('Fehlender Spiegel: lokaler Satz entsteht trotzdem', (t) => {
  const f = setup(t);
  fs.rmdirSync(f.nas);
  assert.match(ok(backup(f, day(1))).text, /nur lokaler Snapshot/);
  assert.deepEqual(sets(f.out), [name(1)]);
  assert.equal(fs.existsSync(f.nas), false);
});

test('Restore: neuester Satz, gewaehltes Datum, genaue Uhrzeit und Spiegel', (t) => {
  const f = setup(t);
  ok(backup(f, day(1)));
  put(f.data, 'users/u1/docs.db', 'tag2-frueh');
  ok(backup(f, day(2)));
  put(f.data, 'users/u1/docs.db', 'tag2-spaet');
  ok(backup(f, day(2).replace('02:17', '20:00')));
  fs.mkdirSync(path.join(f.out, name(9) + '.partial')); // unfertig: zaehlt nicht
  put(f.out, 'users/u1/docs.db', 'undatiert');

  const list = ok(restore(f, '--list'));
  assert.match(list.text, /3 datierte Saetze, 1 undatierte/);
  assert.deepEqual(fs.readdirSync(f.target), []);

  ok(restore(f));
  assert.equal(get(f.target), 'tag2-spaet');
  assert.deepEqual(fs.readdirSync(f.target).filter((n) => n.startsWith('snapshot')), []);
  ok(restore(f, '--date', '2026-03-01'));
  assert.equal(get(f.target), 'start');
  ok(restore(f, '--date=2026-03-02'));
  assert.equal(get(f.target), 'tag2-spaet');
  ok(restore(f, '--date', '2026-03-02T021700Z'));
  assert.equal(get(f.target), 'tag2-frueh');
  ok(restore({ ...f, out: f.nas }));
  assert.equal(get(f.target), 'tag2-spaet');
  ok(restore(f, '--undated'));
  assert.equal(get(f.target), 'undatiert');

  for (const args of [['--date', '2026-03-05'], ['--date'], ['--date', '2026-03'], ['--date', '2026-03-01', '--undated']]) {
    assert.equal(restore(f, ...args).code, 1, args.join(' '));
  }
  assert.equal(get(f.target), 'undatiert');
});

test('Restore: alte undatierte Ablage ohne datierte Saetze', (t) => {
  const f = setup(t);
  put(f.out, 'auth.db', 'alt-auth');
  put(f.out, 'users/u1/docs.db', 'alt');
  ok(restore(f));
  assert.equal(get(f.target), 'alt');
  assert.equal(get(f.target, 'auth.db'), 'alt-auth');

  // Sobald datierte Ordner da sind, aber keiner brauchbar ist: nur auf Ansage.
  put(f.target, 'users/u1/docs.db', 'ziel');
  fs.mkdirSync(path.join(f.out, name(1)));
  const r = restore(f);
  assert.equal(r.code, 1);
  assert.match(r.text, /--undated/);
  assert.equal(get(f.target), 'ziel');
  ok(restore(f, '--undated'));
  assert.equal(get(f.target), 'alt');
});

test('Restore: beschaedigte und fehlende Dateien lassen das Ziel unveraendert', (t) => {
  const f = setup(t);
  ok(backup(f, day(1)));
  put(f.target, 'users/u1/docs.db', 'ziel');
  put(f.target, 'auth.db', 'ziel-auth');
  const doc = path.join(f.out, name(1), 'users/u1/docs.db');
  fs.writeFileSync(doc, Buffer.alloc(fs.statSync(doc).size, 1)); // gleiche Groesse, kaputter Inhalt
  fs.rmSync(path.join(f.out, name(1), 'auth.db'));
  const r = ok(restore(f));
  assert.match(r.text, /beschaedigt/);
  assert.match(r.text, /auth\.db fehlt/);
  assert.match(r.text, /0 wiederhergestellt, 2 uebersprungen/);
  assert.equal(get(f.target), 'ziel');
  assert.equal(get(f.target, 'auth.db'), 'ziel-auth');
});

test('Eine *.db im Ordner eines Nutzers, die keine Datenbank ist, wird als Datei gesichert', (t) => {
  const f = setup(t);
  const rel = 'users/u1/IServ/Home/Thumbs.db';
  const bytes = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 1, 2, 3]);
  fs.mkdirSync(path.join(f.data, path.dirname(rel)), { recursive: true });
  fs.writeFileSync(path.join(f.data, rel), bytes);
  ok(backup(f, day(1)));
  for (const root of [f.out, f.nas]) {
    assert.deepEqual(sets(root), [name(1)]);
    assert.deepEqual(fs.readFileSync(path.join(root, name(1), rel)), bytes);
    assert.equal(get(path.join(root, name(1))), 'start');
  }
  assert.match(ok(restore(f)).text, /3 wiederhergestellt, 0 uebersprungen/);
  assert.deepEqual(fs.readFileSync(path.join(f.target, rel)), bytes);
});

test('Ein kaputtes Konto haelt die anderen nicht auf, der Lauf scheitert und loescht nichts', (t) => {
  const f = setup(t);
  put(f.data, 'users/u2/docs.db', 'zwei');
  ok(backup(f, day(1)));
  ok(backup(f, day(2)));
  const file = path.join(f.data, 'users/u1/docs.db');
  const good = fs.readFileSync(file);
  fs.writeFileSync(file, 'keine Datenbank, nur Text '.repeat(50));
  put(f.data, 'users/u2/docs.db', 'zwei neu');
  const r = backup(f, day(30));
  assert.equal(r.code, 1);
  assert.match(r.text, /1 Datei\(en\) nicht gesichert: users\/u1\/docs\.db/);
  const incomplete = name(30).replace('snapshot', 'unvollstaendig');
  for (const root of [f.out, f.nas]) {
    assert.deepEqual(fs.readdirSync(root).sort(), [name(1), name(2), incomplete]);
    assert.equal(get(path.join(root, incomplete), 'users/u2/docs.db'), 'zwei neu');
    assert.equal(fs.existsSync(path.join(root, incomplete, 'users/u1/docs.db')), false);
  }

  // Ohne Datum zaehlt nur ein vollstaendiger Satz, mit Datum gibt es eine Warnung.
  ok(restore(f));
  assert.equal(get(f.target, 'users/u2/docs.db'), 'zwei');
  assert.match(ok(restore(f, '--list')).text, new RegExp(incomplete + ' .*es fehlt: users/u1/docs\\.db'));
  assert.match(ok(restore(f, '--date', '2026-03-30')).text, /WARNUNG: .*unvollstaendig/);
  assert.equal(get(f.target, 'users/u2/docs.db'), 'zwei neu');
  assert.equal(get(f.target), 'start');
  assert.match(ok(restore(f, '--list')).text, /2 datierte Saetze, 0 undatierte/);

  // Nach fehlerfreien Laeufen gilt die normale Aufbewahrung auch dafuer.
  fs.writeFileSync(file, good);
  ok(backup(f, day(31)));
  for (const root of [f.out, f.nas]) assert.deepEqual(fs.readdirSync(root).sort(), [name(31), incomplete]);
  ok(backup(f, day(44)));
  for (const root of [f.out, f.nas]) assert.deepEqual(fs.readdirSync(root).sort(), [name(31), name(44)]);
});

/* Hauptdatei mit 'alt', die bestaetigte Zeile value steht nur im WAL. */
function putWal(root, value, rel = 'users/u1/docs.db') {
  put(root, rel, 'alt');
  const file = path.join(root, rel);
  const live = new DatabaseSync(file);
  live.prepare('UPDATE t SET v = ?').run(value);
  const copies = ['', '-wal'].map((ext) => [file + ext, fs.readFileSync(file + ext)]);
  live.close();
  for (const [name, data] of copies) fs.writeFileSync(name, data);
  return file + '-wal';
}
const contents = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)).sort()
  .map((file) => [file, fs.readFileSync(file, 'base64')]);

test('Restore: Zeilen im WAL der Quelle kommen mit, die Quelle bleibt unveraendert', (t) => {
  const f = setup(t);
  putWal(f.out, 'nur im wal');
  put(f.out, 'auth.db', 'alt-auth');
  const before = contents(f.out);
  ok(restore(f));
  assert.equal(get(f.target), 'nur im wal');
  assert.deepEqual(contents(f.out), before);

  ok(backup(f, day(1)));
  const dated = contents(path.join(f.out, name(1)));
  ok(restore(f));
  assert.equal(get(f.target), 'start');
  assert.deepEqual(contents(path.join(f.out, name(1))), dated);
});

test('Restore: ein unlesbares WAL der Quelle wird gemeldet, nicht uebergangen', (t) => {
  for (const at of [20, 32 + 24 + 100]) { // Kopf, Inhalt des ersten Eintrags
    const f = setup(t);
    const wal = putWal(f.out, 'nur im wal');
    const data = fs.readFileSync(wal);
    data[at] ^= 255;
    fs.writeFileSync(wal, data);
    put(f.target, 'users/u1/docs.db', 'ziel');
    const before = contents(f.out);
    const r = restore(f);
    assert.equal(r.code, 1, r.text);
    assert.match(r.text, /docs\.db-wal enthaelt Aenderungen/);
    assert.equal(get(f.target), 'ziel');
    assert.deepEqual(contents(f.out), before);
  }
});

test('Restore: ein liegengebliebenes WAL am Ziel holt den alten Stand nicht zurueck', (t) => {
  const f = setup(t);
  // Selber Ausgangsstand wie im Satz, danach Aenderungen, die nur im WAL stehen.
  const wal = putWal(f.data, 'schlecht');
  const data = fs.readFileSync(wal);
  fs.rmSync(wal);
  ok(backup(f, day(1)));
  for (const ext of ['', '-wal']) {
    fs.mkdirSync(path.join(f.target, 'users/u1'), { recursive: true });
    fs.writeFileSync(path.join(f.target, 'users/u1/docs.db' + ext), ext ? data : fs.readFileSync(path.join(f.data, 'users/u1/docs.db')));
  }
  ok(restore(f));
  assert.equal(get(f.target), 'alt');
  assert.deepEqual(fs.readFileSync(path.join(f.target, 'users/u1/docs.db-wal.vor-restore')), data);
});
