#!/usr/bin/env node
'use strict';
/* Federwerk: Restore aus einem Backup-Ziel (lokal oder QNAP).
 *
 *   node deploy/lxc/restore.js [--source DIR] [--data DIR]
 *                              [--list | --date DATUM | --undated]
 *
 * Quelle ist --source (Default: FW_BACKUP_DIR bzw. /srv/federwerk/backups);
 * fuer die QNAP-Kopie deren Ordner angeben. Daraus wird EIN Satz gewaehlt:
 *
 *   (ohne)              der neueste vollstaendige Satz; gibt es keinen
 *                       datierten Ordner, die alte undatierte Ablage
 *   --date 2026-01-31   der neueste Satz dieses Tages (UTC)
 *   --date 2026-01-31T021700Z   genau dieser Satz
 *                       Gibt es zum Datum nur einen Satz "unvollstaendig-...",
 *                       wird der mit einer Warnung benutzt, sonst nie.
 *   --undated           die alte Ablage direkt unter --source, auch wenn es
 *                       datierte Saetze gibt
 *   --list              nur anzeigen, was vorhanden ist
 *
 * Die *.db des Satzes landen mit derselben Relativstruktur unter --data
 * (Default: FW_DATA_DIR bzw. /srv/federwerk/data). Vorher den Dienst
 * anhalten, siehe README.
 *
 * Restore macht NUR Schreibungen im Zielverzeichnis - er loescht nichts, und
 * die Quelle wird nur gelesen. Liegt neben einer Quelldatei ein -wal, gehoeren
 * dessen Aenderungen dazu und kommen mit; sind sie nicht lesbar, wird die Datei
 * uebersprungen und der Lauf endet mit Status 1.
 * Vor jedem Schreibvorgang wird die Integritaet geprueft; ein fehlerhafter
 * Snapshot wird uebersprungen, nicht heimlich rueckgaengig gemacht.
 * Ein liegengebliebenes -wal, -shm oder -journal am Ziel wird in
 * "<name>.vor-restore" umbenannt, sonst spielte SQLite den alten Stand ein.
 *
 * Eine auth.db aus der Zeit vor email_verified_at kennt keine bestaetigten
 * Adressen: jedes Konto wird beim ersten SSO-Login danach einmal ueberall
 * abgemeldet (siehe createFederatedUser in server/auth.js).
 */
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const argv = process.argv.slice(2);
function arg(name, fallback) {
  const i = argv.indexOf('--' + name);
  if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--')) return argv[i + 1];
  const p = argv.find((a) => a.startsWith('--' + name + '='));
  return p ? p.slice(name.length + 3) : fallback;
}

const SOURCE = path.resolve(arg('source', process.env.FW_BACKUP_DIR || '/srv/federwerk/backups'));
const DATA = path.resolve(arg('data', process.env.FW_DATA_DIR || '/srv/federwerk/data'));

const DATE = arg('date', '');
const LIST = argv.includes('--list');
const UNDATED = argv.includes('--undated');

/* Gleiches Muster wie in backup.js; unfertige Ordner enden auf .partial. */
const SET_NAME = /^snapshot-(\d{4}-\d{2}-\d{2}T\d{6}Z)$/;
const INCOMPLETE_NAME = /^unvollstaendig-(\d{4}-\d{2}-\d{2}T\d{6}Z)$/;
const ANY_SET = /^(?:snapshot|unvollstaendig)-\d{4}-\d{2}-\d{2}T\d{6}Z(\.partial)?$/;
const MANIFEST = 'snapshot.json';

function log(msg) { console.log(`[restore] ${msg}`); }
function fail(msg) { console.error(`[restore] FEHLER: ${msg}`); process.exit(1); }

function findDatabases(dir, prefix) {
  prefix = prefix || '';
  const out = [];
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...findDatabases(full, rel));
    else if (e.isFile() && e.name.endsWith('.db')) out.push({ abs: full, rel });
  }
  return out;
}

