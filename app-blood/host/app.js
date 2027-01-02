/* Federwerk – Handschrift-Notizbuch im Papier-Stil. LocalStorage, kein Server. */
/* Seitenformat: Default A4 (210:297), Canvas 1000×1414 – jede Seite darf per
 * page.size = { w, h } ein eigenes Format tragen (Quer/Quadrat/Bildformat). */
const LS_KEY = 'grimoire-dnd-v1';
const CANVAS_W = 1000, CANVAS_H = 1414;
/* Strich-Renderer: sitzt in js/inkdraw.js, weil die Praesentations-Seite
 * (present.html) dieselbe Tinte ohne die ganze App zeichnen soll – ein Renderer,
 * eine Wahrheit. Hier nur noch die Weiterleitung fuer die fuenf Aufrufer in
 * dieser Datei (Vorschau, Buehne, Overlay-Vorschau, Rail, PNG-Export). */
const drawStroke = FederwerkInk.drawStroke;

/* Effektive Seitenmaße (immer gültig): `page.size` gewinnt (eigene Formate
 * wie Bild/PDF/Quer/Quadrat), sonst Buch-Papiervorlage, sonst A4-Default. */
function pageDimsOf(page, paperId) { return FederwerkPaper.effectiveDims(page, paperId); }
/* Maße der Seite in Pane idx (inkl. Buch-Vorlagen-Fallback). */
function paneDims(idx) { return pageDimsOf(panePage(idx), paneBook(idx)?.paper); }
/* Overlay einer Pane-Seite vollständig löschen (maße der aktuellen Seite). */
function clearOverlayFor(idx) {
  try {
    const oc = overlayEl(idx); if (!oc) return;
    const d = paneDims(idx);
    oc.getContext('2d').clearRect(0, 0, d.w, d.h);
  } catch { /* ignore */ }
}
/* Natürliche Bildmaße einer dataURL (für Bild-/PDF-Seitenformate). */
function naturalSizeOfDataUrl(url) {
  return new Promise(resolve => {
    try {
      const img = new Image();
      img.onload = () => resolve({ w: img.naturalWidth || 0, h: img.naturalHeight || 0 });
      img.onerror = () => resolve(null);
      img.src = url;
    } catch { resolve(null); }
  });
}

