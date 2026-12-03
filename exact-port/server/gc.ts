#!/usr/bin/env node
/* Federwerk: file garbage collection / cold storage (optional CLI).
 *
 *   node gc.ts [--data DIR] [--report | --delete] [--cold | --restore-cold]
 *              [--orphan-days N] [--cold-days N] [--json] [--yes]
 *
 * GROUND RULE: default is report only. Nothing is deleted or moved unless
 * explicitly commanded. file_refs is maintained only since the server runs;
 * a server with an empty index would look exactly like "everything orphaned"
 * - hence assertIndex / mayDelete below.
 *
 *   orphan    file with no reference for >= --orphan-days days; removed only with --delete
 *   cold      hot file not read for >= --cold-days days moves hot -> cold
 *             (move, not delete; --restore-cold moves everything back)
 *
 * No compression: JPEG/WebP/PNG/PDF are already compressed.
 */

import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const argv = process.argv.slice(2);
const has = (f: string): boolean => argv.includes(f);
function arg(name: string, fallback?: string): string | undefined {
  const i = argv.indexOf('--' + name);
  if (i >= 0 && argv[i + 1] && !argv[i + 1]!.startsWith('--')) return argv[i + 1];
  const p = argv.find((a) => a.startsWith('--' + name + '='));
  return p ? p.slice(name.length + 3) : fallback;
}

const DATA = path.resolve(arg('data', process.env.FW_DATA_DIR || '/srv/federwerk/data')!);
const ORPHAN_DAYS = Number(arg('orphan-days', process.env.FW_ORPHAN_DAYS || '90'));
const COLD_DAYS = Number(arg('cold-days', process.env.FW_COLD_DAYS || '180'));
const JSON_OUT = has('--json');

const day = 86400000;
const now = Date.now();
const log = (...a: unknown[]): void => { if (!JSON_OUT) console.log(...a); };

/* same extension rule as the server; both must agree or GC can't find files */
function extFromMime(mime: unknown): string {
  switch (String(mime || '').toLowerCase().split(';')[0]!.trim()) {
    case 'image/jpeg': return 'jpg';
    case 'image/png': return 'png';
    case 'image/webp': return 'webp';
    case 'image/gif': return 'gif';
    case 'application/pdf': return 'pdf';
    case 'application/json': return 'json';
    case 'text/plain': return 'txt';
    default: return 'bin';
  }
}

// sharding like the server: two levels
function filePath(base: string, sha256: string, mime: unknown): string {
  return path.join(base, sha256.slice(0, 2), sha256.slice(2, 4), sha256 + '.' + extFromMime(mime));
}

function human(bytes: number): string {
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0, n = bytes;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return (i === 0 ? n : n.toFixed(1)) + ' ' + u[i];
}

interface UserDb { user: string; db: string }

