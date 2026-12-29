'use strict';
// Zwei Geräte mit echtem Speicher-, Datei- und Sync-Modul an einem gemeinsamen Server.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '../js', file), 'utf8');
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function server() {
  const docs = new Map(), files = new Map();
  let clock = Date.now();
  return {
    docs, files,
    api: {
      cfg: () => ({ base: 'https://test.invalid' }),
      session: async () => ({ id: 'owner' }),
      listFolders: async () => [],
      listDocs: async () => [...docs.values()].map(({ content, ...meta }) => meta),
      getDoc: async id => docs.get(id),
      putDoc: async doc => {
        assert.equal(docs.get(doc.id)?.updatedAt || 0, doc.expectedUpdatedAt);
        const row = { ...doc, updatedAt: clock += 1000 };
        docs.set(doc.id, row);
        return row;
      },
      putFile: async (hash, mime, bytes) => {
        if (sha(bytes) !== hash) throw Object.assign(new Error('Inhalt passt nicht zum Namen'), { status: 422 });
        const deduplicated = files.has(hash);
        files.set(hash, { mime, bytes: Uint8Array.from(bytes) });
        return { deduplicated };
      },
      getFile: async hash => {
        if (!files.has(hash)) throw Object.assign(new Error('Datei unbekannt.'), { status: 404 });
        return files.get(hash);
      },
    },
  };
}

function device(api) {
  const storage = new Map();
  // Verkleinert jedes Bild bei jedem Durchlauf weiter, wie ein erneutes JPEG-Encoding.
  const shrink = async (bytes, mime) => ({ bytes: bytes.slice(0, Math.ceil(bytes.length * 0.9)), mime, optimized: true });
  const ctx = vm.createContext({
    console, TextEncoder, crypto, Blob, atob, btoa, queueMicrotask,
    localStorage: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)) },
    location: { origin: 'https://test.invalid' },
    federwerkReady: Promise.resolve(),
    state: { books: [], folders: [] },
    persistNow() {}, renderAll() {},
    FederwerkApi: api,
    createImageBitmap() {},
    FederwerkOptimize: { hasCanvas: () => true, downscaleBytes: shrink, optimizeImageAdaptive: shrink },
  });
  ctx.window = ctx;
  for (const file of ['store.js', 'appwrite-files.js', 'appwrite-sync.js']) vm.runInContext(read(file), ctx);
  ctx.GrimoireStore._internals._setForceMemBlobs(true);
  return {
    ctx, books: ctx.state.books,
    async image(fill) { return ctx.GrimoireStore.putBlob(new Blob([new Uint8Array(300000).fill(fill)], { type: 'image/png' })); },
    async hashOf(ref) { return sha(ctx.FederwerkFiles.dataUrlToBytes(await ctx.GrimoireStore.dataUrl(ref)).bytes); },
    async sync() {
      const r = await ctx.FederwerkSync.syncNow();
      assert.equal(r.errors.length, 0, r.errors.join('; '));
      return r;
    },
  };
}

test('große Seitenbilder kommen unverändert und ohne Konflikt auf dem zweiten Gerät an', async () => {
  const s = server(), a = device(s.api), b = device(s.api);
  const src = await a.image(1), bg = await a.image(2);
  a.books.push({ id: 'heft', title: 'Heft', updatedAt: 1, pages: [{ id: 'p', images: [{ src }], bg }] });
  assert.equal((await a.sync()).pushed, 1);
  assert.deepEqual([...s.files.keys()].sort(), [await a.hashOf(src), await a.hashOf(bg)].sort());

  assert.equal((await b.sync()).downloaded, 1);
  assert.equal(await b.hashOf(b.books[0].pages[0].images[0].src), await a.hashOf(src));
  assert.equal(await b.hashOf(b.books[0].pages[0].bg), await a.hashOf(bg));

  // Verlorene Sync-Metadaten dürfen bei gleichem Inhalt keine Kopie erzeugen.
  b.ctx.FederwerkSync.saveRowMap({});
  const again = await b.sync();
  assert.equal(again.conflictCopies.length, 0);
  assert.equal(again.pushed, 0);
  assert.equal(b.books.length, 1);
});

test('Karteikarten-Bilder werden hochgeladen und auf dem zweiten Gerät aufgelöst', async () => {
  const s = server(), a = device(s.api), b = device(s.api);
  const frontImg = await a.image(3), backImg = await a.image(4);
  a.books.push({ id: 'deck', title: 'Deck', kind: 'flashcards', updatedAt: 1, pages: [],
    cards: [{ id: 'c1', front: 'F', back: 'B', frontImg, backImg }, { id: 'c2', front: 'x', back: 'y', frontImg: null, backImg: null }] });
  await a.sync();
  assert.doesNotMatch(s.docs.get('deck').content, /blob:/);
  assert.equal(s.files.size, 2);
  assert.equal(a.books[0].cards[0].frontImg, frontImg, 'das eigene Deck behält seine Refs');
  assert.equal((await a.sync()).pushed, 0);

  await b.sync();
  const [card, plain] = b.books[0].cards;
  assert.equal(await b.hashOf(card.frontImg), await a.hashOf(frontImg));
  assert.equal(await b.hashOf(card.backImg), await a.hashOf(backImg));
  assert.equal(plain.frontImg, null);
  assert.equal((await b.sync()).pushed, 0);

  b.books[0].cards[0].back = 'neu'; b.books[0].updatedAt++;
  assert.equal((await b.sync()).pushed, 1);
  assert.equal((await a.sync()).pulled, 1);
  assert.equal(a.books[0].cards[0].back, 'neu');
  assert.equal(await a.hashOf(a.books[0].cards[0].frontImg), await a.hashOf(frontImg));
  assert.equal(a.books.length, 1);
});

test('fehlt ein Kartenbild auf dem Server, bleibt das lokale Deck unverändert', async () => {
  const s = server(), a = device(s.api), b = device(s.api);
  a.books.push({ id: 'deck', title: 'Deck', kind: 'flashcards', updatedAt: 1, pages: [],
    cards: [{ id: 'c1', front: 'F', back: 'B', frontImg: null, backImg: null }] });
  await a.sync(); await b.sync();
  a.books[0].cards[0].frontImg = await a.image(5); a.books[0].updatedAt++;
  await a.sync();
  s.files.clear();
  const before = JSON.stringify(b.books);
  const r = await b.ctx.FederwerkSync.syncNow();
  assert.match(r.errors.join(), /Bild konnte nicht geladen/);
  assert.equal(JSON.stringify(b.books), before);
});