let state = { books: [], folders: [], openBookId: null, openPageId: null };
// Cloud-Sync (js/appwrite-files.js, js/appwrite-sync.js) liest window.state.
// Top-level `let` landet bei klassischen <script>s NICHT auf window – daher
// als Getter/Setter spiegeln (überlebt auch Reassignments wie `state = p`).
try {
  if (typeof window !== 'undefined' && !Object.getOwnPropertyDescriptor(window, 'state')) {
    Object.defineProperty(window, 'state', {
      configurable: true,
      enumerable: true,
      get() { return state; },
      set(v) { state = v; },
    });
  }
} catch { /* ignore */ }
let activeFolderId = 'all';
let libraryMode = 'home';
function setActiveFolderId(id) { activeFolderId = id || 'all'; }
function libraryPage(mode, query = '') {
  if ($('viewOffice').classList.contains('active')) FederwerkOfficeWriter.closeOffice();
  libraryMode = mode;
  setActiveFolderId('all');
  conflictsOnly = false;
  $('librarySearch').value = query;
  $('officeSearch').value = '';
  showLibrary();
  $('viewLibrary').scrollTop = 0;
}
// Konflikt-Filter (UI-only): zeigt nur Konflikt-Kopien (Badge → „Anzeigen").
let conflictsOnly = false;
function liveConflictCopies() {
  try {
    if (typeof FederwerkSync !== 'undefined' && FederwerkSync.listLiveConflictCopies) {
      return FederwerkSync.listLiveConflictCopies(state.books);
    }
  } catch { /* Fallback unten */ }
  return (state.books || []).filter(b => b && /\(Konflikt /.test(b.title || ''));
}
function renderConflictBanner() {
  try {
    if (typeof document === 'undefined') return;
    const count = liveConflictCopies().length;
    if (!count) conflictsOnly = false;
    FederwerkAppConflicts.banner(count, conflictsOnly, { filter: () => toggleConflictsOnly(), review: () => showConflictResolver() });
  } catch { /* Anzeige-Only */ }
}
function toggleConflictsOnly(ev) {
  if (ev) { try { ev.stopPropagation(); } catch { /* ignore */ } }
  conflictsOnly = !conflictsOnly;
  renderLibrary();
}
function showConflictResolver(selected) {
  const copies = liveConflictCopies();
  const copy = copies.includes(selected) ? selected : copies[0];
  if (!copy) return renderLibrary();
  const sync = window.FederwerkSync;
  const entry = sync.loadConflicts().find(e => e.id === copy.id);
  const source = state.books.find(b => b !== copy && !b._guestSession &&
    (copy.conflictSource ? (b.cloudRowId || b.id) === copy.conflictSource : b.id === entry?.sourceId));
  const snapshot = () => JSON.stringify([copy, source].map(b => b && sync.hashableBook(b)));
  const before = snapshot();
  FederwerkAppConflicts.review({ copies, copy, source, rows: sync.conflictPages(source, copy), sync, uid }, {
    running: () => !!window.FederwerkSyncUI?.running,
    stale: () => !state.books.includes(copy) || (!!source && !state.books.includes(source)) || before !== snapshot(),
    switchTo: i => showConflictResolver(copies[i]),
    paint: paintThumbCanvas,
    apply(mode, title, pages) {
      if (mode === 'keep') {
        copy.title = title + ' (Kopie)';
        delete copy.conflictSource;
        copy.updatedAt = Date.now();
        sync.resolveConflictCopy(copy.id);
        persistNow();
        renderLibrary();
        return;
      }
      if (mode === 'merge') { source.pages = pages; source.updatedAt = Date.now(); }
      if (mode === 'local') {
        const replacement = {...copy, id:source.id, cloudRowId:source.cloudRowId, title};
        delete replacement.conflictSource;
        state.books[state.books.indexOf(source)] = replacement;
        replacement.updatedAt = Date.now();
      }
      removeLibraryBook(copy);
    },
  });
}

let tool = 'pen', penColor = '#292738', penSize = 3;
// SPEC-25: Radierer-Modi + "Nur Highlighter" (persistiert, localStorage grimoireEraserMode)
let eraserMode = 'standard', eraserHighlighterOnly = false;
try {
  ({ mode: eraserMode, highlighterOnly: eraserHighlighterOnly } = GrimoireErase.loadEraserSettings(localStorage));
} catch { /* Speicher gesperrt */ }
function saveEraserPrefs() {
  try { GrimoireErase.saveEraserSettings({ mode: eraserMode, highlighterOnly: eraserHighlighterOnly }, localStorage); }
  catch { /* Speicher gesperrt */ }
}
function setEraserMode(v) { eraserMode = (v === 'precision' || v === 'stroke') ? v : 'standard'; saveEraserPrefs(); syncToolbar(); }
function setEraserHighlighterOnly(v) { eraserHighlighterOnly = !!v; saveEraserPrefs(); syncToolbar(); }
/* ---------- Eingabe: Apple Pencil vs. Finger ----------
 * Apple Pencil schreibt immer. Finger und Maus scrollen standardmäßig; der
 * eine Schreib-Button schaltet Finger-Eingabe zum Zeichnen frei.
 * Palm-Rejection: Touch kurz nach Pen-Kontakt wird ignoriert. */
let inputPrefs = GrimoirePencil.getInputPrefs();
const palmGuard = GrimoirePencil.createPalmGuard(1200);
function saveInputPrefs() { inputPrefs = GrimoirePencil.setInputPrefs(inputPrefs); }
function setFingerDraw(v) {
  inputPrefs.fingerDraw = !!v;
  saveInputPrefs(); syncToolbar(); applyStageTouchAction();
}
function applyStageTouchAction() {
  // Continuous Scroll: der Scroller (.stage-scroll) darf immer nativ pan-y.
  // "Finger zeichnen" sperrt das Panning auf der Seite, damit der Finger
  // Tinte malt statt zu scrollen; der Laser sperrt es immer (Zeigen statt
  // Scrollen, speichert nichts). Gilt fuer JEDE gemountete Seite, nicht nur
  // die aktive – sonst bricht auf Nachbarseiten das Scrollen weg.
  try {
    [0, 1].forEach(i => {
      flowOf(i).mounted.forEach(el => applyTouchActionToStage(el));
    });
  } catch { /* ignore */ }
}
/* Cursor passend zum Werkzeug. Gilt fuer jede gemountete Seite – im
 * Continuous-Scroll-Modus ist der Zeiger auch auf Nachbarseiten, die sonst
 * mit dem Standardpfeil statt mit dem Werkzeug-Cursor da stuenden. */
function stageCursorFor(t) {
  if (t === 'laser') return 'none';
  if (t === 'text') return 'text';
  if (t === 'move') return 'move';
  return 'crosshair';
}
/* Zustand einer einzelnen Buehne setzen. Wird auch direkt beim Mounten
 * aufgerufen, damit eine neu eingeblendete Seite sofort richtig reagiert. */
function applyTouchActionToStage(el) {
  if (!el) return;
  const on = tool === 'laser';
  // Pinch-Zoom bleibt erlaubt, solange der Finger nicht zeichnet: auf dem
  // iPad ist die Seite der einzige Ort, an dem man die Seite vergroessern
  // kann – "none" sperrte Scrollen UND Zoom komplett. Mit aktiven
  // Schreibwerkzeugen zeichnet der Finger weiterhin (fingerDraw), dann bleibt
  // die Geste gesperrt.
  el.style.touchAction = (on || inputPrefs.fingerDraw) ? 'none' : 'pan-x pan-y pinch-zoom';
  el.classList.toggle('finger-ink', !!inputPrefs.fingerDraw);
  el.classList.toggle('tool-laser', on);
  el.style.cursor = on ? 'none' : stageCursorFor(tool);
}

let undoStack = [], redoStack = [];
let drawing = null, selectedBox = null, selectedImg = null;
let selectedStrokeIds = [], selectedStrokePageId = null;
let saveTimer = null, lastLibraryWrite;
// Der letzte Schreibversuch ist gescheitert: was im Speicher steht, ist noch nicht gesichert.
let libraryWriteFailed = false;
async function flushLibraryBeforeSwitch() {
  await window.federwerkReady;
  // A passive tab must not overwrite edits saved by the active tab on logout.
  if (librarySaver.pending(!!saveTimer || libraryWriteFailed, contentRevision())) persistNow('sync');
  await lastLibraryWrite;
  if (libraryWriteFailed) throw new Error('Lokaler Zustand konnte nicht gespeichert werden. Synchronisierung wurde abgebrochen.');
}
// SPEC-25: Scribble-Trail (Radierer) für Scribble-Erase
let eraseTrail = null;

/* ---------- Split-Screen: 2 Dokumente in einem Fenster ---------- */
// Aktiver Pane besitzt die globalen undo/selected/drawing-Stapel; beim Wechsel
// werden sie in paneUI geparkt (sequentielles Editieren, kein Parallel-Draw).
let split = GrimoireSplit.createSplitState();
let paneUI = [
  { undo: [], redo: [], selBox: null, selImg: null },
  { undo: [], redo: [], selBox: null, selImg: null },
];
let editorPaneIdx = 0;
function activePaneIdx() { return (split && split.active === 1) ? 1 : 0; }
function splitEnabled() { return GrimoireSplit.isEnabled(split); }
function paneSuffix(i) { return i === 1 ? 'B' : ''; }
function eid(base, idx) { return base + paneSuffix(idx == null ? activePaneIdx() : idx); }
function paneBookId(i) { return split.panes[i === 1 ? 1 : 0].bookId || (i === 1 ? null : state.openBookId); }
function panePageId(i) { return split.panes[i === 1 ? 1 : 0].pageId || (i === 1 ? null : state.openPageId); }
function paneBook(i) {
  const id = paneBookId(i);
  return state.books.find(b => b.id === id) || null;
}
function panePage(i) {
  const b = paneBook(i); if (!b) return null;
  const pid = panePageId(i);
  return b.pages.find(p => p.id === pid) || b.pages[0] || null;
}
function syncSplitToState() {
  // Pane 0 bleibt die Quelle für state.open* (Kompat: Export, Cloud, alte Pfade).
  if (split.panes[0].bookId) state.openBookId = split.panes[0].bookId;
  if (split.panes[0].pageId) state.openPageId = split.panes[0].pageId;
  state.split = GrimoireSplit.serialize(split);
}

const $ = id => document.getElementById(id);
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Wert fuer ein Inline-Attribut onclick="fn('…')": bricht aus single quotes aus
const jsArg = s => esc(JSON.stringify(String(s ?? '')).slice(1, -1).replaceAll("'", "\\'"));
const sanitizeNoteHtml = h => (typeof GrimoireSanitize !== 'undefined' ? GrimoireSanitize.sanitizeHtml(h) : String(h == null ? '' : h));
const safeAssetUrl = (u, allowData) => (typeof GrimoireSanitize !== 'undefined' ? GrimoireSanitize.safeUrl(u, allowData) : String(u == null ? '' : u));
// Text-Extraktion ohne HTML-Senke: DOMParser lädt keine Ressourcen und feuert
// keine Event-Handler (ein detached div.innerHTML = … tut beides in Chrome!).
const stripHtml = h => new DOMParser().parseFromString('<body>' + String(h ?? '') + '</body>', 'text/html').body.textContent || '';
// Import-Guards: untrusted Dateien (Groesse/Pixel) begrenzen, bevor sie
// dekodiert werden – sonst killt eine 2-GB-JSON oder ein Pixel-Bomb-CANVAS
// den Tab (DoS), bevor irgendein Fehler sichtbar wird.
const IMPORT_LIMITS = {
  json: 128 * 1024 * 1024,
  goodnotes: 1024 * 1024 * 1024,
  pdf: 256 * 1024 * 1024,
  image: 64 * 1024 * 1024,
  imagePixels: 80e6
};
const importTooBig = (f, kind) => !!(f && typeof f.size === 'number' && f.size > (IMPORT_LIMITS[kind] || Infinity));
const importReject = (name, kind) => {
  const msg = FederwerkAppCore.say('limit', { name: name || '', mb: Math.round((IMPORT_LIMITS[kind] || 0) / (1024 * 1024)) });
  try { setSaveStatus(msg); } catch { /* ignore */ }
  try { alert(msg); } catch { /* ignore */ }
  return msg;
};
const importTooManyPixels = (w, h) => (Number(w) || 0) * (Number(h) || 0) > IMPORT_LIMITS.imagePixels;
// 1px-Platzhalter, bis Blob-URLs aus IndexedDB aufgelöst sind
const TRANSPARENT_PIXEL = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

/* ---------- Persistenz ---------- */
function ensureFoldersLocal() {
  GrimoireFolders.ensureFolders(state);
  if (activeFolderId !== 'all' && activeFolderId !== 'unsorted' &&
      !state.folders.some(f => f.id === activeFolderId)) setActiveFolderId('all');
}
const removedFolders = new Set();
function pushFoldersToMirror() {
  try {
    const mirror = GrimoireFolders.toMirror(state.folders);
    const previous = JSON.parse((globalThis.FederwerkScope?.storage || localStorage).getItem('federwerkFoldersV1') || '{}');
    for (const [id, value] of FederwerkAppCore.tombstones(mirror, previous)) mirror[id] = value;
    for (const id of removedFolders) mirror[id] = { deleted: true, updatedAtMs: Date.now() };
    (globalThis.FederwerkScope?.storage || localStorage).setItem('federwerkFoldersV1', JSON.stringify(mirror));
    removedFolders.clear();
  } catch { /* ignore */ }
}
function pullFoldersFromMirror() {
  try {
    const raw = (globalThis.FederwerkScope?.storage || localStorage).getItem('federwerkFoldersV1');
    if (!raw) return false;
    const merged = GrimoireFolders.mergeFolders(state.folders || [], JSON.parse(raw));
    if (JSON.stringify(merged) !== JSON.stringify(state.folders || [])) {
      state.folders = merged;
      ensureFoldersLocal();
      return true;
    }
  } catch { /* ignore */ }
  return false;
}
function load() {
  try {
    const raw = (globalThis.FederwerkScope?.storage || localStorage).getItem(LS_KEY);
    if (raw) { const p = JSON.parse(raw); if (p && Array.isArray(p.books)) state = p; }
  } catch { /* ignore */ }
  ensureFoldersLocal();
}
function contentRevision() {
  return JSON.stringify([state.books.map(b => [b.id, b.updatedAt, b.title, b.folderId]), state.folders]);
}
// Accountless guest books are temporary views, not part of the local library.
function permanentBooks(books) { return (books || []).filter(b => !b?._guestSession); }
// Zuletzt gespeicherter Stand; der Vergleich laeuft in Blood (src/app_persist.blood).
const librarySaver = FederwerkAppCore.saver();
function guestExportDenied(book) {
  if (!book?._guestSession) return false;
  setSaveStatus('Gastansicht: Export oder Kopie nicht verfügbar');
  return true;
}
/* Ordnerpflege und Fensterstand laufen ueber Blood. Faellt es aus, darf das nie das Speichern
 * verhindern: dann bleibt dieser Teil beim letzten Stand, die Notizen werden gesichert. */
function besideSaving(step) {
  try { step(); } catch (e) { console.error('[federwerk] Nebenschritt beim Speichern ausgelassen', e); }
}
function persistNow(origin) {
  clearTimeout(saveTimer);
  saveTimer = null;
  let foreign = null;
  try {
    foreign = GrimoireStore.mergeOtherTab?.(state);
    const next = librarySaver.compare(contentRevision());
    if (origin !== 'sync' && next.differs && typeof window !== 'undefined') {
      window.dispatchEvent?.(new CustomEvent('federwerk:local-change'));
    }
    librarySaver.commit(next);
    besideSaving(syncSplitToState);
    besideSaving(ensureFoldersLocal);
    pushFoldersToMirror();
    let pendingWrite;
    try { pendingWrite = Promise.resolve(GrimoireStore.saveNow(state)); }
    catch (error) { pendingWrite = Promise.reject(error); }
    const write = pendingWrite.then(
      () => {
        if (lastLibraryWrite === write) {
          libraryWriteFailed = false;
          setSaveStatus(GrimoireStore.backupOnly() ? '⚠ Nur als Zweitkopie gespeichert – bitte neu laden' : 'Lokal gespeichert');
          // Ein zuvor angehaltener Kontowechsel darf nach dem juengsten Save-Erfolg
          // fortgesetzt werden. Ein aelterer Erfolg kann einen neuen Fehler nicht ueberholen.
          if (globalThis.FederwerkScope && !globalThis.FederwerkScope.active()) {
            Promise.resolve(globalThis.FederwerkScope.leave?.()).catch(() => {});
          }
        }
        return true;
      },
      () => { if (lastLibraryWrite === write) { libraryWriteFailed = true; setSaveStatus('⚠ Speichern fehlgeschlagen'); } return false; });
    lastLibraryWrite = write;
  } catch {
    // Ein synchroner Fehler ist ebenfalls der neueste Versuch. Ein aelterer,
    // noch laufender Save darf ihn spaeter nicht als Erfolg ueberschreiben.
    lastLibraryWrite = Promise.resolve(false);
    libraryWriteFailed = true;
    setSaveStatus('⚠ Speicher voll (Bilder verkleinern)');
  }
  if (foreign?.size) besideSaving(() => showOtherTabChanges(foreign));
  return lastLibraryWrite;
}
/* Blood ist abgestuerzt: offene Eingaben uebernehmen, sichern und erst danach neu laden lassen. */
if (typeof FederBlood !== 'undefined') FederBlood.rescue?.(async () => {
  besideSaving(() => rescueTextEditor());
  besideSaving(() => window.FederwerkOfficeWriter?.rescue());
  persistNow();
  await lastLibraryWrite;
  return !libraryWriteFailed;
});
/* Ein anderer Tab hat gespeichert: seine Änderungen übernehmen, damit dieser
 * Tab sie weder verdeckt noch beim nächsten Speichern zurücknimmt. */
async function adoptOtherTab() {
  await window.federwerkReady;
  // Nicht mitten im Strich: das Seitenobjekt darf sich da nicht ändern.
  if (drawing) { setTimeout(adoptOtherTab, 300); return; }
  if (globalThis.FederwerkScope && !globalThis.FederwerkScope.active()) return;
  const changed = await GrimoireStore.absorbOtherTab(state);
  if (changed?.size) showOtherTabChanges(changed);
}
function showOtherTabChanges(changed) {
  librarySaver.commit(librarySaver.compare(contentRevision()));
  // Rückgängig-Stände geänderter Bücher würden die fremde Änderung löschen.
  for (const i of [0, 1]) if (changed.has(paneBookId(i))) {
    if (i === activePaneIdx()) { undoStack = []; redoStack = []; }
    if (paneUI[i]) { paneUI[i].undo = []; paneUI[i].redo = []; }
  }
  const inBook = $('viewBook').classList.contains('active');
  if (inBook && !openBook()) { showLibrary(); setSaveStatus('Dokument wurde in einem anderen Tab gelöscht'); return; }
  if (inBook) { invalidateRail(); renderAll(); }
  else if ($('viewLibrary').classList.contains('active')) renderLibrary();
  window.refreshInkEditor?.();
}
GrimoireStore.onMerged = showOtherTabChanges;
if (typeof window !== 'undefined') window.addEventListener?.('storage', e => {
  if (e.key && e.key.endsWith(GrimoireStore.STAMP_KEY)) void adoptOtherTab();
});
function persistSoon() {
  setSaveStatus('● speichern…');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(persistNow, 400);
}
function setSaveStatus(t) { const el = $('statusSave'); if (el) el.textContent = t; }

/* Karteikarten-Deck anlegen: landet wie ein Notizbuch in Ordner/Bibliothek, öffnet die Deck-Ansicht. */
function createFlashDeck() {
  const b = newBook('Neues Deck ' + (state.books.filter(x => x && x.kind === 'flashcards').length + 1), 'flashcards');
  state.books.unshift(b);
  persistNow(); renderLibrary();
  openBookView(b.id);
}
/* Office (SPEC-40): eigenes Office in derselben Bibliothek. Ein Office-Dokument
   ist ein Buch mit office-Feld, kein eigener Bestand – Ordner, Suche und der
   Appwrite-Sync laufen dadurch unverändert mit. */
function isOfficeDoc(b) { return FederwerkOfficeDoc.isOfficeBook(b); }
/* Freie Nummer fuer ein neues Office-Dokument.
 *
 * Warum nicht einfach zaehlen + 1: das ergab nach dem Loeschen doppelte Namen.
 * Ein Dokument 1 und 2 loeschen, dann neu anlegen - es kam wieder "Dokument 1",
 * obwohl "Dokument 3" existierte. Deshalb wird die hoechste vergebene Nummer
 * gesucht und hochgezaehlt. Existiert schon ein Titel exakt ohne Zahl, wird
 * weitergezaehlt, damit "Dokument" und "Dokument 1" nicht beide vorkommen. */
function nextOfficeNumber(kind, label) {
  const titles = (state.books || []).filter(b => isOfficeDoc(b) && b.office.kind === kind).map(b => String(b.title || ''));
  return FederwerkAppCore.nextNumber(label, titles);
}
/* Office-Dokument anlegen und direkt im Editor öffnen. */
function createOfficeDoc(kind) {
  const k = (kind === 'sheet' || kind === 'slides' || kind === 'web') ? kind : 'doc';
  const label = FederwerkOfficeDoc.kindLabel(k);
  const b = FederwerkOfficeDoc.create(k, label + ' ' + nextOfficeNumber(k, label));
  b.folderId = currentFolderId();
  state.books.unshift(b);
  persistNow(); renderLibrary();
  openBookView(b.id);
}
function openOfficeDoc(id) {
  const book = state.books.find(b => b.id === id);
  if (book && ['doc', 'sheet', 'slides'].includes(book.office?.kind) && window.openArtCraft) return window.openArtCraft(book);
  FederwerkOfficeWriter.openBook(id);
}
function isFlashDeck(b) { return FederwerkFlashcards.isDeck(b); }
function openBook() { return paneBook(activePaneIdx()) || state.books.find(b => b.id === state.openBookId) || null; }
function currentPage() {
  const p = panePage(activePaneIdx());
  if (p) return p;
  const b = openBook(); if (!b) return null;
  return b.pages.find(x => x.id === state.openPageId) || b.pages[0] || null;
}
function touchBook() {
  const b = openBook();
  if (b) b.updatedAt = Date.now();
  // Such-Korpus ist gecacht: bei jeder Buchaenderung verwerfen, sonst
  // liefert die Bibliothekssuche nach einem Import/Loeschen alte Treffer.
  try { if (typeof GrimoireSearch !== 'undefined' && GrimoireSearch.dropCorpusCache) GrimoireSearch.dropCorpusCache(b); } catch { /* Suche optional */ }
}
window.FederwerkSmartInkHost = {
  context() {
    const book = openBook(), page = currentPage();
    if (!book || !page) return null;
    const dims = pageDimsOf(page, book.paper);
    return {
      book, page, dimensions: { width: dims.w, height: dims.h },
      readonly: liveReadonly(), guest: !!book._guestSession,
      color: penColor
    };
  },
  insert(strokes) {
    const book = openBook(), page = currentPage();
    if (!book || !page || !book.pages.includes(page)) throw new Error('Öffne zuerst eine Notizbuchseite.');
    if (liveReadonly() || book._guestSession) throw new Error('Einfügen ist in Gast- oder Lesesitzungen nicht erlaubt.');
    if (book.kind === 'flashcards' || book.office) throw new Error('Smart Ink kann nur in Notizbuchseiten eingefügt werden.');
    if (!Array.isArray(strokes) || !strokes.length || strokes.length > 4000) throw new Error('Ungültige oder zu große Strichvorschau.');
    const dims = pageDimsOf(page, book.paper);
    const error = FederwerkAppCore.strokeError(strokes, dims);
    if (error) throw new Error(error);
    snapshot();
    page.strokes.push(...strokes);
    touchBook(); persistSoon(); renderCanvas(); redrawPageThumb(page.id);
  }
};
/* Liveshare: Gäste im Lesemodus schauen nur zu (Schreiben/Radieren/Text blockiert). */
function liveReadonly() {
  try {
    if (typeof window !== 'undefined' && window.FederwerkLive) return !!window.FederwerkLive.isReadonlyGuest();
  } catch { /* ohne Liveshare nie readonly */ }
  return false;
}
function touchPaneBook(i) { const b = paneBook(i); if (b) b.updatedAt = Date.now(); }

/* ---------- Bibliothek ---------- */
function showLibrary() {
  $('viewLibrary').classList.add('active');
  $('viewBook').classList.remove('active');
  const vo = $('viewOffice');
  if (vo && vo.classList.contains('active') && typeof window !== 'undefined') window.FederwerkWebEditor?.close();
  if (vo) vo.classList.remove('active');
  renderLibrary();
}
function openBookView(id, pageId, paneIdx) {
  const b0 = state.books.find(x => x.id === id);
  if (!b0) return;
  rememberOpen(b0);
  if (b0.drawing) return showDrawing(b0);
  // Office (SPEC-40): eigenes Fenster mit Editor, kein Zeichen-Canvas.
  if (b0 && isOfficeDoc(b0)) { openOfficeDoc(id); return; }
  // Karteikarten-Decks öffnen die Deck-Ansicht (Lernen + Kartenliste), kein Zeichen-Canvas.
  if (isFlashDeck(b0)) { openDeckView(id); return; }
  const target = (paneIdx === 1 || paneIdx === 0) ? paneIdx : activePaneIdx();
  const pid = pageId || (b0.pages[0] && b0.pages[0].id);
  const switchingBooks = paneBookId(target) !== id;
  parkActiveUI();
  GrimoireSplit.setPaneDoc(split, target, id, pid);
  if (paneUI[target]) { paneUI[target].undo = []; paneUI[target].redo = []; paneUI[target].selBox = null; paneUI[target].selImg = null; }
  // setActivePane parkt den aktuellen Verlauf erneut. Bei einem Buchwechsel
  // im selben Bereich darf er den gerade geleerten Verlauf nicht überschreiben.
  if (switchingBooks && target === activePaneIdx()) unparkActiveUI();
  if (target === 0) { state.openBookId = id; state.openPageId = pid; }
  setActivePane(target, true);
  $('viewLibrary').classList.remove('active');
  const vo = $('viewOffice');
  if (vo && vo.classList.contains('active') && typeof window !== 'undefined') window.FederwerkWebEditor?.close();
  if (vo) vo.classList.remove('active');
  $('viewBook').classList.add('active');
  syncSplitToState();
  syncToolbar(); renderAll(); persistSoon();
  // Nach dem ersten Aufbau: Fenster so ausrichten, dass die klebende Leiste
  // direkt ueber der Buehne sitzt (nur wenn darueber noch etwas steht).
  try { alignBookViewWindow(); } catch { /* Ausrichtung optional */ }
}
function openBookInPane(id, paneIdx) { openBookView(id, null, paneIdx === 1 ? 1 : 0); }
/* Bibliothek: Buch direkt im rechten Split-Bereich öffnen (ohne Fenster) */
function openBookInSplit(id, ev) {
  if (ev) ev.stopPropagation();
  const b = state.books.find(x => x.id === id);
  if (!b) return;
  if (!splitEnabled()) {
    GrimoireSplit.enableSplit(split, id, b.pages[0] && b.pages[0].id);
    if (paneUI[1]) { paneUI[1].undo = []; paneUI[1].redo = []; paneUI[1].selBox = null; paneUI[1].selImg = null; }
    if (!paneBookId(0)) GrimoireSplit.setPaneDoc(split, 0, state.openBookId, state.openPageId);
    syncSplitToState();
    $('viewLibrary').classList.remove('active');
    $('viewBook').classList.add('active');
    applySplitLayout(); renderAll(); persistSoon();
    setActivePane(1, true);
  } else {
    openBookView(id, b.pages[0] && b.pages[0].id, 1);
  }
}
let drawingLoader;
async function showDrawing(book, file) {
  try {
    if (!drawingLoader) {
      window.EXCALIDRAW_ASSET_PATH = new URL('excalidraw-assets/', document.baseURI).href;
      drawingLoader = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = 'js/excalidraw.bundle.js';
        script.onload = () => {
          if (typeof window.openDrawingEditor === 'function') resolve();
          else { drawingLoader = null; script.remove(); reject(new Error('Editor wurde nicht initialisiert. Bitte erneut versuchen.')); }
        };
        script.onerror = () => { drawingLoader = null; script.remove(); reject(new Error('Editor konnte nicht geladen werden.')); };
        document.head.append(script);
      });
    }
    await drawingLoader;
    let loaded = book.drawing;
    await window.openDrawingEditor(book, file, (scene, first) => {
      if (book.drawing !== loaded) book = window.FederwerkOfficeDoc.keepConflictCopy(book, {});
      if (first && !state.books.includes(book)) {
        state.books.unshift(book);
        rememberOpen(book);
      }
      loaded = book.drawing = scene;
      book.updatedAt = Date.now();
      persistNow();
    }, () => renderLibrary());
  } catch (error) { alert('Excalidraw: ' + error.message); }
}
function createDrawing(file) {
  const title = file ? file.name.replace(/\.excalidraw$/i, '') : 'Excalidraw ' + (state.books.length + 1);
  return showDrawing(newBook(title), file);
}
function createNotebook() {
  const b = newBook('Neues Buch ' + (state.books.length + 1));
  state.books.unshift(b);
  persistNow(); renderLibrary();
  openBookView(b.id);
}
async function deleteBook(id, ev) {
  if (ev) ev.stopPropagation();
  const b = state.books.find(x => x.id === id); if (!b) return;
  const ok = await FederwerkDialog.confirm('„' + (b.title || 'Unbenannt') + '“ wirklich löschen?', { title: 'Buch löschen', danger: true }).catch(() => false);
  if (!ok) return;
  removeLibraryBook(b);
}
function removeLibraryBook(b) {
  const id = b.id;
  if (!b._guestSession) window.FederwerkSync?.markDeleted(id);
  state.books = state.books.filter(b => b.id !== id);
  // Gelöschte Konflikt-Kopie aus der Badge-Registry nehmen.
  try { if (typeof FederwerkSync !== 'undefined' && FederwerkSync.resolveConflictCopy) FederwerkSync.resolveConflictCopy(id); } catch { /* Anzeige-Only */ }
  // Split-Panes auf Fallback umhängen (sonst leere Bereiche)
  try {
    const fb = state.books[0] || null;
    const fallback = fb ? { bookId: fb.id, pageId: fb.pages[0] && fb.pages[0].id } : { bookId: null, pageId: null };
    GrimoireSplit.handleBookDeleted(split, id, fallback);
    if (state.openBookId === id) { state.openBookId = fallback.bookId; state.openPageId = fallback.pageId; }
    syncSplitToState();
  } catch { /* ignore */ }
  persistNow(); renderLibrary(); renderAll();
}
function duplicateBook(id, ev) {
  if (ev) ev.stopPropagation();
  const src = state.books.find(b => b.id === id); if (!src || guestExportDenied(src)) return;
  const copy = JSON.parse(JSON.stringify(src));
  delete copy.cloudRowId;
  delete copy.conflictSource;
  copy.id = uid(); copy.title = src.title + ' (Kopie)';
  (copy.pages || []).forEach(p => { p.id = uid(); });
  // Deck-Kopie: frische Karten-IDs, Lernstand bleibt erhalten (bewusst kopiert)
  if (Array.isArray(copy.cards)) copy.cards.forEach(c => { if (c) c.id = uid(); });
  copy.updatedAt = Date.now();
  if (typeof copy.folderId !== 'string') copy.folderId = src.folderId || null;
  state.books.unshift(copy);
  persistNow(); renderLibrary();
}

