'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../js/home-chat.js'), 'utf8');
const PORT_KEY = 'federwerk.chatgpt.loopback.v1';

function fixture(hash, data = new Map(), opts = {}) {
  const handlers = {}, calls = [];
  let assigned, replaceCall;
  const location = { hash, pathname:'/', search:'', origin:'https://example.test', assign(v) { assigned = v; } };
  const dom = () => ({
    classList: { add() {}, remove() {}, contains() { return true; } },
    querySelector(q) { return q === 'select' ? null : dom(); },
    querySelectorAll() { return []; },
    append() {}, addEventListener() {}, focus() {}, requestSubmit() {},
    setAttribute() {}, closest() { return null; }
  });
  const doc = { createElement: dom, body: { appendChild() {}, classList: dom().classList } };
  // Mount stores the root and click handler. The API can be exercised exactly
  // as the button and account-change events invoke it without contacting OpenAI.
  const root = dom(), listeners = {};
  root.addEventListener = (name, fn) => { listeners[name] = fn; };
  doc.createElement = tag => tag === 'section' ? root : dom();
  const context = {
    URLSearchParams, Date, location, document:doc,
    sessionStorage:{ getItem:k => data.get(k), setItem:(k,v) => data.set(k,v), removeItem:k=>data.delete(k) },
    localStorage:{ getItem:()=>null,setItem(){} },
    history:{ replaceState(...args) { replaceCall=args; } },
    window:{ addEventListener:(name, fn)=>{handlers[name]=fn;} },
    fetch: async (url, init) => {
      calls.push({url, body:JSON.parse(init.body)});
      return { status:200,ok:true,json:async()=>url.endsWith('/start') ? {url:'https://auth.openai.com/mock'} : (opts.provider || {connected:false}) };
    }
  };
  vm.runInNewContext(source, context);
  return { data, calls, handlers, listeners, context, get assigned(){return assigned;}, get replaceCall(){return replaceCall;} };
}
const settle = () => new Promise(resolve=>setImmediate(resolve));
test('loopback helper port survives reload and account-change; callback credentials are not stored', async () => {
  const first = fixture('#chatgpt-port=4321');
  assert.equal(JSON.parse(first.data.get(PORT_KEY)).port,4321);
  assert.equal(first.replaceCall[2],'/');
  const reload = fixture('', first.data);
  reload.context.window.toggleHomeChat();
  await settle();
  reload.listeners.click({target:{closest: q => q === '[data-provider-action]' ? {dataset:{providerAction:'start'}} : null}});
  await settle();
  assert.equal(reload.calls.find(c=>c.url.endsWith('/start')).body.port,4321);
  assert.equal(reload.assigned,'https://auth.openai.com/mock');
  reload.handlers['federwerk:account-change']();
  await settle();
  assert.equal(reload.calls.filter(c=>c.url.endsWith('/status')).length,2);
  const callback = fixture('#chatgpt-callback=state=s&code=secret&client_id=c',first.data);
  assert.equal(callback.data.has(PORT_KEY),false);
  assert.equal(callback.replaceCall[2],'/');
  callback.handlers.load();
  await settle();
  assert.equal(callback.calls.find(c=>c.url.endsWith('/finish')).body.code,'secret');
  assert.equal([...callback.data.values()].some(v=>v.includes('secret')),false);
});
test('expired or invalid loopback ports do not start an authorization', async () => {
  for (const hash of ['', '#chatgpt-port=bad', '#chatgpt-port=100', '#chatgpt-port=1e4']) {
    const f = fixture(hash,new Map([[PORT_KEY,JSON.stringify({port:4321,until:Date.now()-1})]]));
    f.context.window.toggleHomeChat();
    await settle();
    f.listeners.click({target:{closest: q => q === '[data-provider-action]' ? {dataset:{providerAction:'start'}} : null}});
    await settle();
    assert.equal(f.calls.some(c=>c.url.endsWith('/start')),false);
    assert.equal(f.data.has(PORT_KEY),false);
  }
});

test('approved HTTPS login requires no helper; disabled mode cannot start',async()=>{
  for (const [provider,expected] of [[{connected:false,mode:'approved',canStart:true},true],[{connected:false,mode:'disabled',disabled:true,reason:'Freigabe erforderlich'},false]]) {
    const f=fixture('',new Map(),{provider});
    f.context.window.toggleHomeChat();
    await settle();
    f.listeners.click({target:{closest:q=>q==='[data-provider-action]'?{dataset:{providerAction:'start'}}:null}});
    await settle();
    const start=f.calls.find(c=>c.url.endsWith('/start'));
    assert.equal(!!start,expected);
    if(start) assert.deepEqual(start.body,{});
  }
});
