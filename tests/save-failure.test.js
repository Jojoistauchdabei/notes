'use strict';
// Scheitert das Speichern, muss der Kontowechsel vor dem Neuladen erneut schreiben.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const app = fs.readFileSync(path.join(__dirname, '../js/app.js'), 'utf8');
const slice = (a, b) => {
  const from = app.indexOf(a), to = app.indexOf(b, from);
  assert.ok(from >= 0 && to > from, a);
  return app.slice(from, to);
};
const settle = () => new Promise(resolve => setImmediate(resolve));

function setup(saveNow) {
  const ctx = vm.createContext({
    federwerkReady: Promise.resolve(), clearTimeout() {}, setTimeout: () => 1,
    document: { getElementById: () => null }, $: () => null,
    syncSplitToState() {}, GrimoireStore: { backupOnly: () => false, saveNow },
  });
  ctx.window = ctx;
  vm.runInContext(`var state = { books: [{ id: 'b', title: 'Heft', updatedAt: 1, folderId: null }], folders: [] };
    ${slice('let saveTimer = null, lastLibraryWrite;', '// SPEC-25: Scribble-Trail')}
    ${slice('let libraryRevision;', '/* Ein anderer Tab hat gespeichert')}
    ${slice('function setSaveStatus(', '/* ---------- Modell')}
    function ensureFoldersLocal() {} function pushFoldersToMirror() {}`, ctx);
  return ctx;
}

test('nach gescheitertem Speichern schreibt der Kontowechsel erneut', async () => {
  let calls = 0, fail = true;
  const ctx = setup(async () => { calls++; if (fail) throw new Error('voll'); });
  ctx.persistNow(); await settle();
  assert.equal(calls, 1);
  fail = false;
  await ctx.flushLibraryBeforeSwitch();
  assert.equal(calls, 2, 'zweiter Versuch vor dem Neuladen');
  await ctx.flushLibraryBeforeSwitch();
  assert.equal(calls, 2, 'gesichert: kein weiterer Versuch');
});

test('auch ein sofort geworfener Speicherfehler gilt als ungesichert', async () => {
  let calls = 0, fail = true;
  const ctx = setup(() => { calls++; if (fail) throw new Error('voll'); return Promise.resolve(); });
  ctx.persistNow();
  fail = false;
  await ctx.flushLibraryBeforeSwitch();
  assert.equal(calls, 2);
});

test('ein älterer Erfolg verdeckt keinen neueren Fehlschlag', async () => {
  const open = [];
  const ctx = setup(() => new Promise((ok, no) => open.push({ ok, no })));
  ctx.persistNow(); ctx.persistNow();
  open[1].no(new Error('voll')); await settle();
  open[0].ok(); await settle();
  const flush = ctx.flushLibraryBeforeSwitch(); await settle();
  assert.equal(open.length, 3);
  open[2].ok(); await flush;
});
