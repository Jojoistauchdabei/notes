'use strict';
/* Federwerk: Stundenplan über WebUntis (JSON-RPC).
 *
 * Der Browser spricht nie direkt mit WebUntis: WebUntis erlaubt kein CORS,
 * und die Zugangsdaten würden sonst im Browser landen. Stattdessen holt der
 * Server die Stunden und speichert die Zugangsdaten pro Nutzer verschlüsselt
 * auf der lokalen Platte (AES-256-GCM, Schlüssel aus FW_SESSION_SECRET bzw.
 * einer lokalen Schlüsseldatei mit Rechten 0600).
 *
 * Wichtig für den Betrieb gegen fremde Server:
 * - nur HTTPS (HTTP nur für Loopback-Tests mit FW_WEBUNTIS_ALLOW_LOCAL=1),
 * - DNS-Prüfung gegen private/link-lokale Adressen (SSRF),
 * - keine Redirects, kurze Timeouts, begrenzte Antwortgröße,
 * - Sitzung und Stundenplan werden kurz gecacht, damit nicht jede Ansicht
 *   eine neue Anmeldung beim Schulserver auslöst.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const dns = require('node:dns').promises;
const db = require('./db.js');

const DATA_DIR = db.DATA_DIR;
const STORE_DIR = path.join(DATA_DIR, 'webuntis');
const REQUEST_TIMEOUT_MS = Number(process.env.FW_WEBUNTIS_TIMEOUT_MS || 12000);
const SESSION_MS = Number(process.env.FW_WEBUNTIS_SESSION_MS || 8 * 60 * 1000);
const CACHE_MS = Number(process.env.FW_WEBUNTIS_CACHE_MS || 60 * 1000);
const TIME_ZONE = process.env.FW_TIMEZONE || 'Europe/Berlin';
const MAX_RANGE_DAYS = 14;
const MAX_LESSONS = 2000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_SESSIONS = 2000;
const MAX_CACHE = 2000;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

function httpError(status, message, code) {
  const e = new Error(message);
  e.status = status;
  if (code) e.code = code;
  return e;
}
const badRequest = (message, code) => httpError(400, message, code || 'invalid_input');

function allowLocal() {
  return process.env.FW_WEBUNTIS_ALLOW_LOCAL === '1';
}

function isLocalHostname(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  return LOCAL_HOSTS.has(h);
}

/* ------------------------------------------------------------------ */
/* Verschlüsselte Ablage pro Nutzer                                    */

let cachedKey = null;
let cachedKeySource = null;

function encryptionKey() {
  const secret = process.env.FW_SESSION_SECRET || '';
  if (cachedKey && cachedKeySource === secret) return cachedKey;

  let material;
  if (secret) {
    material = Buffer.from(secret, 'utf8');
  } else {
    fs.mkdirSync(STORE_DIR, { recursive: true, mode: 0o700 });
    const keyFile = path.join(STORE_DIR, '.key');
    try {
      material = fs.readFileSync(keyFile);
    } catch {
      const fresh = crypto.randomBytes(32);
      try {
        fs.writeFileSync(keyFile, fresh, { mode: 0o600, flag: 'wx' });
        material = fresh;
      } catch {
        try { material = fs.readFileSync(keyFile); }
        catch { throw httpError(500, 'WebUntis-Schlüssel konnte nicht angelegt werden.'); }
      }
    }
  }
  cachedKey = crypto.scryptSync(material, 'federwerk-webuntis-v1', 32);
  cachedKeySource = secret;
  return cachedKey;
}

function configFile(userId) {
  const name = crypto.createHash('sha256').update(String(userId)).digest('hex');
  return path.join(STORE_DIR, name + '.json');
}

function prefsFile(userId) {
  const name = crypto.createHash('sha256').update(String(userId)).digest('hex');
  return path.join(STORE_DIR, name + '.prefs.json');
}

const GONG_DESIGNS = ['auto', 'hell', 'dunkel', 'schwarz', 'mitternacht', 'ozean', 'wald', 'abendrot', 'glas', 'eigen'];
const DEFAULT_PREFS = Object.freeze({ enabled: true, lessonTimer: false, gongEnabled: false, gongDesign: 'auto' });

