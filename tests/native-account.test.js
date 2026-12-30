'use strict';
// No socket or identity provider. Both clients use the actual API handler
// with synthetic sessions and a throwaway SQLite database.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { Readable } = require('node:stream');
const { DatabaseSync } = require('node:sqlite');
const { transformSync } = require('esbuild');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-account-'));
process.env.FW_DATA_DIR = tmp;
process.env.FW_FILES_DIR = process.env.FW_ARCHIVE_DIR = tmp;
const db = require('../server/db');
const auth = require('../server/auth');
const { handleApi } = require('../server/index');
const sessions = {};
for (const id of ['A','B']) {
  db.auth().prepare('INSERT INTO users (id,email,name,pass_hash,pass_salt,created_at,email_verified_at) VALUES (?,?,?,?,?,?,?)')
    .run(id, id.toLowerCase() + '@example.invalid', id, '', '', Date.now(), Date.now());
  sessions[id] = auth.COOKIE + '=' + auth.issue(id, 'synthetic').token;
}
test.after(() => { db.closeAll(); fs.rmSync(tmp, {recursive:true,force:true}); });

async function local(user, url, {method = 'GET', headers, body} = {}) {
  const req = Readable.from(body ? [Buffer.from(body)] : []);
  req.method = method;
  req.headers = Object.fromEntries(new Headers(headers));
  req.headers.cookie ??= sessions[user] || '';
  req.socket = {remoteAddress:'127.0.0.1'};
  const res = {
    writeHead(status, headers) { this.status = status; this.headers = headers; },
    end(data) { this.data = data; }
  };
  try { await handleApi(req, res, new URL(url, 'https://test.invalid')); }
  catch (e) {
    if (!e.status) throw e;
    return Response.json({error:e.message}, {status:e.status});
  }
  return new Response(res.data, res);
}

function expo(fetch, stores = new Map()) {
  function openDatabaseSync(name) {
    if (!stores.has(name)) stores.set(name,new DatabaseSync(':memory:'));
    const store = stores.get(name);
    return {
      execSync: sql => store.exec(sql),
      runSync: (sql, params=[]) => store.prepare(sql).run(...params),
      runAsync: async (sql, params=[]) => store.prepare(sql).run(...params),
      getFirstSync: sql => store.prepare(sql).get(),
      getAllAsync: async (sql, params=[]) => store.prepare(sql).all(...params),
      closeAsync: async () => {}, // The named in-memory file survives a simulated restart.
      withTransactionSync(fn) {
        store.exec('BEGIN');
        try { fn(); store.exec('COMMIT'); }
        catch (e) { store.exec('ROLLBACK'); throw e; }
      }
    };
  }
  openDatabaseSync('federwerk.db');
  const modules = {
    'expo-constants': {expoConfig:{extra:{API_URL:'https://test.invalid'}}},
    'expo-sqlite': {openDatabaseSync}
  };
  for (const name of ['sqlite','backend','sync']) {
    const source = fs.readFileSync(require.resolve('../ios/services/' + name + '.ts'), 'utf8');
    const {code} = transformSync(source, {loader:'ts',format:'cjs'});
    const module = {exports:{}};
    vm.runInNewContext(code, {module, require: key => modules[key], fetch});
    modules['./' + name] = module.exports;
  }
  return {store:stores.get('federwerk.db'), sqlite:modules['./sqlite'], backend:modules['./backend'], sync:modules['./sync']};
}

