#!/usr/bin/env node
/* Federwerk: SQLite-Snapshots pro Nutzer.
 *
 *   node deploy/lxc/backup.js [--data DIR] [--out DIR] [--keep DAYS] [--remote DIR]
 *
 * Nimmt von JEDER Datenbank unter <data> einen konsistenten Snapshot mit
 * node:sqlite#backup() - das ist die Online-Backup-API und darf waehrend
 * laufender Schreibzugriffe verwendet werden (VACUUM INTO waere hier nicht
 * noetig und wuerde die Quelle exklusiv sperren).
 *
 * Jeder Lauf legt einen EIGENEN, datierten Satz an (Zeit in UTC):
 *
 *   <out>/snapshot-2026-01-31T021700Z/snapshot.json   Dateiliste mit Groessen
 *   <out>/snapshot-2026-01-31T021700Z/auth.db
 *   <out>/snapshot-2026-01-31T021700Z/users/<userId>/docs.db
 *
 * Geschrieben wird in "<name>.partial"; erst der fertige, gepruefte Satz
 * bekommt per rename seinen Namen. Ein abgebrochener Lauf kann deshalb nie
 * einen frueheren Satz beschaedigen. Dasselbe gilt fuer die Kopie auf
 * <remote> (QNAP-Share). Ohne --remote bzw. ohne gemountetes Ziel bleibt der
 * Lauf ein reiner Lokalsnapshot - gedacht als Sicherheitsnetz, falls die NAS
 * gerade nicht erreichbar ist.
 *
 * Aufbewahrung: --keep Kalendertage (UTC, heute mitgezaehlt), an beiden
 * Zielen, und nur nach einem fehlerfreien Lauf. Geloescht werden
 * ausschliesslich Saetze, die dieses Skript selbst angelegt hat (Name UND
 * Dateiliste passen); der neueste Satz bleibt immer. Haendische Sicherungen
 * und die alten undatierten Dateien (<out>/auth.db ...) fasst es nie an.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { DatabaseSync, backup } = require('node:sqlite');

const argv = process.argv.slice(2);
function arg(name, fallback) {
  const i = argv.indexOf('--' + name);
  if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--')) return argv[i + 1];
  const p = argv.find((a) => a.startsWith('--' + name + '='));
  return p ? p.slice(name.length + 3) : fallback;
}

const DATA = path.resolve(arg('data', process.env.FW_DATA_DIR || '/srv/federwerk/data'));
const OUT = path.resolve(arg('out', process.env.FW_BACKUP_DIR || '/srv/federwerk/backups'));
const REMOTE = arg('remote', process.env.FW_BACKUP_REMOTE || '');
const KEEP_DAYS = Number(arg('keep', process.env.FW_BACKUP_KEEP_DAYS || '14'));

/* Gleiches Muster wie in restore.js. Beide Skripte bleiben bewusst ohne
 * gemeinsames Modul: auf dem LXC liegt backup.js allein in bin/. */
const SET_NAME = /^snapshot-(\d{4}-\d{2}-\d{2})T\d{6}Z$/;
const PARTIAL_NAME = /^snapshot-(\d{4}-\d{2}-\d{2})T\d{6}Z\.partial$/;
const MANIFEST = 'snapshot.json';
const DAY = 86400000;
/* Bleibt immer frei: lokal liegen die laufenden Datenbanken auf derselben
 * Platte, und eine volle Platte wuerde die App selbst anhalten. */
const RESERVE = 256 * 1024 * 1024;

function log(msg) { console.log(`[backup] ${msg}`); }

function fail(msg) { console.error(`[backup] FEHLER: ${msg}`); process.exit(1); }

/* Alle Datenbanken einsammeln: <data>/auth.db plus <data>/users/<userId>/docs.db.
 * Die Nutzer-ID bleibt als Verzeichnisstruktur erhalten, damit ein Restore
 * klar ist ("welche DB gehoerte wem?").
 *
 * Hinweis: hier KEIN Glob-Muster in einen Blockkommentar schreiben. Der
 * Stern-Slash-Verbund darin beendet den Kommentar vorzeitig, und alles
 * Folgende wird als Code geparst (SyntaxError). */
function findDatabases(dir, prefix = '') {
  const out = [];
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
  catch (e) {
    // Nur ein inzwischen geloeschter Ordner ist harmlos. Alles andere ergaebe
    // einen unvollstaendigen Satz, der sich als vollstaendig ausgibt.
    if (e.code === 'ENOENT') return out;
    throw e;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...findDatabases(full, rel));
    else if (e.isFile() && e.name.endsWith('.db')) out.push({ abs: full, rel });
  }
  return out;
}

