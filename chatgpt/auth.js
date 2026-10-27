#!/usr/bin/env node
/* Federwerk – "Sign in with ChatGPT": OAuth/OIDC für Open-Source-Clients.
 *
 * Ablauf (dynamische Registrierung, kein Client-Secret, kein API-Key):
 *  1. PKCE-Paar + state + nonce erzeugen, Callback-Listener starten.
 *  2. Erstmals `client_id=dynamic_agent_client` + agent_name_hint +
 *     ext_agent_host_id; später die beim ersten Mal ausgestellte client_id.
 *  3. Browser zu https://auth.openai.com/api/accounts/authorize öffnen.
 *  4. OpenAI leitet auf http://127.0.0.1:<port>/auth/callback zurück und liefert
 *     code, state und (nur bei Neuregistrierung) die ausgestellte client_id.
 *  5. Code gegen den Token-Endpunkt tauschen (form-encoded, ohne Secret).
 *  6. ID-Token gegen das JWKS prüfen: Signatur, iss, aud == client_id, exp, nonce.
 *  7. Nur wenn `chatgpt.tokens.use.direct` gewährt wurde, sind Inferenz-
 *     anfragen über den ChatGPT-Plan erlaubt.
 *
 * Endpunkte stammen aus der OpenID-Discovery, damit sich nichts hartkodiert
 * veraltet; die Konstanten sind nur der Fallback.
 *
 * Ohne Dependencies: JWT/RS256 wird direkt mit node:crypto geprüft.
 */
'use strict';

const crypto = require('node:crypto');

const ISSUER = 'https://auth.openai.com';
const API_BASE = 'https://api.openai.com/v1';
const RESOURCE = 'https://api.openai.com/v1';
// Einstiegspunkt der dynamischen Registrierung – NIE als client_id speichern.
const DYNAMIC_CLIENT = 'dynamic_agent_client';

const SCOPE_IDENTITY = ['openid', 'profile', 'email'];
const SCOPE_PLAN = ['offline_access', 'resource.invoke', 'chatgpt.tokens.use.direct'];
const SCOPE_ALL = [...SCOPE_IDENTITY, ...SCOPE_PLAN];

/* ---------- Discovery ---------- */

/* Caches sind pro fetch-Implementierung getrennt: Tests, alternative Clients
 * und parallele Hosts dürfen sich nicht gegenseitig Discovery-Dokumente oder
 * Schlüssel unterschieben. WeakMap, damit nichts am Leben bleibt. */
const discoveryCaches = new WeakMap();

async function discover(issuer = ISSUER, fetchImpl = fetch) {
  const base = String(issuer || ISSUER).replace(/\/+$/, '');
  const hit = discoveryCaches.get(fetchImpl);
  if (hit && hit.issuer === base) return hit;
  const res = await fetchImpl(`${base}/.well-known/openid-configuration`);
  if (!res.ok) throw new Error(`OpenID-Discovery fehlgeschlagen (${res.status})`);
  const j = await res.json();
  if (!j.authorization_endpoint || !j.token_endpoint) {
    throw new Error('Discovery-Dokument unvollständig (authorization_endpoint/token_endpoint fehlen)');
  }
  const doc = {
    issuer: base,
    authorizationEndpoint: j.authorization_endpoint,
    tokenEndpoint: j.token_endpoint,
    jwksUri: j.jwks_uri || `${base}/.well-known/jwks.json`,
    resource: j.resource || RESOURCE,
  };
  discoveryCaches.set(fetchImpl, doc);
  return doc;
}

/* ---------- PKCE / Zustand ---------- */

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomToken(bytes = 32) {
  return b64url(crypto.randomBytes(bytes));
}

/* PKCE: verifier (43+ Zeichen base64url) + S256-Challenge. */
function pkce() {
  const verifier = randomToken(48);
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  return { verifier, challenge, method: 'S256' };
}

/* ---------- Autorisierungs-URL ---------- */

/* `newRegistration` schaltet auf den Einstiegspunkt der dynamischen
 * Registrierung um. Die ausgestellte client_id wird NIE durchgereicht. */
function buildAuthorizeUrl(opts) {
  const o = opts || {};
  const d = o.discovery || {};
  const endpoint = d.authorizationEndpoint || `${ISSUER}/api/accounts/authorize`;
  const params = new URLSearchParams();

  if (o.newRegistration) {
    params.set('client_id', DYNAMIC_CLIENT);
    if (o.agentName) params.set('agent_name_hint', o.agentName);
  } else {
    if (!o.clientId) throw new Error('client_id fehlt (erstmalig mit newRegistration anmelden)');
    params.set('client_id', o.clientId);
    // Wiederverwendung derselben Registrierung, ohne die ID zu überschreiben.
    if (o.idTokenHint) params.set('id_token_hint', o.idTokenHint);
    if (o.loginHint) params.set('login_hint', o.loginHint);
  }
  params.set('ext_agent_host_id', o.hostId || '');
  params.set('response_type', 'code');
  params.set('redirect_uri', o.redirectUri);
  params.set('scope', (o.scopes && o.scopes.length ? o.scopes : SCOPE_ALL).join(' '));
  params.set('resource', d.resource || RESOURCE);
  params.set('state', o.state);
  params.set('nonce', o.nonce);
  params.set('code_challenge_method', (o.pkce && o.pkce.method) || 'S256');
  params.set('code_challenge', (o.pkce && o.pkce.challenge) || '');
  return `${endpoint}?${params.toString()}`;
}

