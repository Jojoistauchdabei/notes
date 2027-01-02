'use strict';
/* Federwerk: HTTP-Server.
 *
 * Direkt auf node:http - kein Express. TLS und Zugriffslogs gehoeren zum
 * Reverse-Proxy (Cloudflare-Tunnel) davor, der Prozess selbst muss davon
 * nichts wissen. Zur Bind-Adresse siehe HOST.
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WorkOS } = require('@workos-inc/node');
const { Readable, pipeline } = require('stream');

const db = require('./db.js');
const auth = require('./auth.js');
const docsApi = require('./docs.js');
const filesApi = require('./files.js');
const shares = require('./shares.js');
const guestShares = require('./guest-shares.js');
const sharedOffice = require('./shared-office.js');
const events = require('./events.js');
const createMcpDeps = require('./mcp.js');
const mcpAnalytics = require('./mcp-analytics.js');
const llmAnalytics = require('./llm-analytics.js');
const { posthogLog } = require('./posthog-logs.js');

const PORT = Number(process.env.FW_PORT || 8080);
// 0.0.0.0 statt 127.0.0.1: Der Cloudflare-Tunnel laeuft in einem ANDEREN
// LXC und erreicht Loopback nicht. Bindung auf das Loopback-Interface waere
// dann eine unsichtbare Firewall - der Dienst waere gesund, aber von aussen
// nicht erreichbar, und das faellt erst beim Tunnel-Ausfall auf.
//
// Die Absicherung liegt bei der Authentifizierung (scrypt, HttpOnly-Cookie)
// und beim Origin-Check weiter unten, nicht beim Interface. Wer das nicht
// will, setzt FW_HOST=127.0.0.1 und betreibt den Tunnel im selben Container.
const HOST = process.env.FW_HOST || '0.0.0.0';
const APP_DIR = process.env.FW_APP_DIR || '/srv/federwerk/app';
const STATIC_DIR = path.join(APP_DIR, 'dist');
const SESSION_SECRET = process.env.FW_SESSION_SECRET || '';

const MAX_BODY = 64 * 1024 * 1024;
const workosStates = new Map();
const log = (...a) => console.log('[federwerk]', ...a);

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.pdf': 'application/pdf',
  '.wasm': 'application/wasm', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.map': 'application/json',
  '.dic': 'text/plain; charset=utf-8', '.aff': 'text/plain; charset=utf-8',
};

function send(res, status, body, headers) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body == null ? '' : String(body));
  res.writeHead(status, Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': buf.length,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
  }, headers || {}));
  res.end(buf);
}

const sendJson = (res, status, obj, headers) => send(res, status, JSON.stringify(obj), headers);

/* Kopfzeilen vertragen nur Latin-1: der volle Name steht nach RFC 6266 in
 * filename*, filename ist der ASCII-Ersatz fuer alte Clients. */
function contentDisposition(type, name) {
  const ascii = name.replace(/[^\x20-\x7e]|["\\%]/g, '_');
  const encoded = encodeURIComponent(name.toWellFormed()).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

function fail(req, res, e) {
  const status = e && e.status ? e.status : 500;
  // Ausfall des Schulservers (Markierung aus iserv.js): eine Zeile ohne Query.
  if (e && e.expected === true) log('AUSFALL', status, req.method, req.url.split('?')[0], e.message, `[${e.upstream}]`);
  else if (status >= 500) log('FEHLER', e && e.stack ? e.stack : String(e));
  // Ohne Pfad und Fehlertext: beide koennen Freigabecodes oder Nutzerdaten tragen.
  if (status >= 500) {
    posthogLog('error', 'api request failed', {
      http_status: status,
      http_method: req.method,
      api_area: (/^\/api\/([a-z-]{1,30})(?=[/?]|$)/.exec(req.url) || [])[1],
      expected_outage: Boolean(e && e.expected === true),
    });
  }
  return sendJson(res, status, { error: (e && e.message) || 'Server-Fehler' });
}

/* Der Rumpf darf beliebig langsam eintreffen (requestTimeout = 0). Wurde die
 * Anfrage vorher mit requireUser() zugelassen, gilt das deshalb erst nach
 * erneuter Pruefung: die Sitzung kann inzwischen beendet sein. */
async function readBody(req, max) {
  const raw = await collectBody(req, max);
  if (req.user && requireUser(req).id !== req.user.id) throw Object.assign(new Error('Nicht angemeldet.'), { status: 401 });
  return raw;
}

function collectBody(req, max) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > (max || MAX_BODY)) { reject(Object.assign(new Error('Payload zu gross.'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

const readJson = async (req, max) => {
  const raw = await readBody(req, max);
  if (!raw.length) return {};
  try { return JSON.parse(raw.toString('utf8')); }
  catch { throw Object.assign(new Error('Ungültiges JSON.'), { status: 400 }); }
};

/* KI-Chat: Nachrichtenliste aus dem Request pruefen.
 *
 * Bewusst streng und klein: Rollen nur user/assistant/system, Inhalt als
 * Text begrenzt, die letzten 24 Nachrichten. Alles andere wird nicht
 * "gedeutet", sondern abgelehnt bzw. abgeschnitten - der Chat geht an ein
 * Modell, das keine Dateien oder Sonderfelder braucht.
 */
/* Bilder kommen als Sammelbilder aus js/chat-attachments.js (40 Seiten je
 * Bild). Nur eingebettete Rasterbilder: eine URL wuerde das KI-Backend zum
 * Abruf fremder Adressen bringen. */
const MAX_AI_IMAGES = 8;
const MAX_AI_IMAGE_CHARS = 4 * 1024 * 1024;
function aiImages(raw) {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw Object.assign(new Error('Ungültige Bilder.'), { status: 400 });
  for (const url of raw) {
    if (typeof url !== 'string' || !/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(url)) {
      throw Object.assign(new Error('Ungültiges Bildformat.'), { status: 400 });
    }
    if (url.length > MAX_AI_IMAGE_CHARS) throw Object.assign(new Error('Bild ist zu groß.'), { status: 413 });
  }
  return raw;
}

function aiMessages(body) {
  const raw = Array.isArray(body && body.messages) ? body.messages : [];
  const out = [];
  for (const m of raw.slice(-24)) {
    const role = m && m.role === 'assistant' ? 'assistant' : m && m.role === 'system' ? 'system' : 'user';
    const content = String((m && m.content) || '').slice(0, 16000);
    const images = role === 'user' ? aiImages(m && m.images) : [];
    if (content.trim() || images.length) out.push(images.length ? { role, content, images } : { role, content });
  }
  if (out.reduce((n, m) => n + (m.images ? m.images.length : 0), 0) > MAX_AI_IMAGES) {
    throw Object.assign(new Error('Zu viele Bilder in einer Anfrage.'), { status: 413 });
  }
  if (!out.length) throw Object.assign(new Error('messages fehlt.'), { status: 400 });
  return out;
}

/* Multipart-Parser fuer Datei-Uploads.
 *
 * Kein Busboy, keine Abhaengigkeit - der Client schickt genau zwei Felder
 * (sha256 als Text, dann die Datei). Ein voller Parser waere hier Arbeit
 * ohne Nutzen, ein minimaler dafuer angreifbar, wenn man ihn nicht streng
 * begrenzt: deshalb MAX_BODY im Vorfeld, und jede unerwartete Struktur ist
 * ein Fehler statt einer Deutung.
 */
function parseMultipart(buf, boundary) {
  const parts = {};
  const dash = Buffer.from('--' + boundary);
  let i = buf.indexOf(dash);
  if (i < 0) throw Object.assign(new Error('Multipart: Grenze nicht gefunden.'), { status: 400 });
  i += dash.length;
  while (i < buf.length) {
    if (buf.slice(i, i + 2).toString() === '--') break;
    if (buf.slice(i, i + 2).toString() === '\r\n') i += 2;
    const headEnd = buf.indexOf('\r\n\r\n', i, 'utf8');
    if (headEnd < 0) break;
    const head = buf.slice(i, headEnd).toString('utf8');
    const name = (/name="([^"]*)"/.exec(head) || [])[1];
    const bodyStart = headEnd + 4;
    let bodyEnd = buf.indexOf(dash, bodyStart);
    if (bodyEnd < 0) bodyEnd = buf.length;
    let end = bodyEnd;
    if (buf.slice(end - 2, end).toString() === '\r\n') end -= 2;
    const value = buf.slice(bodyStart, end);
    if (name) parts[name] = value;
    i = bodyEnd + dash.length;
  }
  return parts;
}

const sessionOf = (req) => auth.parseCookies(req.headers.cookie)[auth.COOKIE];

function requireUser(req) {
  const user = auth.resolve(sessionOf(req));
  if (!user) throw Object.assign(new Error('Nicht angemeldet.'), { status: 401 });
  const expected = req.headers['x-federwerk-account'];
  if (expected !== undefined && expected !== user.id) {
    throw Object.assign(new Error('Konto gewechselt.'), { status: 409 });
  }
  req.user ??= user;
  return user;
}

const guestFrom = (req) => guestShares.resolve(req.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1]);

function requireJson(req) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) {
    throw Object.assign(new Error('JSON erforderlich.'), { status: 415 });
  }
}

// Groessere Dateien gehen ohne ETag raus: der erste Abruf wartet auf den Hash.
const ETAG_MAX_BYTES = 64 * 1024 * 1024;
const etags = new Map(); // Pfad -> { key, tag: Promise<string|null> }

// ctime und inode gehoeren zum Schluessel: tar und rsync koennen die mtime
// erhalten, dann saehe neuer Inhalt gleicher Groesse wie der alte aus.
const statKey = (st) => [st.size, st.mtimeMs, st.ctimeMs, st.ino].join(':');

async function hashFile(fh, key) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fh.createReadStream({ start: 0, autoClose: false })) hash.update(chunk);
  // Waehrend des Lesens geaendert: dieser Hash beschreibt keinen Stand.
  if (statKey(await fh.stat()) !== key) return null;
  return `W/"${hash.digest('hex').slice(0, 32)}"`;
}

