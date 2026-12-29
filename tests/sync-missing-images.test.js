'use strict';
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const Sync = require('../js/appwrite-sync.js');

const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const bytes = text => new Uint8Array(Buffer.from(text));
const saved = ['window', 'localStorage'].map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
let state, rows, files, blobs, clock;

beforeEach(() => {
  const storage = new Map();
  state = { books: [], folders: [] }; rows = new Map(); files = new Map(); blobs = new Map(); clock = 1000;
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v) } });
  let n = 0;
  globalThis.window = {
    state, location: { origin: 'https://test.invalid' }, federwerkReady: Promise.resolve(),
    persistNow() {}, renderAll() {},
    GrimoireStore: {
      dataUrl: async ref => blobs.has(ref) ? 'data:image/png;base64,' + Buffer.from(blobs.get(ref)).toString('base64') : '',
      putBlob: async blob => { const ref = 'blob:dl' + n++; blobs.set(ref, new Uint8Array(await blob.arrayBuffer())); return ref; },
    },
    FederwerkFiles: {
      loadConfig: () => ({ base: 'https://test.invalid' }), session: async () => ({ id: 'owner' }),
      sha256Hex: async b => sha(b),
      dataUrlToBytes: d => ({ mime: 'image/png', bytes: new Uint8Array(Buffer.from(d.split(',')[1], 'base64')) }),
      uploadEntry: async (h, b) => { files.set(h, b); },
      downloadEntry: async h => { if (!files.has(h)) throw new Error('404'); return { bytes: files.get(h), mime: 'image/png' }; },
    },
    FederwerkApi: {
      listDocs: async () => [...rows.values()].map(({ content, ...r }) => r), listFolders: async () => [],
      getDoc: async id => ({ ...rows.get(id) }),
      putDoc: async d => { const row = { ...d, updatedAt: ++clock }; rows.set(d.id, row); return { ...row }; },
    },
  };
});
afterEach(() => {
  for (const [k, d] of saved) if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k];
});

const page = (bg, src, strokes = []) => ({ id: 'p1', bg, strokes, texts: [], images: [{ id: 'i1', x: 0, src }] });
const cloudPage = () => JSON.parse(rows.get('doc').content).pages[0];
async function seed() {
  for (const t of ['bg', 'img']) files.set(sha(bytes(t)), bytes(t));
  rows.set('doc', { id: 'doc', title: 'Doc', createdAt: 1, updatedAt: ++clock, content: JSON.stringify(
    { v: 1, pages: [page('awfile:' + sha(bytes('bg')), 'awfile:' + sha(bytes('img')))] }) });
  assert.deepEqual((await Sync.syncNow()).errors, []);
  return state.books[0];
}

test('an edit without local images keeps the uploaded images and restores them locally', async () => {
  const book = await seed();
  blobs.clear();
  book.pages[0].strokes.push({ id: 's1' });
  const result = await Sync.syncNow();
  assert.deepEqual([result.errors, result.missingImages, result.pushed], [[], [], 1]);
  assert.equal(cloudPage().bg, 'awfile:' + sha(bytes('bg')));
  assert.equal(cloudPage().images[0].src, 'awfile:' + sha(bytes('img')));
  assert.equal(cloudPage().strokes.length, 1);
  assert.ok(blobs.has(book.pages[0].bg) && blobs.has(book.pages[0].images[0].src));
  const again = await Sync.syncNow();
  assert.deepEqual([again.errors, again.pushed, again.pulled], [[], 0, 0]);
});

test('images missing everywhere are reported while the notes still upload', async () => {
  state.books.push({ id: 'new', title: 'Import', updatedAt: 1, pages: [page('blob:gone', 'blob:gone2')] });
  const result = await Sync.syncNow();
  assert.deepEqual(result.errors, []);
  assert.equal(result.pushed, 1);
  assert.deepEqual(result.missingImages.map(m => [m.title, m.count]), [['Import', 2]]);
});

test('a purely missing image creates no conflict copy', async () => {
  const book = await seed();
  blobs.clear();
  rows.get('doc').updatedAt = ++clock;
  const result = await Sync.syncNow();
  assert.deepEqual([result.errors, result.conflictCopies], [[], []]);
  assert.equal(state.books.length, 1);
  assert.ok(blobs.has(book.pages[0].bg));
});

test('a real conflict copy keeps the images of the cloud version', async () => {
  const book = await seed();
  blobs.clear();
  book.pages[0].strokes.push({ id: 's1' });
  rows.get('doc').title = 'Renamed'; rows.get('doc').updatedAt = ++clock;
  const result = await Sync.syncNow();
  assert.deepEqual([result.errors, result.missingImages], [[], []]);
  assert.equal(result.conflictCopies.length, 1);
  const copy = state.books.find(b => b.id === result.conflictCopies[0].id);
  assert.equal(JSON.parse(rows.get(copy.cloudRowId).content).pages[0].bg, 'awfile:' + sha(bytes('bg')));
});

test('a changed local image that is present still replaces the uploaded one', async () => {
  const book = await seed();
  blobs.set('blob:other', bytes('other'));
  book.pages[0].bg = 'blob:other';
  assert.deepEqual((await Sync.syncNow()).errors, []);
  assert.equal(cloudPage().bg, 'awfile:' + sha(bytes('other')));
});

test('an edited deck without its local card images keeps the uploaded ones', async () => {
  for (const t of ['front', 'back']) files.set(sha(bytes(t)), bytes(t));
  const front = 'awfile:' + sha(bytes('front')), back = 'awfile:' + sha(bytes('back'));
  rows.set('deck', { id: 'deck', title: 'Deck', createdAt: 1, updatedAt: ++clock, content: JSON.stringify(
    { v: 2, pages: [], kind: 'flashcards', cards: [{ id: 'c1', front: 'a', back: 'b', frontImg: front, backImg: back }] }) });
  assert.deepEqual((await Sync.syncNow()).errors, []);
  const card = state.books[0].cards[0];
  blobs.clear();
  card.front = 'neu';
  const result = await Sync.syncNow();
  assert.deepEqual([result.errors, result.missingImages, result.pushed], [[], [], 1]);
  const cloud = JSON.parse(rows.get('deck').content).cards[0];
  assert.deepEqual([cloud.front, cloud.frontImg, cloud.backImg], ['neu', front, back]);
  assert.ok(blobs.has(card.frontImg) && blobs.has(card.backImg));
  // Dasselbe ohne Bearbeitung: nur fehlende Bilder sind kein Konflikt.
  blobs.clear();
  rows.get('deck').updatedAt = ++clock;
  const again = await Sync.syncNow();
  assert.deepEqual([again.errors, again.conflictCopies], [[], []]);
  assert.ok(blobs.has(state.books[0].cards[0].frontImg));
});