function loadPrefs(userId) {
  let raw;
  try { raw = fs.readFileSync(prefsFile(userId), 'utf8'); }
  catch (e) {
    if (e && e.code === 'ENOENT') return { ...DEFAULT_PREFS };
    throw e;
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_PREFS };
    return {
      enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : DEFAULT_PREFS.enabled,
      lessonTimer: typeof parsed.lessonTimer === 'boolean' ? parsed.lessonTimer : DEFAULT_PREFS.lessonTimer,
      gongEnabled: typeof parsed.gongEnabled === 'boolean' ? parsed.gongEnabled : DEFAULT_PREFS.gongEnabled,
      gongDesign: GONG_DESIGNS.includes(parsed.gongDesign) ? parsed.gongDesign : DEFAULT_PREFS.gongDesign,
    };
  } catch { return { ...DEFAULT_PREFS }; }
}

function writeJsonAtomic(file, value, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + '.' + crypto.randomBytes(8).toString('hex');
  try {
    fs.writeFileSync(temp, typeof value === 'string' ? value : JSON.stringify(value), { mode: mode || 0o600 });
    fs.renameSync(temp, file);
    try { fs.chmodSync(file, mode || 0o600); } catch { /* Windows */ }
  } finally {
    try { fs.rmSync(temp, { force: true }); } catch { /* ignore */ }
  }
}

function savePrefs(userId, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw badRequest('Ungültige Einstellungen für den Stundenplan.');
  }
  const next = loadPrefs(userId);
  if ('enabled' in input) {
    if (typeof input.enabled !== 'boolean') throw badRequest('Ungültiger Wert für die Stundenplan-Aktivierung.');
    next.enabled = input.enabled;
  }
  if ('lessonTimer' in input) {
    if (typeof input.lessonTimer !== 'boolean') throw badRequest('Ungültiger Wert für den Stundentimer.');
    next.lessonTimer = input.lessonTimer;
  }
  if ('gongEnabled' in input) {
    if (typeof input.gongEnabled !== 'boolean') throw badRequest('Ungültiger Wert für die Gong-Ansichten.');
    next.gongEnabled = input.gongEnabled;
  }
  if ('gongDesign' in input) {
    if (typeof input.gongDesign !== 'string' || !GONG_DESIGNS.includes(input.gongDesign)) throw badRequest('Ungültiges Gong-Design.');
    next.gongDesign = input.gongDesign;
  }
  writeJsonAtomic(prefsFile(userId), next, 0o600);
  if (next.enabled === false) invalidateUser(userId);
  return next;
}

function encryptConfig(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return {
    v: 1,
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
  };
}

