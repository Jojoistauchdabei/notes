'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Api = require('../js/api.js');

test('Dokument-Sync fragt Metadaten ab und wiederholt vorübergehende Netzwerkfehler unbegrenzt', async () => {
  const originalFetch = global.fetch;
  let requests = 0;
  global.fetch = async (url) => {
    requests++;
    assert.match(String(url), /metadata=1/);
    if (requests === 1) throw new TypeError('temporärer Netzwerkfehler');
    return new Response(JSON.stringify({ items: [{ id: 'note-1', title: 'Heft' }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  try {
    const docs = await Api.listDocs(0, 1000, true);
    assert.equal(requests, 2);
    assert.deepEqual(docs, [{ id: 'note-1', title: 'Heft' }]);
  } finally {
    global.fetch = originalFetch;
  }
});

test('Dokument-Sync wiederholt fehlerhafte 502-Antworten', async () => {
  const originalFetch = global.fetch;
  let requests = 0;
  global.fetch = async () => {
    requests++;
    if (requests === 1) return new Response(JSON.stringify({ error: 'Bad Gateway' }), {
      status: 502,
      headers: { 'content-type': 'application/json' },
    });
    return new Response(JSON.stringify({ items: [] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  try {
    assert.deepEqual(await Api.listDocs(0, 1000, true), []);
    assert.equal(requests, 2);
  } finally {
    global.fetch = originalFetch;
  }
});

test('Schreibzugriffe und Live-Kanal tragen dieselbe Seitenkennung', async () => {
  const original = { fetch: global.fetch, EventSource: global.EventSource };
  const seen = [];
  let url;
  global.fetch = async (path, { method, headers }) => {
    seen.push([method, headers['X-Federwerk-Client']]);
    return Response.json({ items: [] });
  };
  global.EventSource = class { constructor(u) { url = u; } addEventListener() {} };
  try {
    Api.subscribe(['docs'], null, () => {});
    const id = new URL(url, 'http://test.invalid').searchParams.get('client');
    assert.match(id, /^[0-9a-f]{32}$/);
    await Api.listDocs(0);
    await Api.putDoc({ id: 'a' }); await Api.deleteDoc('a');
    await Api.putFolder({ id: 'a' }); await Api.deleteFolder('a');
    assert.deepEqual(seen, [['GET', undefined], ['PUT', id], ['DELETE', id], ['PUT', id], ['DELETE', id]]);
  } finally {
    Object.assign(global, original);
  }
});

function pagedServer(pages) {
  const urls = [];
  global.fetch = async (url) => {
    urls.push(String(url));
    const after = new URL(url, 'https://test.invalid').searchParams.get('after') || '';
    return new Response(JSON.stringify(pages[after]), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return urls;
}
const page = (from, n) => Array.from({ length: n }, (_, i) => ({ id: 'n' + (from + i) }));

test('Dokumentliste folgt dem Cursor bis zum Ende', async t => {
  const originalFetch = global.fetch;
  t.after(() => { global.fetch = originalFetch; });
  const urls = pagedServer({
    '': { items: page(0, 1000), next: 'a+b' },
    'a+b': { items: page(1000, 1000), next: 'c' },
    c: { items: page(2000, 3), next: null },
  });
  const docs = await Api.listDocs(0, 1000, true);
  assert.equal(new Set(docs.map(d => d.id)).size, 2003);
  assert.equal(urls.length, 3);
  assert.ok(urls.every(u => /limit=1000&metadata=1/.test(u)));
  pagedServer({ '': { items: page(0, 1000), next: null } });
  assert.equal((await Api.listDocs(0, 1000, true)).length, 1000);
});

test('eine womöglich abgeschnittene Dokumentliste wird nie als vollständig behandelt', async t => {
  const originalFetch = global.fetch;
  t.after(() => { global.fetch = originalFetch; });
  // Alter Server ohne `next`.
  pagedServer({ '': { items: page(0, 999) } });
  assert.equal((await Api.listDocs(0, 1000, true)).length, 999);
  pagedServer({ '': { items: page(0, 1000) } });
  await assert.rejects(Api.listDocs(0, 1000, true), /Unvollständige/);
  // Cursor, der nicht vorrückt.
  pagedServer({ '': { items: page(0, 1), next: 'x' }, x: { items: page(1, 1), next: 'x' } });
  await assert.rejects(Api.listDocs(0, 1000, true), /Unvollständige/);
});

for (const client of ['../js/api.js', '../app-blood/host/api.js']) {
test(client + ' lädt nur bei bestätigtem Sitzungsverlust oder Kontowechsel neu', async () => {
  const source = require('node:fs').readFileSync(require.resolve(client), 'utf8');
  for (const [status, id, expected] of [[200, 'A', 0], [503, null, 0], [401, null, 1], [200, 'B', 1]]) {
    let checks = 0, reloads = 0;
    const window = {};
    require('node:vm').runInNewContext(source, {
      window, FormData, performance, crypto: require("node:crypto").webcrypto,
      FederwerkScope: { base: '', id: 'A', active: () => true, leave: () => reloads++ },
      fetch: async url => {
        if (url === '/api/auth/me') {
          checks++;
          return Response.json({ user: { id } }, { status });
        }
        return Response.json({ error: 'IServ abgelaufen' }, { status: 401 });
      }
    });
    const request = () => assert.rejects(window.FederwerkApi.call('GET', '/api/iserv/files'),
      { status: 401, message: 'IServ abgelaufen' });
    await Promise.all([request(), request()]);
    assert.equal(checks, 1);
    assert.equal(reloads, expected);
  }
});
}