function findUserDbs(dir: string): UserDb[] {
  const usersDir = path.join(dir, 'users');
  if (!existsSync(usersDir)) return [];
  const out: UserDb[] = [];
  for (const e of readdirSync(usersDir, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const db = path.join(usersDir, e.name, 'docs.db');
    if (existsSync(db)) out.push({ user: e.name, db });
  }
  return out;
}

function hasFileSchema(db: DatabaseSync): boolean {
  const row = db.prepare(
    "SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name IN ('files','file_refs','file_tiers')"
  ).get() as { n: number } | undefined;
  return !!row && row.n === 3;
}

/* The lock - but only where it protects something. files has rows, file_refs
 * none: no orphan can be derived. Blocks DELETION; report/cold still run. */
interface IndexState { files: number; refs: number; docs: number; empty: boolean }

function indexState(db: DatabaseSync): IndexState {
  const f = db.prepare('SELECT count(*) AS n FROM files').get() as { n: number };
  const r = db.prepare('SELECT count(*) AS n FROM file_refs').get() as { n: number };
  const docs = db.prepare('SELECT count(*) AS n FROM docs').get() as { n: number };
  return { files: f.n, refs: r.n, docs: docs.n, empty: f.n > 0 && r.n === 0 };
}

function indexWarning(user: string, st: IndexState): string {
  return `${user}: ${st.files} Dateien in der Ablage, aber 0 Referenzen ` +
    `(${st.docs} Dokumente vorhanden).\n` +
    `  Das heisst nicht "alles verwaist", sondern "der Referenz-Index ist leer".\n` +
    `  Ursache ist meist: es hat noch kein Dokument eine Datei benutzt. Das ist\n` +
    `  am Anfang normal. Solange das so ist, wird NICHTS geloescht - ein\n` +
    `  leerer Index sieht fuer den GC sonst aus wie "alles verwaist".`;
}

interface Tiers { hot: string; cold: string }

/* Storage paths - MUST match db.ts tierPaths(). Same order: env before DB,
 * no silent default. */
function readTiers(db: DatabaseSync): Tiers {
  const out: Record<string, string> = {};
  for (const row of db.prepare('SELECT tier, path FROM file_tiers').all() as Array<{ tier: string; path: string }>) {
    out[row.tier] = row.path;
  }
  if (process.env.FW_FILES_DIR) out.hot = process.env.FW_FILES_DIR;
  if (process.env.FW_ARCHIVE_DIR) out.cold = process.env.FW_ARCHIVE_DIR;

  if (!out.hot) {
    throw new Error('Keine heisse Ablage bekannt (weder FW_FILES_DIR noch file_tiers gesetzt). ' +
      'Ohne diesen Pfad waere jede Aussage des GC wertlos - es wuerde "nichts gefunden" melden.');
  }
  if (!out.cold) out.cold = out.hot;
  return { hot: out.hot, cold: out.cold };
}

interface FileRow { sha256: string; size: number; mime: string; tier: string; last_used_at: number; created_at: number }

/* files with no reference at all, older than threshold */
function findOrphans(db: DatabaseSync, cutoff: number): FileRow[] {
  return db.prepare(`
    SELECT f.sha256, f.size, f.mime, f.tier, f.last_used_at, f.created_at
    FROM files f
    WHERE f.last_used_at < ?
      AND NOT EXISTS (SELECT 1 FROM file_refs r WHERE r.sha256 = f.sha256)
    ORDER BY f.last_used_at ASC
  `).all(cutoff) as unknown as FileRow[];
}

/* hot files not read since threshold. orphans excluded: those are deleted,
 * not cold-stored. "cold" means still needed, rarely read. */
function findCold(db: DatabaseSync, cutoff: number): Array<{ sha256: string; size: number; mime: string; last_used_at: number }> {
  return db.prepare(`
    SELECT f.sha256, f.size, f.mime, f.last_used_at
    FROM files f
    WHERE f.tier = 'hot' AND f.last_used_at < ?
      AND EXISTS (SELECT 1 FROM file_refs r WHERE r.sha256 = f.sha256)
    ORDER BY f.last_used_at ASC
  `).all(cutoff) as Array<{ sha256: string; size: number; mime: string; last_used_at: number }>;
}

/* files on disk without DB entry. report only, never auto-delete. */
function findStrays(tiers: Tiers, db: DatabaseSync): Array<{ tier: string; path: string; size: number }> {
  const known = new Set((db.prepare('SELECT sha256 FROM files').all() as Array<{ sha256: string }>).map((r) => r.sha256));
  const out: Array<{ tier: string; path: string; size: number }> = [];
  for (const tier of ['hot', 'cold'] as const) {
    const base = tier === 'hot' ? tiers.hot : tiers.cold;
    if (!existsSync(base)) continue;
    const walk = (dir: string): void => {
      let entries;
      try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) { walk(full); continue; }
        const sha = e.name.replace(/\.[a-z0-9]+$/i, '');
        if (/^[0-9a-f]{64}$/.test(sha) && !known.has(sha)) {
          out.push({ tier, path: full, size: statSync(full).size });
        }
      }
    };
    walk(base);
  }
  return out;
}

interface Failure { sha: string; why: string }

