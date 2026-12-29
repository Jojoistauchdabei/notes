'use strict';
/* Vergleicht .ref/server/gc.js mit dem Blood-Programm: dieselbe Fixture am selben
 * Pfad, danach Ausgabe, Exit-Code, Datenbankinhalt und Dateibaum.
 *   node test/gc.compare.js /pfad/zu/fw-gc [teil/anzahl]
 * Mit z. B. 1/4 bis 4/4 laufen vier unabhaengige Teile gleichzeitig.
 * Nur Wegwerfdaten unter mktemp; FW_DATA_DIR zeigt immer dorthin. */
const fs = require('fs'), os = require('os'), path = require('path');
const { spawnSync } = require('child_process');
const { DatabaseSync } = require('node:sqlite');
const REF = path.join(__dirname, '../../.ref/server');
const BIN = process.argv[2] || '/tmp/fw-gc';
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-gccmp-'));
const R = path.join(T, 'r'), SAVE = path.join(T, 'save');
const SCHEMA = fs.readFileSync(path.join(REF, 'schema.sql'), 'utf8');
const DAY = 86400000, sha = (c) => c.repeat(64);
const p = (...a) => path.join(R, ...a);
const sql = (user, ...stmts) => { const d = new DatabaseSync(p('data/users', user, 'docs.db')); for (const s of stmts) Array.isArray(s) ? d.prepare(s[0]).run(...s.slice(1)) : d.exec(s); d.close(); };
const user = (name) => { fs.mkdirSync(p('data/users', name), { recursive: true }); sql(name, SCHEMA, 'CREATE TABLE IF NOT EXISTS docs (id TEXT PRIMARY KEY)'); };
const file = (name, s, size, mime, tier, days) => sql(name, ['INSERT INTO files VALUES (?,?,?,?,?,?)', s, size, mime, tier, Date.now() - days * DAY, Date.now() - days * DAY]);
const ref = (name, s) => sql(name, ['INSERT INTO file_refs VALUES (?,?)', s, 'd1']);
const put = (tier, s, ext) => { const f = p(tier, s.slice(0, 2), s.slice(2, 4), `${s}.${ext}`); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); return f; };
const base = () => {
  for (const d of ['data/users/alice', 'hot', 'cold']) fs.mkdirSync(p(d), { recursive: true });
  const r = spawnSync(process.execPath, [path.join(REF, 'test/make-fixture.js'), p('data/users/alice/docs.db'), p('hot'), p('cold')]);
  if (r.status) throw new Error(String(r.stderr));
};
const two = () => { base(); user('bob'); file('bob', sha('c'), 819200, 'image/png', 'hot', 1); file('bob', sha('7'), 1300, 'application/json', 'hot', 300); ref('bob', sha('1')); put('hot', sha('7'), 'json'); };
const E = () => ({ FW_FILES_DIR: p('hot'), FW_ARCHIVE_DIR: p('cold') });
const cases = [];
const add = (name, setup, env, ...argsets) => argsets.forEach((args) => cases.push({ name, setup, env, args }));
const all = [[], ['--delete'], ['--cold'], ['--restore-cold'], ['--delete', '--cold'], ['--delete', '--cold', '--restore-cold']];
add('basis', base, E, ...all);
add('zwei Nutzer, geteilte Bytes', two, E, ...all);
for (const n of ['0', 'abc', '', '-5', '1e3', '0x10', '.5', '100.25', 'Infinity', '-Infinity', '1e400', ' 90 ', '9_0', '1e21'])
  add(`Tage=${JSON.stringify(n)}`, two, E, ['--delete', `--orphan-days=${n}`], ['--delete', '--orphan-days', n], ['--cold', '--cold-days=' + n]);
