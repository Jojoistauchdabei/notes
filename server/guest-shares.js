'use strict';
// Dedicated, one-share capabilities. Never create an account or pass a guest
// identity into the normal document, files, MCP, AI or SSE routes.
const crypto = require('crypto');
const db = require('./db.js');
const shares = require('./shares.js');
const DAY = 86400000;
const SESSION_MS = 4 * 3600000;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const modes = new Set(['read', 'edit']);
const token = () => crypto.randomBytes(32).toString('base64url');
const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const denied = () => Object.assign(new Error('Gastfreigabe ungültig oder abgelaufen.'), { status: 403 });
const bad = (message) => Object.assign(new Error(message), { status: 400 });
const limited = () => Object.assign(new Error('Zu viele Anfragen. Bitte später erneut versuchen.'), { status: 429 });
const validToken = (value) => typeof value === 'string' && TOKEN_RE.test(value);

// Fixed-window bounded limiter, using the directly connected peer (never
// trust a guessed X-Forwarded-For header). Deployments behind a tunnel also
// have one global exchange budget, in addition to invitation/session limits.
const buckets = new Map();
function limit(key, max, window = 60000) {
  const now = Date.now();
  if (buckets.size >= 10000) {
    for (const [k,v] of buckets) if (v.until <= now) buckets.delete(k);
    if (buckets.size >= 10000 && !buckets.has(key)) throw limited();
  }
  let entry = buckets.get(key);
  if (!entry || entry.until <= now) {
    entry = {n: 0, until: now + window}; buckets.set(key, entry);
  }
  if (++entry.n > max) throw limited();
}

function create(ownerId, input, webSnapshot = null, officeCopy = null) {
  limit('create:' + ownerId, 20, DAY);
  const now = Date.now();
  const expiresAt = Number(input?.expiresAt);
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= now || expiresAt > now + 7 * DAY) {
    throw bad('Gastfreigaben benötigen eine Ablaufzeit von höchstens sieben Tagen.');
  }
  if (!modes.has(input?.mode) || typeof input?.pageId !== 'string' ||
      !input.pageId || input.pageId.length > 64) throw bad('Seite und Leserechte/Bearbeitungsrechte sind erforderlich.');
  const d = db.social();
  const secret = token();
  // Only a *new* share can be established for no-account use. The normal
  // account share endpoint cannot create anonymous access accidentally.
  d.exec('BEGIN IMMEDIATE');
  try {
    const share = shares.create(ownerId, input);
    d.prepare('INSERT INTO guest_invites VALUES (?,?,?,?)')
      .run(hash(secret), share.shareId, input.mode, expiresAt);
    if (webSnapshot) d.prepare('INSERT INTO guest_web_snapshots VALUES (?,?,?)')
      .run(share.shareId, webSnapshot.source, webSnapshot.revision);

    if (officeCopy) {
      if (officeCopy.initial) {
        if (d.prepare('SELECT COUNT(*) AS n FROM shared_office_documents WHERE owner_id=?').get(ownerId).n >= 100)
          throw bad('Maximal 100 gemeinsame Textkopien pro Konto.');
        d.prepare('INSERT INTO shared_office_documents VALUES (?,?,?,?,?,1,?)')
          .run(officeCopy.id, ownerId, share.bookId, share.title, officeCopy.initial.text, Date.now());
      }
      const copy = d.prepare('SELECT owner_id FROM shared_office_documents WHERE copy_id=?').get(officeCopy.id);
      if (!copy || copy.owner_id !== ownerId) throw denied();
      d.prepare('INSERT INTO shared_office_links VALUES (?,?)').run(share.shareId, officeCopy.id);
    }
    d.exec('COMMIT');
    return { share, invitationToken: secret, kind: officeCopy ? 'office' : webSnapshot ? 'web' : 'notebook' };
  } catch (e) { d.exec('ROLLBACK'); throw e; }
}

function join(invitationToken, peer) {
  limit('exchange:all', 300);
  limit('exchange:peer:' + peer, 120);
  if (!validToken(invitationToken)) throw denied();
  const invitationHash = hash(invitationToken);
  limit('exchange:invite:' + invitationHash, 30);
  const now = Date.now(), d = db.social();
  const invite = d.prepare('SELECT * FROM guest_invites WHERE token_hash = ?').get(invitationHash);
  if (!invite || invite.expires_at <= now) throw denied();
  const share = shares.readShare('', invite.share_id);
  const expiry = Math.min(invite.expires_at, share.expiresAt || invite.expires_at, now + SESSION_MS);
  if (expiry <= now) throw denied();
  d.prepare('DELETE FROM guest_sessions WHERE expires_at <= ?').run(now);
  const count = d.prepare('SELECT COUNT(*) AS n FROM guest_sessions WHERE invite_hash = ?').get(invitationHash).n;
  if (count >= 100) throw limited();
  const session = token();
  const id = 'g_' + crypto.randomBytes(16).toString('hex');
  const name = 'Gast ' + id.slice(-6);
  d.prepare('INSERT INTO guest_sessions VALUES (?,?,?,?,?)').run(hash(session), invitationHash, id, name, expiry);
  return { token: session, guest: { id, name }, share: view(share, invite.mode), expiresAt: expiry, kind: shareKind(share.shareId) };
}

function view(share, mode) {
  // A read-only invitation never upgrades to edit even if the owner subsequently
  // changes the account-share role. Downgrades apply immediately on every call.
  return { ...share, mode: share.mode === 'edit' && mode === 'edit' ? 'edit' : 'read' };
}

