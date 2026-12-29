/* Federwerk Markdown-Editor - Dokumente (js/md-store.js)
 *
 * Eigene, winzige Persistenz fuer die Markdown-Seite: die Notizbuch-Daten in
 * js/store.js gehoeren zu den Seiten/Buechern der App, Markdown-Dateien sind
 * ein eigener Typ (nur Quelle + Titel, keine Strokes, keine Seitenbilder) und
 * sollen nicht im Buch-Export auftauchen.
 *
 * - IndexedDB `fw-md`, Store `docs` (keyPath id).
 * - localStorage als Rueckfall (privater Modus / sehr alter Browser): das
 *   5-MB-Limit gilt hier kaum, Markdown ist klein.
 */
var FederwerkMarkdownStore = (function () {
  'use strict';

  var DB_NAME = 'fw-md';
  var DB_VER = 1;
  var DOCS = 'docs';
  var LS_KEY = 'fw-md-docs-v1';
  var LS_CURRENT = 'fw-md-current';
  var dbPromise = null;

  function hasIdb() {
    try { return typeof indexedDB !== 'undefined' && !!indexedDB; }
    catch (e) { return false; }
  }

  function openDb() {
    if (dbPromise) return dbPromise;
    if (!hasIdb()) return (dbPromise = Promise.resolve(null));
    dbPromise = new Promise(function (resolve) {
      try {
        var req = indexedDB.open((globalThis.FederwerkScope?.prefix || "") + DB_NAME, DB_VER);
        req.onupgradeneeded = function () {
          var db = req.result;
          if (!db.objectStoreNames.contains(DOCS)) {
            db.createObjectStore(DOCS, { keyPath: 'id' });
          }
        };
        req.onsuccess = function () { resolve(req.result); };
        req.onerror = function () { resolve(null); };
        req.onblocked = function () { resolve(null); };
      } catch (e) { resolve(null); }
    });
    return dbPromise;
  }

  function idbReq(req) {
    return new Promise(function (res, rej) {
      req.onsuccess = function () { res(req.result); };
      req.onerror = function () { rej(req.error); };
    });
  }

  /* Erst mit oncomplete liegt der Schreibvorgang fest: bei vollem Speicher kann
   * die Transaktion noch nach dem Erfolg der Anfrage abbrechen. */
  function putDb(db, doc) {
    return new Promise(function (res, rej) {
      var tx = db.transaction(DOCS, 'readwrite');
      tx.oncomplete = function () { res(); };
      tx.onabort = tx.onerror = function () { rej(tx.error); };
      tx.objectStore(DOCS).put(doc);
    });
  }

  /* ---------- localStorage-Spiegel ---------- */
  function readLs() {
    try {
      var raw = (globalThis.FederwerkScope?.storage || localStorage).getItem(LS_KEY);
      var list = raw ? JSON.parse(raw) : [];
      return Array.isArray(list) ? list : [];
    } catch (e) { return []; }
  }
  /* true, wenn die Liste wirklich gespeichert ist. */
  function writeLs(list) {
    try {
      (globalThis.FederwerkScope?.storage || localStorage).setItem(LS_KEY, JSON.stringify(list));
      return true;
    } catch (e) { return false; }
  }

  /* ---------- reine Helfer ---------- */
  function normalize(doc) {
    if (!doc || typeof doc !== 'object') return null;
    var id = String(doc.id || '');
    if (!id) return null;
    return {
      id: id,
      title: String(doc.title == null ? '' : doc.title).slice(0, 200),
      source: String(doc.source == null ? '' : doc.source),
      createdAt: Number(doc.createdAt) || Date.now(),
      updatedAt: Number(doc.updatedAt) || Number(doc.createdAt) || Date.now()
    };
  }

  /* Neueste zuerst, Titel alphabetisch als Ruecksortierung. */
  function sortDocs(list) {
    return (Array.isArray(list) ? list.slice() : []).sort(function (a, b) {
      var d = (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0);
      if (d) return d;
      return String(a.title || '').localeCompare(String(b.title || ''));
    });
  }

  function newId() {
    return 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function makeDoc(title, source) {
    var now = Date.now();
    return { id: newId(), title: String(title || 'Ohne Titel'), source: String(source || ''), createdAt: now, updatedAt: now };
  }

  /* ---------- Lesen/Schreiben ---------- */
  /* Datenbank und localStorage zusammenfuehren: scheitert ein Schreibvorgang in
   * einem der beiden, liegt dort noch die alte Fassung - die neuere gilt. */
  async function list() {
    var docs = [];
    var db = await openDb();
    if (db) {
      try { docs = await idbReq(db.transaction(DOCS, 'readonly').objectStore(DOCS).getAll()); }
      catch (e) { /* dann localStorage */ }
    }
    var byId = new Map();
    docs.concat(readLs()).map(normalize).filter(Boolean).forEach(function (doc) {
      var known = byId.get(doc.id);
      if (!known || doc.updatedAt > known.updatedAt) byId.set(doc.id, doc);
    });
    return sortDocs(Array.from(byId.values()));
  }

  async function get(id) {
    if (!id) return null;
    var doc = null;
    var db = await openDb();
    if (db) {
      try { doc = normalize(await idbReq(db.transaction(DOCS, 'readonly').objectStore(DOCS).get(id))); }
      catch (e) { /* dann localStorage */ }
    }
    var copy = normalize(readLs().find(function (d) { return d && d.id === id; }));
    return copy && (!doc || copy.updatedAt > doc.updatedAt) ? copy : doc;
  }

  async function importCopies(docs, check, signal) {
    const db = await openDb();
    if (!db) throw new Error('Markdown-Speicher ist nicht verfügbar.');
    check();
    const tx = db.transaction(DOCS, 'readwrite'), store = tx.objectStore(DOCS);
    return new Promise((resolve, reject) => {
      const added = [];
      const abort = () => { try { tx.abort(); } catch {} };
      signal.addEventListener('abort', abort, {once:true});
      tx.onabort = () => {
        signal.removeEventListener('abort', abort);
        reject(tx.error || new Error('Übernahme abgebrochen.'));
      };
      tx.oncomplete = () => {
        signal.removeEventListener('abort', abort);
        if (added.length) writeLs(readLs().concat(added));
        resolve(added.length);
      };
      const keys = store.getAllKeys();
      keys.onsuccess = () => {
        try {
          check();
          const seen = new Set(keys.result);
          for (const doc of docs) {
            if (seen.has(doc.id)) continue;
            store.add(doc); added.push(doc); seen.add(doc.id);
          }
        } catch { abort(); }
      };
    });
  }

  /* Wirft, wenn das Dokument nirgends gespeichert werden konnte. */
  async function put(doc) {
    var clean = normalize(doc);
    if (!clean) return null;
    var saved = false;
    var db = await openDb();
    if (db) {
      try { await putDb(db, clean); saved = true; }
      catch (e) { /* auf localStorage zurueckfallen */ }
    }
    /* Spiegel pflegen: ohne IndexedDB (oder nach einem Datenbank-Reset)
     * waeren die Dokumente sonst weg. Steht das Dokument schon in der
     * Datenbank, darf der Spiegel fehlschlagen. */
    var all = readLs().filter(function (d) { return d && d.id !== clean.id; });
    all.push(clean);
    if (!writeLs(all) && !saved) throw new Error('Der Browser-Speicher ist voll oder gesperrt.');
    return clean;
  }

  async function remove(id) {
    if (!id) return false;
    var db = await openDb();
    if (db) {
      try { await idbReq(db.transaction(DOCS, 'readwrite').objectStore(DOCS).delete(id)); } catch (e) { /* ignore */ }
    }
    writeLs(readLs().filter(function (d) { return d && d.id !== id; }));
    if (currentId() === id) setCurrentId(null);
    return true;
  }

  /* Anlegen: legt ein leeres Dokument an und speichert es sofort. */
  async function create(title, source) {
    var doc = makeDoc(title, source);
    await put(doc);
    setCurrentId(doc.id);
    return doc;
  }

  async function duplicate(id) {
    var doc = await get(id);
    if (!doc) return null;
    var copy = makeDoc(doc.title + ' (Kopie)', doc.source);
    await put(copy);
    return copy;
  }

  function currentId() {
    try { return (globalThis.FederwerkScope?.storage || localStorage).getItem(LS_CURRENT) || null; } catch (e) { return null; }
  }
  function setCurrentId(id) {
    try {
      if (id) (globalThis.FederwerkScope?.storage || localStorage).setItem(LS_CURRENT, String(id));
      else (globalThis.FederwerkScope?.storage || localStorage).removeItem(LS_CURRENT);
    } catch (e) { /* ignore */ }
  }

  /* Beim Start: ein Dokument anlegen, wenn noch keins existiert (leeres
   * Blatt mit einem Beispiel, damit die Live-Vorschau sofort etwas zeigt). */
  var WELCOME = [
    '# Willkommen im Markdown-Editor',
    '',
    'Hier wird **Markdown** direkt getippt - die Vorschau ist das Dokument selbst.',
    'Die Zeichen `**`, `##` und `[[ ]]` verstecken sich, sobald der Cursor woanders ist.',
    '',
    '## Was geht',
    '',
    '- [ ] Checkliste: Kästchen anklicken (offen -> erledigt -> halb)',
    '- [x] Aufgaben, **fett**, *kursiv*, ~~durchgestrichen~~, `Code`',
    '- [ ] Tabellen, Zitate und verschachtelte Listen',
    '',
    '| Taste | Wirkung |',
    '| --- | --- |',
    '| Strg+E | zwischen Live-Ansicht und Quelltext |',
    '| Strg+S | speichern (passiert auch automatisch) |',
    '',
    '> [!note] Callout',
    '> So sehen Hinweise aus. Quelle: `> [!note] Titel`.',
    '',
    '[[Wikilink]] zeigt auf ein anderes Dokument, ![[bild.png|300]] bindet ein Bild ein.',
    '',
    '```js',
    '// Codeblock mit Syntaxhervorhebung beim Lesen',
    'const grimoire = "Federwerk";',
    '```',
    ''
  ].join('\n');

  async function init() {
    var docs = await list();
    if (!docs.length) {
      var doc = await create('Willkommen im Markdown-Editor', WELCOME);
      return doc;
    }
    var cur = currentId();
    for (var i = 0; i < docs.length; i++) if (docs[i].id === cur) return docs[i];
    setCurrentId(docs[0].id);
    return docs[0];
  }

  return {
    init: init,
    list: list,
    importCopies: importCopies,
    get: get,
    put: put,
    create: create,
    duplicate: duplicate,
    remove: remove,
    currentId: currentId,
    setCurrentId: setCurrentId,
    _internals: {
      normalize: normalize,
      sortDocs: sortDocs,
      _reset: function () { dbPromise = null; }
    }
  };
})();

if (typeof window !== 'undefined') window.FederwerkMarkdownStore = FederwerkMarkdownStore;
if (typeof module !== 'undefined' && module.exports) module.exports = FederwerkMarkdownStore;