test('Expo never sends an unpaired queue or writes A’s offline draft under cookie B', async t => {
  let cookie = 'B', requests = 0;
  const {store,backend,sync} = expo((url, opts) => {
    requests++;
    if (cookie === 'device') {
      return local('device',url,opts).then(res => {
        if (res.headers.has('set-cookie')) sessions.device = res.headers.get('set-cookie').split(';')[0];
        return res;
      });
    }
    return local(cookie,url,opts);
  });
  t.after(() => store.close());
  await sync.enqueueNote({id:'local',title:'A draft',created:'today',updated:'today',image_data:null});
  const queueSize = () => store.prepare('SELECT count(*) n FROM sync_queue').get().n;
  assert.equal((await sync.syncNow()).ok, false);
  assert.equal(requests, 0);
  const mobile = require('../server/mobile');
  await assert.rejects(backend.connectDevice(mobile.pair('A').code), /Konto gewechselt/);
  assert.equal(queueSize(),1);
  sessions.pairing = auth.COOKIE + '=' + auth.issue('A','pairing-device').token;
  cookie = 'pairing';
  await assert.rejects(backend.connectDevice(mobile.pair('A').code), /Nicht angemeldet/);
  cookie = 'device';
  await backend.connectDevice(mobile.pair('A').code);
  cookie = 'B';
  await assert.rejects(backend.connectDevice(mobile.pair('B').code), /anderen Konto/);
  assert.equal((await sync.syncNow()).ok, false);
  assert.equal(queueSize(), 1);
  assert.deepEqual((await (await local('B','/api/mobile/notes')).json()).items, []);
  await assert.rejects(backend.loadLearningProgress(), /Konto gewechselt/);
  cookie = 'A';
  assert.equal((await sync.syncNow()).ok, true);
  assert.equal(queueSize(), 0);
  assert.equal((await backend.listNotes()).items[0].title, 'A draft');
});

test('deletion requires identity, account binding and explicit confirmation, with no deletion or duplicate request', async () => {
  const request = (cookie, account, confirmAccountId) => local(cookie, '/api/account/deletion-request', {
    method:'POST', headers:{'Content-Type':'application/json', ...(account && {'X-Federwerk-Account':account})},
    body: JSON.stringify({confirmAccountId})
  });
  assert.equal((await request(null,'A','A')).status,401);
  assert.equal((await request('B','A','A')).status,409);
  assert.equal((await request('A',null,'A')).status,400);
  assert.equal((await request('A','A','B')).status,400);
  assert.equal((await request('A','A')).status,400);
  for (let i=0; i<2; i++) {
    const res = await request('A','A','A');
    assert.equal(res.status,202);
    assert.equal(res.headers.get('cache-control'),'no-store');
    assert.equal((await res.json()).status,'pending');
  }
  assert.deepEqual(db.auth().prepare('SELECT user_id FROM account_deletion_requests').all().map(row=>row.user_id),['A']);
  for (const user of ['A','B']) assert.equal((await local(user,'/api/auth/me')).status,200);
});

test('account dialog sends nothing on cancel and never requests deletion for a changed cookie', async () => {
  let cookie = 'B', confirmed = false, changeCookie = false;
  const messages = {style:{}}, posts = [];
  const window = {
    crypto,
    FederwerkScope: {id:'B', base:'', active:()=>true},
    FederwerkDialog: {confirm: async text => {
      assert.match(text,/b@example.invalid/);
      if (changeCookie) cookie = 'A';
      return confirmed;
    }},
    FormData, URLSearchParams, location:{search:''},
    document: {addEventListener(){}, getElementById:id=>id==='awMsg' ? messages : null},
    fetch: (url, opts) => {
      if (opts.method === 'POST') posts.push(opts.headers['X-Federwerk-Account']);
      return local(cookie,url,opts);
    }
  };
  window.window = window;
  vm.createContext(window);
  for (const file of ['api','appwrite-files']) {
    vm.runInContext(fs.readFileSync(require.resolve('../js/'+file+'.js'),'utf8'),window);
  }
  const button = {disabled:false};
  const request = () => window.FederwerkFilesUI.requestAccountDeletion(button);
  await request();
  assert.equal(button.disabled,false);
  assert.deepEqual(posts,[]);
  confirmed = true;
  changeCookie = true;
  await request();
  assert.deepEqual(posts,['B']);
  assert.match(messages.textContent,/nicht bestätigt/);
  cookie = 'B';
  changeCookie = false;
  await request();
  assert.match(messages.textContent,/noch aktiv/);
  assert.deepEqual(posts,['B','B']);
});

test('the offline worker does not intercept session, callback or private document responses', () => {
  const handlers = {};
  vm.runInNewContext(fs.readFileSync(require.resolve('../sw.js'),'utf8'), {
    URL, self:{location:{origin:'https://test.invalid'},addEventListener:(type,fn)=>{handlers[type]=fn;}}
  });
  for (const path of ['/api/auth/me','/api/auth/workos/callback','/api/mobile/notes','/api/files/synthetic']) {
    handlers.fetch({request:new Request('https://test.invalid'+path),respondWith:()=>assert.fail(path)});
  }
});

