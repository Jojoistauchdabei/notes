'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const source = fs.readFileSync(require.resolve('../js/account-scope.js'), 'utf8');

function fixture() {
  function storage() {
    const data = new Map();
    return {getItem:k=>data.get(k) ?? null, setItem:(k,v)=>data.set(k,v), removeItem:k=>data.delete(k)};
  }
  const localStorage = storage(), sessionStorage = storage();
  function boot(user) {
    const listeners = {};
    const window = {};
    const document = {documentElement:{style:{}}};
    class Request {
      open() {}
      setRequestHeader() {}
      send() {
        if (user === undefined) throw Error('offline');
        this.status = user ? 200 : 401;
        this.responseText = JSON.stringify({user:{id:user}});
      }
    }
    vm.runInNewContext(source, {
      window, document, localStorage, sessionStorage, navigator:{onLine:false},
      location:{origin:'https://test.invalid',search:'',reload(){}},
      URLSearchParams, XMLHttpRequest:Request, AbortController, crypto:require('node:crypto').webcrypto,
      addEventListener:(name,fn)=>{listeners[name]=fn;}
    });
    return {scope:window.FederwerkScope, listeners, document};
  }
  return {boot, localStorage};
}

test('A, B and anonymous retain separate stores without adopting legacy data', () => {
  const {boot,localStorage} = fixture();
  const key = 'grimoire-dnd-v1';
  localStorage.setItem(key,'unknown');
  const anon = boot(null).scope;
  assert.equal(anon.storage.getItem(key),null);
  anon.storage.setItem(key,'anonymous');
  const a = boot('A').scope;
  assert.equal(a.storage.getItem(key),null);
  a.storage.setItem(key,'unsynced');
  assert.equal(boot().scope.storage.getItem(key),'unsynced');
  const b = boot('B').scope;
  assert.notEqual(a.prefix,b.prefix);
  assert.equal(b.storage.getItem(key),null);
  b.storage.setItem(key,'B');
  assert.equal(boot('A').scope.storage.getItem(key),'unsynced');
  assert.equal(boot(null).scope.storage.getItem(key),'anonymous');
  assert.equal(localStorage.getItem(key),'unknown');
});

test('offline logout invalidates other tabs and prevents stale cookie restoration', () => {
  const {boot} = fixture();
  const first = boot('A'), other = boot('A');
  first.scope.change(true);
  assert.equal(first.scope.signal.aborted,true);
  assert.equal(other.scope.active(),false);
  other.listeners.storage();
  assert.equal(other.scope.signal.aborted,true);
  assert.equal(other.document.documentElement.style.visibility,'hidden');
  assert.equal(boot().scope.id,'');
  assert.equal(boot('A').scope.id,'');
});

test('late response body is rejected without retry after an account switch', async () => {
  const {scope} = fixture().boot('A');
  let release, started, requests = 0;
  const reading = new Promise(resolve => { started = resolve; });
  const window = {};
  vm.runInNewContext(fs.readFileSync(require.resolve('../js/api.js'), 'utf8'), {
    window, FederwerkScope:scope, FormData, URLSearchParams, crypto, location:{search:''},
    fetch: async (url, opts) => {
      requests++;
      assert.equal(opts.headers['X-Federwerk-Account'],'A');
      return {ok:true,status:200,headers:{get:()=> 'application/json'},json:()=>{
        started();
        return new Promise(resolve => { release = resolve; });
      }};
    }
  });
  const result = window.FederwerkApi.getDoc('local');
  await reading;
  scope.change(false,'B');
  release({doc:{title:'private'}});
  await assert.rejects(result,/Konto gewechselt/);
  assert.equal(requests,1);
});
