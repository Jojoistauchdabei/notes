'use strict';
// Zwei Tabs = zwei Instanzen von js/store.js auf demselben Speicher.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../js/store.js'), 'utf8');

function browser() {
  const data = new Map();
  let clock = 1000;
  const storage = {
    getItem: k => data.has(k) ? data.get(k) : null,
    setItem: (k, v) => { data.set(k, String(v)); },
  };
  return {
    data,
    async tab() {
      const window = {};
      const context = vm.createContext({ window, localStorage: storage, setTimeout, clearTimeout, console });
      vm.runInContext(source, context);
      const store = window.GrimoireStore;
      const state = await store.init() || { books: [], folders: [] };
      const find = id => state.books.find(b => b.id === id);
      return {
        state, store, find,
        add: id => state.books.push({ id, title: id, updatedAt: ++clock, pages: [{ id: 'p', strokes: [] }] }),
        draw: (id, stroke) => { find(id).pages[0].strokes.push(stroke); find(id).updatedAt = ++clock; },
        remove: id => { state.books = state.books.filter(b => b.id !== id); },
        strokes: () => Object.fromEntries(state.books.map(b => [b.title.replace(/ \(Konflikt .*/, ' (Konflikt)'), b.pages[0].strokes.join('')])),
        save: () => store.saveNow(state),
      };
    },
  };
}

async function pair() {
  const b = browser(), first = await b.tab();
  for (const id of ['A', 'B', 'C']) first.add(id);
  await first.save();
  return { b, x: first, y: await b.tab() };
}

test('Änderungen, neue und gelöschte Dokumente aus beiden Tabs bleiben erhalten', async () => {
  const { b, x, y } = await pair();
  x.draw('A', '1'); x.add('neuX'); x.remove('C'); await x.save();
  y.draw('B', '2'); y.add('neuY'); await y.save();
  const all = { A: '1', B: '2', neuX: '', neuY: '' };
  assert.deepEqual(y.strokes(), all);
  await x.store.absorbOtherTab(x.state);
  assert.deepEqual(x.strokes(), all);
  assert.deepEqual((await b.tab()).strokes(), all);
});

test('ein untätiger Tab übernimmt den neuen Stand in dasselbe Buchobjekt', async () => {
  const { x, y } = await pair();
  const open = y.find('A');
  x.draw('A', '1'); await x.save();
  assert.deepEqual([...await y.store.absorbOtherTab(y.state)], ['A']);
  assert.equal(open, y.find('A'));
  assert.deepEqual(Array.from(open.pages[0].strokes), ['1']);
  assert.equal(await y.store.absorbOtherTab(y.state), null, 'nichts Neues');
});

test('dasselbe Dokument in beiden Tabs geändert: beide Fassungen bleiben', async () => {
  const { b, x, y } = await pair();
  y.draw('A', 'y');                    // noch nicht gespeichert
  x.draw('A', 'x'); await x.save();
  await y.store.absorbOtherTab(y.state);
  await y.save();
  await x.store.absorbOtherTab(x.state);
  for (const t of [y, x, await b.tab()]) assert.deepEqual(t.strokes(), { 'A (Konflikt)': 'x', A: 'y', B: '', C: '' });
  await x.save(); await y.save();
  assert.equal(y.state.books.length, 4, 'keine weiteren Kopien');
});

test('gelöscht hier, geändert dort: die Änderung gewinnt', async () => {
  const { x, y } = await pair();
  x.draw('A', '1'); await x.save();
  y.remove('A'); await y.save();
  assert.equal(y.strokes().A, '1');
  y.remove('B'); await y.save();
  x.draw('B', '2'); await x.save();
  assert.equal(x.strokes().B, '2');
});

test('Ordner beider Tabs werden zusammengeführt', async () => {
  const { x, y } = await pair();
  x.state.folders = [{ id: 'f1', name: 'X', updatedAt: 1 }]; await x.save();
  y.state.folders = [{ id: 'f2', name: 'Y', updatedAt: 1 }]; await y.save();
  assert.deepEqual(Array.from(y.state.folders, f => f.id).sort(), ['f1', 'f2']);
  y.state.folders = y.state.folders.filter(f => f.id !== 'f1'); await y.save();
  await x.store.absorbOtherTab(x.state);
  assert.deepEqual(Array.from(x.state.folders, f => f.id), ['f2']);
});