test('logout is bound to the matching synthetic session and leaves the other sessions active', async () => {
  sessions.extra = auth.COOKIE + '=' + auth.issue('A','second-device').token;
  const logout = owner => local('extra', '/api/auth/logout', {
    method:'POST', headers:{'X-Federwerk-Account':owner}
  });
  assert.equal((await logout('B')).status,409);
  assert.equal((await local('extra','/api/auth/me')).status,200);
  const result = await logout('A');
  assert.equal((await result.json()).ok,true);
  assert.match(result.headers.get('set-cookie'),/Max-Age=0/);
  assert.equal((await local('extra','/api/auth/me')).status,401);
  for (const user of ['A','B']) assert.equal((await local(user,'/api/auth/me')).status,200);
});

test('Tauri keeps the login on the configured HTTPS service even with a foreign API override', () => {
  const {API_URL} = require('../ios/app.json').expo.extra;
  assert.equal(new URL(API_URL).protocol, 'https:');
  for (const origin of ['tauri://localhost','https://tauri.localhost','http://tauri.localhost']) {
    const link = {}, requests = [], values = new Map([['federwerkApiV1','{"base":"https://other.invalid"}']]);
    const storage = {getItem:k=>values.get(k),setItem:(k,v)=>values.set(k,v)};
    const scope = {
      location:new URL(origin+'/?api=https://foreign.invalid&redirect=https://foreign.invalid'),
      document:{querySelector:selector=>selector === '.aw-workos-login' ? link : null},
      navigator:{onLine:false}, localStorage:storage, sessionStorage:storage, addEventListener(){},
      URLSearchParams, AbortController, crypto, XMLHttpRequest:class {
        open(_,url) { requests.push(url); }
        setRequestHeader() {}
        send() { this.status = 401; }
      }
    };
    scope.window = scope;
    vm.runInNewContext(fs.readFileSync(require.resolve('../js/account-scope.js'),'utf8'),scope);
    vm.runInNewContext(fs.readFileSync(require.resolve('../js/api.js'),'utf8'),scope);
    assert.equal(scope.FederwerkApi.cfg().base,'');
    assert.deepEqual(requests,['/api/auth/me']);
    assert.equal(link.href,API_URL+'/api/auth/workos/login');
    assert.equal(link.referrerPolicy,'no-referrer');
  }
});

