/* Scheitert ein Schreibversuch, muss der Kontowechsel es noch einmal versuchen, bevor er neu
 * laedt. Dieselben Faelle wie tests/save-failure.test.js, hier an der ganzen App. */
const { test } = require('node:test'), assert = require('node:assert/strict'), { load } = require('./pair.cjs');
const book = () => ({ id: 'b0', title: 'T', kind: 'notebook', paper: '', updatedAt: 5, folderId: null, pages: [{ id: 'p', strokes: [], texts: [], images: [], bg: null }] });

test('nach gescheitertem Speichern schreibt der Kontowechsel erneut', async () => {
  const t = load(true, { books: [book()] }); await t.settle();
  const store = t.g.GrimoireStore, real = store.saveNow; let calls = 0, fail = true;
  store.saveNow = function (...a) { calls++; return fail ? Promise.reject(new Error('voll')) : real.apply(this, a); };
  t.g.state.books[0].title = 'geaendert'; t.g.state.books[0].updatedAt++;
  t.g.persistNow(); await t.settle();
  assert.equal(calls, 1);
  fail = false; await t.g.flushLibraryBeforeSwitch(); await t.settle();
  assert.equal(calls, 2, 'zweiter Versuch vor dem Neuladen');
  await t.g.flushLibraryBeforeSwitch(); await t.settle();
  assert.equal(calls, 2, 'gespeichert: kein weiterer Versuch');
});

test('persistNow resolves only after its local write', async () => {
  const t = load(true, { books: [book()] }); await t.settle();
  let resolve;
  t.g.GrimoireStore.saveNow = () => new Promise((ok) => { resolve = ok; });
  let settled = false;
  const write = t.g.persistNow().then((ok) => { settled = true; return ok; });
  await t.settle();
  assert.equal(settled, false);
  resolve();
  assert.equal(await write, true);
  assert.equal(settled, true);
});

test('ein aelterer Erfolg verdeckt keinen neueren Fehlschlag', async () => {
  const t = load(true, { books: [book()] }); await t.settle();
  const store = t.g.GrimoireStore, open = []; let calls = 0;
  store.saveNow = () => { calls++; return new Promise((ok, no) => open.push([ok, no])); };
  t.g.state.books[0].updatedAt++; t.g.persistNow();
  t.g.state.books[0].updatedAt++; t.g.persistNow();
  open[1][1](new Error('voll')); await t.settle(); open[0][0](); await t.settle();
  const flush = t.g.flushLibraryBeforeSwitch(); await t.settle();
  assert.equal(calls, 3); open[2][0](); await flush;
});

test('auch ein sofort geworfener Speicherfehler gilt als ungesichert', async () => {
  const t = load(true, { books: [book()] }); await t.settle();
  const store = t.g.GrimoireStore; let calls = 0, fail = true;
  store.saveNow = () => { calls++; if (fail) throw new Error('voll'); return Promise.resolve(); };
  t.g.state.books[0].updatedAt++; t.g.persistNow(); await t.settle();
  fail = false; await t.g.flushLibraryBeforeSwitch();
  assert.equal(calls, 2);
});
