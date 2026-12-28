'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

test('diagnostics counts documents without downloading their contents', async t => {
  const descriptors = Object.getOwnPropertyDescriptors(globalThis);
  const summary = { textContent: '' }, log = { textContent: '' };
  const listDocsCalls = [];
  const values = {
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    document: {
      addEventListener() {},
      getElementById: id => ({ awDiagnosticsSummary: summary, awDiagnosticsLog: log })[id] || null,
    },
    window: {
      addEventListener() {},
      state: { books: [], folders: [] },
      FederwerkApi: {
        cfg: () => ({ base: 'https://test.invalid' }),
        health: async () => ({ version: 'test', filesVerified: true }),
        session: async () => ({ id: 'owner' }),
        listDocs: async (...args) => {
          listDocsCalls.push(args);
          return [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
        },
        listFolders: async () => [{ id: 'f1' }, { id: 'f2' }],
        listFiles: async () => [{ id: 'file' }],
      },
    },
  };
  t.after(() => {
    for (const key of Object.keys(values)) {
      if (descriptors[key]) Object.defineProperty(globalThis, key, descriptors[key]);
      else delete globalThis[key];
    }
  });
  for (const [key, value] of Object.entries(values)) {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }

  require('../js/appwrite-sync.js');
  await window.FederwerkSyncUI.runDiagnostics();

  assert.match(summary.textContent, /^Dokumente: 3, Ordner: 2, Dateien: 1$/m);
  assert.doesNotMatch(summary.textContent, /FEHLER/);
  assert.deepEqual(listDocsCalls, [[0, 1000, true]]);
});