function moveCold(db: DatabaseSync, tiers: Tiers, rows: Array<{ sha256: string; size: number; mime: string }>): { moved: number; bytes: number; failures: Failure[] } {
  let moved = 0, bytes = 0;
  const failures: Failure[] = [];
  const upd = db.prepare('UPDATE files SET tier = ? WHERE sha256 = ?');
  for (const r of rows) {
    const from = filePath(tiers.hot, r.sha256, r.mime);
    const to = filePath(tiers.cold, r.sha256, r.mime);
    try {
      if (!existsSync(from)) {
        // file already gone - fix tier anyway or server searches forever in hot
        upd.run('cold', r.sha256);
        failures.push({ sha: r.sha256, why: 'Quelle fehlt, nur DB-Eintrag korrigiert' });
        continue;
      }
      mkdirSync(path.dirname(to), { recursive: true });
      renameSync(from, to); // atomic, same volume
      upd.run('cold', r.sha256);
      moved++;
      bytes += r.size;
    } catch (e) {
      failures.push({ sha: r.sha256, why: (e as Error).message });
    }
  }
  return { moved, bytes, failures };
}

function restoreCold(db: DatabaseSync, tiers: Tiers): { moved: number; rows: unknown[]; failures: Failure[] } {
  const rows = db.prepare("SELECT sha256, size, mime FROM files WHERE tier = 'cold'").all() as Array<{ sha256: string; size: number; mime: string }>;
  let moved = 0;
  const failures: Failure[] = [];
  const upd = db.prepare('UPDATE files SET tier = ? WHERE sha256 = ?');
  for (const r of rows) {
    const from = filePath(tiers.cold, r.sha256, r.mime);
    const to = filePath(tiers.hot, r.sha256, r.mime);
    try {
      if (!existsSync(from)) { failures.push({ sha: r.sha256, why: 'Quelle fehlt' }); continue; }
      mkdirSync(path.dirname(to), { recursive: true });
      renameSync(from, to);
      upd.run('hot', r.sha256);
      moved++;
    } catch (e) { failures.push({ sha: r.sha256, why: (e as Error).message }); }
  }
  return { moved, rows, failures };
}

function deleteOrphans(db: DatabaseSync, tiers: Tiers, rows: FileRow[]): { freed: number; failures: Failure[] } {
  let freed = 0;
  const failures: Failure[] = [];
  const delRef = db.prepare('DELETE FROM file_refs WHERE sha256 = ?');
  const delFile = db.prepare('DELETE FROM files WHERE sha256 = ?');
  for (const r of rows) {
    for (const tier of ['hot', 'cold'] as const) {
      const p = filePath(tier === 'hot' ? tiers.hot : tiers.cold, r.sha256, r.mime);
      try { if (existsSync(p)) rmSync(p); } catch (e) { failures.push({ sha: r.sha256, why: 'unlink: ' + (e as Error).message }); }
    }
    delRef.run(r.sha256);
    delFile.run(r.sha256);
    freed += r.size;
  }
  return { freed, failures };
}

/* ------------------------------------------------------------------ */

interface SummaryEntry {
  user: string;
  tierPaths: Tiers;
  orphanCount: number;
  orphanBytes: number;
  coldCandidateCount: number;
  coldCandidateBytes: number;
  strayCount: number;
  strayBytes: number;
  restored?: number;
  failures?: Failure[];
  deleteBlocked?: number;
  deleted?: number;
  freed?: number;
  coldMoved?: number;
  coldBytes?: number;
}

const summary = { users: [] as SummaryEntry[], errors: [] as Array<{ user: string; error: string }>, blocked: [] as Array<{ user: string; reason: string }>, warnings: [] as string[] };
const doDelete = has('--delete');
const doCold = has('--cold');
const doRestore = has('--restore-cold');