/* ---------- Ordner (Bibliothek) ---------- */
function setActiveFolder(id, ev) {
  if (ev) { try { ev.stopPropagation(); } catch { /* ignore */ } }
  libraryMode = 'folders';
  setActiveFolderId(id || 'all');
  renderLibrary();
}
function openFolderFromLibrary(id, ev) {
  if (ev) ev.stopPropagation();
  setActiveFolder(id, null);
}
const folderDialogs = FederwerkAppFolders({
  create(name, parentId) {
    try {
      const f = GrimoireFolders.createFolder(state.folders, name, parentId);
      if (!f) return;
      persistNow();
      $('librarySearch').value = '';
      libraryMode = 'folders';
      setActiveFolderId(f.id);
      renderLibrary();
    } catch { alert('Ordner konnte nicht angelegt werden.'); }
  },
  rename(id, name) {
    GrimoireFolders.renameFolder(state.folders, id, name);
    persistNow(); renderLibrary();
  },
  remove(id) {
    const before = state.folders.map(folder => folder.id);
    const assigned = state.books.filter(book => book.folderId);
    GrimoireFolders.deleteFolder(state, id);
    for (const fid of before) if (!state.folders.some(folder => folder.id === fid)) removedFolders.add(fid);
    for (const book of assigned) if (!book.folderId) book.updatedAt = Date.now();
    persistNow(); renderLibrary();
  },
});
const folderById = id => (state.folders || []).find(x => x && x.id === id);
async function createFolderUI(parentId) {
  if (parentId === undefined && activeFolderId !== 'unsorted' && activeFolderId !== 'all') parentId = activeFolderId;
  await folderDialogs.create(typeof parentId === 'string' && parentId ? folderById(parentId) : null);
}
async function promptRenameFolder(id) {
  const f = folderById(id);
  if (f) await folderDialogs.rename(f);
}
async function deleteFolderUI(id, ev) {
  if (ev) ev.stopPropagation();
  const f = folderById(id);
  if (f) await folderDialogs.remove(f, GrimoireFolders.getDescendants(state.folders, id).length);
}
function moveFolderUI(id, newParentId, ev) {
  if (ev) { try { ev.stopPropagation(); } catch { /* ignore */ } }
  if (!GrimoireFolders.moveFolder(state.folders, id, newParentId || null)) {
    alert('Ordner kann nicht hierher verschoben werden (Zirkel-Schutz).');
    return false;
  }
  persistNow(); renderLibrary();
  return true;
}
function moveBookToFolder(bookId, folderId, ev) {
  if (ev) ev.stopPropagation();
  if (GrimoireFolders.moveBook(state.books, bookId, folderId || null, state.folders)) { persistNow(); renderLibrary(); }
}
function folderDepth(id) { return Math.max(0, GrimoireFolders.getPath(state.folders, id).length - 1); }
function refreshFoldersFromMirror() {
  try {
    if (pullFoldersFromMirror()) { persistSoon(); renderLibrary(); return true; }
  } catch { /* ignore */ }
  return false;
}
function renameBook(v) { const b = openBook(); if (!b) return; b.title = v || 'Unbenannt'; touchBook(); persistSoon(); syncPaneChrome(activePaneIdx()); syncBookSelects(); }

