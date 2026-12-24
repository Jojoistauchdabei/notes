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
  const context = {origin:'http://127.0.0.1:8080'};
  const call = (action, body = {}) => chat(action, 'alice', 'session', body, context);
  assert.equal((await call('status')).disabled, true);
  await assert.rejects(call('start',{port:4321}), /nicht konfiguriert/);
  process.env.FW_CHATGPT_MODE='local';
  process.env.FW_HOST='127.0.0.1';
  process.env.FW_CHATGPT_ORIGIN=context.origin;
  await assert.rejects(chat('start','alice','session',{port:4321},{origin:'https://remote.test'}), /nicht konfiguriert/);
  const params = new URL((await call('start', { port: 4321 })).url).searchParams;
  assert.equal(params.get('redirect_uri'), 'http://127.0.0.1:4321/auth/callback');
  const callback = { state: params.get('state'), code: 'code', client_id: 'oaiapp_test' };
  await assert.rejects(chat('finish','alice','other',callback,context), /ungültig/);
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
    const input=JSON.parse(opts.body).input;
    assert.equal(input[0].role,'developer');
    assert.equal(input[1].role,'user');
    return new Response('data: {"type":"response.output_text.delta","delta":"Hallo"}\n\n' +
      (complete ? 'data: {"type":"response.completed"}\n\n' : ''));
  });
  await call('finish', callback);
  await assert.rejects(call('finish', callback), /ungültig/);
  assert.equal((await chat('status','bob','other',{},context)).connected, false);
  const status = await call('status');
  assert.equal(status.models[0].slug,'test');
  assert.ok(!JSON.stringify(status).includes('secret'));
  const body = { connection:status.connection, model:'test', messages:[{role:'system',content:'Edit HTML'},{role:'user',content:'Hi'}] };
  await assert.rejects(call('send',body), /nicht abgeschlossen/);
  complete = true;
  assert.equal((await call('send',body)).text,'Hallo');
  process.env.FW_CHATGPT_MODE='disabled';
  const unavailable=await call('status');
  assert.equal(unavailable.disabled,true);
  assert.deepEqual(unavailable.models,[]);
  await assert.rejects(call('send',body), /nicht konfiguriert/);
  process.env.FW_CHATGPT_MODE='local';
  await call('disconnect',body);
  assert.equal((await call('status')).connected,false);
  assert.equal(new URL((await call('start',{port:4322})).url).searchParams.get('client_id'),callback.client_id);
});

test('approved hosted configuration uses exact HTTPS callback, never dynamic registration', async t => {
  const chat=require('../server/chatgpt');
  const origin='https://approved.example';
  process.env.FW_CHATGPT_MODE='approved';
  process.env.FW_CHATGPT_ORIGIN=origin;
  process.env.FW_PUBLIC_URL=origin;
  delete process.env.FW_CHATGPT_CLIENT_ID;
  assert.equal((await chat('status','approved','session',{}, {origin})).disabled,true);
  process.env.FW_CHATGPT_CLIENT_ID='oaiapp_approved';
  delete process.env.FW_CHATGPT_PLAN_APPROVED;
  assert.equal((await chat('status','approved','session',{}, {origin})).disabled,true);
  process.env.FW_CHATGPT_PLAN_APPROVED='1';
  const ctx={origin};
  const call=(action,body={},context=ctx)=>chat(action,'approved','session',body,context);
  const started=await call('start');
  const p=new URL(started.url).searchParams;
  assert.equal(p.get('client_id'),'oaiapp_approved');
  assert.equal(p.get('redirect_uri'),origin+'/api/ai/chatgpt/callback');
  assert.equal(p.has('agent_name_hint'),false);
  assert.equal(p.has('ext_agent_host_id'),false);
  const callback={state:p.get('state'),code:'test-code'};
  await assert.rejects(call('finish',callback),/Rückrufweg/);
  await assert.rejects(call('finish',{...callback,client_id:'oaiapp_other'},{origin,webCallback:true}),/unvollständig/);
});
test('personal VM fails closed for other accounts and cannot start browser relay', async () => {
  const chat=require('../server/chatgpt');
  const origin='https://vm.example';
  process.env.FW_CHATGPT_MODE='personal-vm';
  process.env.FW_CHATGPT_ORIGIN=origin;
  process.env.FW_PUBLIC_URL=origin;
  process.env.FW_CHATGPT_OWNER_ID='owner';
  assert.equal((await chat('status','foreign','session',{}, {origin})).disabled,true);
  const owner=await chat('status','owner','session',{}, {origin});
  assert.equal(owner.canStart,false);
  await assert.rejects(chat('start','owner','session',{port:4321},{origin}),/Persönliche VM/);
  fs.rmSync(process.env.FW_DATA_DIR,{recursive:true,force:true});
});
