'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('ChatGPT loopback, session binding, verified grant, chat and revocation', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-login-'));
  process.env.FW_DATA_DIR = dir;
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const chat = require('../server/chatgpt');
  const call = (action, body = {}) => chat(action, 'alice', 'session', body);
  const params = new URL((await call('start', { port: 4321 })).url).searchParams;
  assert.equal(params.get('redirect_uri'), 'http://127.0.0.1:4321/auth/callback');
  const callback = { state: params.get('state'), code: 'code', client_id: 'oaiapp_test' };
  await assert.rejects(chat('finish','alice','other',callback), /ungültig/);
  const pair = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const encode = obj => Buffer.from(JSON.stringify(obj)).toString('base64url');
  const payload = encode({ alg:'RS256', kid:'key' }) + '.' + encode({
    iss: 'https://auth.openai.com', aud: callback.client_id, sub:'user', nonce:params.get('nonce'), exp:Date.now()/1000+120
  });
  const jwt = payload + '.' + crypto.sign('RSA-SHA256', Buffer.from(payload), pair.privateKey).toString('base64url');
  let complete = false;
  t.mock.method(global, 'fetch', async (url, opts) => {
    if (url.endsWith('/token')) {
      assert.equal(crypto.createHash('sha256').update(opts.body.get('code_verifier')).digest('base64url'), params.get('code_challenge'));
      return Response.json({ id_token:jwt, scope:'chatgpt.tokens.use.direct', access_token:'secret', refresh_token:'refresh', expires_in:3600 });
    }
    if (url.endsWith('jwks.json')) return Response.json({ keys:[{ ...pair.publicKey.export({ format:'jwk' }), kid:'key' }] });
    if (url.endsWith('/revoke')) return new Response('');
    assert.equal(opts.headers.Authorization, 'Bearer secret');
    if (url.endsWith('/models')) return Response.json({ models:[{ slug:'test', visibility:'list' }] });
    return new Response('data: {"type":"response.output_text.delta","delta":"Hallo"}\n\n' +
      (complete ? 'data: {"type":"response.completed"}\n\n' : ''));
  });
  await call('finish', callback);
  await assert.rejects(call('finish', callback), /ungültig/);
  assert.equal((await chat('status','bob','other',{})).connected, false);
  const status = await call('status');
  assert.equal(status.models[0].slug,'test');
  assert.ok(!JSON.stringify(status).includes('secret'));
  const body = { connection:status.connection, model:'test', messages:[{role:'user',content:'Hi'}] };
  await assert.rejects(call('send',body), /nicht abgeschlossen/);
  complete = true;
  assert.equal((await call('send',body)).text,'Hallo');
  await call('disconnect',body);
  assert.equal((await call('status')).connected,false);
  assert.equal(new URL((await call('start',{port:4322})).url).searchParams.get('client_id'),callback.client_id);
});