/* Inhalts-ETag, einmal je Dateistand berechnet; parallele Anfragen teilen
 * sich das Promise. Nicht aus der mtime, die ist nach jedem Build neu. */
function staticEtag(target, fh, st) {
  if (st.size > ETAG_MAX_BYTES) return null;
  const key = statKey(st);
  const known = etags.get(target);
  if (known && known.key === key) return known.tag;
  const entry = { key, tag: hashFile(fh, key).catch(() => null) };
  etags.set(target, entry);
  entry.tag.then((tag) => {
    // Eben erst geschrieben: ein weiterer Schreibvorgang koennte denselben
    // Zeitstempel tragen, also diesen Hash nicht behalten.
    if ((!tag || Date.now() - st.ctimeMs < 1000) && etags.get(target) === entry) etags.delete(target);
  });
  return entry.tag;
}

function etagMatches(header, tag) {
  if (!header || !tag) return false;
  return header.split(',').some((t) => t.trim() === '*' || t.trim().replace(/^W\//, '') === tag.slice(2));
}

async function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel.endsWith('/')) rel += 'index.html';
  const target = path.normalize(path.join(STATIC_DIR, rel));
  // Pfad-Ausbruch: alles, was nach Normalisierung nicht mehr unter
  // STATIC_DIR liegt, ist kein Treffer. path.join allein reicht da nicht.
  if (!target.startsWith(STATIC_DIR + path.sep) && target !== STATIC_DIR) return false;

  // Hash und Antwort lesen denselben Deskriptor: ein Deploy dazwischen kann
  // so keinen alten ETag mit neuem Inhalt verbinden.
  let fh, st;
  try {
    if (!fs.statSync(target).isFile()) return false;
    fh = await fs.promises.open(target);
    st = await fh.stat();
  } catch { if (fh) await fh.close(); return false; }
  const etag = await staticEtag(target, fh, st);
  // Verbindung waehrend des Wartens abgebrochen: in eine geschlossene Antwort
  // laesst sich nichts mehr leiten, pipeline wuerfe hier.
  if (res.destroyed) { await fh.close(); return true; }

  const ext = path.extname(target).toLowerCase();
  // Hash-Dateien (app.bundle.<hash>.js) sind unveraenderlich, die Shell nicht.
  // Falsch eingeteilt heisst hier: alte App haengt ewig im Cache.
  const immutable = /-[0-9a-f]{8,}\.[a-z0-9]+$/i.test(path.basename(target)) ||
                    /^(js|css)\//.test(rel.replace(/^\//, '')) && /[.-][0-9a-f]{8,}\./.test(path.basename(target));
  // Bewusst kein Last-Modified: ohne max-age raten Browser daraus eine
  // Frische-Dauer und bleiben auf der alten App haengen.
  const headers = {
    'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'must-revalidate',
    'X-Content-Type-Options': 'nosniff',
  };
  if (etag) headers.ETag = etag;
  if ((req.method === 'GET' || req.method === 'HEAD') && etagMatches(req.headers['if-none-match'], etag)) {
    await fh.close();
    res.writeHead(304, headers);
    res.end();
    return true;
  }
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': st.size,
    ...headers,
  });
  // pipeline statt pipe: schliesst den Deskriptor auch bei Verbindungsabbruch.
  pipeline(fh.createReadStream({ start: 0 }), res, () => {});
  return true;
}

