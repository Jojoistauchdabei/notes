const test = require('node:test');
const assert = require('node:assert/strict');

const variants = [
  ['JS', '../js/optimize.js'],
  ['Blood host', '../app-blood/host/optimize.js'],
];

for (const [label, modulePath] of variants) {
  for (const central of [false, true]) for (const fails of [false, true]) {
    test(`${label} optimization uses ${central ? 'the tracked app save' : 'the store fallback'} and reports ${fails ? 'failed' : 'successful'} saves`, async () => {
      const previousWindow = global.window;
      const messages = [];
      const startAt = 9_000_000_000_000;
      let directSaves = 0, trackedSaves = 0;
      const book = {
        id: 'book', updatedAt: startAt,
        pages: [{ strokes: [{ size: 2, points: [{x: 0, y: 0}, {x: 1, y: 0}, {x: 2, y: 0}, {x: 3, y: 0}] }] }],
      };
      global.window = {
        state: { books: [book] },
        GrimoireStore: { saveNow: async () => { directSaves++; if (fails) throw new Error('disk full'); } },
      };
      if (central) {
        window.persistNow = () => { trackedSaves++; return Promise.resolve(); };
        window.flushLibraryBeforeSwitch = () => fails ? Promise.reject(new Error('disk full')) : Promise.resolve();
      }
      const resolved = require.resolve(modulePath);
      delete require.cache[resolved];
      try {
        require(modulePath);
        const result = await window.FederwerkOptimizeUI.optimizeLibrary((message) => messages.push(message));
        assert.equal(book.updatedAt, startAt + 1, 'optimization bumps the saved book version monotonically');
        assert.equal(result.saved, !fails);
        assert.equal(trackedSaves, central ? 1 : 0);
        assert.equal(directSaves, central ? 0 : 1);
        assert.match(messages.at(-1), fails ? /Speichern fehlgeschlagen/ : /Bibliothek optimiert/);
      } finally {
        delete require.cache[resolved];
        if (previousWindow === undefined) delete global.window;
        else global.window = previousWindow;
      }
    });
  }
}
