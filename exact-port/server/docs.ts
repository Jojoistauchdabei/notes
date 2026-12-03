/* Federwerk: documents and folders.
 *
 * ONE table `docs` for everything the client calls a book - notebook, deck,
 * office document. Folders share the sync mechanics. Last-Write-Wins on
 * updated_at, applied completely or not at all.
 */

import { docs as userDb } from './db.ts';
import * as files from './files.ts';

export const MAX_CONTENT = 8 * 1024 * 1024; // 8 MB document JSON

function bad(msg: string): Error & { status: number } {
  const e = new Error(msg) as Error & { status: number };
  e.status = 400;
  return e;
}

export function validId(id: unknown): string {
  const s = String(id || '');
  if (!s || s.length > 64) throw bad('Ungültige ID.');
  if (!/^[A-Za-z0-9_.:-]+$/.test(s)) throw bad('Ungültige ID.');
  return s;
}

export interface Doc {
  id: string;
  title: string;
  folderId: string | null;
  content: string;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
}

export interface Folder {
  id: string;
  name: string;
  parentId: string | null;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
}

interface DocRow {
  id: string;
  title: string | null;
  folder_id: string | null;
  content: string | null;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
}

interface FolderRow {
  id: string;
  name: string | null;
  parent_id: string | null;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
}

export function rowToDoc(r: DocRow | undefined | null): Doc | null {
  if (!r) return null;
  return {
    id: r.id,
    title: r.title || '',
    folderId: r.folder_id || null,
    content: r.content || '',
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    deletedAt: r.deleted_at || null,
  };
}

export function rowToFolder(r: Partial<FolderRow> | undefined | null): Folder | null {
  if (!r) return null;
  return {
    id: r.id as string,
    name: r.name || '',
    parentId: r.parent_id || null,
    createdAt: r.created_at ?? 0,
    updatedAt: r.updated_at ?? 0,
    deletedAt: r.deleted_at || null,
  };
}

export interface DocInput {
  id?: unknown;
  title?: unknown;
  folderId?: unknown;
  content?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
  deletedAt?: unknown;
}

export interface FolderInput {
  id?: unknown;
  name?: unknown;
  parentId?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
  deletedAt?: unknown;
}

/* Documents since a point in time, ordered by recency; the client pulls
 * deltas across this boundary. kind='folder' reads folders. */
export function since(userId: string, sinceMs: unknown, kind: string, limit?: unknown): Array<Doc | Folder | null> {
  const d = userDb(userId);
  const lim = Math.min(Math.max(Number(limit) || 200, 1), 1000);
  const sinceNum = Number(sinceMs) || 0;
  if (kind === 'folder') {
    return (d.prepare('SELECT * FROM folders WHERE updated_at > ? ORDER BY updated_at ASC, id ASC LIMIT ?')
      .all(sinceNum, lim) as unknown as FolderRow[]).map(rowToFolder);
  }
  return (d.prepare('SELECT * FROM docs WHERE updated_at > ? ORDER BY updated_at ASC, id ASC LIMIT ?')
    .all(sinceNum, lim) as unknown as DocRow[]).map(rowToDoc);
}

export function get(userId: string, id: string): Doc | null {
  return rowToDoc(userDb(userId).prepare('SELECT * FROM docs WHERE id = ?').get(validId(id)) as unknown as DocRow | undefined);
}

