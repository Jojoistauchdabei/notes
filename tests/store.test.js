const { describe, it, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const Store = require('../js/store.js');
const { isBlobRef, isDataUrl, dataUrlToBytes, bytesToDataUrl,
  collectRefs, stripRuntime, parseLegacy, _setForceMemBlobs, _reset } = Store._internals;

const PIXEL_JPEG = 'data:image/jpeg;base64,' + Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64');
const PIXEL_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function bookWithInline() {
  return {
    id: 'b1', title: 'T', updatedAt: 1, pages: [
      { id: 'p1', strokes: [], texts: [], bg: PIXEL_JPEG, images: [{ id: 'i1', x: 0, y: 0, w: 1, src: PIXEL_PNG }] },
      { id: 'p2', strokes: [], texts: [], bg: null, images: [] },
    ],
  };
}

describe('store/helpers', () => {
  it('isBlobRef/isDataUrl erkennen Formate', () => {
    assert.equal(isBlobRef('blob:abc'), true);
    assert.equal(isBlobRef('blob:'), false);
    assert.equal(isBlobRef(PIXEL_PNG), false);
    assert.equal(isBlobRef(null), false);
    assert.equal(isDataUrl(PIXEL_PNG), true);
    assert.equal(isDataUrl('blob:abc'), false);
    assert.equal(isDataUrl('https://x/y.png'), false);
  });
  it('dataUrl roundtrip Bytes <-> dataURL', () => {
    const { mime, bytes } = dataUrlToBytes(PIXEL_PNG);
    assert.equal(mime, 'image/png');
    assert.ok(bytes.length > 0);
    const back = bytesToDataUrl(bytes, mime);
    assert.equal(back, PIXEL_PNG);
  });
  it('collectRefs sammelt src + bg', () => {
    assert.deepEqual(collectRefs(bookWithInline()), [PIXEL_PNG, PIXEL_JPEG]);
    assert.deepEqual(collectRefs({ pages: [] }), []);
    assert.deepEqual(collectRefs(null), []);
  });
  it('stripRuntime entfernt _-Keys, Rest bleibt', () => {
    const out = stripRuntime({ a: 1, _x: 2, nested: { _y: 3, z: 4 } });
    assert.deepEqual(out, { a: 1, nested: { z: 4 } });
  });
  it('temporäre kontolose Gastbücher werden nicht gespeichert', () => {
    const out = stripRuntime({books:[{id:'owner'},{id:'live-guest',_guestSession:true,pages:[{texts:[{html:'privat'}]}]}]});
    assert.deepEqual(out.books, [{id:'owner'}]);
    assert.ok(!JSON.stringify(out).includes('privat'));
  });
  it('parseLegacy validiert State-Form', () => {
    assert.ok(parseLegacy(JSON.stringify({ books: [] })));
    assert.equal(parseLegacy('kaputt'), null);
    assert.equal(parseLegacy(JSON.stringify({ books: 'nein' })), null);
    assert.equal(parseLegacy(null), null);
  });
});

describe('store/blobs (memory-backend)', () => {
  beforeEach(() => { _reset(); _setForceMemBlobs(true); });

  it('putDataUrl lagert aus, dataUrl löst auf', async () => {
    const ref = await Store.putDataUrl(PIXEL_PNG);
    assert.match(ref, /^blob:/);
    assert.equal(await Store.dataUrl(ref), PIXEL_PNG);
  });
  it('putDataUrl ohne Backend lässt Inline (Fallback)', async () => {
    _setForceMemBlobs(false);
    assert.equal(await Store.putDataUrl(PIXEL_PNG), PIXEL_PNG);
  });
  it('url() liefert Cache nach Hintergrund-Auflösung', async () => {
    const ref = await Store.putDataUrl(PIXEL_PNG);
    assert.equal(Store.url(ref), ''); // noch nicht geladen
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(Store.url(ref).length > 0);
  });
  it('extract/inline Roundtrip erhält alle Bilder', async () => {
    const book = bookWithInline();
    await Store.extractBook(book);
    const refs = collectRefs(book);
    assert.equal(refs.length, 2);
    assert.ok(refs.every(isBlobRef), 'keine dataURL mehr im State, kein localStorage-Overflow');
    const back = await Store.inlineBook(book);
    assert.deepEqual(collectRefs(back), [PIXEL_PNG, PIXEL_JPEG]);
  });
  it('extractBook lässt Fremd-URLs + leere Seiten in Ruhe', async () => {
    const book = { id: 'b', pages: [{ images: [{ src: 'https://x/y.png' }], bg: null }] };
    await Store.extractBook(book);
    assert.equal(book.pages[0].images[0].src, 'https://x/y.png');
  });
  it('putBlob nimmt Blob-Objekte', async () => {
    const blob = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' });
    const ref = await Store.putBlob(blob);
    assert.match(ref, /^blob:/);
  });
});

describe('store/IndexedDB', () => {
  const LS_KEY = 'grimoire-dnd-v1';
  let idb, ls;

  // Nur was store.js benutzt. `full` lässt Schreibtransaktionen erst beim Commit scheitern,
  // so wie Browser ein volles Kontingent melden.
  function fakeIdb() {
    const stores = { kv: new Map(), blobs: new Map() };
    const fake = { stores, full: false, failOpen: null, failRead: false };
    fake.open = () => {
      const req = {};
      queueMicrotask(() => { if (fake.failOpen) return req[fake.failOpen](); req.result = db; req.onsuccess(); });
      return req;
    };
    const db = {
      transaction(name) {
        const tx = {}, writes = [];
        const request = (value) => {
          const r = { result: value };
          queueMicrotask(() => (fake.failRead && !writes.length ? r.onerror?.() : r.onsuccess?.()));
          return r;
        };
        setTimeout(() => {
          if (writes.length && fake.full) { tx.error = new Error('QuotaExceededError'); tx.onabort?.(); return; }
          writes.forEach((w) => w());
          tx.oncomplete?.();
        });
        tx.objectStore = () => ({
          get: (key) => request(stores[name].get(key)),
          put: (value, key) => { writes.push(() => stores[name].set(key, value)); return request(key); },
        });
        return tx;
      },
    };
    return fake;
  }

  beforeEach(() => {
    idb = fakeIdb();
    ls = { full: false, data: new Map(), getItem: (k) => ls.data.get(k) ?? null,
      setItem: (k, v) => { if (ls.full) throw new Error('QuotaExceededError'); ls.data.set(k, v); } };
    globalThis.indexedDB = idb;
    globalThis.FederwerkScope = { prefix: '', storage: ls };
    _setForceMemBlobs(false); _reset();
  });
  after(() => { delete globalThis.indexedDB; delete globalThis.FederwerkScope; _reset(); });

  const state = (title) => ({ books: [{ id: 'b', title, pages: [] }] });

  it('ein nicht gespeichertes Bild bleibt inline', async () => {
    idb.full = true;
    assert.equal(await Store.putDataUrl(PIXEL_PNG), PIXEL_PNG);
    assert.match(await Store.putBlob(new Blob([new Uint8Array([1])], { type: 'image/jpeg' })), /^data:image\/jpeg/);
    idb.full = false;
    const ref = await Store.putDataUrl(PIXEL_PNG);
    assert.equal(await Store.dataUrl(ref), PIXEL_PNG);
  });

  it('saveNow meldet einen Fehler nur, wenn gar nichts gespeichert wurde', async () => {
    idb.full = true;
    await Store.saveNow(state('nur LS'));
    idb.full = false; ls.full = true;
    await Store.saveNow(state('nur IDB'));
    idb.full = true;
    await assert.rejects(Store.saveNow(state('nirgends')), /Quota/);
  });

  it('die lokale Zweitkopie übersteht einen Reload vor dem IDB-Commit', async () => {
    const pending = Store.saveNow(state('verschoben'));
    assert.equal(JSON.parse(ls.data.get(LS_KEY)).books[0].title, 'verschoben');
    await pending;
  });

  it('init nimmt die neuere der beiden Kopien', async () => {
    await Store.saveNow(state('alt'));
    idb.full = true;
    await Store.saveNow(state('neu'));
    idb.full = false;
    assert.equal((await Store.init()).books[0].title, 'neu');

    ls.full = true;
    await Store.saveNow(state('noch neuer'));
    ls.full = false;
    assert.equal((await Store.init()).books[0].title, 'noch neuer');
  });

  it('init bevorzugt bei alten Daten ohne Zeitstempel weiter IndexedDB', async () => {
    idb.stores.kv.set('state', JSON.stringify(state('idb')));
    ls.data.set(LS_KEY, JSON.stringify(state('ls')));
    assert.equal((await Store.init()).books[0].title, 'idb');
  });

  describe('IndexedDB beim Start nicht lesbar', () => {
    const boot = () => { _reset(); return Store.init(); };
    const lib = (...books) => ({ books: books.map(([id, title, updatedAt]) => ({ id, title, updatedAt, pages: [] })) });
    const titles = (s) => s.books.map((b) => b.title);
    const inIdb = () => JSON.parse(idb.stores.kv.get('state'));
    const failures = {
      onerror: () => { idb.failOpen = 'onerror'; },
      onblocked: () => { idb.failOpen = 'onblocked'; },
      Lesefehler: () => { idb.failRead = true; },
    };
    const recover = () => { idb.failOpen = null; idb.failRead = false; };
    // localStorage steckt beim alten Stand fest, IndexedDB hat den neuen.
    async function diverged() {
      await Store.saveNow(lib(['a', 'A alt', 1], ['b', 'B alt', 1]));
      ls.full = true;
      await Store.saveNow(lib(['a', 'A neu', 2], ['b', 'B neu', 2]));
      ls.full = false;
    }

    for (const [name, fail] of Object.entries(failures)) {
      it(name + ': eine veraltete Zweitkopie verdrängt den neueren Stand nicht', async () => {
        await diverged();
        const before = idb.stores.kv.get('state'), backup = ls.data.get(LS_KEY);
        fail();
        const s = await boot();
        assert.deepEqual(titles(s), ['A alt', 'B alt']);
        assert.equal(Store.backupOnly(), true);
        assert.equal(ls.data.get(LS_KEY), backup, 'init speichert nicht');
        await Store.saveNow(s);
        assert.equal(idb.stores.kv.get('state'), before);
        recover();
        assert.deepEqual(titles(await boot()), ['A neu', 'B neu']);
        assert.equal(Store.backupOnly(), false);
      });

      it(name + ': eine leere Zweitkopie verdrängt die Bibliothek nicht', async () => {
        await Store.saveNow(lib(['a', 'A', 1]));
        ls.data.clear();
        fail();
        assert.equal(await boot(), null);
        await Store.saveNow(lib(['neu', 'In der Sitzung angelegt', 5]));
        recover();
        assert.deepEqual(titles(await boot()), ['In der Sitzung angelegt', 'A']);
      });
    }

    it('geänderte Bücher überstehen mehrere solche Sitzungen als Konfliktkopie, genau einmal', async () => {
      await diverged();
      idb.failOpen = 'onerror';
      let s = await boot();
      Object.assign(s.books[0], { title: 'A Sitzung', updatedAt: 9 });
      await Store.saveNow(s);
      s = await boot();
      await Store.saveNow(s);
      recover();
      s = await boot();
      assert.equal(s.books.length, 3);
      assert.match(s.books[0].title, /^A Sitzung \(Konflikt /);
      assert.notEqual(s.books[0].id, 'a');
      assert.deepEqual(titles(s).slice(1), ['A neu', 'B neu']);
      assert.equal(inIdb().books.length, 3);
      assert.equal(ls.data.get(LS_KEY).includes('idbMissed'), false);
      assert.equal((await boot()).books.length, 3);
    });

    it('baut die Sitzung auf genau dem IndexedDB-Stand auf, gilt sie ganz', async () => {
      await Store.saveNow(lib(['a', 'A', 1], ['b', 'B', 1]));
      idb.failOpen = 'onerror';
      const s = await boot();
      s.books.pop();
      Object.assign(s.books[0], { title: 'A geändert', updatedAt: 2 });
      await Store.saveNow(s);
      recover();
      assert.deepEqual(titles(await boot()), ['A geändert']);
      assert.deepEqual(titles(inIdb()), ['A geändert']);
    });

    it('war die Zweitkopie schon vor der Sitzung neuer, bleibt ihr Stand erhalten', async () => {
      await Store.saveNow(lib(['a', 'A alt', 1]));
      idb.full = true;
      await Store.saveNow(lib(['a', 'A neu', 2]));
      idb.full = false; idb.failOpen = 'onerror';
      await Store.saveNow(await boot());
      recover();
      assert.deepEqual(titles(await boot()), ['A neu']);
    });

    it('saveNow meldet einen Fehler, wenn auch die Zweitkopie nicht geschrieben wird', async () => {
      idb.failOpen = 'onerror';
      await boot();
      ls.full = true;
      await assert.rejects(Store.saveNow(lib(['a', 'A', 1])), /Quota/);
    });

    it('saveVerified bestätigt jeden Stand, den der nächste Start lesen kann', async () => {
      await boot();
      assert.equal(await Store.saveVerified(lib(['a', 'A', 1])), true);
      ls.full = true; // nur IndexedDB
      assert.equal(await Store.saveVerified(lib(['a', 'B', 2])), true);
      idb.full = true; // keines von beiden
      assert.equal(await Store.saveVerified(lib(['a', 'C', 3])), false);
      ls.full = false; // nur die Zweitkopie
      assert.equal(await Store.saveVerified(lib(['a', 'D', 4])), true);
      assert.deepEqual(titles(await boot()), ['D']);
    });

    it('saveVerified gelingt auch, solange nur die Zweitkopie trägt', async () => {
      idb.failOpen = 'onerror';
      await boot();
      assert.equal(await Store.saveVerified(lib(['a', 'A', 1])), true);
      ls.full = true;
      assert.equal(await Store.saveVerified(lib(['a', 'B', 2])), false);
    });

    it('ganz ohne IndexedDB trägt localStorage allein', async () => {
      delete globalThis.indexedDB;
      await boot();
      await Store.saveNow(lib(['a', 'A', 1]));
      assert.deepEqual(titles(await boot()), ['A']);
      assert.equal(Store.backupOnly(), false);
      assert.equal(ls.data.get(LS_KEY).includes('idbMissed'), false);
    });
  });
});
