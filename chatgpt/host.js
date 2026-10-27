#!/usr/bin/env node
/* Federwerk – lokaler Host für "Sign in with ChatGPT".
 *
 * Warum ein eigener Prozess? Der OAuth-Flow verlangt einen Redirect auf
 * `http://127.0.0.1:<port>/…`. Eine Web-Seite kann keinen Port belegen –
 * weder die PWA noch ein Service Worker. Der Host läuft deshalb als kleiner
 * Node-Prozess neben der App und erledigt drei Dinge:
 *
 *   1. `/auth/callback` – nimmt den Redirect von auth.openai.com entgegen.
 *   2. hält die Credentials (0600) – sie berühren nie das Browser-JS.
 *   3. spricht die Responses API für Bild→Karten, ebenfalls serverseitig.
 *
 * Das Browser-Overlay ruft nur die kleine lokale API auf. `http://127.0.0.1`
 * gilt Browsern als sichere Herkunft, ein Aufruf aus der HTTPS-App ist also
 * erlaubt.
 *
 * Angriffsfläche: Ein Loopback-Port ist aus jeder Webseite im Browser
 * erreichbar. Dagegen:
 *   - Bindung ausschließlich auf 127.0.0.1 (nie 0.0.0.0).
 *   - Host-Header muss 127.0.0.1/localhost sein → kein DNS-Rebinding.
 *   - Origin-Allowlist (file:// ist `null`, dazu lokale Herkünfte und
 *     --allow-origin). Die API ist JSON-POST, löst also immer ein Preflight
 *     aus, bei dem der Browser die Origin mitsendet.
 *   - Antworten enthalten niemals Tokens.
 */
'use strict';

const http = require('node:http');
const crypto = require('node:crypto');
const { URL } = require('node:url');

const auth = require('./auth');
const cardsApi = require('./cards');
const store = require('./credentials');

const DEFAULT_PORT = 1455;
const CALLBACK_PATH = '/auth/callback';

/* ---------- kleine HTTP-Helfer ---------- */

function json(res, status, obj, headers) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    ...(headers || {}),
  });
  res.end(body);
}

function html(res, status, bodyHtml) {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'content-length': Buffer.byteLength(bodyHtml),
    'cache-control': 'no-store',
  });
  res.end(bodyHtml);
}

function readBody(req, limitBytes = 12 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const parts = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      // Bilder sind die einzigen großen Nutzlasten; darüber hinaus abbrechen,
      // statt den Speicher eines fremden Prozesses zu füllen.
      if (size > limitBytes) { reject(new Error('Anfrage zu groß')); req.destroy(); return; }
      parts.push(c);
    });
    req.on('end', () => {
      if (size > limitBytes) return reject(new Error('Anfrage zu groß'));
      resolve(Buffer.concat(parts));
    });
    req.on('error', reject);
  });
}

async function readJsonBody(req) {
  const buf = await readBody(req);
  if (!buf.length) return {};
  try { return JSON.parse(buf.toString('utf8')); } catch { throw new Error('ungültiges JSON'); }
}

/* ---------- Absicherung ---------- */

/* Host-Header muss auf eine Loopback-Adresse zeigen. Blockiert Angriffe, bei
 * die ein fremder Domainname auf 127.0.0.1 zeigt (DNS-Rebinding). */
function hostAllowed(hostHeader) {
  const h = String(hostHeader || '').trim().toLowerCase();
  if (!h) return false;
  const name = h.replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  return name === '127.0.0.1' || name === 'localhost' || name === '::1';
}

function originAllowed(origin, extraOrigins) {
  // Ohne Origin (z.B. curl, oder top-level GET) ist die Herkunft unbekannt.
  // Für die JSON-API gilt: Browser schicken bei POST immer einen Origin.
  if (origin == null || origin === '') return true;
  if (origin === 'null') return true;                 // file:// (Tauri/Desktop)
  const list = extraOrigins || [];
  if (list.includes(origin)) return true;
  return /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(origin);
}

