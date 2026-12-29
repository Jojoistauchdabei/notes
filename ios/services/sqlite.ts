/** SQLite (expo-sqlite): lokaler Store für Notizen + Offline-Sync-Queue. */

import * as SQLite from 'expo-sqlite';

import type { CraftImport } from './types';

const SCHEMA = `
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

let db: SQLite.SQLiteDatabase | null = null;

let ready: Promise<void> | undefined;
export function init(): Promise<void> {
  if (!ready) ready = (async()=>{
    db = SQLite.openDatabaseSync('federwerk.db');
    await db.execAsync(SCHEMA);
  })().catch(e=>{ready=undefined;throw e;});
  return ready;
}

export async function run(sql: string, params: any[] = []): Promise<void> {
  await init();
  await db!.runAsync(sql, params);
}

export async function query<T = any[]>(sql: string, params: any[] = []): Promise<T[]> {
  await init();
  return db!.getAllAsync<T>(sql, params);
}

/** Importierte Craft-Dateien auflisten (Home-Screen-Liste). */
export async function listCraftImports(): Promise<CraftImport[]> {
  return query<CraftImport>(
    'SELECT id, kind, title, file_uri, size, created, synced FROM craft_imports ORDER BY created DESC LIMIT 50',
  );
}