/* ---------- Split-Steuerung (2 Dokumente, 1 Fenster) ---------- */
function parkActiveUI() {
  const i = activePaneIdx();
  if (paneUI[i]) { paneUI[i].undo = undoStack; paneUI[i].redo = redoStack; paneUI[i].selBox = selectedBox; paneUI[i].selImg = selectedImg; }
}
function unparkActiveUI() {
  const i = activePaneIdx();
  const ui = paneUI[i] || { undo: [], redo: [], selBox: null, selImg: null };
  undoStack = ui.undo || []; redoStack = ui.redo || [];
  selectedBox = ui.selBox || null; selectedImg = ui.selImg || null;
}
function setActivePane(i, silent) {
  const next = (i === 1) ? 1 : 0;
  if (split && split.active === next && !silent) { applySplitLayout(); return next; }
  if (!splitEnabled() && next === 1) return 0;
  parkActiveUI();
  GrimoireSplit.setActive(split, next);
  drawing = null; eraseTrail = null;
  try { stopLaser(); } catch { /* ignore */ }
  try { clearOverlayFor(0); } catch { /* ignore */ }
  try { clearOverlayFor(1); } catch { /* ignore */ }
  unparkActiveUI();
  editorPaneIdx = next;
  syncSplitToState();
  applySplitLayout(); syncToolbar(); renderAll();
  if (!silent) persistSoon();
  return next;
}
function toggleSplit(ev) {
  if (ev) { try { ev.stopPropagation(); } catch { /* ignore */ } }
  if (splitEnabled()) return closeSplit();
  // Zweites Dokument: anderes Buch als Pane 0, sonst aktuelles dupliziert
  const other = state.books.find(b => b.id !== paneBookId(0)) || paneBook(0);
  if (other) openBookInSplit(other.id);
}
function closeSplit(ev) {
  if (ev) { try { ev.stopPropagation(); } catch { /* ignore */ } }
  parkActiveUI();
  // Offenen Pane behalten: wer aktiv ist, überlebt
  const keep = activePaneIdx();
  GrimoireSplit.disableSplit(split, keep);
  state.openBookId = split.panes[0].bookId; state.openPageId = split.panes[0].pageId;
  if (keep === 1 && paneUI[1]) { paneUI[0] = { undo: paneUI[1].undo || [], redo: paneUI[1].redo || [], selBox: paneUI[1].selBox || null, selImg: paneUI[1].selImg || null }; }
  unparkActiveUI();
  drawing = null; eraseTrail = null;
  syncSplitToState(); applySplitLayout(); syncToolbar(); renderAll(); persistSoon();
}
function swapSplitPanes(ev) {
  if (ev) { try { ev.stopPropagation(); } catch { /* ignore */ } }
  if (!splitEnabled()) return;
  parkActiveUI();
  GrimoireSplit.swapPanes(split);
  { const t = paneUI[0]; paneUI[0] = paneUI[1]; paneUI[1] = t; } // Undo-Verlauf wandert mit dem Dokument
  if (split.panes[0]) { state.openBookId = split.panes[0].bookId; state.openPageId = split.panes[0].pageId; }
  unparkActiveUI();
  syncSplitToState(); renderAll(); persistSoon();
}
function setSplitRatio(r) {
  const v = GrimoireSplit.setRatio(split, Number(r));
  applySplitLayout(); persistSoon();
  return v;
}
function syncBookSelects() {
  for (const i of [0, 1]) FederwerkAppSplit.books(i, state.books, paneBookId(i));
}
function syncPaneChrome(i) { FederwerkAppSplit.chrome(i, paneBook(i), panePage(i)); }
function applySplitLayout() {
  FederwerkAppSplit.layout(split, splitEnabled(), activePaneIdx());
  syncBookSelects();
  syncPaneChrome(0); syncPaneChrome(1);
}

/* Stabile Pastellfarbe pro Ordnerkarte in der Bibliothek. */
function folderTint(id) { return FederwerkAppCore.folderTint(id); }
/* Suchfeld: Tastendrucke sammeln statt bei jedem Zeichen die Bibliothek neu zu
 * bauen. renderLibrary() selbst bleibt unveraendert synchron – Ordner, Import,
 * Sync und Loeschen brauchen das sofort. Nur die Eingabe wird entprellt, sonst
 * filtert jedes Zeichen den kompletten Bestand neu. */
let librarySearchTimer = 0;
function renderLibrarySoon() {
  clearTimeout(librarySearchTimer);
  librarySearchTimer = setTimeout(() => { librarySearchTimer = 0; renderLibrary(); }, 150);
}
function clearLibraryQuery() {
  clearTimeout(librarySearchTimer);
  const input = $('librarySearch');
  input.value = '';
  renderLibrary();
  input.focus();
}

/* Als HTML nur fuer „Zuletzt“ auf der Startseite; im Raster zeichnet es das Bauteil. */
function libraryEmptyState(searched, conflicts, folder) { return FederwerkAppCore.emptyState(searched, conflicts, folder); }