function decryptConfig(envelope) {
  try {
    if (!envelope || envelope.v !== 1 || !envelope.iv || !envelope.tag || !envelope.data) return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(envelope.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
    const plain = Buffer.concat([
      decipher.update(Buffer.from(envelope.data, 'base64')),
      decipher.final(),
    ]).toString('utf8');
    const obj = JSON.parse(plain);
    if (!obj || typeof obj !== 'object') return null;
    if (typeof obj.server !== 'string' || typeof obj.school !== 'string' ||
        typeof obj.username !== 'string' || typeof obj.password !== 'string') return null;
    return obj;
  } catch {
    // Falscher Schlüssel, kaputte Datei oder manipulierte Daten: wie
    // "nicht eingerichtet" behandeln, statt den Server mit einem 500 zu
    // blockieren. Der Nutzer kann die Verbindung neu einrichten.
    return null;
  }
}

function loadConfig(userId) {
  let raw;
  try { raw = fs.readFileSync(configFile(userId), 'utf8'); }
  catch (e) {
    if (e && e.code === 'ENOENT') return null;
    throw e;
  }
  try { return decryptConfig(JSON.parse(raw)); }
  catch { return null; }
}

function publicConfig(config, prefs) {
  const p = prefs || { ...DEFAULT_PREFS };
  if (!config) return { configured: false, enabled: p.enabled, lessonTimer: p.lessonTimer, gongEnabled: p.gongEnabled, gongDesign: p.gongDesign };
  return {
    configured: true,
    enabled: p.enabled,
    lessonTimer: p.lessonTimer,
    gongEnabled: p.gongEnabled,
    gongDesign: p.gongDesign,
    server: config.server,
    school: config.school,
    username: config.username,
    updatedAt: Number(config.updatedAt) || null,
  };
}

function configView(userId) {
  return publicConfig(loadConfig(userId), loadPrefs(userId));
}

/* ------------------------------------------------------------------ */
/* Eingabe validieren                                                  */

function normalizeServer(raw) {
  let value = String(raw == null ? '' : raw).trim();
  if (!value) throw badRequest('WebUntis-Server fehlt.');
  if (value.length > 300) throw badRequest('WebUntis-Server ist zu lang.');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) value = 'https://' + value;
  let u;
  try { u = new URL(value); } catch { throw badRequest('Ungültige WebUntis-Server-Adresse.'); }
  if (u.username || u.password) throw badRequest('Die Server-Adresse darf keine Zugangsdaten enthalten.');
  if (u.search || u.hash) throw badRequest('Die Server-Adresse darf keine Parameter enthalten.');
  const local = isLocalHostname(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local && allowLocal())) {
    throw badRequest('WebUntis-Server muss eine HTTPS-Adresse sein.');
  }
  if (!u.hostname || u.hostname.length > 253) throw badRequest('Ungültiger WebUntis-Server.');
  const pathname = u.pathname.replace(/\/+$/, '');
  if (pathname && !/^\/WebUntis(?:\/jsonrpc\.do)?$/i.test(pathname)) {
    throw badRequest('Bitte nur die Server-Adresse angeben, z. B. https://schule.webuntis.com.');
  }
  return u.origin;
}

function normalizeSchool(raw) {
  const value = String(raw == null ? '' : raw).trim();
  if (!value) throw badRequest('Schule (Login-Name) fehlt.');
  if (value.length > 100) throw badRequest('Schulname ist zu lang.');
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value)) throw badRequest('Ungültiger Schulname (Login-Name).');
  return value;
}

function normalizeUsername(raw) {
  const value = String(raw == null ? '' : raw).trim();
  if (!value) throw badRequest('Benutzername fehlt.');
  if (value.length > 200 || /[\u0000-\u001f\u007f]/.test(value)) throw badRequest('Ungültiger Benutzername.');
  return value;
}

function normalizePassword(raw) {
  const value = String(raw == null ? '' : raw);
  if (!value) throw badRequest('Passwort fehlt.');
  if (value.length > 500) throw badRequest('Passwort ist zu lang.');
  return value;
}

function normalizeConfigInput(input, existing) {
  const b = input && typeof input === 'object' ? input : {};
  const pick = (key) => {
    if (b[key] !== undefined && b[key] !== null && String(b[key]).trim() !== '') return b[key];
    return existing ? existing[key] : undefined;
  };
  const server = normalizeServer(pick('server'));
  const school = normalizeSchool(pick('school'));
  const username = normalizeUsername(pick('username'));
  let password;
  if (typeof b.password === 'string' && b.password.length) password = normalizePassword(b.password);
  else if (existing && existing.password) password = existing.password;
  else throw badRequest('Passwort fehlt.');
  return { server, school, username, password };
}

/* ------------------------------------------------------------------ */
/* SSRF-Schutz                                                         */

function isPrivateIPv4(ip) {
  const p = String(ip).split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b, c] = p;
  return a === 0 || a === 10 || a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224;
}

function isPrivateIPv6(ip) {
  const s = String(ip).toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  if (s === '::' || s === '::1') return true;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (mapped) return isPrivateIPv4(mapped[1]);
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(s);
  if (hex) {
    const hi = parseInt(hex[1], 16), lo = parseInt(hex[2], 16);
    return isPrivateIPv4([hi >> 8, hi & 255, lo >> 8, lo & 255].join('.'));
  }
  return /^(?:fc|fd|fe8|fe9|fea|feb|ff)/.test(s) || /^2001:db8:/.test(s);
}

