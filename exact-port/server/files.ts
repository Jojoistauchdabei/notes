/* Federwerk: file store (images, PDFs, offloaded document content).
 *
 * Content-addressed: the name IS the SHA-256 of the content. Dedupe is free
 * (same content = same name = one upload) and a whole class of errors
 * disappears. Two-level sharding: no huge directories on a network share.
 *
 * ---- Verify on read ----
 * Because the name is the hash, corruption is immediately visible: content
 * no longer matches name. On read the hash is recomputed and compared;
 * mismatch -> 500, not silently-corrupt bytes. Disabled with FW_VERIFY_READ=0.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { docs as userDb, tierPaths } from './db.ts';

export const VERIFY_READ = process.env.FW_VERIFY_READ !== '0';

const HEX64 = /^[0-9a-f]{64}$/;

/* Mirrors extForMime() on the client; both sides must produce the same
 * extension or the server won't find a file the client stored. */
export function extForMime(mime: unknown): string {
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

/* two-level sharding */
export function locate(base: string, sha256: string, mime: string): string {
  return path.join(base, sha256.slice(0, 2), sha256.slice(2, 4), `${sha256}.${extForMime(mime)}`);
}

export function sha256(buf: Buffer | Uint8Array | string): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

// name sha256 for output; hashBytes internally to avoid shadowing
function hashBytes(buf: Buffer | Uint8Array | string): string {
  return sha256(buf);
}

export function validHash(sha: unknown): boolean {
  return HEX64.test(String(sha || ''));
}

export type Tier = 'hot' | 'cold';

interface FoundFile { tier: Tier; path: string }

function findOnDisk(userId: string, sha256: string, mime: string): FoundFile | null {
  const tiers = tierPaths(userId);
  for (const tier of ['hot', 'cold'] as const) {
    const p = locate(tier === 'hot' ? tiers.hot : tiers.cold, sha256, mime);
    if (existsSync(p)) return { tier, path: p };
  }
  return null;
}

export interface PutResult {
  sha256: string;
  deduplicated: boolean;
  tier: Tier;
  size: number;
}

/* Store a file. If it already exists (dedupe), content is discarded and only
 * last_used_at is touched. */
export function put(userId: string, sha256: string, mime: string, buf: Buffer): PutResult {
  if (!validHash(sha256)) throw httpError(400, 'Ungültiger Hash.');
  if (!Buffer.isBuffer(buf) || !buf.length) throw httpError(400, 'Leere Datei.');

  const actual = hashBytes(buf);
  if (actual !== sha256) {
    // client claims different content than it sends - a client bug, and
    // exactly the kind of data loss that must not be waved through
    throw httpError(422, `Inhalt passt nicht zum Namen: ${actual} != ${sha256}`);
  }

  const d = userDb(userId);
  const existing = findOnDisk(userId, sha256, mime);
  const now = Date.now();

  if (existing) {
    d.prepare('UPDATE files SET last_used_at = ? WHERE sha256 = ?').run(now, sha256);
    return { sha256, deduplicated: true, tier: existing.tier, size: buf.length };
  }

  const m = mime || 'application/octet-stream';
  const tiers = tierPaths(userId);
  const dest = locate(tiers.hot, sha256, m);
  mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = dest + '.partial';
  try {
    writeFileSync(tmp, buf);
    // write completely, then rename; a reader never sees a half file
    renameSync(tmp, dest);
  } catch (e) {
    try { rmSync(tmp, { force: true }); } catch { /* ignore */ }
    throw e;
  }

  d.prepare('INSERT INTO files (sha256, size, mime, tier, created_at, last_used_at) VALUES (?,?,?,?,?,?) ' +
            'ON CONFLICT(sha256) DO UPDATE SET last_used_at = excluded.last_used_at')
    .run(sha256, buf.length, m, 'hot', now, now);
  return { sha256, deduplicated: false, tier: 'hot', size: buf.length };
}

export interface GetResult {
  buf: Buffer;
  mime: string;
  size: number;
  tier: Tier;
}

export function get(userId: string, sha256: string): GetResult {
  const d = userDb(userId);
  const row = d.prepare('SELECT sha256, size, mime, tier FROM files WHERE sha256 = ?').get(sha256) as
    | { sha256: string; size: number; mime: string; tier: Tier }
    | undefined;
  if (!row) throw httpError(404, 'Datei unbekannt.');

  const found = findOnDisk(userId, sha256, row.mime);
  if (!found) {
    // DB knows the file, disk does not. Report loss, not 404.
    const e = httpError(410, `Datei fehlt auf der Ablage (${row.tier}): ${sha256}`);
    throw e;
  }

  const buf = readFileSync(found.path);
  if (VERIFY_READ) {
    const actual = hashBytes(buf);
    if (actual !== sha256) {
      const e = httpError(500, `Datei beschaedigt: Inhalt ${actual} passt nicht zum Namen ${sha256} (${found.tier}).`) as Error & { status: number; corrupt?: boolean };
      e.corrupt = true;
      throw e;
    }
  }

  d.prepare('UPDATE files SET last_used_at = ?, tier = ? WHERE sha256 = ?').run(Date.now(), found.tier, sha256);
  return { buf, mime: row.mime, size: buf.length, tier: found.tier };
}

function httpError(status: number, message: string): Error & { status: number } {
  const e = new Error(message) as Error & { status: number };
  e.status = status;
  return e;
}

/* Set the complete set of hashes a document uses (not a delta). */
export function setRefs(userId: string, docId: string, hashes: string[]): number {
  const d = userDb(userId);
  const uniq = [...new Set((hashes || []).filter(validHash))];
  d.prepare('DELETE FROM file_refs WHERE doc_id = ?').run(docId);
  const ins = d.prepare('INSERT OR IGNORE INTO file_refs (sha256, doc_id) VALUES (?,?)');
  const now = Date.now();
  const touch = d.prepare('UPDATE files SET last_used_at = ? WHERE sha256 = ?');
  for (const h of uniq) {
    ins.run(h, docId);
    touch.run(now, h);
  }
  return uniq.length;
}

/* Pull hashes out of document content. References in JSON are
 * "awfile:<hash>" or "<hash>.<ext>"; "blob:<id>" locals are ignored. */
export function hashesFromContent(contentJson: unknown): string[] {
  const found = new Set<string>();
  const text = typeof contentJson === 'string' ? contentJson : JSON.stringify(contentJson || '');
  for (const m of text.matchAll(/awfile:([0-9a-f]{64})/g)) found.add(m[1]!);
  for (const m of text.matchAll(/"([0-9a-f]{64})\.(?:jpg|png|webp|gif|pdf|json|txt|bin)"/g)) found.add(m[1]!);
  return [...found];
}

export interface FileRow {
  sha256: string;
  size: number;
  mime: string;
  tier: Tier;
  created_at: number;
  last_used_at: number;
}

export function list(userId: string): FileRow[] {
  return userDb(userId).prepare(
    'SELECT sha256, size, mime, tier, created_at, last_used_at FROM files ORDER BY last_used_at DESC'
  ).all() as unknown as FileRow[];
}
