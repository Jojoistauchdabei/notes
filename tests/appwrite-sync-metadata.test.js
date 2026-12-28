'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const Sync = require('../js/appwrite-sync.js');

test('full sync lists metadata and fetches document contents only when pulling', async () => {
  const storage = new Map();
  const descriptors = Object.getOwnPropertyDescriptors(globalThis);
  const content = JSON.stringify({ v: 1, pages: [] });
  let getDocCalls = 0, title = 'Remote', updatedAt = 1000;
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
        return [{ id: 'remote1', title, createdAt: 1000, updatedAt }];
      },
      getDoc: async id => {
        assert.equal(id, 'remote1');
        getDocCalls++;
        return { id, title, createdAt: 1000, updatedAt, content };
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
    window.state.books.pop();
    Sync.markDeleted('remote1');
    const putDoc = window.FederwerkApi.putDoc;
    let attempted;
    window.FederwerkApi.putDoc = async doc => {
      attempted = doc;
      return { ...doc, deletedAt: null };
    };
    const refused = await Sync.syncNow();
    assert.equal(attempted.expectedUpdatedAt, updatedAt);
    assert.equal(refused.deleted, 0);
    assert.equal(refused.errors.length, 1);
    window.FederwerkApi.putDoc = putDoc;
    title = 'Changed elsewhere';
    updatedAt++;
    const recovered = await Sync.syncNow();
    assert.equal(recovered.downloaded, 1);
    assert.equal(recovered.deleted, 0);
    assert.equal(window.state.books[0].title, title);
    // Losing the recovered local entry must not replay the old deletion.
    window.state.books.pop();
    const restored = await Sync.syncNow();
    assert.equal(restored.deleted, 0);
    assert.equal(restored.downloaded, 1);
    // Simulate a successful write whose response never reached the client.
    window.state.books[0].title = title = 'Identical retry';
    updatedAt++;
    const retry = await Sync.syncNow();
    assert.deepEqual(retry.errors, []);
    assert.deepEqual(retry.conflictCopies, []);
    assert.equal(window.state.books.length, 1);
    window.state.books[0].title = 'Local';
    title = 'Parallel';
    updatedAt++;
    const conflict = await Sync.syncNow();
    assert.equal(conflict.conflictCopies.length, 1);
    assert.deepEqual(conflict.errors, []);
    assert.ok(window.state.books.some(b => b.title === 'Parallel'));
    assert.ok(window.state.books.some(b => b.title.startsWith('Local (Konflikt')));
  } finally {
    if (descriptors.localStorage) Object.defineProperty(globalThis, 'localStorage', descriptors.localStorage);
    else delete globalThis.localStorage;
    if (descriptors.window) Object.defineProperty(globalThis, 'window', descriptors.window);
    else delete globalThis.window;
  }
});