test('WorkOS callback binds HTTPS origin, browser, session, state and S256 proof before issuing a cookie', async t => {
  const { WorkOS } = require('@workos-inc/node');
  const { createHash } = require('node:crypto');
  const origin = 'https://test.invalid';
  const config = {FW_PUBLIC_URL:origin, WORKOS_CLIENT_ID:'client_mock', WORKOS_API_KEY:'sk_test_mock'};
  for (const [key,value] of Object.entries(config)) {
    const old = process.env[key];
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
    process.env[key] = value;
  }
  const manager = new WorkOS(config.WORKOS_API_KEY,{clientId:config.WORKOS_CLIENT_ID}).userManagement;
  const challenges = new Map();
  let exchanges = 0;
  t.mock.method(Object.getPrototypeOf(manager),'authenticateWithCode', async ({code,codeVerifier}) => {
    exchanges++;
    if (createHash('sha256').update(codeVerifier).digest('base64url') !== challenges.get(code))
      throw Object.assign(new Error('private-provider-error'),{code:'private-provider-error'});
    return {user:{email:code[0]+'@example.invalid',emailVerified:!code.endsWith('unverified')},
      accessToken:'private-token',refreshToken:'private-refresh'};
  });
  const call = (path,cookie='',headers={}) => local(null,path,{headers:{host:'test.invalid',cookie,...headers}});
  const login = '/api/auth/workos/login';
  const callback = '/api/auth/workos/callback';
  const begin = async (code,user) => {
    const start = await call(login,sessions[user]);
    assert.equal(start.status,302);
    const url = new URL(start.headers.get('location'));
    const state = url.searchParams.get('state');
    assert.equal(url.searchParams.get('redirect_uri'),origin+callback);
    assert.equal(url.searchParams.get('code_challenge_method'),'S256');
    assert.match(url.searchParams.get('code_challenge'),/^[a-zA-Z0-9_-]{43}$/);
    assert.doesNotMatch(url.href,/code_verifier|sk_test_mock|fw_session|private-/);
    challenges.set(code,url.searchParams.get('code_challenge'));
    const proof = start.headers.get('set-cookie').split(';')[0];
    assert.ok(!url.href.includes(proof.split('=')[1]));
    return {url:callback+'?state='+state+'&code='+code,proof,cookie:[proof,sessions[user]].filter(Boolean).join('; ')};
  };
  assert.equal((await call(login+'?redirect_uri=https://foreign.invalid')).status,400);
  for (const headers of [{host:'other.invalid'},{origin:'http://test.invalid'},{origin:'https://other.invalid'}])
    assert.equal((await call(login,'',headers)).status,403);
  // Behind the tunnel the internal proxy reports http; the proof stays HTTPS-only.
  const proxied = await call(login,'',{'x-forwarded-proto':'http'});
  assert.equal(proxied.status,302);
  assert.match(proxied.headers.get('set-cookie'),/; Secure/);
  process.env.FW_PUBLIC_URL = 'http://test.invalid';
  assert.equal((await call(login)).status,503);
  process.env.FW_PUBLIC_URL = origin;
  const a = await begin('a-first');
  const b = await begin('b-second');
  assert.equal((await call(a.url,a.cookie,{host:'other.invalid'})).status,403);
  assert.equal((await call(a.url,a.cookie,{origin:'https://other.invalid'})).status,403);
  assert.equal((await call(a.url,b.cookie)).status,400);
  assert.equal((await call(a.url+'&state=another',a.cookie)).status,400);
  assert.equal(exchanges,0);
  const responses = await Promise.all([call(a.url+'&returnTo=https://other.invalid',a.cookie),call(a.url,a.cookie)]);
  assert.deepEqual(responses.map(r=>r.status),[302,400]);
  assert.equal(exchanges,1);
  const success = responses[0];
  assert.equal(success.headers.get('location'),'/');
  assert.equal(success.headers.get('referrer-policy'),'no-referrer');
  assert.equal(success.headers.get('cache-control'),'no-store');
  const cookie = success.headers.get('set-cookie');
  assert.match(cookie,/fw_session=.*HttpOnly; SameSite=Lax; Max-Age=\d+; Secure/);
  assert.doesNotMatch(cookie,/private-/);
  assert.equal((await (await call('/api/auth/me',cookie.split(';')[0])).json()).user.id,'A');
  const swapped = await call(b.url.replace('b-second','a-first'),b.cookie);
  assert.equal(swapped.status,502);
  assert.doesNotMatch(await swapped.text(),/private-/);
  assert.equal((await call(b.url,b.cookie)).status,400);
  const changed = await begin('a-changed','A');
  assert.equal((await call(changed.url,changed.proof+'; '+sessions.B)).status,409);
  const wrong = await begin('b-wrong','A');
  assert.equal((await call(wrong.url,wrong.cookie)).status,409);
  const unverified = await begin('a-unverified');
  assert.equal((await call(unverified.url,unverified.cookie)).status,403);
  sessions.workos = auth.COOKIE + '=' + auth.issue('A','workos-device').token;
  const refresh = await begin('a-verified','workos');
  assert.equal((await call(refresh.url,refresh.cookie)).status,302);
  assert.equal((await local('workos','/api/auth/me')).status,401);
  assert.equal((await local('A','/api/auth/me')).status,200);
  // An unconfirmed address: the first confirmed login revokes everything older.
  sessions.old = auth.COOKIE + '=' + auth.issue('A','old-device').token;
  db.auth().prepare("UPDATE users SET email_verified_at = NULL WHERE id = 'A'").run();
  const confirm = await begin('a-confirm','A');
  assert.equal((await call(confirm.url,confirm.cookie)).status,302);
  assert.equal((await local('old','/api/auth/me')).status,401);
  sessions.A = auth.COOKIE + '=' + auth.issue('A','synthetic').token;
  const expired = await begin('a-expired');
  const now = Date.now();
  t.mock.method(Date,'now',()=>now+300001);
  assert.equal((await call(expired.url,expired.cookie)).status,400);
});

