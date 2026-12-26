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