function renderLibrary() {
  ensureFoldersLocal();
  renderConflictBanner();
  const searchEl = $('librarySearch');
  const rawQ = ((searchEl && searchEl.value) || '');
  const grid = $('libraryGrid');
  if (!grid) return;
  if (libraryMode === 'iserv') {
    libraryViews.close('library-grid'); // das Raster gehoert jetzt js/iserv.js
    renderLibraryTools([], false);
    renderDashboardRecent();
    $('folderTrail').replaceChildren();
    FederwerkIserv.renderWorkspace(grid, $('folderTrail'), rawQ);
    return;
  }
  // Einfacher Suchtext laeuft ueber den Index; Operatoren (OR/-/""/file:/tag:/…) filtert und
  // rankt js/search.js, Badge und Ausschnitt kommen auch dann aus dem Index.
  const { searched, lang, text, needles, shown } = FederwerkAppCore.question(rawQ);
  const what = FederwerkAppCore.libraryShown(searched, conflictsOnly, libraryMode === 'files', activeFolderId);
  // Ordner-Filter zuerst (dann Suche darüber) – beim Suchen inkl. Unterordner (OS-artig)
  let scoped = state.books || [];
  if (what.scope) scoped = what.scope === 2 ? GrimoireFolders.filterBooksTree(scoped, activeFolderId, state.folders) : GrimoireFolders.filterBooks(scoped, activeFolderId);
  if (conflictsOnly) {
    const ids = new Set(liveConflictCopies().map(b => b.id));
    scoped = scoped.filter(b => ids.has(b.id));
  }
  let matches;
  if (lang) {
    let ranked = [];
    try { ranked = GrimoireSearch.rankBooks(scoped, GrimoireSearch.parseQuery(rawQ)); } catch { ranked = []; }
    matches = ranked.map(({ book }) => {
      let hit = null;
      try { hit = GrimoireInkIndex.matchBook(book, text); } catch { /* Anzeige-Only: Badge bleibt aus */ }
      return hit?.kind && hit.kind !== 'none' ? { book, match: hit.kind, snippet: hit.snippet || '' } : { book, match: 'none', snippet: '' };
    });
  } else matches = GrimoireInkIndex.searchBooks(scoped, rawQ);
  // SPEC-07 light: Treffer-Zähler bei aktiver Query (klein, im Grid-Header).
  const hint = searched ? matches.length + ' Treffer für „' + shown + '“' : '';
  const childFolders = what.folders ? GrimoireFolders.childrenOf(state.folders, activeFolderId === 'all' ? null : activeFolderId) : [];
  if (!what.books) matches = [];
  // Filter nach Dokumentart und Sortierung (Leiste ueber dem Raster).
  if (!matches.some(m => bookKind(m.book) === libraryKind)) libraryKind = 'all';
  renderLibraryTools(matches, searched);
  if (libraryKind !== 'all') matches = matches.filter(m => bookKind(m.book) === libraryKind);
  if (!searched) matches = sortLibraryMatches(matches, librarySort);
  const counts = childFolders.length ? GrimoireFolders.countSubtree(state.books, state.folders).byId : {};
  // Aussehen und Bedienung der Karten: src/library.blood. Hier nur, was sie zeigen.
  renderDashboardRecent({
    searching: !!rawQ, hint, empty: [searched, conflictsOnly, activeFolderId !== 'all'],
    folders: childFolders.map(f => ({ id: f.id, name: f.name || '', count: counts[f.id] || 0 })),
    cards: matches.map(m => libraryCard(m, needles)),
  });
}
function libraryCard({ book: b, match, snippet }, needles) {
  const office = isOfficeDoc(b);
  const deck = !office && isFlashDeck(b);
  const drawingDoc = !!b.drawing;
  const hit = needles.length && match && match !== 'title' && match !== 'none' && !deck && !office
    && (b.pages || []).find(p => {
      const text = GrimoireInkIndex.buildPageText(p).toLowerCase();
      return needles.some(value => text.includes(value));
    });
  const deckActions = deck ? ['learn', 'cards', 'stats'] : [];
  return {
    id: b.id, title: String(b.title ?? ''), date: new Date(b.updatedAt).toLocaleDateString('de-DE'),
    pages: office || deck || drawingDoc ? -1 : (b.pages || []).length,
    words: office ? FederwerkOfficeDoc.stats(b).words : -1,
    folder: b.folderId || 'unsorted', folder_name: GrimoireFolders.folderName(state.folders, b.folderId) || 'Unsortiert',
    matched: match || '', snippet: snippet || '',
    page: hit ? String(hit.id) : '', page_no: hit ? b.pages.indexOf(hit) + 1 : 0,
    art: bookArt(b), deck: deck ? deckSummary(b) : null,
    actions: ['move',
      ...(deck || office || drawingDoc ? deckActions : ['split']), 'export',
      ...(deck || office || drawingDoc ? '' : ['goodnotes']), 'copy', 'delete'],
  };
}
function deckSummary(b) {
  const { due, learned, streak, maturity } = FederwerkFlashcards.deckStats(b, Date.now());
  return { cards: Array.isArray(b.cards) ? b.cards.length : 0, due, learned, streak: streak || 0,
    mature: maturity.mature, young: maturity.young, learning: maturity.learning, fresh: maturity.new };
}
/* Auftraege der Bauteile. Erst nach dem Ereignis ausfuehren: Die meisten zeichnen die
 * Bibliothek neu, und das Bauteil hat seine eigene Aenderung dann schon angewendet. */
const libraryViews = FederwerkAppCore.views(({ act, id, page }, { event }) => {
  if (act === 'focus-menu') { document.querySelector('.notebook-cover[data-book-id="' + CSS.escape(id) + '"] .notebook-menu-btn')?.focus(); return; }
  const target = event?.currentTarget;
  const run = {
    open: () => openBookView(id, page || undefined), folder: () => setActiveFolder(id, event),
    move: () => FederwerkMove.pickForBook(id, event), split: () => openBookInSplit(id, event),
    learn: () => openDeckLearn(id, event), cards: () => openDeckView(id, event), stats: () => openDeckStats(id, event),
    export: () => exportBookJSON(id, event), goodnotes: () => exportGoodNotes(id, event),
    copy: () => duplicateBook(id, event), delete: () => deleteBook(id, event),
    iserv: () => FederwerkIserv.workspace(), new: () => openCreationWheel(target),
    'clear-search': clearLibraryQuery, 'all-files': () => toggleConflictsOnly(), create: createNotebook, import: () => $('libraryImport').click(),
    kind: () => setLibraryKind(id), sort: () => setLibrarySort(id),
    row: () => { const row = libraryRows[id]; if (row) row.area ? FederwerkIserv.visit(row) : openBookView(row.id); },
  }[act];
  if (run) queueMicrotask(run);
});
let libraryRows = [];

/* ---------- Dokument-Cover (Bibliothek + Startseite) ----------
 * Jede Dokumentart bekommt dasselbe Kartenlayout mit eigenem Cover:
 * Notizbuch = Buch mit Tinte/Text, Office = Blatt/Raster/Folie/Browser,
 * Deck = Kartenstapel, Zeichnung = Formen. Die Art steht als data-kind
 * am Cover, damit CSS (css/epic.css) sie unterscheiden kann. */
const BOOK_KIND_LABELS = { doc: 'Text', sheet: 'Tabelle', slides: 'Präsentation', web: 'Webseite', deck: 'Karteikarten', drawing: 'Zeichnung', notebook: 'Notizbuch' };
const BOOK_KIND_HUES = { doc: 214, sheet: 142, slides: 24, web: 262, deck: 42, drawing: 334 };
const BOOK_KIND_ICONS = { doc: 'i-solid-doc', sheet: 'i-solid-calc', slides: 'i-solid-slides', web: 'i-solid-monitor', deck: 'i-copy', drawing: 'i-brush', notebook: 'i-solid-pen' };
function bookKind(b) {
  if (!b) return 'notebook';
  if (isOfficeDoc(b)) return b.office.kind || 'doc';
  if (b.drawing) return 'drawing';
  return isFlashDeck(b) ? 'deck' : 'notebook';
}
/* Was das Titelbild zeigt: Tinte, sonst ein Textanfang; `null` = gar kein Text. */
function bookArt(b) {
  const kind = bookKind(b);
  let ink = false, text = null;
  if (kind === 'notebook') {
    const pages = b.pages || [];
    ink = pages.some(page => page.strokes?.length);
    const box = ink ? null : pages.find(page => page.texts?.length)?.texts[0];
    if (box) text = stripHtml(box.html).slice(0, 160);
  } else if (kind !== 'drawing') {
    try {
      text = kind === 'deck' ? (b.cards || [])[0] && FederwerkFlashcards.stripTags(b.cards[0].front).slice(0, 90)
        : String(FederwerkOfficeDoc.plainText(b) || '').slice(0, 150);
    } catch { /* Titelbild bleibt leer */ }
  }
  return { kind, ink: !!ink, text: text ?? null };
}
function paintBookArts(root) {
  if (!root || !root.querySelectorAll) return;
  for (const canvas of root.querySelectorAll('canvas[data-art-book]')) {
    const book = state.books.find(b => b.id === canvas.dataset.artBook);
    const page = book && book.pages.find(p => p.strokes?.length);
    if (page) paintThumbCanvas(canvas, page, book);
  }
}
/* ---------- Bibliothek filtern und sortieren ----------
 * Art-Filter gilt nur fuer die aktuelle Sitzung, die Sortierung merkt sich
 * das Geraet. Bei aktiver Suche bleibt die Reihenfolge der Trefferguete. */