test('Expo locks legacy SQLite offline, survives restart and preserves separate A → B → A queues and files', async t => {
  const stores = new Map(), requests = [];
  t.after(() => { for (const db of stores.values()) db.close(); });
  let cookie = '', offline = false;
  const fetch = async (url, opts) => {
    const path = new URL(url).pathname;
    requests.push([path,opts.headers['X-Federwerk-Account']]);
    if (offline) throw Error('offline');
    const res = await local(null,url,{...opts,headers:{...opts.headers,cookie}});
    if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
    return res;
  };
  const draft = title => ({id:'same-id',title,created:'today',updated:'today',image_data:null});
  const pair = id => app.backend.connectDevice(require('../server/mobile').pair(id).code);
  const titles = async () => Array.from(await app.sqlite.query('SELECT title FROM notes'), r=>r.title);
  const queued = async () => (await app.sqlite.query('SELECT * FROM sync_queue')).length;
  let app = expo(fetch,stores);
  await app.sync.enqueueNote(draft('A private'));
  await pair('A');
  const original = cookie;
  await app.sqlite.run("INSERT INTO craft_imports (id,kind,title,created) VALUES ('a','psd','A file','today')");
  // Simulate the installed schema from before the session pointer was added.
  app.store.exec('DROP TABLE device_session');
  app = expo(fetch,stores);
  assert.deepEqual(await titles(),['A private']);
  offline = true;
  await app.backend.logout();
  assert.deepEqual(await titles(),[]);
  assert.equal(app.sqlite.session().db,null);
  app = expo(fetch,stores);
  const before = requests.length;
  assert.deepEqual(await titles(),[]);
  assert.equal((await app.sync.syncNow()).ok,false);
  await assert.rejects(app.backend.currentAccount(),/koppeln/);
  await assert.rejects(app.sync.enqueueNote(draft('locked')),/koppeln/);
  assert.equal(requests.length,before);
  offline = false;
  await pair('B');
  assert.deepEqual(requests[before],['/api/auth/logout','A']);
  assert.equal((await local(null,'/api/auth/me',{headers:{cookie:original}})).status,401);
  assert.equal(stores.size,2);
  assert.deepEqual(await titles(),[]);
  assert.equal((await app.sqlite.listCraftImports()).length,0);
  assert.equal(await queued(),0);
  await app.sync.enqueueNote(draft('B private'));
  app = expo(fetch,stores);
  assert.deepEqual(await titles(),['B private']);
  assert.equal(await queued(),1);
  await app.backend.logout();
  await pair('A');
  assert.deepEqual(await titles(),['A private']);
  assert.equal(await queued(),1);
  assert.equal((await app.sqlite.listCraftImports())[0].title,'A file');
  await app.backend.logout();
  await pair('B');
  assert.deepEqual(await titles(),['B private']);
  assert.equal(await queued(),1);
});