const mb = (bytes) => Math.ceil(bytes / 1048576) + ' MB';
const sizeOf = (p) => fs.statSync(p, { throwIfNoEntry: false })?.size || 0;

function requireSpace(root, need) {
  const st = fs.statfsSync(root);
  const free = st.bavail * st.bsize;
  if (free < need + RESERVE) {
    throw new Error(`Zu wenig Speicherplatz in ${root}: ${mb(free)} frei, noetig sind ${mb(need)} plus ${mb(RESERVE)} Reserve. `
      + 'Es wurde nichts geloescht - bitte Platz schaffen oder FW_BACKUP_KEEP_DAYS senken.');
  }
}

function flush(file) {
  const fd = fs.openSync(file, 'r+');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

/* Fuellt <root>/<name>.partial und benennt erst danach um. Scheitert fill(),
 * verschwindet nur der eigene unfertige Ordner. */
async function writeSet(root, name, fill) {
  const final = path.join(root, name);
  const partial = final + '.partial';
  if (fs.existsSync(final)) throw new Error(`Satz existiert bereits: ${final}`);
  fs.mkdirSync(partial); // ohne recursive: ein fremder Lauf in derselben Sekunde scheitert hier
  try {
    const result = await fill(partial);
    fs.renameSync(partial, final);
    return result;
  } catch (e) {
    try { fs.rmSync(partial, { recursive: true, force: true }); } catch { /* raeumt ein spaeterer Lauf weg */ }
    throw e;
  }
}

async function snapshotOne(srcPath, rel, dir) {
  const dest = path.join(dir, rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });

  // srcPath ist der absolute Pfad der Quelle (nicht das Objekt aus
  // findDatabases) - der Aufrufer loest .abs bereits auf.
  const src = new DatabaseSync(srcPath, { readOnly: true });
  try {
    await backup(src, dest);
  } finally {
    src.close();
  }

  // Snapshot pruefen, BEVOR er als gut gilt. Eine kaputte Sicherung, die
  // erst beim Restore auffaellt, ist keine Sicherung.
  const check = new DatabaseSync(dest, { readOnly: true });
  try {
    const row = check.prepare('PRAGMA integrity_check').get();
    const verdict = row && (row.integrity_check || row['integrity_check']);
    if (verdict !== 'ok') throw new Error(`Integritaet von ${rel} schlecht: ${verdict}`);
  } finally {
    check.close();
  }
  // Das lesende Oeffnen einer WAL-Datenbank hinterlaesst leere Begleitdateien.
  for (const ext of ['-wal', '-shm']) fs.rmSync(dest + ext, { force: true });

  flush(dest);
  const size = fs.statSync(dest).size;
  log(`Snapshot ${rel} (${Math.round(size / 1024)} KB)`);
  return { rel, size };
}

function copySet(from, to, files) {
  const all = [...files, { rel: MANIFEST, size: fs.statSync(path.join(from, MANIFEST)).size }];
  for (const f of all) {
    const target = path.join(to, f.rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(from, f.rel), target);
    flush(target);
    const size = fs.statSync(target).size;
    if (size !== f.size) throw new Error(`Kopie von ${f.rel} unvollstaendig: ${size} statt ${f.size} Bytes`);
  }
}

/* Gehoert der Ordner wirklich uns? Nur wenn er exakt die Dateien aus seiner
 * eigenen Liste enthaelt. Hat jemand etwas dazugelegt, bleibt alles liegen. */
function isOwnSet(dir) {
  let expected;
  try {
    expected = new Set(JSON.parse(fs.readFileSync(path.join(dir, MANIFEST), 'utf8')).files.map((f) => f.rel));
  } catch { return false; }
  expected.add(MANIFEST);
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true }).every((e) => {
    if (e.isDirectory()) return true;
    const rel = path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/');
    return e.isFile() && expected.has(rel.replace(/-(wal|shm)$/, ''));
  });
}