function resolve(bearer) {
  if (!validToken(bearer)) throw denied();
  const h = hash(bearer);
  const row = db.social().prepare(`SELECT s.guest_id, s.guest_name, s.expires_at AS session_expires,
    i.share_id, i.mode, i.expires_at FROM guest_sessions s JOIN guest_invites i ON i.token_hash=s.invite_hash
    WHERE s.token_hash=?`).get(h);
  const now = Date.now();
  if (!row || row.session_expires <= now || row.expires_at <= now) throw denied();
  limit('session:' + h, 1200);
  const share = shares.readShare(row.guest_id, row.share_id);
  return { id: row.guest_id, name: row.guest_name, share: view(share, row.mode), kind: shareKind(share.shareId) };
}

function append(g, body) {
  if (g.kind !== 'notebook') throw denied();
  const kind = body?.kind;
  const mutations = ['stroke-add','stroke-del','text-upsert','text-del'];
  if (['sync-state','sync-chunk'].includes(kind) ||
      (mutations.includes(kind) && g.share.mode !== 'edit')) throw denied();
  let payload;
  try { payload = typeof body?.payload === 'string' ? JSON.parse(body.payload) : body?.payload; }
  catch { throw bad('Ungültiges Ereignis.'); }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw bad('Ungültiges Ereignis.');
  if (mutations.includes(kind) && payload.pageId !== g.share.pageId) throw bad('Ereignis gehört nicht zur freigegebenen Seite.');
  if (kind === 'stroke-add' && (!payload.stroke || typeof payload.stroke.id !== 'string' ||
      payload.stroke.id.length > 128 || !Array.isArray(payload.stroke.points) || payload.stroke.points.length > 20000 || payload.stroke.points.some(p=>!p || !Number.isFinite(p.x) || !Number.isFinite(p.y))))
    throw bad('Ungültiger Strich.');
  if (kind === 'text-upsert' && (!payload.text || typeof payload.text.id !== 'string' ||
      payload.text.id.length > 128 || typeof payload.text.html !== 'string' || payload.text.html.length > 20000))
    throw bad('Ungültiger Text.');
  if (['stroke-del','text-del'].includes(kind) && (!Array.isArray(payload.ids) ||
      payload.ids.length > 1000 || payload.ids.some(id => typeof id !== 'string' || id.length > 128)))
    throw bad('Ungültige Löschung.');
  // Stamp accepted guest content server-side; arbitrary future timestamps
  // would otherwise prevent subsequent legitimate edits on the same ID.
  if (kind === 'stroke-add') payload.stroke.updatedAt = Date.now();
  if (kind === 'text-upsert') payload.text.updatedAt = Date.now();
  // Never trust guest-supplied identity/role. Canonicalize metadata to scope.
  payload = { ...payload, pageId: g.share.pageId, isOwner: false };
  return shares.appendEvent(g.id, g.share.shareId, { kind, payload, userName: g.name, userColor: '#4b728c' });
}

function listOwned(ownerId) {
  return db.social().prepare(`SELECT s.share_id AS shareId, s.book_id AS bookId, s.title, i.mode AS invitedMode, s.mode,
    i.expires_at AS inviteExpires, s.expires_at AS shareExpires, s.revoked
    FROM guest_invites i JOIN shares s ON s.share_id=i.share_id
    WHERE s.owner_id=? AND s.revoked=0 AND i.expires_at>? AND (s.expires_at IS NULL OR s.expires_at>?)
    ORDER BY s.created_at DESC LIMIT 1000`).all(ownerId,Date.now(),Date.now())
      .map(row => ({ shareId: row.shareId, bookId:row.bookId, title:row.title, kind:shareKind(row.shareId), mode:row.mode==='edit' && row.invitedMode==='edit'?'edit':'read',
        expiresAt: Math.min(row.inviteExpires,row.shareExpires || row.inviteExpires), revoked:!!row.revoked }));
}

function shareKind(shareId) {
  if (db.social().prepare('SELECT 1 FROM shared_office_links WHERE share_id=?').get(shareId)) return 'office';
  return db.social().prepare('SELECT 1 FROM guest_web_snapshots WHERE share_id=?').get(shareId) ? 'web' : 'notebook';
}

function createWeb(ownerId, input) {
  // Source is an explicit frozen revision, never the owner's full book, prior
  // revisions, AI chat, assets, credentials, or other documents. No mutable
  // book data is exposed to the guest API.
  if (typeof input?.source !== 'string' || Buffer.byteLength(input.source,'utf8') > 512*1024)
    throw bad('HTML-Quelltext maximal 512 KB.');
  if (typeof input?.bookId !== 'string' || !input.bookId || input.bookId.length > 64 ||
      !Number.isSafeInteger(input?.revision) || input.revision < 1)
    throw bad('Dokument und Revision sind erforderlich.');
  return create(ownerId, {bookId:input.bookId, title:input.title, ownerName:input.ownerName,
    mode:'read', pageId:'web', expiresAt:input.expiresAt, snapshot:''},
    {source:input.source,revision:input.revision});
}

function webContent(g, includeSource) {
  if (g.kind !== 'web') throw denied();
  const row = db.social().prepare('SELECT ' + (includeSource ? 'source,' : '') +
    'revision FROM guest_web_snapshots WHERE share_id=?').get(g.share.shareId);
  if (!row) throw denied();
  return { title:g.share.title, revision:row.revision, expiresAt:g.share.expiresAt,
    ...(includeSource ? {source:row.source} : {}) };
}

module.exports = { create, join, resolve, append, listOwned, createWeb, webContent };
