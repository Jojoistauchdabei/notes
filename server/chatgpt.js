'use strict';
const fs = require('node:fs');
const crypto = require('node:crypto');
const llmAnalytics = require('./llm-analytics');
const dir = require('./db').DATA_DIR + '/chatgpt';
const issuer = 'https://auth.openai.com';
const resource = 'https://api.openai.com/v1';
const direct = 'chatgpt.tokens.use.direct';
const pending = new Map(), busy = new Set();
const random = () => crypto.randomBytes(32).toString('base64url');
const hash = value => crypto.createHash('sha256').update(value).digest('base64url');
function reject(message, status = 400, code) { throw Object.assign(new Error(message), { status, code }); }
const unavailable = 'ChatGPT-Plannutzung für diese Installation nicht konfiguriert. Bei öffentlich gehosteten Apps ist eine OpenAI-Freigabe erforderlich.';
const issuedClient = value => typeof value === 'string' && /^oaiapp_[A-Za-z0-9_-]+$/.test(value);
function modeFor(id, origin) {
  let configured = process.env.FW_CHATGPT_ORIGIN || '';
  let mode = process.env.FW_CHATGPT_MODE;
  // A loopback-only server can safely default to local authorization and
  // adopts a loopback request origin. A configured origin must match the
  // browser. This never enables plan usage on a public installation.
  if (!mode && process.env.FW_HOST === '127.0.0.1') {
    try {
      const requestOrigin = new URL(origin);
      if (['127.0.0.1', 'localhost', '[::1]'].includes(requestOrigin.hostname)) {
        mode = 'local';
        configured ||= requestOrigin.origin;
      }
    } catch {}
  }
  mode ||= 'disabled';
  let parsed;
  try { parsed = new URL(configured); } catch { return { mode: 'disabled', reason: unavailable }; }
  if (parsed.origin !== configured || origin !== configured) return { mode: 'disabled', reason: unavailable };
  if (mode === 'local' && process.env.FW_HOST === '127.0.0.1' &&
      ['127.0.0.1', 'localhost'].includes(parsed.hostname) && ['http:', 'https:'].includes(parsed.protocol)) return { mode, canStart: true };
  const secure = process.env.FW_FORCE_SECURE === '1' || process.env.FW_PUBLIC_URL === configured;
  if (secure && mode === 'personal-vm' && String(id) === process.env.FW_CHATGPT_OWNER_ID && parsed.protocol === 'https:') {
    return { mode, canStart: false, reason: 'Persönliche VM: Registrierung zuerst lokal abschließen, danach über SSH als geschützte Datei übertragen.' };
  }
  // Requires explicit OpenAI approval of this hosted public OAuth client
  // for plan usage. Never dynamically register a hosted client.
  if (secure && mode === 'approved' && process.env.FW_CHATGPT_PLAN_APPROVED === '1' && parsed.protocol === 'https:' && issuedClient(process.env.FW_CHATGPT_CLIENT_ID)) {
    return { mode, canStart: true, client: process.env.FW_CHATGPT_CLIENT_ID,
      redirect: configured + '/api/ai/chatgpt/callback' };
  }
  return { mode: 'disabled', reason: unavailable };
}
function save(file, value) {
  const temp = file + '.' + random();
  fs.writeFileSync(temp, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
  fs.renameSync(temp, file);
}
async function request(url, options = {}) {
  const response = await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(90000) });
  if (response.status === 429) reject('ChatGPT-Limit erreicht. Bitte später erneut versuchen.', 429);
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    const raw = typeof data.error === 'string' ? data.error : data.error?.code;
    const code = typeof raw === 'string' && /^[a-z0-9_]{1,100}$/.test(raw) ? raw : '';
    if (code === 'subscription_sharing_user_not_eligible') reject('Dieses ChatGPT-Konto oder der Workspace ist nicht für Plannutzung freigegeben.', 403, code);
    if (response.status === 401) reject('ChatGPT hat die Anmeldung nicht akzeptiert. Bitte Verbindung prüfen.', 401, code);
    if (response.status === 403) reject('ChatGPT hat den Zugriff verweigert. Freigabe und Konto prüfen.', 403, code);
    if (response.status >= 500) reject('ChatGPT ist vorübergehend nicht verfügbar.', 503, code);
    reject('ChatGPT hat die Anfrage abgelehnt. Bitte Verbindung prüfen.', 422, code);
  }
  return response;
}
async function token(fields) {
  const response = await request(issuer + '/api/accounts/oauth/token', {
    method: 'POST', body: new URLSearchParams({ ...fields, resource })
  });
  const result = await response.json();
  if (!result.access_token || !(result.expires_in > 0)) reject('ChatGPT hat keine gültigen Zugangsdaten zurückgegeben.');
  return { ...result, expires: Date.now() + result.expires_in * 1000 };
}
async function identity(jwt, audience, nonce) {
  const [header, payload, signature] = jwt.split('.');
  const decode = s => JSON.parse(Buffer.from(s, 'base64url'));
  const { alg, kid } = decode(header);
  const claims = decode(payload);
  const { keys } = await (await request(issuer + '/.well-known/jwks.json')).json();
  const key = keys.find(k => k.kid === kid && k.kty === 'RSA');
  if (alg !== 'RS256' || !key || !crypto.verify('RSA-SHA256', Buffer.from(header + '.' + payload),
    crypto.createPublicKey({ key, format: 'jwk' }), Buffer.from(signature, 'base64url')) ||
    claims.iss !== issuer || ![claims.aud].flat().includes(audience) ||
    (claims.azp && claims.azp !== audience) || !claims.sub || claims.nonce !== nonce ||
    !(claims.exp > Date.now() / 1000)) reject('Ungültige ChatGPT-Identität.');
  return claims.sub;
}
function readAnswer(stream) {
  let text = '';
  for (const line of stream.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const event = JSON.parse(line.slice(5));
    if (event.type === 'response.output_text.delta') text += event.delta;
    if (event.type === 'response.completed' && text) return { text };
    if (['error','response.failed','response.incomplete'].includes(event.type)) {
      if (event.response?.error?.code?.includes('usage_limit')) reject('ChatGPT-Limit erreicht.', 429);
      break;
    }
  }
  reject('ChatGPT hat die Antwort nicht abgeschlossen.', 422);
}
module.exports = async function chatgpt(action, id, cookie, body, context = {}) {
  const config = modeFor(id, context.origin);
  const user = hash(String(id));
  if (busy.has(user)) reject('ChatGPT ist noch beschäftigt.', 409);
  busy.add(user);
  let savedConnection;
  try {
    if (config.mode !== 'disabled') fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = dir + '/' + user;
    const account = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)) : {};
    const { client_id, sub, connection } = account;
    savedConnection = connection;
    const compatible = (config.mode !== 'approved' || !client_id || client_id === config.client)
      && (config.mode !== 'personal-vm' || !connection || account.importedForVm === true);
    const enabled = config.mode !== 'disabled' && compatible;
    const reason = compatible ? config.reason : config.mode === 'personal-vm' ? 'Diese Verbindung wurde nicht als persönliche VM-Registrierung importiert.' : 'Gespeicherte Registrierung passt nicht zum freigegebenen OpenAI-Client. Bitte zuerst trennen.';
    if (!enabled) {
      // Existing credentials are retained, but do not use them for inference,
      // model discovery or refresh. Allow an explicit existing-account revoke.
      if (action === 'status') return { connected: !!connection, connection, models: [], mode: 'disabled', disabled: true, reason };
      if (action !== 'disconnect') reject(reason || unavailable, 503);
    }
    if (action === 'status' && !connection) return { connected: false, mode: config.mode, canStart: config.canStart,
      reason: account.planDisabled ? 'ChatGPT-Plannutzung nicht freigegeben. Bitte erneut ausdrücklich autorisieren.' : reason };
    if ((action === 'start' || action === 'finish') && !config.canStart) reject(reason || unavailable, 503);
    if (action === 'finish' && (config.mode === 'approved') !== !!context.webCallback) reject('Ungültiger Rückrufweg.', 400);
    if (action === 'start') {
      if (connection) reject('Bitte zuerst die bestehende Verbindung trennen.');
      if (config.mode === 'local' && (!Number.isInteger(body.port) || body.port < 1024 || body.port > 65535)) reject('Ungültiger Rückrufport.');
      const host = dir + '/host';
      if (!fs.existsSync(host)) save(host, 'urn:uuid:' + crypto.randomUUID());
      const state = random(), nonce = random(), verifier = random();
      const redirect_uri = config.redirect || ('http://127.0.0.1:' + body.port + '/auth/callback');
      for (const [key, tx] of pending) if (tx.until < Date.now()) pending.delete(key);
      if (pending.size >= 1024 && !pending.has(user)) reject('Zu viele ausstehende Anmeldungen.', 429);
      pending.set(user, { state, nonce, verifier, redirect_uri, session: hash(cookie), mode: config.mode, until: Date.now() + 600000 });
      const params = new URLSearchParams({
        ...(config.client ? { client_id: config.client } : client_id ? { client_id } : { client_id: 'dynamic_agent_client', agent_name_hint: 'Federwerk' }),
        ...(account.planDisabled ? { prompt: 'consent' } : {}),
        ...(config.mode === 'local' ? { ext_agent_host_id: JSON.parse(fs.readFileSync(host)) } : {}), response_type: 'code', redirect_uri,
        scope: 'openid profile email offline_access resource.invoke ' + direct, resource, state, nonce,
        code_challenge_method: 'S256', code_challenge: hash(verifier)
      });
      return { url: issuer + '/api/accounts/authorize?' + params };
    }
    if (action === 'finish') {
      const tx = pending.get(user);
      if (!tx || tx.mode !== config.mode || tx.state !== body.state || tx.session !== hash(cookie) || tx.until < Date.now()) reject('Anmeldung abgelaufen oder ungültig.');
      pending.delete(user);
      const issued = body.client_id || config.client || client_id;
      if (body.error) reject('Anmeldung oder Freigabe abgebrochen.');
      if (!body.code || !issuedClient(issued) || ((config.client || client_id) && issued !== (config.client || client_id))) reject('Anmeldung unvollständig.');
      // Retain issued registration if the one-use authorization code expires.
      if (!client_id && config.mode === 'local') save(file, { client_id: issued });
      const grant = await token({ grant_type: 'authorization_code', client_id: issued, code: body.code,
        code_verifier: tx.verifier, redirect_uri: tx.redirect_uri });
      const subject = await identity(grant.id_token, issued, tx.nonce);
      if (sub && subject !== sub) reject('Bitte dasselbe ChatGPT-Konto verwenden.');
      if (!String(grant.scope).split(' ').includes(direct)) {
        save(file, { client_id: issued, sub: subject, planDisabled: true });
        return { ok: false, reason: 'ChatGPT-Plannutzung nicht freigegeben.' };
      }
      if (!grant.refresh_token) reject('ChatGPT hat kein erneuerbares Login zurückgegeben.');
      save(file, { client_id: issued, sub: subject, connection: random(), grant });
      return { ok: true };
    }
    if (!connection || (action !== 'status' && connection !== body.connection)) reject('Bitte Chat neu öffnen.', 409);
    if (action === 'disconnect') {
      await request(issuer + '/api/accounts/oauth/revoke', { method: 'POST', body: new URLSearchParams({
        token: account.grant.refresh_token, token_type_hint: 'refresh_token', client_id }) });
      save(file, { client_id, sub });
      return { connected: false, mode: config.mode, canStart: config.canStart, reason: config.reason };
    }
    if (account.grant.expires < Date.now() + 60000) {
      let updated;
      try { updated = await token({ grant_type: 'refresh_token', client_id, refresh_token: account.grant.refresh_token }); }
      catch (error) {
        if (['invalid_grant','invalid_refresh_token','token_expired','refresh_token_expired','refresh_token_invalidated','refresh_token_reused'].includes(error.code)) {
          save(file, { client_id, sub });
          savedConnection = null;
          if (action === 'status') return { connected: false, mode: config.mode, canStart: config.canStart, reason: 'ChatGPT-Verbindung abgelaufen. Bitte erneut anmelden.' };
        }
        throw error;
      }
      account.grant = { ...account.grant, ...updated };
      if (!String(account.grant.scope).split(' ').includes(direct)) {
        save(file, { client_id, sub, planDisabled:true });
        savedConnection = null;
        if (action === 'status') return { connected: false, mode: config.mode, canStart: config.canStart, reason: 'ChatGPT-Plannutzung nicht mehr freigegeben.' };
        reject('ChatGPT-Plannutzung nicht mehr freigegeben.', 403);
      }
      save(file, account);
    }
    if (!String(account.grant.scope).split(' ').includes(direct)) reject('ChatGPT-Plannutzung fehlt.', 403);
    const headers = { Authorization: 'Bearer ' + account.grant.access_token };
    if (action === 'status') {
      const { models } = await (await request(resource + '/models', { headers })).json();
      return { connected: true, connection, mode: config.mode, models: models.filter(m => m.visibility === 'list')
        .map(({ slug, display_name }) => ({ slug, display_name })) };
    }
    const generation = { spanName: 'chatgpt_plan_chat', sessionId: body.chatId, provider: 'openai',
      baseUrl: resource, model: body.model, stream: true, startedAt: Date.now() };
    try {
    const response = await request(resource + '/responses', { method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: body.model, store: false, stream: true, input: body.messages.map(({ images, ...m }) => ({ ...m, role: m.role === 'system' ? 'developer' : m.role,
        // "high" deckelt ein Bild auf 2500 Patches - "auto" kann ein Vielfaches kosten.
        ...(images ? { content: [{ type: 'input_text', text: m.content || 'Siehe Bild.' },
          ...images.map(image_url => ({ type: 'input_image', image_url, detail: 'high' }))] } : {}) })) }) });
    const raw = await response.text();
    const answer = readAnswer(raw);
    const usage = llmAnalytics.responsesResult(raw);
    llmAnalytics.captureGeneration({ ...generation, ...usage, model: usage.model || body.model,
      httpStatus: response.status });
    return answer;
    } catch (error) {
      llmAnalytics.captureGeneration({ ...generation, httpStatus: error.status,
        error: error.status ? error.message : 'ChatGPT-Verbindung fehlgeschlagen.' });
      throw error;
    }
  } catch (error) {
    // Keep disconnect accessible even if refresh or model discovery fails.
    if (action === 'status' && savedConnection) {
      return { connected: true, connection: savedConnection, models: [], unavailable: true, mode: config.mode, reason: error.status ? error.message : 'ChatGPT-Verbindung fehlgeschlagen.' };
    }
    if (error.status) throw error;
    reject('Verbindung zu ChatGPT fehlgeschlagen.', 502);
  } finally { busy.delete(user); }
};