const BOOK_KIND_PLURALS = { notebook: 'Notizbücher', doc: 'Texte', sheet: 'Tabellen', slides: 'Präsentationen', web: 'Webseiten', deck: 'Karteikarten', drawing: 'Zeichnungen' };
const LIBRARY_SORTS = { recent: 'Zuletzt geändert', name: 'Name A–Z', kind: 'Art' };
let libraryKind = 'all';
let librarySort = 'recent';
try {
  const saved = localStorage.getItem('fw-library-sort');
  if (saved && LIBRARY_SORTS[saved]) librarySort = saved;
} catch { /* Privatmodus: Standard bleibt */ }
function setLibraryKind(kind) { libraryKind = kind || 'all'; renderLibrary(); }
function setLibrarySort(sort) {
  if (!LIBRARY_SORTS[sort]) return;
  librarySort = sort;
  try { localStorage.setItem('fw-library-sort', sort); } catch { /* nur Sitzung */ }
  renderLibrary();
}
function sortLibraryMatches(matches, sort) {
  const order = Object.keys(BOOK_KIND_PLURALS);
  return FederwerkAppCore.sortLibrary(sort, matches.map(m => order.indexOf(bookKind(m.book))),
    matches.map(m => String(m.book.title || '')), matches.map(m => Number(m.book.updatedAt) || 0)).map(i => matches[i]);
}
function libraryKinds() {
  return Object.keys(BOOK_KIND_PLURALS).map(id => ({ id, label: BOOK_KIND_LABELS[id], plural: BOOK_KIND_PLURALS[id], icon: BOOK_KIND_ICONS[id], hue: BOOK_KIND_HUES[id] || 0 }));
}
function renderLibraryTools(matches, searched) {
  const el = $('libraryTools');
  if (!el) return;
  const counts = {};
  for (const m of matches) { const kind = bookKind(m.book); counts[kind] = (counts[kind] || 0) + 1; }
  const kinds = libraryKinds();
  libraryViews.show('library-tools', el, 'show', { total: matches.length, chosen: libraryKind, sort: librarySort, searched,
    counts: kinds.map(k => counts[k.id] || 0), kinds, sorts: Object.entries(LIBRARY_SORTS).map(([id, label]) => ({ id, label })) });
}
/* Relative Zeit fuer Aktivitaet und zuletzt genutzte Dokumente. */
function relTime(ms, now) {
  const diff = (now || Date.now()) - ms;
  if (!(diff >= 0)) return displayDate(ms);
  const text = FederwerkAppCore.ago(diff);
  if (text) return text;
  return new Date(ms).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

const openHistoryKey = 'federwerkRecentV1';
function openHistory() {
  try {
    const rows = JSON.parse((globalThis.FederwerkScope?.storage || localStorage).getItem(openHistoryKey));
    return Array.isArray(rows) ? rows.filter(row => row && Number.isFinite(row.at)) : [];
  } catch { return []; }
}
function rememberOpen(book) {
  try {
    const rows = openHistory().filter(row => row.id !== book.id);
    (globalThis.FederwerkScope?.storage || localStorage).setItem(openHistoryKey, JSON.stringify([{id:book.id, at:Date.now()}, ...rows].slice(0,40)));
  } catch { /* History is optional. */ }
}
function displayDate(ms) {
  return new Date(ms).toLocaleString('de-DE', {dateStyle:'short', timeStyle:'short'});
}
/* `page`: neuer Inhalt des Rasters (renderLibrary); ohne ihn, wenn sich nur IServ gemeldet hat. */
function renderDashboardRecent(page) {
  const recent = $('dashRecent');
  if (!recent || !document.querySelectorAll || !$('libraryHeading')) return;
  const grid = $('libraryGrid');
  const folder = state.folders.find(f => f.id === activeFolderId);
  const searching = !!$('librarySearch').value.trim();
  const remoteFolder = libraryMode === 'iserv';
  if ($('createMenu')) $('createMenu').hidden = remoteFolder;
  const [mode, heading, nav] = FederwerkAppCore.heading({ remote: remoteFolder, conflicts: conflictsOnly, searching,
    folder: folder ? String(folder.name || '') : null, unsorted: activeFolderId === 'unsorted', mode: libraryMode });
  const root = mode === 'home' || mode === 'folders';
  $('viewLibrary').dataset.page = mode;
  if (!remoteFolder) $('libraryHeading').textContent = heading;
  document.querySelectorAll('.dash-sidebar [data-nav]').forEach(button => {
    const active = button.dataset.nav === nav;
    button.classList.toggle('active', active);
    if (active) button.setAttribute('aria-current','page');
    else button.removeAttribute('aria-current');
  });
  const trail = $('folderTrail');
  if (!remoteFolder) trail.replaceChildren();
  if (activeFolderId !== 'all') {
    for (const item of [{id:'all',name:'Arbeitsbereiche'}, ...GrimoireFolders.getPath(state.folders, activeFolderId)]) {
      const button = document.createElement('button');
      button.textContent = item.name;
      button.dataset.dropFolder = item.id === 'all' ? '' : item.id;
      button.onclick = () => { $('librarySearch').value = ''; libraryMode = 'folders'; setActiveFolder(item.id); };
      if (trail.childNodes.length) trail.append(' / ');
      trail.append(button);
    }
  }
  $('folderRename').hidden = $('folderMove').hidden = $('folderDelete').hidden = !folder;
  $('folderMove').onclick = e => FederwerkMove.pickForFolder(activeFolderId, e);
  $('folderRename').onclick = () => promptRenameFolder(activeFolderId);
  $('folderDelete').onclick = () => deleteFolderUI(activeFolderId);
  $('newFolderAction').textContent = folder ? 'Unterordner' : 'Ordner';
  const books = new Map(state.books.map(b => [b.id,b]));
  const opened = openHistory().filter(row => books.has(row.id));
  const activity = $('activityItems');
  const entries = state.books.filter(b => Number(b.updatedAt) > 0).map(b => ({id:b.id, at:Number(b.updatedAt), label:'Geändert'}))
    .concat(window.FederwerkIserv?.activities||[]).concat(opened.map(row => ({...row,label:'Hier geöffnet'}))).sort((a,b) => b.at-a.at);
  libraryRows = entries;
  const kinds = libraryKinds();
  const rows = (mode === 'activity' ? entries : entries.slice(0, 3)).map(row => ({
    name: String(row.area ? row.title : books.get(row.id).title || 'Ohne Titel'), kind: row.area ? 'iserv' : bookKind(books.get(row.id)),
    detail: row.label + ' · ' + relTime(row.at), title: displayDate(row.at),
  }));
  if (!remoteFolder) {
    const extra = { root, iserv: !!window.FederwerkIserv?.linked, activity: mode === 'activity' ? rows : null };
    if (page) {
      if (!libraryViews.has('library-grid')) grid.replaceChildren();
      libraryViews.show('library-grid', grid, 'show', { ...page, ...extra, kinds });
      paintBookArts(grid);
    } else libraryViews.send('library-grid', 'refresh', extra);
  }
  if (mode === 'activity') libraryViews.close('library-activity');
  else libraryViews.show('library-activity', activity, 'show', { recent: [], activity: rows, kinds });
  // Noch nichts auf diesem Geraet geoeffnet: die zuletzt bearbeiteten
  // Dokumente zeigen, statt die Startseite leer zu lassen.
  const fresh = opened.length ? opened
    : state.books.filter(b => Number(b.updatedAt) > 0).map(b => ({id:b.id, at:Number(b.updatedAt)})).sort((a,b) => b.at-a.at);
  const recentHead = recent.parentElement?.querySelector('h2');
  if (recentHead) recentHead.textContent = opened.length || !fresh.length ? 'Zuletzt geöffnet' : 'Zuletzt bearbeitet';
  if (fresh.length) {
    libraryViews.show('library-recent', recent, 'show', { activity: [], kinds, recent: fresh.slice(0, 4).map(row => {
      const book = books.get(row.id);
      return { id: book.id, title: String(book.title || 'Ohne Titel'), date: displayDate(row.at), ago: relTime(row.at), art: bookArt(book) };
    }) });
    paintBookArts(recent);
  } else {
    libraryViews.close('library-recent');
    recent.innerHTML = libraryEmptyState(false, false, false);
  }
  try { document.dispatchEvent(new CustomEvent('federwerk:library', { detail: { page: mode } })); } catch { /* nur Anzeige */ }
}

/* ---------- Notebook-Aktionen-Menue (Buchkarten) ----------
 * Die Karten-Aktionen (Split/Export/GoodNotes/Duplizieren/Löschen bzw. die
 * Deck-Aktionen) liegen in einem Dropdown-Menü hinter dem "…"-Knopf der
 * Karte. Das Menü schliesst bei Klick ausserhalb. */
function toggleNotebookMenu(btn) {
  const id = btn?.closest?.('[data-book-id]')?.dataset.bookId;
  if (id) libraryViews.send('library-grid', 'toggle:' + id);
}
function closeNotebookMenus(restoreFocus = false) {
  if (document.querySelector('.notebook-menu:not([hidden])')) libraryViews.send('library-grid', 'menu-close', { focus: restoreFocus });
}
document.addEventListener('click', e => {
  if (!e.target.closest?.('.notebook-menu-btn,.notebook-menu')) closeNotebookMenus();
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('dialog[open]')) closeNotebookMenus(true);
});




function openCreationWheel(trigger) {
  const wheel = $('creationWheel');
  const box = trigger.getBoundingClientRect();
  wheel.style.setProperty('--origin-x', box.left + box.width/2 + 'px');
  wheel.style.setProperty('--origin-y', box.top + box.height/2 + 'px');
  wheel.showModal();
}

const creationWheel = $('creationWheel');
if (creationWheel) {
  const items = creationWheel.querySelectorAll('button:not(.wheel-close)');
  items.forEach((item, index) => {
    const angle = 2 * Math.PI * index / items.length;
    item.style.setProperty('--dx', Math.sin(angle));
    item.style.setProperty('--dy', -Math.cos(angle));
    item.style.setProperty('--delay', index * 24 + 'ms');
  });
  // Close before dispatching the action so the next dialog can take focus.
  creationWheel.addEventListener('click', event => {
    if (event.target === creationWheel || event.target.closest('button')) creationWheel.close();
  }, true);
  $('libraryImport').accept = $('importFile').accept + ',' + $('inkPageFiles').accept + ',.excalidraw';
}




/* ---------- Init (async: IndexedDB + Legacy-Migration + Split-Restore) ---------- */
function restoreSplitFromState() {
  try {
    if (state.split) split = GrimoireSplit.restore(state.split);
    // Geloeschte Buecher und Seiten fallen weg.
    FederwerkAppSplit.repair(split, state.books, state.openBookId, state.openPageId);
    paneUI = [
      { undo: [], redo: [], selBox: null, selImg: null },
      { undo: [], redo: [], selBox: null, selImg: null },
    ];
    undoStack = []; redoStack = []; selectedBox = null; selectedImg = null;
    unparkActiveUI();
    editorPaneIdx = activePaneIdx();
  } catch { /* Split-Restore optional */ }
}
function bindSplitDivider() {
  const div = $('splitDivider');
  const cont = $('splitContainer');
  if (!div || !cont || div._splitDragBound) return;
  div._splitDragBound = true;
  let dragging = false;
  const ratioFromEvent = (ev) => FederwerkAppSplit.divider(ev, cont.getBoundingClientRect());
  const move = (ev) => {
    if (!dragging) return;
    const v = ratioFromEvent(ev);
    if (v == null) return;
    try { ev.preventDefault(); } catch { /* ignore */ }
    setSplitRatio(v);
  };
  const up = () => {
    if (!dragging) return;
    dragging = false;
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', up);
  };
  div.addEventListener('pointerdown', (ev) => {
    if (!splitEnabled()) return;
    dragging = true;
    try { div.setPointerCapture(ev.pointerId); } catch { /* ignore */ }
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    try { ev.preventDefault(); } catch { /* ignore */ }
  });
}
/* Etwas ueber dem Dokument aendert seine Hoehe (Update-Banner, Font-Laden
 * der Webfonts) und schiebt die Buehne nach unten. --stage-h ist dann
 * veraltet und die Seite verliert genau die Hoehe, die sie eingeräumt
 * bekommen hat. Deshalb bei jeder solchen Meldung neu vermessen – nicht
 * geraten und nicht per Polling. */
window.addEventListener('federwerk:chrome-height', onViewportResize);

