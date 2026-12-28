/** SQLite (expo-sqlite): lokaler Store für Notizen + Offline-Sync-Queue. */

import * as SQLite from 'expo-sqlite';

import type { CraftImport } from './types';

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

// Keep existing notes and their queue in the original file. Only its first
// owner can reopen it. A separate durable pointer records an explicit logout.
type Session = {
  revision: number;
  owner: string | null;
  db: SQLite.SQLiteDatabase | null;
};
let registry: SQLite.SQLiteDatabase;
let active: Session;
const listeners = new Set<() => void>();
export function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function ownerOf(db: SQLite.SQLiteDatabase) {
  return db.getFirstSync<{user_id:string}>('SELECT user_id FROM device_owner WHERE slot=1')?.user_id;
}

function library(id: string) {
  if (ownerOf(registry) === id) return registry;
  if (!/^[a-zA-Z0-9_-]{1,96}$/.test(id)) throw new Error('Ungültige Konto-ID.');
  // Encode case too, since iOS file systems can be case insensitive.
  const key = Array.from(id, c => c.charCodeAt(0).toString(16)).join('');
  const db = SQLite.openDatabaseSync('federwerk-' + key + '.db', {useNewConnection:true});
  db.execSync(SCHEMA);
  db.runSync('INSERT OR IGNORE INTO device_owner VALUES (1,?)',[id]);
  if (ownerOf(db) !== id) throw new Error('Falscher Kontospeicher.');
  return db;
}

export function session(): Session {
  if (!active) {
    registry = SQLite.openDatabaseSync('federwerk.db');
    registry.execSync(SCHEMA + `
      CREATE TABLE IF NOT EXISTS device_session (slot INTEGER PRIMARY KEY, owner TEXT, pending TEXT);
      INSERT OR IGNORE INTO device_session VALUES (1,(SELECT user_id FROM device_owner WHERE slot=1),NULL);
    `);
    const row = registry.getFirstSync<{owner:string|null}>('SELECT owner FROM device_session WHERE slot=1')!;
    const db = row.owner ? library(row.owner) : ownerOf(registry) ? null : registry;
    active = { ...row, db, revision:0 };
  }
  return active;
}

export function check(expected: Session) {
  if (expected !== session()) throw new Error('Konto gewechselt.');
}

function change(db: Session['db'], owner: Session['owner']) {
  const previous = session();
  active = {db, owner, revision:previous.revision+1};
  if (previous.db && previous.db !== db && previous.db !== registry) {
    void previous.db.closeAsync().catch(() => undefined);
  }
  for (const listener of listeners) listener();
}

export function lock() {
  const {owner} = session();
  if (!owner) return;
  registry.runSync('UPDATE device_session SET owner=NULL,pending=? WHERE slot=1',[owner]);
  change(null,null);
}

export function pendingLogout() {
  if (session().db) return null;
  return registry.getFirstSync<{pending:string|null}>('SELECT pending FROM device_session WHERE slot=1')?.pending;
}

export function confirmLogout(owner: string) {
  registry.runSync('UPDATE device_session SET pending=NULL WHERE slot=1 AND owner IS NULL AND pending=?',[owner]);
}

export function activate(id: string) {
  const {owner,db} = session();
  if (!id || (owner && owner !== id)) throw new Error('Konto gewechselt.');
  const first = !ownerOf(registry);
  const target = first ? registry : owner === id ? db! : library(id);
  registry.withTransactionSync(() => {
    if (first) {
      registry.runSync('INSERT INTO sync_queue (op,note_id,payload) SELECT ?,id,json_object(?,title,?,starred,?,image_data,?,created) FROM notes WHERE deleted=0 AND NOT EXISTS (SELECT 1 FROM sync_queue WHERE note_id=notes.id AND op IN (?,?))',
        ['create','title','starred','image_data','created','create','delete']);
      registry.runSync('INSERT INTO device_owner VALUES (1,?)',[id]);
    }
    registry.runSync('UPDATE device_session SET owner=?,pending=NULL WHERE slot=1',[id]);
  });
  change(target,id);
}

export async function run(sql: string, params: any[] = [], expected = session()): Promise<void> {
  check(expected);
  if (!expected.db) throw new Error('Bitte zuerst das iPad koppeln.');
  await expected.db.runAsync(sql, params);
  check(expected);
}

export async function query<T = any[]>(sql: string, params: any[] = [], expected = session()): Promise<T[]> {
  check(expected);
  if (!expected.db) return [];
  const rows = await expected.db.getAllAsync<T>(sql, params);
  check(expected);
  return rows;
}

/** Importierte Craft-Dateien auflisten (Home-Screen-Liste). */
export async function listCraftImports(): Promise<CraftImport[]> {
  return query<CraftImport>(
    'SELECT id, kind, title, file_uri, size, created, synced FROM craft_imports ORDER BY created DESC LIMIT 50',
  );
}
