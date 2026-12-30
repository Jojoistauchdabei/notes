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
  // Jeder gespeicherte Stand nennt in tabSaves, welche Speicherungen welcher Tabs er
  // enthält (Tab -> savedAt). Nur so fällt auf, dass zwei Tabs gleichzeitig vom
  // selben Stand aus gespeichert haben: die Uhrzeit allein sagt das nicht.
  const TAB_ID = bid();
  const DAY = 864e5;
  let seen = {};
  // Stände, von denen aus verglichen werden kann: {seen, books, folders} mit ID -> Fassung.
  // Nur damit lässt sich unterscheiden, ob dieser oder ein anderer Tab etwas geändert hat.
  let bases = [];
  let settled = null; // der jüngste davon, den andere Tabs lesen konnten
  let lastRaw = null; // zuletzt gelesener oder geschriebener Stand in IndexedDB
  let merges = 0;     // zählt Übernahmen; vorher erzeugtes JSON ist danach veraltet
  // Gesetzt, solange IndexedDB existiert, beim Start aber nicht lesbar war:
  // {base: savedAt der Kopie, mit der die Sitzung begann, books: IDs der seither
  // geänderten Bücher}. Steht mit im localStorage, bis init() beide Stände kennt.
  let missed = null;
  let startVersions = new Map(); // Buch-ID -> updatedAt beim Start dieser Sitzung

  const Store = {
    init, saveNow, saveVerified, importCopies, mergeOtherTab, absorbOtherTab, STAMP_KEY,
    // Setzt die App: meldet Bücher, die beim Speichern aus einem anderen Tab übernommen wurden.
    onMerged: null,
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
    seen = { ...Object.fromEntries(Object.entries(seen).filter(([, at]) => at >= lastSavedAt - DAY)), [TAB_ID]: lastSavedAt };
    remember(state, seen);
    return persistJson({ ...state, savedAt: lastSavedAt, tabSaves: seen });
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
  function remember(state, saves) {
    const base = { seen: { ...saves } };
    for (const kind of ['books', 'folders']) base[kind] = new Map(listOf(state, kind).map(x => [x.id, versions[kind](x)]));
    bases = [...bases.slice(-11), base];
  }
  // Ein Stand ohne tabSaves (oder nur mit übernommenen) stammt von einer älteren App-Version.
  function savesOf(state) {
    const saves = state && state.tabSaves;
    return saves && Object.values(saves).includes(savedAt(state)) ? saves : null;
  }
  // Enthält ein Stand mit den Speicherungen a (von `at`) alle aus b? Einträge, die
  // über einen Tag älter sind, wirft stampedJson weg; sie gelten als enthalten.
  function covers(a, b, at) {
    return Object.entries(b).every(([tab, n]) => tab in a ? a[tab] >= n : n < at - DAY);
  }
  function unseen(other) {
    const saves = savesOf(other);
    return saves ? !covers(seen, saves, lastSavedAt) : savedAt(other) > lastSavedAt;
  }
  const NO_BASE = { books: new Map(), folders: new Map() };
  // Der jüngste Stand, auf dem auch der andere Tab aufbaut. Ohne gemeinsamen Stand
  // gilt alles als beidseitig geändert: lieber eine Kopie zu viel als ein Verlust.
  function baseFor(other) {
    const saves = savesOf(other);
    if (!saves) return settled || NO_BASE;
    return [...bases].reverse().find(b => covers(saves, b.seen, savedAt(other))) || NO_BASE;
  }
  // Gleiche Fassung heißt nur gleiche Millisekunde. Bild-Kennungen vergibt jeder Tab
  // selbst (z. B. beim Cloud-Abgleich) und sagen nichts über den Inhalt.
  function sameContent(a, b) {
    const text = x => JSON.stringify(x, (k, v) => {
      if (k && k[0] === '_') return undefined;
      if (isBlobRef(v)) return 'blob:';
      return v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([x1], [x2]) => x1 < x2 ? -1 : 1)) : v;
    });
    return text(a) === text(b);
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
  function mergeSaved(state, other, from = baseFor(other)) {
    const changed = new Set();
    for (const kind of ['books', 'folders']) {
      const version = versions[kind];
      const own = new Map(listOf(state, kind).map(x => [x.id, x]));
      const theirs = new Map(listOf(other, kind).map(x => [x.id, x]));
      const copies = [], added = [];
      for (const [id, x] of theirs) {
        const mine = own.get(id), base = from[kind].get(id), v = version(x);
        if (!mine) {
          if (base === v) continue; // hier gelöscht, dort unverändert
          added.push(x); changed.add(id);
        } else if (v !== base && v === version(mine)) {
          if (kind === 'folders' || sameContent(mine, x)) continue;
          copies.push(conflictCopy(x));
          // Sonst hielte der andere Tab diese Fassung für seine eigene und überschriebe sie.
          mine.updatedAt = (mine.updatedAt || 0) + 1;
          changed.add(id);
        } else if (v !== base) {
          if (version(mine) !== base) {
            if (kind === 'folders') { if ((mine.updatedAt || 0) >= (x.updatedAt || 0)) continue; }
            else { copies.push(conflictCopy(x)); continue; }
          }
          replaceInPlace(mine, x); changed.add(id);
        }
      }
      const gone = new Set([...own].filter(([id, x]) => !theirs.has(id) && from[kind].get(id) === version(x)).map(([id]) => id));
      for (const copy of copies) changed.add(copy.id);
      for (const id of gone) changed.add(id);
      if (added.length || copies.length || gone.size) {
        state[kind] = [...copies, ...(state[kind] || []).filter(x => !gone.has(x?.id)), ...added];
      }
    }
    const saves = savesOf(other) || {};
    for (const [tab, at] of Object.entries(saves)) seen[tab] = Math.max(seen[tab] || 0, at);
    remember(other, saves);
    settled = bases[bases.length - 1];
    lastSavedAt = Math.max(lastSavedAt, savedAt(other));
    merges++;
    return changed;
  }
  function readBackup() {
    try { return parseLegacy(tabStorage().getItem(LS_KEY)); } catch { return null; }
  }
  // Nur ohne IndexedDB: dann ist die Zweitkopie im localStorage der einzige Treffpunkt.
  // Sonst gleicht commit() ab, denn localStorage kennt kein "lesen und dann schreiben"
  // am Stück und zeigt Schreibvorgänge anderer Tabs verzögert. null = nichts Neues.
  function mergeOtherTab(state) {
    if (hasIdb() || missed || readStamp() <= lastSavedAt) return null;
    const other = readBackup();
    return other && !other.idbMissed && unseen(other) ? mergeSaved(state, other) : null;
  }
  async function absorbOtherTab(state) {
    if (!hasIdb() || missed) return mergeOtherTab(state);
    let raw = null;
    try { raw = await kvGet(STATE_KEY); } catch { return null; }
    let other = raw === lastRaw ? null : parseLegacy(raw);
    if (raw !== lastRaw) lastRaw = raw;
    if (!other || !unseen(other)) {
      // Konnte der andere Tab nur die Zweitkopie schreiben, ist deren Stempel neuer.
      const stamp = readStamp();
      if (stamp <= lastSavedAt || stamp <= savedAt(other)) return null;
      other = readBackup();
      if (!other || other.idbMissed || savedAt(other) !== stamp || !unseen(other)) return null;
    }
    return mergeSaved(state, other);
  }
  /* Lesen, zusammenführen und schreiben in einer Transaktion. Der Browser führt sie
   * für alle Tabs nacheinander aus; so sieht jeder, was der vorige geschrieben hat.
   * null = IndexedDB hat den Stand nicht angenommen. */
  async function commit(state, json, mark, base) {
    const db = await openDb();
    if (!db) return null;
    let changed = null;
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction(KV, 'readwrite'), kv = tx.objectStore(KV);
        let failure;
        tx.oncomplete = () => { settled = base; resolve(); };
        tx.onabort = () => reject(failure || tx.error);
        const previous = kv.get(STATE_KEY);
        previous.onsuccess = () => {
          try {
            const raw = previous.result;
            const other = raw === lastRaw ? null : parseLegacy(raw);
            if (other && unseen(other)) changed = mergeSaved(state, other);
            if (mark !== merges) { json = stampedJson(state); base = bases[bases.length - 1]; }
            kv.put(json, STATE_KEY);
            lastRaw = json;
          } catch (e) { failure = e; tx.abort(); }
        };
      });
    } catch { json = null; }
    if (changed?.size) try { Store.onMerged?.(changed); } catch (e) { console.error(e); }
    return json;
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
        if (added.length) { merges++; remember(state, seen); settled = bases[bases.length - 1]; writeStamp(); }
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
    mergeOtherTab(state);
    const mark = merges, json = stampedJson(state), base = bases[bases.length - 1];
    // Ein sofortiger Reload kann die IDB-Transaktion abbrechen. Die lokale
    // Zweitkopie, sofern sie passt, muss schon vor dem ersten await stehen.
    let backupError;
    const backup = text => { backupError = null; try { tabStorage().setItem(LS_KEY, text); } catch (e) { backupError = e; } };
    backup(json);
    if (!hasIdb() && !backupError) { settled = base; writeStamp(); }
    const saved = await commit(state, json, mark, base);
    if (saved && saved !== json) backup(saved);
    if (!saved && backupError) throw backupError;
    // Erst jetzt: andere Tabs lesen auf den Stempel hin den gespeicherten Stand.
    writeStamp();
    return saved || json;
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
    seen = {}; bases = []; lastRaw = null;
    const state = await readLibrary();
    if (!bases.length) startFrom(state);
    return state;
  }
  // Ausgangsstand der Sitzung; vor dem ersten Speichern festhalten.
  function startFrom(state) { seen = { ...savesOf(state) }; remember(state, seen); settled = bases[bases.length - 1]; }
  // Boot: neuere Kopie aus IDB und LS (+Migration) -> frisch. Migriert dataURLs zu Blobs.
  async function readLibrary() {
    missed = null;
    let fromIdb = null, unreadable = false, legacy = null;
    try { fromIdb = parseLegacy(await kvGet(STATE_KEY)); } catch { unreadable = true; }
    try { legacy = parseLegacy((globalThis.FederwerkScope?.storage || localStorage).getItem(LS_KEY)); } catch { legacy = null; }
    lastSavedAt = Math.max(savedAt(fromIdb), savedAt(legacy));
    const backup = legacy && legacy.idbMissed;
    if (legacy) delete legacy.idbMissed;
    if (unreadable) {
      missed = backup || { base: savedAt(legacy), books: [] };
      startVersions = new Map((legacy ? legacy.books : []).map(b => [b?.id, b?.updatedAt]));
      return legacy && withDefaults(legacy);
    }
    // War IndexedDB neuer als die Zweitkopie, mit der die Sitzung begann, gilt
    // IndexedDB; die in der Sitzung geänderten Bücher kommen dazu.
    if (fromIdb && backup && !(backup.base && backup.base >= savedAt(fromIdb))) {
      const state = withDefaults(fromIdb);
      startFrom(state);
      await keepBackupBooks(state, legacy.books.filter(b => b && backup.books.includes(b.id)));
      await saveNow(state).catch(() => {}); // die Zweitkopie bleibt für den nächsten Start
      return state;
    }
    // Zwei Tabs haben gleichzeitig gespeichert und wurden vor dem Abgleich geschlossen:
    // keiner der Stände enthält den anderen, also beide zusammenführen.
    const a = savesOf(fromIdb), b = savesOf(legacy);
    if (a && b && !covers(a, b, savedAt(fromIdb)) && !covers(b, a, savedAt(legacy))) {
      const state = withDefaults(fromIdb);
      startFrom(state);
      mergeSaved(state, legacy, NO_BASE);
      await saveNow(state).catch(() => {}); // beide Stände liegen noch getrennt vor
      return state;
    }
    if (fromIdb && savedAt(legacy) <= savedAt(fromIdb)) return withDefaults(fromIdb);
    if (legacy) {
      const state = withDefaults(legacy);
      startFrom(state);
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