export function upsert(userId: string, input: DocInput): Doc {
  const d = userDb(userId);
  const id = validId(input && input.id);
  const content = String((input && input.content) || '');
  if (Buffer.byteLength(content, 'utf8') > MAX_CONTENT) {
    const e = new Error(`Dokument zu gross (max. ${MAX_CONTENT} Bytes). Groessere Inhalte bitte als Datei ablegen.`) as Error & { status: number };
    e.status = 413;
    throw e;
  }
  const now = Number(input && input.updatedAt) || Date.now();
  const prev = d.prepare('SELECT created_at, updated_at FROM docs WHERE id = ?').get(id) as
    | { created_at: number; updated_at: number }
    | undefined;

  /* Last-Write-Wins on updated_at - completely or not at all.
   *
   * An older incoming state must not overwrite newer content. If only
   * updated_at were protected but title/content still overwritten, you'd end
   * with a document carrying NEWER time and OLDER content. */
  if (prev && input && input.updatedAt && Number(input.updatedAt) < prev.updated_at) {
    return get(userId, id)!;
  }

  d.prepare(
    `INSERT INTO docs (id, title, folder_id, content, created_at, updated_at, deleted_at)
     VALUES (?,?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET
       title      = excluded.title,
       folder_id  = excluded.folder_id,
       content    = excluded.content,
       updated_at = excluded.updated_at,
       deleted_at = excluded.deleted_at`
  ).run(
    id,
    String((input && input.title) || '').slice(0, 500),
    input && input.folderId ? validId(input.folderId) : null,
    content,
    prev ? prev.created_at : now,
    now,
    input && input.deletedAt ? Number(input.deletedAt) || now : null
  );

  // keep file reference index in sync; otherwise GC would see empty index
  const refs = files.hashesFromContent(content);
  if (refs.length || prev) files.setRefs(userId, id, refs);

  return get(userId, id)!;
}

export interface RemoveResult { id: string; deletedAt: number }

export function remove(userId: string, id: string): RemoveResult {
  const d = userDb(userId);
  const vid = validId(id);
  const row = d.prepare('SELECT created_at FROM docs WHERE id = ?').get(vid);
  const now = Date.now();
  if (!row) {
    d.prepare('INSERT INTO docs (id, title, folder_id, content, created_at, updated_at, deleted_at) VALUES (?,?,?,?,?,?,?)')
      .run(vid, '', null, '', now, now, now);
  } else {
    d.prepare('UPDATE docs SET deleted_at = ?, updated_at = ? WHERE id = ?').run(now, now, vid);
  }
  // hard delete references; files themselves stay and are judged by GC
  d.prepare('DELETE FROM file_refs WHERE doc_id = ?').run(vid);
  return { id: vid, deletedAt: now };
}

export function upsertFolder(userId: string, input: FolderInput): Folder {
  const d = userDb(userId);
  const id = validId(input && input.id);
  const now = Number(input && input.updatedAt) || Date.now();
  const prev = d.prepare('SELECT * FROM folders WHERE id = ?').get(id) as unknown as FolderRow | undefined;

  // same rule as documents: older push must not overwrite newer state
  if (prev && input && input.updatedAt && Number(input.updatedAt) < prev.updated_at) {
    return rowToFolder(prev)!;
  }

  d.prepare(
    `INSERT INTO folders (id, name, parent_id, created_at, updated_at, deleted_at)
     VALUES (?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET
       name       = excluded.name,
       parent_id  = excluded.parent_id,
       updated_at = excluded.updated_at,
       deleted_at = excluded.deleted_at`
  ).run(id, String((input && input.name) || '').slice(0, 300),
        input && input.parentId ? validId(input.parentId) : null,
        prev ? prev.created_at : now, now,
        input && input.deletedAt ? Number(input.deletedAt) || now : null);
  return rowToFolder(d.prepare('SELECT * FROM folders WHERE id = ?').get(id) as unknown as FolderRow)!;
}

export function removeFolder(userId: string, id: string): RemoveResult {
  const d = userDb(userId);
  const vid = validId(id);
  const now = Date.now();
  const prev = d.prepare('SELECT created_at FROM folders WHERE id = ?').get(vid);
  if (!prev) {
    d.prepare('INSERT INTO folders (id, name, parent_id, created_at, updated_at, deleted_at) VALUES (?,?,?,?,?,?)')
      .run(vid, '', null, now, now, now);
  } else {
    d.prepare('UPDATE folders SET deleted_at = ?, updated_at = ? WHERE id = ?').run(now, now, vid);
  }
  return { id: vid, deletedAt: now };
}

export function allFolders(userId: string): Folder[] {
  return (userDb(userId).prepare('SELECT * FROM folders ORDER BY updated_at ASC, id ASC').all() as unknown as FolderRow[])
    .map((r) => rowToFolder(r)!);
}