function corsHeaders(req, extraOrigins) {
  const origin = req.headers.origin;
  if (!originAllowed(origin, extraOrigins)) return null;
  return {
    'access-control-allow-origin': origin || 'null',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type',
    'access-control-max-age': '600',
    vary: 'Origin',
  };
}

/* ---------- laufender Anmeldeversuch ---------- */

// Höchstens ein Versuch gleichzeitig; ein zweiter überschreibt den ersten.
let pending = null;

function newAttempt(hostId, redirectUri) {
  const pkce = auth.pkce();
  pending = {
    state: auth.randomToken(24),
    nonce: auth.randomToken(24),
    verifier: pkce.verifier,
    challenge: pkce.challenge,
    hostId,
    redirectUri,
    createdAt: Date.now(),
    // Für eine bestehende Registrierung: client_id wiederverwenden.
    existingClientId: '',
    idTokenHint: '',
    loginHint: '',
  };
  return pending;
}

/* ---------- Status ---------- */

function statusObject(port) {
  const rec = store.loadCredentials();
  const pub = store.publicStatus(rec);
  const hostId = store.loadHostId();
  const connected = pub.connected;
  return {
    ...pub,
    hostId,
    agentName: 'Federwerk',
    callback: `http://127.0.0.1:${port || DEFAULT_PORT}${CALLBACK_PATH}`,
    model: process.env.FEDERWERK_CHATGPT_MODEL || cardsApi.DEFAULT_MODEL,
    credentialsFile: store.credentialsPath(),
    pendingSignIn: !!(pending && Date.now() - pending.createdAt < 10 * 60 * 1000),
    // Klartext sagen, ob wirklich nutzbar – die UI braucht das für den Button.
    ready: !!(connected && pub.sharing && rec.access_token),
  };
}

/* ---------- Token auffrischen ---------- */

/* Vor einem Inferenz-Aufruf prüfen, ob das Access-Token abgelaufen ist, und
 * sonst mit dem Refresh-Token erneuern. Token, Ablauf, Scopes und den
 * rotierenden Refresh-Token werden gemeinsam ersetzt. */
async function ensureFreshToken(opts) {
  const co = opts || {};
  const rec = store.loadCredentials();
  if (!rec) return { ok: false, reason: 'nicht angemeldet' };
  const now = Date.now();
  const skew = 60 * 1000;
  if (rec.access_token && rec.expires_at && rec.expires_at - skew > now) {
    return { ok: true, accessToken: rec.access_token, record: rec };
  }
  if (!rec.refresh_token) {
    return { ok: false, reason: 'kein Refresh-Token gespeichert – bitte neu anmelden' };
  }
  const d = await auth.discover(co.issuer, co.fetchImpl);
  const token = await auth.refreshTokens({
    discovery: d, clientId: rec.client_id, refreshToken: rec.refresh_token,
    fetchImpl: co.fetchImpl,
  });
  const granted = auth.scopesFromResponse(token);
  const merged = {
    ...rec,
    access_token: String(token.access_token || rec.access_token),
    // Der Server kann den Refresh-Token rotieren – dann muss er mitwandern.
    refresh_token: String(token.refresh_token || rec.refresh_token),
    id_token: String(token.id_token || rec.id_token),
    expires_at: token.expires_in ? Date.now() + Number(token.expires_in) * 1000 : 0,
    scopes: granted.length ? granted : rec.scopes,
    saved_at: new Date().toISOString(),
  };
  store.saveCredentials(merged);
  return { ok: true, accessToken: merged.access_token, record: store.loadCredentials() };
}

/* ---------- Routen ---------- */