async function handleApi(req, res, u) {
  const p = u.pathname;
  const m = req.method.toUpperCase();

  // ---- Health (ohne Auth, fuer Tunnel-/LXC-Ueberwachung) ----
  if (p === '/api/health') {
    return sendJson(res, 200, {
      ok: true,
      service: 'federwerk',
      version: process.env.FW_VERSION || 'dev',
      filesVerified: filesApi.VERIFY_READ,
      uptime: Math.round(process.uptime()),
      live: events.stats(),
    });
  }

  // ---- Auth ----
  if (p === '/api/auth/register' && m === 'POST') {
    const body = await readJson(req);
    let user;
    try {
      user = auth.createUser(body.email, body.password, body.name);
    } catch (e) {
      if (e.status === 409) {
        // Gleiche E-Mail: nicht verraten, ob das Konto existiert. Statt
        // Fehler wird angemeldet - das entspricht dem Verhalten, das der
        // Client ohnehin erwartet (Registrieren meldet Erfolg).
        const s = auth.login(body.email, body.password, req.headers['user-agent']);
        return sendJson(res, 200, { user: s.user }, { 'Set-Cookie': auth.cookieHeader(s.token, 90 * 86400) });
      }
      throw e;
    }
    const s = auth.issue(user.id, req.headers['user-agent']);
    return sendJson(res, 201, { user: s.user }, { 'Set-Cookie': auth.cookieHeader(s.token, 90 * 86400) });
  }

  if (p === '/api/auth/login' && m === 'POST') {
    const body = await readJson(req);
    const s = auth.login(body.email, body.password, req.headers['user-agent']);
    return sendJson(res, 200, { user: s.user }, { 'Set-Cookie': auth.cookieHeader(s.token, 90 * 86400) });
  }

  if ((m === 'GET' && (p === '/api/auth/workos/login' || p === '/api/auth/workos/callback')) ||
      (m === 'POST' && p === '/api/auth/workos/confirm')) {
    const clientId = process.env.WORKOS_CLIENT_ID;
    const origin = (process.env.FW_PUBLIC_URL || '').replace(/\/$/, '');
    // The public origin is configured at the trusted TLS terminator. Host,
    // forwarded headers and request parameters must never select a redirect.
    if (!clientId || !process.env.WORKOS_API_KEY || !URL.canParse(origin) ||
        new URL(origin).protocol !== 'https:' || new URL(origin).origin !== origin)
      return sendJson(res, 503, {error:'WorkOS ist nicht konfiguriert.'});
    // X-Forwarded-Proto sagt hier nichts aus: hinter dem Tunnel meldet der
    // interne Proxy "http". Ueber echtes HTTP scheitert die Anmeldung trotzdem,
    // weil der Browser das Secure-Cookie mit dem Nachweis nicht annimmt.
    if (req.headers.host !== new URL(origin).host ||
        (req.headers.origin !== undefined && req.headers.origin !== origin))
      return sendJson(res, 403, {error:'Herkunft nicht erlaubt.'});

    const redirectUri = origin + '/api/auth/workos/callback';
    const cookies = auth.parseCookies(req.headers.cookie);
    const token = cookies[auth.COOKIE];
    const account = auth.resolve(token);
    const digest = value => crypto.createHash('sha256').update(value).digest('base64url');
    const binding = digest(token || '');
    const stateCookie = 'fw_workos_state=';
    const attributes = '; Path=/api/auth/workos; HttpOnly; Secure; SameSite=Lax; Max-Age=';
    const headers = { 'Cache-Control':'no-store', 'Referrer-Policy':'no-referrer' };
    const provider = new WorkOS(process.env.WORKOS_API_KEY, {clientId}).userManagement;
    const ticketCookie = 'fw_workos_new=';
    // Die Anmeldung allein legt kein Konto an, das tut erst die Zustimmung.
    if (p === '/api/auth/workos/confirm') {
      requireJson(req);
      const body = await readJson(req, 1024);
      if (body?.consent !== true) return sendJson(res, 400, {error:'Zustimmung erforderlich.'});
      const key = 'new:' + (cookies.fw_workos_new || '');
      const fresh = workosStates.get(key);
      if (!fresh || fresh.until <= Date.now() || fresh.binding !== binding)
        return sendJson(res, 400, {error:'Anmeldung abgelaufen. Bitte erneut anmelden.'});
      workosStates.delete(key);
      const user = auth.createFederatedUser(fresh.email, fresh.name);
      const session = auth.issue(user.id, req.headers['user-agent']);
      auth.linkWorkos(session.token, fresh.accessToken);
      return sendJson(res, 200, {user:session.user},
        {'Set-Cookie':[auth.cookieHeader(session.token, 90 * 86400), ticketCookie + attributes + '0']});
    }
    if (p === '/api/auth/workos/login') {
      if (u.search) return sendJson(res, 400, {error:'Ungültiger Anmeldepfad.'});
      const state = crypto.randomBytes(32).toString('base64url');
      const proof = crypto.randomBytes(32).toString('base64url');
      const codeVerifier = crypto.randomBytes(32).toString('base64url');
      const url = provider.getAuthorizationUrl({provider:'authkit', prompt:'login', clientId, redirectUri, state,
        codeChallenge:digest(codeVerifier), codeChallengeMethod:'S256'});
      for (const [key, value] of workosStates) if (value.until <= Date.now()) workosStates.delete(key);
      workosStates.set(state, {until:Date.now()+300000, redirectUri, clientId, codeVerifier,
        proof, binding, owner:account?.id});
      res.writeHead(302, {...headers, Location:url, 'Set-Cookie':stateCookie + proof + attributes + '300'});
      return res.end();
    }

    const state = u.searchParams.get('state');
    const pending = workosStates.get(state);
    if (!pending || pending.until <= Date.now() || pending.redirectUri !== redirectUri ||
        pending.clientId !== clientId || pending.proof !== cookies.fw_workos_state ||
        u.searchParams.getAll('state').length !== 1)
      return sendJson(res, 400, {error:'WorkOS-Anmeldung abgelaufen. Bitte erneut anmelden.'}, headers);
    // Consume before any await, including failed exchanges and cancellation.
    workosStates.delete(state);
    const clearState = stateCookie + attributes + '0';
    const reject = (status, error) => sendJson(res, status, {error}, {...headers, 'Set-Cookie':clearState});
    if (pending.binding !== binding || pending.owner !== account?.id)
      return reject(409, 'Konto gewechselt.');
    if (u.searchParams.has('error')) return reject(401, 'WorkOS-Anmeldung wurde abgebrochen.');
    const code = u.searchParams.get('code');
    if (!code || u.searchParams.getAll('code').length !== 1)
      return reject(400, 'Ungültiger Anmeldecode.');
    let result;
    try {
      result = await provider.authenticateWithCode({code, clientId, codeVerifier:pending.codeVerifier,
        userAgent:req.headers['user-agent'], ipAddress:req.socket.remoteAddress});
    } catch {
      return reject(502, 'WorkOS-Anmeldung konnte nicht abgeschlossen werden.');
    }
    if (!result.user?.email || result.user.emailVerified !== true)
      return reject(403, 'WorkOS hat kein bestätigtes Nutzerkonto geliefert.');
    if (account && (auth.resolve(token)?.id !== account.id || auth.getUserByEmail(result.user.email)?.id !== account.id))
      return reject(409, 'Konto gewechselt.');
    const name = [result.user.firstName, result.user.lastName].filter(Boolean).join(' ') || result.user.email;
    if (!auth.getUserByEmail(result.user.email)) {
      const ticket = crypto.randomBytes(32).toString('base64url');
      workosStates.set('new:' + ticket, {until:Date.now()+900000, binding, email:result.user.email, name, accessToken:result.accessToken});
      res.writeHead(302, {...headers, Location:'/#konto-neu', 'Set-Cookie':[clearState, ticketCookie + ticket + attributes + '900']});
      return res.end();
    }
    // Auch fuer angemeldete Konten: nur dieser Weg bestaetigt die Adresse und
    // entwertet Zugaenge, die vor der Bestaetigung entstanden sind.
    const user = auth.createFederatedUser(result.user.email, name);
    const session = auth.issue(user.id, req.headers['user-agent']);
    auth.linkWorkos(session.token, result.accessToken);
    if (account) auth.logout(token);
    res.writeHead(302, {...headers, Location:'/', 'Set-Cookie':[auth.cookieHeader(session.token, 90 * 86400), clearState]});
    return res.end();
  }

  if (p === '/api/auth/logout' && m === 'POST') {
    if (req.headers['x-federwerk-account']) requireUser(req);
    const cookies = auth.parseCookies(req.headers.cookie);
    const sid = auth.takeWorkos(cookies[auth.COOKIE]);
    auth.logout(cookies[auth.COOKIE]);
    // Ohne das waere man beim naechsten Anmelden sofort wieder drin. Ein Ausfall des
    // Anbieters darf das Abmelden hier nicht verhindern.
    if (sid && process.env.WORKOS_API_KEY) {
      const provider = new WorkOS(process.env.WORKOS_API_KEY, {clientId:process.env.WORKOS_CLIENT_ID}).userManagement;
      await Promise.race([provider.revokeSession({sessionId:sid}).catch(() => log('WorkOS-Sitzung nicht beendet')),
        new Promise(done => setTimeout(done, 5000).unref())]);
    }
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': auth.clearCookie() });
  }

  if (p === '/api/auth/me' && m === 'GET') {
    const user = requireUser(req);
    return sendJson(res, 200, { user });
  }

  // Guest routes deliberately precede the ordinary account authorization. They
  // are scoped capabilities, never accepted by requireUser() or normal APIs.
  if (p === '/api/guest/join' && m === 'POST') {
    const body = await readJson(req, 4096);
    return sendJson(res, 200, guestShares.join(body?.invitationToken, req.socket.remoteAddress || 'unknown'));
  }
  if (p === '/api/guest-office/content') {
    const g = guestFrom(req);
    if (m === 'GET') return sendJson(res,200,{copy:sharedOffice.getGuest(g)});
    if (m === 'PUT') {
      const body=await readJson(req);
      const current=guestFrom(req);
      return sendJson(res,200,{copy:sharedOffice.saveGuest(current,body)});
    }
    throw Object.assign(new Error('Ungültiger Office-Gastpfad.'),{status:404});
  }
  if (p === '/api/guest-web/content' || p === '/api/guest-web/status') {
    const g = guestFrom(req);
    if (m !== 'GET') throw Object.assign(new Error('Nur Lesen erlaubt.'), { status: 403 });
    return sendJson(res, 200, guestShares.webContent(g, p === '/api/guest-web/content'));
  }
  if (p === '/api/guest/share' || p === '/api/guest/events') {
    const g = guestFrom(req);
    if (g.kind !== 'notebook') throw Object.assign(new Error('Keine Notizbuchfreigabe.'), { status: 403 });
    if (p === '/api/guest/share' && m === 'GET') return sendJson(res, 200, { share: g.share, guest: { id: g.id, name: g.name } });
    if (p === '/api/guest/events' && m === 'GET') return sendJson(res, 200, {
      share: g.share,
      items: shares.events(g.id, g.share.shareId, u.searchParams.get('after'), u.searchParams.get('limit')),
    });
    if (p === '/api/guest/events' && m === 'POST') {
      const body = await readJson(req, 300 * 1024);
      // A slow request body must not survive expiry/revocation during upload.
      const current = guestFrom(req);
      const r = guestShares.append(current, body);
      events.notifyShare(r.shareId, current.id, r, req.headers['x-federwerk-client'], sessionOf(req));
      return sendJson(res, 201, r);
    }
    throw Object.assign(new Error('Ungültiger Gastpfad.'), { status: 404 });
  }

  // Registered HTTPS public-client callback for an explicitly approved
  // hosted integration. Code and state are consumed server-side.
  if (p === '/api/ai/chatgpt/callback' && m === 'GET') {
    let result = 'failed';
    try {
      const user = requireUser(req);
      const expected = new URL(process.env.FW_CHATGPT_ORIGIN || '');
      if (req.headers.host !== expected.host) throw new Error('Unbekannter Callback-Host');
      const fields = Object.fromEntries([...u.searchParams].filter(([key]) => ['state','code','client_id','error'].includes(key)));
      const reply = await require('./chatgpt')('finish', user.id, auth.parseCookies(req.headers.cookie)[auth.COOKIE], fields,
        { origin: expected.origin, webCallback: true });
      result = reply.ok ? 'connected' : 'declined';
    } catch { /* Do not log authorization codes or upstream error bodies. */ }
    res.writeHead(303, { Location: '/#chatgpt-result=' + result, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    return res.end();
  }
  if (p==='/api/mobile/redeem' && m==='POST') {
    requireJson(req);
    const pairing=await readJson(req,1024);
    const id=require('./mobile').redeem(pairing.code);
    if (pairing.owner && pairing.owner!==id) return sendJson(res,409,{error:'Dieses iPad ist mit einem anderen Konto verbunden.'});
    const previous = auth.parseCookies(req.headers.cookie)[auth.COOKIE];
    const session=auth.issue(id,req.headers['user-agent']);
    // Rotate only this device's matching session, never another account's cookie.
    if (auth.resolve(previous)?.id === id) auth.logout(previous);
    return sendJson(res,200,{id},{'Set-Cookie':auth.cookieHeader(session.token,90*86400)});
  }
  const user = requireUser(req);
  if (p === '/api/account/deletion-request' && m === 'POST') {
    // Record intent only. The session, never the payload, selects the account.
    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || ''))
      return sendJson(res, 415, {error:'JSON erforderlich.'});
    const body = await readJson(req, 1024);
    if (req.headers['x-federwerk-account'] !== user.id || body?.confirmAccountId !== user.id)
      return sendJson(res, 400, {error:'Bitte das angemeldete Konto bestätigen.'});
    db.auth().prepare('INSERT INTO account_deletion_requests (user_id, requested_at) VALUES (?, ?) ON CONFLICT(user_id) DO NOTHING')
      .run(user.id, Date.now());
    return sendJson(res, 202, {status:'pending'});
  }
  if (p === '/api/p2p' && m === 'POST') {
    const body = await readJson(req, 1024);
    const token = auth.parseCookies(req.headers.cookie)[auth.COOKIE];
    return sendJson(res, 200, require('./p2p').pair(token, body));
  }
  if (p==='/api/mobile/pair' && m==='POST') return sendJson(res,200,require('./mobile').pair(user.id));
  const mobile=/^\/api\/mobile\/(notes|craft_imports|ios_devices)(?:\/([^/]+))?$/.exec(p);
  const learn=p==='/api/learn/progress';
  if (mobile || learn) {
    const body=['POST','PUT','PATCH'].includes(m)?await readJson(req):null;
    const result=require('./mobile').records(user.id,learn?'learning':mobile[1],learn?'progress':mobile[2]&&decodeURIComponent(mobile[2]),m,u.searchParams,body);
    return sendJson(res,200,learn?{progress:m==='GET'?result.items[0]||null:result}:result);
  }
  const chatAction = /^\/api\/ai\/chatgpt\/(status|start|finish|disconnect|send)$/.exec(p);
  if (chatAction && m === 'POST') {
    requireJson(req);
    const body = await readJson(req);
    if (chatAction[1] === 'send') body.messages = aiMessages(body);
    const result = await require('./chatgpt')(chatAction[1], user.id, auth.parseCookies(req.headers.cookie)[auth.COOKIE], body, { origin: req.headers.origin });
    return sendJson(res, 200, result);
  }

  // ---- IServ workspace ----
  if (p.startsWith('/api/iserv/') && u.searchParams.has('fwAccount') &&
      u.searchParams.get('fwAccount') !== user.id) {
    return sendJson(res, 409, {error:'Konto gewechselt.'});
  }
  if (p === '/api/iserv/matrix-session' && m === 'GET') {
    return sendJson(res, 200, require('./iserv.js').matrixSession(user.id), { 'Vary': 'Cookie' });
  }
  if (p === '/api/iserv/content' && m === 'GET') { const result = await require('./iserv.js').fileContent(user.id, u.searchParams.get('path')); return send(res, 200, result.bytes, { 'Content-Type': result.mime, 'Content-Disposition': contentDisposition('inline', result.filename), 'Cache-Control': 'private, max-age=60', 'Vary': 'Cookie' }); }
  if (p === '/api/iserv/email/attachment' && m === 'GET') { const result = await require('./iserv.js').emailAttachment(user.id, u.searchParams.get('mailbox'), u.searchParams.get('uid'), u.searchParams.get('part')); return send(res, 200, result.bytes, { 'Content-Type': result.mime, 'Content-Disposition': contentDisposition('attachment', result.filename), 'Cache-Control': 'private, no-store' }); }
  if (p === '/api/iserv/thumbnail' && m === 'GET') { const result = await require('./iserv.js').thumbnail(user.id, u.searchParams.get('ref')); return send(res, 200, result.bytes, { 'Content-Type': result.mime, 'Cache-Control': 'private, max-age=60', 'Vary': 'Cookie' }); }
  if (p === '/api/iserv/messages/media' && m === 'GET') { const result = await require('./iserv.js').messageMedia(user.id, u.searchParams.get('mxc')); return send(res, 200, result.bytes, { 'Content-Type': result.mime, 'Cache-Control': 'private, max-age=60', 'Vary': 'Cookie' }); }
  if (p === '/api/iserv/messages/encrypted-media' && m === 'GET') { const result = await require('./iserv.js').encryptedMessageMedia(user.id, u.searchParams.get('mxc')); return send(res, 200, result.bytes, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'private, max-age=60', 'Vary': 'Cookie' }); }
  if (p === '/api/iserv/preview' && m === 'GET') { const result = await require('./iserv.js').preview(user.id, u.searchParams.get('path')); return sendJson(res, 200, result, { 'Cache-Control': 'private, max-age=60', 'Vary': 'Cookie' }); }
  if (p === '/api/iserv/tasks/submit' && m === 'POST') { requireJson(req); const body = await readJson(req, 8 * 1024 * 1024); const result = await require('./iserv.js').submitExercise(user.id, body.path, body.attachment, body.comment); return sendJson(res, 200, result); }
  if (p === '/api/iserv/email/send' && m === 'POST') { requireJson(req); const body = await readJson(req, 8 * 1024 * 1024); const result = await require('./iserv.js').sendEmail(user.id, body); return sendJson(res, 200, result); }
  if (p === '/api/iserv/messages/send' && m === 'POST') { requireJson(req); const body = await readJson(req, 8 * 1024 * 1024); const result = await require('./iserv.js').sendMessage(user.id, body.roomId, body.text, body.attachment); return sendJson(res, 200, result); }
  const iservRoute = /^\/api\/iserv\/(config|connect|disconnect|folders|files|wolke|messages|email|email-folders|tasks|calendar)$/.exec(p);
  if (iservRoute) {
    const iserv = require('./iserv.js');
    const action = iservRoute[1];
    if (action === 'config' && m === 'GET') {
      const config = iserv.config(user.id);
      return sendJson(res, 200, { config: u.searchParams.get('checkAddress') === '1'
        ? await iserv.checkAddress(config) : config });
    }
    if (m === 'POST') requireJson(req);
    if (action === 'connect' && m === 'POST') return sendJson(res, 200, { config: await iserv.connect(user.id, await readJson(req, 16 * 1024)) });
    if (action === 'disconnect' && m === 'POST') return sendJson(res, 200, iserv.disconnect(user.id));
    if (['folders','files','wolke','messages','email','email-folders','tasks','calendar'].includes(action) && m === 'GET') {
      const query = Object.fromEntries(u.searchParams);
      const result = await iserv.request(user.id, action, query);
      if (['folders','files','wolke'].includes(action)) iserv.warmDocuments(user.id);
      return sendJson(res, 200, result);
    }
  }

  // ---- Stundenplan (WebUntis) ----
  // Der Schulserver wird ausschließlich serverseitig angesprochen; die
  // Zugangsdaten liegen verschlüsselt pro Nutzer auf dem Server. Aktivierung
  // und optionaler Stundentimer sind getrennte, jederzeit änderbare
  // Einstellungen, damit die Integration ohne erneute Anmeldung bei WebUntis
  // deaktiviert werden kann.
  const timetableRoute = /^\/api\/timetable\/(config|preferences|test|current)$/.exec(p);
  if (timetableRoute) {
    const timetable = require('./webuntis.js');
    const action = timetableRoute[1];
    if (m === 'PUT' || m === 'POST' || m === 'PATCH') requireJson(req);
    if (action === 'config' && m === 'GET') {
      return sendJson(res, 200, { config: timetable.getConfig(user.id) });
    }
    if (action === 'config' && (m === 'PUT' || m === 'POST')) {
      const body = await readJson(req, 32 * 1024);
      return sendJson(res, 200, { config: await timetable.saveConfig(user.id, body) });
    }
    if (action === 'config' && m === 'DELETE') {
      return sendJson(res, 200, { config: await timetable.deleteConfig(user.id) });
    }
    if (action === 'preferences' && (m === 'PUT' || m === 'POST' || m === 'PATCH')) {
      const body = await readJson(req, 8 * 1024);
      return sendJson(res, 200, { config: timetable.savePreferences(user.id, body) });
    }
    if (action === 'test' && m === 'POST') {
      const body = await readJson(req, 32 * 1024);
      return sendJson(res, 200, await timetable.testConfig(user.id, body));
    }
    if (action === 'current' && m === 'GET') {
      const data = await timetable.getTimetable(user.id, {
        date: u.searchParams.get('date') || undefined,
        from: u.searchParams.get('from') || undefined,
        to: u.searchParams.get('to') || undefined,
        refresh: u.searchParams.get('refresh') === '1' || u.searchParams.get('refresh') === 'true',
      });
      return sendJson(res, 200, data);
    }
  }

  // ---- Dokumente ----
  if (p === '/api/docs' && m === 'GET') {
    return sendJson(res, 200, docsApi.page(user.id, {
      since: u.searchParams.get('since'),
      limit: u.searchParams.get('limit'),
      after: u.searchParams.get('after'),
      metadataOnly: u.searchParams.get('metadata') === '1',
    }));
  }
  if (p === '/api/docs' && m === 'PUT') {
    const body = await readJson(req);
    const doc = docsApi.upsert(user.id, body);
    events.notify(user.id, ['docs'], null, req.headers['x-federwerk-client'], sessionOf(req));
    return sendJson(res, 200, { doc });
  }
  const docId = /^\/api\/docs\/([^/]+)$/.exec(p);
  if (docId && m === 'GET') return sendJson(res, 200, { doc: docsApi.get(user.id, docId[1]) });
  if (docId && m === 'DELETE') {
    const r = docsApi.remove(user.id, docId[1]);
    events.notify(user.id, ['docs'], null, req.headers['x-federwerk-client'], sessionOf(req));
    return sendJson(res, 200, r);
  }

  // ---- Ordner ----
  if (p === '/api/folders' && m === 'GET') return sendJson(res, 200, { items: docsApi.allFolders(user.id) });
  if (p === '/api/folders' && m === 'PUT') {
    const body = await readJson(req);
    const folder = docsApi.upsertFolder(user.id, body);
    events.notify(user.id, ['folders'], null, req.headers['x-federwerk-client'], sessionOf(req));
    return sendJson(res, 200, { folder });
  }
  const folderId = /^\/api\/folders\/([^/]+)$/.exec(p);
  if (folderId && m === 'DELETE') {
    const r = docsApi.removeFolder(user.id, folderId[1]);
    events.notify(user.id, ['folders'], null, req.headers['x-federwerk-client'], sessionOf(req));
    return sendJson(res, 200, r);
  }

  // ---- Dateien ----
  if (p === '/api/files' && m === 'GET') return sendJson(res, 200, { items: filesApi.list(user.id) });
  if (p === '/api/files' && m === 'POST') {
    const ct = String(req.headers['content-type'] || '');
    const b = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(ct);
    if (!b) throw Object.assign(new Error('Kein multipart.'), { status: 400 });
    const parts = parseMultipart(await readBody(req), b[1] || b[2]);
    const sha = (parts.sha256 && parts.sha256.toString('utf8').trim()) || '';
    const mime = (parts.mime && parts.mime.toString('utf8').trim()) || 'application/octet-stream';
    const data = parts.file;
    if (!data) throw Object.assign(new Error('Feld "file" fehlt.'), { status: 400 });
    const r = filesApi.put(user.id, sha, mime, data);
    return sendJson(res, r.deduplicated ? 200 : 201, r);
  }
  const fileSha = /^\/api\/files\/([0-9a-f]{64})$/.exec(p);
  if (fileSha && m === 'GET') {
    const f = filesApi.get(user.id, fileSha[1]);
    return send(res, 200, f.buf, {
      'Content-Type': f.mime || 'application/octet-stream',
      'ETag': '"' + fileSha[1] + '"',
      'Cache-Control': 'private, max-age=31536000, immutable',
    });
  }

  // ---- Freigaben (Liveshare) ----
  // Owner-only routes; link participants use the guest capability above.
  if (p === '/api/shared-office' && m === 'GET') return sendJson(res,200,{items:sharedOffice.list(user.id,u.searchParams.get('bookId'))});
  if (p === '/api/shared-office' && m === 'POST') return sendJson(res,201,sharedOffice.create(user.id,await readJson(req)));
  const officeCopy = /^\/api\/shared-office\/(ow_[0-9a-f]{32})(?:\/(invite|links))?$/.exec(p);
  if (officeCopy) {
    const id=officeCopy[1], action=officeCopy[2];
    if (!action && m === 'GET') return sendJson(res,200,{copy:sharedOffice.getOwner(user.id,id)});
    if (!action && m === 'PUT') return sendJson(res,200,{copy:sharedOffice.saveOwner(user.id,id,await readJson(req))});
    if (action==='invite' && m==='POST') return sendJson(res,201,sharedOffice.invite(user.id,id,await readJson(req)));
    if (action==='links' && m==='GET') return sendJson(res,200,{items:sharedOffice.links(user.id,id)});
  }

  if (p === '/api/guest-web-shares' && m === 'POST') {
    const result = guestShares.createWeb(user.id, await readJson(req));
    events.notify(user.id, ['shares']);
    return sendJson(res, 201, result);
  }
  if (p === '/api/guest-shares' && m === 'GET') return sendJson(res, 200, { items: guestShares.listOwned(user.id) });
  if (p === '/api/guest-shares' && m === 'POST') {
    const result = guestShares.create(user.id, await readJson(req));
    events.notify(user.id, ['shares']);
    return sendJson(res, 201, result);
  }
  if (p === '/api/shares' && m === 'POST') {
    const body = await readJson(req);
    const share = shares.create(user.id, body);
    events.notify(user.id, ['shares']);
    return sendJson(res, 201, { share });
  }
  if (p === '/api/shares' && m === 'GET') return sendJson(res, 200, { items: shares.listOwned(user.id) });
  const shareCode = /^\/api\/shares\/([^/]+)$/.exec(p);
  if (shareCode && m === 'GET') return sendJson(res, 200, { share: shares.readShare(user.id, shareCode[1]) });
  if (shareCode && m === 'PATCH') {
    const share = shares.patch(user.id, shareCode[1], await readJson(req));
    events.notify(user.id, ['shares']);
    return sendJson(res, 200, { share });
  }
  if (shareCode && m === 'DELETE') return sendJson(res, 200, shares.revoke(user.id, shareCode[1]));

  const shareEvents = /^\/api\/shares\/([^/]+)\/events$/.exec(p);
  if (shareEvents && m === 'GET') {
    const after = u.searchParams.get('after') || 0;
    return sendJson(res, 200, {
      items: shares.events(user.id, shareEvents[1], after, u.searchParams.get('limit')),
    });
  }
  if (shareEvents && m === 'POST') {
    const r = shares.appendEvent(user.id, shareEvents[1], await readJson(req), req.headers['x-federwerk-client']);
    // Alle anderen verbundenen Geräte mit offener Freigabe benachrichtigen.
    // Das eigene Gerät bekommt kein Echo; weitere Geräte desselben Kontos schon.
    events.notifyShare(r.shareId, user.id, r, req.headers['x-federwerk-client'], sessionOf(req));
    return sendJson(res, 201, r);
  }

  // ---- MCP (JSON-RPC 2.0) ----
  //
  // Der Kern in mcpserver/index.js ist nutzerblind: createMcpHandler(deps)
  // reicht kein userId durch, jeder Aufruf lautet listDocuments(limit,
  // folderId, opts) statt listDocuments(userId, limit, ...). Die Identitaet
  // entscheidet also der Aufrufer - hier die Session, die gerade
  // aufgeloest wurde. Deshalb werden die deps PRO ANFRAGE neu gebaut:
  // ein einmalig gebautes Objekt wuerde den ersten Nutzer einfrieren und
  // allen weiteren dieselben Notizen zeigen.
  if ((p === '/api/mcp' || p === '/api/mcp/') && m === 'POST') {
    const body = await readJson(req);
    const { createMcpHandler } = require('../mcpserver/index.js');
    const deps = createMcpDeps({
      userId: user.id,
      email: user.email,
    });
    const handle = createMcpHandler(deps);
    const result = await mcpAnalytics.handleMcpRequest(handle, body, {
      headers: req.headers,
    });
    return sendJson(res, 200, result);
  }

  // ---- KI-Chat ----
  //
  // Ein duenner Proxy zum konfigurierten KI-Backend (OpenAI-kompatibel,
  // z. B. OpenRouter). URL/Key/Modell stehen nur in der Server-Umgebung.
  // Der Server streamt die Antwort durch (SSE), damit auf dem iPad Woerter
  // erscheinen, waehrend das Modell rechnet.
  if (p === '/api/ai/chat' && m === 'POST') {
    const body = await readJson(req);
    const base = String(process.env.FW_AI_URL || '').replace(/\/+$/, '');
    if (!base) throw Object.assign(new Error('KI-Backend nicht konfiguriert (FW_AI_URL).'), { status: 503 });
    const messages = aiMessages(body);
    const context = typeof body.context === 'string' ? body.context.slice(0, 16000) : '';
    if (context.trim()) {
      messages.unshift({
        role: 'system',
        content:
          'Du bist der KI-Assistent in Federwerk, einer Handschrift-Notizbuch-App. ' +
          'Antworte knapp und auf Deutsch. Nutze den folgenden Kontext aus den Notizen ' +
          '(RAG-Quellen sind mit [Quelle n | Buch | Seite] markiert) und erfinde nichts, ' +
          'was nicht darin steht. Nenne bei Bedarf Buch und Seite.\n\nKontext aus den Notizen:\n' + context,
      });
    }
    const controller = new AbortController();
    // Nur abbrechen, wenn der Client wirklich weg ist - res 'close' kommt
    // auch nach einer fertigen Antwort.
    res.on('close', () => { if (!res.writableEnded) controller.abort(); });
    const model = process.env.FW_AI_MODEL || 'local';
    const generation = {
      spanName: 'notes_chat', sessionId: body.chatId,
      provider: llmAnalytics.providerOf(base), baseUrl: base + '/v1', model,
      startedAt: Date.now(),
    };
    let upstream;
    try {
      upstream = await fetch(base + '/v1/chat/completions', {
        method: 'POST',
        headers: Object.assign(
          { 'Content-Type': 'application/json' },
          process.env.FW_AI_KEY ? { Authorization: 'Bearer ' + process.env.FW_AI_KEY } : {},
        ),
        body: JSON.stringify({
          model,
          messages: messages.map(({ images, ...m }) => images ? { ...m, content: [
            { type: 'text', text: m.content || 'Siehe Bild.' },
            ...images.map((url) => ({ type: 'image_url', image_url: { url, detail: 'high' } })),
          ] } : m),
          stream: true,
          temperature: Number(process.env.FW_AI_TEMPERATURE || 0.7),
          max_tokens: Math.min(Math.max(Number(body.max_tokens) || 1024, 64), 4096),
        }),
        signal: controller.signal,
      });
    } catch (e) {
      llmAnalytics.captureGeneration({ ...generation, stream: true, error: 'KI-Backend nicht erreichbar' });
      throw Object.assign(new Error('KI-Backend nicht erreichbar: ' + ((e && e.message) || e)), { status: 502 });
    }
    if (!upstream.ok) {
      let detail = '';
      try { detail = (await upstream.text()).slice(0, 300); } catch { /* ignore */ }
      llmAnalytics.captureGeneration({ ...generation, stream: true, httpStatus: upstream.status, error: 'HTTP ' + upstream.status });
      posthogLog('warn', 'ai backend rejected chat request', { upstream_status: upstream.status, model });
      throw Object.assign(
        new Error('KI-Backend antwortet mit HTTP ' + upstream.status + (detail ? ': ' + detail : '')),
        { status: 502 },
      );
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
    });
    const upstreamStream = Readable.fromWeb(upstream.body);
    // Der Client kann jederzeit weg sein (Tab zu, iPad gesperrt) – das ist
    // Abbruch, kein Serverfehler: Fehler schlucken, statt den Prozess mit
    // einem unbehandelten 'error'-Event zu beenden.
    upstreamStream.on('error', () => { try { res.end(); } catch { /* ignore */ } });
    res.on('error', () => upstreamStream.destroy());
    upstreamStream.pipe(res);
    llmAnalytics.observeChatStream(upstreamStream, { ...generation, httpStatus: upstream.status });
    return undefined;
  }

  // ---- Live-Kanal ----
  if (p === '/api/events' && m === 'GET') {
    const raw = u.searchParams.get('channels') || 'docs,folders,shares,share_events';
    const share = u.searchParams.get('share');
    // Eine Freigabe zu abonnieren ist eine Anmeldung fuer diesen Nutzer -
    // vorher pruefen, sonst koennte ein Client einfach fremde Codes
    // "beobachten" und Ereignisse erraten.
    if (share) shares.readShare(user.id, share);
    events.subscribe(res, user.id, raw.split(',').map((s) => s.trim()).filter(Boolean), share, u.searchParams.get('client'), sessionOf(req));
    return undefined;
  }

  throw Object.assign(new Error('Unbekannte Route: ' + p), { status: 404 });
}

