/* Federwerk: live-share shares.
 *
 * Share code is the row id (`s` + 11 chars [a-z0-9]); a shared link needs no
 * second mapping. The security core is readShare() + appendEvent().
 *
 * Shares are the one cross-user data class: guest lives in a different DB
 * than owner. They live in social.db. Access control is here: reading needs
 * a valid share, modifying/revoking needs the owner.
 */

import crypto from 'node:crypto';
import { social } from './db.ts';

/* The client event kinds - exactly these eleven, in this spelling. */
export const KINDS: ReadonlySet<string> = new Set([
  // presence
  'hello', 'heartbeat', 'bye', 'cursor',
  // document changes
  'stroke-add', 'stroke-del', 'text-upsert', 'text-del',
  // sync of large chunks
  'sync-request', 'sync-state', 'sync-chunk',
]);

export const MAX_EVENTS = 20000; // ring buffer: keeps the table small without a cleanup job

/* share codes: 11 chars from [a-z0-9], prefix "s". The client validates
 * /^s[a-z0-9]{11}$/. Rejection sampling: 256 % 36 = 4, a blind %36 would
 * favor the first four letters; 252 = 7*36, only values 0..251 are used. */
const CODE_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
const CODE_REJECT_AT = 252; // 7 * 36
const MAX_PAYLOAD = 256 * 1024;

function shareCode(): string {
  const bytes = crypto.randomBytes(32);
  let out = '';
  for (let i = 0; i < bytes.length && out.length < 11; i++) {
    if (bytes[i]! >= CODE_REJECT_AT) continue;
    out += CODE_ALPHABET[bytes[i]! % 36];
  }
  // 32 random bytes suffice practically; if short, redraw
  return out.length === 11 ? 's' + out : 's' + crypto.randomBytes(9).toString('hex').slice(0, 11);
}

export const CODE_RE = /^s[a-z0-9]{11}$/;

function bad(msg: string): Error & { status: number } {
  const e = new Error(msg) as Error & { status: number };
  e.status = 400;
  return e;
}
function forbidden(msg?: string): Error & { status: number } {
  const e = new Error(msg || 'Kein Zugriff.') as Error & { status: number };
  e.status = 403;
  return e;
}

export type ShareMode = 'read' | 'edit';

export interface Share {
  shareId: string;
  bookId: string;
  ownerId: string;
  ownerName: string;
  title: string;
  mode: ShareMode;
  pageId: string | null;
  expiresAt: number | null;
  revoked: boolean;
  snapshot: string | null;
  createdAt: number;
  updatedAt: number;
}

interface ShareRow {
  share_id: string;
  book_id: string;
  owner_id: string;
  owner_name: string;
  title: string;
  mode: string;
  page_id: string | null;
  expires_at: number | null;
  revoked: number;
  snapshot: string | null;
  created_at: number;
  updated_at: number;
}

