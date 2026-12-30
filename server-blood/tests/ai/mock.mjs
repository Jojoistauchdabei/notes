// Attrappe fuer OpenAI (Anmeldung, Modelle, Antworten), WorkOS und ein OpenAI-kompatibles KI-Backend.
import http from 'node:http';
import crypto from 'node:crypto';

const issuer = 'https://auth.openai.com';
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' };
const b64 = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');
export function jwt(claims, { key = privateKey, alg = 'RS256', kid = 'k1' } = {}) {
  const head = b64({ alg, kid }) + '.' + b64(claims);
  return head + '.' + crypto.sign('RSA-SHA256', Buffer.from(head), key).toString('base64url');
}
export const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const DIRECT = 'chatgpt.tokens.use.direct';

export async function startMock() {
  const m = { log: [], ai: { open: 0, aborted: 0, sent: 0 }, nonce: '', grant: {}, claims: {}, sign: {}, tokenReply: null, models: null, revoke: 200, answer: null, workos: [], jwks: null };
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString();
    const json = (status, v, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(typeof v === 'string' ? v : JSON.stringify(v)); };
    const h = req.headers, type = h['content-type'] || '';
    m.log.push({ method: req.method, path: req.url, type: type.toLowerCase(), auth: h.authorization, agent: /^workos/.test(h['user-agent'] || '') ? h['user-agent'] : undefined,
      accept: req.url.startsWith('/user_management') ? h.accept : undefined, once: h['idempotency-key'], expect: h.expect,
      body: type.includes('json') ? JSON.parse(raw) : type.includes('form') ? Object.fromEntries(new URLSearchParams(raw)) : raw });
    if (req.url === '/api/accounts/oauth/token') {
      if (m.tokenReply) { const [s, v, ms] = m.tokenReply; if (ms) await wait(ms); return json(s, v); }
      const f = new URLSearchParams(raw);
      const claims = { iss: issuer, aud: f.get('client_id'), sub: 'user-1', nonce: m.nonce, exp: Math.floor(Date.now() / 1000) + 600, ...m.claims };
      return json(200, { access_token: 'at-' + f.get('grant_type'), refresh_token: 'rt-1', expires_in: 3600, scope: 'openid ' + DIRECT, id_token: jwt(claims, m.sign), extra: { z: 1.5, a: [true, null] }, ...m.grant });
    }
    if (req.url === '/.well-known/jwks.json') return json(200, m.jwks || { keys: [{ kid: 'alt', kty: 'EC' }, jwk] });
    if (req.url === '/api/accounts/oauth/revoke') return json(m.revoke, {});
    if (req.url === '/v1/models') { const [s, v] = m.models || [200, { models: [{ slug: 'a', display_name: 'Ä', visibility: 'list', x: 1 }, { slug: 'b', visibility: 'hide' }, { slug: 'c', visibility: 'list' }] }]; return json(s, v); }
    if (req.url === '/v1/responses') {
      const [s, v, ms] = m.answer || [200, 'data: {"type":"response.output_text.delta","delta":"Hallo ä"}\n\ndata: {"type":"response.completed"}\n\n'];
      if (ms) await wait(ms);
      res.writeHead(s, { 'content-type': s === 200 ? 'text/event-stream' : 'application/json' });
      return res.end(typeof v === 'string' ? v : JSON.stringify(v));
    }
    if (req.url === '/user_management/sessions/revoke') return json(200, {});
    if (req.url === '/user_management/authenticate') {
      const [s, v, headers] = m.workos.length > 1 ? m.workos.shift() : m.workos[0];
      if (s === 0) return req.socket.destroy();
      return json(s, v, headers);
    }
    if (req.url === '/v1/chat/completions') return chat(JSON.parse(raw), req, res, json);
    json(404, { error: 'mock' });
  });
  async function chat(body, req, res, json) {
    const last = body.messages.at(-1), text = typeof last.content === 'string' ? last.content : last.content[0].text;
    const [cmd, arg] = text.split(':');
    m.ai.open++;
    let gone = false;
    const mark = () => { if (!gone && !res.writableFinished) { gone = true; m.ai.aborted++; m.ai.at = Date.now(); } m.ai.open--; };
    res.on('close', mark);
    const sse = () => res.writeHead(200, { 'content-type': 'text/event-stream' });
    if (cmd === 'status') return json(Number(arg), { error: { message: 'Fehler ü ' + 'x'.repeat(400) } });
    if (cmd === 'leak') return json(401, 'Falscher Schlüssel: ' + (req.headers.authorization || '').slice(7) + ' Ende');
    if (cmd === 'redirect') { res.writeHead(307, { location: '/v1/anders' }); return res.end(); }
    if (cmd === 'drop') return req.socket.destroy();
    if (cmd === 'cut') { sse(); res.write('data: halb\n\n'); await wait(50); return req.socket.destroy(); }
    if (cmd === 'silent') { if (arg === 'body') { sse(); res.flushHeaders(); } return; }
    if (cmd === 'late') { await wait(Number(arg)); sse(); return res.end('data: spät\n\n'); }
    if (cmd === 'flood') {
      sse();
      const block = Buffer.alloc(65536, 'abcdefghijklmnop');
      for (let i = 0; i < Number(arg) && !gone; i++) {
        m.ai.sent += block.length;
        if (!res.write(block)) await new Promise((r) => { const f = () => { res.off('drain', f); res.off('close', f); r(); }; res.on('drain', f); res.on('close', f); });
      }
      return res.end();
    }
    sse();
    const n = Number(arg || 3);
    for (let i = 0; i < n && !gone; i++) { res.write(`data: {"n":${i},"t":"Wört ${i} 😀"}\r\n\r\n`); await wait(cmd === 'slow' ? 120 : 1); }
    res.end('data: [DONE]\n\n');
  }
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  m.url = 'http://127.0.0.1:' + server.address().port;
  m.other = other;
  m.stop = () => { server.closeAllConnections(); server.close(); };
  return m;
}