window.addEventListener('resize', onViewportResize);
window.addEventListener('orientationchange', () => {
  // Beim Drehen wechselt der Default (breit = offen, schmal = zu); eine
  // gespeicherte Entscheidung des Nutzers behaelt applyRailState() bei.
  applyRailState();
  onViewportResize();
});
/* Druck: der Scroller verliert seine Hoehenbegrenzung (siehe @media print),
 * also muessen vorher ALLE Seiten gemountet werden – sonst kommen leere
 * Seiten mit raus. */
window.addEventListener('beforeprint', () => { try { setFlowMountAll(true); } catch { /* ignore */ } });
window.addEventListener('afterprint', () => { try { setFlowMountAll(false); } catch { /* ignore */ } });
bindStage();
bindTapGestures();
bindFlow();
bindSplitDivider();
bindRailToggle();
applyRailState();
// Blob-URLs trudeln asynchron ein -> sichtbare Ebenen nachrendern
GrimoireStore.subscribe(() => {
  if (!($('viewBook') && $('viewBook').classList.contains('active'))) return;
  // Nachgeladene Dateien auch auf sichtbaren Nachbarseiten einsetzen.
  const found = patchResolvedAssetUrls();
  for (const layer of document.querySelectorAll('.stage > [data-pending-bg]')) {
    applyBgToLayer(layer, { bg: layer.getAttribute('data-pending-bg') });
  }
  if (!found) {
    renderImgLayerFor(0);
    if (splitEnabled()) renderImgLayerFor(1);
  }
});
document.addEventListener('keydown', e => {
  // Split-Shortcuts (nur in Buchansicht, ohne Editor/Overlays/Input-Fokus)
  try {
    const tag = (document.activeElement && document.activeElement.tagName) || '';
    const typing = /INPUT|TEXTAREA|SELECT/.test(tag) || (document.activeElement && document.activeElement.isContentEditable);
    const overlayOpen = ($('editorOverlay') && $('editorOverlay').classList.contains('active'))
      || ($('graphOverlay') && $('graphOverlay').classList.contains('active'))
      || ($('awOverlay') && $('awOverlay').classList.contains('active'))
      || $('voiceOverlay')?.classList.contains('active');
    if (!typing && !overlayOpen && $('viewBook') && $('viewBook').classList.contains('active')) {
      const pages = openBook()?.pages, ai = activePaneIdx();
      const run = {
        split: () => toggleSplit(),
        right: () => setActivePane(1, true),
        left: () => setActivePane(0, true),
        laser: () => setTool('laser'), // speichert nichts
        pen: () => setTool('pen'),
        next: () => stepPanePage(ai, 1),
        previous: () => stepPanePage(ai, -1),
        first: () => jumpToPageEdge(ai, 0),
        last: () => jumpToPageEdge(ai, pages.length - 1),
      }[FederwerkAppCore.shortcut(e, { laser: isLaserActive(), pages: !!pages?.length })];
      if (run) { e.preventDefault(); run(); }
    }
  } catch { /* Shortcuts optional */ }
});
window.federwerkReady = (async function boot() {
  await FederwerkAppCore.ready();
  let migrated = 0;
  try {
    const s = await GrimoireStore.init();
    if (s && Array.isArray(s.books)) {
      state = s;
      migrated = s._migratedImages || 0;
      delete state._migratedImages;
      ensureFoldersLocal();
    } else {
      load();
    }
  } catch {
    try { load(); } catch { /* ignore */ }
  }
  ensureFoldersLocal();
  // Cloud-Ordner-Mirror einlesen (falls Sync schon lief), ohne lokale zu verlieren
  try { pullFoldersFromMirror(); } catch { /* ignore */ }
  renderLibrary();
  restoreSplitFromState();
  try { applyStageTouchAction(); } catch { /* Eingabe-Prefs optional */ }
  librarySaver.commit(librarySaver.compare(contentRevision()));
  showLibrary();
  setTool('pen');
  if (GrimoireStore.backupOnly() && !state.books.length) {
    alert('Die Bibliothek konnte gerade nicht gelesen werden. Deine Dokumente sind nicht gelöscht – bitte Federwerk neu laden.');
  }
  if (migrated) setSaveStatus('💾 gespeichert (☁ ' + migrated + ' Bild(er) in Bildspeicher migriert)');
})();

/* ---------- Graph-View (SPEC-09 light, V1) ---------- */
// Knoten = Bücher, Kanten = [[Wikilinks]]; Lage und Texte in Blood, Malen in host/app-graph.js.
const graphView = FederwerkAppGraph({ books: () => state.books, current: () => openBook() });
function openGraphOverlay() { graphView.open(); }
function closeGraphOverlay() { graphView.close(); }
function setGraphMode(m) { graphView.mode(m); }
function graphNodeAt(ev) { return graphView.nodeAt(ev); }
function onGraphClick(ev) {
  const n = graphNodeAt(ev);
  if (n && n.bookId) { closeGraphOverlay(); openBookView(n.bookId); }
}
function onGraphHover(ev) { graphView.hover(ev); }
function renderGraph() { graphView.draw(); }
document.addEventListener('keydown', e => {
  const o = $('graphOverlay');
  if (!o || !o.classList.contains('active')) return;
  if ($('editorOverlay') && $('editorOverlay').classList.contains('active')) return;
  if (e.key === 'Escape') closeGraphOverlay();
});

/* ===== ARTCRAFT-APPS =====
 * Catalog follows the public ArtCraft suite at getartcraft.com/apps.
 * Only real Federwerk editors are launchable. Format bridges are not editors.
 */
const CRAFT_APPS = Object.freeze([
  { name: 'WordCraft', role: 'Textverarbeitung', formats: ['.docx'], kind: 'doc' },
  { name: 'GridCraft', role: 'Tabellen', formats: ['.xlsx'], kind: 'sheet' },
  { name: 'DeckCraft', role: 'Präsentationen', formats: ['.pptx'], kind: 'slides' },
  { name: 'PhotoCraft', role: 'Bildbearbeitung', formats: ['.psd'], webId: 'photocraft' },
  { name: 'VectorCraft', role: 'Vektorillustration', formats: ['.svg'], webId: 'vectorcraft' },
  { name: 'DesignCraft', role: 'Satz & Layout', formats: ['.idml'], webId: 'designcraft' },
  { name: 'LightCraft', role: 'Fotobearbeitung', webId: 'lightcraft' },
  { name: 'PdfCraft', role: 'PDF-Bearbeitung', formats: ['.pdf'], pdfWorkspace: true, webId: 'pdfcraft' },
  { name: 'EffectCraft', role: 'Effekte', webId: 'effectcraft' },
  { name: 'AniCraft', role: 'Animation', webId: 'anicraft' },
  { name: 'FigCraft', role: 'Interface-Design', webId: 'figcraft' },
  { name: 'TextureCraft', role: 'Texturen', webId: 'texturecraft' },
  { name: 'MaterialCraft', role: 'Materialien', webId: 'materialcraft' },
  { name: 'SoundCraft', role: 'Audio', webId: 'soundcraft' },
  { name: 'CADCraft', role: 'CAD', webId: 'cadcraft' },
  { name: 'FilmCraft', role: 'Video', webId: 'filmcraft' },
  { name: 'StencilCraft', role: 'Schablonen', webId: 'stencilcraft' },
  { name: 'Craft Anything', role: 'Software erkunden und erstellen', webId: 'craft-anything' },
]);

// This is a view of the existing project store, not a second document store.
function craftProjectDocs(kind, books, folderId) {
  return (books || []).filter(book => book && !book._guestSession && (kind === 'pdf' ? book.kind === 'pdf' : book.office && book.office.kind === kind) &&
    (folderId === 'all' || (folderId === 'unsorted' ? !book.folderId : book.folderId === folderId)));
}

function renderCraftApps() {
  const grid = $('craftAppGrid');
  if (!grid) return;
  const folderId = activeFolderId || 'all';
  const editors = typeof FederwerkOfficeWriter !== 'undefined' && typeof FederwerkOfficeDoc !== 'undefined';
  craftView.show('craft-apps', grid, 'show', { apps: CRAFT_APPS.map(app => {
    const kind = editors && app.kind || '';
    const docs = kind || app.pdfWorkspace ? craftProjectDocs(app.pdfWorkspace ? 'pdf' : kind, state.books, folderId) : [];
    return { name: app.name, role: app.role, formats: app.formats || [], kind, pdf: !!app.pdfWorkspace, web: app.webId || '',
      docs: docs.map(book => ({ id: String(book.id), title: String(book.title || '') })) };
  }) });
}
const craftView = FederwerkAppCore.views(() => {});
function openCraftOverlay() {
  const o = $('craftOverlay');
  if (!o) return;
  renderCraftApps();
  o.classList.add('active');
  $('libraryPlusCraft')?.setAttribute('aria-expanded', 'true');
  o.querySelector('button')?.focus();
}
function closeCraftOverlay() {
  const o = $('craftOverlay');
  if (o && o.classList.contains('active')) {
    o.classList.remove('active');
    $('libraryPlusCraft')?.setAttribute('aria-expanded', 'false');
    $('libraryPlusCraft')?.focus();
  }
}
document.addEventListener('click', e => {
  const button = e.target.closest('#craftAppGrid button[data-craft-create], #craftAppGrid button[data-craft-open], #craftAppGrid button[data-craft-launch], #craftAppGrid button[data-craft-pdf]');
  if (!button) return;
  if (button.dataset.craftLaunch) {
    const app = CRAFT_APPS.find(item => item.webId === button.dataset.craftLaunch);
    if (app) { closeCraftOverlay(); openCraftStandalone(app.webId, app.name); }
    return;
  }
  if (button.dataset.craftPdf) { closeCraftOverlay(); choosePdfWorkspace(); return; }
  const kind = button.dataset.craftCreate;
  if (kind && CRAFT_APPS.some(app => app.kind === kind)) {
    closeCraftOverlay(); createOfficeDoc(kind);
  } else if (button.dataset.craftOpen) {
    const book = (state.books || []).find(b => b.id === button.dataset.craftOpen);
    if (book && CRAFT_APPS.some(app => (app.kind || app.pdfWorkspace) &&
       craftProjectDocs(app.pdfWorkspace ? 'pdf' : app.kind, [book], activeFolderId || 'all').length)) {
      closeCraftOverlay(); openBookView(book.id);
    }
  }
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') closeCraftOverlay();
});

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    // The CDN can retain an unversioned script across multiple releases.
    const build = document.getElementById('settingsBuild')?.textContent.trim();
    const script = build ? 'sw.js?v=' + encodeURIComponent(build.replace(/^v(?=\d)/, '')) : 'sw.js';
    navigator.serviceWorker.register(script, { updateViaCache: 'none' }).catch(() => {});
  });
}


