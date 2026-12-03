/* Federwerk: accounts and sessions.
 *
 * Deliberate choices:
 *
 * - ONE HttpOnly cookie. Server-side sessions are revocable
 *   (POST /api/auth/logout ends exactly the session carried by the cookie).
 * - scrypt password hashing (node:crypto, no bcrypt dependency).
 * - Failed logins counted. Two keys because they stop two different attacks:
 *     login:mail:<address>   stops guessing AGAINST one account
 *     login:ip:<address>     stops spraying many accounts from one address
 *   Both keys are kept even when the IP is unknown; the lock for
 *   "no such email" looks exactly like the lock for "wrong password".
 * - Registration is open, but counted per IP; every attempt counts, not just
 *   successful ones, so a script cannot drive unlimited scrypt work.
 */

import crypto from 'node:crypto';
import { auth as authDb } from './db.ts';
import { createLimiter, type Limiter } from './ratelimit.ts';

const SESSION_DAYS = Number(process.env.FW_SESSION_DAYS || 90);
export const COOKIE = 'fw_session';

export const loginLimiter: Limiter = createLimiter({
  limit: Number(process.env.FW_LOGIN_MAX_FAILS || 5),
  baseMs: Number(process.env.FW_LOGIN_LOCK_MS || 60 * 1000),
  maxMs: Number(process.env.FW_LOGIN_MAX_LOCK_MS || 15 * 60 * 1000),
  maxEntries: Number(process.env.FW_RATELIMIT_MAX_ENTRIES || 10000),
});

export const registerLimiter: Limiter = createLimiter({
  limit: Number(process.env.FW_REGISTER_MAX || 5),
  baseMs: Number(process.env.FW_REGISTER_LOCK_MS || 10 * 60 * 1000),
  maxMs: Number(process.env.FW_REGISTER_MAX_LOCK_MS || 60 * 60 * 1000),
  maxEntries: Number(process.env.FW_RATELIMIT_MAX_ENTRIES || 10000),
});

/** limiters exposed for tests/diagnostics */
export const rateLimits = {
  login: loginLimiter,
  register: registerLimiter,
  clear: (): void => { loginLimiter.clear(); registerLimiter.clear(); },
};

export interface HttpError extends Error {
  status?: number;
  retryAfterMs?: number;
}

export function httpError(status: number, message: string): HttpError {
  const e = new Error(message) as HttpError;
  e.status = status;
  return e;
}

const normMail = (v: unknown): string => String(v || '').trim().toLowerCase();

/* Normalize client IP: strip brackets, IPv4-mapped IPv6 prefix, port;
 * otherwise the same address would have several keys and locks would be
 * bypassable. */
function normIp(clientIp: unknown): string {
  const ip = String(clientIp || '').trim()
    .replace(/^\[|\]$/g, '')
    .replace(/^::ffff:/, '')
    .replace(/:\d+$/, '');
  return /^[0-9a-f:.]{1,45}$/i.test(ip) ? ip : '';
}

function loginKeys(email: unknown, clientIp?: unknown): string[] {
  const keys = ['login:mail:' + normMail(email)];
  const ip = normIp(clientIp);
  if (ip) keys.push('login:ip:' + ip);
  return keys;
}

function lockedError(retryAfterMs: number): HttpError {
  const min = Math.max(1, Math.ceil(retryAfterMs / 60000));
  const e = httpError(429, `Zu viele Fehlversuche - gesperrt. Bitte in ${min} Minute(n) erneut versuchen.`);
  e.retryAfterMs = retryAfterMs;
  return e;
}

/* ---------- scrypt ---------- */

function hashPassword(password: string, salt?: string): { hash: string; salt: string } {
  const s = salt || crypto.randomBytes(16).toString('hex');
  const h = crypto.scryptSync(password, s, 64, { N: 16384, r: 8, p: 1 }).toString('hex');
  return { hash: h, salt: s };
}

