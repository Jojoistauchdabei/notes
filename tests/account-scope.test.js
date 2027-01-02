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
  let reloads = 0;
  function boot(user, fetch) {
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
      window, document, fetch, localStorage, sessionStorage, navigator:{onLine:false},
      location:{origin:'https://test.invalid',search:'',reload(){reloads++;}},
      URLSearchParams, XMLHttpRequest:Request, AbortController, crypto:require('node:crypto').webcrypto,
      addEventListener:(name,fn)=>{listeners[name]=fn;}
    });
    return {scope:window.FederwerkScope, window, listeners, document, reloads:()=>reloads};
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

test('a failed local flush keeps the account view alive instead of discarding memory', async () => {
  const page = fixture().boot('A');
  // The account boundary may already have changed; the in-memory copy still
  // must survive a failed flush so the user can retry its save.
  page.window.flushLibraryBeforeSwitch = () => Promise.reject(new Error('full'));
  assert.equal(await page.scope.leave(), false);
  assert.equal(page.scope.signal.aborted, false);
  assert.equal(page.document.documentElement.style.visibility, '');
  assert.equal(page.reloads(), 0);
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

test('offline logout retries only for A and releases the lock when B has signed in', async () => {
  const {boot} = fixture();
  boot('A').scope.change(true);
  let status = 503, session = 'A';
  const calls = [];
  const page = boot('B', async (url, opts) => {
    if (url === '/api/auth/me') return Response.json({user:{id:session}});
    calls.push([url, opts.headers['X-Federwerk-Account']]);
    return {ok:false,status};
  });
  await page.listeners.online();
  assert.equal(boot('A').scope.id, '', 'temporary failure must retain the lock');
  status = 409; // requireUser found a valid session with a different owner
  await page.listeners.online();
  assert.equal(boot('A').scope.id, '', '409 alone cannot restore the old session');
  session = 'B';
  await page.listeners.online();
  assert.equal(page.scope.active(), false);
  assert.deepEqual(calls, Array(3).fill(['/api/auth/logout','A']));
  assert.equal(boot('B').scope.id, 'B');
});

test('learning stats stay local to the same account across an offline restart', () => {
  const {boot,localStorage} = fixture();
  const learn = user => {
    const window = {FederwerkScope:boot(user).scope,localStorage};
    // The page keeps its stats private, so expose them for this test only.
    const source = fs.readFileSync(require.resolve('../js/learn.js'),'utf8');
    const end = source.lastIndexOf('})();');
    vm.runInNewContext(source.slice(0,end) + 'window.stats = {saveStats, getStats:() => stats};\n' + source.slice(end), {window});
    return window.stats;
  };
  localStorage.setItem('federwerkLearnStats', '{"xp":123}');
  learn('A').saveStats({xp:42});
  assert.equal(learn().getStats().xp,42);
  assert.equal(learn('B').getStats().xp,0);
  assert.equal(learn(null).getStats().xp,0);
  assert.equal(learn('A').getStats().xp,42);
  assert.equal(localStorage.getItem('federwerkLearnStats'),'{"xp":123}');
});

test('offline logout immediately locks the library and anonymous retries never revoke an unrelated cookie', async () => {
  const {boot} = fixture();
  const a = boot('A');
  const requests = [];
  const fetch = async (url, opts) => {
    requests.push([url, opts.headers['X-Federwerk-Account']]);
    return Response.json({ok:true});
  };
  function client(scope) {
    const window = {};
    vm.runInNewContext(fs.readFileSync(require.resolve('../js/api.js'),'utf8'), {
      window, crypto, FederwerkScope:scope, FormData, URLSearchParams, location:{search:''},
      navigator:{onLine:false}, fetch:async () => { throw Error('offline'); }
    });
    return window.FederwerkApi;
  }
  await client(a.scope).logout();
  assert.equal(a.document.documentElement.style.visibility,'hidden');
  const anon = boot('A',fetch);
  assert.equal(anon.scope.id,'');
  await client(anon.scope).logout();
  assert.deepEqual(requests,[]);
  await anon.listeners.online();
  assert.deepEqual(requests,[['/api/auth/logout','A']]);
  assert.equal(boot('B').scope.id,'B');
});

test('a successful HTML fallback cannot clear an offline logout lock', async () => {
  const {boot} = fixture();
  boot('A').scope.change(true);
  const page = boot(null, async () => new Response('<html>App shell</html>', {
    headers:{'Content-Type':'text/html'}
  }));
  await page.listeners.online();
  assert.equal(boot('A').scope.id, '');
});