add('Umgebung statt Option', two, () => ({ ...E(), FW_ORPHAN_DAYS: '5', FW_COLD_DAYS: 'x' }), ['--delete'], []);
add('ohne Wert', two, E, ['--orphan-days'], ['--orphan-days', '--delete'], ['--data', '--delete'], ['--data', '--delete', `--data=${R}/data/../data/`]);
add('kein Ablagepfad', two, () => ({ FW_FILES_DIR: '' }), ...all);
add('Pfade aus der DB', () => { two(); for (const u of ['alice', 'bob']) sql(u, ['INSERT INTO file_tiers VALUES (?,?)', 'cold', p('cold')], ['INSERT INTO file_tiers VALUES (?,?)', 'alt', 'x'], ['INSERT INTO file_tiers VALUES (?,?)', 'hot', p('hot') + '//']); }, () => ({}), ...all);
add('nur heiss', two, () => ({ FW_FILES_DIR: p('hot') }), ...all);
add('heiss fehlt auf der Platte', two, () => ({ FW_FILES_DIR: p('weg'), FW_ARCHIVE_DIR: p('cold') }), ...all);
add('leerer Index', () => { base(); sql('alice', 'DELETE FROM file_refs'); }, E, ...all);
add('leerer Index neben vollem', () => { two(); sql('bob', 'DELETE FROM file_refs'); }, E, ...all);
add('kaputte DB daneben', () => { two(); fs.mkdirSync(p('data/users/zoe')); fs.writeFileSync(p('data/users/zoe/docs.db'), 'kein sqlite '.repeat(99)); }, E, ...all);
add('docs.db ist Ordner', () => { two(); fs.mkdirSync(p('data/users/aaa/docs.db'), { recursive: true }); }, E, ...all);
add('docs fehlt', () => { two(); sql('alice', 'DROP TABLE docs'); }, E, ...all);
add('kein Schema', () => { two(); fs.mkdirSync(p('data/users/carl')); sql('carl', 'CREATE TABLE x (y)'); fs.writeFileSync(p('data/users/notiz.txt'), ''); fs.mkdirSync(p('data/users/leer')); }, E, ...all);
add('Schreibschutz', () => { two(); fs.chmodSync(p('hot/cc/cc'), 0o555); fs.chmodSync(p('hot/bb/bb'), 0o555); fs.chmodSync(p('cold'), 0o555); }, E, ...all);
add('Datei im Weg', () => { base(); fs.writeFileSync(p('cold/bb'), 'x'); }, E, ['--cold']);
add('users ist Datei', () => { fs.mkdirSync(p('data'), { recursive: true }); fs.writeFileSync(p('data/users'), ''); }, E, []);
add('kein data', () => fs.mkdirSync(R, { recursive: true }), E, [], ['--delete']);
add('Links und Streuner', () => { two(); fs.symlinkSync(p('hot'), p('cold/schleife')); fs.symlinkSync(p('hot/ff/ff', sha('f') + '.bin'), p('cold', sha('2') + '.BIN')); put('cold', sha('3'), 'tar.gz'); put('hot', sha('4'), 'x_y'); put('hot', sha('A'), 'jpg'); fs.writeFileSync(p('hot', sha('5')), 'ohne'); }, E, ...all);
add('toter Link', () => { two(); fs.symlinkSync('/nirgendwo', p('cold', sha('2') + '.bin')); }, E, ...all);
add('seltsame Zeilen', () => { two(); const old = [Date.now() - 400 * DAY, Date.now() - 400 * DAY];
  for (const [s, m] of [['../../../opfer', 'image/png'], ['a', null], ['', ''], ['ä€😀x', ' IMAGE/PNG ; x'], ['abc\0def', 'image/gif'], ['ab"\n\u0001\\', '\u00a0image/webp']]) sql('alice', ['INSERT INTO files VALUES (?,?,?,?,?,?)', s, 7, m, 'hot', ...old]);
  fs.writeFileSync(p('opfer.png'), 'x'); }, E, ...all);
add('grosse Zahlen', () => { two(); sql('bob', 'UPDATE files SET size = 9007199254740991'); }, E, []);
add('zu grosse Zahl', () => { two(); sql('bob', 'UPDATE files SET size = 9007199254740993, last_used_at = 0'); }, E, ...all);
add('Umlaut im Namen', () => { two(); fs.renameSync(p('data/users/bob'), p('data/users/Bör "x"')); }, E, ...all);