function verifyPassword(password: string, hash: string, salt: string): boolean {
  const { hash: h } = hashPassword(password, salt);
  // timingSafeEqual needs equal-length buffers - compare lengths first
  const a = Buffer.from(h, 'hex');
  const b = Buffer.from(hash, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

const tokenHash = (t: string): string => crypto.createHash('sha256').update(String(t)).digest('hex');

/* ---------- validation ---------- */

export interface ValidCredentials { email: string; password: string }

export function validateCredentials(email: unknown, password: unknown): ValidCredentials {
  const e = String(email || '').trim().toLowerCase();
  const p = String(password || '');
  if (!e || !p) throw httpError(400, 'E-Mail und Passwort erforderlich.');
  // same upper bound as the client; validation must not depend on client side
  if (p.length < 8) throw httpError(400, 'Passwort muss mindestens 8 Zeichen haben.');
  if (p.length > 512) throw httpError(400, 'Passwort ist zu lang.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw httpError(400, 'Ungültige E-Mail-Adresse.');
  return { email: e, password: p };
}

/* ---------- users ---------- */

export interface PublicUser { id: string; email: string; name: string }

export function createUser(email: unknown, password: unknown, name?: unknown, clientIp?: unknown): PublicUser {
  const ip = normIp(clientIp);
  // BEFORE hashing: an attempt costs one scrypt anyway; checking afterwards
  // would protect exactly the tool you meant to take away.
  const regKey = ip ? 'register:ip:' + ip : '';
  if (regKey) {
    const s = registerLimiter.check(regKey);
    if (s.blocked) throw lockedError(s.retryAfterMs);
  }
  // counting happens regardless of outcome - try/finally, else invalid
  // registrations could drive unlimited scrypt work
  try {
    const a = authDb();
    const { email: e, password: p } = validateCredentials(email, password);
    const exists = a.prepare('SELECT id FROM users WHERE email = ?').get(e);
    if (exists) throw httpError(409, 'Diese E-Mail-Adresse ist bereits registriert.');
    const { hash, salt } = hashPassword(p);
    const id = 'u_' + crypto.randomBytes(12).toString('hex');
    a.prepare('INSERT INTO users (id, email, name, pass_hash, pass_salt, created_at) VALUES (?,?,?,?,?,?)')
      .run(id, e, String(name || '').slice(0, 128), hash, salt, Date.now());
    return getUser(id)!;
  } finally {
    if (regKey) registerLimiter.fail(regKey);
  }
}

export function getUser(id: string): PublicUser | null {
  const row = authDb().prepare('SELECT id, email, name, created_at FROM users WHERE id = ?').get(id) as
    | { id: string; email: string; name: string; created_at: number }
    | undefined;
  return row ? { id: row.id, email: row.email, name: row.name } : null;
}

/* ---------- sessions ---------- */

export interface Session { token: string; user: PublicUser | null }

export function login(email: unknown, password: unknown, userAgent?: unknown, clientIp?: unknown): Session {
  const keys = loginKeys(email, clientIp);
  // lock check BEFORE scrypt and before the DB query - a locked attempt is cheap
  for (const key of keys) {
    const s = loginLimiter.check(key);
    if (s.blocked) throw lockedError(s.retryAfterMs);
  }

  const a = authDb();
  const row = a.prepare('SELECT * FROM users WHERE email = ?').get(normMail(email)) as
    | { id: string; pass_hash: string; pass_salt: string }
    | undefined;
  // compute a hash even for unknown addresses, so timing does not reveal existence
  const salt = row ? row.pass_salt : 'dummy-salt-for-constant-time';
  const ok = verifyPassword(String(password || ''), row ? row.pass_hash : hashPassword('x', salt).hash, salt);
  if (!row || !ok) {
    // both cases count on the same key; that is why there is no
    // "unknown email" special case - the lock itself would be the oracle
    for (const key of keys) loginLimiter.fail(key);
    throw httpError(401, 'E-Mail oder Passwort falsch.');
  }
  // success does not count as a failure and resets the counter
  for (const key of keys) loginLimiter.ok(key);
  return issue(row.id, userAgent);
}

export function issue(userId: string, userAgent?: unknown): Session {
  // purge expired sessions on creation too; resolve() only touches its own row
  purgeSessions();
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  authDb().prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at, user_agent) VALUES (?,?,?,?,?)')
    .run(tokenHash(token), userId, now, now + SESSION_DAYS * 86400000, String(userAgent || '').slice(0, 200));
  return { token, user: getUser(userId) };
}

/* Delete all expired sessions; returns how many were removed. */
export function purgeSessions(): number {
  const r = authDb().prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now());
  return Number(r.changes);
}

/* Cookie -> user. Removes expired sessions as it goes. */
export function resolve(token: unknown): PublicUser | null {
  if (!token) return null;
  const a = authDb();
  const now = Date.now();
  const row = a.prepare('SELECT * FROM sessions WHERE token_hash = ?').get(tokenHash(String(token))) as
    | { token_hash: string; user_id: string; expires_at: number }
    | undefined;
  if (!row) return null;
  if (row.expires_at <= now) {
    a.prepare('DELETE FROM sessions WHERE token_hash = ?').run(row.token_hash);
    return null;
  }
  return getUser(row.user_id);
}

export function logout(token: unknown): boolean {
  if (!token) return false;
  const r = authDb().prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash(String(token)));
  return Number(r.changes) > 0;
}

/* ---------- cookies ---------- */

export function parseCookies(header: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    try {
      out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
    }
  }
  return out;
}

export function cookieHeader(token: string, maxAgeSeconds: number): string {
  const bits = [
    `${COOKIE}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
  ];
  // Secure only when the request really came over TLS; otherwise local use breaks
  if (process.env.FW_FORCE_SECURE === '1' || process.env.FW_PUBLIC_URL) bits.push('Secure');
  return bits.join('; ');
}

export function clearCookie(): string {
  return cookieHeader('', 0);
}