async function assertSafeHost(server) {
  const u = new URL(server);
  const hostname = u.hostname.replace(/^\[|\]$/g, '');
  if (allowLocal() && isLocalHostname(hostname)) return;
  let records;
  try { records = await dns.lookup(hostname, { all: true, verbatim: true }); }
  catch { throw httpError(502, 'WebUntis-Server nicht gefunden. Bitte Server-Adresse prüfen.', 'webuntis_dns'); }
  if (!records.length) throw httpError(502, 'WebUntis-Server nicht gefunden.', 'webuntis_dns');
  for (const record of records) {
    const address = record.address || '';
    const bad = address.includes(':') ? isPrivateIPv6(address) : isPrivateIPv4(address);
    if (bad) throw httpError(400, 'WebUntis-Server-Adresse ist nicht erlaubt.', 'webuntis_ssrf');
  }
}

/* ------------------------------------------------------------------ */
/* JSON-RPC-Transport                                                  */

function rpcEndpoint(server, school) {
  return server + '/WebUntis/jsonrpc.do?school=' + encodeURIComponent(school);
}

async function readTextLimited(response, limit) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    total += value ? value.length : 0;
    if (total > limit) {
      try { await reader.cancel(); } catch { /* ignore */ }
      throw httpError(502, 'WebUntis-Antwort ist zu gross.', 'webuntis_upstream');
    }
    if (value) chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString('utf8');
}

function extractSessionId(response, result) {
  let cookieHeader = '';
  try {
    if (typeof response.headers.getSetCookie === 'function') {
      cookieHeader = response.headers.getSetCookie().join('; ');
    }
  } catch { /* ignore */ }
  if (!cookieHeader) cookieHeader = response.headers.get('set-cookie') || '';
  const match = /(?:^|[;,\s])JSESSIONID="?([^";,\s]+)/i.exec(cookieHeader);
  if (match) return match[1];
  if (result && typeof result.sessionId === 'string' && /^[A-Za-z0-9._-]{1,200}$/.test(result.sessionId)) {
    return result.sessionId;
  }
  return '';
}

async function rawRpc(config, method, params, sessionId, timeoutMs) {
  await assertSafeHost(config.server);
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (sessionId) headers.Cookie = 'JSESSIONID=' + sessionId;
  let response;
  try {
    response = await fetch(rpcEndpoint(config.server, config.school), {
      method: 'POST',
      headers,
      body: JSON.stringify({
        id: 'federwerk-' + crypto.randomBytes(6).toString('hex'),
        method,
        params: params || {},
        jsonrpc: '2.0',
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs || REQUEST_TIMEOUT_MS),
    });
  } catch (e) {
    if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) {
      throw httpError(504, 'WebUntis antwortet nicht (Zeitüberschreitung).', 'webuntis_timeout');
    }
    throw httpError(502, 'WebUntis ist nicht erreichbar.', 'webuntis_unreachable');
  }
  if (response.status === 401 || response.status === 403) {
    try { await response.body?.cancel(); } catch { /* ignore */ }
    throw httpError(422, 'WebUntis-Anmeldung fehlgeschlagen. Server, Schule, Benutzername und Passwort prüfen.', 'webuntis_auth');
  }
  if (!response.ok) {
    try { await response.body?.cancel(); } catch { /* ignore */ }
    throw httpError(502, 'WebUntis antwortet mit HTTP ' + response.status + '.', 'webuntis_upstream');
  }
  const text = await readTextLimited(response, MAX_RESPONSE_BYTES);
  let payload;
  try { payload = JSON.parse(text); }
  catch { throw httpError(502, 'WebUntis liefert keine gültige Antwort.', 'webuntis_protocol'); }
  if (!payload || typeof payload !== 'object') {
    throw httpError(502, 'WebUntis liefert keine gültige Antwort.', 'webuntis_protocol');
  }
  const newSessionId = extractSessionId(response, payload.result);
  if (payload.error) {
    const err = payload.error;
    const message = err && err.message ? String(err.message).slice(0, 200) : '';
    const e = httpError(502, 'WebUntis meldet einen Fehler' + (message ? ': ' + message : '.'), 'webuntis_rpc');
    e.rpcCode = err && err.code;
    e.rpcMessage = message;
    throw e;
  }
  if (!('result' in payload)) {
    throw httpError(502, 'WebUntis liefert keine gültige Antwort.', 'webuntis_protocol');
  }
  return { result: payload.result, sessionId: newSessionId };
}