const rm = (d) => { spawnSync('chmod', ['-R', 'u+rwX', d]); fs.rmSync(d, { recursive: true, force: true }); };
const cp = (a, b) => { const r = spawnSync('cp', ['-a', a, b]); if (r.status) throw new Error(String(r.stderr)); };
function state() {
  const out = [];
  (function walk(d) {
    if (!fs.existsSync(d)) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (/-(wal|shm)$/.test(e.name)) continue;
      if (e.isDirectory()) { out.push(f + '/'); walk(f); }
      else if (e.name === 'docs.db') {
        const db = new DatabaseSync(f, { readOnly: true });
        try { for (const t of ['files', 'file_refs', 'file_tiers']) out.push(JSON.stringify(db.prepare(`SELECT * FROM ${t} ORDER BY 1`).all())); } catch (x) { out.push(x.message); } finally { db.close(); }
      } else out.push(f + (e.isFile() ? ':' + fs.readFileSync(f, 'latin1') : '@'));
    }
  })(R);
  return out.join('\n');
}
const [part, parts] = (process.argv[3] || '1/1').split('/').map(Number);
let bad = 0, n = 0, at = 0;
try {
  for (const c of cases) for (const json of [false, true]) {
    if (at++ % parts !== part - 1) continue;
    rm(R); rm(SAVE); c.setup(); cp(R, SAVE);
    const env = { PATH: process.env.PATH, HOME: T, FW_DATA_DIR: p('data'), ...c.env() };
    const args = json ? [...c.args, '--json'] : c.args;
    const go = (cmd, a) => { const r = spawnSync(cmd, a, { env, cwd: T, encoding: 'utf8' }); return { code: r.status, signal: r.signal, out: r.stdout, err: r.stderr, state: state() }; };
    const a = go(process.execPath, [path.join(REF, 'gc.js'), ...args]);
    rm(R); cp(SAVE, R);
    const b = go(BIN, args);
    n++;
    // Bewusste Abweichung: leere oder negative Tage brechen eine Aktion ab.
    const refused = args.some((x, i) => {
      const m = /^--(orphan|cold)-days(?:=(.*))?$/.exec(x);
      if (!m || !args.includes(m[1] === 'orphan' ? '--delete' : '--cold')) return false;
      const value = m[2] ?? args[i + 1];
      // Ohne "=" zaehlt eine folgende Option nicht als Wert, dann gilt der Standard.
      return value !== undefined && !(m[2] === undefined && (value === '' || value.startsWith('--'))) && /^\s*(-.*)?$/.test(value);
    });
    if (refused) {
      const before = (rm(R), cp(SAVE, R), state());
      if (b.code !== 1 || b.state !== before) { bad++; console.log(`NICHT ABGEBROCHEN ${c.name} [${args.join(' ')}]`); }
      continue;
    }
    const diff = ['code', 'signal', 'out', 'state'].filter((k) => a[k] !== b[k]);
    // Node haengt einen Stapel an; verglichen wird die Fehlerzeile.
    const line = (s) => (s.match(/^Error: .*$/m) || [''])[0];
    if (line(a.err) !== line(b.err)) diff.push('err');
    if (diff.length) { bad++; console.log(`ABWEICHUNG ${c.name} [${args.join(' ')}]: ${diff}`); for (const k of diff) { const x = String(a[k]).split('\n'), y = String(b[k]).split('\n'); const i = x.findIndex((l, j) => l !== y[j]); console.log(`   ${k} node : ${JSON.stringify(x[i < 0 ? x.length : i])}\n   ${k} blood: ${JSON.stringify(y[i < 0 ? x.length : i])}`); } }
  }
} finally { rm(T); }
console.log(`${n} Laeufe verglichen, ${bad} Abweichungen`);
process.exit(bad ? 1 : 0);