export function rowToShare(r: ShareRow | undefined | null): Share | null {
  if (!r) return null;
  return {
    shareId: r.share_id,
    bookId: r.book_id,
    ownerId: r.owner_id,
    ownerName: r.owner_name,
    title: r.title,
    mode: (r.mode === 'edit' ? 'edit' : 'read') as ShareMode,
    pageId: r.page_id,
    expiresAt: r.expires_at,
    revoked: !!r.revoked,
    snapshot: r.snapshot,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export const ensure = (): ReturnType<typeof social> => social();

/* Read a share. Allowed for any logged-in user while not revoked/expired. */
export function readShare(userId: string, shareId: string): Share {
  const s = social().prepare('SELECT * FROM shares WHERE share_id = ?').get(String(shareId || '')) as ShareRow | undefined;
  if (!s) {
    const e = new Error('Freigabe nicht gefunden.') as Error & { status: number };
    e.status = 404;
    throw e;
  }
  const share = rowToShare(s)!;
  if (share.revoked) throw forbidden('Diese Freigabe wurde widerrufen.');
  if (share.expiresAt && share.expiresAt <= Date.now()) throw forbidden('Diese Freigabe ist abgelaufen.');
  return share;
}

export function ownShare(userId: string, shareId: string): Share {
  const s = readShare(userId, shareId);
  if (s.ownerId !== userId) throw forbidden('Nur der Eigener darf die Freigabe aendern.');
  return s;
}

export interface ShareInput {
  bookId?: unknown;
  mode?: unknown;
  ownerName?: unknown;
  title?: unknown;
  pageId?: unknown;
  expiresAt?: unknown;
  snapshot?: unknown;
}

export function create(userId: string, input: ShareInput): Share {
  const d = social();
  const bookId = String((input && input.bookId) || '');
  if (!bookId || bookId.length > 64) throw bad('bookId fehlt.');
  const mode: ShareMode = input && input.mode === 'edit' ? 'edit' : 'read';
  const now = Date.now();
  const shareId = shareCode();
  let snapshot = String((input && input.snapshot) || '');
  if (Buffer.byteLength(snapshot, 'utf8') > 512 * 1024) snapshot = '';

  d.prepare(
    `INSERT INTO shares (share_id, book_id, owner_id, owner_name, title, mode, page_id, expires_at, revoked, snapshot, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,0,?,?,?)`
  ).run(
    shareId, bookId, userId,
    String((input && input.ownerName) || '').slice(0, 64),
    String((input && input.title) || '').slice(0, 160),
    mode,
    input && input.pageId ? String(input.pageId).slice(0, 64) : null,
    input && input.expiresAt ? Number(input.expiresAt) : null,
    snapshot, now, now
  );
  return readShare(userId, shareId);
}

export interface SharePatch {
  mode?: unknown;
  revoked?: unknown;
  expiresAt?: unknown;
}

export function patch(userId: string, shareId: string, input: SharePatch): Share {
  const cur = ownShare(userId, shareId);
  const d = social();
  const now = Date.now();
  const mode: ShareMode = input && input.mode ? (input.mode === 'edit' ? 'edit' : 'read') : cur.mode;
  const revoked = input && input.revoked !== undefined ? (input.revoked ? 1 : 0) : (cur.revoked ? 1 : 0);
  d.prepare('UPDATE shares SET mode = ?, revoked = ?, expires_at = ?, updated_at = ? WHERE share_id = ?')
    .run(mode, revoked,
         input && input.expiresAt !== undefined ? Number(input.expiresAt) || null : cur.expiresAt,
         now, cur.shareId);
  return readShare(userId, cur.shareId);
}

export interface RevokeResult { shareId: string; revoked: boolean }

export function revoke(userId: string, shareId: string): RevokeResult {
  const cur = ownShare(userId, shareId);
  social().prepare('UPDATE shares SET revoked = 1, updated_at = ? WHERE share_id = ?')
    .run(Date.now(), cur.shareId);
  return { shareId: cur.shareId, revoked: true };
}

export function listOwned(userId: string): Share[] {
  return (social().prepare('SELECT * FROM shares WHERE owner_id = ? ORDER BY created_at DESC').all(userId) as unknown as ShareRow[])
    .map((r) => rowToShare(r)!);
}

/* Append event. Order is the safeguard:
 *   1. user logged in (checked by caller)
 *   2. share exists, not revoked, not expired
 *   3. kind known
 *   4. size in range
 * Only then is anything written. */
export interface EventInput {
  kind?: unknown;
  payload?: unknown;
  userName?: unknown;
  userColor?: unknown;
}

export interface AppendResult { shareId: string; kind: string; createdAt: number }

export function appendEvent(userId: string, shareId: string, input: EventInput): AppendResult {
  const share = readShare(userId, shareId);
  const kind = String((input && input.kind) || '');
  if (!KINDS.has(kind)) throw bad(`Unbekannte Ereignisart: ${kind}`);
  const rawPayload = input && input.payload;
  const payload: string = typeof rawPayload === 'string' ? rawPayload : JSON.stringify(rawPayload || {});
  if (Buffer.byteLength(payload, 'utf8') > MAX_PAYLOAD) throw bad('Ereignis zu gross.');

  const d = social();
  const now = Date.now();
  d.prepare(
    'INSERT INTO share_events (share_id, user_id, user_name, user_color, kind, payload, created_at) VALUES (?,?,?,?,?,?,?)'
  ).run(share.shareId, userId,
        String((input && input.userName) || '').slice(0, 64),
        String((input && input.userColor) || '').slice(0, 16),
        kind, payload, now);

  // pull ring buffer: table stays bounded; expiry limits visibility, not storage
  const r = d.prepare('SELECT max(seq) AS m FROM share_events WHERE share_id = ?').get(share.shareId) as { m: number | null };
  if (r && r.m !== null && r.m > MAX_EVENTS) {
    d.prepare('DELETE FROM share_events WHERE share_id = ? AND seq <= ?').run(share.shareId, r.m - MAX_EVENTS);
  }
  return { shareId: share.shareId, kind, createdAt: now };
}

/* Events since cursor. Cursor is seq, not time - at equal ms a time boundary
 * wouldn't be unique, and that's exactly whether a stroke arrives or not. */
export interface ShareEvent {
  seq: number;
  shareId: string;
  userId: string;
  userName: string;
  userColor: string;
  kind: string;
  payload: string;
  createdAt: number;
}

export function events(userId: string, shareId: string, afterSeq: unknown, limit?: unknown): ShareEvent[] {
  const share = readShare(userId, shareId);
  const lim = Math.min(Math.max(Number(limit) || 200, 1), 1000);
  const rows = social().prepare(
    'SELECT seq, share_id, user_id, user_name, user_color, kind, payload, created_at FROM share_events WHERE share_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?'
  ).all(share.shareId, Number(afterSeq) || 0, lim) as Array<{
    seq: number; share_id: string; user_id: string; user_name: string;
    user_color: string; kind: string; payload: string; created_at: number;
  }>;
  return rows.map((r) => ({
    seq: r.seq,
    shareId: r.share_id,
    userId: r.user_id,
    userName: r.user_name,
    userColor: r.user_color,
    kind: r.kind,
    payload: r.payload,
    createdAt: r.created_at,
  }));
}

export function cursor(userId: string, shareId: string): number {
  const r = social().prepare('SELECT max(seq) AS m FROM share_events WHERE share_id = ?').get(String(shareId)) as { m: number | null };
  return r && r.m ? r.m : 0;
}
