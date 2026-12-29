/* Federwerk Store – IndexedDB-Persistenz + Bild-Blob-Store.
 *
 * Problem: Bilder und PDF-Hintergründe lagen als dataURL direkt im
 * localStorage-JSON (Key 'grimoire-dnd-v1', ~5MB-Limit) -> "Speicher voll".
 *
 * Lösung: Bild-Bytes wandern in IndexedDB (Store 'blobs'), im State steht nur
 * noch eine kurze Referenz `blob:<id>` (in im.src bzw. page.bg). Der State
 * selbst (klein) liegt in IndexedDB ('kv') + als Backup weiter in localStorage.
 *
 * - Offline-first, kein Server. Kein Build, plain <script>.
 * - Legacy (dataURL inline), Cloud-JSON und Exporte funktionieren weiter:
 *   inlineBook() löst Refs zu dataURLs auf, extractBook() lagert ein.
 * - Ohne IndexedDB (sehr alt/privat): Fallback = altes Inline-Verhalten.
 * - Kein GC in v1: geteilte Blobs (Duplizieren) + Multi-Tab machen Löschen
 *   unsicher; Blobs sind klein (max 800-1000px JPEG), verwaiste Reste ok.
 */
(function () {
  'use strict';

  const DB_NAME = 'grimoire-db', DB_VER = 1, KV = 'kv', BLOBS = 'blobs';
  const STATE_KEY = 'state';
  const LS_KEY = 'grimoire-dnd-v1'; // Backup + Legacy-Quelle für Migration
  const PLACEHOLDER = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

  let dbPromise = null;
  const memBlobs = new Map(); // nur Tests / No-IDB-Laufzeit (flüchtig)
  let forceMemBlobs = false;  // Tests: Blob-Pfade ohne indexedDB üben
  const urlCache = new Map(); // ref -> objectURL/dataURL (sync Lese-Cache)
  const inflight = new Map(); // ref -> Promise
  const subs = [];
  let saveTimer = null;

  const Store = {
    init, saveSoon, saveNow, saveVerified, importCopies,
    putBlob, putDataUrl,
    url, dataUrl,
    inlineBook, extractBook,
    subscribe,
    get available() { return hasIdb(); },
    _internals: {},
  };
  Store._internals = {
    isBlobRef, isDataUrl, dataUrlToBytes, bytesToDataUrl,
    collectRefs, stripRuntime, persistJson, parseLegacy, memBlobs,
    _setForceMemBlobs(v) { forceMemBlobs = !!v; },
    _reset() { memBlobs.clear(); urlCache.clear(); inflight.clear(); dbPromise = null; },
  };

  function hasIdb() {
    try { return typeof indexedDB !== 'undefined' && !!indexedDB; }
    catch { return false; }
  }
  function useBlobs() { return hasIdb() || forceMemBlobs; }
  function bid() {
    return 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  }
  // Zentrale Optimierung (js/optimize.js, Aufgabe 4): vor dem Einlagern auf
  // Seiten-Kontext (1600px) downscalen, wenn Canvas verfügbar. Fallback:
  // Original (DOM-frei/Tests, kein Canvas -> kein Recompress).
  function optimizer() {
    try {
      if (typeof window !== 'undefined' && window.FederwerkOptimize) return window.FederwerkOptimize;
      if (typeof globalThis !== 'undefined' && globalThis.FederwerkOptimize) return globalThis.FederwerkOptimize;
    } catch { /* ignore */ }
    return null;
  }
  async function maybeDownscale(bytes, mime) {
    try {
      const O = optimizer();
      if (!O || !O.downscaleBytes || !O.hasCanvas || !O.hasCanvas()) return { bytes, mime };
      if (!/^image\/(jpeg|png|webp)$/i.test(String(mime || ''))) return { bytes, mime };
      const out = await O.downscaleBytes(bytes, mime, 'page');
      if (out && out.bytes && out.bytes.length && out.bytes.length < bytes.length) {
        return { bytes: out.bytes, mime: out.mime || mime };
      }
    } catch { /* Fallback: Original einlagern */ }
    return { bytes, mime };
  }

  /* ---------- reine Helfer (testbar) ---------- */
  function isBlobRef(s) { return typeof s === 'string' && s.startsWith('blob:') && s.length > 5; }
  function blobId(ref) { return ref.slice(5); }
  function isDataUrl(s) { return typeof s === 'string' && s.startsWith('data:image/'); }

  function dataUrlToBytes(du) {
    const m = /^data:([^;,]+)?(;base64)?,(.*)$/.exec(du || '');
    if (!m) throw new Error('kein dataURL');
    const mime = m[1] || 'image/jpeg';
    let bytes;
    if (m[2]) {
      const bin = (typeof atob !== 'undefined')
        ? atob(m[3])
        : Buffer.from(m[3], 'base64').toString('binary');
      bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    } else {
      bytes = new TextEncoder().encode(decodeURIComponent(m[3]));
    }
    return { mime, bytes };
  }
  function bytesToDataUrl(bytes, mime) {
    mime = mime || 'image/jpeg';
    if (typeof Buffer !== 'undefined') {
      return 'data:' + mime + ';base64,' + Buffer.from(bytes).toString('base64');
    }
    let bin = '';
    const CH = 8192;
    for (let i = 0; i < bytes.length; i += CH) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
    }
    return 'data:' + mime + ';base64,' + btoa(bin);
  }
  // Alle Bild-Referenzen eines Buchs einsammeln (src + bg + Karteikarten-Bilder)
  function collectRefs(book) {
    const refs = [];
    if (!book) return refs;
    if (Array.isArray(book.pages)) {
      for (const p of book.pages) {
        if (Array.isArray(p.images)) for (const im of p.images) if (im && im.src) refs.push(im.src);
        if (p.bg) refs.push(p.bg);
      }
    }
    // Karteikarten (js/flashcards.js): frontImg/backImg nutzen denselben Blob-Store
    if (Array.isArray(book.cards)) {
      for (const c of book.cards) {
        if (c && c.frontImg) refs.push(c.frontImg);
        if (c && c.backImg) refs.push(c.backImg);
      }
    }
    return refs;
  }
  // Laufzeit-Keys (beginnend mit _) aus Persistenz-JSON entfernen.
  function runtimeReplacer(k, v) {
    if (k === 'books' && Array.isArray(v)) return v.filter(b => !b?._guestSession);
    return (k && k[0] === '_') ? undefined : v;
  }
  /* Das Persistenz-JSON in EINEM Durchlauf erzeugen. Vorher lief der Zustand
   * dreimal durch die Serialisierung: stringify(mit Replacer) -> parse ->
   * stringify. Das bedeutet zwei komplette Serialisierungen plus einen frischen
   * Objektgraphen aus dem Parser, und zwar bei jedem Autosave – der Radierer
   * stoesst den Debouncer im Sekundentakt an. */
  function persistJson(state) { return JSON.stringify(state, runtimeReplacer); }
  // Objektform fuer Aufrufer, die eine bereinigte Kopie brauchen (Tests, Export).
  function stripRuntime(state) { return JSON.parse(persistJson(state)); }
  function parseLegacy(raw) {
    if (!raw) return null;
    try {
      const p = JSON.parse(raw);
      if (p && Array.isArray(p.books)) return p;
    } catch { /* ignore */ }
    return null;
  }

  /* ---------- IndexedDB ---------- */
  function openDb() {
    if (dbPromise) return dbPromise;
    if (!hasIdb()) return (dbPromise = Promise.resolve(null));
    dbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open((globalThis.FederwerkScope?.prefix || "") + DB_NAME, DB_VER);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(KV)) db.createObjectStore(KV);
          if (!db.objectStoreNames.contains(BLOBS)) db.createObjectStore(BLOBS);
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
        req.onblocked = () => resolve(null);
      } catch { resolve(null); }
    });
    return dbPromise;
  }
  function idbReq(r) {
    return new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  }
  async function kvGet(key) {
    const db = await openDb();
    if (!db) return null;
    try {
      return await idbReq(db.transaction(KV, 'readonly').objectStore(KV).get(key)) ?? null;
    } catch { return null; }
  }
  async function kvSet(key, val) {
    const db = await openDb();
    if (!db) return false;
    try {
      await idbReq(db.transaction(KV, 'readwrite').objectStore(KV).put(val, key));
      return true;
    } catch { return false; }
  }
  async function blobGet(id) {
    if (forceMemBlobs || !hasIdb()) return memBlobs.get(id) || null;
    const db = await openDb();
    if (!db) return memBlobs.get(id) || null;
    try {
      return await idbReq(db.transaction(BLOBS, 'readonly').objectStore(BLOBS).get(id)) || null;
    } catch { return memBlobs.get(id) || null; }
  }
  async function blobPut(id, rec) {
    if (forceMemBlobs || !hasIdb()) { memBlobs.set(id, rec); return; }
    const db = await openDb();
    if (!db) { memBlobs.set(id, rec); return; }
    try {
      await idbReq(db.transaction(BLOBS, 'readwrite').objectStore(BLOBS).put(rec, id));
    } catch { memBlobs.set(id, rec); }
  }
  // Anzahl + Bytes aller Bild-Blobs (für Speicherverbrauchstracker).
  async function blobStats() {
    if (forceMemBlobs || !hasIdb()) {
      let bytes = 0;
      try {
        for (const rec of memBlobs.values()) bytes += (rec && rec.bytes && rec.bytes.length) || 0;
      } catch { /* ignore */ }
      return { count: memBlobs.size, bytes };
    }
    const db = await openDb();
    if (!db) {
      let bytes = 0;
      try {
        for (const rec of memBlobs.values()) bytes += (rec && rec.bytes && rec.bytes.length) || 0;
      } catch { /* ignore */ }
      return { count: memBlobs.size, bytes };
    }
    try {
      const os = db.transaction(BLOBS, 'readonly').objectStore(BLOBS);
      if (typeof os.getAll === 'function') {
        const recs = await idbReq(os.getAll());
        let bytes = 0;
        for (const rec of recs || []) bytes += (rec && rec.bytes && rec.bytes.length) || 0;
        return { count: (recs || []).length, bytes };
      }
      return await new Promise((resolve) => {
        let count = 0, bytes = 0;
        try {
          const req = os.openCursor();
          req.onsuccess = () => {
            const cur = req.result;
            if (!cur) { resolve({ count, bytes }); return; }
            count++;
            try { bytes += (cur.value && cur.value.bytes && cur.value.bytes.length) || 0; } catch { /* ignore */ }
            cur.continue();
          };
          req.onerror = () => resolve({ count, bytes });
        } catch { resolve({ count, bytes }); }
      });
    } catch {
      let bytes = 0;
      try {
        for (const rec of memBlobs.values()) bytes += (rec && rec.bytes && rec.bytes.length) || 0;
      } catch { /* ignore */ }
      return { count: memBlobs.size, bytes };
    }
  }

  /* ---------- Blob-API ---------- */
  // Blob (File/Canvas) einlagern -> 'blob:<id>' (oder dataURL-Fallback ohne IDB).
  // Bilder werden vorab per FederwerkOptimize auf Seiten-Maß gebracht.
  async function putBlob(blob) {
    try {
      const buf = await blob.arrayBuffer();
      let bytes = new Uint8Array(buf);
      let mime = blob.type || 'image/jpeg';
      if (/^image\//i.test(mime)) {
        const opt = await maybeDownscale(bytes, mime);
        bytes = opt.bytes; mime = opt.mime;
      }
      if (!useBlobs()) return bytesToDataUrl(bytes, mime); // Legacy-Inline
      const id = bid();
      await blobPut(id, { mime, bytes });
      return 'blob:' + id;
    } catch {
      return null;
    }
  }
  // dataURL einlagern -> 'blob:<id>' (oder Original ohne IDB / bei Nicht-Bild)
  async function putDataUrl(du) {
    if (!isDataUrl(du)) return du;
    try {
      let { mime, bytes } = dataUrlToBytes(du);
      const opt = await maybeDownscale(bytes, mime);
      bytes = opt.bytes; mime = opt.mime;
      if (!useBlobs()) return bytesToDataUrl(bytes, mime); // komprimiert inline
      const id = bid();
      await blobPut(id, { mime, bytes });
      return 'blob:' + id;
    } catch { return du; }
  }

  // Synchroner URL-Cache für Renderer; lädt im Hintergrund nach + notified.
  function url(ref) {
    if (!ref) return '';
    if (!isBlobRef(ref)) return ref;
    const hit = urlCache.get(ref);
    if (hit) return hit;
    ensureUrl(ref);
    return '';
  }
  function ensureUrl(ref) {
    if (inflight.has(ref)) return inflight.get(ref);
    const p = (async () => {
      try {
        const rec = await blobGet(blobId(ref));
        if (!rec) return '';
        let u = '';
        if (typeof URL !== 'undefined' && URL.createObjectURL && rec.bytes) {
          try {
            const blob = (typeof Blob !== 'undefined')
              ? new Blob([rec.bytes], { type: rec.mime })
              : null;
            if (blob) u = URL.createObjectURL(blob);
          } catch { /* ignore */ }
        }
        if (!u && rec.bytes) u = bytesToDataUrl(rec.bytes, rec.mime);
        if (u) { urlCache.set(ref, u); notify(); }
        return u;
      } finally { inflight.delete(ref); }
    })();
    inflight.set(ref, p);
    return p;
  }
  // dataURL auflösen (Export, PNG, Cloud-Push)
  async function dataUrl(ref) {
    if (!ref) return '';
    if (!isBlobRef(ref)) return ref;
    const hit = urlCache.get(ref);
    if (hit && hit.startsWith('data:')) return hit;
    const rec = await blobGet(blobId(ref));
    if (!rec || !rec.bytes) return '';
    return bytesToDataUrl(rec.bytes, rec.mime);
  }
  function subscribe(fn) { if (typeof fn === 'function') subs.push(fn); }
  /* Abos gebuendelt benachrichtigen. Jede aufgeloeste Blob-URL hat einen
   * eigenen ensureUrl()-Aufruf; eine Seite mit 20 Bildern feuerte also 20
   * Einzelbenachrichtigungen, und der Abonnent baut den Bild-Layer komplett neu
   * auf. Mit Microtask-Batching wird daraus eine Benachrichtigung pro Runde. */
  let notifyQueued = false;
  function flushNotify() {
    notifyQueued = false;
    subs.forEach((fn) => { try { fn(); } catch { /* ignore */ } });
  }
  function notify() {
    if (notifyQueued) return;
    notifyQueued = true;
    if (typeof queueMicrotask === 'function') { queueMicrotask(flushNotify); return; }
    if (typeof Promise !== 'undefined') { Promise.resolve().then(flushNotify); return; }
    flushNotify();
  }

  /* ---------- Buch-Transformation ---------- */
  // Export-Format: alle blob:-Refs -> dataURL (portabel für JSON/Cloud)
  async function inlineBook(book) {
    const copy = JSON.parse(JSON.stringify(book));
    if (Array.isArray(copy.pages)) {
      for (const p of copy.pages) {
        if (Array.isArray(p.images)) {
          for (const im of p.images) {
            if (im && isBlobRef(im.src)) im.src = await dataUrl(im.src);
          }
        }
        if (isBlobRef(p.bg)) p.bg = await dataUrl(p.bg);
      }
    }
    if (Array.isArray(copy.cards)) {
      for (const c of copy.cards) {
        if (c && isBlobRef(c.frontImg)) c.frontImg = await dataUrl(c.frontImg);
        if (c && isBlobRef(c.backImg)) c.backImg = await dataUrl(c.backImg);
      }
    }
    return copy;
  }
  // Import-Format: alle dataURLs -> blob:-Refs (in place, gibt book zurück)
  async function extractBook(book) {
    if (!book) return book;
    if (Array.isArray(book.pages)) {
      for (const p of book.pages) {
        if (Array.isArray(p.images)) {
          for (const im of p.images) {
            if (im && isDataUrl(im.src)) im.src = await putDataUrl(im.src);
          }
        }
        if (isDataUrl(p.bg)) p.bg = await putDataUrl(p.bg);
      }
    }
    if (Array.isArray(book.cards)) {
      for (const c of book.cards) {
        if (c && isDataUrl(c.frontImg)) c.frontImg = await putDataUrl(c.frontImg);
        if (c && isDataUrl(c.backImg)) c.backImg = await putDataUrl(c.backImg);
      }
    }
    return book;
  }

  /* ---------- State-Persistenz ---------- */
  // The new books, their images and the retry markers commit together.
  async function importCopies(state, {copies, blobs}, check, signal) {
    const db = await openDb();
    if (!db) throw new Error('Lokaler Speicher ist nicht verfügbar.');
    check();
    const tx = db.transaction([KV, BLOBS], 'readwrite');
    const kv = tx.objectStore(KV), added = [], used = new Set();
    return new Promise((resolve, reject) => {
      let failure;
      const abort = () => { try { tx.abort(); } catch {} };
      signal.addEventListener('abort', abort, {once:true});
      tx.onabort = () => {
        signal.removeEventListener('abort', abort);
        reject(failure || tx.error || new Error('Übernahme abgebrochen.'));
      };
      tx.oncomplete = () => {
        signal.removeEventListener('abort', abort);
        state.books.unshift(...added);
        resolve(added.length);
      };
      const previous = kv.get(STATE_KEY);
      const markers = kv.get('legacyImports');
      markers.onsuccess = () => {
        try {
          check();
          const seen = new Set(markers.result || []);
          for (const {key,book} of copies) {
            if (seen.has(key)) continue;
            added.push(book); seen.add(key);
            for (const ref of collectRefs(book)) if (isBlobRef(ref)) used.add(blobId(ref));
          }
          if (!added.length) return;
          const saved = parseLegacy(previous.result);
          if (previous.result != null && (!saved ||
              persistJson({books:saved.books}) !== persistJson({books:state.books}))) {
            throw new Error('Die Bibliothek hat sich geändert. Bitte neu laden und erneut prüfen.');
          }
          for (const id of used) tx.objectStore(BLOBS).add(blobs.get(id), id);
          kv.put(persistJson({...state, books:[...added,...state.books]}), STATE_KEY);
          kv.put([...seen], 'legacyImports');
        } catch (e) { failure = e; abort(); }
      };
    });
  }

  async function saveNow(state) {
    const json = persistJson(state); // ein Durchlauf statt drei
    await kvSet(STATE_KEY, json); // IDB (falls verfügbar)
    try { (globalThis.FederwerkScope?.storage || localStorage).setItem(LS_KEY, json); } catch { /* Quota: IDB trägt */ }
  }
  // Vor einem Neustart: saveNow meldet Fehler nicht. Hier zaehlt nur, was sich
  // danach wieder lesen laesst (die Lesetransaktion wartet auf den Commit).
  async function saveVerified(state) {
    const json = persistJson(state);
    await saveNow(state);
    try {
      return json === (hasIdb() ? await kvGet(STATE_KEY)
        : (globalThis.FederwerkScope?.storage || localStorage).getItem(LS_KEY));
    } catch { return false; }
  }
  function saveSoon(state) {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { saveNow(state).catch(() => {}); }, 400);
  }

  // Boot: IDB -> Legacy-LS (+Migration) -> frisch. Migriert dataURLs zu Blobs.
  async function init() {
    await openDb();
    const fromIdb = parseLegacy(await kvGet(STATE_KEY));
    if (fromIdb) return withDefaults(fromIdb);
    let legacy = null;
    try { legacy = parseLegacy((globalThis.FederwerkScope?.storage || localStorage).getItem(LS_KEY)); } catch { legacy = null; }
    if (legacy) {
      const state = withDefaults(legacy);
      let migrated = 0;
      for (const b of state.books) {
        const before = collectRefs(b).filter(isDataUrl).length;
        await extractBook(b);
        migrated += before;
      }
      await saveNow(state);
      state._migratedImages = migrated;
      return state;
    }
    return null; // Aufrufer legt Starter-Buch an
  }
  function withDefaults(s) {
    s.openBookId = s.openBookId || null;
    s.openPageId = s.openPageId || null;
    if (!Array.isArray(s.books)) s.books = [];
    if (!Array.isArray(s.folders)) s.folders = [];
    // Altbestand: folderId heilen
    try {
      const valid = new Set(s.folders.map(f => f && f.id));
      for (const b of s.books) {
        if (b && b.folderId != null && !valid.has(b.folderId)) b.folderId = null;
      }
    } catch { /* ignore */ }
    return s;
  }

  if (typeof window !== 'undefined') window.GrimoireStore = Store;
  if (typeof module !== 'undefined' && module.exports) module.exports = Store;
})();