/* Dateiliste eines Satzes; null, wenn sie fehlt oder unlesbar ist. */
function manifestOf(name) {
  try {
    const { files } = JSON.parse(fs.readFileSync(path.join(SOURCE, name, MANIFEST), 'utf8'));
    return Array.isArray(files) ? files : null;
  } catch { return null; }
}

function findSets(pattern) {
  return fs.readdirSync(SOURCE, { withFileTypes: true })
    .filter((e) => e.isDirectory() && pattern.test(e.name))
    .map((e) => e.name).sort()
    .filter((name) => {
      if (manifestOf(name)) return true;
      log(`WARNUNG: ${name} hat keine lesbare Dateiliste - wird nicht verwendet.`);
      return false;
    });
}

function missingFrom(name) {
  return JSON.parse(fs.readFileSync(path.join(SOURCE, name, MANIFEST), 'utf8')).missing?.join(', ') || 'unbekannt';
}

/* Waehlt den Satz. '' steht fuer die alte undatierte Ablage. */
function chooseSet(sets) {
  if (UNDATED) return '';
  if (argv.some((a) => a === '--date' || a.startsWith('--date='))) {
    if (!/^\d{4}-\d{2}-\d{2}(T\d{6}Z)?$/.test(DATE)) fail('--date erwartet JJJJ-MM-TT oder JJJJ-MM-TTThhmmssZ.');
    const hit = sets.filter((n) => SET_NAME.exec(n)[1].startsWith(DATE)).pop();
    const incomplete = hit ? '' : findSets(INCOMPLETE_NAME).filter((n) => INCOMPLETE_NAME.exec(n)[1].startsWith(DATE)).pop();
    if (incomplete) {
      log(`WARNUNG: Zu ${DATE} gibt es nur den unvollstaendigen Satz ${incomplete}. Darin fehlt: ${missingFrom(incomplete)}`);
      return incomplete;
    }
    if (!hit) fail(`Kein vollstaendiger Satz fuer ${DATE} unter ${SOURCE}. Vorhanden: ${sets.join(', ') || 'keiner'}`);
    return hit;
  }
  if (sets.length) return sets[sets.length - 1];
  // Die undatierten Dateien koennen Monate alt sein. Gibt es datierte Ordner,
  // aber keinen brauchbaren, soll das niemand unbemerkt zurueckspielen.
  if (fs.readdirSync(SOURCE).some((n) => ANY_SET.test(n))) {
    fail(`Kein vollstaendiger datierter Satz unter ${SOURCE}. Die alte Ablage nur bewusst mit --undated verwenden.`);
  }
  return '';
}

const sidecars = (file) => ['-wal', '-shm', '-journal'].map((ext) => file + ext);

/* Nummer des letzten abgeschlossenen Eintrags im WAL. Eintraege mit anderem
 * Salt als im Kopf sind Reste eines frueheren Durchlaufs - stimmt schon der
 * erste nicht, ist der Kopf beschaedigt. */
function committedFrames(wal) {
  const data = fs.readFileSync(wal);
  if (data.length <= 32) return 0;
  const frame = data.readUInt32BE(8) + 24;
  const salt = data.subarray(16, 24);
  let last = data.subarray(40, 48).equals(salt) ? 0 : 1;
  for (let n = 1, at = 32; at + frame <= data.length; n++, at += frame) {
    if (data.subarray(at + 8, at + 16).equals(salt) && data.readUInt32BE(at + 4)) last = n;
  }
  return last;
}

/* Kopiert eine Datenbank samt WAL nach tmp und fuehrt dort beides zusammen.
 * Geoeffnet wird nur die Kopie: schon lesendes Oeffnen legt Dateien an. */