async function authenticate(config) {
  try {
    const { result, sessionId } = await rawRpc(config, 'authenticate', {
      user: config.username,
      password: config.password,
      client: 'Federwerk',
    });
    if (!sessionId) throw httpError(502, 'WebUntis hat keine Sitzung geliefert.', 'webuntis_protocol');
    const personId = Number(result && result.personId);
    const personType = Number(result && result.personType);
    if (!Number.isFinite(personId) || personId <= 0 || ![2, 5].includes(personType)) {
      throw httpError(502, 'WebUntis hat keine gültigen Benutzerdaten geliefert.', 'webuntis_protocol');
    }
    return { sessionId, personId, personType };
  } catch (e) {
    if (e && e.code === 'webuntis_auth') throw e;
    if (e && e.code === 'webuntis_rpc') {
      throw httpError(422, 'WebUntis-Anmeldung fehlgeschlagen. Server, Schule, Benutzername und Passwort prüfen.', 'webuntis_auth');
    }
    throw e;
  }
}

async function logoutSession(config, sessionId) {
  if (!sessionId) return;
  try { await rawRpc(config, 'logout', {}, sessionId, 3000); }
  catch { /* Aufräumen ist beste Mühe; die Sitzung läuft ohnehin ab. */ }
}

function isAuthRpcError(error) {
  if (!error || error.code === 'webuntis_auth') return true;
  if (error.code !== 'webuntis_rpc') return false;
  if (error.rpcCode === -8509) return true;
  return /not\s+authenticated|not\s+logged|session|login|auth/i.test(String(error.rpcMessage || ''));
}

/* ------------------------------------------------------------------ */
/* Sitzungs- und Stundenplan-Cache                                     */

const sessions = new Map();
const timetableCache = new Map();
const inflight = new Map();

function configFingerprint(config) {
  return crypto.createHash('sha256')
    .update([config.server, config.school, config.username, config.password].join('\n'))
    .digest('hex');
}

function pruneMap(map, limit) {
  if (map.size <= limit) return;
  const now = Date.now();
  for (const [key, value] of map) {
    if (!value || !value.until || value.until <= now) map.delete(key);
  }
  while (map.size > limit) map.delete(map.keys().next().value);
}

function invalidateUser(userId) {
  sessions.delete(userId);
  const prefix = String(userId) + '|';
  for (const key of timetableCache.keys()) {
    if (key.startsWith(prefix)) timetableCache.delete(key);
  }
}

async function getSession(userId, config, force) {
  const fingerprint = configFingerprint(config);
  const cached = sessions.get(userId);
  if (!force && cached && cached.fingerprint === fingerprint && cached.until > Date.now()) return cached;
  const auth = await authenticate(config);
  const entry = { fingerprint, ...auth, until: Date.now() + SESSION_MS };
  pruneMap(sessions, MAX_SESSIONS);
  sessions.set(userId, entry);
  return entry;
}

async function callWithSession(userId, config, method, buildParams) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const session = await getSession(userId, config, attempt > 0);
    const params = typeof buildParams === 'function' ? buildParams(session) : buildParams;
    try {
      const { result } = await rawRpc(config, method, params, session.sessionId);
      return result;
    } catch (e) {
      // Auch ein HTTP 401/403 auf eine Datenabfrage ist hier eine
      // abgelaufene Sitzung (nicht die gerade eben erfolgreiche Anmeldung):
      // einmal neu anmelden und die Abfrage wiederholen.
      if (isAuthRpcError(e)) {
        sessions.delete(userId);
        if (attempt === 0) continue;
        throw httpError(422, 'WebUntis-Anmeldung fehlgeschlagen oder Sitzung abgelaufen. Bitte Zugangsdaten prüfen.', 'webuntis_auth');
      }
      throw e;
    }
  }
  throw httpError(502, 'WebUntis-Anfrage fehlgeschlagen.', 'webuntis_upstream');
}

