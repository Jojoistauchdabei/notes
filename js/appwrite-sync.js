/* Federwerk Sync-Logik (eigener Server, server/).
 *
 *   Gerät A -> lokaler Cache -> Server (SQLite) -> lokaler Cache -> Gerät B
 *
 * - Notizen: lokales Buch <-> Dokument (id, title, folderId, content,
 *   createdAt, updatedAt, deletedAt).
 *   content ist ein v1/v2-Envelope: Notebooks `{v:1, pages}`, Decks
 *   `{v:2, pages, kind, cards, deckOptions, reviewLog}` (bookEnvelope/
 *    parseEnvelope; der Hash (hashableBook) deckt Titel, Ordner, Seiten UND
 *    Deckfelder ab, damit Kartenänderungen syncen. Nach dem Update auf die
 *    v2-Hashbasis schiebt der erste Sync jedes Buch einmal hoch (einmalig).
 * - Ordner: /api/folders <-> lokaler Spiegel (Bücher tragen folderId).
 * - Notizen: vollständiger Bestand für sichere Lösch-Erkennung; lokal via
 *   Content-Hash.
 * - Tombstones: gelöschte Bücher werden mit deletedAt hochgeschoben, remote
 *   gelöschte lokal entfernt.
 * - Konflikt (beide Seiten geändert): Remote gewinnt, lokale Version bleibt
 *   als "(Konflikt)"-Kopie erhalten.
 * - Bild-Refs reisen als `awfile:<hash>` und werden up-/downgeloadet
 *   (js/appwrite-files.js). Das gilt für Seiten und Karteikarten. Der Inhalt
 *   eines Dokuments liegt dagegen immer inline.
 * - Realtime: SSE-Kanal meldet "da ist etwas neu" und triggert einen Pull.
 * - DOM-frei ladbar: Entscheidungslogik ist rein und in Node testbar.
 */
