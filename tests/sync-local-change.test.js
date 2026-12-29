'use strict';
// Lädt den echten Speicherpfad aus app.js und den echten Sync als klassische
// Skripte in einen Kontext, wie im Browser: saveTimer ist ein globales `let`.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '../js', file), 'utf8');
const app = read('app.js');
const from = app.indexOf('function ensureFoldersLocal('), to = app.indexOf('function setSaveStatus(', from);
assert.ok(from >= 0 && to > from);

function setup() {
  const storage = new Map(), docs = new Map(), folders = new Map();
  const timers = new Map();
  const seen = { saves: [], announced: 0 };
  let timerId = 0, clock = Date.now() + 60000;
  const events = new EventTarget();
  const stored = (map, row) => { const r = { ...row, updatedAt: ++clock }; map.set(r.id, r); return r; };
  const ctx = vm.createContext({
    console, TextEncoder, URL, CustomEvent,
    setTimeout: fn => { timers.set(++timerId, fn); return timerId; },
    clearTimeout: id => timers.delete(id),
    localStorage: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)) },
    location: { origin: 'https://test.invalid' },
    dispatchEvent: e => events.dispatchEvent(e),
    federwerkReady: Promise.resolve(),
    document: { getElementById: () => null, addEventListener() {} },
    navigator: { onLine: true },
    addEventListener() {},
    renderAll() {}, setSaveStatus() {}, syncSplitToState() {}, setActiveFolderId() {},
    FederwerkFiles: {
      loadConfig: () => ({ base: 'https://test.invalid' }),
      session: async () => ({ id: 'owner' }),
      sha256Hex: async bytes => crypto.createHash('sha256').update(bytes).digest('hex'),
    },
    FederwerkApi: {
      listDocs: async () => [...docs.values()].map(({ content, ...meta }) => meta),
      getDoc: async id => docs.get(id),
      putDoc: async doc => stored(docs, doc),
      listFolders: async () => [...folders.values()],
      putFolder: async folder => stored(folders, folder),
    },
    GrimoireStore: { backupOnly: () => false, saveNow: async state => { seen.saves.push(JSON.parse(JSON.stringify(state))); } },
  });
  ctx.window = ctx;
  events.addEventListener('federwerk:local-change', () => seen.announced++);
  vm.runInContext(read('folders.js'), ctx);
  vm.runInContext(`var state = { books: [], folders: [] }, activeFolderId = 'all';
    let saveTimer = null, lastLibraryWrite;\n` + app.slice(from, to), ctx);
  vm.runInContext(read('appwrite-sync.js'), ctx);
  const book = { id: 'book1', title: 'Heft', paper: 'grid', folderId: null, updatedAt: 1, pages: [] };
  return {
    ctx, docs, folders, seen, stored, book,
    edit(title) { book.title = title; book.updatedAt++; ctx.persistSoon(); },
    runTimers() { for (const [id, fn] of [...timers]) { timers.delete(id); fn(); } },
    // Bearbeitung mitten im Abgleich, während die Ordnerliste geladen wird.
    duringSync(fn) {
      const list = ctx.FederwerkApi.listFolders;
      ctx.FederwerkApi.listFolders = async () => { ctx.FederwerkApi.listFolders = list; fn(); return list(); };
    },
    async sync() {
      const r = await ctx.FederwerkSync.syncNow();
      assert.equal(r.errors.length, 0, r.errors.join('; '));
      return r;
    },
    // Buch und Ordner sind hochgeladen, gespeichert und beidseitig gleich.
    async settle() {
      ctx.state.books.push(book);
      ctx.GrimoireFolders.createFolder(ctx.state.folders, 'Schule');
      ctx.persistNow();
      await this.sync(); await this.sync();
      seen.saves.length = 0; seen.announced = 0;
    },
  };
}

test('an unchanged sync neither saves the library nor announces a change', async () => {
  const t = setup(); await t.settle();
  for (let i = 0; i < 3; i++) assert.equal((await t.sync()).pushed, 0);
  assert.equal(t.seen.saves.length, 0);
  assert.equal(t.seen.announced, 0);
  assert.equal(t.ctx.state.folders[0].name, 'Schule');
});

test('an edit during an unchanged sync is announced and uploaded next', async () => {
  const t = setup(); await t.settle();
  t.duringSync(() => t.edit('Neu'));
  assert.equal((await t.sync()).pushed, 0);
  t.runTimers();
  assert.equal(t.seen.announced, 1);
  assert.equal(t.seen.saves.at(-1).books[0].title, 'Neu');
  assert.equal((await t.sync()).pushed, 1);
  assert.equal(t.docs.get('book1').title, 'Neu');
});

test('an edit during a pushing sync is announced once and then settles', async () => {
  const t = setup(); await t.settle();
  t.edit('Erste'); t.runTimers();
  t.seen.announced = 0;
  t.duringSync(() => t.edit('Zweite'));
  assert.equal((await t.sync()).pushed, 1);
  t.runTimers();
  assert.equal(t.docs.get('book1').title, 'Erste');
  assert.equal(t.seen.announced, 1);
  assert.equal((await t.sync()).pushed, 1);
  assert.equal(t.docs.get('book1').title, 'Zweite');
  assert.equal((await t.sync()).pushed, 0);
  t.runTimers();
  assert.equal(t.seen.announced, 1, 'der Folge-Sync meldet sich nicht selbst');
});

test('a pulled document is saved without announcing a change', async () => {
  const t = setup(); await t.settle();
  t.stored(t.docs, { ...t.docs.get('book1'), title: 'Vom Tablet' });
  assert.equal((await t.sync()).pulled, 1);
  t.runTimers();
  assert.equal(t.seen.saves.at(-1).books[0].title, 'Vom Tablet');
  assert.equal(t.seen.announced, 0);
});

test('a remote folder change is saved without announcing a change', async () => {
  const t = setup(); await t.settle();
  t.stored(t.folders, { ...[...t.folders.values()][0], name: 'Uni' });
  await t.sync();
  t.runTimers();
  assert.equal(t.seen.saves.length, 1);
  assert.equal(t.seen.saves[0].folders[0].name, 'Uni');
  assert.equal(t.seen.announced, 0);
  await t.sync();
  assert.equal(t.seen.saves.length, 1);
});

test('an edit during a sync that changes folders is announced', async () => {
  const t = setup(); await t.settle();
  t.stored(t.folders, { ...[...t.folders.values()][0], name: 'Uni' });
  t.duringSync(() => t.edit('Neu'));
  await t.sync();
  t.runTimers();
  assert.equal(t.seen.saves[0].folders[0].name, 'Uni');
  assert.equal(t.seen.announced, 1);
  assert.equal((await t.sync()).pushed, 1);
});
