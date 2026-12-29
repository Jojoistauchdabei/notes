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
 *   --undated           die alte Ablage direkt unter --source, auch wenn es
 *                       datierte Saetze gibt
 *   --list              nur anzeigen, was vorhanden ist
 *
 * Die *.db des Satzes landen mit derselben Relativstruktur unter --data
 * (Default: FW_DATA_DIR bzw. /srv/federwerk/data). Vorher den Dienst
 * anhalten, siehe README.
 *
 * Restore macht NUR Schreibungen im Zielverzeichnis - er loescht nichts.
 * Vor jedem Schreibvorgang wird die Integritaet geprueft; ein fehlerhafter
 * Snapshot wird uebersprungen, nicht heimlich rueckgaengig gemacht.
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
const ANY_SET = /^snapshot-\d{4}-\d{2}-\d{2}T\d{6}Z(\.partial)?$/;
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

function findSets() {
  return fs.readdirSync(SOURCE, { withFileTypes: true })
    .filter((e) => e.isDirectory() && SET_NAME.test(e.name))
    .map((e) => e.name).sort()
    .filter((name) => {
      if (manifestOf(name)) return true;
      log(`WARNUNG: ${name} hat keine lesbare Dateiliste - wird nicht verwendet.`);
      return false;
    });
}

/* Waehlt den Satz. '' steht fuer die alte undatierte Ablage. */
function chooseSet(sets) {
  if (UNDATED) return '';
  if (argv.some((a) => a === '--date' || a.startsWith('--date='))) {
    if (!/^\d{4}-\d{2}-\d{2}(T\d{6}Z)?$/.test(DATE)) fail('--date erwartet JJJJ-MM-TT oder JJJJ-MM-TTThhmmssZ.');
    const hit = sets.filter((n) => SET_NAME.exec(n)[1].startsWith(DATE)).pop();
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

function integrityOk(p) {
  let db = null;
  try {
    db = new DatabaseSync(p, { readOnly: true });
    const row = db.prepare('PRAGMA integrity_check').get();
    const verdict = row && (row.integrity_check || row['integrity_check']);
    return verdict === 'ok';
  } catch {
    return false;
  } finally {
    if (db) {
      try { db.close(); } catch { /* ignore */ }
    }
  }
}

(async () => {
  if (!fs.existsSync(SOURCE)) fail(`Quellverzeichnis fehlt: ${SOURCE}`);
  if (UNDATED && argv.some((a) => a === '--date' || a.startsWith('--date='))) fail('--date und --undated schliessen sich aus.');
  const sets = findSets();
  // Alte Ablage: alles ausser den datierten Ordnern.
  const undated = () => findDatabases(SOURCE).filter((db) => !ANY_SET.test(db.rel.split('/')[0]));
  if (LIST) {
    for (const name of sets) log(`${name} (${manifestOf(name).length} Datenbanken)`);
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
    for (const { rel, size } of manifestOf(set)) {
      const db = found.get(rel);
      if (db && fs.statSync(db.abs).size === size) { dbs.push(db); continue; }
      log(`WARNUNG: ${rel} fehlt in ${set} oder hat die falsche Groesse - uebersprungen (Ziel bleibt unveraendert).`);
      skipped++;
    }
  }
  if (!dbs.length && !skipped) { log(`Keine *.db unter ${from} - nichts zu restaurieren.`); return; }
  log(set ? `Satz: ${set}` : 'Satz: alte undatierte Ablage');
  for (const db of dbs) {
    if (!integrityOk(db.abs)) {
      log(`WARNUNG: Snapshot ${db.rel} ist beschaedigt - uebersprungen (Ziel bleibt unveraendert).`);
      skipped++;
      continue;
    }
    const dest = path.join(DATA, db.rel);
    const tmp = dest + '.restore-partial';
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(db.abs, tmp);
    if (!integrityOk(tmp)) {
      fs.rmSync(tmp, { force: true });
      log(`WARNUNG: Kopie von ${db.rel} ist beschaedigt - uebersprungen (Ziel bleibt unveraendert).`);
      skipped++;
      continue;
    }
    fs.renameSync(tmp, dest);
    log(`Restored: ${db.rel} -> ${dest}`);
    restored++;
  }
  log(`Restore abgeschlossen aus ${from} nach ${DATA} (${restored} wiederhergestellt, ${skipped} uebersprungen).`);
})().catch((e) => fail(e && e.stack ? e.stack : String(e)));