/* ------------------------------------------------------------------ */
/* Normalisierung + Datums-/Zeithelfer                                 */

function pad2(n) { return String(n).padStart(2, '0'); }

function normalizeLessonDate(value) {
  let s = value == null ? '' : String(value).trim();
  if (/^\d{8}$/.test(s)) s = s.slice(0, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6, 8);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return '';
  const d = new Date(s + 'T00:00:00Z');
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) return '';
  return s;
}

function parseDate(value, fallback) {
  if (value == null || value === '') return fallback;
  const normalized = normalizeLessonDate(value);
  if (!normalized) throw badRequest('Ungültiges Datum. Erwartet wird JJJJ-MM-TT.');
  return normalized;
}

function normalizeTime(value) {
  if (value == null || value === '') return '';
  const s = String(value).trim();
  if (!/^\d{1,4}$/.test(s)) return '';
  const digits = s.padStart(4, '0');
  const hh = Number(digits.slice(0, 2));
  const mm = Number(digits.slice(2));
  if (hh > 23 || mm > 59) return '';
  return pad2(hh) + ':' + pad2(mm);
}

function minutesOf(time) {
  const match = /^(\d{2}):(\d{2})$/.exec(String(time || ''));
  if (!match) return -1;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h > 23 || m > 59) return -1;
  return h * 60 + m;
}

function cleanText(value, max) {
  let s;
  if (value == null) s = '';
  else if (typeof value === 'object') s = elementName(value);
  else s = String(value);
  s = s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  return s.slice(0, max || 400);
}

function elementName(value) {
  if (value == null) return '';
  if (typeof value === 'string' || typeof value === 'number') return String(value).trim();
  if (Array.isArray(value)) return value.map(elementName).filter(Boolean).join(', ');
  if (typeof value === 'object') {
    for (const key of ['longname', 'longName', 'long', 'name', 'displayName', 'text', 'id']) {
      if (value[key] != null && String(value[key]).trim() !== '') return String(value[key]).trim();
    }
  }
  return '';
}

function joinNames(value) {
  return cleanText(value, 300);
}

function normalizeLessons(rawList, from, to) {
  const out = [];
  if (!Array.isArray(rawList)) return out;
  for (const raw of rawList) {
    if (out.length >= MAX_LESSONS) break;
    if (!raw || typeof raw !== 'object') continue;
    const date = normalizeLessonDate(raw.date);
    if (!date || (from && date < from) || (to && date > to)) continue;
    const start = normalizeTime(raw.startTime);
    const end = normalizeTime(raw.endTime);
    if (!start || !end) continue;
    const startMinute = minutesOf(start);
    const endMinute = minutesOf(end);
    if (startMinute < 0 || endMinute < 0) continue;

    const subject = joinNames(raw.su) || 'Unterricht';
    const code = cleanText(raw.code, 40).toLowerCase();
    const cancelled = /cancel/i.test(code);
    const irregular = /irregular/i.test(code);
    const substText = cleanText(raw.substText, 400);
    const info = cleanText(raw.info, 400);
    const notes = [];
    if (substText) notes.push(substText);
    if (info && info !== substText) notes.push(info);
    const id = raw.id != null && String(raw.id).trim() ? String(raw.id).trim().slice(0, 80)
      : date + '-' + start.replace(':', '') + '-' + end.replace(':', '') + '-' + out.length;

    out.push({
      uid: [date, start, end, id, subject].join('|'),
      id,
      date,
      start,
      end,
      startMinute,
      endMinute,
      subject: subject.slice(0, 200),
      teachers: joinNames(raw.te),
      rooms: joinNames(raw.ro),
      classes: joinNames(raw.kl),
      lessonText: cleanText(raw.lstext, 300),
      lessonNumber: cleanText(raw.lsnumber, 80),
      studentGroup: joinNames(raw.sg),
      note: notes.join(' · ').slice(0, 600),
      code,
      cancelled,
      irregular,
    });
  }
  out.sort((a, b) =>
    a.date.localeCompare(b.date) ||
    a.start.localeCompare(b.start) ||
    a.end.localeCompare(b.end) ||
    a.subject.localeCompare(b.subject));
  return out;
}