/* ---------- Token-Endpunkt ---------- */

function scopesFromResponse(j) {
  const raw = j && j.scope != null ? String(j.scope) : '';
  return raw.split(/[\s+]+/).map((s) => s.trim()).filter(Boolean);
}

async function postToken(discovery, form, fetchImpl = fetch) {
  const res = await fetchImpl(discovery.tokenEndpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams(form).toString(),
  });
  const text = await res.text().catch(() => '');
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!res.ok) {
    const code = (data && (data.error || data.code)) || res.status;
    const desc = (data && (data.error_description || data.message)) || text || 'unbekannt';
    const err = new Error(`Token-Endpunkt: ${code} – ${desc}`);
    err.code = code;
    err.status = res.status;
    throw err;
  }
  return data || {};
}

/* Code tauschen. Ohne client_secret – dieser Flow ist ein öffentlicher Client.
 * `invalid_grant` heißt: abgelaufener Code, dann mit BEIBEHALTENER
 * client_id eine neue Autorisierung starten (nicht dynamic_agent_client). */
async function exchangeCode(opts) {
  const o = opts || {};
  const d = o.discovery || await discover();
  // Bei Neuregistrierung die ausgestellte ID verwenden, nie dynamic_agent_client.
  const clientId = o.issuedClientId || o.clientId;
  if (!clientId) throw new Error('ausgestellte client_id fehlt');
  if (clientId === DYNAMIC_CLIENT) throw new Error('dynamic_agent_client darf nicht getauscht werden');
  return postToken(d, {
    grant_type: 'authorization_code',
    client_id: clientId,
    code: o.code,
    code_verifier: o.verifier,
    redirect_uri: o.redirectUri,
    resource: d.resource || RESOURCE,
  }, o.fetchImpl);
}

async function refreshTokens(opts) {
  const o = opts || {};
  const d = o.discovery || await discover();
  if (!o.refreshToken) throw new Error('kein Refresh-Token gespeichert');
  return postToken(d, {
    grant_type: 'refresh_token',
    client_id: o.clientId,
    refresh_token: o.refreshToken,
    resource: d.resource || RESOURCE,
  }, o.fetchImpl);
}

/* ---------- ID-Token prüfen ---------- */