/* ---------- Einstellungen & Konto ----------
 * Eine Seite fuer Account, Darstellung, Sync und Liveshare. Die Inhalte
 * (Login, Sync, Live) kommen aus den vorhandenen Modulen – hier wird nur
 * geoeffnet, geschlossen und der aktive Helligkeits-Knopf markiert. */
function openSettingsPage() { FederwerkAppSettings.open(); }
function openIservSettings() {
  document.getElementById("iservOverlay")?.classList.remove("active");
  openSettingsPage();
  document.getElementById('setIserv')?.closest('.settings-section')?.scrollIntoView({ block: 'start' });
  document.getElementById('iservServer')?.focus({ preventScroll: true });
}
function closeSettingsPage() { FederwerkAppSettings.close(); }
function syncSettingsPage() { FederwerkAppSettings.sync(); }
function setSettingsScheme(s) {
  try { if (window.FederwerkThemes) window.FederwerkThemes.setScheme(s); } catch { /* optional */ }
  syncSettingsPage();
}
document.addEventListener('keydown', (e) => {
  FederwerkAppSettings.key(e);
});

/* ---------- Bibliothek: Suche und Plus-FAB ----------
 * Die Bibliothek zeigt nur noch ein Such-Icon (unten links) und ein
 * "+"-FAB (unten rechts). Die Anlege-Aktionen sind eigene Kreise
 * um den Plus-Button (siehe index.html: #libraryPlusWrap). */
function toggleLibrarySearch() {
  const dock = document.getElementById('librarySearchDock');
  const btn = document.getElementById('librarySearchToggle');
  const input = document.getElementById('librarySearch');
  if (!dock) return;
  const open = !dock.classList.contains('is-open');
  dock.classList.toggle('is-open', open);
  if (btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  if (open && input) { try { input.focus(); } catch { /* optional */ } }
}
function toggleLibraryPlus() {
  const wrap = document.getElementById('libraryPlusWrap');
  const btn = document.getElementById('libraryPlusToggle');
  if (!wrap || !btn) return;
  const open = !wrap.classList.contains('is-open');
  wrap.classList.toggle('is-open', open);
  btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  wrap.querySelectorAll(':scope > .library-fab:not(#libraryPlusToggle)').forEach(item => {
    item.setAttribute('aria-hidden', open ? 'false' : 'true');
    item.tabIndex = open ? 0 : -1;
  });
}
document.getElementById('libraryPlusToggle')?.addEventListener('click', toggleLibraryPlus);
document.getElementById('libraryPlusWrap')?.addEventListener('click', (e) => {
  const action = e.target.closest && e.target.closest('.library-fab:not(#libraryPlusToggle)');
  if (action) {
    const wrap = document.getElementById('libraryPlusWrap');
    const toggle = document.getElementById('libraryPlusToggle');
    if (wrap) wrap.classList.remove('is-open');
    if (toggle) toggle.setAttribute('aria-expanded', 'false');
  }
});
document.addEventListener('click', (e) => {
  const wrap = document.getElementById('libraryPlusWrap');
  if (!wrap || !wrap.classList.contains('is-open') || wrap.contains(e.target)) return;
  wrap.classList.remove('is-open');
  const btn = document.getElementById('libraryPlusToggle');
  if (btn) btn.setAttribute('aria-expanded', 'false');
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  const wrap = document.getElementById('libraryPlusWrap');
  if (!wrap || !wrap.classList.contains('is-open')) return;
  wrap.classList.remove('is-open');
  const btn = document.getElementById('libraryPlusToggle');
  if (btn) { btn.setAttribute('aria-expanded', 'false'); btn.focus(); }
});
document.addEventListener('click', (e) => {
  const dock = document.getElementById('librarySearchDock');
  if (dock && dock.classList.contains('is-open') && !dock.contains(e.target)) {
    // Suche bleibt offen, solange etwas getippt ist – sonst einklappen.
    const input = document.getElementById('librarySearch');
    if (!input || !input.value.trim()) {
      dock.classList.remove('is-open');
      const btn = document.getElementById('librarySearchToggle');
      if (btn) btn.setAttribute('aria-expanded', 'false');
    }
  }
});

/* Shared session timer; its floating home card is visible only while running. */
(function bindFocusTimer() {
  const panel = document.querySelector('.dashboard-timer');
  const handle = panel && panel.querySelector('.dashboard-timer-grip');
  if (!panel || !handle) return;

  const toggle = $('focusToggle');
  const clock = $('focusTime');
  // Same tab, same resolved account only. A guest invitation starts with
  // a fresh memory-only timer; no timer data is placed in a shared notebook.
  const scope = window.FederwerkScope;
  let persistence = null;
  try {
    if (scope?.active() && !/(?:^|#)guest=/.test(location.hash))
      persistence = {storage:sessionStorage, scope:scope.prefix,
        active:() => scope.active() && !window.FederwerkLive?._state?.guestToken};
  } catch { /* unavailable storage leaves the in-memory timer unchanged */ }
  const timer = FederwerkFocusTimer.create(Date.now,persistence);
  let interval;
  function updateTimer() {
    if (scope && !scope.active()) {
      if (interval) { clearInterval(interval); interval = null; }
      panel.hidden = true;
      return;
    }
    const state = timer.snapshot();
    const focusedInside = panel.contains(document.activeElement);
    panel.hidden = !state.running;
    if (state.running && panel.style.left) {
      const rect=panel.getBoundingClientRect();
      if (rect.width && rect.height) {
        panel.style.left = clamp(rect.left,0,Math.max(0,innerWidth-rect.width))+'px';
        panel.style.top = clamp(rect.top,0,Math.max(0,innerHeight-rect.height))+'px';
      }
    }
    if (panel.hidden && focusedInside && document.getElementById('viewLibrary').classList.contains('active')) $('librarySearch').focus();
    clock.textContent = FederwerkFocusTimer.format(state.value);
    toggle.textContent = state.running ? 'Ⅱ' : '▶';
    toggle.setAttribute('aria-label', state.running ? 'Timer pausieren' : 'Timer starten');
    if (!state.running && interval) { clearInterval(interval); interval = null; }
    if (state.running && !interval) interval = setInterval(updateTimer,200);
    document.dispatchEvent(new CustomEvent('federwerk:timer-update',{detail:state}));
    return state;
  }
  toggle.onclick = () => {
    timer.toggle();
    updateTimer();
  };
  $('focusReset').onclick = () => { timer.reset(); updateTimer(); };
  const dialog = document.createElement('dialog');
  dialog.className = 'focus-timer-dialog';
  dialog.setAttribute('aria-labelledby','focusTimerTitle');
  dialog.innerHTML = '<form method="dialog"><h2 id="focusTimerTitle">Timer einstellen</h2><label>Modus <select name="mode"><option value="countdown">Countdown</option><option value="stopwatch">Stoppuhr</option></select></label><div class="focus-duration"><label>Minuten <input name="minutes" type="number" min="0" max="1440" step="1" value="25" required></label><label>Sekunden <input name="seconds" type="number" min="0" max="59" step="1" value="0" required></label></div><p role="status"></p><footer><button type="button" data-cancel>Abbrechen</button><button type="submit">Übernehmen</button></footer></form>';
  document.body.append(dialog);
  const form = dialog.querySelector('form');
  const mode = form.elements.mode, minutes = form.elements.minutes, seconds = form.elements.seconds;
  const durationGroup = dialog.querySelector('.focus-duration');
  const message = dialog.querySelector('[role=status]');
  let opener = null;
  function syncMode() {
    durationGroup.hidden = mode.value === 'stopwatch';
    minutes.disabled = seconds.disabled = durationGroup.hidden;
  }
  mode.onchange = syncMode;
  form.onsubmit = e => {
    e.preventDefault();
    try {
      timer.configure(mode.value,Number(minutes.value)*60+Number(seconds.value));
      updateTimer();
      dialog.close();
    } catch (error) { message.textContent = error.message; }
  };
  dialog.querySelector('[data-cancel]').onclick = () => dialog.close();
  dialog.addEventListener('close',()=> { if(opener?.isConnected && opener.getClientRects().length) opener.focus(); opener = null; });
  window.openFocusTimerSettings = trigger => {
    if (dialog.open) return;
    opener = trigger || document.activeElement;
    const state = timer.snapshot();
    mode.value = state.mode;
    minutes.value = Math.floor(state.duration/60);
    seconds.value = state.duration%60;
    message.textContent = '';
    syncMode();
    dialog.showModal();
  };
  clock.closest('button').onclick = e => window.openFocusTimerSettings(e.currentTarget);
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  let drag = null;

  handle.addEventListener('pointerdown', (event) => {
    if (event.button !== undefined && event.button !== 0) return;
    const rect = panel.getBoundingClientRect();
    drag = {
      id: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      left: rect.left,
      top: rect.top,
      moved: false
    };
    try { handle.setPointerCapture(event.pointerId); } catch { /* capture may be unavailable */ }
  });

  handle.addEventListener('pointermove', (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < 3) return;
    drag.moved = true;
    const rect = panel.getBoundingClientRect();
    const left = clamp(drag.left + dx, 0, Math.max(0, window.innerWidth - rect.width));
    const top = clamp(drag.top + dy, 0, Math.max(0, window.innerHeight - rect.height));
    panel.style.left = `${left}px`;
    panel.style.top = `${top}px`;
    panel.style.right = 'auto';
    panel.style.bottom = 'auto';
  });

  const finish = (event) => {
    if (!drag || (event && event.pointerId !== drag.id)) return;
    drag = null;
  };
  handle.addEventListener('pointerup', finish);
  handle.addEventListener('pointercancel', finish);
  const resetPosition = () => { panel.style.left=''; panel.style.top=''; panel.style.right=''; panel.style.bottom=''; };
  handle.addEventListener('dblclick', resetPosition);
  handle.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === 'Home') { e.preventDefault(); resetPosition(); return; }
    const offset = {ArrowLeft:[-16,0],ArrowRight:[16,0],ArrowUp:[0,-16],ArrowDown:[0,16]}[e.key];
    if (!offset) return;
    e.preventDefault();
    const rect = panel.getBoundingClientRect();
    panel.style.left = clamp(rect.left+offset[0],0,window.innerWidth-rect.width)+'px';
    panel.style.top = clamp(rect.top+offset[1],0,window.innerHeight-rect.height)+'px';
    panel.style.right = panel.style.bottom = 'auto';
  });
  // Apply the restored state before the editor binds its mirrored controls.
  // Expired countdowns stay stopped across reopens; the interval is unique.
  scope?.signal?.addEventListener('abort', () => {
    if (interval) { clearInterval(interval); interval = null; }
    panel.hidden = true;
  }, {once:true});
  window.addEventListener('pageshow', () => {
    if (!scope || scope.active()) updateTimer();
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && (!scope || scope.active())) updateTimer();
  });
  updateTimer();
})();