function dateTimeInZone(date, timeZone) {
  const dt = date instanceof Date ? date : new Date(date);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timeZone || TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(dt);
  const get = (type) => {
    const part = parts.find((p) => p.type === type);
    return part ? part.value : '';
  };
  return {
    date: get('year') + '-' + get('month') + '-' + get('day'),
    time: get('hour') + ':' + get('minute'),
  };
}

function todayInZone(timeZone) {
  return dateTimeInZone(new Date(), timeZone || TIME_ZONE).date;
}

function currentAndNext(lessons, now, timeZone) {
  const dt = now instanceof Date ? now : (now ? new Date(now) : new Date());
  const zoned = dateTimeInZone(dt, timeZone || TIME_ZONE);
  const nowMinute = minutesOf(zoned.time);
  const today = (Array.isArray(lessons) ? lessons : [])
    .filter((l) => l && l.date === zoned.date)
    .slice()
    .sort((a, b) => String(a.start).localeCompare(String(b.start)));
  let current = null;
  let next = null;
  for (const lesson of today) {
    if (lesson.cancelled) continue;
    const start = Number.isFinite(lesson.startMinute) ? lesson.startMinute : minutesOf(lesson.start);
    const end = Number.isFinite(lesson.endMinute) ? lesson.endMinute : minutesOf(lesson.end);
    if (start < 0 || end < 0) continue;
    if (start <= nowMinute && nowMinute < end) current = lesson;
    if (start > nowMinute && !next) next = lesson;
  }
  return { date: zoned.date, time: zoned.time, current, next };
}

function eachDate(from, to) {
  const dates = [];
  const start = new Date(from + 'T00:00:00Z');
  const end = new Date(to + 'T00:00:00Z');
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) return dates;
  for (let d = start; d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    dates.push(d.toISOString().slice(0, 10));
  }
  return dates;
}

function buildDays(from, to, lessons) {
  const byDate = new Map();
  for (const date of eachDate(from, to)) byDate.set(date, []);
  for (const lesson of lessons) {
    if (!byDate.has(lesson.date)) byDate.set(lesson.date, []);
    byDate.get(lesson.date).push(lesson);
  }
  return Array.from(byDate.keys()).sort().map((date) => ({ date, lessons: byDate.get(date) }));
}

/* ------------------------------------------------------------------ */
/* Öffentliche Operationen                                             */

function getConfig(userId) {
  return configView(userId);
}

function savePreferences(userId, input) {
  savePrefs(userId, input);
  return configView(userId);
}

async function saveConfig(userId, input) {
  const existing = loadConfig(userId);
  const config = normalizeConfigInput(input, existing);
  const auth = await authenticate(config);
  await logoutSession(config, auth.sessionId);
  const stored = { ...config, updatedAt: Date.now() };
  writeJsonAtomic(configFile(userId), JSON.stringify(encryptConfig(stored)), 0o600);
  invalidateUser(userId);
  return configView(userId);
}

async function testConfig(userId, input) {
  const existing = loadConfig(userId);
  const config = normalizeConfigInput(input, existing);
  const auth = await authenticate(config);
  await logoutSession(config, auth.sessionId);
  return { ok: true };
}

async function deleteConfig(userId) {
  const existing = loadConfig(userId);
  if (existing) {
    const session = sessions.get(userId);
    if (session && session.fingerprint === configFingerprint(existing)) {
      await logoutSession(existing, session.sessionId);
    }
    try { fs.rmSync(configFile(userId), { force: true }); } catch { /* ignore */ }
  }
  invalidateUser(userId);
  return configView(userId);
}

