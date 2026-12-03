/* Federwerk: SQLite access (node:sqlite, no dependencies).
 *
 * Two databases, split on purpose:
 *
 *   auth.db             users + sessions. Read on every login; kept separate
 *                       from per-user data so a flat table + index suffices.
 *
 *   users/<id>/docs.db  everything belonging to one user: documents, folders,
 *                       shares-adjacent bits, file store, file references.
 *
 *   social.db           cross-user shared data: shares + share_events. A guest
 *                       lives in a different DB than the owner, so share rows
 *                       cannot live in a per-user DB. Access control is in
 *                       shares.ts, not the data model.
 *
 * SQLite stays on the local disk; user files may live elsewhere (network
 * share), SQLite itself may not.
 */

import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

/** A single SQLite output row. */
export type Row = Record<string, unknown>;

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));

export const DATA_DIR = process.env.FW_DATA_DIR || '/srv/federwerk/data';

const DOCS_SCHEMA = `
CREATE TABLE IF NOT EXISTS docs (
  id         TEXT PRIMARY KEY,
  title      TEXT NOT NULL DEFAULT '',
  folder_id  TEXT,
  content    TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
) STRICT;
CREATE INDEX IF NOT EXISTS idx_docs_updated  ON docs (updated_at);
CREATE INDEX IF NOT EXISTS idx_docs_folder   ON docs (folder_id);

CREATE TABLE IF NOT EXISTS folders (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL DEFAULT '',
  parent_id  TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
) STRICT;
CREATE INDEX IF NOT EXISTS idx_folders_updated ON folders (updated_at);
`;

const AUTH_SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id         TEXT PRIMARY KEY,
  email      TEXT NOT NULL UNIQUE,
  name       TEXT NOT NULL DEFAULT '',
  pass_hash  TEXT NOT NULL,
  pass_salt  TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS idx_users_email ON users (email);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  user_agent TEXT NOT NULL DEFAULT ''
) STRICT;
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions (user_id);
`;

/* Share schema in one place (also the interface consumed by the file GC). */
const SOCIAL_SCHEMA = `
CREATE TABLE IF NOT EXISTS shares (
  share_id   TEXT PRIMARY KEY,
  book_id    TEXT NOT NULL,
  owner_id   TEXT NOT NULL,
  owner_name TEXT NOT NULL DEFAULT '',
  title      TEXT NOT NULL DEFAULT '',
  mode       TEXT NOT NULL CHECK (mode IN ('read','edit')),
  page_id    TEXT,
  expires_at INTEGER,
  revoked    INTEGER NOT NULL DEFAULT 0,
  snapshot   TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS idx_shares_owner ON shares (owner_id);

CREATE TABLE IF NOT EXISTS share_events (
  seq        INTEGER PRIMARY KEY AUTOINCREMENT,
  share_id   TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  user_name  TEXT NOT NULL DEFAULT '',
  user_color TEXT NOT NULL DEFAULT '',
  kind       TEXT NOT NULL,
  payload    TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS idx_share_events_share ON share_events (share_id, seq);
`;

/* File schema lives in schema.sql; GC and server share one definition. */
export function fileSchema(): string {
  return readFileSync(path.join(MODULE_DIR, 'schema.sql'), 'utf8');
}

let authDb: DatabaseSync | null = null;

export function auth(): DatabaseSync {
  if (authDb) return authDb;
  mkdirSync(DATA_DIR, { recursive: true });
  const d = new DatabaseSync(path.join(DATA_DIR, 'auth.db'));
  d.exec(AUTH_SCHEMA);
  d.exec('PRAGMA journal_mode = WAL');
  d.exec('PRAGMA foreign_keys = ON');
  authDb = d;
  return d;
}

let socialDb: DatabaseSync | null = null;

/* Shared share database. No user binding; who may read is decided in shares.ts. */
export function social(): DatabaseSync {
  if (socialDb) return socialDb;
  mkdirSync(DATA_DIR, { recursive: true });
  const d = new DatabaseSync(path.join(DATA_DIR, 'social.db'));
  d.exec(SOCIAL_SCHEMA);
  d.exec('PRAGMA journal_mode = WAL');
  socialDb = d;
  return d;
}

const userDbs = new Map<string, DatabaseSync>();

/* A user id is used to build a filesystem path; reject anything that could escape. */
function safeUserId(userId: string): string {
  const id = String(userId);
  if (!id || id === '.' || id === '..' || /[\\/\0]/.test(id) || id.includes('..')) {
    throw new Error('Invalid user id.');
  }
  return id;
}

/* Per-user document DB, created on demand. WAL + busy timeout. */
export function docs(userId: string): DatabaseSync {
  const id = safeUserId(userId);
  const cached = userDbs.get(id);
  if (cached) return cached;
  const dir = path.join(DATA_DIR, 'users', id);
  mkdirSync(dir, { recursive: true });
  const d = new DatabaseSync(path.join(dir, 'docs.db'));
  d.exec(DOCS_SCHEMA);
  d.exec(fileSchema());
  d.exec('PRAGMA journal_mode = WAL');
  d.exec('PRAGMA busy_timeout = 5000');
  userDbs.set(id, d);
  return d;
}

export interface TierPaths {
  hot: string;
  cold: string;
}

/* Where files live. Order: environment, then database, then hard failure.
 * No silent default that may not exist.
 *
 *   env (FW_FILES_DIR / FW_ARCHIVE_DIR) wins over file_tiers rows.
 *   no hot configured -> throw. no cold -> cold = hot.
 */
export function tierPaths(userId: string): TierPaths {
  const out: Record<string, string> = {};
  try {
    const rows = docs(userId).prepare('SELECT tier, path FROM file_tiers').all() as Array<{ tier: string; path: string }>;
    for (const row of rows) out[row.tier] = row.path;
  } catch {
    /* before schema creation */
  }

  if (process.env.FW_FILES_DIR) out.hot = process.env.FW_FILES_DIR;
  if (process.env.FW_ARCHIVE_DIR) out.cold = process.env.FW_ARCHIVE_DIR;

  if (!out.hot) {
    const e = new Error('No hot file store configured (FW_FILES_DIR). Files cannot be stored.') as Error & { status?: number };
    e.status = 500;
    throw e;
  }
  if (!out.cold) out.cold = out.hot; // no archive: cold files stay in the same folder, just tier=2
  return { hot: out.hot, cold: out.cold };
}

export function closeAll(): void {
  for (const d of userDbs.values()) {
    try { d.close(); } catch { /* ignore */ }
  }
  userDbs.clear();
  for (const d of [authDb, socialDb]) {
    if (d) { try { d.close(); } catch { /* ignore */ } }
  }
  authDb = null;
  socialDb = null;
}
