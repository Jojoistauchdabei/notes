#!/usr/bin/env node
/* Federwerk – Ablage für die ChatGPT-Anmeldung ("Sign in with ChatGPT").
 *
 * Zwei Dateien, bewusst getrennt:
 *   ~/.config/federwerk/chatgpt-host.json  – stabile ext_agent_host_id
 *   ~/.config/federwerk/chatgpt.json       – Tokens + Identität (Geheimnis)
 *
 * Warum getrennt: Die Host-ID muss den Lebenszyklus einer *Installation*
 * beschreiben und über Kontenwechsel hinweg stabil bleiben. Die Credentials
 * gehören zu genau einem ChatGPT-Konto. Würden beide in einer Datei liegen,
 * wäre beim Kontowechsel die Erkennung "neue Registrierung" unmöglich.
 *
 * Sicherheit:
 * - Datei 0600, Verzeichnis 0700, außerhalb des Repos.
 * - Schreiben atomar (tmp + rename), damit ein Absturz keinen halben
 *   JSON-Stand hinterlässt.
 * - Tokens werden NIE geloggt. `redact()` ist die einzige Stelle, die
 *   Credentials in Text bringt (für Fehlermeldungen).
 *
 * Ohne Dependencies – nur node:fs/node:path/node:os/node:crypto.
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

function configDir() {
  const override = process.env.FEDERWERK_CONFIG_DIR
    || process.argv.find((a) => a.startsWith('--config-dir='));
  if (override) {
    const v = String(override.startsWith('--config-dir=') ? override.slice(13) : override).trim();
    if (v) return v;
  }
  const base = process.env.XDG_CONFIG_HOME || path.join(os.homedir() || '.', '.config');
  return path.join(base, 'federwerk');
}

function hostPath() {
  return path.join(configDir(), 'chatgpt-host.json');
}
function credentialsPath() {
  return path.join(configDir(), 'chatgpt.json');
}

/* Atomar schreiben: erst in eine tmp-Datei im selben Verzeichnis, dann rename.
 * rename ist auf demselben Dateisystem atomar, ein Absturz hinterlässt
 * entweder die alte oder die neue Datei – nie eine halbe. */
function writeJsonAtomic(file, data) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(dir, 0o700); } catch { /* fs ohne chmod */ }
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`);
  const body = JSON.stringify(data, null, 2) + '\n';
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, body, { encoding: 'utf8' });
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try { fs.chmodSync(tmp, 0o600); } catch { /* fs ohne chmod */ }
  fs.renameSync(tmp, file);
  try { fs.chmodSync(file, 0o600); } catch { /* fs ohne chmod */ }
  return file;
}

function readJson(file) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return null; }
  try {
    const j = JSON.parse(raw);
    return j && typeof j === 'object' ? j : null;
  } catch {
    // Defekte Datei nicht werfen: der Aufrufer meldet "nicht angemeldet" und
    // ein neuer Login überschreibt sie ohnehin.
    return null;
  }
}

/* Stabile Host-ID für diesen Rechner/Installation.
 * OpenAI empfiehlt einen JWK-Thumbprint (RFC 9278); `urn:uuid:` ist als
 * unterstützte Alternative equally gut und ohne Schlüsselverwaltung. Wichtig:
 * EINMAL erzeugen und für alle Registrierungen wiederverwenden – eine neue ID
 * pro Anmeldung würde jede Registrierung zu einem neuen Host machen. */
function loadHostId() {
  const file = hostPath();
  const cur = readJson(file);
  const existing = cur && typeof cur.ext_agent_host_id === 'string' ? cur.ext_agent_host_id.trim() : '';
  if (existing) return existing;
  const id = 'urn:uuid:' + crypto.randomUUID();
  writeJsonAtomic(file, { ext_agent_host_id: id, created_at: new Date().toISOString() });
  return id;
}

/* Registrierung eines ChatGPT-Kontos: issued client_id + verifizierte Identität
 * + Tokens + gewährte Scopes + Ablauf. */
function loadCredentials() {
  const j = readJson(credentialsPath());
  return j && typeof j === 'object' ? j : null;
}

function saveCredentials(rec) {
  if (!rec || typeof rec !== 'object') throw new Error('Credentials-Objekt fehlt');
  const out = {
    client_id: String(rec.client_id || ''),
    ext_agent_host_id: String(rec.ext_agent_host_id || ''),
    sub: String(rec.sub || ''),
    email: rec.email ? String(rec.email) : '',
    id_token: String(rec.id_token || ''),
    access_token: String(rec.access_token || ''),
    refresh_token: String(rec.refresh_token || ''),
    token_type: String(rec.token_type || 'Bearer'),
    expires_at: Number(rec.expires_at) || 0,
    scopes: Array.isArray(rec.scopes) ? rec.scopes.map(String) : [],
    saved_at: rec.saved_at || new Date().toISOString(),
  };
  writeJsonAtomic(credentialsPath(), out);
  return out;
}

function clearCredentials() {
  const file = credentialsPath();
  try { fs.rmSync(file, { force: true }); return true; } catch { return false; }
}

/* Credentials für Statusauskünfte: NIE Tokenwerte. */
function publicStatus(rec) {
  if (!rec) {
    return { connected: false, sharing: false, email: '', sub: '', clientId: '', scopes: [], expiresAt: 0 };
  }
  const scopes = Array.isArray(rec.scopes) ? rec.scopes.map(String) : [];
  return {
    connected: !!(rec.client_id && rec.id_token),
    // Nur mit Plan-Scope sind Inferenzanfragen über den Account erlaubt.
    sharing: scopes.includes('chatgpt.tokens.use.direct') && !!rec.access_token,
    email: rec.email || '',
    sub: rec.sub || '',
    clientId: rec.client_id || '',
    scopes,
    expiresAt: Number(rec.expires_at) || 0,
  };
}

/* Tokenabschnitte für Fehlermeldungen: nur Typ und Länge, nie der Wert. */
function redact(value) {
  const v = String(value == null ? '' : value);
  if (!v) return '(leer)';
  return `${v.slice(0, 4)}…(${v.length} Zeichen)`;
}

module.exports = {
  configDir,
  hostPath,
  credentialsPath,
  writeJsonAtomic,
  readJson,
  loadHostId,
  loadCredentials,
  saveCredentials,
  clearCredentials,
  publicStatus,
  redact,
};