function presentTimetable(base, now) {
  const at = now instanceof Date ? now : new Date();
  const info = currentAndNext(base.lessons, at, TIME_ZONE);
  return {
    ...base,
    current: info.current,
    next: info.next,
    serverDate: info.date,
    serverTime: info.time,
    serverNow: at.getTime(),
    timeZone: TIME_ZONE,
  };
}

async function fetchTimetableRange(userId, config, from, to, options) {
  const refresh = !!(options && options.refresh);
  const fingerprint = configFingerprint(config);
  const key = String(userId) + '|' + fingerprint + '|' + from + '|' + to;
  if (!refresh) {
    const hit = timetableCache.get(key);
    if (hit && hit.until > Date.now()) {
      return Object.assign({}, presentTimetable(hit.data), { cached: true });
    }
  }
  if (inflight.has(key)) return inflight.get(key);

  const task = (async () => {
    const now = Date.now();
    const result = await callWithSession(userId, config, 'getTimetable', (session) => ({
      options: {
        id: now,
        element: { id: session.personId, type: session.personType },
        startDate: from.replace(/-/g, ''),
        endDate: to.replace(/-/g, ''),
        showLsText: true,
        showStudentgroup: true,
        showLsNumber: true,
        showSubstText: true,
        showInfo: true,
        showBooking: true,
        klasseFields: ['id', 'name', 'longname', 'externalkey'],
        roomFields: ['id', 'name', 'longname', 'externalkey'],
        subjectFields: ['id', 'name', 'longname', 'externalkey'],
        teacherFields: ['id', 'name', 'longname', 'externalkey'],
      },
    }));
    if (!Array.isArray(result)) {
      throw httpError(502, 'WebUntis liefert keine Stundenplandaten.', 'webuntis_protocol');
    }
    const lessons = normalizeLessons(result, from, to);
    const base = {
      from,
      to,
      fetchedAt: Date.now(),
      lessons,
      days: buildDays(from, to, lessons),
    };
    timetableCache.set(key, { until: Date.now() + CACHE_MS, data: base });
    pruneMap(timetableCache, MAX_CACHE);
    return Object.assign({}, presentTimetable(base, new Date()), { cached: false });
  })();

  inflight.set(key, task);
  try {
    return await task;
  } finally {
    inflight.delete(key);
  }
}

async function getTimetable(userId, options) {
  const prefs = loadPrefs(userId);
  if (!prefs.enabled) {
    throw httpError(409, 'Die Stundenplan-Integration ist in den Einstellungen deaktiviert.', 'disabled');
  }
  const config = loadConfig(userId);
  if (!config) {
    throw httpError(409, 'WebUntis ist noch nicht eingerichtet. Bitte zuerst Server, Schule und Zugang hinterlegen.', 'not_configured');
  }
  const today = todayInZone(TIME_ZONE);
  let from;
  let to;
  if (options && (options.from || options.to)) {
    from = parseDate(options.from, today);
    to = parseDate(options.to, from);
  } else {
    from = parseDate(options && options.date, today);
    to = from;
  }
  if (from > to) throw badRequest('Startdatum darf nicht nach dem Enddatum liegen.');
  if (eachDate(from, to).length > MAX_RANGE_DAYS) {
    throw badRequest('Der Zeitraum darf höchstens ' + MAX_RANGE_DAYS + ' Tage umfassen.');
  }
  const data = await fetchTimetableRange(userId, config, from, to, { refresh: !!(options && options.refresh) });
  return Object.assign({ configured: true }, data);
}

function resetCaches() {
  sessions.clear();
  timetableCache.clear();
  inflight.clear();
}

module.exports = {
  getConfig,
  saveConfig,
  savePreferences,
  testConfig,
  deleteConfig,
  getTimetable,
  fetchTimetableRange,
  // Für Tests und Wiederverwendung exportiert:
  normalizeServer,
  normalizeSchool,
  normalizeConfigInput,
  normalizeLessons,
  currentAndNext,
  dateTimeInZone,
  eachDate,
  buildDays,
  loadPrefs,
  resetCaches,
  GONG_DESIGNS,
};
