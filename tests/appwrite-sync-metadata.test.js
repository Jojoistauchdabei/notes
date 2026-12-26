'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const Sync = require('../js/appwrite-sync.js');

test('full sync lists metadata and fetches document contents only when pulling', async () => {
  const storage = new Map();
  const descriptors = Object.getOwnPropertyDescriptors(globalThis);
  const content = JSON.stringify({ v: 1, pages: [] });
  let getDocCalls = 0;
  globalThis.localStorage = {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
  };
  globalThis.window = {
    state: { books: [], folders: [] },
    location: { origin: 'https://test.invalid' },
    federwerkReady: Promise.resolve(),
    FederwerkFiles: {
      loadConfig: () => ({ base: 'https://test.invalid' }),
      session: async () => ({ id: 'owner' }),
      sha256Hex: async bytes => crypto.createHash('sha256').update(bytes).digest('hex'),
    },
    FederwerkApi: {
      listFolders: async () => [],
      listDocs: async (_since, _limit, metadata) => {
        assert.equal(metadata, true);
        return [{ id: 'remote1', title: 'Remote', createdAt: 1000, updatedAt: 1000 }];
      },
      getDoc: async id => {
        assert.equal(id, 'remote1');
        getDocCalls++;
        return { id, title: 'Remote', createdAt: 1000, updatedAt: 1000, content };
      },
      putDoc: async doc => ({ ...doc }),
    },
    persistNow() {},
    renderAll() {},
  };
  try {
    const result = await Sync.syncNow();
    assert.equal(result.downloaded, 1);
    assert.deepEqual(result.errors, []);
    assert.equal(getDocCalls, 1);
    assert.equal(window.state.books[0].title, 'Remote');
  } finally {
    if (descriptors.localStorage) Object.defineProperty(globalThis, 'localStorage', descriptors.localStorage);
    else delete globalThis.localStorage;
    if (descriptors.window) Object.defineProperty(globalThis, 'window', descriptors.window);
    else delete globalThis.window;
  }
});