function main(): void {
  for (const { user, db: dbPath } of findUserDbs(DATA)) {
    const db = new DatabaseSync(dbPath);
    try {
      if (!hasFileSchema(db)) { log(`  ${user}: kein Datei-Schema (uebersprungen)`); continue; }

      let tiers: Tiers;
      try { tiers = readTiers(db); } catch (e) { summary.errors.push({ user, error: (e as Error).message }); continue; }

      const st = indexState(db);
      if (st.empty) summary.warnings.push(indexWarning(user, st));
      // deletion only when the relationship is documented; report + cold always run
      const mayDelete = !st.empty;

      const orphans = findOrphans(db, now - ORPHAN_DAYS * day);
      // cold candidates counted even in report mode, to show what --cold would do
      const cold = findCold(db, now - COLD_DAYS * day);
      const strays = findStrays(tiers, db);

      const entry: SummaryEntry = {
        user,
        tierPaths: tiers,
        orphanCount: orphans.length,
        orphanBytes: orphans.reduce((s, r) => s + r.size, 0),
        coldCandidateCount: cold.length,
        coldCandidateBytes: cold.reduce((s, r) => s + r.size, 0),
        strayCount: strays.length,
        strayBytes: strays.reduce((s, r) => s + r.size, 0),
      };

      if (doRestore) {
        const res = restoreCold(db, tiers);
        entry.restored = res.moved;
        entry.failures = res.failures;
      } else if (doDelete && orphans.length && !mayDelete) {
        summary.blocked.push({ user, reason: indexWarning(user, st) });
        entry.deleteBlocked = orphans.length;
      } else if (doDelete && orphans.length) {
        const res = deleteOrphans(db, tiers, orphans);
        entry.deleted = orphans.length;
        entry.freed = res.freed;
        entry.failures = res.failures;
      } else if (doCold && cold.length) {
        const res = moveCold(db, tiers, cold);
        entry.coldMoved = res.moved;
        entry.coldBytes = res.bytes;
        entry.failures = res.failures;
      }

      summary.users.push(entry);

      log(`\n-- ${user}`);
      log(`   verwaist seit >${ORPHAN_DAYS}d : ${entry.orphanCount} Dateien, ${human(entry.orphanBytes)}`);
      log(`   kalt-Kandidaten (>${COLD_DAYS}d)  : ${entry.coldCandidateCount} Dateien, ${human(entry.coldCandidateBytes)}`);
      log(`   ohne DB-Eintrag                 : ${entry.strayCount} Dateien, ${human(entry.strayBytes)}`);
      if (entry.coldMoved) log(`   -> ${entry.coldMoved} in Kalt-Ablage verschoben (${human(entry.coldBytes ?? 0)})`);
      if (entry.deleted) log(`   -> ${entry.deleted} geloescht, ${human(entry.freed ?? 0)} frei`);
      if (entry.restored) log(`   -> ${entry.restored} zurueck in die heisse Ablage`);
      if (entry.deleteBlocked) log(`   -> LOESCHEN blockiert (${entry.deleteBlocked} Datei(en), aber Index leer)`);
      if (entry.failures && entry.failures.length) {
        for (const f of entry.failures.slice(0, 5)) log(`   !! ${f.sha.slice(0, 12)}: ${f.why}`);
      }
    } catch (e) {
      summary.errors.push({ user, error: (e as Error).message });
      log(`\n-- ${user}: FEHLER ${(e as Error).message}`);
    } finally {
      db.close();
    }
  }

  if (summary.warnings.length) {
    log('\n=== Hinweis zum Referenzindex ===');
    for (const w of summary.warnings) log(w);
  }
  if (summary.blocked.length) {
    log('\n=== LOESCHEN VERWEIGERT ===');
    for (const b of summary.blocked) log(b.reason);
  }
  if (summary.errors.length) {
    log('\n=== Fehler ===');
    for (const e of summary.errors) log(`${e.user}: ${e.error}`);
  }

  if (JSON_OUT) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    const u = summary.users;
    log(`\n=== Summe: ${u.length} Nutzer, ` +
        `${u.reduce((s, x) => s + x.orphanCount, 0)} verwaist (${human(u.reduce((s, x) => s + x.orphanBytes, 0))}), ` +
        `${u.reduce((s, x) => s + x.coldCandidateCount, 0)} kalt-Kandidaten ===`);
    if (!doDelete && !doCold && !doRestore) {
      log('Nur Bericht. Mit --delete wirklich loeschen, mit --cold kalt legen.');
    }
  }
}


const isMain = (() => {
  if (typeof import.meta.main === 'boolean') return import.meta.main;
  const argv1 = process.argv[1];
  if (!argv1) return false;
  try { return import.meta.url === pathToFileURL(argv1).href; } catch { return false; }
})();

if (isMain) main();
