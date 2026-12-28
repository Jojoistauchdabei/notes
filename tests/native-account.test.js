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
  db.auth().prepare('INSERT INTO users VALUES (?,?,?,?,?,?)')
    .run(id, id + '@example.invalid', id, '', '', Date.now());
  sessions[id] = auth.COOKIE + '=' + auth.issue(id, 'synthetic').token;
}
test.after(() => { db.closeAll(); fs.rmSync(tmp, {recursive:true,force:true}); });

async function local(user, url, {method = 'GET', headers, body} = {}) {
  const req = Readable.from(body ? [Buffer.from(body)] : []);
  req.method = method;
  req.headers = Object.fromEntries(new Headers(headers));
  req.headers.cookie = sessions[user] || '';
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

function expo(fetch) {
  const store = new DatabaseSync(':memory:');
  const modules = {
    'expo-constants': {expoConfig:{extra:{API_URL:'https://test.invalid'}}},
    'expo-sqlite': {openDatabaseSync: () => ({
      execSync: sql => store.exec(sql),
      runSync: (sql, params) => store.prepare(sql).run(...params),
      getAllSync: (sql, params) => store.prepare(sql).all(...params)
    })}
  };
  for (const name of ['sqlite','backend','sync']) {
    const source = fs.readFileSync(require.resolve('../ios/services/' + name + '.ts'), 'utf8');
    const {code} = transformSync(source, {loader:'ts',format:'cjs'});
    const module = {exports:{}};
    vm.runInNewContext(code, {module, require: key => modules[key], fetch});
    modules['./' + name] = module.exports;
  }
  return {store, backend:modules['./backend'], sync:modules['./sync']};
}

test('Expo never sends an unpaired queue or writes A’s offline draft under cookie B', async t => {
  let cookie = 'B', requests = 0;
  const {store,backend,sync} = expo((url, opts) => {
    requests++;
    return local(cookie,url,opts);
  });
  t.after(() => store.close());
  await sync.enqueueNote({id:'local',title:'A draft',created:'today',updated:'today',image_data:null});
  const queueSize = () => store.prepare('SELECT count(*) n FROM sync_queue').get().n;
  assert.equal((await sync.syncNow()).ok, false);
  assert.equal(requests, 0);
  const mobile = require('../server/mobile');
  await backend.connectDevice(mobile.pair('A').code);
  await assert.rejects(backend.connectDevice(mobile.pair('B').code), /anderen Konto/);
  assert.equal((await sync.syncNow()).ok, false);
  assert.equal(queueSize(), 1);
  assert.deepEqual((await (await local('B','/api/mobile/notes')).json()).items, []);
  await assert.rejects(backend.listLearningProgress(), /Konto gewechselt/);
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
    FederwerkScope: {id:'B', base:'', active:()=>true},
    FederwerkDialog: {confirm: async text => {
      assert.match(text,/B@example.invalid/);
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
