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
 *   unsicher; Blobs sind klein (max 1600px), verwaiste Reste ok.
 */
(function () {
  'use strict';

  // Rechnen und Entscheiden: Blood, siehe src/transport.blood und src/tabs.blood.
  const P = typeof module !== 'undefined' && module.exports ? require('./pack.js') : globalThis.FederPack;

  const DB_NAME = 'grimoire-db', DB_VER = 1, KV = 'kv', BLOBS = 'blobs';
  const STATE_KEY = 'state';
  const LS_KEY = 'grimoire-dnd-v1'; // Backup + Legacy-Quelle für Migration
  // savedAt des zuletzt geschriebenen Stands. Andere Tabs erkennen daran ohne
  // Lesen der ganzen Bibliothek, dass sie nicht mehr aktuell sind.
  const STAMP_KEY = 'grimoire-saved-at';
  const PLACEHOLDER = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

  let dbPromise = null;
  const memBlobs = new Map(); // nur Tests / No-IDB-Laufzeit (flüchtig)
  let forceMemBlobs = false;  // Tests: Blob-Pfade ohne indexedDB üben
  const urlCache = new Map(); // ref -> objectURL/dataURL (sync Lese-Cache)
  const inflight = new Map(); // ref -> Promise
  const subs = [];
  let lastSavedAt = 0;
  // Zuletzt gemeinsam gespeicherte Fassungen (ID -> Fassung). Nur damit lässt
  // sich unterscheiden, ob dieser oder ein anderer Tab etwas geändert hat.
  let known = { books: new Map(), folders: new Map() };
  // Gesetzt, solange IndexedDB existiert, beim Start aber nicht lesbar war:
  // {base: savedAt der Kopie, mit der die Sitzung begann, books: IDs der seither
  // geänderten Bücher}. Steht mit im localStorage, bis init() beide Stände kennt.
  let missed = null;
  let startVersions = new Map(); // Buch-ID -> updatedAt beim Start dieser Sitzung

  const Store = {
    init, saveNow, saveVerified, importCopies, mergeOtherTab, absorbOtherTab, STAMP_KEY,
    // IndexedDB war beim Start nicht lesbar: gezeigt und gespeichert wird nur die Zweitkopie.
    backupOnly: () => !!missed,
    putBlob, putDataUrl,
    url, dataUrl,
    inlineBook, extractBook,
    subscribe,
  };
  Store._internals = {
    isBlobRef, isDataUrl, dataUrlToBytes, bytesToDataUrl,
    collectRefs, stripRuntime, parseLegacy,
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
  const optimizer = () => globalThis.FederwerkOptimize || null;
  async function maybeDownscale(bytes, mime) {
    try {
      const O = optimizer();
      if (!O || !O.hasCanvas()) return { bytes, mime };
      if (!/^image\/(jpeg|png|webp)$/i.test(String(mime || ''))) return { bytes, mime };
      const out = await O.optimizeImageAdaptive(bytes, mime);
      if (out && out.bytes && out.bytes.length && out.bytes.length < bytes.length) {
        return { bytes: out.bytes, mime: out.mime || mime };
      }
    } catch { /* Fallback: Original einlagern */ }
    return { bytes, mime };
  }

  /* ---------- reine Helfer (testbar) ---------- */
  function isBlobRef(s) { return typeof s === 'string' && s.startsWith('blob:') && s.length > 5; }
  function blobId(ref) { return ref.slice(5); }
  function isDataUrl(s) { return typeof s === 'string' && /^data:(image|audio)\//.test(s); }

  function dataUrlToBytes(du) {
    const m = /^data:([^;,]+)?(?:;(?!base64,)[^;,]*)*(;base64)?,(.*)$/.exec(du || '');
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
  // Alle Stellen eines Buchs, die ein Bild tragen, als [Objekt, Schlüssel].
  function* imageSlots(book) {
    if (Array.isArray(book.pages)) {
      for (const p of book.pages) {
        if (Array.isArray(p.images)) for (const im of p.images) if (im) yield [im, 'src'];
        yield [p, 'bg'];
        if (p.audio) yield [p.audio, 'src']; // Sprachaufnahme (SPEC-39)
      }
    }
    // Karteikarten (js/flashcards.js) nutzen denselben Blob-Store
    if (Array.isArray(book.cards)) {
      for (const c of book.cards) if (c) { yield [c, 'frontImg']; yield [c, 'backImg']; }
    }
  }
  function collectRefs(book) {
    const refs = [];
    if (book) for (const [obj, key] of imageSlots(book)) if (obj[key]) refs.push(obj[key]);
    return refs;
  }
  // Laufzeit-Keys (beginnend mit _) aus Persistenz-JSON entfernen.
  function runtimeReplacer(k, v) {
    if (k === 'books' && Array.isArray(v)) return v.filter(b => !b?._guestSession);
    return (k && k[0] === '_') ? undefined : v;
  }
  // Läuft bei jedem Autosave, daher nur eine Serialisierung.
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
  // Wirft, wenn IndexedDB vorhanden, aber nicht lesbar ist – null heißt sicher „leer“.
  async function kvGet(key) {
    const db = await openDb();
    if (!db) {
      if (hasIdb()) throw new Error('IndexedDB lässt sich nicht öffnen.');
      return null;
    }
    return await idbReq(db.transaction(KV, 'readonly').objectStore(KV).get(key)) ?? null;
  }
  // Geschrieben ist erst mit oncomplete: Ein volles Kontingent bricht oft erst beim Commit ab.
  async function idbPut(store, key, val) {
    const db = await openDb();
    if (!db) return false;
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction(store, 'readwrite');
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
        tx.objectStore(store).put(val, key);
      });
      return true;
    } catch { return false; }
  }
  async function blobGet(id) {
    if (forceMemBlobs || !hasIdb()) return memBlobs.get(id) || null;
    const db = await openDb();
    if (!db) return null;
    try {
      return await idbReq(db.transaction(BLOBS, 'readonly').objectStore(BLOBS).get(id)) || null;
    } catch { return null; }
  }
  async function blobPut(id, rec) {
    if (forceMemBlobs) { memBlobs.set(id, rec); return true; }
    return idbPut(BLOBS, id, rec);
  }

  /* ---------- Blob-API ---------- */
  // Bilder werden vorab per FederwerkOptimize auf Seiten-Maß gebracht. Lässt sich
  // der Blob nicht speichern, bleibt das Bild inline, statt verloren zu gehen.
  async function storeBytes(bytes, mime, exact) {
    const rec = exact ? { bytes, mime } : await maybeDownscale(bytes, mime);
    if (useBlobs()) {
      const id = bid();
      if (await blobPut(id, { mime: rec.mime, bytes: rec.bytes })) return 'blob:' + id;
    }
    return bytesToDataUrl(rec.bytes, rec.mime);
  }
  // Blob (File/Canvas) einlagern -> 'blob:<id>' (oder dataURL, wenn das nicht geht).
  // exact: Bytes unverändert lassen, weil ihr Hash der Name auf dem Server ist.
  async function putBlob(blob, exact) {
    try {
      return await storeBytes(new Uint8Array(await blob.arrayBuffer()), blob.type || 'image/jpeg', exact);
    } catch {
      return null;
    }
  }
  // dataURL einlagern -> 'blob:<id>' (oder dataURL, wenn das nicht geht; Nicht-Bild unverändert)
  async function putDataUrl(du) {
    if (!isDataUrl(du)) return du;
    try {
      const { mime, bytes } = dataUrlToBytes(du);
      return await storeBytes(bytes, mime);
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
        const u = rec.bytes ? URL.createObjectURL(new Blob([rec.bytes], { type: rec.mime })) : '';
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
    queueMicrotask(flushNotify);
  }

  /* ---------- Buch-Transformation ---------- */
  // Export-Format: alle blob:-Refs -> dataURL (portabel für JSON/Cloud)
  async function inlineBook(book) {
    const copy = JSON.parse(JSON.stringify(book));
    if (copy) for (const [obj, key] of imageSlots(copy)) if (isBlobRef(obj[key])) obj[key] = await dataUrl(obj[key]);
    return copy;
  }
  // Import-Format: alle dataURLs -> blob:-Refs (in place, gibt book zurück)
  async function extractBook(book) {
    if (book) for (const [obj, key] of imageSlots(book)) if (isDataUrl(obj[key])) obj[key] = await putDataUrl(obj[key]);
    return book;
  }

  /* ---------- State-Persistenz ---------- */
  // IndexedDB und localStorage können verschieden alt sein, wenn ein Schreibvorgang
  // scheitert. Der Zeitstempel zeigt init(), welche Kopie neuer ist.
  function stampedJson(state) {
    lastSavedAt = Math.max(Date.now(), lastSavedAt + 1);
    return persistJson({ ...state, savedAt: lastSavedAt });
  }
  const savedAt = (state) => Number(state && state.savedAt) || 0;

  /* ---------- Mehrere Tabs ----------
   * Jeder Tab hält die ganze Bibliothek im Speicher und speichert sie am Stück.
   * Ohne Abgleich überschreibt ein Tab, was ein anderer inzwischen geändert hat. */
  const tabStorage = () => globalThis.FederwerkScope?.storage || localStorage;
  const versions = {
    books: b => JSON.stringify([b.updatedAt || 0, b.title || '', b.folderId || null]),
    folders: f => JSON.stringify([f.updatedAt || 0, f.name || '', f.parentId || null]),
  };
  const listOf = (state, kind) => ((state && state[kind]) || []).filter(x => x && x.id && !x._guestSession);
  function remember(state) {
    for (const kind of ['books', 'folders']) {
      known[kind] = new Map(listOf(state, kind).map(x => [x.id, versions[kind](x)]));
    }
  }
  function readStamp() {
    try { return Number(tabStorage().getItem(STAMP_KEY)) || 0; } catch { return 0; }
  }
  function writeStamp() {
    try { tabStorage().setItem(STAMP_KEY, String(lastSavedAt)); } catch { /* voll: dann ohne Hinweis an andere Tabs */ }
  }
  // Bücher werden an Ort und Stelle ersetzt: Editor und Sync halten Verweise darauf.
  function replaceInPlace(target, source) {
    for (const key of Object.keys(target)) if (!(key in source) && key[0] !== '_') delete target[key];
    Object.assign(target, source);
  }
  /* Führt den gespeicherten Stand eines anderen Tabs in state zusammen:
   * übernommen wird, was nur dort geändert, angelegt oder gelöscht wurde.
   * Haben beide dasselbe Buch geändert, bleiben beide Fassungen erhalten. */
  function mergeSaved(state, other) {
    const changed = new Set();
    for (const kind of ['books', 'folders']) {
      const version = versions[kind];
      const own = new Map(listOf(state, kind).map(x => [x.id, x]));
      const theirs = new Map(listOf(other, kind).map(x => [x.id, x]));
      const copies = [], added = [], gone = new Set();
      // Merkmale je Eintrag; was daraus folgt, entscheidet src/tabs.blood.
      const ids = [...theirs.keys(), ...[...own.keys()].filter(id => !theirs.has(id))];
      const bits = ids.map((id) => {
        const x = theirs.get(id), mine = own.get(id), base = known[kind].get(id);
        const v = x && version(x), m = mine && version(mine);
        return (mine ? 1 : 0) | (x ? 2 : 0) | (x && v === base ? 4 : 0) | (mine && m === base ? 8 : 0) | (x && mine && v === m ? 16 : 0)
          | (kind === 'folders' ? 32 : 0) | (x && mine && (mine.updatedAt || 0) >= (x.updatedAt || 0) ? 64 : 0);
      });
      let steps;
      try { steps = P.bytes(950, bits); }
      // Ohne Blood muss Speichern weiter gehen: nichts loeschen oder ersetzen, im Zweifel beide Fassungen.
      catch { steps = bits.map((b) => (!(b & 1) ? 1 : (b & 2) && !(b & (4 | 16 | 32)) ? 2 : 0)); }
      ids.forEach((id, i) => {
        const x = theirs.get(id);
        if (steps[i] === 1) { added.push(x); changed.add(id); }
        else if (steps[i] === 2) copies.push(conflictCopy(x));
        else if (steps[i] === 3) { replaceInPlace(own.get(id), x); changed.add(id); }
        else if (steps[i] === 4) gone.add(id);
      });
      for (const copy of copies) changed.add(copy.id);
      for (const id of gone) changed.add(id);
      if (added.length || copies.length || gone.size) {
        state[kind] = [...copies, ...(state[kind] || []).filter(x => !gone.has(x?.id)), ...added];
      }
    }
    remember(other);
    lastSavedAt = savedAt(other);
    return changed;
  }
  // Sofort, solange die Zweitkopie im localStorage aktuell ist. null = nichts Neues
  // oder nur über IndexedDB lesbar (dann übernimmt absorbOtherTab).
  function mergeOtherTab(state) {
    const stamp = readStamp();
    if (missed || stamp <= lastSavedAt) return null;
    let other = null;
    try { other = parseLegacy(tabStorage().getItem(LS_KEY)); } catch { return null; }
    if (!other || savedAt(other) < stamp || other.idbMissed) return null;
    return mergeSaved(state, other);
  }
  async function absorbOtherTab(state) {
    const now = mergeOtherTab(state);
    if (now || missed || readStamp() <= lastSavedAt) return now;
    let other = null;
    try { other = parseLegacy(await kvGet(STATE_KEY)); } catch { return null; }
    return other && savedAt(other) > lastSavedAt ? mergeSaved(state, other) : null;
  }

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
        if (added.length) { remember(state); writeStamp(); }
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
          kv.put(stampedJson({...state, books:[...added,...state.books]}), STATE_KEY);
          kv.put([...seen], 'legacyImports');
        } catch (e) { failure = e; abort(); }
      };
    });
  }

  async function saveNow(state) {
    if (missed) {
      // Der ungelesene Stand in IndexedDB kann neuer sein und bleibt unberührt.
      const changed = state.books.filter(b => b && (!startVersions.has(b.id) || startVersions.get(b.id) !== b.updatedAt));
      missed.books = [...new Set([...missed.books, ...changed.map(b => b.id)])];
      const backup = stampedJson({ ...state, idbMissed: missed });
      (globalThis.FederwerkScope?.storage || localStorage).setItem(LS_KEY, backup);
      return backup;
    }
    // Ohne neueren Stand eines anderen Tabs läuft bis zur Zweitkopie alles synchron.
    if (!mergeOtherTab(state) && readStamp() > lastSavedAt) await absorbOtherTab(state);
    const json = stampedJson(state);
    remember(state);
    // Ein sofortiger Reload kann die IDB-Transaktion abbrechen. Die lokale
    // Zweitkopie, sofern sie passt, muss schon vor dem ersten await stehen.
    let backupError;
    try { (globalThis.FederwerkScope?.storage || localStorage).setItem(LS_KEY, json); writeStamp(); }
    catch (e) { backupError = e; }
    const inIdb = await idbPut(KV, STATE_KEY, json);
    if (backupError && inIdb) writeStamp(); // erst jetzt ist der Stand für andere Tabs lesbar
    if (!inIdb && backupError) throw backupError;
    return json;
  }
  // Vor einem Neustart zählt nur, was sich danach wieder lesen lässt (die
  // Lesetransaktion wartet auf den Commit). init() nimmt die neuere Kopie,
  // deshalb genügt eine von beiden.
  async function saveVerified(state) {
    try {
      const json = await saveNow(state);
      return json === await kvGet(STATE_KEY).catch(() => null)
        || json === (globalThis.FederwerkScope?.storage || localStorage).getItem(LS_KEY);
    } catch { return false; }
  }

  async function init() {
    const state = await readLibrary();
    remember(state);
    return state;
  }
  // Boot: neuere Kopie aus IDB und LS (+Migration) -> frisch. Migriert dataURLs zu Blobs.
  async function readLibrary() {
    missed = null;
    let fromIdb = null, unreadable = false, legacy = null;
    try { fromIdb = parseLegacy(await kvGet(STATE_KEY)); } catch { unreadable = true; }
    try { legacy = parseLegacy((globalThis.FederwerkScope?.storage || localStorage).getItem(LS_KEY)); } catch { legacy = null; }
    lastSavedAt = Math.max(savedAt(fromIdb), savedAt(legacy));
    const backup = legacy && legacy.idbMissed;
    if (legacy) delete legacy.idbMissed;
    // Welche Kopie gilt: 0 keine, 1 nur Zweitkopie, 2 IndexedDB + geaenderte Buecher, 3 IndexedDB, 4 Zweitkopie.
    const source = P.num(475, unreadable ? 1 : 0, fromIdb ? 1 : 0, legacy ? 1 : 0, backup ? 1 : 0,
      backup && backup.base ? Number(backup.base) : 0, savedAt(fromIdb), savedAt(legacy));
    if (source === 1) {
      missed = backup || { base: savedAt(legacy), books: [] };
      startVersions = new Map((legacy ? legacy.books : []).map(b => [b?.id, b?.updatedAt]));
      return legacy && withDefaults(legacy);
    }
    // War IndexedDB neuer als die Zweitkopie, mit der die Sitzung begann, gilt
    // IndexedDB; die in der Sitzung geänderten Bücher kommen dazu.
    if (source === 2) {
      const state = withDefaults(fromIdb);
      await keepBackupBooks(state, legacy.books.filter(b => b && backup.books.includes(b.id)));
      await saveNow(state).catch(() => {}); // die Zweitkopie bleibt für den nächsten Start
      return state;
    }
    if (source === 3) return withDefaults(fromIdb);
    if (source === 4) {
      const state = withDefaults(legacy);
      let migrated = 0;
      for (const b of state.books) {
        const before = collectRefs(b).filter(isDataUrl).length;
        await extractBook(b);
        migrated += before;
      }
      await saveNow(state).catch(() => {}); // der Stand steht noch in localStorage
      state._migratedImages = migrated;
      return state;
    }
    return null; // Aufrufer legt Starter-Buch an
  }
  async function keepBackupBooks(state, books) {
    const now = Date.now();
    for (const book of books) {
      const own = state.books.find(b => b.id === book.id);
      if (own && own.updatedAt === book.updatedAt) continue;
      state.books.unshift(await extractBook(own ? conflictCopy(book, now) : book));
    }
  }
  function conflictCopy(book, now = Date.now()) {
    const copy = { ...book, id: bid(), updatedAt: now };
    // Titelform wie makeConflictTitle() in js/appwrite-sync.js; daran erkennt die Bibliothek Konfliktkopien.
    copy.title = `${book.title || 'Notizen'} (Konflikt ${new Date(now).toLocaleString('de-DE')})`;
    delete copy.cloudRowId;
    return copy;
  }
  function withDefaults(s) {
    s.openBookId = s.openBookId || null;
    s.openPageId = s.openPageId || null;
    return s;
  }

  if (typeof window !== 'undefined') window.GrimoireStore = Store;
  if (typeof module !== 'undefined' && module.exports) module.exports = Store;
})();