(function () {
  'use strict';

  const DELETIONS_KEY = 'federwerkDeletedBooksV1';
  const OWNER_KEY = 'federwerkSyncOwnerV1';
  const ROWMAP_KEY = 'federwerkRowMapV1';   // bookId -> {rowId, hash, remoteUpdatedAtMs, createdAtMs, syncedLocalMs}
  const FOLDERS_KEY = 'federwerkFoldersV1';   // id -> {name, parentId, updatedAtMs, deleted?}
  const FOLDERMETA_KEY = 'federwerkFolderMetaV1'; // id -> {hash, remoteUpdatedAtMs}
  const CONFLICTS_KEY = 'federwerkConflictsV1'; // [{id, title, at, sourceId}] – unbestätigte Konflikt-Kopien
  const CONFLICTS_MAX = 50;
  const AWFILE = 'awfile:';

  function emitStatus(detail) {
    try { if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('federwerk:sync-status', { detail })); }
    catch { /* Statusanzeige darf den Sync nicht stoeren. */ }
  }

  function ls() {
    try { if (typeof localStorage !== 'undefined') return globalThis.FederwerkScope?.storage || localStorage; } catch { /* ignore */ }
    return null;
  }
  function lsGet(key, fallback) {
    const s = ls();
    if (!s) return fallback;
    try { const v = s.getItem(key); return v == null ? fallback : JSON.parse(v); }
    catch { return fallback; }
  }
  function lsSet(key, val) {
    const s = ls();
    if (!s) return;
    try { s.setItem(key, JSON.stringify(val)); } catch { /* ignore */ }
  }

  /* ---------- reine Helfer (testbar) ---------- */

  function msToIso(ms) {
    try { return new Date(ms).toISOString(); } catch { return new Date(0).toISOString(); }
  }
  function isoToMs(iso) {
    const t = Date.parse(iso || '');
    return Number.isFinite(t) ? t : 0;
  }
  // Dokument-ID: ^[a-zA-Z0-9][a-zA-Z0-9._-]{0,35}$ – sonst mappen.
  // Der Server akzeptiert zudem deutlich laengere IDs; die Grenze hier ist
  // historisch und bleibt, damit vorhandene IDs stabil bleiben.
  function rowIdForBook(id) {
    const s = String(id || '');
    if (/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,35}$/.test(s)) return s;
    const clean = s.toLowerCase().replace(/[^a-z0-9._-]/g, '').replace(/^[^a-z0-9]+/, '');
    return ('b' + (clean || 'book')).slice(0, 36);
  }
  function isAwFileRef(s) { return typeof s === 'string' && s.startsWith(AWFILE) && s.length > AWFILE.length + 31; }
  function hashFromAwRef(s) { return isAwFileRef(s) ? s.slice(AWFILE.length).toLowerCase() : null; }
  // Ersetzt in Seiten und Karteikarten jede Bild-Ref durch das Ergebnis von fn.
  function mapRefs(pages, cards, fn) {
    for (const p of pages || []) {
      if (Array.isArray(p.images)) for (const im of p.images) if (im && typeof im.src === 'string') im.src = fn(im.src);
      if (typeof p.bg === 'string') p.bg = fn(p.bg);
      // Ohne Tondatei ist die ganze Aufnahme wertlos (SPEC-39).
      if (p.audio && typeof p.audio.src === 'string' && !(p.audio.src = fn(p.audio.src))) delete p.audio;
    }
    if (Array.isArray(cards)) for (const c of cards) {
      for (const side of ['frontImg', 'backImg']) if (c && typeof c[side] === 'string') c[side] = fn(c[side]);
    }
  }
  // Klont Seiten und Karten und ersetzt Bild-Refs: push (ref->hash) bzw. pull (hash->ref).
  function rewriteRefs(pages, map, dir, cards) {
    const out = JSON.parse(JSON.stringify({ pages: pages || [], cards }));
    const missing = new Set();
    mapRefs(out.pages, out.cards, (val) => {
      if (dir === 'push') return map[val] ? AWFILE + map[val] : val;
      const h = hashFromAwRef(val);
      if (!h) return val;
      if (map[h]) return map[h];
      missing.add(h);
      return null;
    });
    for (const p of out.pages) {
      if (Array.isArray(p.images)) p.images = p.images.filter(im => im && im.src);
      if (p.bg === '') p.bg = null;
    }
    return { ...out, missing: [...missing] };
  }
  // Karteikarten-Deck im Sync (v2-Envelope, wie MCP/mcpserver/content.js):
  // Notebooks reisen weiter als schlankes v1 ({v:1, pages}), Decks als
  // {v:2, pages, kind, cards, deckOptions, reviewLog}. Alte Clients lesen v2
  // (Seiten laden, Deckfelder ignorieren), schreiben sie aber ohne Deckfelder
  // zurück – gemischte Client-Stände können Karten verlieren, daher Clients
  // möglichst gemeinsam aktualisieren. Heilt tolerant (fremde Keys bleiben).
  const REVIEW_LOG_MAX = 1000;
  function isDeckBook(b) {
    return !!(b && (b.kind === 'flashcards' || b.kind === 'deck'));
  }
  function num(v, fb) {
    const n = Number(v);
    return isFinite(n) ? n : fb;
  }
  function normDeckCards(cards) {
    if (!Array.isArray(cards)) return [];
    const out = [];
    for (const c of cards) {
      if (!c || typeof c !== 'object') continue;
      out.push(Object.assign({}, c, {
        id: typeof c.id === 'string' && c.id ? c.id : undefined,
        front: typeof c.front === 'string' ? c.front : String(c.front == null ? '' : c.front),
        back: typeof c.back === 'string' ? c.back : String(c.back == null ? '' : c.back),
      }));
    }
    return out;
  }
  function normDeckOptions(o) {
    o = (o && typeof o === 'object') ? o : {};
    return {
      newPerDay: Math.max(1, Math.min(500, Math.round(num(o.newPerDay, 20)))),
      maxReviewsPerDay: Math.max(1, Math.min(2000, Math.round(num(o.maxReviewsPerDay, 100)))),
    };
  }
  function normReviewLog(log) {
    if (!Array.isArray(log)) return [];
    const grades = { again: 1, hard: 1, good: 1, easy: 1 };
    const out = [];
    for (const e of log) {
      if (!e || typeof e !== 'object') continue;
      const t = Number(e.t);
      if (!isFinite(t) || !grades[e.g]) continue;
      out.push({ t: Math.round(t), g: e.g, id: typeof e.id === 'string' ? e.id : '' });
    }
    return out.length > REVIEW_LOG_MAX ? out.slice(out.length - REVIEW_LOG_MAX) : out;
  }
  // Envelope eines Buchs (pages optional überschrieben, z. B. nach Ref-Rewrite).
  function bookEnvelope(b, pages) {
    if (b?.conflictSource) {
      return { ...bookEnvelope({ ...b, conflictSource: null }, pages), conflictSource: b.conflictSource };
    }
    const pg = pages !== undefined ? pages : ((b && b.pages) || []);
    const bb = b || {};
    if (bb.office) return { v: 3, pages: pg, office: bb.office };
    if (typeof bb.drawing === 'string' && bb.drawing) return { v: 3, pages: pg, drawing: bb.drawing };
    const hasDeckData = (Array.isArray(bb.cards) && bb.cards.length > 0)
      || (bb.deckOptions && typeof bb.deckOptions === 'object')
      || (Array.isArray(bb.reviewLog) && bb.reviewLog.length > 0);
    if (!isDeckBook(bb) && !hasDeckData) return bb.kind === 'pdf' ? { v: 1, pages: pg, kind: 'pdf' } : { v: 1, pages: pg };
    return {
      v: 2, pages: pg, kind: 'flashcards',
      cards: normDeckCards(bb.cards),
      deckOptions: normDeckOptions(bb.deckOptions),
      reviewLog: normReviewLog(bb.reviewLog),
    };
  }
  // Tolerant: v1/v2/Altbestand/Müll -> {pages|null, kind, cards, deckOptions, reviewLog}.
  function parseEnvelope(json) {
    const out = { pages: null, kind: 'notebook', cards: [], deckOptions: null, reviewLog: [] };
    let p = null;
    try { p = JSON.parse(json || ''); } catch { return out; }
    if (!p || typeof p !== 'object') return out;
    if (Array.isArray(p.pages)) out.pages = p.pages;
    else return out;
    if (typeof p.conflictSource === 'string' && p.conflictSource) out.conflictSource = p.conflictSource;
    if (p.office && ['doc','sheet','slides','web'].includes(p.office.kind)) out.office = p.office;
    if (typeof p.drawing === 'string') {
      try {
        const scene = JSON.parse(p.drawing);
        if (scene && scene.type === 'excalidraw' && Array.isArray(scene.elements)) out.drawing = p.drawing;
      } catch { /* tolerate legacy or malformed drawing metadata */ }
    }
    if (p.kind === 'flashcards' || p.kind === 'deck') out.kind = 'flashcards';
    else if (p.kind === 'pdf') out.kind = 'pdf';
    if (Array.isArray(p.cards)) out.cards = p.cards;
    if (p.deckOptions && typeof p.deckOptions === 'object') out.deckOptions = p.deckOptions;
    if (Array.isArray(p.reviewLog)) out.reviewLog = p.reviewLog;
    return out;
  }
  // Übernimmt Remote-Envelope ins lokale Buch (kind immer, Deckfelder nur bei
  // Decks – ein Notebook-Envelope löscht lokale Karten nie stillschweigend).
  function applyEnvelopeToBook(b, env) {
    if (env?.conflictSource) b.conflictSource = env.conflictSource;
    else delete b.conflictSource;
    if (env?.office) b.office = env.office;
    // Legacy envelopes did not carry drawing data. Never erase a local scene
    // simply because an older client uploaded a notebook-only envelope.
    if (env?.drawing) b.drawing = env.drawing;
    b.kind = env && env.kind === 'flashcards' ? 'flashcards' : env?.kind === 'pdf' ? 'pdf' : 'notebook';
    if (b.kind === 'flashcards' && env) {
      b.cards = normDeckCards(env.cards);
      b.deckOptions = normDeckOptions(env.deckOptions);
      b.reviewLog = normReviewLog(env.reviewLog);
    }
    return b;
  }
  // Hash-Basis für Änderungserkennung (Titel + Ordner + Seiten + Deckfelder).
  function hashableBook(b) {
    const deck = isDeckBook(b);
    return {
      v: 2, title: b.title || '', folderId: b.folderId || null, pages: b.pages || [],
      conflictSource: b.conflictSource,
      office: b.office,
      drawing: b.drawing,
      kind: deck ? 'flashcards' : b.kind === 'pdf' ? 'pdf' : 'notebook',
      cards: deck ? normDeckCards(b.cards) : [],
      deckOptions: deck ? normDeckOptions(b.deckOptions) : null,
      reviewLog: deck ? normReviewLog(b.reviewLog) : [],
    };
  }
  function folderHash(f) {
    return JSON.stringify([f.name || '', f.parentId || null, f.deleted ? 1 : 0]);
  }
  // Entscheidungslogik. local/remote keyed by BOOK-ID (Mapping macht Aufrufer).
  // local: {id:{hash, updatedAtMs}}, remote: {id:{updatedAtMs, deletedAtMs|null}},
  // meta: {id:{rowId, hash, remoteUpdatedAtMs}}.
  function planRows(local, remote, meta) {
    local = local || {}; remote = remote || {}; meta = meta || {};
    const push = [], pull = [], conflict = [], pushDelete = [], localDelete = [],
      download = [], metaDrop = [], adopt = [];
    const ids = new Set([...Object.keys(local), ...Object.keys(remote), ...Object.keys(meta)]);
    for (const id of ids) {
      const l = local[id] || null, r = remote[id] || null, m = meta[id] || null;
      if (l && !r && !m) { push.push({ id, reason: 'new' }); continue; }
      if (l && !r && m) {
        if (m.hash !== undefined && m.hash !== l.hash) push.push({ id, reason: 'revive' });
        else localDelete.push({ id });
        continue;
      }
      if (!l && r && !r.deletedAtMs && !m) { download.push({ id }); continue; }
      if (!l && r && !r.deletedAtMs && m) {
        // Only delete the revision that was actually seen on this device.
        if (r.updatedAtMs !== m.remoteUpdatedAtMs) download.push({ id });
        else pushDelete.push({ id });
        continue;
      }
      if (!l && (!r || r.deletedAtMs) && m) { metaDrop.push({ id }); continue; }
      // A retained tombstone for an unknown file requires no local action.
      if (!l) continue;
      // beide Seiten vorhanden
      if (r.deletedAtMs) {
        if (!m || m.hash === undefined || m.hash !== l.hash) push.push({ id, reason: 'revive' });
        else localDelete.push({ id });
        continue;
      }
      if (!m) { adopt.push({ id }); continue; } // Inhaltvergleich macht Aufrufer
      const lc = m.hash !== l.hash;
      const rc = r.updatedAtMs > (m.remoteUpdatedAtMs || 0);
      if (!lc && !rc) continue;
      if (!lc && rc) { pull.push({ id }); continue; }
      if (lc && !rc) { push.push({ id, reason: 'changed' }); continue; }
      conflict.push({ id });
    }
    return { push, pull, conflict, pushDelete, localDelete, download, metaDrop, adopt };
  }
  function makeConflictTitle(title, at) {
    let d = '';
    try { d = new Date(at).toLocaleString('de-DE'); } catch { /* ignore */ }
    return `${title || 'Notizen'} (Konflikt ${d})`;
  }
  function isConflictTitle(title) {
    return /\(Konflikt [^)]*\)\s*$/.test(String(title || ''));
  }
  // Registry unbestätigter Konflikt-Kopien (localStorage, rein + testbar).
  // Die Kopie selbst bleibt ein normales Buch; die Registry merkt nur vor,
  // dass der Nutzer den Konflikt noch nicht zur Kenntnis genommen hat
  // (Badge in der Bibliothek statt stillem Duplikat).
  function loadConflicts() {
    const v = lsGet(CONFLICTS_KEY, []);
    return Array.isArray(v) ? v.filter(e => e && e.id) : [];
  }
  function saveConflicts(list) {
    lsSet(CONFLICTS_KEY, Array.isArray(list) ? list.slice(0, CONFLICTS_MAX) : []);
  }
  function recordConflictCopies(entries) {
    const cur = loadConflicts();
    const seen = new Set(cur.map(e => e.id));
    for (const e of entries || []) {
      if (!e || !e.id || seen.has(e.id)) continue;
      seen.add(e.id);
      cur.unshift({ id: e.id, title: e.title || '', at: e.at || Date.now(), sourceId: e.sourceId || null });
    }
    saveConflicts(cur);
    return cur;
  }
  function resolveConflictCopy(id) {
    saveConflicts(loadConflicts().filter(e => e.id !== id));
  }
  function clearConflictCopies() { saveConflicts([]); }
  // Lebende Konflikt-Kopien: Registry-Einträge, deren Buch noch existiert,
  // plus Fallback über den Titel (z. B. andere Geräte ohne Registry).
  function listLiveConflictCopies(books) {
    const ids = new Set(loadConflicts().map(e => e.id));
    const out = [];
    for (const b of books || []) {
      if (!b || !b.id) continue;
      if (!b._guestSession && (b.conflictSource || ids.has(b.id) || isConflictTitle(b.title))) out.push(b);
    }
    return out;
  }

  /* ---------- Meta-Speicher ---------- */

  function loadRowMap() { return lsGet(ROWMAP_KEY, {}); }
  function saveRowMap(m) { lsSet(ROWMAP_KEY, m || {}); }
  function loadFolders() { return lsGet(FOLDERS_KEY, {}); }
  function saveFolders(f) { lsSet(FOLDERS_KEY, f || {}); }
  function loadFolderMeta() { return lsGet(FOLDERMETA_KEY, {}); }
  function saveFolderMeta(m) { lsSet(FOLDERMETA_KEY, m || {}); }

  /* ---------- Tabellen-REST (Browser) ---------- */

  const filesApi = () => window.FederwerkFiles;
  const api = () => window.FederwerkApi;

  /* ---- Zeilen-Normalisierung ----
   *
   * Der Server spricht {id, title, folderId, content, createdAt, updatedAt,
   * deletedAt} mit Zeitstempeln in Millisekunden. Die Sync-Logik darunter
   * rechnet mit $id und ISO-Zeitstempeln.
   *
   * Diese Anpassung liegt bewusst HIER und nicht in der Logik: planRows(),
   * die Last-Write-Entscheidung und die Konfliktbehandlung sind rein und
   * getestet. Sie auf eine andere Feldform umzubauen waere Aenderungsrisiko
   * ohne Gegenwert - die Protokollseite ist trotzdem vollstaendig neu (eigene
   * Routen, Cookie-Auth, kein Query-Dialekt, SSE statt Realtime-WS). */
  function toRow(d) {
    const row = {
      $id: d.id, name: d.name, parentId: d.parentId || null,
      title: d.title || '',
      folderId: d.folderId || null,
      createdAt: msToIso(d.createdAt),
      updatedAt: msToIso(d.updatedAt),
      deletedAt: d.deletedAt ? msToIso(d.deletedAt) : null,
    };
    if (Object.prototype.hasOwnProperty.call(d, 'content')) row.content = d.content || '';
    return row;
  }

  // Der Sync braucht den vollstaendigen Bestand, sonst laesst sich "unveraendert"
  // nicht von "lokal geloescht" unterscheiden.
  async function listRows(table) {
    if (table === 'folders') return (await api().listFolders()).map(toRow);
    return (await api().listDocs(0, 1000, true)).map(toRow);
  }
  async function upsertRow(table, rowId, data) {
    if (table === 'folders') {
      return api().putFolder({
        id: rowId,
        name: data.name || '',
        parentId: data.parentId || null,
        updatedAt: isoToMs(data.updatedAt) || Date.now(),
        deletedAt: data.deletedAt ? isoToMs(data.deletedAt) : null,
      });
    }
    return api().putDoc({
      expectedUpdatedAt: data.expectedUpdatedAt,
      id: rowId,
      title: data.title || '',
      folderId: data.folderId || null,
      content: data.content || '',
      createdAt: isoToMs(data.createdAt) || Date.now(),
      updatedAt: isoToMs(data.updatedAt) || Date.now(),
      deletedAt: data.deletedAt ? isoToMs(data.deletedAt) : null,
    });
  }
  function rowToNoteMeta(row) {
    return {
      updatedAtMs: isoToMs(row.updatedAt),
      deletedAtMs: row.deletedAt ? isoToMs(row.deletedAt) : null,
      title: row.title || '',
    };
  }

  /* ---------- Sync-Fluss ---------- */

  function getBooks(includeGuests = false) {
    const books = window.state?.books || [];
    return includeGuests ? books : books.filter(b => !b?._guestSession);
  }
  // persistNow('sync') verwirft den Speicher-Timer, ohne etwas zu melden. Eine
  // gerade wartende Bearbeitung muss darum selbst den nächsten Sync anstoßen.
  // saveTimer ist das globale `let` aus app.js.
  function persistSync() {
    const pending = typeof saveTimer !== 'undefined' && saveTimer;
    window.persistNow('sync');
    if (pending) window.dispatchEvent(new CustomEvent('federwerk:local-change'));
    return typeof window.flushLibraryBeforeSwitch === 'function'
      ? window.flushLibraryBeforeSwitch()
      : Promise.resolve();
  }
  async function afterChange(changed) {
    if (typeof window === 'undefined' || changed === false) return null;
    // Ohne erkennbare Aenderung ist der Vollneubau reine Arbeit: persistNow()
    // serialisiert das ganze Dokument und renderAll() baut Rail, Layers und
    // Thumbnails neu auf. Das passierte bei jedem 5-Sekunden-Poll.
    try { if (typeof window.persistNow === 'function') await persistSync(); }
    catch (e) { return e; }
    try {
      if (typeof window.renderAll === 'function') window.renderAll();
      else if (typeof window.renderLibrary === 'function') window.renderLibrary();
    } catch { /* Rendering ist Anzeige-Only; Speichern bleibt bestätigt. */ }
    return null;
  }
  // Sammelt {ref -> hash} für alle auflösbaren Bild-Refs eines Buchs.
  async function hashRefs(book, store, F) {
    const out = {};
    const refs = new Set();
    mapRefs(book.pages, book.cards, (val) => { if (!isAwFileRef(val)) refs.add(val); return val; });
    await Promise.all([...refs].map(async (val) => {
      try {
        let bytes = null, mime = '';
        if (val.startsWith('data:')) {
          const d = F.dataUrlToBytes(val);
          bytes = d.bytes; mime = d.mime;
        } else if (store && store.dataUrl) {
          const du = await store.dataUrl(val);
          if (!du) return;
          const d = F.dataUrlToBytes(du);
          bytes = d.bytes; mime = d.mime;
        }
        if (bytes) out[val] = { hash: await F.sha256Hex(bytes), bytes, mime };
      } catch { /* unauflösbar -> bleibt wie-is */ }
    }));
    return out;
  }
  // Lokale Bild-Refs, deren Daten auf diesem Gerät fehlen.
  function missingRefs(pages, hashed, cards) {
    const out = new Set();
    mapRefs(pages, cards, (v) => { if (v.startsWith('blob:') && !hashed[v]) out.add(v); return v; });
    return out;
  }
  // Fehlende Bilder durch das Bild an derselben Stelle (Seiten-/Bild-/Karten-ID)
  // der Vergleichsfassung ersetzen (in place). Liefert die ersetzten Stellen.
  function healRefs(pages, basePages, missing, cards, baseCards) {
    const healed = [];
    const heal = (obj, key, from) => {
      if (!missing.has(obj[key]) || typeof from !== 'string' || !from || from === obj[key]) return;
      if (from.startsWith('blob:') && missing.has(from)) return;
      healed.push({ ref: obj[key], from });
      obj[key] = from;
    };
    const eachPair = (list, baseList, fn) => {
      const base = new Map((baseList || []).filter(x => x?.id).map(x => [x.id, x]));
      for (const x of list || []) if (x?.id && base.has(x.id)) fn(x, base.get(x.id));
    };
    eachPair(pages, basePages, (p, q) => {
      heal(p, 'bg', q.bg);
      if (p.audio && q.audio && p.audio.id === q.audio.id) heal(p.audio, 'src', q.audio.src);
      eachPair(p.images, q.images, (im, from) => heal(im, 'src', from.src));
    });
    eachPair(cards, baseCards, (c, q) => {
      heal(c, 'frontImg', q.frontImg);
      heal(c, 'backImg', q.backImg);
    });
    return healed;
  }
  // Stellt sicher, dass alle Hashes auf dem Server liegen.
  async function ensureUploaded(F, hashed) {
    for (const h of Object.keys(hashed)) {
      const e = hashed[h];
      if (!e || !e.bytes) continue;
      await F.uploadEntry(e.hash, e.bytes, e.mime);
      delete e.bytes; // Speicher wieder frei
    }
  }
  // Materialisiert awfile-Refs lokal (lädt + legt Blob an). Gibt {hash -> neue blob-Ref}.
  async function materializeRefs(F, store, hashes) {
    const out = {};
    for (const h of hashes || []) {
      if (!h) continue;
      try {
        const { bytes, mime } = await F.downloadEntry(h);
        if (store && store.putBlob && typeof Blob !== 'undefined') {
          // Unveraendert einlagern, sonst passt der Hash nicht mehr zum Server.
          const ref = await store.putBlob(new Blob([bytes], { type: mime || 'application/octet-stream' }), true);
          if (ref) out[h] = ref;
        }
      } catch { /* fehlt weiter -> Aufrufer droppt Eintrag */ }
    }
    return out;
  }
  function contentToPayload(book, hashedByRef) {
    const map = {};
    for (const ref of Object.keys(hashedByRef)) map[ref] = hashedByRef[ref].hash;
    const { pages, cards } = rewriteRefs(book.pages, map, 'push', book.cards);
    return JSON.stringify(bookEnvelope({ ...book, cards }, pages));
  }
  async function payloadToEnvelope(F, store, row) {
    if (row.content === undefined && row.$id) {
      const full = await api().getDoc(row.$id);
      if (!full) return null;
      if (full.deletedAt || toRow(full).updatedAt !== row.updatedAt) throw new Error('Cloud-Version während des Abgleichs geändert.');
      row = Object.assign({}, row, toRow(full));
    }
    const env = parseEnvelope(row.content);
    if (!env.pages) return null;
    const need = new Set();
    mapRefs(env.pages, env.cards, (val) => { const h = hashFromAwRef(val); if (h) need.add(h); return val; });
    const refByHash = await materializeRefs(F, store, need);
    const { pages, cards, missing } = rewriteRefs(env.pages, refByHash, 'pull', env.cards);
    if (missing.length) throw new Error('Mindestens ein Bild konnte nicht geladen werden.');
    return { ...env, pages, cards };
  }

  // Align by stable page IDs. Missing pages represent additions or deletions.
  function conflictPages(cloud, local) {
    if ([cloud, local].some(b => !b || b.office || b.drawing || isDeckBook(b)
      || !Array.isArray(b.pages) || b.pages.some(p => !p?.id)
      || new Set(b.pages.map(p => p.id)).size !== b.pages.length)) return [];
    const index = b => new Map(b.pages.map(p => [p.id, p]));
    const a = index(cloud), b = index(local);
    return [...new Set([...a.keys(), ...b.keys()])].map(id => ({
      cloud: a.get(id), local: b.get(id),
      changed: JSON.stringify(a.get(id)) !== JSON.stringify(b.get(id))
    }));
  }

  function mergePages(rows, choices, newId) {
    const pages = [];
    rows.forEach(({cloud, local, changed}, i) => {
      const choice = changed ? choices[i] : 'cloud';
      if (choice === 'both' && cloud && local) pages.push(cloud, {...local, id:newId()});
      else if (choice === 'cloud' || choice === 'local') {
        const page = choice === 'cloud' ? cloud : local;
        if (page) pages.push(page);
      } else throw new Error('Bitte jede Änderung prüfen.');
    });
    if (!pages.length) throw new Error('Mindestens eine Seite behalten.');
    return pages;
  }

  const Sync = {
    conflictPages, mergePages,
    ROWMAP_KEY, FOLDERS_KEY,
    msToIso, isoToMs, rowIdForBook, isAwFileRef, hashFromAwRef,
    rewriteRefs, missingRefs, healRefs, folderHash,
    isDeckBook, bookEnvelope, parseEnvelope, applyEnvelopeToBook, hashableBook,
    normDeckCards, normDeckOptions, normReviewLog,
    planRows, makeConflictTitle, rowToNoteMeta,
    loadRowMap, saveRowMap,
    loadFolders, saveFolders, loadFolderMeta, saveFolderMeta,
    CONFLICTS_KEY, isConflictTitle,
    loadConflicts, saveConflicts, recordConflictCopies,
    resolveConflictCopy, clearConflictCopies, listLiveConflictCopies,

    markDeleted(id) {
      const deleted = lsGet(DELETIONS_KEY, {});
      deleted[id] = Date.now();
      lsSet(DELETIONS_KEY, deleted);
    },
    async syncNow(progress) {
      if (typeof window !== 'undefined') await window.federwerkReady;
      if (typeof window.flushLibraryBeforeSwitch === 'function') await window.flushLibraryBeforeSwitch();
      const F = filesApi();
      const cfg = F.loadConfig();
      const say = typeof progress === 'function' ? progress : () => {};
      const me = await F.session();
      if (!me) throw new Error('Bitte zuerst in den Server-Einstellungen einloggen.');
      const userId = me.id;
      const owner = JSON.stringify([cfg.base || window.location.origin, userId]);
      if (lsGet(OWNER_KEY, owner) !== owner) {
        throw new Error('Diese lokale Bibliothek ist mit einem anderen Konto oder Server verknüpft. Bitte das ursprüngliche Konto oder ein separates Browserprofil verwenden.');
      }
      lsSet(OWNER_KEY, owner);
      const store = window.GrimoireStore || null;
      // Plan against a filtered view, but commit insertions/deletions to the
      // actual library array as well. A guest copy is never a sync candidate.
      const allBooks = getBooks(true);
      const books = allBooks.filter(b => !b?._guestSession);
      const byId = {};
      for (const b of books) byId[b.id] = b;
      let map = loadRowMap();
      const summary = { pushed: 0, pulled: 0, downloaded: 0, conflicts: [], conflictCopies: [], deleted: 0, missingImages: [], errors: [] };

      // --- Vollständigen Remote-Bestand holen ---
      // Eine reine Delta-Abfrage kann nicht zwischen „unverändert“ und
      // „lokal gelöscht“ unterscheiden. Der vollständige, paginierte Bestand
      // ist nötig, damit Löschungen als Tombstones synchronisiert werden.
      say('Frage Cloud-Stand ab …');
      const rows = await listRows('notes');
      const remote = {};
      for (const r of rows) {
        const bid = books.find(b => b && b.cloudRowId === r.$id)?.id
          || Object.keys(map).find(k => (map[k] || {}).rowId === r.$id) || r.$id;
        remote[bid] = Object.assign(rowToNoteMeta(r), { row: r });
      }
      const local = {};
      for (const b of books) {
        local[b.id] = { hash: '', updatedAtMs: b.updatedAt || 0 };
      }
      const contentHashOf = async (b) => {
        const hashed = await hashRefs(b, store, F);
        const rmap = {};
        for (const ref of Object.keys(hashed)) rmap[ref] = hashed[ref].hash;
        const { pages, cards } = rewriteRefs(b.pages, rmap, 'push', b.cards);
        return F.sha256Hex(new TextEncoder().encode(JSON.stringify(hashableBook({ ...b, pages, cards }))));
      };
      // Content-Hash aller lokalen Bücher (Buchzahl klein, Hash schnell).
      for (const b of books) {
        try { local[b.id].hash = await contentHashOf(b); }
        catch (e) { summary.errors.push('hash ' + b.id + ': ' + e.message); return summary; }
      }
      // Merkt, welcher lokale Stand auf dem Server liegt (js/p2p-sync.js).
      for (const b of books) if (map[b.id] && map[b.id].hash === local[b.id].hash) map[b.id].syncedLocalMs = local[b.id].updatedAtMs;
      const plan = planRows(local, remote, map);
      const deleted = lsGet(DELETIONS_KEY, {});
      // A missing IndexedDB entry is not evidence that the user deleted it.
      for (const item of plan.pushDelete) if (!deleted[item.id]) plan.download.push(item);
      plan.pushDelete = plan.pushDelete.filter(item => deleted[item.id]);
      // The server retains deletion markers. Absence alone is never a delete.
      plan.localDelete = plan.localDelete.filter(({id}) => remote[id]?.deletedAtMs);
      const touchMeta = (id, patch) => { map[id] = Object.assign({}, map[id], patch); };

      const checkCurrent = id => {
        if (!getBooks(true).includes(byId[id]) || (byId[id].updatedAt || 0) !== local[id].updatedAtMs)
          throw new Error('Während des Abgleichs geändert.');
      };

      // --- Adopt: beidseitig ohne Meta -> Inhalt vergleichen ---
      for (const { id } of plan.adopt) {
        const r = remote[id].row;
        try {
          const env = await payloadToEnvelope(F, store, r);
          const rh = env ? await contentHashOf({...env, title:r.title, folderId:r.folderId}) : 'unlesbar';
          if (rh === local[id].hash) {
            touchMeta(id, { rowId: r.$id, hash: rh, remoteUpdatedAtMs: remote[id].updatedAtMs });
          } else {
            plan.conflict.push({ id });
          }
        } catch (e) { summary.errors.push('adopt ' + id + ': ' + e.message); }
      }
      // Sofort neu laden: Sonst tippt der Nutzer bis zum Ende des Abgleichs im alten Stand.
      const officeOpen = id => window.state?.openOfficeId === id && document.getElementById('viewOffice')?.classList.contains('active');
      // --- Pull ---
      for (const { id } of plan.pull) {
        const r = remote[id].row;
        try {
          const env = await payloadToEnvelope(F, store, r);
          if (!env) throw new Error('Inhalt unlesbar');
          const b = byId[id];
          checkCurrent(id);
          if (b.conflictSource && !env.conflictSource) resolveConflictCopy(id);
          b.title = r.title || b.title;
          b.folderId = r.folderId || null;
          b.pages = env.pages;
          applyEnvelopeToBook(b, env);
          b.updatedAt = remote[id].updatedAtMs;
          if (store && store.extractBook) await store.extractBook(b).catch(() => {});
          touchMeta(id, { rowId: r.$id, hash: await contentHashOf(b), remoteUpdatedAtMs: remote[id].updatedAtMs });
          summary.pulled++;
          if (officeOpen(id)) window.FederwerkOfficeWriter.openBook(id);
        } catch (e) { summary.errors.push('pull ' + id + ': ' + e.message); }
      }
      // --- Konflikt: Remote gewinnt, lokal als Kopie ---
      for (const { id } of plan.conflict) {
        const r = remote[id].row;
        try {
          const env = await payloadToEnvelope(F, store, r);
          if (!env) throw new Error('Inhalt unlesbar');
          const b = byId[id];
          // A lost acknowledgement can make both revisions look newer.
          const remoteHash = await contentHashOf({...env, title:r.title, folderId:r.folderId});
          checkCurrent(id);
          if (remoteHash === local[id].hash) {
            touchMeta(id, {rowId:r.$id, hash:remoteHash, remoteUpdatedAtMs:remote[id].updatedAtMs});
            continue;
          }
          const copy = JSON.parse(JSON.stringify(b));
          // Images missing only on this device are not an edit.
          const both = { pages: [...copy.pages, ...env.pages], cards: [...(copy.cards || []), ...env.cards] };
          const missing = missingRefs(both.pages, await hashRefs(both, store, F), both.cards);
          if (healRefs(copy.pages, env.pages, missing, copy.cards, env.cards).length) {
            const healedHash = await contentHashOf(copy);
            checkCurrent(id);
            if (healedHash === remoteHash) {
              b.pages = env.pages;
              applyEnvelopeToBook(b, env);
              b.updatedAt = remote[id].updatedAtMs;
              touchMeta(id, {rowId:r.$id, hash:remoteHash, remoteUpdatedAtMs:remote[id].updatedAtMs});
              summary.pulled++;
              continue;
            }
          }
          copy.id = 'k' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
          delete copy.cloudRowId;
          copy.conflictSource = r.$id;
          copy.title = makeConflictTitle(b.title, Date.now());
          allBooks.unshift(copy);
          books.unshift(copy);
          byId[copy.id] = copy;
          // Registry fürs Konflikt-Badge (aktive Nutzerwarnung statt stiller Kopie).
          try { recordConflictCopies([{ id: copy.id, title: copy.title, at: Date.now(), sourceId: id }]); } catch { /* Anzeige-Only */ }
          plan.push.push({ id: copy.id, reason: 'conflict-copy' });
          if (b.conflictSource && !env.conflictSource) resolveConflictCopy(id);
          b.title = r.title || b.title;
          b.folderId = r.folderId || null;
          b.pages = env.pages;
          applyEnvelopeToBook(b, env);
          b.updatedAt = remote[id].updatedAtMs;
          if (store && store.extractBook) await store.extractBook(b).catch(() => {});
          touchMeta(id, { rowId: r.$id, remoteUpdatedAtMs: remote[id].updatedAtMs });
          try { touchMeta(id, { hash: await contentHashOf(b) }); } catch { /* ignore */ }
          summary.conflicts.push(b.title);
          summary.conflictCopies.push({ id: copy.id, title: copy.title });
          if (officeOpen(id)) window.FederwerkOfficeWriter.openBook(id);
        } catch (e) { summary.errors.push('konflikt ' + id + ': ' + e.message); }
      }
      // --- Download (nur remote vorhanden) ---
      const downloadedIds = new Set();
      for (const { id } of plan.download) {
        const r = remote[id].row;
        try {
          const env = await payloadToEnvelope(F, store, r);
          if (!env) throw new Error('Inhalt unlesbar');
          const nb = {
            id: r.$id && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,35}$/.test(r.$id) ? r.$id : rowIdForBook(id),
            title: r.title || 'Importiert', paper: 'grid', updatedAt: remote[id].updatedAtMs,
            folderId: r.folderId || null, pages: env.pages,
            cloudRowId: r.$id,
          };
          applyEnvelopeToBook(nb, env);
          if (store && store.extractBook) await store.extractBook(nb).catch(() => {});
          allBooks.unshift(nb);
          books.unshift(nb);
          byId[nb.id] = nb;
          try {
            touchMeta(nb.id, { rowId: r.$id, hash: await contentHashOf(nb), remoteUpdatedAtMs: remote[id].updatedAtMs });
          } catch { touchMeta(nb.id, { rowId: r.$id, remoteUpdatedAtMs: remote[id].updatedAtMs }); }
          downloadedIds.add(id);
          summary.downloaded++;
        } catch (e) { summary.errors.push('download ' + id + ': ' + e.message); }
      }
      // --- Push (neu / geändert / revived) ---
      for (const { id, reason } of plan.push) {
        const b = byId[id];
        if (!b) continue;
        say(`Lade hoch (${reason}) …`);
        try {
          const rowId = (byId[id] && byId[id].cloudRowId) || (map[id] && map[id].rowId) || rowIdForBook(id);
          if (local[id]) checkCurrent(id);
          const outgoing = JSON.parse(JSON.stringify(b));
          const hashed = await hashRefs(outgoing, store, F);
          await ensureUploaded(F, hashed);
          const sentHash = await contentHashOf(outgoing);
          // A missing local image must never replace the uploaded one.
          const missing = missingRefs(outgoing.pages, hashed, outgoing.cards);
          let healed = [];
          if (missing.size) {
            const base = remote[id] && !remote[id].deletedAtMs ? await api().getDoc(rowId) : null;
            if (base) {
              if (base.updatedAt !== remote[id].updatedAtMs) throw new Error('Cloud-Version während des Abgleichs geändert.');
              const uploaded = parseEnvelope(base.content);
              mapRefs(uploaded.pages, uploaded.cards, v => isAwFileRef(v) ? v : null);
              healed = healRefs(outgoing.pages, uploaded.pages, missing, outgoing.cards, uploaded.cards);
            }
          }
          const nowIso = msToIso(Date.now());
          const m = map[id] || {};
          const data = {
            title: outgoing.title || '',
            expectedUpdatedAt: remote[id]?.updatedAtMs || 0,
            content: contentToPayload(outgoing, hashed),
            folderId: outgoing.folderId || null,
            createdAt: m.createdAtMs ? msToIso(m.createdAtMs) : nowIso,
            updatedAt: nowIso,
            deletedAt: null,
          };
          const saved = await upsertRow('notes', rowId, data);
          if (saved.content !== data.content || saved.deletedAt || saved.title !== data.title) {
            throw new Error('Der Server hat bereits eine neuere Version.');
          }
          b.cloudRowId = rowId;
          touchMeta(id, {
            rowId, hash: sentHash,
            remoteUpdatedAtMs: saved.updatedAt,
            createdAtMs: m.createdAtMs || Date.now(),
          });
          summary.pushed++;
          if (healed.length) {
            // Show the cloud image here as well, unless the local one reappeared.
            const refs = await materializeRefs(F, store, [...new Set(healed.map(h => hashFromAwRef(h.from)))]);
            if (healed.every(h => refs[hashFromAwRef(h.from)])) {
              const { pages, cards } = rewriteRefs(outgoing.pages, refs, 'pull', outgoing.cards);
              const stillMissing = missingRefs(b.pages, await hashRefs(b, store, F), b.cards);
              healRefs(b.pages, pages, stillMissing, b.cards, cards);
              touchMeta(id, { hash: await contentHashOf({ ...outgoing, pages, cards }) });
            }
          }
          const lost = missingRefs(outgoing.pages, hashed, outgoing.cards).size;
          if (lost) summary.missingImages.push({ id, title: outgoing.title || 'Unbenannt', count: lost });
        } catch (e) { summary.errors.push('push ' + id + ': ' + e.message); }
      }
      // Keep remote backups until all replacement uploads have succeeded.
      if (summary.errors.length) plan.pushDelete = [];
      // --- Push-Delete (lokal gelöscht -> Tombstone) ---
      for (const { id } of plan.pushDelete) {
        try {
          const rowId = (map[id] && map[id].rowId) || rowIdForBook(id);
          const nowIso = msToIso(Date.now());
          const m = map[id] || {};
          const saved = await upsertRow('notes', rowId, {
            expectedUpdatedAt: remote[id].updatedAtMs,
            title: '(gelöscht)', content: '', folderId: null,
            createdAt: m.createdAtMs ? msToIso(m.createdAtMs) : nowIso,
            updatedAt: nowIso, deletedAt: nowIso,
          });
          if (!saved?.deletedAt) throw new Error('Der Server hat die Löschung nicht bestätigt.');
          touchMeta(id, { rowId, remoteUpdatedAtMs: saved.updatedAt });
          summary.deleted++;
        } catch (e) { summary.errors.push('tombstone ' + id + ': ' + e.message); }
      }
      // --- Lokal löschen (remote gelöscht) ---
      for (const { id } of plan.localDelete) {
        try { checkCurrent(id); }
        catch (e) { summary.errors.push('delete ' + id + ': ' + e.message); continue; }
        const ix = books.findIndex(b => b.id === id);
        if (ix >= 0) {
          const originalIx = allBooks.indexOf(books[ix]);
          if (originalIx >= 0) allBooks.splice(originalIx, 1);
          books.splice(ix, 1);
        }
        delete map[id];
        summary.deleted++;
      }
      for (const { id } of plan.metaDrop) delete map[id];

      // --- Ordner-Spiegel ---
      try { await Sync.syncFolders(); }
      catch (e) { summary.errors.push('folders: ' + e.message); }

      saveRowMap(map);
      const pendingDeletes = lsGet(DELETIONS_KEY, {});
      for (const id of Object.keys(deleted)) {
        if (deleted[id] === pendingDeletes[id] && (!remote[id] || remote[id].deletedAtMs || local[id] || downloadedIds.has(id))) delete pendingDeletes[id];
      }
      lsSet(DELETIONS_KEY, pendingDeletes);
      // Leerer Plan = Remote ist identisch zu lokal. Nichts zu uebernehmen,
      // nichts neu zu rendern. (Feldnamen aus planRows(), s. Return oben.)
      const idle = plan.push.length === 0 && plan.pull.length === 0
        && plan.adopt.length === 0 && plan.conflict.length === 0
        && plan.pushDelete.length === 0 && plan.localDelete.length === 0
        && plan.download.length === 0 && summary.downloaded === 0;
      const localSaveError = await afterChange(!idle);
      if (localSaveError) summary.errors.push('lokal speichern: ' + localSaveError.message);
      const active = window.state?.openOfficeId;
      if (active && officeOpen(active) && !books.some(b => b.id === active)) window.FederwerkOfficeWriter.closeOffice();
      return summary;
    },

    async syncFolders() {
      const mirror = loadFolders();
      const initialMirror = JSON.stringify(mirror);
      const fmeta = loadFolderMeta();
      const localChanged = new Set();

      // Lokale Ordner aus state.folders (neue Bibliotheks-UI) in den Mirror übernehmen,
      // damit sie hochgesynct werden – state ist führend für Namen.
      try {
        if (typeof window !== 'undefined' && window.state && Array.isArray(window.state.folders)) {
          for (const f of window.state.folders) {
            if (!f || !f.id || !f.name) continue;

            const cur = mirror[f.id];
            const nu = { name: f.name, parentId: f.parentId || null, updatedAtMs: Number(f.updatedAt) || Date.now() };
            const m = fmeta[f.id];
            if (!m || folderHash(nu) !== m.hash) {
              mirror[f.id] = nu;
              localChanged.add(f.id);
            }
          }
        }
      } catch { /* Mirror bleibt */ }
      const rows = await listRows('folders');
      const remote = {};
      for (const r of rows) {
        // Lokale Ordner-IDs sind die fachliche ID; der Server verwendet daraus
        // abgeleitete Row-IDs. So bleiben auch ältere/ungültige IDs zuordenbar.
        const localId = Object.keys(mirror).find(fid =>
          (fmeta[fid] && fmeta[fid].rowId === r.$id) || rowIdForBook(fid) === r.$id
        ) || r.$id;
        if (r.deletedAt) {
          if (!localChanged.has(localId)) { delete mirror[localId]; delete fmeta[localId]; }
          continue;
        }
        remote[localId] = r;
      }
      // Missing from state is ambiguous (for example during import/restore).
      // Only an explicit tombstone may delete a remote folder.
      // Pull: remote neuer/ unbekannt
      for (const rid of Object.keys(remote)) {
        const r = remote[rid];
        const rms = isoToMs(r.updatedAt);
        const m = fmeta[rid];
        const cur = mirror[rid];
        if (cur && cur.deleted) continue;
        if (localChanged.has(rid)) continue;
        if (!m || rms > (m.remoteUpdatedAtMs || 0)) {
          if (r.name == null) continue;
          // beidseitig geändert -> remote gewinnt (Ordner sind billig)
          mirror[rid] = { name: r.name || '', parentId: r.parentId || null, updatedAtMs: rms };
          fmeta[rid] = { hash: folderHash(mirror[rid]), remoteUpdatedAtMs: rms, rowId: r.$id };
        }
      }
      // Push: lokal neu/geändert (Bücher-Referenzen einsammeln)

      for (const fid of Object.keys(mirror)) {
        const cur = mirror[fid];
        const m = fmeta[fid] || {};
        if (cur.deleted) {
          const rowId = m.rowId || rowIdForBook(fid);
          if (remote[fid] || rows.some(r => r.$id === rowId)) await api().deleteFolder(rowId);
          // Delete the tombstone only after the remote absence was confirmed.
          delete mirror[fid]; delete fmeta[fid];
          continue;
        }
        const h = folderHash(cur);
        if (m.hash !== h) {
          const nowIso = msToIso(Date.now());
          await upsertRow('folders', rowIdForBook(fid), {
            name: cur.name || '', parentId: cur.parentId || null,
          });
          fmeta[fid] = { hash: h, remoteUpdatedAtMs: isoToMs(nowIso), rowId: rowIdForBook(fid) };
        }
      }

      if (initialMirror !== JSON.stringify(loadFolders())) throw new Error('Ordner während der Übertragung geändert. Bitte erneut synchronisieren.');
      saveFolders(mirror); saveFolderMeta(fmeta);
      // Mirror zurück in state.folders spiegeln + UI aktualisieren
      const F = window.GrimoireFolders;
      if (F) {
        const next = F.fromMirror(mirror);
        if (JSON.stringify(next) === JSON.stringify(window.state.folders)) return;
        window.state.folders = next;
        await persistSync();
      }
    },

    /* ---------- Realtime: SSE statt WebSocket ---------- */
    _rt: { es: null, onChange: null, connected: false },
    startRealtime(onChange) {
      Sync.stopRealtime();
      const st = Sync._rt;
      st.onChange = typeof onChange === 'function' ? onChange : null;

      // Der Kanal traegt keine Daten, nur "da ist etwas neu". Was sich geaendert
      // hat, holt der regulaere Pull - damit ist eine Fehlmeldung im Kanal
      // harmlos und ein Datenleck ueber den Kanal ausgeschlossen.
      const fire = () => {
        emitStatus({ state: 'changed' });
        clearTimeout(st.deb);
        st.deb = setTimeout(() => { try { st.onChange && st.onChange(); } catch { /* manueller Sync bleibt moeglich */ } }, 650);
      };
      st.fire = fire;

      const handle = api().subscribe(['docs', 'folders'], null, fire);
      st.es = handle.es;

      function connection(connected) {
        if (st.es !== handle.es) return;
        st.connected = connected;
        emitStatus({ state: 'realtime', connected, enabled: true });
        if (connected) st.onChange?.();
      }
      st.es.addEventListener('open', () => connection(true));
      st.es.addEventListener('error', () => connection(false));
      return true;
    },
    stopRealtime() {
      const st = Sync._rt;
      clearTimeout(st.deb);

      st.fire = null;
      st.onChange = null;
      try { if (st.es) st.es.close(); } catch { /* ignore */ }
      st.es = null; st.connected = false;
      emitStatus({ state: 'realtime', connected: false, enabled: false });
    },
    rtStatus() { return Sync._rt.connected ? 'verbunden' : 'aus'; },
  };

  /* ---------- UI-Glue (nur Browser) ---------- */
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    const UI = {
      _errors: [],
      _el(id) { try { return document.getElementById(id); } catch { return null; } },
      _say(t) { const el = UI._el('awDbStatus'); if (el) el.textContent = t; },
      _log(message) {
        UI._errors.push(new Date().toLocaleTimeString('de-DE') + ' ' + message);
        if (UI._errors.length > 50) UI._errors.shift();
        const el = UI._el('awDiagnosticsLog');
        if (el) el.textContent = UI._errors.join('\n');
      },
      async syncNow(automatic = false) {
        if (UI.running) { UI.queued = true; return; }
        if (automatic && (!Sync._rt.connected || !navigator.onLine)) return;
        UI.running = true;
        const epoch = UI.epoch;
        emitStatus({ state: 'pending' });
        UI._say('☁ Notizen werden synchronisiert …');
        try {
          const r = await Sync.syncNow(s => UI._say('☁ ' + s));
          if (epoch !== UI.epoch) return;
          let s = `☁ Notizen fertig: ⬆${r.pushed} ⬇${r.pulled + r.downloaded}`;
          if (r.conflicts.length) s += ` | ⚠ Konflikt: ${r.conflicts.join(', ')} (als Kopie behalten – siehe Badge in der Bibliothek)`;
          if (r.deleted) s += ` | 🗑 ${r.deleted} gelöscht`;
          if (r.errors.length) s += ` | ⚠ ${r.errors.length} Fehler`;
          if (r.missingImages.length) s += ` | ⚠ Bilder fehlen in ${r.missingImages.length} Datei(en)`;
          for (const m of r.missingImages) UI._log(`„${m.title}“: ${m.count} Bild(er) fehlen auf diesem Gerät und in der Cloud.`);
          for (const e of r.errors) UI._log(e);
          UI._say(s);
          emitStatus({ state: r.errors.length ? 'error' : 'success', error: r.errors[0], result: r, at: Date.now() });
          try { if (typeof window !== 'undefined' && typeof window.renderConflictBanner === 'function') window.renderConflictBanner(); } catch { /* Anzeige-Only */ }
          try { if (typeof window !== 'undefined' && typeof window.renderLibrary === 'function') window.renderLibrary(); } catch { /* Anzeige-Only */ }
          const fw = window.FederwerkFilesUI;
          if (fw && fw.refresh) fw.refresh(false);
        } catch (e) {
          if (epoch !== UI.epoch) return;
          emitStatus({ state: 'error', error: e && e.message ? e.message : String(e), at: Date.now() });
          UI._log('Sync: ' + (e && e.message ? e.message : e));
          UI._say('☁ Sync fehlgeschlagen: ' + e.message);
          if (!automatic && typeof alert !== 'undefined') alert('Notizen-Sync fehlgeschlagen:\n' + e.message);
        } finally {
          UI.running = false;
          if (UI.queued) { UI.queued = false; UI.syncNow(true); }
        }
      },
      toggleRealtime(on) {
        try {
          const F = window.FederwerkFiles;
          if (F) F.saveConfig({ realtime: !!on });
          UI.boot();
          UI._say(on ? '☁ Live-Kanal verbindet …' : '☁ Realtime aus – nur manueller Sync.');
          if (on) emitStatus({ state: 'realtime', connected: false, enabled: true });
        } catch (e) { UI._say('☁ Realtime-Fehler: ' + e.message); }
      },
      openDiagnostics() {
        const el = UI._el('awDiagnosticsOverlay');
        if (el) el.classList.add('active');
        UI.runDiagnostics();
      },
      closeDiagnostics() {
        const el = UI._el('awDiagnosticsOverlay');
        if (el) el.classList.remove('active');
      },
      clearDiagnostics() {
        UI._errors = [];
        const el = UI._el('awDiagnosticsLog');
        if (el) el.textContent = '';
        const summary = UI._el('awDiagnosticsSummary');
        if (summary) summary.textContent = 'Protokoll gelöscht.';
      },
      async runDiagnostics() {
        const summary = UI._el('awDiagnosticsSummary');
        const lines = [
          `Server: ${api().cfg().base || location.origin}`,
          `Realtime: ${Sync.rtStatus()}`,
          `Lokale Bücher: ${getBooks().length}`,
        ];
        try {
          const health = await api().health();
          lines.push(`Server antwortet: ${health.version || '?'} (Hash-Prüfung ${health.filesVerified ? 'an' : 'aus'})`);
          const me = await api().session();
          lines.push(me ? `Session: OK (${me.email || me.id})` : 'Session: FEHLT – zuerst einloggen');
          if (me) {
            const docs = await api().listDocs(0, 1000, true);
            const folders = await api().listFolders();
            const files = await api().listFiles();
            lines.push(`Dokumente: ${docs.length}, Ordner: ${folders.length}, Dateien: ${files.length}`);
          }
          lines.push('Hinweis: Der Live-Kanal meldet nur „da ist etwas neu“. Der Abruf läuft dann regulär über den Pull.');
        } catch (e) {
          lines.push('FEHLER: ' + (e && e.message ? e.message : String(e)));
          UI._log('Diagnose: ' + (e && e.message ? e.message : String(e)));
        }
        if (summary) summary.textContent = lines.join('\n');
        const log = UI._el('awDiagnosticsLog');
        if (log) log.textContent = UI._errors.join('\n');
      },
      epoch: 0,
      async boot() {
        const epoch = ++UI.epoch;
        Sync.stopRealtime();
        if (!navigator.onLine || !window.FederwerkFiles?.loadConfig().realtime) return;
        try {
          const user = await api().session();
          if (!user || epoch !== UI.epoch) return;
          Sync.startRealtime(() => UI.syncNow(true));
        } catch (e) { UI._log(e.message); }
      },
    };
    window.addEventListener('federwerk:local-change', () => Sync._rt.fire?.());
    window.addEventListener('federwerk:account-change', UI.boot);
    window.addEventListener('online', UI.boot);
    window.addEventListener('offline', UI.boot);
    window.FederwerkSyncUI = UI;
    document.addEventListener('DOMContentLoaded', () => UI.boot());
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = Sync;
  else if (typeof window !== 'undefined') window.FederwerkSync = Sync;
})();