function decodeSegment(seg) {
  return JSON.parse(Buffer.from(String(seg).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
}

/* JWKS holen und nach `kid` auflösen (pro fetch-Implementierung gecacht). */
const jwksCaches = new WeakMap();

async function jwkFor(kid, jwksUri, fetchImpl = fetch) {
  const cached = jwksCaches.get(fetchImpl);
  const fresh = cached && cached.uri === jwksUri && (Date.now() - cached.at) < 10 * 60 * 1000;
  let keys;
  if (fresh) {
    keys = cached.keys;
  } else {
    const res = await fetchImpl(jwksUri);
    if (!res.ok) throw new Error(`JWKS nicht abrufbar (${res.status})`);
    const j = await res.json();
    keys = Array.isArray(j.keys) ? j.keys : [];
    jwksCaches.set(fetchImpl, { uri: jwksUri, at: Date.now(), keys });
  }
  const hit = keys.find((k) => k.kid === kid)
    || (kid ? null : (keys.length === 1 ? keys[0] : null))
    || keys[0];
  if (!hit) throw new Error(`kein passender JWKS-Schlüssel für kid=${kid || '(ohne)'}`);
  return hit;
}

/* Prüft Signatur (RS256/ES256 über node:crypto), iss, aud == client_id, exp
 * und nonce. Wirft bei jedem Fehler – der Aufrufer darf nicht weiterlaufen,
 * wenn die Identität unbestätigt ist. */
async function verifyIdToken(opts) {
  const o = opts || {};
  const token = String(o.idToken || '');
  if (!token) throw new Error('kein id_token in der Token-Antwort');
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('id_token ist kein JWT');

  const header = decodeSegment(parts[0]);
  const payload = decodeSegment(parts[1]);
  const jwksUri = o.jwksUri || `${ISSUER}/.well-known/jwks.json`;
  const jwk = await jwkFor(header.kid, jwksUri, o.fetchImpl || fetch);

  const alg = header.alg || 'RS256';
  const data = Buffer.from(`${parts[0]}.${parts[1]}`, 'utf8');
  const sig = Buffer.from(String(parts[2]).replace(/-/g, '+').replace(/_/g, '/'), 'base64');

  if (alg.startsWith('RS')) {
    const key = crypto.createPublicKey({ key: jwk, format: 'jwk' });
    const ok = crypto.verify('RSA-SHA256', data, key, sig);
    if (!ok) throw new Error('id_token: Signatur ungültig');
  } else if (alg.startsWith('ES')) {
    const key = crypto.createPublicKey({ key: jwk, format: 'jwk' });
    const size = (alg === 'ES256' ? 32 : 48);
    const r = BigInt('0x' + Buffer.from(sig.slice(0, size)).toString('hex') || '0');
    const s = BigInt('0x' + Buffer.from(sig.slice(size, size * 2)).toString('hex') || '0');
    // JWS nutzt R||S, node erwartet DER – hier über die kompakte Form hinaus.
    const der = encodeEcdsaDer(r, s, size * 8);
    if (!crypto.verify('sha256', data, { key, dsaEncoding: 'der' }, der)) {
      throw new Error('id_token: Signatur ungültig');
    }
  } else {
    throw new Error(`id_token: nicht unterstütztes Verfahren ${alg}`);
  }

  const expectedIssuer = o.issuer || ISSUER;
  if (payload.iss !== expectedIssuer) {
    throw new Error(`id_token: falscher Aussteller (${payload.iss})`);
  }
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (o.clientId && !aud.includes(o.clientId)) {
    throw new Error('id_token: aud passt nicht zur ausgestellten client_id');
  }
  const nowSec = Math.floor(Date.now() / 1000) - (o.clockToleranceSec == null ? 5 : o.clockToleranceSec);
  if (typeof payload.exp === 'number' && payload.exp < nowSec) {
    throw new Error('id_token: abgelaufen');
  }
  if (o.nonce && payload.nonce !== o.nonce) {
    throw new Error('id_token: nonce stimmt nicht (Antwort gehört zu einer anderen Anfrage)');
  }
  if (typeof payload.sub !== 'string' || !payload.sub) {
    throw new Error('id_token: kein sub (Konto nicht bestimmbar)');
  }
  return payload;
}

/* ECDSA: kompaktes R||S -> DER-Sequenz, damit node die Signatur prüfen kann. */
function encodeEcdsaDer(r, s, bits) {
  const len = bits / 8;
  const body = Buffer.concat([intToDer(r, len), intToDer(s, len)]);
  return Buffer.concat([Buffer.from([0x30, body.length]), body]);
}
function intToDer(value, len) {
  let hex = value.toString(16);
  if (hex.length % 2) hex = '0' + hex;
  let buf = Buffer.from(hex, 'hex');
  if (buf[0] & 0x80) buf = Buffer.concat([Buffer.from([0]), buf]);
  if (buf.length < len) buf = Buffer.concat([Buffer.alloc(len - buf.length), buf]);
  return Buffer.concat([Buffer.from([0x02, buf.length]), buf]);
}

/* ---------- Ergebnis einer Anmeldung ---------- */

/* Aus Token-Antwort + geprüftem ID-Token einen Credentials-Datensatz bauen.
 *
 * Maßgeblich für die Freigabe sind die vom Token-Endpunkt TATSÄCHLICH
 * gewährten Scopes – ein gültiges ID-Token allein erlaubt keine
 * Plan-Nutzung. Antwortet der Endpunkt ohne `scope`, gilt der angeforderte
 * Satz als Fallback (dann `scopes_from_response: false`, damit UI und
 * Diagnose den Unterschied sehen).
 */
function buildRecord(o) {
  const claims = o.claims || {};
  const token = o.token || {};
  const granted = scopesFromResponse(token);
  const fromResponse = granted.length > 0;
  const scopes = fromResponse
    ? granted
    : (Array.isArray(o.requestedScopes) ? o.requestedScopes.map(String) : []);
  const planAuthorized = scopes.includes('chatgpt.tokens.use.direct');
  const expiresIn = Number(token.expires_in) || 0;
  return {
    client_id: String(o.clientId || ''),
    ext_agent_host_id: String(o.hostId || ''),
    sub: String(claims.sub || ''),
    email: String(claims.email || ''),
    id_token: String(token.id_token || ''),
    access_token: String(token.access_token || ''),
    refresh_token: String(token.refresh_token || ''),
    token_type: String(token.token_type || 'Bearer'),
    expires_at: expiresIn ? Date.now() + expiresIn * 1000 : 0,
    scopes,
    plan_authorized: planAuthorized,
    scopes_from_response: fromResponse,
    saved_at: new Date().toISOString(),
  };
}

module.exports = {
  ISSUER,
  API_BASE,
  RESOURCE,
  DYNAMIC_CLIENT,
  SCOPE_IDENTITY,
  SCOPE_PLAN,
  SCOPE_ALL,
  discover,
  b64url,
  randomToken,
  pkce,
  buildAuthorizeUrl,
  postToken,
  exchangeCode,
  refreshTokens,
  verifyIdToken,
  scopesFromResponse,
  buildRecord,
};