function prune(root, keepDays) {
  const today = Math.floor(Date.now() / DAY);
  const age = (day) => today - Date.parse(day) / DAY; // Kalendertage, NaN bei Unsinn
  const dirs = fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();

  // Reste abgeschossener Laeufe. Einen Tag Abstand, damit ein parallel
  // laufender Lauf seinen Ordner behaelt.
  for (const name of dirs) {
    const m = PARTIAL_NAME.exec(name);
    if (m && age(m[1]) > 1) fs.rmSync(path.join(root, name), { recursive: true, force: true });
  }

  const sets = dirs.filter((name) => SET_NAME.test(name));
  const own = sets.filter((name) => isOwnSet(path.join(root, name)));
  let n = 0;
  for (const name of own.slice(0, -1)) { // der neueste Satz bleibt immer
    if (!(age(SET_NAME.exec(name)[1]) >= keepDays)) continue;
    // Erst umbenennen: ein Abbruch mitten im Loeschen darf keinen halben Satz
    // hinterlassen, der noch wie ein vollstaendiger aussieht.
    const partial = path.join(root, name + '.partial');
    fs.renameSync(path.join(root, name), partial);
    fs.rmSync(partial, { recursive: true, force: true });
    n++;
  }
  for (const name of sets) {
    if (!own.includes(name)) log(`WARNUNG: ${path.join(root, name)} enthaelt fremde Dateien oder keine lesbare Dateiliste - wird nie automatisch geloescht.`);
  }
  if (n) log(`Aufraeumen: ${n} Satz/Saetze ausserhalb der ${keepDays} Tage aus ${root}`);
}

(async () => {
  if (!fs.existsSync(DATA)) fail(`Datenverzeichnis fehlt: ${DATA}`);

  const dbs = findDatabases(DATA);
  if (!dbs.length) {
    log('Keine *.db unter ' + DATA + ' - nichts zu tun (App laeuft noch nicht?).');
    return;
  }

  let remoteOk = false;
  if (REMOTE) {
    // Ohne gemountetes Ziel wuerde das cp in das Mount-Root schreiben und
    // beim naechsten Mount verdeckt verschwinden. Deshalb hart prüfen.
    if (fs.existsSync(path.join(REMOTE, '.')) && fs.statfsSync) {
      try {
        const probe = path.join(REMOTE, `.backup-probe-${process.pid}`);
        fs.writeFileSync(probe, 'ok');
        fs.rmSync(probe, { force: true });
        remoteOk = true;
      } catch (e) {
        log(`WARNUNG: ${REMOTE} nicht beschreibbar (${e.message}) - nur lokaler Snapshot.`);
      }
    } else {
      log(`WARNUNG: ${REMOTE} existiert nicht (QNAP nicht gemountet?) - nur lokaler Snapshot.`);
    }
  }

  const name = `snapshot-${new Date().toISOString().slice(0, 19).replace(/:/g, '')}Z`;
  fs.mkdirSync(OUT, { recursive: true });
  // Obergrenze: der Snapshot enthaelt auch, was noch im WAL steht.
  requireSpace(OUT, dbs.reduce((s, db) => s + sizeOf(db.abs) + sizeOf(db.abs + '-wal'), 0));
  const files = await writeSet(OUT, name, async (dir) => {
    const done = [];
    for (const db of dbs) done.push(await snapshotOne(db.abs, db.rel, dir));
    fs.writeFileSync(path.join(dir, MANIFEST), JSON.stringify({ files: done }, null, 2) + '\n');
    flush(path.join(dir, MANIFEST));
    return done;
  });

  const total = files.reduce((s, f) => s + f.size, 0);
  log(`${files.length} Datenbank(en), ${Math.round(total / 1024)} KB gesamt -> ${path.join(OUT, name)}`);
  if (remoteOk) {
    try {
      requireSpace(REMOTE, total);
      await writeSet(REMOTE, name, (dir) => copySet(path.join(OUT, name), dir, files));
    } catch (e) {
      throw new Error(`Spiegeln nach ${REMOTE} fehlgeschlagen: ${e.message} Der lokale Satz ${name} ist vollstaendig, aeltere Saetze bleiben an beiden Orten.`, { cause: e });
    }
    log(`Gespiegelt nach ${path.join(REMOTE, name)}`);
  }

  // Erst hier, nach allem, was scheitern kann.
  if (!Number.isInteger(KEEP_DAYS) || KEEP_DAYS < 1) {
    fail('FW_BACKUP_KEEP_DAYS / --keep muss eine ganze Zahl ab 1 sein. Der Satz ist gesichert, es wurde nichts geloescht.');
  }
  prune(OUT, KEEP_DAYS);
  if (remoteOk) prune(REMOTE, KEEP_DAYS);
})().catch((e) => fail(e && e.stack ? e.stack : String(e)));