const server = http.createServer(async (req, res) => {
  // Same-Origin ueber den Tunnel. Ohne diese Liste koennte eine fremde Seite
  // per fetch mit dem Cookie antworten lassen - CORS schuetzt nur vor dem
  // Lesen der Antwort, nicht vor dem Absenden der Anfrage.
  const origin = req.headers.origin;
  if (origin) {
    const allowed = process.env.FW_PUBLIC_URL;
    const sameHost = (() => { try { return new URL(origin).host === req.headers.host; } catch { return false; } })();
    if (!sameHost && !(allowed && origin === allowed)) {
      return sendJson(res, 403, { error: 'Herkunft nicht erlaubt.' });
    }
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Federwerk-Client');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  }
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

  try {
    const u = new URL(req.url, 'http://localhost');
    if (u.pathname.startsWith('/api/')) return await handleApi(req, res, u);
    if (await serveStatic(req, res, u.pathname)) return undefined;
    // SPA-Fallback: alle uebrigen Pfade liefern die App-Shell.
    if (!u.pathname.includes('.') && await serveStatic(req, res, '/index.html')) return undefined;
    return sendJson(res, 404, { error: 'Nicht gefunden.' });
  } catch (e) {
    if (res.writableEnded) return undefined;
    // Kopfzeilen sind schon raus: eine zweite Antwort beendete den Prozess.
    if (res.headersSent) { log('FEHLER', e && e.stack ? e.stack : String(e)); return res.destroy(); }
    return fail(req, res, e);
  }
});
// Node's default requestTimeout is five minutes. Large sync envelopes and
// attachment uploads can take longer on slow connections, so never expire an
// in-flight request solely because its body is still arriving.
server.requestTimeout = 0;

server.on('clientError', (err, socket) => {
  try { socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'); } catch { /* ignore */ }
});

function start() {
  return new Promise((resolve) => server.listen(PORT, HOST, () => {
    // Die Pfade aus der Umgebung lesen, nicht ueber db.tierPaths() - das
    // wuerde fuer den Namen '__probe__' ein echtes Verzeichnis und eine
    // leere Datenbank anlegen. Genau das ist passiert: nach jedem Start lag
    // /srv/federwerk/data/users/__probe__/docs.db, und der GC zaehlte den
    // mit als Nutzer.
    const hot = process.env.FW_FILES_DIR || '(nicht gesetzt)';
    const cold = process.env.FW_ARCHIVE_DIR || hot;
    log(`lauscht auf http://${HOST}:${PORT}`);
    log(`Ablage  hot=${hot}`);
    log(`Ablage cold=${cold}`);
    if (!process.env.FW_FILES_DIR) log('WARNUNG: FW_FILES_DIR nicht gesetzt - Datei-Uploads schlagen fehl.');
    log(`Hash-Pruefung beim Lesen: ${filesApi.VERIFY_READ ? 'an' : 'aus'}`);
    if (!SESSION_SECRET) log('WARNUNG: FW_SESSION_SECRET nicht gesetzt (in /etc/federwerk/env)');
    posthogLog('info', 'server started', { app_version: process.env.FW_VERSION || 'dev' });
    resolve(server);
  }));
}

if (require.main === module) {
  start();
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => {
      log(`${sig} - fahre herunter`);
      events.shutdown();
      db.closeAll();
      posthogLog('info', 'server shutting down', { signal: sig });
      const flushed = mcpAnalytics.shutdownAnalytics(2000);
      server.close(() => flushed.then(() => process.exit(0)));
      setTimeout(() => process.exit(0), 3000).unref();
    });
  }
}

module.exports = { server, start, handleApi, serveStatic, parseMultipart };
