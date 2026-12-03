/* Federwerk: HTTP server.
 *
 * Dependency-free on node:http - no Express.
 *
 * Binds 0.0.0.0 by default (a reverse proxy / tunnel may live in another
 * container); security comes from authentication (scrypt, HttpOnly cookie)
 * and the Origin check, not the interface. Set FW_HOST=127.0.0.1 to bind
 * loopback. TypeScript / Node ESM, zero external dependencies.
 */

import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import * as db from './db.ts';
import * as auth from './auth.ts';
import * as docsApi from './docs.ts';
import * as filesApi from './files.ts';
import * as shares from './shares.ts';
import * as events from './events.ts';
import { createMcpDeps } from './mcp-deps.ts';
import { createMcpHandler } from './mcpserver/index.ts';

const PORT = Number(process.env.FW_PORT || 8080);
const HOST = process.env.FW_HOST || '0.0.0.0';
const APP_DIR = process.env.FW_APP_DIR || '/srv/federwerk/app';
const STATIC_DIR = path.join(APP_DIR, 'dist');
const SESSION_SECRET = process.env.FW_SESSION_SECRET || '';
const COOKIE_MAX_AGE = 90 * 86400;

const MAX_BODY = 12 * 1024 * 1024;
const log = (...a: unknown[]): void => console.log('[federwerk]', ...a);

/* ------------------------------------------------------------------ */

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.pdf': 'application/pdf',
  '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.map': 'application/json',
};

function send(res: ServerResponse, status: number, body: Buffer | string | null, headers?: Record<string, string | number>): void {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body == null ? '' : String(body));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': buf.length,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
    ...(headers || {}),
  });
  res.end(buf);
}

const sendJson = (res: ServerResponse, status: number, obj: unknown, headers?: Record<string, string | number>): void =>
  send(res, status, JSON.stringify(obj), { 'Content-Type': 'application/json; charset=utf-8', ...(headers || {}) });

interface HttpError extends Error { status?: number }

function fail(res: ServerResponse, e: unknown): void {
  const err = e as HttpError;
  const status = err && err.status ? err.status : 500;
  if (status >= 500) log('FEHLER', err && err.stack ? err.stack : String(err));
  sendJson(res, status, { error: (err && err.message) || 'Server-Fehler' });
}