test('Expo drops delayed reads, uploads and draft saves even with colliding note and queue IDs after switching', async t => {
  const stores = new Map(), mobile = require('../server/mobile');
  t.after(() => { for (const db of stores.values()) db.close(); });
  const held = {POST:Promise.withResolvers(),GET:Promise.withResolvers()};
  const release = Promise.withResolvers();
  let cookie = '';
  const app = expo(async (url,opts) => {
    const res = await local(null,url,{...opts,headers:{...opts.headers,cookie}});
    if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
    if (url.includes('/mobile/notes') && opts.headers['X-Federwerk-Account']==='A') {
      held[opts.method].resolve();
      await release.promise;
    }
    return res;
  },stores);
  const draft = title => ({id:'collision',title,created:'today',updated:'today',image_data:null});
  await app.backend.connectDevice(mobile.pair('A').code);
  const old = app.sqlite.session();
  await app.sync.enqueueNote(draft('A delayed'));
  const upload = app.sync.syncNow();
  await held.POST.promise;
  const pull = app.sync.pullNotes();
  await held.GET.promise;
  await app.backend.logout();
  await app.backend.connectDevice(mobile.pair('B').code);
  await app.sync.enqueueNote(draft('B current'));
  await assert.rejects(app.sync.enqueueNote(draft('A stale'),old),/Konto gewechselt/);
  release.resolve();
  await assert.rejects(pull,/Konto gewechselt/);
  assert.equal((await upload).ok,false);
  const notes = await app.sqlite.query('SELECT * FROM notes');
  assert.equal(notes.length,1);
  assert.equal(notes[0].title,'B current');
  assert.equal(notes[0].synced,0);
  assert.equal((await app.sqlite.query('SELECT * FROM sync_queue')).length,1);
  assert.equal((await app.backend.listNotes()).items.length,0);
  assert.equal((await app.sync.syncNow()).ok,true);
  assert.equal((await app.backend.listNotes()).items[0].title,'B current');
  await app.backend.logout();
  await app.backend.connectDevice(mobile.pair('A').code);
  assert.equal((await app.sqlite.query('SELECT * FROM sync_queue')).length,1);
  await assert.rejects(app.sync.enqueueNote(draft('stale same owner'),old),/Konto gewechselt/);
});

test('Expo serializes late pairing, logout and the next pairing without restoring the stale session', async t => {
  const stores = new Map(), mobile = require('../server/mobile');
  t.after(() => { for (const db of stores.values()) db.close(); });
  const held = Promise.withResolvers(), release = Promise.withResolvers();
  const logoutStarted = Promise.withResolvers(), finish = Promise.withResolvers();
  const paths = [];
  let cookie = '', delay = false;
  const app = expo(async (url,opts) => {
    const path = new URL(url).pathname;
    paths.push(path);
    const res = await local(null,url,{...opts,headers:{...opts.headers,cookie}});
    if (delay && path === '/api/mobile/redeem') {
      held.resolve();
      await release.promise;
    }
    if (path === '/api/auth/logout') {
      logoutStarted.resolve();
      await finish.promise;
    }
    if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
    return res;
  },stores);
  await app.backend.connectDevice(mobile.pair('A').code);
  const original = cookie;
  delay = true;
  const stale = app.backend.connectDevice(mobile.pair('A').code);
  await held.promise;
  const leaving = app.backend.logout();
  assert.equal(app.sqlite.session().db,null);
  assert.equal(paths.at(-1),'/api/mobile/redeem');
  release.resolve();
  await assert.rejects(stale,/Konto gewechselt/);
  await logoutStarted.promise;
  const next = app.backend.connectDevice(mobile.pair('B').code);
  await assert.rejects(app.backend.connectDevice('duplicate'),/läuft bereits/);
  assert.equal(paths.at(-1),'/api/auth/logout');
  finish.resolve();
  await Promise.all([leaving,next]);
  assert.equal(paths.filter(p=>p==='/api/auth/logout').length,1);
  assert.equal((await local(null,'/api/auth/me',{headers:{cookie:original}})).status,401);
  assert.equal((await app.backend.currentAccount()).user.id,'B');
  assert.equal(app.sqlite.session().owner,'B');
});

test('Expo misst die Antwortzeit und liefert sie nur mit der naechsten Messung ab', async t => {
  const seen = [];
  const {store,sqlite,backend} = expo(async (url,opts) => {
    seen.push([new URL(url).pathname,opts.headers['X-Federwerk-Ping'],opts.headers['X-Federwerk-Account']]);
    await new Promise(done => setTimeout(done,15));
    return new Response('{"ok":true,"items":[]}');
  });
  t.after(() => store.close());
  await assert.rejects(backend.ping());
  sqlite.activate('A');
  await backend.ping();
  await backend.listNotes();
  assert.deepEqual(seen.map(s => s[0]),['/api/ping','/api/ping','/api/mobile/notes']);
  assert.equal(seen[0][1],undefined);
  assert.ok(Number(seen[1][1]) >= 10 && Number(seen[1][1]) < 5000);
  assert.equal(seen[2][1],undefined);
  assert.equal(seen[1][2],'A');
});
