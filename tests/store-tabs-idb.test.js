'use strict';
// Zwei Tabs speichern gleichzeitig. IndexedDB führt Schreibtransaktionen nacheinander
// aus; localStorage zeigt Schreibvorgänge des anderen Tabs erst verzögert.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../js/store.js'), 'utf8');

function browser() {
  const kv = new Map(), shared = new Map();
  let queue = Promise.resolve();
  const step = () => new Promise(r => setImmediate(r));
  const db = {
    transaction(name) {
      const jobs = [], tx = { abort() { tx.aborted = true; } };
      const add = run => { const req = {}; jobs.push(() => { req.result = run(); req.onsuccess?.(); }); return req; };
      tx.objectStore = () => ({ get: k => add(() => kv.get(k)), put: (v, k) => add(() => { kv.set(k, v); }) });
      queue = queue.then(async () => {
        const before = new Map(kv);
        await step();
        while (jobs.length && !tx.aborted) { jobs.shift()(); await step(); }
        if (tx.aborted) { kv.clear(); for (const e of before) kv.set(...e); tx.onabort?.(); } else tx.oncomplete?.();
      });
      return tx;
    },
  };
  const indexedDB = { open() { const req = { result: db }; setImmediate(() => req.onsuccess()); return req; } };
  return {
    kv, shared,
    async tab({ now } = {}) {
      const own = new Map(shared), window = {};
      const localStorage = {
        getItem: k => own.get(k) ?? null,
        setItem: (k, v) => { own.set(k, String(v)); setTimeout(() => shared.set(k, String(v)), 1); },
      };
      class FixedDate extends Date { static now() { return now ? now() : Date.now(); } }
      vm.runInContext(source, vm.createContext({ window, localStorage, indexedDB, Date: FixedDate, setTimeout, clearTimeout, console }));
      const store = window.GrimoireStore, state = await store.init() || { books: [], folders: [] };
      const find = id => state.books.find(b => b.id === id);
      return {
        state, store, find,
        draw(id, stroke, at) { find(id).pages[0].strokes.push(stroke); find(id).updatedAt = at; },
        save: () => store.saveNow(state),
        books: () => Array.from(state.books, b => (/\(Konflikt /.test(b.title) ? 'Kopie' : b.id) + ':' + b.pages[0].strokes.join('')).sort(),
      };
    },
  };
}
async function pair(options) {
  const b = browser(), x = await b.tab(options);
  x.state.books.push(...['A', 'B'].map(id => ({ id, title: id, updatedAt: 1, pages: [{ id: 'p', strokes: [] }] })));
  await x.save();
  return { b, x, y: await b.tab(options) };
}

for (const [name, xAt, yAt] of [['verschiedene Zeitstempel', 5, 6], ['derselbe Zeitstempel', 5, 5]]) {
  test(`dasselbe Dokument im selben Moment gespeichert, ${name}: beide Fassungen bleiben`, async () => {
    const { b, x, y } = await pair({ now: () => 1000 });
    x.draw('A', 'x', xAt); y.draw('A', 'y', yAt);
    await Promise.all([x.save(), y.save()]);
    await Promise.all([x.store.absorbOtherTab(x.state), y.store.absorbOtherTab(y.state)]);
    const fresh = await b.tab();
    assert.deepEqual(fresh.books(), ['A:y', 'B:', 'Kopie:x']);
    assert.deepEqual(x.books(), fresh.books());
    assert.deepEqual(y.books(), fresh.books());
    await x.save(); await y.save();
    assert.equal((await b.tab()).state.books.length, 3, 'keine weiteren Kopien');
  });
}

test('verschiedene Dokumente im selben Moment: beide Änderungen, keine Kopie', async () => {
  const { b, x, y } = await pair();
  x.draw('A', 'x', 5); y.draw('B', 'y', 5);
  await Promise.all([x.save(), y.save()]);
  assert.deepEqual((await b.tab()).books(), ['A:x', 'B:y']);
});

test('mehrere Speicherungen in Folge während der andere Tab speichert', async () => {
  const { b, x, y } = await pair();
  const saves = [];
  for (let i = 0; i < 4; i++) { x.draw('A', 'x' + i, 10 + i); saves.push(x.save()); y.draw('B', 'y' + i, 10 + i); saves.push(y.save()); }
  await Promise.all(saves);
  assert.deepEqual((await b.tab()).books(), ['A:x0x1x2x3', 'B:y0y1y2y3']);
});

test('dieselbe Cloud-Fassung in beiden Tabs geladen erzeugt keine Konfliktkopie', async () => {
  const { b, x, y } = await pair();
  for (const [t, ref] of [[x, 'blob:x'], [y, 'blob:y']]) Object.assign(t.find('A'), { updatedAt: 9, pages: [{ id: 'p', strokes: ['c'], bg: ref }] });
  await Promise.all([x.save(), y.save()]);
  assert.deepEqual((await b.tab()).books(), ['A:c', 'B:']);
});

test('Neuladen, bevor ein Tab in IndexedDB schreiben konnte: seine Zweitkopie bleibt', async () => {
  const { b, x, y } = await pair();
  x.draw('A', 'x', 5); await x.save();
  const committed = b.kv.get('state');
  y.draw('A', 'y', 6); await y.save();
  // Nachgestellt: nur die Zweitkopie von y ohne die Fassung von x steht in localStorage.
  const own = JSON.parse(b.kv.get('state'));
  own.books = own.books.filter(k => !/Konflikt/.test(k.title));
  const first = JSON.parse(committed);
  for (const tab in own.tabSaves) if (!(tab in first.tabSaves) || own.tabSaves[tab] === first.savedAt) if (own.tabSaves[tab] !== own.savedAt) delete own.tabSaves[tab];
  b.kv.set('state', committed); await new Promise(r => setTimeout(r, 5));
  b.shared.set('grimoire-dnd-v1', JSON.stringify(own));
  const books = (await b.tab()).books();
  assert.equal(books.length, 3); assert.ok(books.some(t => t.endsWith(':x')) && books.some(t => t.endsWith(':y')), books.join());
});

test('ein Tab mit der vorigen App-Version wird weiter übernommen', async () => {
  const { b, x } = await pair();
  const old = JSON.parse(b.kv.get('state'));
  old.books[1].pages[0].strokes.push('alt'); old.books[1].updatedAt = 7; old.savedAt += 1000;
  b.kv.set('state', JSON.stringify(old));
  x.draw('A', 'x', 8); await x.save();
  assert.deepEqual((await b.tab()).books(), ['A:x', 'B:alt']);
});
