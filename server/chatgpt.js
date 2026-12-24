'use strict';
const fs = require('node:fs');
const crypto = require('node:crypto');
const dir = require('./db').DATA_DIR + '/chatgpt';
const issuer = 'https://auth.openai.com';
const resource = 'https://api.openai.com/v1';
const direct = 'chatgpt.tokens.use.direct';
const pending = new Map(), busy = new Set();
const random = () => crypto.randomBytes(32).toString('base64url');
const hash = value => crypto.createHash('sha256').update(value).digest('base64url');
function reject(message, status = 400) { throw Object.assign(new Error(message), { status }); }
function save(file, value) {
  const temp = file + '.' + random();
  fs.writeFileSync(temp, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
  fs.renameSync(temp, file);
}
async function request(url, options = {}) {
  const response = await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(90000) });
  if (response.status === 429) reject('ChatGPT-Limit erreicht. Bitte später erneut versuchen.', 429);
  if (!response.ok) reject('ChatGPT hat die Anfrage abgelehnt. Bitte Verbindung prüfen.', 422);
  return response;
}
async function token(fields) {
  const response = await request(issuer + '/api/accounts/oauth/token', {
    method: 'POST', body: new URLSearchParams({ ...fields, resource })
  });
  const result = await response.json();
  if (!result.access_token || !(result.expires_in > 0) ||
      (result.scope || fields.grant_type === 'authorization_code') &&
      !String(result.scope).split(' ').includes(direct)) reject('ChatGPT-Plannutzung fehlt.');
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
module.exports = async function chatgpt(action, id, cookie, body) {
  const user = hash(String(id));
  if (busy.has(user)) reject('ChatGPT ist noch beschäftigt.', 409);
  busy.add(user);
  let savedConnection;
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = dir + '/' + user;
    const account = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)) : {};
    const { client_id, sub, connection } = account;
    savedConnection = connection;
    if (action === 'status' && !connection) return { connected: false };
    if (action === 'start') {
      if (connection) reject('Bitte zuerst die bestehende Verbindung trennen.');
      if (!Number.isInteger(body.port) || body.port < 1024 || body.port > 65535) reject('Ungültiger Rückrufport.');
      const host = dir + '/host';
      if (!fs.existsSync(host)) save(host, 'urn:uuid:' + crypto.randomUUID());
      const state = random(), nonce = random(), verifier = random();
      const redirect_uri = 'http://127.0.0.1:' + body.port + '/auth/callback';
      for (const [key, tx] of pending) if (tx.until < Date.now()) pending.delete(key);
      pending.set(user, { state, nonce, verifier, redirect_uri, session: hash(cookie), until: Date.now() + 300000 });
      const params = new URLSearchParams({
        ...(client_id ? { client_id } : { client_id: 'dynamic_agent_client', agent_name_hint: 'Federwerk' }),
        ext_agent_host_id: JSON.parse(fs.readFileSync(host)), response_type: 'code', redirect_uri,
        scope: 'openid profile email offline_access resource.invoke ' + direct, resource, state, nonce,
        code_challenge_method: 'S256', code_challenge: hash(verifier)
      });
      return { url: issuer + '/api/accounts/authorize?' + params };
    }
    if (action === 'finish') {
      const tx = pending.get(user);
      if (!tx || tx.state !== body.state || tx.session !== hash(cookie) || tx.until < Date.now()) reject('Anmeldung abgelaufen oder ungültig.');
      pending.delete(user);
      const issued = body.client_id || client_id;
      if (body.error || !body.code || !issued || issued === 'dynamic_agent_client' ||
          (client_id && issued !== client_id)) reject('Anmeldung abgebrochen oder unvollständig.');
      const grant = await token({ grant_type: 'authorization_code', client_id: issued, code: body.code,
        code_verifier: tx.verifier, redirect_uri: tx.redirect_uri });
      const subject = await identity(grant.id_token, issued, tx.nonce);
      if (!grant.refresh_token || (sub && subject !== sub)) reject('Bitte dasselbe ChatGPT-Konto verwenden.');
      save(file, { client_id: issued, sub: subject, connection: random(), grant });
      return { ok: true };
    }
    if (!connection || (action !== 'status' && connection !== body.connection)) reject('Bitte Chat neu öffnen.', 409);
    if (action === 'disconnect') {
      await request(issuer + '/api/accounts/oauth/revoke', { method: 'POST', body: new URLSearchParams({
        token: account.grant.refresh_token, token_type_hint: 'refresh_token', client_id }) });
      save(file, { client_id, sub });
      return { connected: false };
    }
    if (account.grant.expires < Date.now() + 60000) {
      const updated = await token({ grant_type: 'refresh_token', client_id, refresh_token: account.grant.refresh_token });
      account.grant = { ...account.grant, ...updated };
      save(file, account);
    }
    const headers = { Authorization: 'Bearer ' + account.grant.access_token };
    if (action === 'status') {
      const { models } = await (await request(resource + '/models', { headers })).json();
      return { connected: true, connection, models: models.filter(m => m.visibility === 'list')
        .map(({ slug, display_name }) => ({ slug, display_name })) };
    }
    const response = await request(resource + '/responses', { method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: body.model, store: false, stream: true, input: body.messages }) });
    return readAnswer(await response.text());
  } catch (error) {
    // Keep disconnect accessible even if refresh or model discovery fails.
    if (action === 'status' && savedConnection) {
      return { connected: true, connection: savedConnection, models: [], unavailable: true };
    }
    if (error.status) throw error;
    reject('Verbindung zu ChatGPT fehlgeschlagen.', 502);
  } finally { busy.delete(user); }
};