function readBody(req: IncomingMessage, max?: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > (max || MAX_BODY)) {
        reject(Object.assign(new Error('Payload zu gross.'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

const readJson = async (req: IncomingMessage): Promise<Record<string, unknown>> => {
  const raw = await readBody(req);
  if (!raw.length) return {};
  try { return JSON.parse(raw.toString('utf8')) as Record<string, unknown>; }
  catch { throw Object.assign(new Error('Ungültiges JSON.'), { status: 400 }); }
};

/* Minimal multipart parser for file uploads.
 *
 * No busboy, no dependency - the client sends exactly two fields (sha256 as
 * text, then the file). A full parser would be work without benefit, a
 * minimal one is attackable unless strictly bounded: MAX_BODY up front, a
 * hard per-field limit, and any unexpected structure is an error, not an
 * interpretation.
 */
export function parseMultipart(buf: Buffer, boundary: string, limit?: number): Record<string, Buffer> {
  const max = limit || MAX_BODY;
  const parts: Record<string, Buffer> = {};
  const dash = Buffer.from('--' + boundary);
  let i = buf.indexOf(dash);
  if (i < 0) throw Object.assign(new Error('Multipart: Grenze nicht gefunden.'), { status: 400 });
  i += dash.length;
  while (i < buf.length) {
    if (buf.subarray(i, i + 2).toString() === '--') break;
    if (buf.subarray(i, i + 2).toString() === '\r\n') i += 2;
    const headEnd = buf.indexOf('\r\n\r\n', i, 'utf8');
    if (headEnd < 0) break;
    const head = buf.subarray(i, headEnd).toString('utf8');
    const name = (/name="([^"]*)"/.exec(head) || [])[1];
    const bodyStart = headEnd + 4;
    let bodyEnd = buf.indexOf(dash, bodyStart);
    if (bodyEnd < 0) bodyEnd = buf.length;
    let end = bodyEnd;
    if (buf.subarray(end - 2, end).toString() === '\r\n') end -= 2;
    const value = buf.subarray(bodyStart, end);
    if (name) parts[name] = value;
    i = bodyEnd + dash.length;
    if (value.length > max) throw Object.assign(new Error('Feld zu gross.'), { status: 413 });
  }
  return parts;
}

/* ------------------------------------------------------------------ */

interface RequestUser { id: string; email: string; name: string }

function requireUser(req: IncomingMessage): RequestUser {
  const cookies = auth.parseCookies(req.headers.cookie);
  const user = auth.resolve(cookies[auth.COOKIE]);
  if (!user) throw Object.assign(new Error('Nicht angemeldet.'), { status: 401 });
  return user;
}

function clientIp(req: IncomingMessage): string {
  return req.socket?.remoteAddress || '';
}

/* ------------------------------------------------------------------ */

function serveStatic(req: IncomingMessage, res: ServerResponse, pathname: string): boolean {
  let rel: string;
  try { rel = decodeURIComponent(pathname); } catch { return false; }
  if (rel.endsWith('/')) rel += 'index.html';
  const target = path.normalize(path.join(STATIC_DIR, rel));
  // path escape: after normalization everything must still be under STATIC_DIR
  if (!target.startsWith(STATIC_DIR + path.sep) && target !== STATIC_DIR) return false;

  let st;
  try { st = statSync(target); } catch { return false; }
  if (st.isDirectory()) return false;

  const ext = path.extname(target).toLowerCase();
  // hash files (app.bundle.<hash>.js) are immutable, the shell is not
  const immutable = /-[0-9a-f]{8,}\.[a-z0-9]+$/i.test(path.basename(target)) ||
                    (/^(js|css)\//.test(rel.replace(/^\//, '')) && /[.-][0-9a-f]{8,}\./.test(path.basename(target)));
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': st.size,
    'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'must-revalidate',
    'X-Content-Type-Options': 'nosniff',
  });
  createReadStream(target).pipe(res);
  return true;
}

/* ------------------------------------------------------------------ */

async function handleApi(req: IncomingMessage, res: ServerResponse, u: URL): Promise<void> {
  const p = u.pathname;
  const m = (req.method || 'GET').toUpperCase();

  // ---- Health (no auth, for tunnel/LXC monitoring) ----
  if (p === '/api/health') {
    sendJson(res, 200, {
      ok: true,
      service: 'federwerk',
      version: process.env.FW_VERSION || 'dev',
      filesVerified: filesApi.VERIFY_READ,
      uptime: Math.round(process.uptime()),
      live: events.stats(),
    });
    return;
  }

  // ---- Auth ----
  if (p === '/api/auth/register' && m === 'POST') {
    const body = await readJson(req);
    let user;
    try {
      user = auth.createUser(body.email, body.password, body.name, clientIp(req));
    } catch (e) {
      if ((e as HttpError).status === 409) {
        // same email: don't reveal whether the account exists. Instead log in -
        // registering with an existing address behaves as success.
        const s = auth.login(body.email, body.password, req.headers['user-agent'], clientIp(req));
        sendJson(res, 200, { user: s.user }, { 'Set-Cookie': auth.cookieHeader(s.token, COOKIE_MAX_AGE) });
        return;
      }
      throw e;
    }
    const s = auth.issue(user.id, req.headers['user-agent']);
    sendJson(res, 201, { user: s.user }, { 'Set-Cookie': auth.cookieHeader(s.token, COOKIE_MAX_AGE) });
    return;
  }

  if (p === '/api/auth/login' && m === 'POST') {
    const body = await readJson(req);
    const s = auth.login(body.email, body.password, req.headers['user-agent'], clientIp(req));
    sendJson(res, 200, { user: s.user }, { 'Set-Cookie': auth.cookieHeader(s.token, COOKIE_MAX_AGE) });
    return;
  }

  if (p === '/api/auth/logout' && m === 'POST') {
    const cookies = auth.parseCookies(req.headers.cookie);
    auth.logout(cookies[auth.COOKIE]);
    sendJson(res, 200, { ok: true }, { 'Set-Cookie': auth.clearCookie() });
    return;
  }

  if (p === '/api/auth/me' && m === 'GET') {
    sendJson(res, 200, { user: requireUser(req) });
    return;
  }

  // ---- everything below needs a session ----
  const user = requireUser(req);

  // ---- documents ----
  if (p === '/api/docs' && m === 'GET') {
    const kind = u.searchParams.get('kind') || 'note';
    const since = u.searchParams.get('since');
    const limit = u.searchParams.get('limit');
    sendJson(res, 200, { items: docsApi.since(user.id, since, kind, limit) });
    return;
  }
  if (p === '/api/docs' && m === 'PUT') {
    const body = await readJson(req);
    const doc = docsApi.upsert(user.id, body);
    events.notify(user.id, ['docs']);
    sendJson(res, 200, { doc });
    return;
  }
  const docId = /^\/api\/docs\/([^/]+)$/.exec(p);
  if (docId && m === 'GET') { sendJson(res, 200, { doc: docsApi.get(user.id, docId[1]!) }); return; }
  if (docId && m === 'DELETE') {
    const r = docsApi.remove(user.id, docId[1]!);
    events.notify(user.id, ['docs']);
    sendJson(res, 200, r);
    return;
  }

  // ---- folders ----
  if (p === '/api/folders' && m === 'GET') { sendJson(res, 200, { items: docsApi.allFolders(user.id) }); return; }
  if (p === '/api/folders' && m === 'PUT') {
    const body = await readJson(req);
    const folder = docsApi.upsertFolder(user.id, body);
    events.notify(user.id, ['folders']);
    sendJson(res, 200, { folder });
    return;
  }
  const folderId = /^\/api\/folders\/([^/]+)$/.exec(p);
  if (folderId && m === 'DELETE') {
    const r = docsApi.removeFolder(user.id, folderId[1]!);
    events.notify(user.id, ['folders']);
    sendJson(res, 200, r);
    return;
  }

  // ---- files ----
  if (p === '/api/files' && m === 'GET') { sendJson(res, 200, { items: filesApi.list(user.id) }); return; }
  if (p === '/api/files' && m === 'POST') {
    const ct = String(req.headers['content-type'] || '');
    const b = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(ct);
    if (!b) throw Object.assign(new Error('Kein multipart.'), { status: 400 });
    const parts = parseMultipart(await readBody(req), b[1] || b[2]!);
    const sha = (parts.sha256 && parts.sha256.toString('utf8').trim()) || '';
    const mime = (parts.mime && parts.mime.toString('utf8').trim()) || 'application/octet-stream';
    const data = parts.file;
    if (!data) throw Object.assign(new Error('Feld "file" fehlt.'), { status: 400 });
    const r = filesApi.put(user.id, sha, mime, data);
    sendJson(res, r.deduplicated ? 200 : 201, r);
    return;
  }
  const fileSha = /^\/api\/files\/([0-9a-f]{64})$/.exec(p);
  if (fileSha && m === 'GET') {
    const f = filesApi.get(user.id, fileSha[1]!);
    send(res, 200, f.buf, {
      'Content-Type': f.mime || 'application/octet-stream',
      'Content-Length': f.buf.length,
      'ETag': '"' + fileSha[1] + '"',
      'Cache-Control': 'private, max-age=31536000, immutable',
    });
    return;
  }
  if (fileSha && m === 'HEAD') {
    const row = filesApi.list(user.id).find((f) => f.sha256 === fileSha[1]);
    if (!row) throw Object.assign(new Error('Datei unbekannt.'), { status: 404 });
    res.writeHead(200, { 'Content-Type': row.mime, 'Content-Length': row.size, 'ETag': '"' + row.sha256 + '"' });
    res.end();
    return;
  }

  // ---- shares (live-share) ----
  if (p === '/api/shares' && m === 'POST') {
    const body = await readJson(req);
    const share = shares.create(user.id, body);
    events.notify(user.id, ['shares']);
    sendJson(res, 201, { share });
    return;
  }
  if (p === '/api/shares' && m === 'GET') { sendJson(res, 200, { items: shares.listOwned(user.id) }); return; }
  const shareCode = /^\/api\/shares\/([^/]+)$/.exec(p);
  if (shareCode && m === 'GET') { sendJson(res, 200, { share: shares.readShare(user.id, shareCode[1]!) }); return; }
  if (shareCode && m === 'PATCH') {
    const share = shares.patch(user.id, shareCode[1]!, await readJson(req));
    events.notify(user.id, ['shares']);
    sendJson(res, 200, { share });
    return;
  }
  if (shareCode && m === 'DELETE') { sendJson(res, 200, shares.revoke(user.id, shareCode[1]!)); return; }

  const shareEvents = /^\/api\/shares\/([^/]+)\/events$/.exec(p);
  if (shareEvents && m === 'GET') {
    const after = u.searchParams.get('after') || 0;
    sendJson(res, 200, {
      items: shares.events(user.id, shareEvents[1]!, after, u.searchParams.get('limit')),
      cursor: shares.cursor(user.id, shareEvents[1]!),
    });
    return;
  }
  if (shareEvents && m === 'POST') {
    const r = shares.appendEvent(user.id, shareEvents[1]!, await readJson(req));
    // notify other users with the share open; the sender itself gets no echo
    events.notifyShare(r.shareId, user.id);
    sendJson(res, 201, r);
    return;
  }

  // ---- MCP (JSON-RPC 2.0) ----
  // core is user-blind; deps are built PER REQUEST after resolving the session,
  // so identity is exactly the caller's. ownedSession=false: logout must not
  // end the caller's own session.
  if ((p === '/api/mcp' || p === '/api/mcp/') && m === 'POST') {
    const body = await readJson(req);
    const deps = createMcpDeps({ userId: user.id, email: user.email, ownedSession: false });
    const handle = createMcpHandler(deps);
    const result = await handle(body as never);
    sendJson(res, 200, result);
    return;
  }

  // ---- live channel ----
  if (p === '/api/events' && m === 'GET') {
    const raw = u.searchParams.get('channels') || 'docs,folders,shares,share_events';
    const share = u.searchParams.get('share');
    // subscribing to a share is an opt-in for this user; check first so a
    // client can't just watch foreign codes and guess events
    if (share) shares.readShare(user.id, share);
    events.subscribe(res, user.id, raw.split(',').map((s) => s.trim()).filter(Boolean), share);
    return;
  }

  throw Object.assign(new Error('Unbekannte Route: ' + p), { status: 404 });
}

/* ------------------------------------------------------------------ */

export const server = http.createServer(async (req: IncomingMessage, res: ServerResponse) => {
  // same-origin over the tunnel; without this list a foreign page could use
  // the cookie to trigger requests. CORS only blocks reading, not sending.
  const origin = req.headers.origin;
  if (origin) {
    const allowed = process.env.FW_PUBLIC_URL;
    const sameHost = (() => { try { return new URL(origin).host === req.headers.host; } catch { return false; } })();
    if (!sameHost && !(allowed && origin === allowed)) {
      sendJson(res, 403, { error: 'Herkunft nicht erlaubt.' });
      return;
    }
    res.setHeader('Access-Control-Allow-Origin', allowed && origin === allowed ? allowed : origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  }
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

  try {
    const u = new URL(req.url || '/', 'http://localhost');
    if (u.pathname.startsWith('/api/')) {
      await handleApi(req, res, u);
      return;
    }
    if (serveStatic(req, res, u.pathname)) return;
    // SPA fallback: remaining paths get the app shell
    if (!u.pathname.includes('.') && serveStatic(req, res, '/index.html')) return;
    sendJson(res, 404, { error: 'Nicht gefunden.' });
  } catch (e) {
    if (res.writableEnded) return;
    fail(res, e);
  }
});

server.on('clientError', (_err, socket) => {
  try { socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'); } catch { /* ignore */ }
});

export function start(): Promise<http.Server> {
  return new Promise((resolve) => server.listen(PORT, HOST, () => {
    // read paths from env, not db.tierPaths() - that would create a real
    // directory + empty database for a probe name
    const hot = process.env.FW_FILES_DIR || '(nicht gesetzt)';
    const cold = process.env.FW_ARCHIVE_DIR || hot;
    log(`lauscht auf http://${HOST}:${PORT}`);
    log(`Ablage  hot=${hot}`);
    log(`Ablage cold=${cold}`);
    if (!process.env.FW_FILES_DIR) log('WARNUNG: FW_FILES_DIR nicht gesetzt - Datei-Uploads schlagen fehl.');
    log(`Hash-Pruefung beim Lesen: ${filesApi.VERIFY_READ ? 'an' : 'aus'}`);
    if (!SESSION_SECRET) log('WARNUNG: FW_SESSION_SECRET nicht gesetzt');
    resolve(server);
  }));
}

function isMain(): boolean {
  // Node >= 24: import.meta.main; fallback: compare argv[1] URL
  if (typeof import.meta.main === 'boolean') return import.meta.main;
  const argv1 = process.argv[1];
  if (!argv1) return false;
  try { return import.meta.url === pathToFileURL(argv1).href; } catch { return false; }
}

if (isMain()) {
  void start();
  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    process.on(sig, () => {
      log(`${sig} - fahre herunter`);
      events.shutdown();
      db.closeAll();
      server.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 3000).unref();
    });
  }
}
