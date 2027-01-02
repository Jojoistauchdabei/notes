'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { webcrypto } = require('node:crypto');

test('Liveshare nutzt Client-ID beim Schreiben und verarbeitet direkte SSE-Events', async (t) => {
  const saved = {
    crypto: Object.getOwnPropertyDescriptor(global, 'crypto'),
    EventSource: global.EventSource,
    fetch: global.fetch,
    api: require.cache[require.resolve('../host/api.js')],
  };
  t.after(() => {
    for (const [key, value] of Object.entries({ EventSource: saved.EventSource, fetch: saved.fetch })) {
      if (value === undefined) delete global[key]; else global[key] = value;
    }
    if (saved.crypto) Object.defineProperty(global, 'crypto', saved.crypto); else delete global.crypto;
    delete require.cache[require.resolve('../host/api.js')];
    if (saved.api) require.cache[require.resolve('../host/api.js')] = saved.api;
  });

  if (!global.crypto) Object.defineProperty(global, 'crypto', { configurable: true, value: webcrypto });
  let fetchOptions;
  global.fetch = async (_url, options) => {
    fetchOptions = options;
    return Response.json({ ok: true });
  };
  let listeners = {};
  global.EventSource = class {
    constructor(url) { this.url = url; }
    addEventListener(name, fn) { listeners[name] = fn; }
    close() {}
  };

  delete require.cache[require.resolve('../host/api.js')];
  const api = require('../host/api.js');
  await api.shareAppend('s0123456789a', { kind: 'cursor', payload: '{}' });
  assert.equal(fetchOptions.headers['X-Federwerk-Client'], api.clientId);

  const received = [];
  const stream = api.subscribe(['share_events'], 's0123456789a', (row) => received.push(row));
  const event = { seq: 4, shareId: 's0123456789a', senderClient: api.clientId, kind: 'cursor' };
  listeners['share-event']({ data: JSON.stringify(event) });
  listeners.change({ data: JSON.stringify({ channels: ['shares'] }) });
  assert.deepEqual(received, [
    { shareEvent: event },
    { channels: ['shares'] },
  ]);
  stream.close();
});