function stageDatabase(source, tmp) {
  fs.copyFileSync(source, tmp);
  for (const ext of ['-wal', '-journal']) {
    if (fs.existsSync(source + ext)) fs.copyFileSync(source + ext, tmp + ext);
  }
  const committed = fs.existsSync(tmp + '-wal') ? committedFrames(tmp + '-wal') : 0;
  const db = new DatabaseSync(tmp);
  try {
    const verdict = db.prepare('PRAGMA integrity_check').get()?.integrity_check;
    if (verdict !== 'ok') throw new Error(`Integritaet schlecht: ${verdict}`);
    // SQLite uebergeht unlesbare WAL-Eintraege stillschweigend.
    const { log: applied } = db.prepare('PRAGMA wal_checkpoint(PASSIVE)').get();
    if (applied < committed) {
      process.exitCode = 1;
      throw new Error(`${source}-wal enthaelt Aenderungen, die sich nicht lesen lassen. Ohne sie: Quelle ohne die -wal-Datei an einen anderen Ort kopieren und von dort wiederherstellen`);
    }
  } finally {
    db.close();
  }
}

(async () => {
  if (!fs.existsSync(SOURCE)) fail(`Quellverzeichnis fehlt: ${SOURCE}`);
  if (UNDATED && argv.some((a) => a === '--date' || a.startsWith('--date='))) fail('--date und --undated schliessen sich aus.');
  const sets = findSets(SET_NAME);
  // Alte Ablage: alles ausser den datierten Ordnern.
  const undated = () => findDatabases(SOURCE).filter((db) => !ANY_SET.test(db.rel.split('/')[0]));
  if (LIST) {
    for (const name of sets) log(`${name} (${manifestOf(name).length} Dateien)`);
    for (const name of findSets(INCOMPLETE_NAME)) log(`${name} (${manifestOf(name).length} Dateien, es fehlt: ${missingFrom(name)})`);
    log(`${sets.length} datierte Saetze, ${undated().length} undatierte *.db unter ${SOURCE}`);
    return;
  }
  const set = chooseSet(sets);
  const from = path.join(SOURCE, set);
  const dbs = set ? findDatabases(from) : undated();
  let restored = 0;
  let skipped = 0;
  if (set) {
    // Nur wiederherstellen, was die Dateiliste kennt, und melden, was fehlt.
    const found = new Map(dbs.map((db) => [db.rel, db]));
    dbs.length = 0;
    for (const { rel, size, plain } of manifestOf(set)) {
      const db = found.get(rel);
      if (db && fs.statSync(db.abs).size === size) { dbs.push({ ...db, plain }); continue; }
      log(`WARNUNG: ${rel} fehlt in ${set} oder hat die falsche Groesse - uebersprungen (Ziel bleibt unveraendert).`);
      skipped++;
    }
  }
  if (!dbs.length && !skipped) { log(`Keine *.db unter ${from} - nichts zu restaurieren.`); return; }
  log(set ? `Satz: ${set}` : 'Satz: alte undatierte Ablage');
  for (const db of dbs) {
    const dest = path.join(DATA, db.rel);
    const tmp = dest + '.restore-partial';
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    for (const file of [tmp, ...sidecars(tmp)]) fs.rmSync(file, { force: true });
    try {
      if (db.plain) fs.copyFileSync(db.abs, tmp);
      else stageDatabase(db.abs, tmp);
    } catch (e) {
      for (const file of [tmp, ...sidecars(tmp)]) fs.rmSync(file, { force: true });
      log(`WARNUNG: Snapshot ${db.rel} ist beschaedigt - uebersprungen (Ziel bleibt unveraendert): ${e.message}`);
      skipped++;
      continue;
    }
    for (const file of sidecars(dest)) if (fs.existsSync(file)) fs.renameSync(file, file + '.vor-restore');
    fs.renameSync(tmp, dest);
    log(`Restored: ${db.rel} -> ${dest}`);
    restored++;
  }
  log(`Restore abgeschlossen aus ${from} nach ${DATA} (${restored} wiederhergestellt, ${skipped} uebersprungen).`);
})().catch((e) => fail(e && e.stack ? e.stack : String(e)));
