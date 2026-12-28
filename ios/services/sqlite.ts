/** SQLite (expo-sqlite): lokaler Store für Notizen + Offline-Sync-Queue. */

import * as SQLite from 'expo-sqlite';

import type { CraftImport } from './types';

type DbLike = {
  runAsync?: (sql: string, params?: any[]) => Promise<void>;
  runSync?: (sql: string, params?: any[]) => void;
  getAllAsync?: (sql: string, params?: any[]) => Promise<any[]>;
  getAllSync?: (sql: string, params?: any[]) => any[];
  execAsync?: (sql: string) => Promise<void>;
  execSync?: (sql: string) => void;
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS device_owner (slot INTEGER PRIMARY KEY, user_id TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS notes (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  created TEXT NOT NULL,
  updated TEXT NOT NULL,
  starred INTEGER NOT NULL DEFAULT 0,
  image_data TEXT,
  synced INTEGER NOT NULL DEFAULT 0,
  deleted INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS learn_items (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE TABLE IF NOT EXISTS craft_imports (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  file_uri TEXT,
  size INTEGER NOT NULL DEFAULT 0,
  created TEXT NOT NULL,
  synced INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS sync_queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  op TEXT NOT NULL,
  note_id TEXT,
  payload TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
`;

let db: DbLike | null = null;

let ready: Promise<void> | undefined;
export function init(): Promise<void> {
  if (!ready) ready = (async()=>{
    db = SQLite.openDatabaseSync('federwerk.db') as unknown as DbLike;
    if (db.execAsync) await db.execAsync(SCHEMA);
    else db.execSync!(SCHEMA);
  })().catch(e=>{ready=undefined;throw e;});
  return ready;
}

/** SQL ausführen (Schreibzugriff). */
export async function run(sql: string, params: any[] = []): Promise<void> {
  await init();
  const d = db!;
  const fn = d.runAsync ?? d.runSync ?? (() => undefined);
  await fn.call(d,sql, params);
}

/** Alle Zeilen lesen (Lesezugriff). */
export async function query<T = any[]>(sql: string, params: any[] = []): Promise<T[]> {
  await init();
  const d = db!;
  const rows = d.getAllAsync ? await d.getAllAsync(sql, params) : d.getAllSync?.(sql, params);
  return (Array.isArray(rows) ? rows : []) as T[];
}

/** Importierte Craft-Dateien auflisten (Home-Screen-Liste). */
export async function listCraftImports(): Promise<CraftImport[]> {
  return query<CraftImport>(
    'SELECT id, kind, title, file_uri, size, created, synced FROM craft_imports ORDER BY created DESC LIMIT 50',
  );
}