function createHost(options) {
  const o = options || {};
  const port = Number(o.port) || DEFAULT_PORT;
  const allowOrigin = o.allowOrigin || [];
  const fetchImpl = o.fetchImpl || fetch;
  const agentName = o.agentName || 'Federwerk';
  // Issuer überschreibbar (Teststubs, eigene Gateways); Standard ist OpenAI.
  const issuer = o.issuer || auth.ISSUER;
  // Basis der Responses API (Standard: offizielle OpenAI-API).
  const apiBase = o.apiBase || cardsApi.API_BASE;
  const log = typeof o.log === 'function' ? o.log : () => {};
  const events = [];
  // Wird nach listen() auf den echten Port gesetzt; davor der Wunschport.
  let actualPort = port;

  const note = (kind, detail) => {
    // Tokens werden nie protokolliert; `detail` enthält nur Zustände.
    events.push({ kind, detail, at: Date.now() });
    if (events.length > 50) events.shift();
    log(`${kind}: ${detail}`);
  };

  const server = http.createServer((req, res) => {
    // Ganz außen ein Haken: ohne ihn beendet sich ein Fehler in einer Route
    // still per Socket-Reset – der Browser sähe "socket hang up" statt einer
    // Meldung. Jeder Weg antwortet jetzt mit einer lesbaren Antwort.
    handle(req, res).catch((err) => {
      note('server-fehler', err && err.message);
      try {
        if (!res.headersSent) json(res, 500, { error: (err && err.message) || 'interner Fehler' });
        else res.end();
      } catch { /* Socket schon weg */ }
    });
  });

  async function handle(req, res) {
    let url;
    try { url = new URL(req.url, `http://127.0.0.1:${port}`); }
    catch { return json(res, 400, { error: 'ungültige URL' }); }

    // 1) Host-Header prüfen (DNS-Rebinding).
    if (!hostAllowed(req.headers.host)) {
      return json(res, 421, { error: 'nur über 127.0.0.1/localhost erreichbar' });
    }
    const cors = corsHeaders(req, allowOrigin);
    if (!cors) return json(res, 403, { error: 'Herkunft nicht erlaubt' });

    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors);
      return res.end();
    }

    // 2) OAuth-Callback – die einzige Route, die von außen (Browser) kommt.
    if (url.pathname === CALLBACK_PATH) {
      return handleCallback(url, res);
    }

    if (url.pathname === '/' || url.pathname === '/health') {
      return json(res, 200, { ok: true, service: 'federwerk-chatgpt-host' }, cors);
    }

    // 3) Lokale API für das Browser-Overlay.
    if (url.pathname.startsWith('/federwerk/')) {
      return handleApi(url, req, res, cors, { fetchImpl, agentName, issuer, apiBase });
    }
    return json(res, 404, { error: 'unbekannter Pfad' }, cors);
  }

  async function handleCallback(url, res) {
    const err = url.searchParams.get('error');
    const state = url.searchParams.get('state');
    const code = url.searchParams.get('code');
    const issued = url.searchParams.get('client_id');
    const attempt = pending;

    // Auch im Fehlerfall den Versuch zurücksetzen und den Browser schließen.
    pending = null;

    if (!attempt) {
      return html(res, 400, page('Kein Anmeldeversuch offen',
        'Bitte starte die Anmeldung in Federwerk neu.'));
    }
    if (err) {
      note('abgelehnt', String(err));
      return html(res, 400, page('Anmeldung abgelehnt',
        err === 'access_denied'
          ? 'Die Nutzung des ChatGPT-Plans wurde nicht freigegeben. Du kannst Federwerk trotzdem verbinden, aber dann ohne KI.'
          : `OpenAI meldet: ${escapeHtml(String(err))}`));
    }
    if (!state || state !== attempt.state) {
      note('state-ungueltig', '');
      return html(res, 400, page('Ungültige Antwort',
        'Die Zustandsprüfung schlug fehl. Bitte die Anmeldung neu starten.'));
    }
    if (!code) {
      return html(res, 400, page('Kein Code erhalten', 'Die Antwort enthielt keinen Autorisierungscode.'));
    }

    try {
      const d = await auth.discover(issuer, fetchImpl);
      // Registrierungs-Callback liefert die ausgestellte ID; bei erneuter
      // Autorisierung kann sie fehlen -> dann die gespeicherte nehmen.
      let clientId = issued && /^oaiapp_/.test(issued) ? issued : attempt.existingClientId;
      if (!clientId) {
        clientId = (store.loadCredentials() || {}).client_id || '';
      }
      if (!clientId) {
        return html(res, 400, page('Registrierung unvollständig',
          'OpenAI hat keine Client-ID ausgestellt. Bitte die Anmeldung neu starten.'));
      }

      const token = await auth.exchangeCode({
        discovery: d, code, verifier: attempt.verifier,
        redirectUri: attempt.redirectUri, issuedClientId: clientId,
        fetchImpl,
      });
      // Identität erst nach erfolgreicher Signaturprüfung verwenden.
      const claims = await auth.verifyIdToken({
        idToken: token.id_token, jwksUri: d.jwksUri, issuer: d.issuer,
        clientId, nonce: attempt.nonce, fetchImpl,
      });
      const rec = auth.buildRecord({
        token, claims, clientId, hostId: attempt.hostId,
        requestedScopes: auth.SCOPE_ALL,
      });
      store.saveCredentials(rec);
      const plan = rec.plan_authorized;
      note('angemeldet', `${rec.email || rec.sub} · Plan ${plan ? 'freigegeben' : 'nicht freigegeben'}`);
      return html(res, 200, page('Verbunden ✅',
        plan
          ? 'Federwerk ist angemeldet und darf deinen ChatGPT-Plan nutzen. Du kannst dieses Fenster schließen.'
          : 'Federwerk ist angemeldet. Die Nutzung des ChatGPT-Plans ist nicht freigegeben – der Bild-Import bleibt gesperrt.'));
    } catch (err) {
      note('anmeldung-fehler', err.message);
      return html(res, 400, page('Anmeldung fehlgeschlagen',
        `${escapeHtml(err.message)}<br><br>Bitte in Federwerk erneut versuchen.`));
    }
  }

  async function handleApi(url, req, res, cors, ctx) {
    const route = url.pathname;
    if (req.method === 'GET' && route === '/federwerk/status') {
      return json(res, 200, statusObject(actualPort), cors);
    }

    if (req.method === 'GET' && route === '/federwerk/events') {
      return json(res, 200, { events }, cors);
    }

    if (req.method === 'POST' && route === '/federwerk/signin') {
      const hostId = store.loadHostId();
      const existing = store.loadCredentials();
      const attempt = newAttempt(hostId, `http://127.0.0.1:${port}${CALLBACK_PATH}`);
      // Schon registriert? Dann dieselbe client_id wiederverwenden, damit
      // keine zweite Registrierung für dieselbe Installation entsteht.
      if (existing && existing.client_id) {
        attempt.existingClientId = existing.client_id;
        attempt.idTokenHint = existing.id_token || '';
        attempt.loginHint = existing.email || '';
      }
      const d = await auth.discover(ctx.issuer, ctx.fetchImpl);
      const authorizeUrl = auth.buildAuthorizeUrl({
        discovery: d,
        newRegistration: !attempt.existingClientId,
        clientId: attempt.existingClientId,
        idTokenHint: attempt.idTokenHint,
        loginHint: attempt.loginHint,
        agentName: ctx.agentName,
        hostId,
        redirectUri: attempt.redirectUri,
        state: attempt.state,
        nonce: attempt.nonce,
        pkce: { challenge: attempt.challenge, method: 'S256' },
        scopes: auth.SCOPE_ALL,
      });
      note('anmeldung-gestartet', attempt.existingClientId ? 'bestehende Registrierung' : 'neue Registrierung');
      return json(res, 200, { authorizeUrl, newRegistration: !attempt.existingClientId }, cors);
    }

    if (req.method === 'POST' && route === '/federwerk/signout') {
      store.clearCredentials();
      pending = null;
      note('abgemeldet', '');
      return json(res, 200, { ok: true, ...statusObject(actualPort) }, cors);
    }

    if (req.method === 'GET' && route === '/federwerk/models') {
      const fresh = await ensureFreshToken({ issuer: ctx.issuer, fetchImpl: ctx.fetchImpl });
      if (!fresh.ok) return json(res, 200, { ok: false, reason: fresh.reason, models: [] }, cors);
      const r = await cardsApi.listModels(fresh.accessToken, ctx.fetchImpl, ctx.apiBase);
      return json(res, 200, r, cors);
    }

    if (req.method === 'POST' && route === '/federwerk/cards') {
      const body = await readJsonBody(req);
      const image = typeof body.image === 'string' ? body.image : '';
      if (!image) return json(res, 400, { error: 'kein Bild übergeben' }, cors);
      const m = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+);base64,([\s\S]+)$/i.exec(image);
      if (!m) return json(res, 400, { error: 'Bild muss eine data:URL sein' }, cors);
      const fresh = await ensureFreshToken({ issuer: ctx.issuer, fetchImpl: ctx.fetchImpl });
      if (!fresh.ok) return json(res, 401, { error: fresh.reason }, cors);
      if (!fresh.record.scopes || !fresh.record.scopes.includes('chatgpt.tokens.use.direct')) {
        return json(res, 403, { error: 'Nutzung des ChatGPT-Plans ist nicht freigegeben' }, cors);
      }
      try {
        const buf = Buffer.from(m[2], 'base64');
        const dataUrl = cardsApi.imageDataUrl(buf, m[1]);
        const out = await cardsApi.cardsFromImage({
          accessToken: fresh.accessToken,
          apiBase: ctx.apiBase,
          imageDataUrl: dataUrl,
          model: body.model || process.env.FEDERWERK_CHATGPT_MODEL || cardsApi.DEFAULT_MODEL,
          maxCards: body.maxCards,
          language: body.language,
          fetchImpl: ctx.fetchImpl,
        });
        note('karten-erzeugt', `${out.cards.length} Karten (${out.model})`);
        return json(res, 200, out, cors);
      } catch (err) {
        note('karten-fehler', err.message);
        return json(res, 200, { ok: false, error: err.message, hint: err.hint || '', raw: err.raw || '' }, cors);
      }
    }

    return json(res, 404, { error: 'unbekannte Route' }, cors);
  }

  return {
    server,
    port,
    listen: () => new Promise((resolve) => {
      // 127.0.0.1 ausdrücklich – niemals alle Schnittstellen.
      server.listen(port, '127.0.0.1', () => {
        actualPort = server.address().port;
        resolve(actualPort);
      });
    }),
    close: () => new Promise((resolve) => {
      // close() allein lässt offene Keep-Alive-Sockets stehen; die würden
      // einen späteren Neustart auf derselben Portnummer stören.
      try { server.closeAllConnections(); } catch { /* ältere Node-Version */ }
      server.close(() => resolve());
    }),
    statusObject,
  };
}

/* ---------- kleine HTML-Seite für den Callback ---------- */

function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

function page(title, message) {
  return `<!doctype html><html lang="de"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)} – Federwerk</title>
<style>
 body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f5f1e8;color:#2a1a0e;
      font:16px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif}
 main{max-width:34rem;padding:2rem;text-align:center;background:#fffdf7;border:1px solid #d8cdb4;
      border-radius:12px;box-shadow:0 6px 24px rgba(0,0,0,.08)}
 h1{font-size:1.3rem;margin:0 0 .6rem} p{margin:0}
</style></head><body><main><h1>${escapeHtml(title)}</h1><p>${message}</p></main></body></html>`;
}

module.exports = { createHost, DEFAULT_PORT, CALLBACK_PATH, hostAllowed, originAllowed, statusObject, ensureFreshToken };