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
    const bar = (typeof document !== 'undefined') ? document.getElementById('conflictBanner') : null;
    if (!bar) return;
    const copies = liveConflictCopies();
    if (!copies.length) {
      bar.style.display = 'none';
      bar.innerHTML = '';
      if (conflictsOnly) conflictsOnly = false;
      return;
    }
    bar.style.display = 'flex';
    const n = copies.length;
    const label = n === 1 ? '1 Konflikt-Kopie' : n + ' Konflikt-Kopien';
    bar.innerHTML =
      '<span class="conflict-banner-dot" aria-hidden="true"></span>' +
      '<span>⚠ ' + esc(label) + ' – Sync-Konflikt, lokale Version als Kopie behalten.</span>' +
      '<span style="flex:1"></span>' +
      '<button type="button" class="mini-button' + (conflictsOnly ? ' picked' : '') + '" onclick="toggleConflictsOnly(event)" aria-label="Konflikt-Kopien anzeigen">Anzeigen</button>' +
      '<button type="button" class="mini-button" onclick="showConflictResolver()">Vergleichen und lösen</button>';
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
  const dialog = document.createElement('dialog');
  dialog.className = 'conflict-review';
  dialog.setAttribute('aria-label', 'Sync-Konflikt lösen');
  dialog.addEventListener('close', () => dialog.remove(), {once:true});
  const add = (parent, tag, text) => {
    const el = document.createElement(tag);
    el.textContent = text;
    parent.append(el);
    return el;
  };
  const button = (parent, label, action) => {
    const el = add(parent, 'button', label);
    el.type = 'button';
    el.className = 'mini-button';
    el.onclick = action;
  };
  const head = add(dialog, 'header', '');
  const caption = add(head, 'div', '');
  add(caption, 'small', 'Synchronisierung · ' + (copies.indexOf(copy) + 1) + ' von ' + copies.length);
  add(caption, 'h2', source ? 'Versionen vergleichen' : 'Lokale Kopie sichern');
  button(head, '×', () => dialog.close());
  head.lastElementChild.setAttribute('aria-label', 'Schließen');
  if (copies.length > 1) {
    const picker = add(dialog, 'select', '');
    picker.setAttribute('aria-label', 'Konflikt auswählen');
    copies.forEach(b => { add(picker, 'option', b.title).selected = b === copy; });
    picker.onchange = () => { dialog.close(); showConflictResolver(copies[picker.selectedIndex]); };
  }
  const title = copy.title.replace(/\s*\(Konflikt [^)]*\)\s*$/, '').trim() || 'Notizen';
  const describe = b => b.office?.kind || (b.drawing ? 'Zeichnung' :
    b.cards?.length ? b.cards.length + ' Karten' : b.pages.length === 1 ? '1 Seite' : b.pages.length + ' Seiten');
  const summary = add(dialog, 'section', '');
  summary.className = 'conflict-summary';
  for (const book of source ? [copy,source] : [copy]) {
    const card = add(summary, 'article', '');
    add(card, 'small', book === copy ? 'Auf diesem Gerät' : 'In der Cloud');
    add(card, 'strong', book === copy ? title : book.title);
    const date = new Date(book.updatedAt);
    add(card, 'span', describe(book) + (book.updatedAt && Number.isFinite(date.getTime()) ? ' · ' + date.toLocaleString('de-DE',{dateStyle:'short',timeStyle:'short'}) : ''));
  }
  if (!source) add(dialog, 'p', 'Das Original ist nicht zugeordnet. Du kannst diese Version als „' + title + ' (Kopie)“ behalten. Andere Dokumente bleiben unverändert.');
  const rows = sync.conflictPages(source, copy);
  function details(parent, local, cloud) {
    const box = add(parent, 'details', '');
    add(box, 'summary', 'Inhalte im Detail vergleichen');
    box.ontoggle = () => {
      if (!box.open || box.childElementCount > 1) return;
      for (const [label, value] of [['Lokal', local], ['Cloud', cloud]]) {
        add(box, 'strong', label);
        add(box, 'pre', value ? JSON.stringify(value, null, 2) : 'Fehlt');
      }
    };
  }
  if (source && !rows.length) details(dialog, sync.hashableBook(copy), sync.hashableBook(source));
  const inputs = [];
  const preview = p => p ? [p.title, ...(p.texts || []).map(t => t.text || t.content),
    (p.strokes || []).length + ' Striche', (p.images || []).length + ' Bilder'].filter(Boolean).join(' · ') : 'Fehlt';
  const canMerge = rows.some(r => r.changed);
  if (canMerge) {
    add(dialog, 'p', 'Unveränderte Seiten bleiben erhalten. Die Reihenfolge und der Titel folgen der Cloud. Zusätzliche lokale Seiten kommen ans Ende.');
    rows.forEach((row, i) => {
      if (!row.changed) return;
      const group = add(dialog, 'fieldset', '');
      add(group, 'legend', 'Seite ' + (i + 1));
      const versions = add(group, 'div', '');
      versions.className = 'conflict-versions';
      for (const [label, page, book] of [['Lokal', row.local, copy], ['Cloud', row.cloud, source]]) {
        const side = add(versions, 'div', '');
        add(side, 'strong', label);
        if (page?.strokes?.length) paintThumbCanvas(add(side, 'canvas', ''), page, book);
        add(side, 'p', preview(page));
      }
      details(group, row.local, row.cloud);
      const select = inputs[i] = add(group, 'select', '');
      select.setAttribute('aria-label', 'Version für Seite ' + (i + 1));
      add(select, 'option', 'Version wählen …').value = '';
      add(select, 'option', row.local ? 'Lokal' : 'Seite entfernen').value = 'local';
      add(select, 'option', row.cloud ? 'Cloud' : 'Seite entfernen').value = 'cloud';
      if (row.local && row.cloud) add(select, 'option', 'Beide Seiten').value = 'both';
    });
  }
  const status = add(dialog, 'p', '');
  status.setAttribute('role', 'alert');
  const actions = add(dialog, 'footer', '');
  function apply(mode, confirmed = false) {
    if (window.FederwerkSyncUI?.running) {
      status.textContent = 'Sync läuft. Bitte danach erneut anwenden.';
      return;
    }
    if (!state.books.includes(copy) || (source && !state.books.includes(source)) || before !== snapshot()) {
      status.textContent = 'Die Dateien haben sich geändert. Bitte den Vergleich neu öffnen.';
      return;
    }
    if (mode !== 'keep' && !confirmed) {
      status.textContent = ({local:'Die lokale Version ersetzt die Cloud-Version.', cloud:'Die lokale Kopie wird entfernt.', merge:'Die Seitenauswahl ersetzt beide Versionen.'})[mode];
      button(status, 'Bestätigen', () => apply(mode, true));
      button(status, 'Abbrechen', () => { status.textContent = ''; });
      return;
    }
    if (mode === 'keep') {
      copy.title = title + ' (Kopie)';
      delete copy.conflictSource;
      copy.updatedAt = Date.now();
      sync.resolveConflictCopy(copy.id);
      persistNow();
      renderLibrary();
    } else {
      if (mode === 'merge') {
        try { source.pages = sync.mergePages(rows, inputs.map(el => el.value), uid); }
        catch (err) { status.textContent = err.message; return; }
      }
      if (mode === 'local') {
        const replacement = {...copy, id:source.id, cloudRowId:source.cloudRowId, title};
        delete replacement.conflictSource;
        state.books[state.books.indexOf(source)] = replacement;
        replacement.updatedAt = Date.now();
      } else if (mode === 'merge') source.updatedAt = Date.now();
      removeLibraryBook(copy);
    }
    dialog.close();
  }
  if (source) {
    add(dialog, 'small', 'Bei Übernahme oder Zusammenführung wird die Konfliktkopie gelöscht. Die Auswahl für einzelne Seiten gilt nur für „Zusammenführen“.');
    if (canMerge) button(actions, 'Zusammenführen', () => apply('merge'));
    button(actions, 'Lokal übernehmen', () => apply('local'));
    button(actions, 'Cloud übernehmen', () => apply('cloud'));
  }
  button(actions, source ? 'Beide behalten' : 'Als eigene Datei behalten', () => apply('keep'));
  if (!source) button(actions, 'Später', () => dialog.close());
  actions.querySelector(source ? 'button:last-child' : 'button:first-child').classList.add('conflict-keep');
  dialog.append(actions);
  dialog.addEventListener('change', () => { status.textContent = ''; });
  document.body.append(dialog);
  dialog.showModal();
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
  saveInputPrefs();
  if (v && !['pen','marker','eraser'].includes(tool)) setTool('pen');
  else if (!v && tool === 'laser') setTool('pen');
  else { syncToolbar(); applyStageTouchAction(); }
  window.FederwerkUX?.toast?.(v ? 'Mit dem Finger zeichnen' : 'Mit dem Finger scrollen');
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
/* ---------- Page-Flow: Continuous Scroll (pro Pane) ----------
 * Alle Seiten eines Dokuments liegen untereinander in EINEM Scroll-Container
 * (.stage-scroll). Es wird nicht mehr geblaettert: der Nutzer scrollt, und die
 * Seite an der Fokuslinie gilt als gelesen. Die Geometrie (welche Seite, wo,
 * welcher Ausschnitt ist sichtbar) rechnet js/pageflow.js – hier nur das
 * DOM-Glue: Slots bauen, Seiten mounten, kanonische IDs umhaengen, Scroll
 * zur aktiven Seite synchronisieren.
 *
 * Zwei Invarianten, die das Ganze tragen:
 * 1. Die Hoehe kommt vom .page-slot (aspect-ratio), NICHT vom Inhalt. Mounten
 *    und Unmounten einer Seite aendert das Layout also um keinen Pixel –
 *    Scrollen bleibt dadurch rueckenlos.
 * 2. Nur die aktive Seite traegt die kanonischen IDs (#stage, #drawCanvas, …).
 *    Dadurch zeigt der gesamte Bestand, der per $(eid(...)) sucht (Canvas-
 *    Export, Liveshare-Cursor, Text-/Bild-Layer), unveraendert auf die
 *    gelesene Seite. Nachbarseiten werden ueber [data-part] addressiert.
 *
 * Geraete mit vielen Seiten: nur das Mount-Fenster um die sichtbaren Seiten
 * (plus Overscan) bekommt Canvases. Pool-Elemente werden wiederverwendet. */
const PAGE_GAP = 18;      // Luecke zwischen zwei Seiten im Stack (CSS --page-gap)
const PAGE_LEAD = 12;     // Fokuslinie: Abstand Oberkante -> "gelesene" Seite
const PAGE_OVERSCAN = 600; // Vorab rendern, bevor eine Seite in den Blick kommt
const STAGE_PARTS = ['bgLayer', 'drawCanvas', 'overlayCanvas', 'imgLayer', 'textLayer'];

function pageFlowApi() {
  try { return (typeof GrimoirePageFlow !== 'undefined') ? GrimoirePageFlow : null; }
  catch { return null; }
}
function newFlowState() {
  // viewH: Scroller-Hoehe der letzten Messung. renderAllFor() nutzt sie als
  // Aenderungsmarker und ueberspringt measureFlow(), solange sie stimmt.
  return { slots: [], mounted: new Map(), pool: [], layout: null, raf: 0, mountAll: false, ids: '', viewH: -1 };
}
const paneFlow = [newFlowState(), newFlowState()];
function flowOf(i) { return paneFlow[i === 1 ? 1 : 0]; }
function scrollerFor(i) { return $(eid('stageScroll', i)); }
function stackFor(i) { return $(eid('stageStack', i)); }

function stagePartOf(stageEl, part) {
  if (!stageEl) return null;
  if (part === 'stage') return stageEl;
  try { return stageEl.querySelector('[data-part="' + part + '"]'); } catch { return null; }
}
/* Frische Buehne ohne IDs – die IDs wandern spaeter auf die aktive Seite. */
function buildStageEl() {
  const s = document.createElement('div');
  s.className = 'stage';
  s.setAttribute('data-part', 'stage');
  s.setAttribute('data-page-id', '');
  const mk = (tag, part, cls) => {
    const el = document.createElement(tag);
    el.setAttribute('data-part', part);
    if (cls) el.className = cls;
    return el;
  };
  s.appendChild(mk('div', 'bgLayer'));
  s.appendChild(mk('canvas', 'drawCanvas'));
  s.appendChild(mk('canvas', 'overlayCanvas'));
  s.appendChild(mk('div', 'imgLayer', 'img-layer'));
  s.appendChild(mk('div', 'textLayer', 'text-layer'));
  return s;
}
/* IDs auf `stageEl` umhaengen (von der bisherigen Seite abnehmen). */
function promoteStageEl(stageEl, i) {
  if (!stageEl) return;
  const sfx = paneSuffix(i);
  ['stage', ...STAGE_PARTS].forEach(part => {
    const el = stagePartOf(stageEl, part);
    if (!el) return;
    const id = part + sfx;
    const old = document.getElementById(id);
    if (old && old !== el) old.removeAttribute('id');
    el.id = id;
  });
}
function demoteStageEl(stageEl) {
  if (!stageEl) return;
  stageEl.removeAttribute('id');
  STAGE_PARTS.forEach(part => {
    const el = stagePartOf(stageEl, part);
    if (el) el.removeAttribute('id');
  });
}
function pageIndexInPane(i, pageId) {
  const b = paneBook(i);
  if (!b || !b.pages || !pageId) return -1;
  return b.pages.findIndex(p => p.id === pageId);
}
function stageForPageId(i, pageId) { return flowOf(i).mounted.get(pageId) || null; }

/* Slot-Stack an die Seiten des Buches anpassen. Nur bei echter Aenderung
 * (Seitenanzahl/Reihenfolge) wird neu gebaut – dann darf der Scroll-Container
 * zurueck auf den Anfang, weil die alte Position meaningless ist. */
function ensureStackFor(i) {
  const stack = stackFor(i);
  if (!stack) return false;
  const f = flowOf(i);
  const b = paneBook(i);
  const pages = (b && b.pages) ? b.pages : [];
  if (f.zoomBook !== b?.id) {
    f.zoomBook = b?.id;
    f.paperZoom = 1;
    stack.style.removeProperty('--paper-scale');
  }
  const sig = pages.map(p => p.id).join('|');
  const dims = [];
  pages.forEach(p => { const d = pageDimsOf(p, b && b.paper); dims.push((d.w > 0 && d.h > 0) ? d : { w: CANVAS_W, h: CANVAS_H }); });
  const changed = (sig !== f.ids);
  if (changed) {
    // Alle Buehnen einsammeln und in den Pool legen (nicht zerstoeren: die
    // Canvas-Backing-Stores sind teuer, die Elemente werden weiterverwendet).
    f.mounted.forEach(el => {
      if (el.parentNode) el.parentNode.removeChild(el);
      f.pool.push(el);
    });
    f.mounted.clear();
    stack.innerHTML = '';
    f.slots = [];
    pages.forEach((p, k) => {
      const slot = document.createElement('div');
      slot.className = 'page-slot';
      slot.setAttribute('data-page-id', p.id || '');
      slot.style.setProperty('--slot-ar', dims[k].w + ' / ' + dims[k].h);
      stack.appendChild(slot);
      f.slots.push(slot);
    });
    f.ids = sig;
    f.layout = null;
    const sc = scrollerFor(i);
    if (sc) { try { sc.scrollTop = 0; } catch { /* ignore */ } }
  } else {
    // Seitenanzahl gleich, aber vielleicht ein anderes Format -> Slot-Hoehe
    // nachziehen, damit die Scroll-Geometrie wieder stimmt.
    for (let k = 0; k < pages.length; k++) {
      const slot = f.slots[k];
      if (!slot) continue;
      const ar = dims[k].w + ' / ' + dims[k].h;
      if (slot.style.getPropertyValue('--slot-ar') !== ar) {
        slot.style.setProperty('--slot-ar', ar);
        f.layout = null; // neu messen
      }
    }
  }
  // Seiten-Nummern und "aktiv"-Markierung (rein kosmetisch, kein Layout-Effekt).
  const cur = panePageId(i);
  for (let k = 0; k < f.slots.length; k++) {
    const slot = f.slots[k];
    const pid = pages[k] ? pages[k].id : '';
    if (slot.getAttribute('data-page-no') !== String(k + 1)) slot.setAttribute('data-page-no', String(k + 1));
    const act = pid && pid === cur ? '1' : '0';
    if (slot.getAttribute('data-active') !== act) slot.setAttribute('data-active', act);
  }
  return changed;
}

/* Scroll-Geometrie aus den tatsaechlichen Slot-Hoehen (ein Reflow-Lauf).
 * Setzt vorher --slot-max-w: die Seitenbreite folgt der Scroller-Hoehe, damit
 * jede Seite vollstaendig sichtbar ist und ein Scroll-Dreh eine Seite
 * weiterbringt statt zwei. Ohne diese Deckelung waere A4 in einem 1280er-
 * Fenster 746px breit und damit 1055px hoch – groesser als der Scroller. */
function measureFlow(i) {
  const f = flowOf(i);
  const PF = pageFlowApi();
  const sc = scrollerFor(i);
  const viewH = sc ? sc.clientHeight : 0;
  const b = paneBook(i);
  // ALLE Lesewerte VOR den Schreibwerten sammeln. Ein clientWidth nach N
  // style.setProperty erzwingt einen synchronen Reflow des Seitenstapels.
  let avail = 0;
  if (sc && sc.parentElement) { try { avail = sc.parentElement.clientWidth; } catch { avail = 0; } }
  if (viewH > 0 && b && b.pages && b.pages.length === f.slots.length) {
    let widest = 0;
    for (let k = 0; k < f.slots.length; k++) {
      const p = b.pages[k];
      if (!p) continue;
      const d = pageDimsOf(p, b.paper);
      if (!(d.w > 0) || !(d.h > 0)) continue;
      // Hoehe passt -> Breite, plus etwas Luft, damit die Seiten-Nummer
      // unterhalb des Papiers Platz hat und nicht am Rand klebt.
      const fit = Math.max(160, Math.floor(Math.min(760, (viewH - 26) * d.w / d.h)));
      f.slots[k].style.setProperty('--slot-max-w', fit + 'px');
      if (fit > widest) widest = fit;
    }
    // Scroller an die breiteste Seite heranholen: die Bildlaufleiste gehoert
    // neben das Papier, nicht an den Fensterrand 700px weiter aussen.
    if (sc && widest > 0 && avail > 0) {
      sc.style.maxWidth = sc.closest?.('.ink-editor') ? '100%' : Math.min(avail, widest + 22) + 'px';
    }
  }
  // Ein einziger Reflow-Lauf: die Slot-Hoehe folgt aus der Breite, geht also
  // nicht vorher. Vorher stand hier ein zweiter, unnoetiger Reflow dazwischen.
  const heights = f.slots.map(s => Math.max(1, s.offsetHeight || 0));
  f.viewH = viewH;
  f.layout = PF ? PF.buildLayout(heights, PAGE_GAP) : null;
  return f.layout;
}

/* Eine Seite in ihren Slot haengen und zeichnen. */
function mountSlotFor(i, k) {
  const f = flowOf(i);
  const b = paneBook(i);
  if (!b || !b.pages || k < 0 || k >= b.pages.length) return null;
  const p = b.pages[k];
  const slot = f.slots[k];
  if (!slot) return null;
  if (f.mounted.has(p.id)) return f.mounted.get(p.id);
  const el = f.pool.pop() || buildStageEl();
  slot.appendChild(el);
  el.setAttribute('data-page-id', p.id);
  f.mounted.set(p.id, el);
  paintStageEl(i, el, p);
  try { bindStageFor(i, el); } catch { /* Pointer-Bindung optional */ }
  try { bindTapGesturesFor(i, el); } catch { /* Tap-Gesten optional */ }
  try { applyTouchActionToStage(el); } catch { /* Touch-Action optional */ }
  return el;
}
function unmountPageId(i, pageId) {
  const f = flowOf(i);
  const el = f.mounted.get(pageId);
  if (!el) return;
  // Die aktive Seite bleibt immer gemountet – sie traegt die IDs.
  if (pageId === panePageId(i)) return;
  f.mounted.delete(pageId);
  if (el.id) demoteStageEl(el);
  if (el.parentNode) el.parentNode.removeChild(el);
  el.setAttribute('data-page-id', '');
  if (f.pool.length < 8) f.pool.push(el); // Pool deckeln
}

/* Sichtbares Fenster (+Overscan) mounten, alles andere ausklappen. */
function syncMountFor(i) {
  const f = flowOf(i);
  const b = paneBook(i);
  if (!b || !b.pages.length || !f.slots.length) return;
  if (!f.layout) measureFlow(i);
  let start = 0, end = f.slots.length - 1;
  const PF = pageFlowApi();
  const sc = scrollerFor(i);
  if (!f.mountAll && PF && f.layout && sc) {
    const r = PF.windowRange(f.layout, sc.scrollTop, sc.clientHeight, PAGE_OVERSCAN);
    start = r.start; end = r.end;
  }
  for (let k = start; k <= end; k++) mountSlotFor(i, k);
  // Die aktive Seite bleibt IMMER gemountet: sie traegt die kanonischen IDs
  // und ist der Anker fuer Koordinaten, Export und Undo. Nach einem Sprung
  // ueber weite Distanzen liegt sie ausserhalb des Fensters – dann wird sie
  // zusaetzlich gemountet, ohne das Fenster zu vergroessern (sonst wuerde ein
  // Sprung zu Seite 500 kurzzeitig 500 Canvases anlegen).
  const actK = pageIndexInPane(i, panePageId(i));
  if (actK >= 0 && (actK < start || actK > end)) mountSlotFor(i, actK);
  const stale = [];
  f.mounted.forEach((el, pid) => {
    const k = b.pages.findIndex(p => p.id === pid);
    if (k < start || k > end) stale.push(pid);
  });
  stale.forEach(pid => unmountPageId(i, pid));
}

/* Alles rendern, was auf einer Buehne gehoert: Papier, Hintergrund, Tinte,
 * Textfelder, Bilder. Wird beim Mounten und beim Aktivwerden benutzt. */
function paintStageEl(i, st, page) {
  if (!st || !page) return;
  const book = paneBook(i);
  applyPaperToStage(st, page, book);
  applyBgToLayer(stagePartOf(st, 'bgLayer'), page);
  renderPageCanvas(st, page, pageDimsOf(page, book && book.paper));
  // Nur die aktive Seite kann eine Auswahl tragen.
  const ui = page.id !== panePageId(i) ? {}
    : i === activePaneIdx() ? { selBox: selectedBox, selImg: selectedImg } : paneUI[i];
  renderTextInto(stagePartOf(st, 'textLayer'), page, ui.selBox || null, i);
  renderImgInto(stagePartOf(st, 'imgLayer'), page, ui.selImg || null, i);
}

/* Eine Seite zur gelesen Seite machen: Page-State setzen, IDs umhaengen, die
 * aktive Seite frisch zeichnen, Rail/Status nachziehen. Der Undo-Stapel bleibt:
 * er ist dokumentweit, und restore() springt auf die richtige Seite. */
function activatePanePage(i, pageId) {
  const key = i === 1 ? 1 : 0;
  if (!pageId) return false;
  if (panePageId(key) === pageId) return false;
  const prevPage = paneBook(key)?.pages.find(p => p.id === panePageId(key));
  const prev = stageForPageId(key, panePageId(key));
  GrimoireSplit.setPaneDoc(split, key, paneBookId(key), pageId);
  if (key === 0) state.openPageId = pageId;
  syncSplitToState();
  const ui = paneUI[key];
  // Die Auswahl gehoert zu einer Seite: bei jedem Seitenwechsel weg, egal ob
  // gescrollt, geklickt oder geblaettert wurde.
  if (ui) { ui.selBox = null; ui.selImg = null; }
  if (key === activePaneIdx()) { selectedBox = null; selectedImg = null; }
  selectedStrokeIds = []; selectedStrokePageId = null;
  try { clearOverlayFor(key); } catch { /* optional */ }
  // Seite ggf. erst mounten, damit sie die IDs uebernehmen kann.
  const st = stageForPageId(key, pageId) || mountSlotFor(key, pageIndexInPane(key, pageId));
  promoteStageEl(st, key);
  renderActiveChromeFor(key);
  if (prev && prevPage && prev !== st) {
    // Die eben verlassene Seite verliert ihre Auswahl-Markierung.
    try { renderTextInto(stagePartOf(prev, 'textLayer'), prevPage, null, key); } catch { /* ignore */ }
    try { renderImgInto(stagePartOf(prev, 'imgLayer'), prevPage, null, key); } catch { /* ignore */ }
  }
  if (key === activePaneIdx()) { try { if (typeof window !== 'undefined' && window.FederwerkPresent) window.FederwerkPresent.onPage(pageId); } catch { /* Praesentation optional */ } if (typeof window !== 'undefined') window.FederwerkVoice?.onPageChange?.(pageId); }
  return true;
}
/* Papier/Hintergrund/Tinte/Text/Bilder der aktiven Seite neu zeichnen plus
 * Rail-Markierung und Seitenformat-Anzeige. Bewusst ohne Rail-Neuaufbau –
 * das ist der teure Teil und beim Blättern unnoetig. */
function renderActiveChromeFor(i) {
  applyPaperFor(i); applyBgFor(i); renderCanvasFor(i);
  renderTextLayerFor(i); renderImgLayerFor(i);
  updateRailSelection(i);
  syncPaneChrome(i);
  markActiveSlot(i);
}
/* Kosmetische Aktiv-Markierung des Slots. Nur der zuvor aktive und der neue
 * Slot werden angefasst – bei 300 Seiten waere ein Durchlauf ueber alle Slots
 * pro Seitenwechsel spuerbar. */
function markActiveSlot(i) {
  const f = flowOf(i);
  const cur = panePageId(i);
  const b = paneBook(i);
  const pages = (b && b.pages) ? b.pages : [];
  const k = cur ? pages.findIndex(p => p.id === cur) : -1;
  const nextSlot = (k >= 0 && k < f.slots.length) ? f.slots[k] : null;
  const prevSlot = f.activeSlot || null;
  if (prevSlot === nextSlot) return;
  if (prevSlot) prevSlot.setAttribute('data-active', '0');
  if (nextSlot) nextSlot.setAttribute('data-active', '1');
  f.activeSlot = nextSlot;
}
/* Nur die Rail-Markierung an die aktive Seite anpassen (billig, kein Neuaufbau
 * aller Thumbnails) – die Thumbnails selbst bleiben unangetastet. */
function updateRailSelection(i) {
  try {
    const rail = $(eid('pageRail', i));
    if (!rail) return;
    const cur = panePageId(i);
    const byPage = rail._thumbByPage;
    if (!byPage) return;
    const next = cur ? byPage.get(cur) : null;
    const prev = rail._selectedThumb || null;
    if (prev === next) return;
    if (prev) prev.classList.remove('selected');
    if (next) next.classList.add('selected');
    rail._selectedThumb = next || null;
  } catch { /* Rail-Markierung optional */ }
}
/* Rail-Statuszeile (Seite x/y) ohne Thumbnails neu zu zeichnen. */
function syncStatusPageFor(i) {
  try {
    const st = $(eid('statusPage', i));
    if (!st) return;
    const b = paneBook(i);
    if (!b || !b.pages.length) { st.textContent = 'Seite 1/1'; return; }
    const k = b.pages.findIndex(p => p.id === panePageId(i));
    const own = PagesImport.sanitizePageSize(b.pages[k < 0 ? 0 : k].size);
    const fmt = ' · ' + (own ? PagesImport.formatLabel(own) : FederwerkPaper.resolve(b.paper).name);
    st.textContent = 'Seite ' + ((k < 0 ? 0 : k) + 1) + '/' + b.pages.length + fmt;
  } catch { /* Status optional */ }
}

/* Scrollposition -> aktive Seite. Wird aus dem scroll-Event getrieben und
 * nutzt rAF, damit ein Wheel-Sturm nicht pro Event rendert. */
function onFlowScrollFor(i) {
  const f = flowOf(i);
  if (f.raf) return;
  f.raf = requestAnimationFrame(() => { f.raf = 0; applyFlowScroll(i); });
}
function applyFlowScroll(i) {
  const key = i === 1 ? 1 : 0;
  const sc = scrollerFor(key);
  const f = flowOf(key);
  const b = paneBook(key);
  if (!sc || !b || !b.pages.length || !f.slots.length) return;
  if (!f.layout) measureFlow(key);
  const PF = pageFlowApi();
  if (!PF || !f.layout) return;
  const k = PF.pageFromScroll(f.layout, sc.scrollTop, sc.clientHeight, PAGE_LEAD);
  const p = b.pages[k];
  if (!p) return;
  // Nachgezogenes Scrollen (renderAll) ist keine Bedienung: Der andere Bereich
  // bleibt aktiv, sonst träfe „Rückgängig“ danach den falschen Verlauf.
  const auto = f.autoTop === sc.scrollTop;
  f.autoTop = null;
  if (!auto && activePaneIdx() !== key) { try { setActivePane(key, true); } catch { /* ignore */ } }
  // Reihenfolge ist wichtig: erst die neue aktive Seite setzen, DANN fenstern.
  // Sonst blockiert die noch aktive alte Seite ihren eigenen Unmount und ihre
  // Canvas bleibt fuer immer belegt.
  const changed = activatePanePage(key, p.id);
  syncMountFor(key); // nach dem Scroll: neue Seiten vorab rendern
  if (changed) { try { syncStatusPageFor(key); } catch { /* optional */ } }
  else markActiveSlot(key);
}

/* Seite in den Sichtbereich scrollen. Ohne smooth springt die Position exakt;
 * mit smooth wandert sie, und die aktive Seite folgt unterwegs dem Scroll. */
function scrollPaneToPage(i, pageId, smooth) {
  const key = i === 1 ? 1 : 0;
  const sc = scrollerFor(key);
  const b = paneBook(key);
  if (!sc || !b) return false;
  const k = pageIndexInPane(key, pageId);
  if (k < 0) return false;
  const f = flowOf(key);
  if (!f.layout) measureFlow(key);
  const PF = pageFlowApi();
  let target = 0;
  if (PF && f.layout) {
    // Steht die Seite schon an der Fokuslinie, nicht ruecken (kein Sprung,
    // wenn der Nutzer mitten in einer Seite liest).
    const derived = PF.pageFromScroll(f.layout, sc.scrollTop, sc.clientHeight, PAGE_LEAD);
    if (derived === k) { markActiveSlot(key); return false; }
    target = PF.offsetForPage(f.layout, k, sc.clientHeight, PAGE_LEAD);
  } else {
    const slot = f.slots[k];
    if (slot) { try { sc.scrollTop = slot.offsetTop - PAGE_LEAD; } catch { /* ignore */ } return true; }
  }
  try {
    if (smooth && typeof sc.scrollTo === 'function') sc.scrollTo({ top: target, behavior: 'smooth' });
    else { sc.scrollTop = target; f.autoTop = sc.scrollTop; }
  } catch { try { sc.scrollTop = target; } catch { /* ignore */ } }
  return true;
}
/* Tastatur-/Rail-Navigation: eine Seite vor/zurueck. */
function stepPanePage(i, dir) {
  const key = i === 1 ? 1 : 0;
  const b = paneBook(key);
  if (!b || !b.pages.length) return false;
  const PF = pageFlowApi();
  let pos = pageIndexInPane(key, panePageId(key));
  if (pos < 0) pos = 0;
  let next = null;
  if (PF) next = PF.neighborIndex(pos, dir, b.pages.length);
  else next = ((pos + dir >= 0 && pos + dir < b.pages.length) ? pos + dir : null);
  if (next == null) { flowBoundaryFeedback(key); return false; }
  try { if (activePaneIdx() !== key) setActivePane(key, true); } catch { /* ignore */ }
  if (activatePanePage(key, b.pages[next].id)) {
    try { syncStatusPageFor(key); } catch { /* ignore */ }
  }
  scrollPaneToPage(key, b.pages[next].id, true);
  return true;
}
/* Sprung an den ersten/letzten Seitenindex (Pos1/Ende). Weicher Scroll, damit
 * der Weg durch die Seiten sichtbar bleibt. */
function jumpToPageEdge(i, k) {
  const key = i === 1 ? 1 : 0;
  const b = paneBook(key);
  if (!b || !b.pages.length) return false;
  const idx = Math.max(0, Math.min(b.pages.length - 1, k | 0));
  const pid = b.pages[idx].id;
  try { if (activePaneIdx() !== key) setActivePane(key, true); } catch { /* ignore */ }
  if (activatePanePage(key, pid)) {
    try { syncStatusPageFor(key); } catch { /* ignore */ }
  }
  return scrollPaneToPage(key, pid, true);
}
function flowBoundaryFeedback(i) {
  try {
    const st = $(eid('statusPage', i));
    if (st) {
      st.classList.remove('edge-flash');
      void st.offsetWidth;
      st.classList.add('edge-flash');
      setTimeout(() => { try { st.classList.remove('edge-flash'); } catch { /* ignore */ } }, 450);
    }
  } catch { /* Feedback optional */ }
}

/* Der Scroller fuellt den freien Sichtbereich: alles, was Header, Toolbar und
 * Statuszeile belegen, wird abgezogen. Gemessen statt geraten, damit die
 * Breakpoints (Header bricht auf Mobil um) nicht nachgezogen werden muessen. */
function syncStageViewport() {
  try {
    const header = document.querySelector('.app-header') || document.querySelector('.header');
    const toolbar = document.querySelector('.toolbar');
    const root = document.documentElement;
    if (!root) return;
    const vh = window.innerHeight || 0;
    if (!vh) return;
    const hH = header ? Math.round(header.getBoundingClientRect().height) : 0;
    const tRect = toolbar ? toolbar.getBoundingClientRect() : null;
    const tH = tRect ? Math.round(tRect.height) : 0;
    // Das Werkzeug-Dock schwebt frei: klebt es oben, gehoert es ueber die
    // Pane-Bar in die Oberkante; unten oder mittig zaehlt seine Hoehe nur
    // fuer die Buehne, damit sie nicht unter dem Dock verschwindet.
    const dockAtTop = !tRect || tRect.top < vh / 2;
    let satTop = 0;
    try { satTop = parseFloat(getComputedStyle(root).getPropertyValue('--sat')) || 0; }
    catch { /* Safe-Area optional */ }
    const paneTop = hH + (dockAtTop ? tH : 0);
    // Oberkante fuer die klebende Pane-Bar (Buchtitel-Zeile).
    root.style.setProperty('--toolbar-bottom', Math.round(paneTop + satTop) + 'px');
    const barH = paneBarHeight();
    // railHeight() liest zwei getBoundingClientRect(). Das MUSS vor dem ersten
    // style.setProperty stehen: ein Lesezugriff nach einem Schreibzugriff
    // erzwingt im Browser einen synchronen Reflow des ganzen Seitenstapels.
    const railH = railHeight();
    // Buch-Navigationszeile (Zurueck/Split) steht im Fluss ueber der Buehne und
    // kostet Hoehe – ohne sie rutscht die Statuszeile unter das Dock.
    let navH = 0;
    try {
      const nav = document.querySelector('#viewBook .book-nav');
      if (nav) navH = Math.round(nav.getBoundingClientRect().height);
    } catch { /* Navigation optional */ }
    // 24px Reserve fuer Rahmen/Luechten, 26px fuer die Statuszeile.
    const reserve = 24 + satTop;
    const statusH = 26;
    // Das Dock kostet immer Sichtbereich – oben im Fluss, unten als Overlay.
    const avail = vh - hH - navH - tH - barH - railH - statusH - reserve;
    root.style.setProperty('--stage-h', Math.max(200, Math.round(avail)) + 'px');
  } catch { /* Viewport-Berechnung optional */ }
}
/* Hoehe, die die aufgeklappte Seiten-Vorschau der Buehne wegnimmt.
 * Nur wenn sie wirklich UEBER der Buehne steht: einspaltig (Handy) belegt
 * sie Fluss-Hoehe. Zweispaltig (Desktop) ist sie eine Seitenspalte und
 * kostet keine Hoehe – sie wurde dort faelschlich abgezogen und die Seite
 * fiel auf den Notwert von 200px (gemessen: 182px breite Seite bei
 * 298px Rail). Geometrisch geprueft statt ueber den Breakpoint, damit beide
 * Faelle stimmen. */
function railHeight() {
  try {
    const i = activePaneIdx();
    const rail = $(eid('pageRail', i));
    if (!rail || rail.classList.contains('is-collapsed')) return 0;
    const rr = rail.getBoundingClientRect();
    const h = Math.round(rr.height);
    if (!(h > 0) || h >= window.innerHeight * 0.6) return 0; // versteckt / Unsinnswert
    const st = scrollerFor(i);
    if (st) {
      const sr = st.getBoundingClientRect();
      if (rr.bottom > sr.top) return 0; // steht neben der Buehne, nicht darueber
    }
    return h;
  } catch { /* Vorschau optional */ return 0; }
}
/* Hoehe der Pane-Bar des aktiven Pane (Buchtitel/Vorlage/+ Seite). */
function paneBarHeight() {
  try {
    const i = activePaneIdx();
    const pane = $(i === 1 ? 'pane1' : 'pane0');
    const bar = pane && pane.querySelector('.pane-bar');
    if (!bar) return 0;
    // Nur im sichtbaren Zustand messen (display:none liefert 0 -> dann 0).
    const h = Math.round(bar.getBoundingClientRect().height);
    return h > 0 && h < 400 ? h : 0;
  } catch { /* Pane-Bar optional */ return 0; }
}
/* Das Fenster so ausrichten, dass die klebende Leiste direkt ueber der Buehne
 * sitzt. Ohne das schiebt der Fluss (Navigktionszeile + Pane-Bar) die Buehne
 * nach unten und das Fenster scrollt zusaetzlich zum Seiten-Scroller mit –
 * zwei Scroll-Achsen fuer eine Sache, genau das, was sich "merkwuerdig"
 * anfuehlt. Einmalig beim Oeffnen und bei Resize, nie waehrend des Lesens. */
function alignBookViewWindow() {
  try {
    const sc = scrollerFor(activePaneIdx());
    if (!sc || !openBook()) return;
    const cs = getComputedStyle(document.documentElement);
    const tb = parseFloat(cs.getPropertyValue('--toolbar-bottom')) || 0;
    const barH = paneBarHeight();
    const docTop = sc.getBoundingClientRect().top + (window.scrollY || 0);
    const want = Math.max(0, Math.round(docTop - (tb + barH + railHeight())));
    const max = Math.max(0, document.scrollingElement.scrollHeight - window.innerHeight);
    if (want > 0) window.scrollTo(0, Math.min(want, max));
  } catch { /* Ausrichtung optional */ }
}

/* Sichtbare Nachbarseiten nachziehen. Deren Inhalt kann sich aendern, ohne
 * dass sie gerade aktiv ist – Liveshare, Undo, Import, radieren. Ohne das
 * zeigte eine sichtbare Nachbarseite veralteten Inhalt, bis man weg- und
 * zurueckgescrollt hatte. Kosten: höchstens ein paar Canvas pro renderAll. */
function repaintMountedNeighbors(i) {
  const f = flowOf(i);
  const b = paneBook(i);
  if (!b || !b.pages || !f.mounted.size) return;
  const cur = panePageId(i);
  f.mounted.forEach((el, pid) => {
    if (pid === cur) return;
    const pg = b.pages.find(p => p.id === pid);
    if (!pg) return;
    try { paintStageEl(i, el, pg); } catch { /* Nachbar-Render optional */ }
  });
}
/* Eine einzelne Seite neu zeichnen, falls sie gerade gemountet ist (z.B. eine
 * fremde Aenderung aus der Live-Teilnahme). Unbekannte Seiten: kein Fehler –
 * sie werden beim Mounten ohnehin frisch gezeichnet. */
function repaintPage(pageId, bookId) {
  [0, 1].forEach(i => {
    if (bookId && paneBookId(i) !== bookId) return;
    const el = stageForPageId(i, pageId);
    if (!el) return;
    const b = paneBook(i);
    const pg = b && b.pages ? b.pages.find(p => p.id === pageId) : null;
    if (!pg) return;
    try { paintStageEl(i, el, pg); } catch { /* Render optional */ }
  });
}

/* ---------- Seiten-Vorschau ein-/ausklappen (pro Pane) ----------
 * Der Knopf steht in der Statuszeile direkt unter der Seite. Eingeklappt
 * gibt die Rail keinen Platz mehr ans Dokument: auf dem Handy ist das der
 * Unterschied zwischen ~350px und ~600px Seitenhoehe.
 *
 * Default: zu. Die Vorschau oeffnet man bewusst ueber den Seiten-Knopf in
 * der Statuszeile. Der Nutzerentscheid wird persistiert und gewinnt gegen
 * den Default, damit die Seite nicht bei jedem Rotate neu zureckfaellt. */
const RAIL_LS_PREFIX = 'federwerkRailOpen';
const paneRailOpen = { 0: null, 1: null }; // null = noch nicht entschieden
function railStorageKey(i) { return RAIL_LS_PREFIX + (i === 1 ? '1' : '0'); }
function railDefaultOpen() { return window.innerWidth >= 740; }
function railOpenState(i) {
  const key = i === 1 ? 1 : 0;
  let stored = null;
  try {
    if (typeof localStorage !== 'undefined') stored = localStorage.getItem(railStorageKey(key));
  } catch { /* Speicher optional */ }
  if (stored != null) return !(stored === '0' || stored === 'false');
  return railDefaultOpen();
}
function setRailOpen(i, open) {
  const key = i === 1 ? 1 : 0;
  paneRailOpen[key] = !!open;
  const rail = $(eid('pageRail', key));
  if (rail) rail.classList.toggle('is-collapsed', !open);
  const btn = $(eid('railToggle', key));
  if (btn) {
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    btn.title = open ? 'Seiten-Vorschau ausblenden' : 'Seiten-Vorschau einblenden';
  }
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(railStorageKey(key), open ? '1' : '0');
  } catch { /* Speicher optional */ }
  // Die Rail nimmt Platz aus dem Sichtbereich, deshalb neu vermessen – sonst
  // steht die Statuszeile unter dem Rand (Rail waere horizontal, hoeher) bzw.
  // bleibt die Seite schmaler als die neu frei gewordene Hoehe.
  // Die Breite folgt bewusst der Hoehe (Seite passt komplett auf den
  // Sichtbereich); frei werdende Desktop-Breite ist einfach Schreibtisch-
  // Flaeche und vergroessert die Seite nicht. Das Canvas-Backing muss nicht
  // neu gebaut werden – es haengt an den Seiten-Einheiten, nicht an der
  // CSS-Groesse.
  try { syncStageViewport(); } catch { /* Viewport-Berechnung optional */ }
  try {
    [0, 1].forEach(k => {
      if (k === 1 && !splitEnabled()) return;
      measureFlow(k);
      syncMountFor(k);
    });
  } catch { /* Neuvermessen optional */ }
  return !!open;
}
function toggleRail(i, ev) {
  if (ev) { try { ev.stopPropagation(); } catch { /* ignore */ } }
  const key = i === 1 ? 1 : 0;
  if (paneRailOpen[key] == null) paneRailOpen[key] = railDefaultOpen();
  return setRailOpen(key, !paneRailOpen[key]);
}
function applyRailState() {
  [0, 1].forEach(key => {
    paneRailOpen[key] = railOpenState(key);
    const rail = $(eid('pageRail', key));
    if (rail) rail.classList.toggle('is-collapsed', !paneRailOpen[key]);
    const btn = $(eid('railToggle', key));
    if (btn) btn.setAttribute('aria-expanded', paneRailOpen[key] ? 'true' : 'false');
  });
}
function bindRailToggle() {
  [0, 1].forEach(key => {
    const btn = $(eid('railToggle', key));
    if (!btn || btn._railBound) return;
    btn._railBound = true;
    btn.addEventListener('click', (ev) => { try { toggleRail(key, ev); } catch { /* ignore */ } });
  });
}

/* Druck: alle Seiten ausgeben, nicht nur das Mount-Fenster. */
function setFlowMountAll(on) {
  [0, 1].forEach(i => {
    const f = flowOf(i);
    f.mountAll = !!on;
    if (on) {
      const b = paneBook(i);
      if (b) for (let k = 0; k < b.pages.length; k++) mountSlotFor(i, k);
    } else {
      syncMountFor(i);
      promoteStageEl(stageForPageId(i, panePageId(i)), i);
    }
  });
}

/* Ereignisse des Scrollers: scroll -> aktive Seite, pointerdown -> Seite unter
 * dem Finger aktivieren (Capture, damit Textbox-/Greif-Handler, die auf
 * currentPage() zugreifen, bereits die richtige Seite sehen). */
function bindPaperZoom(sc, i) {
  let pinch = null;
  const fingers = e => Array.from(e.touches).filter(t => t.touchType !== 'stylus' && sc.contains(t.target));
  function geometry([a,b]) {
    const rect = sc.getBoundingClientRect();
    return {x:(a.clientX+b.clientX)/2-rect.left, y:(a.clientY+b.clientY)/2-rect.top,
      distance:Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY)};
  }
  function anchor(start) {
    const frame = sc.getBoundingClientRect();
    const flow = flowOf(i);
    const slot = flow.slots.find(node => node.getBoundingClientRect().bottom >= start.y + frame.top);
    if (!slot) return null;
    const rect = slot.getBoundingClientRect();
    return {start,slot,zoom:flow.paperZoom || 1,
      u:(start.x+frame.left-rect.left)/rect.width,v:(start.y+frame.top-rect.top)/rect.height};
  }
  function applyZoom({slot,u,v}, now, requested) {
    const flow = flowOf(i);
    const scale = Math.max(1,Math.min(4,requested));
    if (scale !== flow.paperZoom) {
      flow.paperZoom = scale;
      stackFor(i).style.setProperty('--paper-scale',String(scale));
      measureFlow(i);
    }
    const rect = slot.getBoundingClientRect(), frame = sc.getBoundingClientRect();
    sc.scrollLeft += rect.left-frame.left+u*rect.width-now.x;
    sc.scrollTop += rect.top-frame.top+v*rect.height-now.y;
    onFlowScrollFor(i);
  }
  sc.addEventListener('wheel', e => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    const frame = sc.getBoundingClientRect();
    const point = {x:e.clientX-frame.left,y:e.clientY-frame.top};
    const origin = anchor(point);
    if (!origin) return;
    const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? frame.height : 1);
    applyZoom(origin,point,origin.zoom*Math.exp(-delta*.002));
  }, {passive:false});
  sc.addEventListener('touchstart', e => {
    const touches = fingers(e);
    pinch = null;
    if (touches.length !== 2 || drawing?.pointerType === 'pen') return;
    const start = geometry(touches);
    if (start.distance < 1) return;
    pinch = anchor(start);
    if (!pinch) return;
    if (e.cancelable) e.preventDefault();
  }, {passive:false});
  sc.addEventListener('touchmove', e => {
    if (!pinch || !pinch.slot.isConnected || drawing?.pointerType === 'pen') return;
    const touches = fingers(e);
    if (touches.length !== 2) return;
    if (e.cancelable) e.preventDefault();
    const now = geometry(touches);
    const {start,zoom} = pinch;
    if (!pinch.moved && Math.abs(now.distance-start.distance)<6 && Math.hypot(now.x-start.x,now.y-start.y)<6) return;
    if (!pinch.moved) {
      for (const touch of touches) touch.target.closest?.('.stage')?.dispatchEvent(new Event('paperzoom'));
      pinch.moved = true;
    }
    applyZoom(pinch,now,zoom*now.distance/start.distance);
  }, {passive:false});
  for (const type of ['touchend','touchcancel']) sc.addEventListener(type,()=>{pinch=null;});
}

function bindFlowFor(i) {
  const sc = scrollerFor(i);
  if (!sc || sc._flowBound) return;
  sc._flowBound = true;
  if (sc.closest('.ink-editor')) bindPaperZoom(sc,i);
  sc.addEventListener('scroll', () => { try { onFlowScrollFor(i); } catch { /* ignore */ } }, { passive: true });
  sc.addEventListener('pointerdown', (ev) => {
    if (ev.pointerType === 'touch' && drawing?.pointerType === 'pen') return;
    try {
      const slot = ev.target && ev.target.closest ? ev.target.closest('.page-slot') : null;
      if (!slot) return;
      const pid = slot.getAttribute('data-page-id');
      if (!pid || pid === panePageId(i)) return;
      if (activePaneIdx() !== i) setActivePane(i, true);
      activatePanePage(i, pid);
    } catch { /* Seitenwechsel beim Tippen optional */ }
  }, true);
}
function bindFlow() { bindFlowFor(0); bindFlowFor(1); }

let undoStack = [], redoStack = [];
let pendingStep = null; // laufender Schritt, siehe startStep()
let drawing = null, selectedBox = null, selectedImg = null;
let selectedStrokeIds = [], selectedStrokePageId = null;
let saveTimer = null, lastLibraryWrite;
async function flushLibraryBeforeSwitch() {
  await window.federwerkReady;
  // A passive tab must not overwrite edits saved by the active tab on logout.
  if (saveTimer || libraryWriteFailed || libraryRevision !== contentRevision()) persistNow('sync');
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
  const mb = Math.round((IMPORT_LIMITS[kind] || 0) / (1024 * 1024));
  const msg = 'Import abgelehnt: ' + (name || 'Datei') + ' überschreitet ' + mb + ' MB.';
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
    for (const [id, value] of Object.entries(previous)) {
      if (value?.deleted && !mirror[id]) mirror[id] = value;
    }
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
let libraryRevision;
// Der letzte Schreibversuch ist gescheitert: der aktuelle Stand ist noch nicht gesichert.
let libraryWriteFailed = false;
function contentRevision() {
  return JSON.stringify([state.books.map(b => [b.id, b.updatedAt, b.title, b.folderId]), state.folders]);
}
// Accountless guest books are temporary views, not part of the local library.
function permanentBooks(books) { return (books || []).filter(b => !b?._guestSession); }
function guestExportDenied(book) {
  if (!book?._guestSession) return false;
  setSaveStatus('Gastansicht: Export oder Kopie nicht verfügbar');
  return true;
}
function persistNow(origin) {
  clearTimeout(saveTimer);
  saveTimer = null;
  let foreign = null;
  try {
    foreign = GrimoireStore.mergeOtherTab?.(state);
    const next = contentRevision();
    if (origin !== 'sync' && libraryRevision !== next && typeof window !== 'undefined') {
      window.dispatchEvent?.(new CustomEvent('federwerk:local-change'));
    }
    libraryRevision = next;
    syncSplitToState();
    ensureFoldersLocal();
    pushFoldersToMirror();
    // Nur der jüngste Versuch zählt: ein älterer Erfolg verdeckt keinen neueren Fehlschlag.
    let pendingWrite;
    try { pendingWrite = Promise.resolve(GrimoireStore.saveNow(state)); }
    catch (error) { pendingWrite = Promise.reject(error); }
    const write = pendingWrite.then(() => {
      if (lastLibraryWrite === write) {
        libraryWriteFailed = false;
        setSaveStatus(GrimoireStore.backupOnly() ? '⚠ Nur als Zweitkopie gespeichert – bitte neu laden' : 'Lokal gespeichert');
        // Nur der juengste erfolgreiche Save darf einen angehaltenen Kontowechsel fortsetzen.
        if (globalThis.FederwerkScope && !globalThis.FederwerkScope.active()) {
          void globalThis.FederwerkScope.leave?.();
        }
      }
      return true;
    }, () => {
      if (lastLibraryWrite === write) { libraryWriteFailed = true; setSaveStatus('⚠ Speichern fehlgeschlagen'); }
      return false;
    });
    lastLibraryWrite = write;
  } catch {
    // Auch ein synchroner Fehler vor saveNow() ist der neueste Versuch. Ein
    // älterer, noch laufender Write darf ihn später nicht als Erfolg markieren.
    lastLibraryWrite = Promise.resolve(false);
    libraryWriteFailed = true;
    setSaveStatus('⚠ Speicher voll (Bilder verkleinern)');
  }
  if (foreign?.size) showOtherTabChanges(foreign);
  return lastLibraryWrite;
}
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
  libraryRevision = contentRevision();
  if (state.books.some(b => changed.has(b.id) && /\(Konflikt /.test(b.title || ''))) {
    window.FederwerkUX?.toast?.('In zwei Tabs gleichzeitig bearbeitet: Beide Fassungen sind gespeichert, eine als Konfliktkopie in der Bibliothek.');
  }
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
if (typeof GrimoireStore !== 'undefined') GrimoireStore.onMerged = showOtherTabChanges;
if (typeof window !== 'undefined') window.addEventListener?.('storage', e => {
  if (e.key && e.key.endsWith(GrimoireStore.STAMP_KEY)) void adoptOtherTab();
});
function persistSoon() {
  setSaveStatus('● speichern…');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(persistNow, 400);
}
function setSaveStatus(t) { const el = $('statusSave'); if (el) el.textContent = t; }

/* ---------- Modell ---------- */
function newPage() { return { id: uid(), strokes: [], texts: [], images: [], bg: null }; }
// Neue Dokumente und Importe landen im gerade geöffneten Ordner.
function currentFolderId() {
  return (state.folders || []).some(f => f.id === activeFolderId) ? activeFolderId : null;
}
function newBook(title, kind) {
  const b = { id: uid(), title: title || 'Neues Buch', kind: (kind === 'flashcards' ? 'flashcards' : 'notebook'), paper: 'dots-a4', updatedAt: Date.now(), folderId: currentFolderId(), pages: [newPage()] };
  // SPEC-31 light: Suchsprache pro Buch (book.lang, Default Gerätesprache/'de').
  b.lang = GrimoireInkIndex.defaultLang();
  // Karteikarten-Deck (js/flashcards.js): cards[] + deckOptions, 1 Notizseite bleibt.
  if (b.kind === 'flashcards') FederwerkFlashcards.ensureDeck(b);
  return b;
}
/* Karteikarten-Deck anlegen: landet wie ein Notizbuch in Ordner/Bibliothek, öffnet die Deck-Ansicht. */
function createFlashDeck() {
  const b = newBook('Neues Deck ' + (state.books.filter(x => x && x.kind === 'flashcards').length + 1), 'flashcards');
  state.books.unshift(b);
  globalThis.posthog?.capture('document_created', { kind: 'flashcards' });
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
  let max = 0;
  for (const b of (state.books || [])) {
    if (!isOfficeDoc(b) || b.office.kind !== kind) continue;
    const m = String(b.title || '').match(new RegExp('^' + label + '\\s+(\\d+)$'));
    if (m) max = Math.max(max, parseInt(m[1], 10));
    else if (String(b.title || '').trim() === label) max = Math.max(max, 1);
  }
  return max + 1;
}
/* Office-Dokument anlegen und direkt im Editor öffnen. */
function createOfficeDoc(kind) {
  const k = (kind === 'sheet' || kind === 'slides' || kind === 'web') ? kind : 'doc';
  const label = FederwerkOfficeDoc.kindLabel(k);
  const b = FederwerkOfficeDoc.create(k, label + ' ' + nextOfficeNumber(k, label));
  b.folderId = currentFolderId();
  state.books.unshift(b);
  globalThis.posthog?.capture('document_created', { kind: k });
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
    let pointCount = 0;
    for (const stroke of strokes) {
      if (!stroke || typeof stroke.id !== 'string' || !stroke.id || stroke.tool !== 'pen'
        || !/^#[0-9a-f]{6}$/i.test(stroke.color) || !Number.isFinite(stroke.size)
        || stroke.size < 0.3 || stroke.size > 12 || !Array.isArray(stroke.points) || !stroke.points.length)
        throw new Error('Die Strichvorschau ist ungültig.');
      for (const point of stroke.points) {
        if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)
          || point.x < 0 || point.x > dims.w || point.y < 0 || point.y > dims.h
          || !Number.isFinite(point.p) || point.p < 0 || point.p > 1)
          throw new Error('Ein Strich liegt außerhalb der Seite oder enthält ungültige Punkte.');
        if (++pointCount > 50000) throw new Error('Die Vorschau enthält zu viele Punkte.');
      }
    }
    snapshot();
    page.strokes.push(...strokes);
    sealStep();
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
        globalThis.posthog?.capture('document_created', { kind: 'drawing', from_file: Boolean(file) });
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
  globalThis.posthog?.capture('document_created', { kind: 'notebook' });
  persistNow(); renderLibrary();
  openBookView(b.id);
}
async function deleteBook(id, ev) {
  if (ev) ev.stopPropagation();
  const b = state.books.find(x => x.id === id); if (!b) return;
  const ok = await FederwerkDialog.confirm('„' + (b.title || 'Unbenannt') + '“ wirklich löschen?', { title: 'Buch löschen', danger: true }).catch(() => false);
  if (!ok) return;
  removeLibraryBook(b);
  globalThis.posthog?.capture('document_deleted', { kind: b.office?.kind || (b.drawing ? 'drawing' : b.kind || 'notebook') });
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
async function createFolderUI(parentId) {
  if (parentId === undefined && activeFolderId !== 'unsorted' && activeFolderId !== 'all') parentId = activeFolderId;
  const pid = (typeof parentId === 'string' && parentId) ? parentId : null;
  let pname = '';
  if (pid) {
    const pf = (state.folders || []).find(x => x && x.id === pid);
    if (!pf) return;
    pname = ' in „' + (pf.name || '') + '“';
  }
  let name = await FederwerkDialog.prompt('Neuer Ordner' + pname + ' – Name:', '', { title: 'Neuer Ordner', maxLength: 60 });
  if (name === null) return;
  name = String(name || '').trim();
  if (!name) return;
  try {
    const f = GrimoireFolders.createFolder(state.folders, name, pid);
    if (!f) return;
    persistNow();
    $('librarySearch').value = '';
    libraryMode = 'folders';
    setActiveFolderId(f.id);
    renderLibrary();
  } catch (e) { alert('Ordner konnte nicht angelegt werden.'); }
}
async function promptRenameFolder(id) {
  const f = (state.folders || []).find(x => x && x.id === id);
  if (!f) return;
  let name = await FederwerkDialog.prompt('Ordner umbenennen:', f.name || '', { title: 'Ordner umbenennen', maxLength: 60 });
  if (name === null) return;
  name = String(name || '').trim();
  if (!name) return;
  GrimoireFolders.renameFolder(state.folders, id, name);
  persistNow(); renderLibrary();
}
async function deleteFolderUI(id, ev) {
  if (ev) ev.stopPropagation();
  const f = (state.folders || []).find(x => x && x.id === id);
  if (!f) return;
  const n = GrimoireFolders.getDescendants(state.folders, id).length;
  const extra = n ? ' (inkl. ' + n + ' Unterordner)' : '';
  const ok = await FederwerkDialog.confirm('Ordner „' + (f.name || '') + '“' + extra + ' löschen? Bücher bleiben erhalten (werden zu „Unsortiert“).', { title: 'Ordner löschen', danger: true }).catch(() => false);
  if (!ok) return;
  const before = state.folders.map(folder => folder.id);
  const assigned = state.books.filter(book => book.folderId);
  GrimoireFolders.deleteFolder(state, id);
  for (const fid of before) if (!state.folders.some(folder => folder.id === fid)) removedFolders.add(fid);
  for (const book of assigned) if (!book.folderId) book.updatedAt = Date.now();
  persistNow(); renderLibrary();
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
/* ---------- Papier-Vorlagen (js/paper-templates.js, Buch-weit) ----------
 * book.paper = Template-ID (kanonisch, z. B. 'grid-a4'). Legacy-IDs
 * ('' | 'lined' | 'grid') werden beim Setzen/Laden normalisiert, rendern
 * aber auch unnormalisiert korrekt (FederwerkPaper.resolve als Fallback).
 * Maße: Template-Wechsel schreibt page.size auf template-folgende Seiten
 * (Seiten mit eigenem Bild-/PDF-Format bleiben unangetastet); Strokes
 * werden proportional umgerechnet. KEIN pro-Seite-Template-Override
 * (bewusst: ein Design pro Buch, ein Format pro Seite via page.size). */
function stampPageSizeForBook(p, bookPaper) {
  const s = FederwerkPaper.sizeForTemplateId(bookPaper);
  if (s) p.size = s;
  else delete p.size;
}
function setPaper(v) {
  const b = openBook(); if (!b) return;
  const id = FederwerkPaper.normalizeId(v);
  const oldDims = FederwerkPaper.dimsFor(b.paper), newDims = FederwerkPaper.dimsFor(id);
  b.paper = id;
  // Maße auf template-folgende Seiten übertragen (PDF-/Bildseiten behalten
  // ihr Format); Strokes proportional mitnehmen wie bei setPageSize.
  if (oldDims.w !== newDims.w || oldDims.h !== newDims.h) {
    const track = trackPages();
    const targetSize = FederwerkPaper.sizeForTemplateId(id); // null = A4-Default -> nicht persistieren
    b.pages.forEach(p => {
      if (!p || !FederwerkPaper.followsTemplate(p, oldDims)) return;
      p.strokes = PagesImport.retargetStrokes(p.strokes, oldDims, newDims);
      if (targetSize) p.size = { w: targetSize.w, h: targetSize.h };
      else delete p.size;
    });
    track();
  }
  touchBook(); persistSoon(); renderAll();
}
/* ---------- Seitenformat (unterschiedlich große Seiten in einem Dokument) ----------
 * v: '__auto' (Buchvorlage folgen, size löschen), Preset-Key
 * ('a4p'|'a4l'|'square'), {w,h} oder '__custom' (No-op, nur Anzeige).
 * Persistiert wird size nur bei Abweichung von der Buchvorlage (sonst
 * folgen = löschen) – Altbestand bleibt schlank. Beschriebene Seiten werden
 * proportional umgerechnet (Strokes; Texte/Bilder sind normiert und folgen
 * automatisch). GoodNotes-Seiten bleiben A4 (Import-Mapping ist fix A4). */
function setPageSize(v) {
  const b = openBook(); const p = currentPage(); if (!b || !p) return;
  if (v === '__custom') { syncPaneChrome(activePaneIdx()); return; }
  const tpl = FederwerkPaper.dimsFor(b.paper);
  // sanitizePageSize liefert für A4 hoch null.
  const to = (v === '__auto' || v == null) ? tpl : PagesImport.sanitizePageSize(v) || { w: CANVAS_W, h: CANVAS_H };
  const size = (to.w === tpl.w && to.h === tpl.h) ? null : to;
  const from = pageDimsOf(p, b.paper);
  const sameDims = from.w === to.w && from.h === to.h;
  if (sameDims && (size ? p.size && p.size.w === size.w && p.size.h === size.h : !p.size)) {
    syncPaneChrome(activePaneIdx());
    return;
  }
  const track = trackPages();
  if (!sameDims) p.strokes = PagesImport.retargetStrokes(p.strokes, from, to);
  if (size) p.size = { w: size.w, h: size.h };
  else delete p.size;
  track();
  touchBook(); persistSoon(); renderAll();
}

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
  sealStep(); // ab jetzt aendert der andere Bereich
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
  sealStep();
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
  ['bookSelect', 'bookSelectB'].forEach((id, i) => {
    const sel = $(id); if (!sel) return;
    if (document.activeElement === sel) return; // offenes Dropdown nicht zerlegen
    const cur = paneBookId(i);
    sel.innerHTML = state.books.map(b => '<option value="' + esc(b.id) + '"' + (b.id === cur ? ' selected' : '') + '>' + esc(b.title || 'Unbenannt') + '</option>').join('')
      || '<option value="">– keine Bücher –</option>';
    sel.value = cur || '';
  });
}
function syncPaneChrome(i) {
  const b = paneBook(i);
  const t = $(i === 1 ? 'bookTitleB' : 'bookTitle');
  const ps = $(i === 1 ? 'paperSelectB' : 'paperSelect');
  if (t && document.activeElement !== t) t.value = b ? (b.title || '') : '';
  if (ps) {
    // Optionen aus dem Vorlagen-Katalog (Single Source of Truth: js/paper-templates.js)
    if (!ps.dataset.paperBuilt) {
      ps.innerHTML = FederwerkPaper.groups().map(g =>
        '<optgroup label="' + esc(g.label) + '">' + g.items.map(o =>
          '<option value="' + esc(o.id) + '">' + esc(o.name) + '</option>').join('') + '</optgroup>'
      ).join('');
      ps.dataset.paperBuilt = '1';
    }
    ps.value = FederwerkPaper.normalizeId((b && b.paper) || '');
  }
  // Seitenformat-Select: eigenes Format (Preset/Custom) oder Buchvorlage (auto).
  // Ohne eigenes size folgt die Seite der Vorlage -> '__auto' zeigen.
  const fs = $(i === 1 ? 'pageFormatB' : 'pageFormat');
  if (fs && document.activeElement !== fs) {
    try {
      const p = panePage(i);
      const own = PagesImport.sanitizePageSize(p && p.size);
      let customOpt = fs.querySelector('option[data-custom="1"]');
      if (!own) {
        if (customOpt) customOpt.remove();
        fs.value = '__auto';
      } else {
        const m = PagesImport.matchPageFormat(own);
        if (!m) {
          const label = 'Bildformat ' + own.w + '×' + own.h;
          if (!customOpt) {
            customOpt = document.createElement('option');
            customOpt.setAttribute('data-custom', '1');
            fs.insertBefore(customOpt, fs.firstChild);
          }
          customOpt.value = '__custom';
          customOpt.textContent = label;
          fs.value = '__custom';
        } else {
          if (customOpt) customOpt.remove();
          fs.value = m;
        }
      }
    } catch { /* Format-Select optional */ }
  }
}
function applySplitLayout() {
  const on = splitEnabled();
  document.body.classList.toggle('split-on', on);
  const p0 = $('pane0'), p1 = $('pane1'), div = $('splitDivider');
  const tgl = $('splitToggle'), swp = $('splitSwap'), cls = $('splitClose'), rw = $('splitRatioWrap');
  if (p1) p1.style.display = on ? '' : 'none';
  if (div) div.style.display = on ? '' : 'none';
  if (swp) swp.style.display = on ? '' : 'none';
  if (cls) cls.style.display = on ? '' : 'none';
  if (rw) rw.style.display = on ? '' : 'none';
  if (tgl) tgl.classList.toggle('picked', on);
  const ratio = (split && typeof split.ratio === 'number') ? split.ratio : 0.5;
  if (p0) p0.style.flexGrow = String(Math.round(ratio * 100));
  if (p1) p1.style.flexGrow = String(Math.round((1 - ratio) * 100));
  const ratioInput = $('splitRatio');
  if (ratioInput) ratioInput.value = String(Math.round(ratio * 100));
  [0, 1].forEach(i => {
    const el = $(i === 1 ? 'pane1' : 'pane0');
    if (el) el.classList.toggle('active', activePaneIdx() === i && (i === 0 || on));
  });
  syncBookSelects();
  syncPaneChrome(0); syncPaneChrome(1);
}

/* Stabile Pastellfarbe pro Ordnerkarte in der Bibliothek. */
const FOLDER_TINTS = ['#aecbe8', '#e8b8c8', '#c9bce8', '#b8d8b8', '#e8c8a8', '#efdcae'];
function folderTint(id) {
  const s = String(id || '');
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return FOLDER_TINTS[h % FOLDER_TINTS.length];
}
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

function libraryEmptyState(searched, conflicts, folder) {
  const title = searched ? 'Keine Treffer' : conflicts ? 'Keine Konfliktkopien' :
    folder ? 'Dieser Ordner ist leer' : 'Noch keine Dateien';
  const actions = searched
    ? '<button type="button" onclick="clearLibraryQuery()">Suche leeren</button>'
    : conflicts
      ? '<button type="button" onclick="toggleConflictsOnly(event)">Filter entfernen</button>'
      : `<button type="button" onclick="createNotebook()">Neues Notizbuch</button>
         <button type="button" onclick="document.getElementById('libraryImport').click()">Importieren</button>`;
  return `<section class="library-empty library-start">
    <svg aria-hidden="true" class="ico"><use href="#${searched ? 'i-solid-search' : folder ? 'i-folder' : 'i-outline-file'}"/></svg>
    <h3 role="status">${title}</h3>
    <div>${actions}</div>
  </section>`;
}

function renderLibrary() {
  ensureFoldersLocal();
  renderConflictBanner();
  const searchEl = $('librarySearch');
  const rawQ = ((searchEl && searchEl.value) || '');
  const q = rawQ.toLowerCase();
  const grid = $('libraryGrid');
  if (!grid) return;
  if (libraryMode === 'iserv') {
    renderLibraryTools([], false);
    renderDashboardRecent();
    $('folderTrail').replaceChildren();
    FederwerkIserv.renderWorkspace(grid, $('folderTrail'), rawQ);
    return;
  }
  // Ordner-Filter zuerst (dann Suche darüber) – inkl. Unterordner (OS-artig)
  let scoped = state.books || [];
  if (activeFolderId !== 'all') {
    scoped = rawQ.trim() ? GrimoireFolders.filterBooksTree(scoped, activeFolderId, state.folders)
      : GrimoireFolders.filterBooks(scoped, activeFolderId);
  }
  if (conflictsOnly) {
    const ids = new Set(liveConflictCopies().map(b => b.id));
    scoped = scoped.filter(b => ids.has(b.id));
  }
  const searched = !!rawQ.trim();
  // SPEC-07 light: Query-Sprache (OR/-/""/file:/path:/tag:/task-todo:/task-done:)
  // filtert + rankt; Badge/Snippet-Anzeige weiter via InkIndex. Reine
  // Text-Einfachqueries laufen weiter über den Index (unverändert).
  // Syntaxfehler -> Index-Ergebnis, kein Crash.
  let parsed = null, queryLang = false;
  try {
    if (searched) {
      parsed = GrimoireSearch.parseQuery(rawQ);
      queryLang = !!(parsed && !parsed.isEmpty &&
        (parsed.groups.length > 1 || parsed.terms.some(t => t.field !== 'text' || t.negated || t.phrase)));
    }
  } catch { parsed = null; queryLang = false; }
  let matches;
  if (queryLang) {
    let ranked = [];
    try { ranked = GrimoireSearch.rankBooks(scoped, parsed); } catch { ranked = []; }
    matches = ranked.map(r => {
      let kind = 'none', snippet = '';
      try {
        const t = parsed.terms.find(x => !x.negated && x.field === 'text' && x.value);
        const mm = GrimoireInkIndex.matchBook(r.book, t ? t.value : '');
        if (mm && mm.kind && mm.kind !== 'none') { kind = mm.kind; snippet = mm.snippet || ''; }
      } catch { /* Anzeige-Only: Badge bleibt aus */ }
      return { book: r.book, match: kind, snippet };
    });
  } else matches = GrimoireInkIndex.searchBooks(scoped, rawQ);
  // SPEC-07 light: Treffer-Zähler bei aktiver Query (klein, im Grid-Header).
  const counterHtml = searched
    ? '<div style="font-size:12px;opacity:.75;margin-bottom:8px">' + matches.length + ' Treffer für &bdquo;' + esc(rawQ.trim().slice(0, 80)) + '&ldquo;</div>'
    : '';
  // Hinweise sind keine Karten: als eigener Block ueber dem Grid-Raster, sonst
  // belegt der Text die erste Rasterzelle und die erste Buchkarte rutscht
  // in die zweite Spalte.
  const hintsHtml = counterHtml ? '<div class="library-hints">' + counterHtml + '</div>' : '';
  let childFolders = [];
  if (!searched && !conflictsOnly && libraryMode !== 'files' && activeFolderId !== 'unsorted') {
    childFolders = GrimoireFolders.childrenOf(state.folders, activeFolderId === 'all' ? null : activeFolderId);
  }
  // Ordner-Zähler für Explorer-Karten.
  const counts = GrimoireFolders.countSubtree(state.books, state.folders);
  const folderCards = childFolders.map(f => {
    const n = counts.byId[f.id] || 0;
    return '<button type="button" class="explorer-folder-card" data-folder-id="' + esc(f.id) + '" style="--folder-tint:' + folderTint(f.id) + '" ondblclick="openFolderFromLibrary(\'' + jsArg(f.id) + '\',event)" onclick="setActiveFolder(\'' + jsArg(f.id) + '\',event)" title="Ordner öffnen – ziehen zum Verschieben">'
      + '<span class="explorer-folder-icon" aria-hidden="true"><svg class="ico" aria-hidden="true"><use href="#i-folder"/></svg></span>'
      + '<span class="explorer-folder-name">' + esc(f.name || 'Ordner') + '</span>'
      + '<span class="explorer-folder-count">' + n + ' Dokument' + (n === 1 ? '' : 'e') + '</span>'
      + '</button>';
  }).join('');
  if (!searched && !conflictsOnly && activeFolderId === 'all' && libraryMode !== 'files') matches = [];
  // Filter nach Dokumentart und Sortierung (Leiste ueber dem Raster).
  if (!matches.some(m => bookKind(m.book) === libraryKind)) libraryKind = 'all';
  renderLibraryTools(matches, searched);
  if (libraryKind !== 'all') matches = matches.filter(m => bookKind(m.book) === libraryKind);
  if (!searched) matches = sortLibraryMatches(matches, librarySort);
  if (!matches.length) {
    grid.innerHTML = hintsHtml + (folderCards
      ? '<div class="explorer-section-label">Ordner</div><div class="explorer-folder-grid">' + folderCards + '</div>'
        + '<div class="explorer-empty">' + (activeFolderId === 'all' ? 'Keine Dokumente vorhanden.' : 'Dieser Ordner ist leer.') + '</div>'
      : libraryEmptyState(searched, conflictsOnly, activeFolderId !== 'all'));
    renderDashboardRecent();
    return;
  }
  grid.innerHTML = hintsHtml
    + (folderCards ? '<div class="explorer-section-label">Ordner</div><div class="explorer-folder-grid">' + folderCards + '</div>' : '')
    + (folderCards ? '<div class="explorer-section-label">Dokumente</div>' : '')
    + matches.map(({ book: b, match, snippet }, cardIndex) => {
    const office = isOfficeDoc(b);
    const deck = !office && isFlashDeck(b);
    const drawingDoc = !!b.drawing;
    let preview = 'Leere Seiten – tippen zum Öffnen.';
    let metaLine = '';
    let typeBadge = '';
    let deckActions = '';
    let deckProgress = '';
    if (office) {
      const OD = FederwerkOfficeDoc;
      const text = OD.plainText(b);
      const st = OD.stats(b);
      preview = bookArtHtml(b);
      metaLine = st.words + ' Wörter · ' + new Date(b.updatedAt).toLocaleDateString('de-DE');
    } else if (drawingDoc) {
      preview = bookArtHtml(b);
      metaLine = new Date(b.updatedAt).toLocaleDateString('de-DE');
    } else if (deck) {
      const stats = FederwerkFlashcards.deckStats(b, Date.now());
      const n = Array.isArray(b.cards) ? b.cards.length : 0;
      const { due, learned } = stats;
      const { mature, young, learning, new: fresh } = stats.maturity;
      const progressTotal = Math.max(1, mature + young + learning + fresh);
      const donePct = Math.round(((mature + young) / progressTotal) * 100);
      preview = bookArtHtml(b);
      metaLine = n + (n === 1 ? ' Karte' : ' Karten') + ' · ' + due + ' fällig';
      deckProgress = n ? '<div class="deck-progress" title="' + donePct + ' % gefestigt · ' + learned + ' gelernt · Reif ' + mature + ' · Jung ' + young + ' · Lernend ' + learning + ' · Neu ' + fresh + '">'
        + '<i class="deck-bar-mature" style="width:' + Math.round((mature / progressTotal) * 100) + '%"></i>'
        + '<i class="deck-bar-young" style="width:' + Math.round((young / progressTotal) * 100) + '%"></i>'
        + '<i class="deck-bar-learning" style="width:' + Math.round((learning / progressTotal) * 100) + '%"></i>'
        + '<i class="deck-bar-new" style="width:' + Math.round((fresh / progressTotal) * 100) + '%"></i>'
        + '</div><div class="deck-progress-label">' + donePct + ' % gefestigt · '
        + (stats.streak ? stats.streak + ' Tage' : 'noch kein Streak') + '</div>' : '';
      deckActions = '<button class="mini-button" onclick="openDeckLearn(\'' + b.id + '\',event)" title="Lernmodus starten (fällige Karten)">Lernen' + (due ? ' (' + due + ')' : '') + '</button>'
        + '<button class="mini-button" onclick="openDeckView(\'' + b.id + '\',event)" title="Karten verwalten">Karten</button>'
        + '<button class="mini-button" onclick="openDeckStats(\'' + b.id + '\',event)" title="Auswertungen und Lernfortschritt">Auswertung</button>';
    } else {
      const count = (b.pages || []).length;
      metaLine = count + (count === 1 ? ' Seite' : ' Seiten') + ' · ' + new Date(b.updatedAt).toLocaleDateString('de-DE');
      preview = bookArtHtml(b);
    }
    const needles = (queryLang
      ? parsed.terms.filter(t => !t.negated && t.field === 'text' && t.value).map(t => t.value)
      : [rawQ.trim()]).filter(Boolean).map(v => v.toLowerCase());
    const hit = needles.length && match && match !== 'title' && match !== 'none' && !deck && !office
      && (b.pages || []).find(p => {
        const text = GrimoireInkIndex.buildPageText(p).toLowerCase();
        return needles.some(value => text.includes(value));
      });
    const pageArg = hit ? ", &quot;" + jsArg(hit.id) + "&quot;" : '';
    let badge = typeBadge;
    if (q && match && match !== 'none') {
      const label = match === 'tag' ? 'Tag' : (match === 'title' ? 'Titel' : 'Text');
      badge += '<span style="display:inline-block;font-size:11px;border:1px solid currentColor;border-radius:999px;padding:0 8px;margin-left:8px;opacity:.8"'
        + ' title="Suchtreffer">' + label + (hit ? ' · S. ' + (b.pages.indexOf(hit)+1) : '') + '</span>';
    }
    const snippetHtml = (q && snippet && match !== 'title')
      ? '<div style="font-size:12px;opacity:.75;margin-top:2px">' + esc(snippet) + '</div>' : '';
    let folderBadge = '';
    try {
      const fname = (typeof GrimoireFolders !== 'undefined')
        ? GrimoireFolders.folderName(state.folders, b.folderId)
        : (b.folderId || 'Unsortiert');
      folderBadge = '<button type="button" class="folder-badge" onclick="event.stopPropagation();setActiveFolder(\'' + jsArg(b.folderId || 'unsorted') + '\',event)" title="Nach Ordner filtern"><svg class="ico" aria-hidden="true"><use href="#i-folder"/></svg> ' + esc(fname || 'Unsortiert') + '</button>';
    } catch { /* ignore */ }
    return '<div class="notebook-cover ink-card" data-kind="' + bookKind(b) + '" style="--i:' + Math.min(cardIndex, 14) + '" data-book-id="' + esc(b.id) + '" onclick="openBookView(\'' + jsArg(b.id) + '\'' + pageArg + ')">'
      + '<div class="notebook-spine"></div>'
      + '<div class="notebook-body">'
      + '<div class="notebook-title">' + esc(b.title) + badge + '</div>'
      + '<div class="notebook-meta">' + folderBadge + '<span>' + esc(metaLine) + '</span></div>'
      + '<div class="notebook-preview">' + preview + '</div>'
      + deckProgress
      + snippetHtml
      + '<div class="notebook-menu-anchor">'
      + '<button type="button" class="notebook-menu-btn" onclick="event.stopPropagation(); toggleNotebookMenu(this)" aria-haspopup="menu" aria-expanded="false" aria-label="Aktionen für dieses Buch">⋯</button>'
      + '<div class="notebook-menu" role="menu" hidden>'
      + '<button class="mini-button" onclick="FederwerkMove.pickForBook(\'' + jsArg(b.id) + '\',event)">Verschieben …</button>'
      + (deck || office || drawingDoc ? deckActions : '<button class="mini-button" onclick="openBookInSplit(\'' + jsArg(b.id) + '\',event)" title="Als zweites Dokument daneben öffnen (Split-Screen, ein Fenster)">Split</button>')
      + '<button class="mini-button" onclick="exportBookJSON(\'' + jsArg(b.id) + '\',event)">Export</button>'
      + (deck || office || drawingDoc ? '' : '<button class="mini-button" onclick="exportGoodNotes(\'' + jsArg(b.id) + '\',event)" aria-label="Buch als GoodNotes-Datei exportieren">GoodNotes</button>')
      + '<button class="mini-button" onclick="duplicateBook(\'' + jsArg(b.id) + '\',event)">Duplizieren</button>'
      + '<button class="mini-button" onclick="deleteBook(\'' + jsArg(b.id) + '\',event)">Löschen</button>'
      + '</div>'
      + '</div>'
      + '</div></div>';
  }).join('');
  paintBookArts(grid);
  renderDashboardRecent();
}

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
function bookArtHtml(b) {
  const kind = bookKind(b);
  const chip = kind === 'notebook' ? '' : '<span class="book-kind"><svg class="ico" aria-hidden="true"><use href="#' + BOOK_KIND_ICONS[kind] + '"/></svg>' + BOOK_KIND_LABELS[kind] + '</span>';
  if (kind === 'notebook') {
    const pages = b.pages || [];
    const ink = pages.some(page => page.strokes?.length);
    const text = pages.find(page => page.texts?.length)?.texts[0];
    const hue = [154, 216, 26, 272, 347][Array.from(String(b.id)).reduce((n,c) => n+c.charCodeAt(0),0) % 5];
    const paper = ink ? '<canvas data-art-book="' + esc(b.id) + '"></canvas>'
      : text ? '<span>' + esc(stripHtml(text.html).slice(0,160)) + '</span>'
      : '<svg class="ico"><use href="#i-pages"/></svg>';
    return '<div class="book-art" aria-hidden="true" style="--hue:' + hue + '"><div class="book-sheet">' + paper + '</div></div>';
  }
  let inner = '';
  if (kind === 'deck') {
    let first = '';
    try {
      const c0 = (b.cards || [])[0];
      const FC = (typeof FederwerkFlashcards !== 'undefined') ? FederwerkFlashcards : null;
      if (c0) first = FC ? FC.stripTags(c0.front) : String(c0.front || '');
    } catch { first = ''; }
    inner = '<i></i><i></i><div class="doc-sheet"><span>' + (first ? esc(first.slice(0, 90)) : 'Noch keine Karten') + '</span></div>';
  } else if (kind === 'drawing') {
    inner = '<div class="doc-sheet"><svg viewBox="0 0 120 80" aria-hidden="true"><rect x="12" y="14" width="42" height="30" rx="5"/><circle cx="86" cy="30" r="17"/><path d="M20 66c14-12 24 8 38-4s20-6 42-2"/></svg></div>';
  } else {
    let text = '';
    try { text = (typeof FederwerkOfficeDoc !== 'undefined') ? FederwerkOfficeDoc.plainText(b) : ''; } catch { text = ''; }
    inner = '<div class="doc-sheet">' + (kind === 'web' ? '<b></b>' : '') + '<span>' + esc(String(text || '').slice(0, 150)) + '</span></div>';
  }
  return '<div class="book-art doc-art" data-kind="' + kind + '" aria-hidden="true" style="--hue:' + BOOK_KIND_HUES[kind] + '">' + chip + inner + '</div>';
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
  const title = m => String(m.book.title || '');
  const byName = (a, b) => title(a).localeCompare(title(b), 'de', { numeric: true, sensitivity: 'base' });
  const byRecent = (a, b) => (Number(b.book.updatedAt) || 0) - (Number(a.book.updatedAt) || 0);
  const order = Object.keys(BOOK_KIND_PLURALS);
  const rows = matches.slice();
  if (sort === 'name') return rows.sort(byName);
  if (sort === 'kind') return rows.sort((a, b) => order.indexOf(bookKind(a.book)) - order.indexOf(bookKind(b.book)) || byName(a, b));
  return rows.sort(byRecent);
}
function renderLibraryTools(matches, searched) {
  const el = $('libraryTools');
  if (!el) return;
  if (matches.length < 2) { el.hidden = true; el.replaceChildren(); return; }
  const counts = {};
  for (const m of matches) { const kind = bookKind(m.book); counts[kind] = (counts[kind] || 0) + 1; }
  const kinds = Object.keys(BOOK_KIND_PLURALS).filter(kind => counts[kind]);
  const chip = (kind, label, n) => '<button type="button" class="library-chip" aria-pressed="' + (libraryKind === kind) + '" onclick="setLibraryKind(\'' + kind + '\')">'
    + (kind === 'all' ? '' : '<svg class="ico" aria-hidden="true"><use href="#' + BOOK_KIND_ICONS[kind] + '"/></svg>') + label + '<span>' + n + '</span></button>';
  el.hidden = false;
  el.innerHTML = '<div class="library-chips" role="group" aria-label="Nach Art filtern">'
    + (kinds.length > 1 ? chip('all', 'Alle', matches.length) + kinds.map(kind => chip(kind, BOOK_KIND_PLURALS[kind], counts[kind])).join('') : '')
    + '</div>'
    + (searched ? '' : '<label class="library-sort"><span>Sortieren</span><select id="librarySort" aria-label="Sortierung" onchange="setLibrarySort(this.value)">'
      + Object.keys(LIBRARY_SORTS).map(key => '<option value="' + key + '"' + (key === librarySort ? ' selected' : '') + '>' + LIBRARY_SORTS[key] + '</option>').join('')
      + '</select></label>');
}
/* Relative Zeit fuer Aktivitaet und zuletzt genutzte Dokumente. */
function relTime(ms, now) {
  const diff = (now || Date.now()) - ms;
  if (!(diff >= 0)) return displayDate(ms);
  const min = Math.floor(diff / 60000);
  if (min < 1) return 'gerade eben';
  if (min < 60) return 'vor ' + min + ' Min.';
  const h = Math.floor(min / 60);
  if (h < 24) return 'vor ' + h + ' Std.';
  const d = Math.floor(h / 24);
  if (d === 1) return 'gestern';
  if (d < 7) return 'vor ' + d + ' Tagen';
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
function renderDashboardRecent() {
  const recent = $('dashRecent');
  if (!recent || !document.querySelectorAll || !$('libraryHeading')) return;
  const grid = $('libraryGrid');
  const folder = state.folders.find(f => f.id === activeFolderId);
  const searching = !!$('librarySearch').value.trim();
  const remoteFolder = libraryMode === 'iserv';
  if ($('createMenu')) $('createMenu').hidden = remoteFolder;
  const mode = remoteFolder ? 'folder' : conflictsOnly || searching ? 'files' : folder || activeFolderId === 'unsorted' ? 'folder' : libraryMode;
  const root = mode === 'home' || mode === 'folders';
  $('viewLibrary').dataset.page = mode;
  if (!remoteFolder) $('libraryHeading').textContent = searching ? 'Suchergebnisse' : conflictsOnly ? 'Konflikte' :
    ({home:'Deine Arbeitsbereiche', folders:'Arbeitsbereiche', files:'Dateien', activity:'Aktivität', folder:folder?.name || 'Unsortiert'})[mode];
  document.querySelectorAll('.dash-sidebar [data-nav]').forEach(button => {
    const active = button.dataset.nav === (mode === 'folder' ? 'folders' : mode);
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
  if (root) {
    let folders = grid.querySelector('.explorer-folder-grid');
    if (!folders) {
      folders = document.createElement('div');
      folders.className = 'explorer-folder-grid';
      grid.replaceChildren(folders);
    }
    folders.querySelector('#dashIserv')?.remove();
    if(window.FederwerkIserv?.linked)folders.insertAdjacentHTML('afterbegin','<button id="dashIserv" class="explorer-folder-card" style="--folder-tint:#498ca4" onclick="FederwerkIserv.workspace()"><span class="explorer-folder-icon"><svg class="ico"><use href="#i-folder"/></svg></span><span class="explorer-folder-name">IServ</span><span class="explorer-folder-count">Home · Wolke · Groups</span></button>');
    if(!folders.querySelector('#dashNewWorkspace'))folders.insertAdjacentHTML('beforeend','<button id="dashNewWorkspace" class="explorer-folder-card dash-new-workspace" aria-haspopup="dialog" aria-controls="creationWheel" onclick="openCreationWheel(this)"><span class="dash-plus">+</span>Neu</button>');
  }
  if (grid.querySelector('.explorer-folder-grid')) grid.querySelector('.explorer-empty')?.remove();
  const books = new Map(state.books.map(b => [b.id,b]));
  const opened = openHistory().filter(row => books.has(row.id));
  const activity = $('activityItems');
  activity.replaceChildren();
  recent.replaceChildren();
  const entries = state.books.filter(b => Number(b.updatedAt) > 0).map(b => ({id:b.id, at:Number(b.updatedAt), label:'Geändert'}))
    .concat(window.FederwerkIserv?.activities||[]).concat(opened.map(row => ({...row,label:'Hier geöffnet'}))).sort((a,b) => b.at-a.at);
  const target = mode === 'activity' ? grid : activity;
  if (mode === 'activity') grid.replaceChildren();
  for (const row of entries.slice(0, mode === 'activity' ? entries.length : 3)) {
    const button = document.createElement('button');
    button.className = 'activity-row';
    const kind = row.area ? 'iserv' : bookKind(books.get(row.id));
    button.dataset.kind = kind;
    const mark = document.createElement('i');
    mark.className = 'activity-mark';
    mark.innerHTML = '<svg class="ico" aria-hidden="true"><use href="#' + (BOOK_KIND_ICONS[kind] || 'i-chat') + '"/></svg>';
    const name = document.createElement('span');
    name.textContent = row.area ? row.title : books.get(row.id).title || 'Ohne Titel';
    const detail = document.createElement('small');
    detail.textContent = row.label + ' · ' + relTime(row.at);
    detail.title = displayDate(row.at);
    name.append(detail);
    button.append(mark, name);
    button.onclick = () => row.area ? FederwerkIserv.visit(row) : openBookView(row.id);
    target.append(button);
  }
  if (!entries.length) target.textContent = 'Noch keine Aktivität.';
  // Noch nichts auf diesem Geraet geoeffnet: die zuletzt bearbeiteten
  // Dokumente zeigen, statt die Startseite leer zu lassen.
  const fresh = opened.length ? opened
    : state.books.filter(b => Number(b.updatedAt) > 0).map(b => ({id:b.id, at:Number(b.updatedAt)})).sort((a,b) => b.at-a.at);
  const recentHead = recent.parentElement?.querySelector('h2');
  if (recentHead) recentHead.textContent = opened.length || !fresh.length ? 'Zuletzt geöffnet' : 'Zuletzt bearbeitet';
  for (const [i, row] of fresh.slice(0,4).entries()) {
    const book = books.get(row.id);
    const card = document.createElement('button');
    card.className = 'dash-recent-card';
    card.dataset.bookId = book.id;
    card.dataset.kind = bookKind(book);
    card.style.setProperty('--i', i);
    card.innerHTML = bookArtHtml(book)+'<b>'+esc(book.title || 'Ohne Titel')+'</b><small title="'+esc(displayDate(row.at))+'">'+esc(BOOK_KIND_LABELS[bookKind(book)])+' · '+esc(relTime(row.at))+'</small>';
    card.onclick = () => openBookView(row.id);
    recent.append(card);
  }
  paintBookArts(recent);
  if (!fresh.length) recent.innerHTML = libraryEmptyState(false, false, false);
  try { document.dispatchEvent(new CustomEvent('federwerk:library', { detail: { page: mode } })); } catch { /* nur Anzeige */ }
}

/* ---------- Notebook-Aktionen-Menue (Buchkarten) ----------
 * Die Karten-Aktionen (Split/Export/GoodNotes/Duplizieren/Löschen bzw. die
 * Deck-Aktionen) liegen in einem Dropdown-Menü hinter dem "…"-Knopf der
 * Karte. Das Menü schliesst bei Klick ausserhalb. */
function toggleNotebookMenu(btn) {
  const wrap = btn ? (btn.closest ? btn.closest('.notebook-menu-anchor') : null) : null;
  if (!wrap) return;
  const menu = wrap.querySelector('.notebook-menu');
  if (!menu) return;
  const open = menu.hidden;
  closeNotebookMenus();
  menu.hidden = !open;
  if (btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false');
}
function closeNotebookMenus(restoreFocus = false) {
  for (const menu of document.querySelectorAll('.notebook-menu:not([hidden])')) {
    const button = menu.parentElement.querySelector('.notebook-menu-btn');
    menu.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    if (restoreFocus) button.focus();
  }
}
document.addEventListener('click', e => {
  if (!e.target.closest?.('.notebook-menu-btn,.notebook-menu')) closeNotebookMenus();
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('dialog[open]')) closeNotebookMenus(true);
});

/* ---------- Seiten (pane-bewusst: aktiver Pane) ---------- */
function activePageId() { return panePageId(activePaneIdx()) || state.openPageId; }
function setActivePageId(pid) {
  const i = activePaneIdx();
  GrimoireSplit.setPaneDoc(split, i, paneBookId(i), pid);
  if (i === 0) state.openPageId = pid;
  syncSplitToState();
  // Praesentationsmodus (SPEC-38): die Hauptansicht steuert die Show. Wer hier
  // blättert, blättert auch auf dem zweiten Schirm – ohne dass sich die
  // Haupt-UI im geringsten veraendert.
  try { if (typeof window !== 'undefined' && window.FederwerkPresent) window.FederwerkPresent.onPage(pid); } catch { /* Praesentation optional */ }
  // Eine Aufnahme gehoert genau einer Seite (SPEC-39): Blaettern beendet sie.
  window.FederwerkVoice?.onPageChange?.(pid);
}
// Dokumentweite Stände. Schritte auf einer einzelnen Seite: startStep().
function historyState(reorder = false) {
  const b = openBook(); if (!b) return null;
  const pid = activePageId();
  // Umsortieren merkt sich nur die Reihenfolge. Ein Gesamtstand würde beim
  // Undo löschen, was inzwischen im anderen Bereich desselben Buchs entstand.
  if (reorder) return JSON.stringify({ bookId: b.id, pageId: pid, order: b.pages.map(p => p.id) });
  return JSON.stringify({ bookId: b.id, pageId: pid, pages: b.pages });
}
/* Undo-Budget. 60 Eintraege begrenzen die Tiefe, aber nicht den Speicher:
 * Seitenaktionen und „Seite leeren“ koennen Megabyte gross sein. Deshalb
 * zusaetzlich ein Byte-Budget, das den aeltesten Eintrag zuerst fallen laesst.
 * Mindestens ein Eintrag bleibt immer stehen, damit Undo symmetrisch bleibt. */
const UNDO_MAX_ENTRIES = 60;
const UNDO_MAX_BYTES = 48 * 1024 * 1024;
function trimHistory(stack) {
  while (stack.length > UNDO_MAX_ENTRIES) stack.shift();
  let bytes = 0;
  for (const entry of stack) bytes += entry.length;
  while (stack.length > 1 && bytes > UNDO_MAX_BYTES) bytes -= stack.shift().length;
}
/* Vor einer Aenderung aufrufen, danach sealStep(). */
function snapshot(allPages = false) {
  if (allPages) recordHistory(historyState());
  else startStep(activePaneIdx(), openBook()?.pages.find(p => p.id === activePageId()));
}
function recordHistory(entry) {
  if (!entry) return;
  sealStep();
  undoStack.push(entry);
  trimHistory(undoStack);
  redoStack = [];
  window.refreshInkEditor?.();
}

/* ---------- Verlauf auf einer Seite ----------
 * Ein Schritt haelt nur fest, was er selbst geaendert hat: je Strich, Textfeld
 * und Bild vorher/nachher. Beide Bereiche koennen dieselbe Seite zeigen; ein
 * Seitenstand wuerde beim Undo die Arbeit des anderen Bereichs loeschen.
 * Eintrag: { bookId, pageId, dims, step: [op…], order, fields }
 *   op    { l: Liste, k: Schluessel, from, to }  Elemente mit diesem Schluessel;
 *         mit `one` nur die geaenderten Felder eines einzelnen Elements.
 *   skip  dieser Teil wurde zuletzt uebersprungen, weil das Element inzwischen
 *         anders aussieht. Die Gegenrichtung laesst ihn dann ebenfalls aus.
 * Der Praezisionsradierer teilt Striche, die Teile behalten dieselbe ID:
 * deshalb gehoeren zu einem Schluessel immer alle Elemente mit dieser ID. */
const STEP_LISTS = ['strokes', 'texts', 'images'];
const STEP_CONTEXT = 32; // so viele Nachbarn merkt sich `order` je Seite
// Stempel begleiten eine Aenderung, machen aber allein keinen Konflikt aus.
const STEP_STAMPS = new Set(['updatedAt', 'rec', 'recT']);

function historyOf(idx) {
  return idx === activePaneIdx() ? { undo: undoStack, redo: redoStack } : paneUI[idx];
}
function setRedoOf(idx, redo) {
  if (idx === activePaneIdx()) redoStack = redo; else paneUI[idx].redo = redo;
}
function pageFields(page) {
  return Object.fromEntries(Object.entries(page).filter(([k]) => k !== 'id' && k !== 'audio' && !STEP_LISTS.includes(k)));
}
function startStep(idx, page) {
  sealStep();
  const book = paneBook(idx);
  if (!page || !book?.pages.includes(page)) return;
  const { undo, redo } = historyOf(idx);
  // Flache Kopien reichen: Punktlisten werden ersetzt, nie veraendert.
  const before = { fields: pageFields(page) };
  for (const l of STEP_LISTS) before[l] = (page[l] || []).map(item => ({ ...item }));
  const entry = JSON.stringify({ bookId: book.id, pageId: page.id, step: [] });
  pendingStep = { idx, book, pageId: page.id, dims: pageDimsOf(page, book.paper), before, stack: undo, redo, entry };
  undo.push(entry);
  setRedoOf(idx, []);
  window.refreshInkEditor?.();
}
/* Schliesst den laufenden Schritt ab. Muss spaetestens geschehen, bevor der
 * andere Bereich dieselbe Seite aendert. Ohne Aenderung verschwindet er. */
function sealStep() {
  const step = pendingStep; if (!step) return;
  pendingStep = null;
  const at = step.stack.lastIndexOf(step.entry); if (at < 0) return;
  const book = state.books.find(b => b.id === step.book.id) || step.book;
  const page = book.pages.find(p => p.id === step.pageId);
  const change = page && pageStepChange(step.before, page);
  if (change) {
    step.stack[at] = JSON.stringify({ bookId: book.id, pageId: page.id, dims: step.dims, ...change });
    trimHistory(step.stack);
    return;
  }
  step.stack.splice(at, 1);
  const own = historyOf(step.idx);
  if (own.undo === step.stack && !own.redo.length) setRedoOf(step.idx, step.redo);
  window.refreshInkEditor?.();
}
function stepKey(item) {
  if (item?.id != null) return 'i' + item.id;
  // Altbestand ohne ID: am Inhalt erkennen.
  const json = JSON.stringify(item) || '';
  let h = 5381;
  for (let i = 0; i < json.length; i++) h = (h * 33 ^ json.charCodeAt(i)) >>> 0;
  return 'h' + json.length + '-' + h.toString(36);
}
function stepGroups(list, keys) {
  const groups = new Map();
  keys.forEach((k, i) => { if (groups.has(k)) groups.get(k).push(list[i]); else groups.set(k, [list[i]]); });
  return groups;
}
function sameJson(a, b) { return a === b || JSON.stringify(a) === JSON.stringify(b); }
function changedFields(a, b) {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(k => !sameJson(a[k], b[k]));
}
function sameItems(a, b) {
  return a.length === b.length && a.every((x, i) => changedFields(x, b[i]).every(k => STEP_STAMPS.has(k)));
}
function pickFields(item, keys) {
  return Object.fromEntries(Object.keys(item).filter(k => keys.includes(k)).map(k => [k, item[k]]));
}
function pageStepChange(before, page) {
  const step = [], order = {};
  const untouched = (a, b) => {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every(k => a[k] === b[k]);
  };
  for (const l of STEP_LISTS) {
    const a = before[l], b = page[l] || [];
    let head = 0, tail = 0;
    while (head < a.length && head < b.length && untouched(a[head], b[head])) head++;
    if (head === a.length && head === b.length) continue;
    while (tail < a.length - head && tail < b.length - head && untouched(a[a.length - 1 - tail], b[b.length - 1 - tail])) tail++;
    const ka = a.map(stepKey), kb = b.map(stepKey), ga = stepGroups(a, ka), gb = stepGroups(b, kb);
    for (const k of new Set([...ka.slice(head, a.length - tail), ...kb.slice(head, b.length - tail)])) {
      const from = ga.get(k) || [], to = gb.get(k) || [];
      if (sameItems(from, to)) continue;
      if (from.length === 1 && to.length === 1) {
        const keys = changedFields(from[0], to[0]);
        step.push({ l, k, one: true, from: pickFields(from[0], keys), to: pickFields(to[0], keys) });
      } else {
        step.push({ l, k, from, to });
        order[l] = [ka, kb].map(keys => keys.slice(Math.max(0, head - STEP_CONTEXT), keys.length - tail + STEP_CONTEXT));
      }
    }
  }
  const now = pageFields(page), keys = changedFields(before.fields, now);
  const fields = keys.length ? { from: pickFields(before.fields, keys), to: pickFields(now, keys) } : undefined;
  return step.length || fields ? { step, order, fields } : null;
}
/* Setzt die Felder aus op.to auf op.from zurueck, soweit sie noch so aussehen.
 * Rueckgabe: true, wenn eine fremde Aenderung stehen blieb. */
function revertFields(target, op) {
  const { from, to } = op, last = op.skip || [], skip = [];
  delete op.skip;
  const keys = [...new Set([...Object.keys(from), ...Object.keys(to)])].filter(k => !last.includes(k));
  const intact = k => sameJson(target[k], to[k]);
  let kept = false;
  // Eine Position besteht aus x und y und wird nie halb zurueckgesetzt.
  const xy = keys.filter(k => k === 'x' || k === 'y'), xyIntact = xy.every(intact);
  for (const k of keys) {
    if (xy.includes(k) ? !xyIntact : !intact(k)) {
      skip.push(k);
      if (!STEP_STAMPS.has(k) && !sameJson(target[k], from[k])) kept = true;
    } else if (k in from) target[k] = from[k];
    else delete target[k];
  }
  if (skip.length) op.skip = skip;
  return kept;
}
function stepInsertAt(keys, order, k) {
  const at = order.indexOf(k);
  for (let i = at - 1; i >= 0; i--) { const n = keys.lastIndexOf(order[i]); if (n >= 0) return n + 1; }
  for (let i = at + 1; i < order.length; i++) { const n = keys.indexOf(order[i]); if (n >= 0) return n; }
  return 0; // nur Neueres uebrig, das liegt darueber
}
function revertPageStep(page, s, dims) {
  let kept = false;
  // Nach einem Formatwechsel liegen die Striche der Seite in neuen Massen.
  const fit = (l, items) => l === 'strokes' && s.dims ? PagesImport.retargetStrokes(items, s.dims, dims) : items;
  for (const l of STEP_LISTS) {
    let ops = s.step.filter(op => op.l === l); if (!ops.length) continue;
    const order = s.order?.[l]?.[0] || [], rank = new Map(order.map((k, i) => [k, i]));
    if (ops.length > 1) ops = ops.slice().sort((a, b) => (rank.get(a.k) ?? Infinity) - (rank.get(b.k) ?? Infinity) || 0);
    const list = (page[l] || []).slice(), keys = list.map(stepKey);
    for (const op of ops) {
      const at = keys.indexOf(op.k), current = at < 0 ? [] : list.filter((_, i) => keys[i] === op.k);
      if (op.one) {
        if (op.skip === true) { delete op.skip; continue; }
        if (current.length !== 1) { op.skip = true; kept = kept || !!current.length; continue; }
        const view = { from: fit(l, [op.from])[0], to: fit(l, [op.to])[0], skip: op.skip };
        list[at] = { ...current[0] };
        if (revertFields(list[at], view)) kept = true;
        if (view.skip) op.skip = view.skip; else delete op.skip;
        continue;
      }
      if (op.skip) { delete op.skip; continue; }
      const from = fit(l, op.from), to = fit(l, op.to);
      if (!sameItems(current, to)) {
        op.skip = true;
        if (current.length && !sameItems(current, from)) kept = true;
        continue;
      }
      for (let i = keys.length - 1; i >= 0 && current.length; i--) if (keys[i] === op.k) { keys.splice(i, 1); list.splice(i, 1); }
      const slot = at >= 0 ? at : stepInsertAt(keys, order, op.k);
      list.splice(slot, 0, ...from);
      keys.splice(slot, 0, ...from.map(() => op.k));
    }
    page[l] = list;
  }
  if (s.fields && revertFields(page, s.fields)) kept = true;
  return kept;
}
function replayPageStep(from, to, s, b) {
  const page = b.pages.find(p => p.id === s.pageId);
  from.pop();
  if (!page) { window.refreshInkEditor?.(); return; }
  const kept = revertPageStep(page, s, pageDimsOf(page, b.paper));
  const swap = o => ({ ...o, from: o.to, to: o.from });
  for (const l in s.order) s.order[l].reverse();
  to.push(JSON.stringify({ ...s, step: s.step.map(swap), fields: s.fields && swap(s.fields) }));
  trimHistory(to);
  setActivePageId(page.id);
  showRestored();
  persistSoon();
  renderAll();
  window.refreshInkEditor?.();
  if (kept) window.FederwerkUX?.toast?.('Inzwischen bearbeitete Inhalte bleiben erhalten.');
}
/* Eine Sprachaufnahme entsteht neben den Strichen und steht nicht im Verlauf:
 * Undo eines Strichs darf sie nicht loeschen. */
function keepAudio(page, current) {
  if (current?.audio) page.audio = current.audio;
  return page;
}
function showRestored() {
  // Strokes aendern sich hier ohne den Seitenstempel -> Rails neu aufbauen.
  invalidateRail(0); invalidateRail(1);
  selectedBox = null; selectedImg = null;
  selectedStrokeIds = []; selectedStrokePageId = null;
  try { clearOverlayFor(0); clearOverlayFor(1); } catch { /* optional */ }
  touchBook();
}
function restore(json) {
  const b = openBook(); if (!b) return;
  const s = JSON.parse(json);
  if (s.bookId !== b.id) return;
  if (s.order) {
    b.pages = FederwerkMove.applyOrder(b.pages, s.order);
    if (!b.pages.some(p => p.id === s.pageId)) s.pageId = null;
  } else {
    const now = new Map(b.pages.map(p => [p.id, p]));
    b.pages = s.pages.map(p => keepAudio(p, now.get(p.id)));
    if (!b.pages.some(p => p.id === s.pageId)) s.pageId = (b.pages[0] && b.pages[0].id) || null;
  }
  if (s.pageId) setActivePageId(s.pageId);
  showRestored();
  if (s.order) {
    persistNow();
    if ($('viewLibrary').classList.contains('active')) renderLibrary();
  } else persistSoon();
  renderAll();
}
function moveHistory(from, to) {
  if (!from.length) return;
  const entry = from[from.length - 1], s = JSON.parse(entry);
  const b = openBook(); if (!b || b.id !== s.bookId) return;
  if (s.change) return replayPageChange(from, to, s, b);
  if (s.step) return replayPageStep(from, to, s, b);
  // Die Gegen-Aufzeichnung traegt die Seiten-ID, die VOR dem Rueckgang aktiv
  // war – historyState() liest sie selbst.
  // Bei Seitenaktionen ist auch der Seitenwechsel Teil des Zustands,
  // den die Historie aufzeichnet (u.a. abgesichert in tests/app-history.test.js).
  if (s.transfer) return FederwerkMove.replayTransfer(from, to, s, from === undoStack);
  if (s.order) FederwerkMove.dismissMoveToast(entry);
  const inverse = historyState(!!s.order); if (!inverse) return;
  to.push(inverse);
  trimHistory(to); // auch die Gegen-Aufzeichnung budgetieren
  from.pop();
  restore(entry);
  window.refreshInkEditor?.();
}
/* Seitenaktionen (hinzufuegen, loeschen, Format …) merken sich nur die Seiten,
 * die sie selbst geaendert haben. Ein Gesamtstand loescht beim Undo alles, was
 * im anderen Bereich desselben Buchs inzwischen entstanden ist.
 * Aufruf vor der Aenderung; die Rueckgabe danach aufrufen, optional nur fuer
 * bestimmte Seiten-IDs. Bis dahin steht der Gesamtstand im Verlauf. */
function trackPages() {
  const b = openBook(), pageId = activePageId();
  const list = () => new Map(b.pages.map(p => [p.id, JSON.stringify(p)]));
  const page = json => json && JSON.parse(json);
  const before = list();
  snapshot(true);
  const stack = undoStack, entry = stack[stack.length - 1];
  return only => {
    const at = stack.lastIndexOf(entry), after = list();
    if (at < 0) return;
    const pages = [...new Set([...before.keys(), ...after.keys()])]
      .filter(id => before.get(id) !== after.get(id) && (!only || only.includes(id)))
      .map(id => ({ id, from: page(before.get(id)), to: page(after.get(id)) }));
    stack[at] = JSON.stringify({ bookId: b.id, pageId, change: { from: [...before.keys()], to: [...after.keys()] }, pages });
  };
}
function replayPageChange(from, to, s, b) {
  const { change } = s, order = change.from, pages = b.pages.slice();
  let kept = false;
  for (const id of order.concat(change.to)) {
    const c = s.pages.find(x => x.id === id);
    const at = pages.findIndex(p => p.id === id);
    // Seither geaenderte, geloeschte oder schon vorhandene Seiten bleiben, wie sie sind.
    if (!c || JSON.stringify(pages[at]) === JSON.stringify(c.from)) continue;
    if (JSON.stringify(pages[at]) !== JSON.stringify(c.to)) { kept = true; continue; }
    if (at >= 0) {
      if (c.from) pages[at] = c.from;
      else if (pages.length > 1) pages.splice(at, 1);
    } else {
      const prev = order.slice(0, order.indexOf(id)).reverse().map(x => pages.findIndex(p => p.id === x)).find(i => i >= 0);
      pages.splice(prev === undefined ? 0 : prev + 1, 0, c.from);
    }
  }
  to.push(JSON.stringify({ bookId: b.id, pageId: activePageId(),
    change: { from: change.to, to: order }, pages: s.pages.map(c => ({ id: c.id, from: c.to, to: c.from })) }));
  trimHistory(to);
  from.pop();
  restore(JSON.stringify({ bookId: b.id, pageId: s.pageId, pages }));
  window.refreshInkEditor?.();
  if (kept) window.FederwerkUX?.toast?.('Inzwischen bearbeitete Seiten bleiben erhalten.');
}
// Erst abschliessen: das kann die Stapel noch veraendern.
function undo() { sealStep(); moveHistory(undoStack, redoStack); }
function redo() { sealStep(); moveHistory(redoStack, undoStack); }
/* Expliziter Seitenwechsel (Rail, Tastatur, Vorlagen-Button, Import). Die
 * Undo-Historie bleibt bewusst erhalten: sie ist dokumentweit, und restore()
 * springt ueber die gespeicherte Seiten-ID ohnehin auf die richtige Seite
 * zurueck. Sie zu leeren wuerde im Continuous-Scroll-Modus jeden Undo nach
 * dem Scrollen unmoeglich machen. */
function setPanePageAndRender(i, pid) {
  try { stopLaser(); } catch { /* ignore */ }
  activatePanePage(i, pid);
  persistSoon(); renderAll();
  // renderAll rueckt nur, wenn noetig; der weiche Lauf laesst den Weg durch
  // die Seiten beim Rail-Klick sichtbar.
  if (i === 0 || splitEnabled()) { try { scrollPaneToPage(i, pid, true); } catch { /* ignore */ } }
}
function addPage() {
  const b = openBook(); if (!b) return;
  const track = trackPages();
  const p = newPage();
  stampPageSizeForBook(p, b.paper); // neue Seite erbt das Buch-Format
  const idx = b.pages.findIndex(x => x.id === activePageId());
  b.pages.splice(idx + 1, 0, p);
  track();
  setActivePageId(p.id);
  touchBook(); persistSoon(); renderAll();
}
function duplicatePage() {
  const b = openBook(); const p = currentPage(); if (!b || !p) return;
  const track = trackPages();
  const copy = JSON.parse(JSON.stringify(p)); copy.id = uid();
  const idx = b.pages.findIndex(x => x.id === p.id);
  b.pages.splice(idx + 1, 0, copy);
  track();
  setActivePageId(copy.id);
  touchBook(); persistSoon(); renderAll();
}
/* Vorlage duplizieren: gleiche Struktur (Hintergrund), aber OHNE Handschrift
 * (strokes inkl. Marker), OHNE Textfelder (texts) und OHNE Bild-Overlays –
 * also eine saubere, leere Seite mit demselben Papier/Hintergrund.
 * Button hängt am Ende des Rails nach der letzten Seite. */
function duplicatePageAsTemplate() {
  const b = openBook(); const p = currentPage(); if (!b || !p) return;
  const track = trackPages();
  const tpl = PagesImport.buildTemplatePage(p);
  tpl.id = uid();
  const idx = b.pages.findIndex(x => x.id === p.id);
  b.pages.splice(idx + 1, 0, tpl);
  track();
  setActivePageId(tpl.id);
  touchBook(); persistSoon(); renderAll();
}
/* ---------- Dokument-in-Dokument-Import (Seiten übernehmen) ----------
 * Quell-Buch -> aktuelles Buch: Seiten (alle oder Bereich "1-3,5") werden
 * als Kopie (frische IDs) hinter der aktuellen Seite eingefügt. Danach
 * Sprung zur ersten importierten Seite. blob:-Refs werden geteilt (V1: kein GC). */
function importPagesFromBook(sourceBookId, pageRangeStr, targetPaneIdx) {
  const ti = (targetPaneIdx === 1) ? 1 : activePaneIdx();
  const target = paneBook(ti);
  const src = state.books.find(x => x.id === sourceBookId);
  if (!src || !target || src.id === target.id) return [];
  const total = (src.pages || []).length;
  if (!total) return [];
  const wanted = PagesImport.parsePageRange(pageRangeStr, total);
  if (!wanted.length) return [];
  const clones = PagesImport.clonePagesForImport(src.pages, wanted);
  if (!clones.length) return [];
  setActivePane(ti, true);
  const track = trackPages();
  const b = openBook(); if (!b) return [];
  const at = b.pages.findIndex(x => x.id === activePageId());
  b.pages.splice(at + 1, 0, ...clones);
  track();
  setActivePageId(clones[0].id);
  touchBook(); persistSoon(); renderAll();
  return clones.map(c => c.id);
}
async function openDocImportDialog(paneIdx, ev) {
  if (ev) { try { ev.stopPropagation(); } catch { /* ignore */ } }
  const ti = (paneIdx === 1 || paneIdx === 0) ? paneIdx : activePaneIdx();
  setActivePane(ti, true);
  const target = paneBook(ti);
  if (!target) { alert('Kein Ziel-Dokument geöffnet.'); return; }
  const others = (state.books || []).filter(b => b.id !== target.id);
  if (!others.length) { alert('Kein weiteres Dokument zum Importieren vorhanden. Lege zuerst ein zweites Buch an.'); return; }
  const names = others.map((b, i) => (i + 1) + '. ' + (b.title || 'Unbenannt') + ' (' + (b.pages || []).length + ' S.)').join('\n');
  const choice = await FederwerkDialog.prompt('Aus welchem Dokument importieren? (Nummer eingeben)\nZiel: ' + (target.title || '') + '\n\n' + names, '1', { title: 'Dokument-Import', maxLength: 8 });
  if (choice == null) return;
  const n = Math.floor(Number(String(choice).trim()));
  if (!isFinite(n) || n < 1 || n > others.length) return;
  const src = others[n - 1];
  const range = await FederwerkDialog.prompt('Seitenbereich aus „' + (src.title || '') + '“ (z. B. 1-3,5 – leer = alle ' + (src.pages || []).length + ' Seiten):', '', { title: 'Seitenbereich' });
  if (range === null) return;
  const ids = importPagesFromBook(src.id, range, ti);
  if (!ids.length) alert('Nichts importiert (Bereich prüfen).');
  else setSaveStatus('💾 gespeichert (' + ids.length + ' Seite(n) aus „' + (src.title || '') + '“ importiert)');
}
async function deletePage() {
  const b = openBook(); if (!b || b.pages.length <= 1) { alert('Die letzte Seite kann nicht gelöscht werden.'); return; }
  const ok = await FederwerkDialog.confirm('Seite löschen?', { title: 'Seite löschen', danger: true }).catch(() => false);
  if (!ok) return;
  const track = trackPages();
  const idx = b.pages.findIndex(x => x.id === activePageId());
  b.pages.splice(idx, 1);
  track();
  setActivePageId(b.pages[Math.max(0, idx - 1)].id);
  touchBook(); persistSoon(); renderAll();
}
async function clearPage() {
  const p = currentPage(); if (!p) return;
  const ok = await FederwerkDialog.confirm('Seite wirklich leeren?', { title: 'Seite leeren', danger: true }).catch(() => false);
  if (!ok) return;
  snapshot();
  p.strokes = []; p.texts = []; p.images = [];
  sealStep();
  window.FederwerkVoice?.onPageCleared?.(p);
  touchBook(); persistSoon(); renderAll();
}
// Pane-Wrapper für die pro-Pane Buttons (aktivieren erst den Pane, dann Aktion)
function withPane(i, fn, ev) {
  if (ev) { try { ev.stopPropagation(); } catch { /* ignore */ } }
  if (i === 1 || i === 0) setActivePane(i, true);
  return fn();
}
function addPageInPane(i, ev) { return withPane(i, addPage, ev); }
function duplicatePageInPane(i, ev) { return withPane(i, duplicatePage, ev); }
function deletePageInPane(i, ev) { return withPane(i, deletePage, ev); }
function gotoPageInPane(id, i) { setActivePane(i === 1 ? 1 : 0, true); setPanePageAndRender(activePaneIdx(), id); }
function exportPagePNGInPane(i, ev) { return withPane(i, exportPagePNG, ev); }
function clearPageBgInPane(i, ev) { return withPane(i, clearPageBg, ev); }
function renameBookInPane(v, i) { setActivePane(i === 1 ? 1 : 0, true); renameBook(v); }
function setPaperInPane(v, i) { setActivePane(i === 1 ? 1 : 0, true); setPaper(v); }
function setPageSizeInPane(v, i) { setActivePane(i === 1 ? 1 : 0, true); setPageSize(v); }

/* ---------- Toolbar ---------- */
let markerColor = '#ffdb24', writingColor = penColor;
function setTool(t) {
  if (tool !== 'marker' && t === 'marker') { writingColor = penColor; penColor = markerColor; }
  if (tool === 'marker' && t !== 'marker') { markerColor = penColor; penColor = writingColor; }
  tool = t; selectedBox = null; selectedImg = null;
  try { stopLaser(); } catch { /* ignore */ }
  parkActiveUI();
  syncToolbar(); renderTextLayer(); renderImgLayer();
  // Cursor + Touch-Aktion fuer ALLE gemounteten Seiten setzen, nicht nur fuer
  // #stage: im Continuous-Scroll-Modus sind Nachbarseiten sichtbar.
  applyStageTouchAction();
  const s0 = $('stage'), s1 = $('stageB');
  if (s0) s0.style.cursor = stageCursorFor(t);
  if (s1) s1.style.cursor = stageCursorFor(t);
}
function setColor(v) { penColor = v; window.refreshInkEditor?.(); }
function setSize(v) { penSize = +v; $('sizeLabel').textContent = v + 'px'; }
function syncToolbar() {
  window.FederwerkVoice?.syncChrome?.();
  window.refreshInkEditor?.();
  document.querySelectorAll('#toolButtons .mini-button').forEach(b => b.classList.toggle('picked', b.dataset.tool === tool));
  $('penColor').value = penColor;
  $('penSize').value = penSize;
  $('sizeLabel').textContent = penSize + 'px';
  const em = $('eraserMode'), eh = $('eraserHLOnly');
  if (em) em.value = eraserMode;
  if (eh) eh.checked = eraserHighlighterOnly;
  const fd = $('fingerDrawToggle');
  if (fd) {
    fd.classList.toggle('picked', !!inputPrefs.fingerDraw);
    fd.setAttribute('aria-pressed', String(!!inputPrefs.fingerDraw));
    // Das Label steckt in einem Span (Icon-only-Dock); auf dem iPad hat
    const lbl = fd.querySelector('.btn-label');
    const txt = inputPrefs.fingerDraw ? 'Schreiben: an' : 'Schreiben: aus';
    if (lbl) lbl.textContent = txt;
    else fd.textContent = inputPrefs.fingerDraw ? '✍ an' : '✍ aus';
    // Der Hinweis ist wichtig: bei "an" ist der Finger-Scroll absichtlich
    // gesperrt (touch-action: none). Wer dann auf der Seite wischen will,
    // muss den Grund hier finden und nicht in der App suchen.
    fd.title = inputPrefs.fingerDraw
      ? 'Finger SCHREIBEN – zum Scrollen mit dem Finger ausschalten'
      : 'Finger SCROLLEN – zum Schreiben mit dem Finger einschalten';
    fd.setAttribute('aria-label', inputPrefs.fingerDraw
      ? 'Finger-Schreiben ist an – ausschalten, um mit dem Finger zu scrollen'
      : 'Finger-Schreiben ist aus – einschalten, um mit dem Finger zu schreiben');
  }
  const names = { pen: 'Stift', marker: 'Marker', eraser: 'Radierer', text: 'Text', move: 'Auswahl', laser: 'Laser' };
  const status = (names[tool] || tool) + (inputPrefs.fingerDraw ? ' · Finger schreiben' : ' · Finger scrollen');
  for (const el of [$('statusTool'), $('statusToolB')]) if (el) el.textContent = status;
}
function openTextEditorForSelected() {
  if (selectedBox) { editorPaneIdx = activePaneIdx(); openTextEditorForBox(selectedBox, 'Textbox'); }
  else alert('Erst eine Textbox anklicken (Tool „T Text“ oder „✥ Auswahl“).');
}

/* ---------- Canvas (pane-bewusst, Suffix '' / 'B') ---------- */
function overlayEl(idx) { return $(eid('overlayCanvas', idx)); }
function fitCanvasIn(st, d) {
  const c = stagePartOf(st, 'drawCanvas'), o = stagePartOf(st, 'overlayCanvas');
  if (!c || !o) return;
  // Backing folgt dem Seitenformat (gedeckelt, damit große Formate
  // nicht den Speicher sprengen); Koordinaten bleiben Seiten-Einheiten.
  const bk = PagesImport.backingForPage(d.w, d.h, window.devicePixelRatio);
  [c, o].forEach(x => {
    x.width = bk.w; x.height = bk.h;
    x.getContext('2d').setTransform(bk.dpr, 0, 0, bk.dpr, 0, 0);
  });
}
/* Client -> Seiten-Koordinaten. `st` ist optional: im Continuous-Scroll-Modus
 * kann der Zeiger auf einer Nachbarseite stehen, die nicht die aktive ist –
 * dann zaehlt deren Rechteck, nicht das der aktiven Seite. */
function stagePosFor(ev, idx, st) {
  const stage = st || $(eid('stage', idx));
  if (!stage) return { x: 0, y: 0, nx: 0, ny: 0, p: 0.5 };
  const r = stage.getBoundingClientRect();
  if (!r.width || !r.height) return { x: 0, y: 0, nx: 0, ny: 0, p: 0.5 };
  // Apple Pencil Pressure miterfassen (Fallback 0.5 bei 0/unbekannt: Hover, Maus, fehlende Sensorik)
  const p = GrimoirePencil.normalizePressure(ev.pressure);
  const d = paneDims(idx);
  return { x: (ev.clientX - r.left) / r.width * d.w, y: (ev.clientY - r.top) / r.height * d.h, nx: (ev.clientX - r.left) / r.width, ny: (ev.clientY - r.top) / r.height, p };
}
function renderPageCanvas(st, page, d) {
  if (!st || !page) return;
  fitCanvasIn(st, d);
  const c = stagePartOf(st, 'drawCanvas');
  if (!c) return;
  const g = c.getContext('2d');
  g.clearRect(0, 0, d.w, d.h);
  page.strokes.forEach(s => drawStroke(g, s));
}
function renderCanvasFor(idx) { renderPageCanvas($(eid('stage', idx)), panePage(idx), paneDims(idx)); }
function renderCanvas() {
  const active = activePaneIdx(), other = 1 - active;
  renderCanvasFor(active);
  // Auch eine sichtbare Nachbarseite im zweiten Bereich kann dasselbe Blatt zeigen.
  if (splitEnabled() && paneBookId(active) === paneBookId(other)) {
    const page = panePage(active);
    const mirror = page && stageForPageId(other, page.id);
    if (mirror) renderPageCanvas(mirror, page, paneDims(active));
    if (page) redrawPageThumb(page.id, other);
  }
  // SPEC-38: einziger Sammelpunkt fuer inhaltliche Aenderungen der aktiven
  // Seite (Strich, Radierer, Undo, Import, Live-Uebernahme). Wer waehrend einer
  // Praesentation im Hauptfenster etwas ergaenzt, traegt es damit sofort auf den
  // zweiten Schirm. `renderPageCanvas` (Resize/Nachbarseiten) ruft das bewusst
  // NICHT auf – sonst wuerde ein Fenstergroessenwechsel die Show neu senden.
  try { if (typeof window !== 'undefined' && window.FederwerkPresent) window.FederwerkPresent.onCanvas(); } catch { /* Praesentation optional */ }
}
/* Live-Vorschau eines laufenden Strichs. Die geglätteten Punkte werden
 * inkrementell gepflegt (js/inkdraw.js -> liveStroke) statt pro pointermove neu
 * berechnet: chaikinSmooth legt pro Aufruf ~3N Objekte an, was über einen
 * Strich mit N Bildern auf O(N^2) hinausläuft. Der Cache bindet an die
 * Punkt-Liste des aktuellen Strichs; ein neuer Strich hat eine neue Liste und
 * setzt ihn damit automatisch zurück. */
let previewLive = null, previewSrc = null;
function previewStroke(points, color, size, toolName, st, idx) {
  const oc = stagePartOf(st, 'overlayCanvas'); if (!oc) return;
  const o = oc.getContext('2d');
  const d = paneDims(idx);
  o.clearRect(0, 0, d.w, d.h);
  if (!points || !points.length) return;
  // Neue Liste oder kuerzer geworden (neuer Strich, undo) -> Cache neu aufbauen.
  if (!previewLive || previewSrc !== points || points.length < previewLive.sourceCount()) {
    previewLive = FederwerkInk.liveStroke();
    previewSrc = points;
  }
  drawStroke(o, { tool: toolName, color, size, points: previewLive.update(points), presmoothed: true });
}
function strokeBounds(stroke) {
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
  for (const point of stroke && stroke.points || []) {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
    left = Math.min(left, point.x); right = Math.max(right, point.x);
    top = Math.min(top, point.y); bottom = Math.max(bottom, point.y);
  }
  return Number.isFinite(left) ? { left, right, top, bottom } : null;
}
function selectedStrokeBounds(page) {
  if (!page || selectedStrokePageId !== page.id || !selectedStrokeIds.length) return null;
  const ids = new Set(selectedStrokeIds), bounds = (page.strokes || []).filter(stroke => ids.has(stroke.id)).map(strokeBounds).filter(Boolean);
  if (!bounds.length) return null;
  return bounds.reduce((all, item) => ({
    left: Math.min(all.left, item.left), right: Math.max(all.right, item.right),
    top: Math.min(all.top, item.top), bottom: Math.max(all.bottom, item.bottom)
  }));
}
function drawSelectionOverlay(idx, page, lasso) {
  const oc = overlayEl(idx);
  if (!oc || !page) return;
  const ctx = oc.getContext('2d'), d = paneDims(idx);
  ctx.clearRect(0, 0, d.w, d.h);
  const ids = new Set(selectedStrokeIds);
  if (selectedStrokePageId === page.id) {
    for (const stroke of page.strokes || []) if (ids.has(stroke.id))
      drawStroke(ctx, { ...stroke, color: '#4278d4', alpha: 0.42 });
    const box = selectedStrokeBounds(page);
    if (box) {
      ctx.save(); ctx.strokeStyle = '#4278d4'; ctx.lineWidth = 1.5; ctx.setLineDash([5, 4]);
      ctx.strokeRect(box.left - 6, box.top - 6, Math.max(12, box.right - box.left + 12), Math.max(12, box.bottom - box.top + 12));
      ctx.restore();
    }
  }
  if (lasso && lasso.length > 1) {
    ctx.save(); ctx.strokeStyle = '#4278d4'; ctx.lineWidth = 1.5; ctx.setLineDash([5, 4]);
    ctx.beginPath(); ctx.moveTo(lasso[0].x, lasso[0].y);
    for (const point of lasso.slice(1)) ctx.lineTo(point.x, point.y);
    ctx.closePath(); ctx.stroke(); ctx.restore();
  }
}
function pointInPolygon(point, polygon) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i], b = polygon[j];
    if ((a.y > point.y) !== (b.y > point.y)
      && point.x < (b.x - a.x) * (point.y - a.y) / (b.y - a.y || 1e-9) + a.x) inside = !inside;
  }
  return inside;
}
function segmentsIntersect(a, b, c, d) {
  const cross = (p, q, r) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const abC = cross(a, b, c), abD = cross(a, b, d), cdA = cross(c, d, a), cdB = cross(c, d, b);
  const on = (p, q, r) => Math.min(p.x, q.x) - 1e-6 <= r.x && r.x <= Math.max(p.x, q.x) + 1e-6
    && Math.min(p.y, q.y) - 1e-6 <= r.y && r.y <= Math.max(p.y, q.y) + 1e-6;
  if (Math.abs(abC) < 1e-6 && on(a, b, c)) return true;
  if (Math.abs(abD) < 1e-6 && on(a, b, d)) return true;
  if (Math.abs(cdA) < 1e-6 && on(c, d, a)) return true;
  if (Math.abs(cdB) < 1e-6 && on(c, d, b)) return true;
  return ((abC < 0 && abD > 0) || (abC > 0 && abD < 0))
    && ((cdA < 0 && cdB > 0) || (cdA > 0 && cdB < 0));
}
function lassoSelectsStroke(stroke, polygon, lassoBounds) {
  const bounds = strokeBounds(stroke);
  if (!bounds || bounds.right < lassoBounds.left || bounds.left > lassoBounds.right
    || bounds.bottom < lassoBounds.top || bounds.top > lassoBounds.bottom) return false;
  const points = stroke.points || [];
  if (points.some(point => pointInPolygon(point, polygon))) return true;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    for (let j = 0; j < polygon.length; j++)
      if (segmentsIntersect(a, b, polygon[j], polygon[(j + 1) % polygon.length])) return true;
  }
  return false;
}
function finishStrokeLasso(page, polygon) {
  if (!page || polygon.length < 3) { selectedStrokeIds = []; selectedStrokePageId = null; return; }
  const xs = polygon.map(point => point.x), ys = polygon.map(point => point.y);
  const bounds = { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
  selectedStrokeIds = (page.strokes || []).filter(stroke => lassoSelectsStroke(stroke, polygon, bounds))
    .map(stroke => stroke.id).filter(Boolean);
  selectedStrokePageId = selectedStrokeIds.length ? page.id : null;
}
function deleteSelectedStrokes() {
  const page = currentPage();
  if (!page || !selectedStrokeIds.length || selectedStrokePageId !== page.id || liveReadonly()) return false;
  const ids = new Set(selectedStrokeIds), removed = page.strokes.filter(stroke => ids.has(stroke.id));
  if (!removed.length) return false;
  snapshot(); page.strokes = page.strokes.filter(stroke => !ids.has(stroke.id)); sealStep();
  selectedStrokeIds = []; selectedStrokePageId = null;
  touchBook(); persistSoon(); renderCanvas(); redrawPageThumb(page.id);
  try { clearOverlayFor(activePaneIdx()); } catch { /* optional */ }
  try { window.FederwerkLive?.emitLocalStrokeDeletes?.(removed.map(stroke => stroke.id).filter(Boolean)); } catch { /* Live sync optional */ }
  return true;
}
document.addEventListener('keydown', event => {
  if (!selectedStrokeIds.length || (event.key !== 'Delete' && event.key !== 'Backspace')) return;
  if (event.target && event.target.closest && event.target.closest('input,textarea,[contenteditable="true"]')) return;
  if (deleteSelectedStrokes()) event.preventDefault();
});
// Apple Pencil Hover-Preview: Ghost-Kreis am Cursor, kein Zeichnen (nur pen-Hover, Stift/Marker).
function drawHoverPreview(pos, st, idx) {
  const oc = stagePartOf(st, 'overlayCanvas'); if (!oc) return;
  const g = oc.getContext('2d');
  const d = paneDims(idx);
  g.clearRect(0, 0, d.w, d.h);
  const base = tool === 'marker' ? penSize * 3 : penSize;
  g.save();
  g.strokeStyle = penColor; g.globalAlpha = 0.75; g.lineWidth = 1.5;
  g.beginPath(); g.arc(pos.x, pos.y, Math.max(3, base / 2), 0, 7); g.stroke();
  g.globalAlpha = 0.3; g.fillStyle = penColor;
  g.beginPath(); g.arc(pos.x, pos.y, 2, 0, 7); g.fill();
  g.restore();
}
/* ---------- Laserpointer (nur Overlay, nie persistent) ----------
 * Trail aus {x,y,t} in Seiten-Koordinaten, pro aktivem Pane (laserIdx).
 * Rendert Glow-Dot + kurze Spur, verblasst via rAF – kein Snapshot,
 * kein Undo, kein Persist, kein Export (Export nutzt nur drawCanvas). */
let laserTrail = [], laserIdx = 0, laserRaf = 0;
function isLaserActive() { return tool === 'laser'; }
function drawLaserFrame() {
  laserRaf = 0;
  const now = Date.now();
  const col = GrimoireLaser.COLOR, fade = GrimoireLaser.FADE_MS, dotR = GrimoireLaser.DOT_R;
  laserTrail = GrimoireLaser.prune(laserTrail, now, fade);
  const oc = overlayEl(laserIdx);
  if (!oc) { if (laserTrail.length) scheduleLaserFrame(); return; }
  const g = oc.getContext('2d');
  const d = paneDims(laserIdx);
  try { g.clearRect(0, 0, d.w, d.h); } catch { /* ignore */ }
  if (!laserTrail.length) return;
  g.save();
  g.lineCap = 'round'; g.lineJoin = 'round';
  // Spur (älter = transparenter, dünner)
  for (let i = 1; i < laserTrail.length; i++) {
    const a = GrimoireLaser.alphaFor(now - laserTrail[i].t, fade);
    if (a <= 0) continue;
    g.save();
    g.globalAlpha = Math.min(1, 0.55 * a + 0.05);
    g.strokeStyle = col;
    g.lineWidth = Math.max(1, dotR * 0.7 * a + 1);
    g.shadowColor = col; g.shadowBlur = 12 * a;
    g.beginPath();
    g.moveTo(laserTrail[i - 1].x, laserTrail[i - 1].y);
    g.lineTo(laserTrail[i].x, laserTrail[i].y);
    g.stroke();
    g.restore();
  }
  // Kopf: heller Kern + Glow-Ring
  const head = laserTrail[laserTrail.length - 1];
  const ha = GrimoireLaser.alphaFor(now - head.t, fade);
  if (ha > 0) {
    g.save();
    g.globalAlpha = Math.min(1, ha + 0.15);
    g.shadowColor = col; g.shadowBlur = 22;
    g.fillStyle = col;
    g.beginPath(); g.arc(head.x, head.y, dotR, 0, 7); g.fill();
    g.shadowBlur = 0;
    g.globalAlpha = 1;
    g.fillStyle = 'rgba(255,255,255,0.9)';
    g.beginPath(); g.arc(head.x - dotR * 0.18, head.y - dotR * 0.18, Math.max(1.5, dotR * 0.32), 0, 7); g.fill();
    g.restore();
  }
  g.restore();
  if (laserTrail.length) scheduleLaserFrame();
}
function scheduleLaserFrame() { if (!laserRaf) laserRaf = requestAnimationFrame(drawLaserFrame); }
function laserPushFor(idx, pos) {
  laserIdx = idx;
  laserTrail = GrimoireLaser.push(laserTrail, { x: pos.x, y: pos.y, t: Date.now() });
  scheduleLaserFrame();
  // SPEC-38: denselben Punkt an den zweiten Schirm weiterreichen. Das
  // Hauptfenster zeigt den Laser weiterhin lokal – nur die Show sieht ihn mit.
  try { if (typeof window !== 'undefined' && window.FederwerkPresent) window.FederwerkPresent.onLaser(idx, pos); } catch { /* Praesentation optional */ }
}
function stopLaser() {
  laserTrail = [];
  if (laserRaf) { try { cancelAnimationFrame(laserRaf); } catch { /* ignore */ } laserRaf = 0; }
  try { clearOverlayFor(laserIdx); } catch { /* ignore */ }
  try { clearOverlayFor(activePaneIdx()); } catch { /* ignore */ }
}
function clearHoverPreview() {
  if (drawing) return;
  clearOverlayFor(activePaneIdx());
}

// A pen scratch must cross the same ink on at least two of four
// substantial alternating passes. Use raw samples so smoothing cannot
// swallow reversals. The trail is transient, never part of the document.
function scratchVictims(strokes, trail) {
  if (!trail || trail.length < 5) return [];
  let minX=Infinity, maxX=-Infinity, minY=Infinity, maxY=-Infinity;
  for (const p of trail) {
    minX=Math.min(minX,p.x); maxX=Math.max(maxX,p.x);
    minY=Math.min(minY,p.y); maxY=Math.max(maxY,p.y);
  }
  const span = maxX-minX;
  if (span < 18 || maxY-minY > span*1.25) return [];
  const threshold = Math.max(9,span*.38);
  let edge=0, direction=0;
  const turns=[0];
  for (let i=1;i<trail.length;i++) {
    const dx=trail[i].x-trail[edge].x;
    if (!direction && Math.abs(dx)>=threshold) direction=Math.sign(dx);
    if (direction*dx>0) edge=i;
    else if (direction*dx<=-threshold) {
      turns.push(edge);
      direction=-direction;
      edge=i;
    }
  }
  turns.push(edge);
  if (turns.length < 5) return [];
  const hits=new Map();
  const ink=strokes.filter(s=>s.tool==='pen' && !s.closed && !s.fill);
  for (let k=1;k<turns.length;k++) {
    const samples=[];
    for (let j=turns[k-1]+1;j<=turns[k];j++) {
      const a=trail[j-1], b=trail[j];
      const n=Math.max(1,Math.ceil(Math.hypot(b.x-a.x,b.y-a.y)/4));
      for(let t=1;t<=n;t++) samples.push({x:a.x+(b.x-a.x)*t/n,y:a.y+(b.y-a.y)*t/n});
    }
    for (const s of GrimoireErase.collectScribbleVictims(ink,samples,4,{mode:'stroke'}))
      hits.set(s,(hits.get(s)||0)+1);
  }
  return [...hits.keys()].filter(s=>hits.get(s)>=2);
}

function bindStageFor(idx, el) {
  // `el` optional: im Continuous-Scroll-Modus wird JEDE gemountete Buehne
  // gebunden, nicht nur die aktive – sonst waeren Nachbarseiten stumm.
  const stage = el || $(eid('stage', idx));
  if (!stage || stage._splitBound) return;
  stage._splitBound = true;
  // Pencil-vs-Finger-Entscheidung:
  // Stift/Maus -> schreiben, Finger -> scrollen (außer fingerDraw an).
  // Text-/Auswahl-Werkzeug bleibt per Tap auch mit Finger bedienbar.
  const wantsInk = (ev) => GrimoirePencil.shouldInkForPointer(ev, inputPrefs);
  const pushCoalesced = (ev, into) => {
    const list = GrimoirePencil.collectCoalesced(ev);
    let added = 0;
    for (const ce of list) {
      const pos = stagePosFor(ce, idx, stage);
      if (into.trail) {
        if (Date.now()-into.started > 1250) into.trail = null;
        else into.trail.push({x:pos.x,y:pos.y});
      }
      let sm = null;
      if (into.stabilizer) {
        try { sm = into.stabilizer.push({ x: pos.x, y: pos.y, p: pos.p }, (ce.timeStamp || Date.now())); } catch { sm = null; }
        if (!sm) continue; // Jitter-Falle: Micro-Rauschen schlucken
      } else {
        sm = { x: pos.x, y: pos.y, p: pos.p };
      }
      into.points.push(sm);
      added++;
    }
    return added;
  };
  stage.addEventListener('pointerdown', ev => {
    if (ev.pointerType === 'touch' && drawing?.pointerType === 'pen') return;
    if ($('viewBook').classList.contains('active') === false) return;
    if (activePaneIdx() !== idx) setActivePane(idx, true);
    // SPEC-25: Zweit-/Dritt-Finger bricht laufende Ein-Finger-Zeichnung ab
    // (kein Commit), damit Zwei-/Drei-Finger-Tap kein Undo-Artefakt hinterlässt.
    if (ev.isPrimary === false) {
      if (drawing && !drawing.erasing) {
        const moved = drawing.moved;
        drawing = null;
        try { clearOverlayFor(idx); } catch { /* ignore */ }
        if (moved) { touchBook(); persistSoon(); }
      } else if (drawing) { drawing = null; }
      sealStep();
      eraseTrail = null;
      return;
    }
    // Palm-Rejection: Touch kurz nach Stift = Handballen -> ignorieren.
    if (ev.pointerType === 'pen') palmGuard.markPen(Date.now());
    else if (ev.pointerType === 'touch' && palmGuard.isPalmTouch(Date.now())) return;
    // Finger scrollt nativ: kein Ink-Start, kein Capture, kein preventDefault
    // (Browser übernimmt das Scrollen). Nur Ink-Tools sind betroffen;
    // Text/Auswahl bleiben per Tap bedienbar.
    // Laserpointer: immer aktiv (auch Finger), speichert nichts.
    if (isLaserActive()) {
      const posL = stagePosFor(ev, idx, stage);
      if (!currentPage()) return;
      try { stage.setPointerCapture(ev.pointerId); } catch { /* ignore */ }
      try { ev.preventDefault(); } catch { /* ignore */ }
      laserPushFor(idx, posL);
      return;
    }
    const inkTool = (tool === 'pen' || tool === 'marker' || tool === 'eraser');
    if (inkTool && !wantsInk(ev)) return;
    if (inkTool && (ev.pointerType === 'pen' || ev.pointerType === 'touch') && ev.cancelable) ev.preventDefault();
    const pos = stagePosFor(ev, idx, stage);
    const p = currentPage(); if (!p) return;
    if (tool === 'pen' || tool === 'marker') {
      try { stage.setPointerCapture(ev.pointerId); } catch { /* Touch-Scroll darf nicht capturen */ }
      const stab = GrimoirePencil.createStabilizer({ minDistance: 0.45, minCutoff: 1.65, beta: 0.035, dcutoff: 2.5 });
      drawing = { tool, color: penColor, size: tool === 'marker' ? penSize * 3 : penSize, points: [], started: Date.now(), trail: tool === 'pen' ? [] : null, stabilizer: stab, pointerType: String(ev.pointerType || 'mouse') };
      pushCoalesced(ev, drawing);
      if (!drawing.points.length) drawing.points.push({ x: pos.x, y: pos.y, p: pos.p });
      previewStroke(drawing.points, drawing.color, drawing.size, drawing.tool, stage, idx);
    } else if (tool === 'eraser') {
      sealStep(); // der Schritt beginnt erst mit dem ersten Treffer
      try { stage.setPointerCapture(ev.pointerId); } catch { /* ignore */ }
      drawing = { erasing: true, pointerType: String(ev.pointerType || 'mouse') };
      eraseTrail = [{ x: pos.x, y: pos.y, t: Date.now() }];
      eraseAt(pos);
    } else if (tool === 'move') {
      if (ev.target.closest('.text-box,.img-layer > *')) return;
      try { stage.setPointerCapture(ev.pointerId); } catch { /* ignore */ }
      if (selectedStrokePageId === p.id && selectedStrokeIds.length) {
        const bounds = selectedStrokeBounds(p);
        if (bounds && pos.x >= bounds.left - 10 && pos.x <= bounds.right + 10
          && pos.y >= bounds.top - 10 && pos.y <= bounds.bottom + 10) {
          const ids = new Set(selectedStrokeIds);
          drawing = {
            movingStrokes: true, pageId: p.id, start: { x: pos.x, y: pos.y }, bounds: { ...bounds }, moved: false,
            strokes: p.strokes.filter(stroke => ids.has(stroke.id))
              .map(stroke => ({ stroke, points: stroke.points.map(point => ({ ...point })) }))
          };
          ev.preventDefault();
          return;
        }
      }
      drawing = { lasso: true, pageId: p.id, pointerType: String(ev.pointerType || 'mouse'), points: [{ x: pos.x, y: pos.y }] };
      selectedStrokeIds = []; selectedStrokePageId = null;
      drawSelectionOverlay(idx, p, drawing.points);
      ev.preventDefault();
    } else if (tool === 'text') {
      const el = ev.target.closest('.text-box');
      if (el) return; // Klick auf Box wird dort behandelt
      if (liveReadonly()) return; // Liveshare-Gast im Lesemodus legt keine Texte an
      snapshot();
      const box = { id: uid(), x: pos.nx, y: pos.ny, html: 'Neuer Text – doppelklicken für Editor', updatedAt: Date.now() };
      // Textfeld-Upgrade: neue Boxen übernehmen den Default-Stil (grimoireTextDefault).
      GrimoirePencil.applyDefaultToBox(box, GrimoirePencil.getTextDefault());
      p.texts.push(box);
      sealStep();
      selectedBox = box.id;
      touchBook(); persistSoon(); renderTextChange(idx, p);
      try { if (typeof window !== 'undefined' && window.FederwerkLive) window.FederwerkLive.emitLocalText(box); } catch { /* Liveshare optional */ }
    }
  });
  stage.addEventListener('pointermove', ev => {
    // Laserpointer: folgt jeder Bewegung (auch Hover ohne Buttons), nur Overlay.
    if (isLaserActive()) {
      if (ev.isPrimary === false) return;
      if (activePaneIdx() !== idx) { try { setActivePane(idx, true); } catch { /* ignore */ } }
      laserPushFor(idx, stagePosFor(ev, idx, stage));
      return;
    }
    // Apple Pencil Hover (pen, keine Buttons, Stift/Marker): nur Ghost-Vorschau, kein Zeichnen.
    if (!drawing && ev.pointerType === 'pen' && ev.buttons === 0 && (tool === 'pen' || tool === 'marker')) {
      drawHoverPreview(stagePosFor(ev, idx, stage), stage, idx);
      return;
    }
    if (!drawing) return;
    if (ev.isPrimary === false) return;
    // Touch-Scroll während aktivem Ink-Stroke: anderer Pointer -> ignorieren
    // (aktiver Stroke gehört Pen/Maus; Finger-Scroll läuft parallel nativ).
    if (ev.pointerType === 'touch' && drawing.pointerType && drawing.pointerType !== 'touch') return;
    const pos = stagePosFor(ev, idx, stage);
    if (drawing.lasso) {
      const last = drawing.points[drawing.points.length - 1];
      if (Math.hypot(pos.x - last.x, pos.y - last.y) >= 2) {
        if (drawing.points.length >= 256) drawing.points = drawing.points.filter((_, index) => index % 2 === 0);
        drawing.points.push({ x: pos.x, y: pos.y });
      }
      drawSelectionOverlay(idx, currentPage(), drawing.points);
      return;
    }
    if (drawing.movingStrokes) {
      const page = currentPage(), bounds = drawing.bounds;
      if (!page || page.id !== drawing.pageId || !bounds) return;
      const dimensions = paneDims(idx);
      const dx = Math.max(-bounds.left, Math.min(dimensions.w - bounds.right, pos.x - drawing.start.x));
      const dy = Math.max(-bounds.top, Math.min(dimensions.h - bounds.bottom, pos.y - drawing.start.y));
      if (!drawing.moved && Math.hypot(dx, dy) < 1) return;
      if (!drawing.moved) { snapshot(); drawing.moved = true; }
      for (const item of drawing.strokes) item.stroke.points = item.points.map(point => ({ ...point, x: point.x + dx, y: point.y + dy }));
      renderPageCanvas(stage, currentPage(), paneDims(idx));
      drawSelectionOverlay(idx, currentPage());
      return;
    }
    if (drawing.erasing) {
      if (eraseTrail) {
        eraseTrail.push({ x: pos.x, y: pos.y, t: Date.now() });
        if (eraseTrail.length > 60) eraseTrail.splice(0, eraseTrail.length - 60);
      }
      eraseAt(pos); return;
    }
    const before = drawing.points.length;
    pushCoalesced(ev, drawing);
    if (drawing.points.length !== before) {
      previewStroke(drawing.points, drawing.color, drawing.size, drawing.tool, stage, idx);
    }
  });
  stage.addEventListener('pointerleave', () => { if (isLaserActive()) return; clearHoverPreview(); });
  const finish = (ev) => {
    if (ev.pointerType === 'touch' && drawing?.pointerType === 'pen') return;
    // Laser: Button loslassen beendet nur den Druck – der Trail verblasst von selbst.
    if (isLaserActive()) return;
    if (ev.pointerType === 'pen') palmGuard.markPen(Date.now());
    if (!drawing) return;
    const p = currentPage();
    if (drawing.lasso) {
      const lasso = drawing, polygon = lasso.points;
      drawing = null;
      if (ev.type !== 'pointercancel' && p && p.id === lasso.pageId) finishStrokeLasso(p, polygon);
      drawSelectionOverlay(idx, p);
      return;
    }
    if (drawing.movingStrokes) {
      const moved = drawing;
      drawing = null;
      if (moved.moved && p && p.id === moved.pageId) {
        for (const item of moved.strokes) item.stroke.updatedAt = Date.now();
        sealStep();
        touchBook(); persistSoon(); renderCanvas(); redrawPageThumb(p.id);
        try { moved.strokes.forEach(item => window.FederwerkLive?.emitLocalStroke?.(item.stroke)); } catch { /* Live sync optional */ }
      }
      drawSelectionOverlay(idx, p);
      return;
    }
    // SPEC-25 Scribble-Erase: schnelles Hin-und-Her im Radierer löscht alle
    // berührten Strokes ganz (Stroke-Delete), auch im Precision-Modus.
    if (drawing.erasing && eraseTrail && p) {
      try {
        if (GrimoireErase.isScribbleGesture(eraseTrail)) {
          const victims = GrimoireErase.collectScribbleVictims(p.strokes, eraseTrail, undefined, { mode: 'stroke', highlighterOnly: eraserHighlighterOnly });
          if (victims.length) {
            const gone = new Set(victims);
            const goneIds = victims.map(s => s && s.id).filter(Boolean);
            if (!pendingStep) snapshot();
            p.strokes = p.strokes.filter(s => !gone.has(s));
            touchBook(); persistSoon(); renderCanvas(); redrawPageThumb(p.id);
            try { if (goneIds.length && typeof window !== 'undefined' && window.FederwerkLive) window.FederwerkLive.emitLocalStrokeDeletes(goneIds); } catch { /* Liveshare optional */ }
          }
        }
      } catch { /* ignore */ }
      eraseTrail = null;
    }
    if (!drawing.erasing && drawing.points.length && p) {
      if (ev.type === 'pointerup' && !liveReadonly()) {
        const victims = scratchVictims(p.strokes,drawing.trail);
        if (victims.length) {
          const gone = new Set(victims);
          snapshot();
          p.strokes = p.strokes.filter(s => !gone.has(s));
          sealStep();
          drawing = null;
          clearOverlayFor(idx);
          touchBook(); persistSoon(); renderCanvas(); redrawPageThumb(p.id);
          const ids = victims.map(s => s.id).filter(Boolean);
          if (ids.length) window.FederwerkLive?.emitLocalStrokeDeletes?.(ids);
          return;
        }
        // Keep the actual tip position at lift-off despite filter latency.
        const end = stagePosFor(ev,idx,stage);
        const last = drawing.points[drawing.points.length-1];
        if (Math.hypot(end.x-last.x,end.y-last.y)>0.5)
          drawing.points.push({x:end.x,y:end.y,p:last.p});
      }
      // Stabilizer ist Laufzeit-Only (Funktionen) -> nicht persistieren.
      // id/updatedAt: stabile IDs für Liveshare-LWW (harmlos ohne Session).
      const clean = { id: uid(), tool: drawing.tool, color: drawing.color, size: drawing.size, points: drawing.points, updatedAt: Date.now() };
      if (!liveReadonly()) {
        window.FederwerkVoice?.noteStroke?.(p, clean); // Zeitpunkt in der Aufnahme
        snapshot();
        p.strokes.push(clean);
        sealStep();
        touchBook(); persistSoon(); renderCanvas(); redrawPageThumb(p.id);
        try { if (typeof window !== 'undefined' && window.FederwerkLive) window.FederwerkLive.emitLocalStroke(clean); } catch { /* Liveshare optional */ }
      }
    }
    drawing = null;
    sealStep();
    try { clearOverlayFor(activePaneIdx()); } catch { /* ignore */ }
  };
  stage.addEventListener('pointerup', finish);
  stage.addEventListener('pointercancel', finish);
}
function bindStage() { bindStageFor(0); bindStageFor(1); }
function eraseAt(pos) {
  const p = currentPage(); if (!p) return;
  if (liveReadonly()) return; // Liveshare-Gast im Lesemodus radiert nicht
  // SPEC-25: Eraser-Modi + "Nur Highlighter"
  const orig = p.strokes;
  const res = GrimoireErase.filterStrokesForErase(orig, pos, undefined, { mode: eraserMode, highlighterOnly: eraserHighlighterOnly });
  let changed = res.removed.length > 0 || res.kept.length !== orig.length;
  if (!changed) {
    // Umlsortieren erkennen. Ein Set statt orig.indexOf() pro kept-Stroke: der
    // indexOf-Scan war O(n^2) und lief bei jedem pointermove ueber freie Stellen.
    const origSet = new Set(orig);
    changed = res.kept.some(s => !origSet.has(s));
  }
  if (changed) {
    if (!pendingStep) snapshot();
    p.strokes = res.kept; touchBook(); persistSoon(); renderCanvas(); redrawPageThumb(p.id);
    try { const ids = (res.removed || []).map(s => s && s.id).filter(Boolean); if (ids.length && typeof window !== 'undefined' && window.FederwerkLive) window.FederwerkLive.emitLocalStrokeDeletes(ids); } catch { /* Liveshare optional */ }
  }
}
/* SPEC-25: Zwei-Finger-Tap = undo(), Drei-Finger-Tap = redo() (Touch-Handler
 * auf stage, Dauer <300ms, kaum Bewegung -> kein Konflikt mit Pinch-Zoom).
 * Buttons bleiben unverändert. */
function bindTapGesturesFor(idx, el) {
  // Wie bindStageFor: jede gemountete Buehne mitbinden, sonst funktioniert
  // der Zwei-/Drei-Finger-Tap nur auf der aktiven Seite.
  const stage = el || $(eid('stage', idx));
  if (!stage || stage._tapGesturesBound) return;
  stage._tapGesturesBound = true;
  stage.addEventListener('paperzoom', () => { startT = 0; });
  let startT = 0, maxTouches = 0, maxMove = 0;
  const centroid = list => {
    let x = 0, y = 0;
    for (const t of list) { x += t.clientX; y += t.clientY; }
    return { x: x / Math.max(1, list.length), y: y / Math.max(1, list.length) };
  };
  let startCent = null;
  // WebKit can pan a Pencil contact even after pointer capture. Cancel
  // only stylus gestures and simultaneous palm contacts, before scrolling.
  function consumePencilTouch(ev) {
    if (drawing?.pointerType !== 'pen' &&
        !(['pen','marker','eraser'].includes(tool) &&
          Array.from(ev.touches).some(t => t.touchType === 'stylus'))) return false;
    startT = 0;
    startCent = null;
    if (ev.cancelable) ev.preventDefault();
    return true;
  }
  stage.addEventListener('touchstart', ev => {
    if ($('viewBook').classList.contains('active') === false) return;
    if (consumePencilTouch(ev)) return;
    if (ev.touches.length === 1) {
      startT = Date.now(); maxTouches = 1; maxMove = 0;
      startCent = centroid(ev.touches);
    } else if (startT) {
      maxTouches = Math.max(maxTouches, ev.touches.length);
      startCent = centroid(ev.touches);
    }
  }, { passive: false });
  stage.addEventListener('touchmove', ev => {
    if (consumePencilTouch(ev)) return;
    if (!startT || !startCent) return;
    const c = centroid(ev.touches);
    maxMove = Math.max(maxMove, Math.hypot(c.x - startCent.x, c.y - startCent.y));
  }, { passive: false });
  const end = ev => {
    if (!startT) return;
    if (ev.touches.length !== 0) return; // erst wenn alle Finger oben sind
    const dur = Date.now() - startT;
    const n = maxTouches;
    startT = 0; maxTouches = 0; startCent = null;
    if ($('viewBook').classList.contains('active') === false) return;
    const action = GrimoireErase.gestureActionForTap(n, dur, maxMove);
    if (drawing) return; // laufende Zeichnung hat Vorrang (kein Tap)
    // Pinch-Zoom-Schutz: gestureActionForTap liefert nur bei kurz + ruhig
    if (action === 'undo') { try { ev.preventDefault(); } catch { /* ignore */ } undo(); }
    else if (action === 'redo') { try { ev.preventDefault(); } catch { /* ignore */ } redo(); }
  };
  stage.addEventListener('touchend', end);
  stage.addEventListener('touchcancel', () => { startT = 0; maxTouches = 0; startCent = null; });
}
function bindTapGestures() { bindTapGesturesFor(0); bindTapGesturesFor(1); }

/* ---------- Text- & Bild-Layer (pro Pane, Suffix '' / 'B') ---------- */
function renderTextInto(layer, p, sel, idx) {
  if (!layer) return;
  if (!p) { layer.innerHTML = ''; return; }
  layer.innerHTML = '';
  p.texts.forEach(t => {
    const d = document.createElement('div');
    d.className = 'text-box' + (t.id === sel ? ' selected' : '');
    d.style.left = (t.x * 100) + '%';
    d.style.top = (t.y * 100) + '%';
    d.style.maxWidth = '86%';
    // Textfeld-Upgrade: gespeicherter Box-Stil (Default-Stil) als Inline-Style;
    // Altboxen ohne Felder rendern unverändert per CSS.
    if (t.fontSize) d.style.fontSize = t.fontSize + 'px';
    if (t.color) d.style.color = t.color;
    if (t.align) d.style.textAlign = t.align;
    d.innerHTML = sanitizeNoteHtml(t.html);
    // SPEC-07 light: ```query-Block als Live-Trefferliste (nur Anzeige).
    try {
      if ((t.html || '').indexOf('data-lang="query"') !== -1) {
        renderQueryBlocks(d, state.books);
      }
    } catch { /* kaputter Block bleibt Code, kein Crash */ }
    d.onclick = e => { e.stopPropagation(); setActivePane(idx, true); selectedBox = t.id; selectedImg = null; parkActiveUI(); renderAll(); };
    d.ondblclick = e => { e.stopPropagation(); setActivePane(idx, true); openTextEditorForBox(t.id, 'Textbox'); };
    makeDraggable(d, t, 'text', idx);
    layer.appendChild(d);
  });
}
function renderTextLayerFor(idx) {
  const ui = paneUI[idx] || {};
  const sel = (idx === activePaneIdx()) ? selectedBox : (ui.selBox || null);
  renderTextInto($(eid('textLayer', idx)), panePage(idx), sel, idx);
}
function renderTextLayer() { renderTextLayerFor(activePaneIdx()); }
function renderTextChange(idx, page) {
  renderTextLayerFor(idx);
  redrawPageThumb(page.id, idx);
  const other = 1 - idx;
  if (!splitEnabled() || paneBookId(other) !== paneBookId(idx)) return;
  const stage = stageForPageId(other, page.id);
  if (stage) renderTextInto(stagePartOf(stage, 'textLayer'), page, paneUI[other].selBox, other);
  redrawPageThumb(page.id, other);
}
/* SPEC-07 light: eingebetteter ```query-Block in Textboxen.
 * Rendert die Query als Live-Trefferliste (Titel + Snippet), max 5 Treffer
 * (limit unten). LIMIT (bewusst Anzeige-only):
 * Klick springt NICHT in die Treffer (kein Cursor/Scroll), keine Historie,
 * kein Kontext-Snippet mit Zeilennummer – nur Titel + Textanriss.
 * Betrifft nur die Anzeige (box.html bleibt unverändert, Editor lädt roh). */
function renderQueryBlocks(container, allBooks) {
  const blocks = container.querySelectorAll('pre > code[data-lang="query"]');
  blocks.forEach(code => {
    const pre = code.parentElement;
    if (!pre) return;
    const q = (code.textContent || '').trim();
    let ranked = [];
    try {
      const parsed = GrimoireSearch.parseQuery(q);
      if (parsed && !parsed.isEmpty) ranked = GrimoireSearch.rankBooks(allBooks || [], parsed);
    } catch { ranked = []; }
    const limit = 5;
    const top = ranked.slice(0, limit);
    const box = document.createElement('div');
    box.className = 'grimoire-query-results';
    box.style.cssText = 'border:1px dashed #8b5a2b;border-radius:6px;padding:6px 8px;font-size:13px;';
    let html = '<div style="font-size:12px;opacity:.75;margin-bottom:4px">🔎 <code>query</code>: '
      + esc(q.slice(0, 80) || '–') + ' · ' + ranked.length + ' Treffer (nur Anzeige, max ' + limit + ' – Klick springt nicht)</div>';
    if (!top.length) {
      html += '<div style="opacity:.7">Keine Treffer.</div>';
    } else {
      html += top.map(r => {
        const first = ((r.book.pages || []).flatMap(p => p.texts || []))[0];
        const snip = first ? stripHtml(first.html).slice(0, 80) : '–';
        return '<div style="padding:2px 0;border-top:1px solid rgba(139,90,43,.25)">📖 <b>' + esc(r.book.title) + '</b>'
          + '<span style="opacity:.75"> – ' + esc(snip) + '</span></div>';
      }).join('');
    }
    box.innerHTML = html;
    pre.replaceWith(box);
  });
}
function renderImgInto(layer, p, sel, idx) {
  if (!layer) return;
  if (!p) { layer.innerHTML = ''; return; }
  layer.innerHTML = '';
  p.images.forEach(im => {
    const d = document.createElement('div');
    d.className = 'img-item' + (im.id === sel ? ' selected' : '');
    d.style.left = (im.x * 100) + '%';
    d.style.top = (im.y * 100) + '%';
    d.style.width = (im.w * 100) + '%';
    d.style.aspectRatio = 'auto';
    const img = document.createElement('img');
    // blob:-Refs lösen asynchron auf (Cache in GrimoireStore), Rest direkt
    if (im.src && String(im.src).startsWith('blob:')) {
      // Merksatz, damit patchResolvedAssetUrls() genau dieses Bild treffen kann,
      // ohne den ganzen Layer neu aufzubauen.
      img.setAttribute('data-asset-ref', String(im.src));
      img.setAttribute('data-asset-url', '');
    }
    img.src = safeAssetUrl(GrimoireStore.url(im.src) || TRANSPARENT_PIXEL, true) || TRANSPARENT_PIXEL;
    img.draggable = false;
    img.style.height = 'auto';
    d.appendChild(img);
    const h = document.createElement('div');
    h.className = 'img-handle'; h.textContent = '⤡';
    h.onpointerdown = e => { e.stopPropagation(); e.preventDefault(); setActivePane(idx, true); startResize(e, im); };
    d.appendChild(h);
    d.onclick = e => { e.stopPropagation(); setActivePane(idx, true); selectedImg = im.id; selectedBox = null; parkActiveUI(); renderAll(); };
    d.ondblclick = async e => {
      e.stopPropagation(); setActivePane(idx, true);
      const ok = await FederwerkDialog.confirm('Bild entfernen?', { title: 'Bild entfernen', danger: true }).catch(() => false);
      if (ok) { snapshot(); const pg = currentPage(); pg.images = pg.images.filter(x => x.id !== im.id); sealStep(); selectedImg = null; touchBook(); persistSoon(); renderAll(); }
    };
    makeDraggable(d, im, 'img', idx);
    layer.appendChild(d);
  });
}
function renderImgLayerFor(idx) {
  const ui = paneUI[idx] || {};
  const sel = (idx === activePaneIdx()) ? selectedImg : (ui.selImg || null);
  renderImgInto($(eid('imgLayer', idx)), panePage(idx), sel, idx);
}
function renderImgLayer() { renderImgLayerFor(activePaneIdx()); }
/* Aufgeloeste Blob-URLs in den bestehenden <img>-Knoten einsetzen, statt den
 * Bild-Layer neu zu bauen. GrimoireStore meldet jede einzelne Aufloesung; ein
 * Vollneubau je Aufloesung war beim Oeffnen einer Seite mit 20 Bildern
 * 20 x 20 Element-Konstruktionen. Gibt die Zahl der patchbaren (blob:-)
 * <img>-Knoten zurueck – bei 0 muss der Aufrufer neu rendern. */
function patchResolvedAssetUrls() {
  let found = 0;
  for (const layer of document.querySelectorAll('.stage > [data-part="imgLayer"]')) {
    const imgs = layer.querySelectorAll('img[data-asset-ref]');
    for (let k = 0; k < imgs.length; k++) {
      const el = imgs[k];
      const ref = el.getAttribute('data-asset-ref');
      if (!ref) continue;
      found++;
      const raw = GrimoireStore.url(ref);
      if (!raw) continue;
      const u = safeAssetUrl(raw, true);
      if (!u || u === TRANSPARENT_PIXEL) continue;
      if (el.getAttribute('data-asset-url') === u) continue;
      el.setAttribute('data-asset-url', u);
      el.src = u;
    }
  }
  return found;
}
function makeDraggable(el, obj, kind, idx = activePaneIdx()) {
  el.onpointerdown = e => {
    if (tool !== 'move' && !(kind === 'text' && tool === 'text')) return;
    if (e.target.classList && e.target.classList.contains('img-handle')) return;
    e.preventDefault();
    // Beim Bereichswechsel baut renderAll die Ebenen neu auf. Das Element
    // für die laufende Geste danach aus der richtigen Ebene holen.
    const text = kind === 'text';
    if (idx !== activePaneIdx()) {
      setActivePane(idx, true);
      const items = text ? currentPage().texts : currentPage().images;
      const layer = $(eid(text ? 'textLayer' : 'imgLayer', idx));
      el = layer?.children[items.indexOf(obj)];
      if (!el) return;
    }
    const stage = $(eid('stage', activePaneIdx())).getBoundingClientRect();
    const startX = e.clientX, startY = e.clientY, ox = obj.x, oy = obj.y;
    e.stopPropagation();
    selectedBox = kind === 'text' ? obj.id : null;
    selectedImg = kind === 'img' ? obj.id : null;
    document.querySelectorAll('.text-box.selected, .img-item.selected').forEach(node => node.classList.remove('selected'));
    el.classList.add('selected');
    const maxX = kind === 'text' ? .9 : .95;
    const move = me => { obj.x = Math.min(maxX, Math.max(0, ox + (me.clientX - startX) / stage.width)); obj.y = Math.min(.95, Math.max(0, oy + (me.clientY - startY) / stage.height)); el.style.left = obj.x * 100 + '%'; el.style.top = obj.y * 100 + '%'; };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      sealStep(); touchBook(); persistSoon();
      if (splitEnabled() && panePage(1 - idx) === currentPage()) {
        if (text) renderTextLayerFor(1 - idx);
        else renderImgLayerFor(1 - idx);
      }
    };
    snapshot();
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };
}
function startResize(e, im) {
  const stage = $(eid('stage', activePaneIdx())).getBoundingClientRect();
  const startX = e.clientX, ow = im.w;
  snapshot();
  const move = me => { im.w = Math.min(.95, Math.max(.05, ow + (me.clientX - startX) / stage.width)); renderImgLayer(); };
  const up = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', up);
    sealStep(); touchBook(); persistSoon(); renderImgLayer();
    const other = 1 - activePaneIdx();
    if (splitEnabled() && panePage(other) === currentPage()) renderImgLayerFor(other);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
}
function importImage(ev) {
  const files = ev.target.files && Array.from(ev.target.files); if (!files || !files.length) return;
  const p = currentPage(); if (!p) return;
  files.forEach(f => importImageFileAsOverlay(f));
  ev.target.value = '';
}
function importImageFileAsOverlay(f) {
  const p = currentPage(); if (!p || !f) return;
  if (importTooBig(f, 'image')) { importReject(f.name, 'image'); return; }
  const img = new Image();
  img.onload = () => {
    if (importTooManyPixels(img.width, img.height)) {
      try { URL.revokeObjectURL(img.src); } catch { /* ignore */ }
      importReject(f.name, 'image');
      return;
    }
    const max = 800;
    const sc = Math.min(1, max / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * sc); c.height = Math.round(img.height * sc);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    URL.revokeObjectURL(img.src);
    // Snapshot passiert in importImageBlob direkt vor dem Push (ein Undo-Schritt)
    c.toBlob(b => importImageBlob(b || c), 'image/jpeg', 0.85);
  };
  img.src = URL.createObjectURL(f);
}
function importImageBlob(blob) {
  // Canvas-Blob (oder Datei) in Blob-Store legen -> kurze blob:-Ref statt dataURL
  const idx = activePaneIdx(), b = openBook(), pid = currentPage()?.id; if (!b || !pid) return;
  GrimoireStore.putBlob(blob).then(src => {
    // Bis hier kann ein anderer Bereich oder eine andere Seite aktiv sein.
    const p = b.pages.find(x => x.id === pid);
    if (!src || !p) return;
    startStep(idx, p);
    p.images.push({ id: uid(), x: 0.15, y: 0.25, w: 0.5, src });
    sealStep();
    if (openBook() === b) touchBook(); else b.updatedAt = Date.now();
    persistSoon(); renderAll();
    setTool('move');
  });
}

/* ---------- Import als neue Seite(n) (SPEC-32, ohne Cloud) ---------- */
// Bild -> neue Seite mit Bild als Hintergrund (bg, Layer-Trennung: Ink liegt darüber).
// max 1600px lange Kante, JPEG 0.85, danach Sprung auf die neue Seite.
function importImageAsNewPage(file, opts) {
  opts = opts || {};
  const jump = opts.jump !== false;
  return new Promise(resolve => {
    const b = openBook(); if (!b || !file) { resolve(null); return; }
    if (importTooBig(file, 'image')) { importReject(file.name, 'image'); resolve(null); return; }
    if (!currentPage()) { resolve(null); return; }
    const finishWithDataUrl = async (dataUrl, natW, natH) => {
      try {
        let src = dataUrl;
        if (typeof src === 'string' && src.startsWith('data:')) {
          src = await GrimoireStore.putDataUrl(src);
        }
        const book = openBook(); if (!book || (opts.target && opts.target !== book) || liveReadonly()) { resolve(null); return; }
        // Bild-Seite im nativen Seitenverhältnis (Breite 1000, Höhe proportional)
        const page = { ...PagesImport.buildNewPageModel({ bg: src || null, size: PagesImport.sizeForImage(natW, natH) }), id: uid() };
        const idx = book.pages.findIndex(x => x.id === activePageId());
        book.pages.splice(idx + 1, 0, page);
        if (jump) setActivePageId(page.id);
        touchBook(); persistSoon(); renderAll();
        resolve(page.id);
      } catch { resolve(null); }
    };
    // Datei -> Image-Element -> Canvas (1600px-Limit) -> JPEG-dataURL
    let objUrl = null;
    try { objUrl = URL.createObjectURL(file); } catch { resolve(null); return; }
    const img = new Image();
    img.onload = () => {
      try {
        if (importTooManyPixels(img.width, img.height)) { importReject(file.name, 'image'); resolve(null); return; }
        const lim = PagesImport.MAX_IMAGE_LONG_EDGE;
        const sc = Math.min(1, lim / Math.max(img.width || 1, img.height || 1));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round((img.width || 1) * sc));
        c.height = Math.max(1, Math.round((img.height || 1) * sc));
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        try { URL.revokeObjectURL(objUrl); } catch { /* ignore */ }
        if (c.toBlob) c.toBlob(blob => {
          if (!blob) { try { resolve(null); } catch { /* ignore */ } return; }
          const r = new FileReader();
          r.onload = () => finishWithDataUrl(r.result, c.width, c.height);
          r.onerror = () => resolve(null);
          r.readAsDataURL(blob);
        }, 'image/jpeg', 0.85);
        else {
          try { finishWithDataUrl(c.toDataURL('image/jpeg', 0.85), c.width, c.height); } catch { resolve(null); }
        }
      } catch { try { URL.revokeObjectURL(objUrl); } catch { /* ignore */ } resolve(null); }
    };
    img.onerror = () => { try { URL.revokeObjectURL(objUrl); } catch { /* ignore */ } resolve(null); };
    img.src = objUrl;
  });
}
// <input>-Handler (multi-select): pro Bild eine neue Seite, danach Sprung zur ersten neuen Seite.
function importImageAsPage(ev) {
  const files = (ev.target.files && Array.from(ev.target.files)) || [];
  if (!files.length) return;
  ev.target.value = '';
  (async () => {
    const ids = [];
    for (let i = 0; i < files.length; i++) {
      setSaveStatus('Importiere Bild ' + (i + 1) + '/' + files.length + ' …');
      const id = await importImageAsNewPage(files[i], { jump: false });
      if (id) ids.push(id);
    }
    if (ids.length) { setActivePageId(ids[0]); renderAll(); }
    persistSoon();
    setSaveStatus(ids.length ? '💾 gespeichert (' + ids.length + ' Bild-Seite(n))' : '💾 gespeichert');
  })().catch(() => setSaveStatus('💾 gespeichert'));
}
// PDF-Seitenzahl via pdf.js (nur Zählen, kein Rendern).
async function gnGetPdfPageCount(pdfBytes) {
  const pdfjs = await gnPdfJs();
  const task = pdfjs.getDocument(gnPdfOptions(pdfBytes.slice()));
  let timer;
  try {
    const pdf = await Promise.race([task.promise, new Promise((_, reject) => {timer = setTimeout(() => reject(new Error('PDF-Zeitlimit')), 30000);})]);
    return pdf.numPages || 0;
  } finally { clearTimeout(timer); try { await task.destroy(); } catch { /* ignore */ } }
}
// PDF -> pro PDF-Seite eine neue Federwerk-Seite mit bg (sequentiell, lazy-freundlich).
// pageRangeStr z. B. „1-3,5", leer = alle. Offline -> Hinweis-Textbox statt bg.
async function importPdfAsNewPages(file, pageRangeStr, opts) {
  opts = opts || {};
  const book = opts.detached || openBook(); if (!book || !file) return [];
  if (importTooBig(file, 'pdf')) { importReject(file.name, 'pdf'); return []; }
  let pdfBytes;
  try { pdfBytes = new Uint8Array(await file.arrayBuffer()); }
  catch { return []; }
  if (!pdfBytes.length) return [];
  let total = 0;
  try { total = await gnGetPdfPageCount(pdfBytes); }
  catch (e) {
    console.warn('PDF-Seitenzahl nicht lesbar (offline?):', e);
    total = 0;
  }
  const createdIds = [];
  const insertAfterIdx = () => book.pages.findIndex(x => x.id === activePageId());
  // Offline-Fallback: pdf.js gar nicht ladbar -> eine Hinweis-Seite statt N Seiten.
  if (!total) {
    if (opts.strict) throw new Error('PDF nicht lesbar oder PDF-Renderer nicht verfügbar');
    const page = newPage();
    page.texts.push({ id: uid(), x: 0.06, y: 0.015, html: PagesImport.offlinePdfFallbackHtml(file.name, null) });
    book.pages.splice(insertAfterIdx() + 1, 0, page);
    createdIds.push(page.id);
    setActivePageId(page.id);
    touchBook(); persistSoon(); renderAll();
    return createdIds;
  }
  if (!String(pageRangeStr || '').trim() && total > 200) throw new Error('PDF enthält mehr als 200 Seiten; bitte Seitenbereich auswählen');
  const wanted = PagesImport.parsePageRange(pageRangeStr, total);
  if (!wanted.length) return [];
  if (wanted.length > 200) throw new Error('PDF enthält mehr als 200 Seiten');
  const staged = [];
  for (let i = 0; i < wanted.length; i++) {
    const pgNo = wanted[i];
    setSaveStatus(PagesImport.pdfImportStatus(i + 1, wanted.length, file.name));
    // UI zwischen Seiten atmen lassen (große PDFs frieren nicht ein)
    await new Promise(r => setTimeout(r, 0));
    let bg = null;
    let bgW = 0, bgH = 0;
    try {
      const url = await gnRenderPdfPage(pdfBytes.slice(), pgNo, 1000);
      bg = await GrimoireStore.putDataUrl(url);
      // Gerenderte PDF-Maße -> natives Seitenformat (statt A4-Streckung)
      try {
        const nat = await naturalSizeOfDataUrl(url);
        if (nat && nat.w > 0 && nat.h > 0) { bgW = nat.w; bgH = nat.h; }
      } catch { /* Default-Format */ }
    } catch (e) {
      console.warn('PDF-Hintergrund Seite ' + pgNo + ':', e);
      bg = null;
    }
    const page = { ...PagesImport.buildNewPageModel({ bg, size: bg ? PagesImport.sizeForImage(bgW, bgH) : null }), id: uid() };
    if (!bg) {
      if (opts.strict) throw new Error('PDF-Seite ' + pgNo + ' konnte nicht gerendert werden');
      page.texts.push({ id: uid(), x: 0.06, y: 0.015, html: PagesImport.offlinePdfFallbackHtml(file.name, pgNo) });
    }
    if (opts.strict) staged.push(page);
    else {
      const at = insertAfterIdx() + 1 + i;
      book.pages.splice(at, 0, page);
    }
    createdIds.push(page.id);
    if (!opts.strict) { touchBook(); persistSoon(); }
    // Kein Rail-Neubau pro Seite: der Lauf am Ende (renderAll) baut die Rail
    // ohnehin einmal komplett neu auf. Bei 200 PDF-Seiten waeren das 200 Volldurchlaeufe.
  }
  if (opts.detached) return staged;
  if (opts.strict) {
    if (openBook() !== book || liveReadonly()) throw new Error('Notizbuch während des Imports gewechselt');
    book.pages.splice(insertAfterIdx() + 1, 0, ...staged);
  }
  setActivePageId(createdIds[0]);
  touchBook(); persistSoon(); renderAll();
  setSaveStatus('💾 gespeichert (' + createdIds.length + ' PDF-Seite(n))');
  return createdIds;
}
/* PDF annotation project: create only after all selected PDF pages render. */
let pdfWorkspaceImportRunning = false;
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

async function importLibraryFiles(input) {
  const files = Array.from(input.files);
  input.value = '';
  const selection = files => ({target:{files, value:''}});
  const json = [], notes = [], pages = [];
  for (const file of files) {
    if (/\.excalidraw$/i.test(file.name)) await createDrawing(file);
    else if (/\.json$/i.test(file.name)) json.push(file);
    else if (/\.goodnotes$/i.test(file.name)) notes.push(file);
    else if (/\.pdf$/i.test(file.name)) await importPdfWorkspace(selection([file]));
    else pages.push(file);
  }
  if (pages.length) {
    const book = newBook(pages[0].name.replace(/\.[^.]+$/, ''));
    const placeholder = book.pages[0];
    state.books.unshift(book);
    openBookView(book.id);
    await importDocumentsAsPages(selection(pages));
    if (book.pages.length > 1 && book.pages[0] === placeholder &&
        !placeholder.strokes?.length && !placeholder.texts?.length && !placeholder.images?.length) {
      book.pages.shift();
      renderAll();
      persistSoon();
    }
  }
  if (notes.length) await importGoodNotes(selection(notes));
  if (json.length) importAllJSON(selection(json));
}

function choosePdfWorkspace() {
  const input = $('pdfWorkspaceFile'); if (input) input.click();
}
async function importPdfWorkspace(ev) {
  const file = ev.target.files && ev.target.files[0]; ev.target.value = '';
  if (!file || pdfWorkspaceImportRunning || openBook()?._guestSession) return;
  pdfWorkspaceImportRunning = true;
  const book = newBook(file.name.replace(/\.pdf$/i, '') || 'PDF');
  book.kind = 'pdf';
  try {
    const range = await FederwerkDialog.prompt('Seitenbereich (z. B. 1–3,5; leer = alle Seiten). Seiten werden als annotierbare Bilder importiert.', '', {title:'PDF-Notizbuch'});
    if (range === null) return;
    const pages = await importPdfAsNewPages(file, range.replace(/–/g, '-'), {strict:true,detached:book});
    if (!pages.length) throw new Error('Keine PDF-Seiten ausgewählt');
    if (openBook()?._guestSession) throw new Error('Import in Gastansicht nicht verfügbar');
    if (book.folderId && !(state.folders || []).some(f=>f.id===book.folderId)) throw new Error('Zielordner nicht mehr vorhanden');
    book.pages = pages; book.updatedAt = Date.now();
    state.books.unshift(book);
    persistNow(); renderLibrary(); openBookView(book.id);
    setSaveStatus('💾 PDF-Notizbuch gespeichert');
    globalThis.posthog?.capture('document_imported', { format: 'pdf', page_count: pages.length });
  } catch(e) { alert('PDF-Notizbuch konnte nicht importiert werden: '+e.message); }
  finally { pdfWorkspaceImportRunning = false; }
}

/* Eine Seite in Originalgröße zeichnen (PDF-, PNG- und IServ-Ausgabe).
 * strictImages: fehlende Bilder brechen ab, statt still ausgelassen zu werden. */
async function renderPageToCanvas(page, book, { background = FederwerkPaper.bgFor(book.paper), strictImages = false } = {}) {
  const dims = pageDimsOf(page, book.paper);
  const canvas = document.createElement('canvas');
  canvas.width = dims.w; canvas.height = dims.h;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = background; ctx.fillRect(0, 0, dims.w, dims.h);
  const drawImage = async (ref, place) => {
    try {
      const src = await GrimoireStore.dataUrl(ref);
      if (!src) throw new Error('Ein Bild fehlt – bitte synchronisieren und erneut versuchen');
      place(await new Promise((ok, fail) => {
        const img = new Image();
        img.onload = () => ok(img);
        img.onerror = () => fail(new Error('Bild konnte nicht geladen werden'));
        img.src = src;
      }));
    } catch (e) { if (strictImages) throw e; }
  };
  if (page.bg) await drawImage(page.bg, img => ctx.drawImage(img, 0, 0, dims.w, dims.h));
  for (const im of page.images || []) {
    const w = im.w * dims.w;
    await drawImage(im.src, img => ctx.drawImage(img, im.x * dims.w, im.y * dims.h, w, img.height * w / img.width));
  }
  for (const stroke of page.strokes || []) drawStroke(ctx, stroke);
  ctx.fillStyle = '#2a1a0e'; ctx.font = '22px serif';
  for (const t of page.texts || []) {
    let y = t.y * dims.h + 24;
    const x = t.x * dims.w + 8, maxWidth = Math.max(1, dims.w - x - 8);
    for (const paragraph of stripHtml(t.html).split('\n')) {
      let line = '';
      for (const token of paragraph.split(/\s+/)) {
        const next = line ? line + ' ' + token : token;
        if (line && ctx.measureText(next).width > maxWidth) { ctx.fillText(line, x, y, maxWidth); y += 26; line = token; }
        else line = next;
      }
      if (line) ctx.fillText(line, x, y, maxWidth);
      y += 26;
    }
  }
  return canvas;
}
let pdfWorkspaceExportRunning = false;
async function exportPdfWorkspace() {
  const book=openBook();
  if (!book || guestExportDenied(book) || pdfWorkspaceExportRunning) return;
  if (!book.pages || !book.pages.length) return;
  pdfWorkspaceExportRunning=true;
  const snapshot=JSON.parse(JSON.stringify(book));
  try {
    if (snapshot.pages.length>200) throw new Error('Maximal 200 PDF-Seiten pro Export');
    const pages=[];let totalBytes=0;
    for(const page of snapshot.pages) {
      const canvas=await renderPageToCanvas(page,snapshot,{background:'#fff',strictImages:true});
      const blob=await new Promise((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(new Error('Seitenbild nicht exportierbar')), 'image/jpeg',.9));
      const jpeg=new Uint8Array(await blob.arrayBuffer());totalBytes+=jpeg.length;
      if(totalBytes>64*1024*1024) throw new Error('PDF-Export über 64 MB');
      pages.push({width:canvas.width,height:canvas.height,jpeg}); canvas.width=1;canvas.height=1;
    }
    const bytes=FederwerkPdfWorkspace.buildPdf(pages);
    download((snapshot.title || 'Notizbuch').replace(/[\\/:*?"<>|]/g,'_')+'.pdf', bytes, 'application/pdf');
    setSaveStatus('✅ PDF mit Anmerkungen exportiert');
    globalThis.posthog?.capture('document_exported', { format: 'pdf', page_count: pages.length });
  } catch(e) { alert('PDF-Export fehlgeschlagen: '+e.message); }
  finally { pdfWorkspaceExportRunning=false; }
}

// <input>-Handler für PDF-Import als neue Seiten (Bereich per Dialog wählbar).
async function importPdfAsPages(ev) {
  const files = (ev.target.files && Array.from(ev.target.files)) || [];
  if (!files.length) return;
  ev.target.value = '';
  const range = await FederwerkDialog.prompt('Seitenbereich (z. B. 1-3,5 – leer = alle Seiten):', '', { title: 'PDF-Import' }).catch(() => null);
  if (range === null) return;
  try {
    for (const f of files) await importPdfAsNewPages(f, range);
    globalThis.posthog?.capture('document_imported', { format: 'pdf', file_count: files.length });
  } catch (e) {
    setSaveStatus('💾 gespeichert');
    alert('PDF-Import fehlgeschlagen: ' + e.message);
  }
}

/* Einen Thumb-Canvas bemalen (Contain in 140×198-Box). Aus renderRailFor
 * ausgelagert, weil derselbe Code zwei Wege bedient: der Volldurchlauf unten
 * und der Einzelfall `redrawPageThumb`, wenn sich nur eine Seite geaendert hat. */
function paintThumbCanvas(c, page, book) {
  const pd = pageDimsOf(page, book && book.paper);
  const tScale = Math.min(140 / pd.w, 198 / pd.h);
  const tw = Math.max(1, Math.round(pd.w * tScale)), th = Math.max(1, Math.round(pd.h * tScale));
  // Nur bei echter Groessenaenderung setzen: width/height setzen verwirft den
  // Canvas-Puffer, beim blossen Neuzeichnen ist das reine Arbeit.
  if (c.width !== tw) c.width = tw;
  if (c.height !== th) c.height = th;
  const g = c.getContext('2d');
  g.fillStyle = FederwerkPaper.bgFor(book && book.paper); g.fillRect(0, 0, tw, th);
  g.save(); g.scale(tw / pd.w, th / pd.h);
  (page.strokes || []).forEach(s => drawStroke(g, s));
  g.restore();
}
/* Genau EINEN Thumb neu bemalen. Jede Ink-Aenderung (Strich, Radierer, Text)
 * betrifft nur die aktive Seite. Ein renderRailFor() wuerde dagegen den kompletten
 * Rail-Inhalt verwerfen und jeden Stroke jeder Seite neu durch den Renderer
 * schicken – bei 300 Seiten ein Rebuild pro pointermove. */
function redrawPageThumb(pageId, paneIdx) {
  try {
    const key = (paneIdx == null) ? activePaneIdx() : (paneIdx === 1 ? 1 : 0);
    const rail = $(eid('pageRail', key));
    if (!rail) return false;
    const byPage = rail._thumbByPage;
    if (!byPage || !byPage.get) return false;
    const thumb = pageId ? byPage.get(pageId) : null;
    if (!thumb || !thumb.firstChild || typeof thumb.firstChild.getContext !== 'function') return false;
    const b = paneBook(key);
    const page = (b && b.pages) ? b.pages.find(p => p.id === pageId) : null;
    if (!page) return false;
    paintThumbCanvas(thumb.firstChild, page, b);
    return true;
  } catch { return false; }
}
/* ---------- Rail / Status / Paper (pro Pane) ---------- */
function renderRailFor(idx) {
  const rail = $(eid('pageRail', idx));
  if (!rail) return;
  const b = paneBook(idx); if (!b) { rail.innerHTML = ''; rail._thumbByPage = null; rail._selectedThumb = null; return; }
  const curPid = panePageId(idx);
  rail.innerHTML = '';
  // Index Seiten-ID -> Thumb, damit das Blättern im Continuous-Scroll-Modus
  // O(1) markieren kann, statt bei jeder Seite ueber alle Thumbnails zu laufen.
  const thumbByPage = new Map();
  rail._thumbByPage = thumbByPage;
  rail._selectedThumb = null;
  b.pages.forEach((p, i) => {
    const d = document.createElement('div');
    d.className = 'page-thumb' + (p.id === curPid ? ' selected' : '');
    d.setAttribute('data-pid', p.id || '');
    if (p.id) thumbByPage.set(p.id, d);
    if (p.id === curPid) rail._selectedThumb = d;
    // Thumbnail im nativen Seitenverhältnis (Contain in 140×198-Box)
    const c = document.createElement('canvas');
    paintThumbCanvas(c, p, b);
    const label = document.createElement('div');
    label.className = 'thumb-label';
    label.textContent = String(i + 1);
    d.tabIndex = 0; d.setAttribute('role','button'); d.setAttribute('aria-label','Seite ' + (i+1));
    d.onkeydown = e => { if (e.target !== d) return; if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); d.click(); } };
    d.appendChild(c); d.appendChild(label);
    const mv = document.createElement('button');
    mv.type = 'button';
    mv.className = 'thumb-move';
    mv.textContent = '⋮';
    mv.title = 'Seite verschieben …';
    mv.setAttribute('aria-label', 'Seite ' + (i + 1) + ' verschieben');
    mv.onclick = e => FederwerkMove.pickForPage(idx, p.id, e);
    d.appendChild(mv);
    d.title = 'Seite öffnen – ziehen zum Verschieben (Alt+Pfeiltasten)';
    d.onclick = () => { setActivePane(idx, true); gotoPageInPane(p.id, idx); };
    rail.appendChild(d);
  });
  // Button am Ende der letzten Seite: saubere Vorlagen-Kopie (ohne
  // Handschrift/Textfelder/Marker, nur Hintergrund-Struktur).
  const tpl = document.createElement('button');
  tpl.type = 'button';
  tpl.className = 'page-thumb page-thumb--template no-print';
  tpl.title = 'Letzte Seite als leere Vorlage duplizieren (ohne Handschrift, Textfelder, Marker – nur Hintergrund)';
  tpl.setAttribute('aria-label', 'Letzte Seite als leere Vorlage duplizieren (ohne Handschrift, Textfelder, Marker)');
  tpl.innerHTML = '<span class="thumb-plus" aria-hidden="true">+</span>'
    + '<span class="thumb-label">Vorlage<br>∅ Handschrift/Text/Marker</span>';
  tpl.onclick = (e) => {
    if (e) e.stopPropagation();
    setActivePane(idx, true);
    // Auf letzte Seite springen, dann deren saubere Vorlage anhängen.
    const bb = paneBook(idx);
    if (bb && bb.pages.length) {
      const lastId = bb.pages[bb.pages.length - 1].id;
      setPanePageAndRender(idx, lastId);
    }
    duplicatePageAsTemplate();
  };
  rail.appendChild(tpl);
  syncStatusPageFor(idx);
}
/* Rail-Aufbau nur bei echter Aenderung.
 *
 * Gemessen (40 Seiten): renderAll() kostete 14,0 ms, davon 11,9 ms allein
 * renderRailFor – der Volldurchlauf schickt jeden Stroke jeder Seite neu durch
 * den Renderer. renderAll() laeuft aber bei jedem Seitenwechsel, jeder
 * Textbox, jedem Liveshare-Ereignis und jedem Sync-Touch, obwohl sich die
 * Thumbnails dabei fast nie aendern.
 *
 * Der Stempel deckt alles ab, was ein Thumb beeinflusst: Seitenliste,
 * Seitenformat, Buchpapier und die Zahl der Strokes je Seite. Letzteres ist
 * O(Seiten) – praktisch gratis – und faengt jede Tinte-Aenderung auch dann,
 * wenn eine Stelle den Weg ueber redrawPageThumb()/invalidateRail() vergisst.
 * Die restlichen Wege sind bewusst doppelt abgesichert:
 * Auswahl ueber updateRailSelection() (O(1) ueber rail._thumbByPage),
 * Thumb-Inhalt einer bearbeiteten Seite ueber redrawPageThumb(),
 * undo/redo und Liveshare ueber invalidateRail() in restore()/touchAndRender(). */
function railStampFor(idx) {
  const b = paneBook(idx);
  if (!b) return '';
  const pages = b.pages || [];
  const parts = [b.id || '', b.paper || ''];
  for (let k = 0; k < pages.length; k++) {
    const p = pages[k];
    if (!p) { parts.push(''); continue; }
    parts.push((p.id || '') + '@' + (p.size || '') + '#'
      + ((p.strokes && p.strokes.length) || 0));
  }
  return parts.join('|');
}
function invalidateRail(idx) {
  try {
    const rail = $(eid('pageRail', (idx == null) ? activePaneIdx() : idx));
    if (rail) rail._sig = null;
  } catch { /* Rail optional */ }
}
function syncRailFor(idx) {
  const rail = $(eid('pageRail', idx));
  if (!rail) return false;
  const sig = railStampFor(idx);
  if (rail._sig !== sig) { rail._sig = sig; renderRailFor(idx); return true; }
  updateRailSelection(idx);
  syncStatusPageFor(idx);
  return false;
}
function applyPaperToStage(st, page, book) {
  if (!st) return;
  // Alle Papier-Klassen abräumen (Legacy 'lined'/'grid' inkl.), dann die der
  // aufgelösten Vorlage legen.
  st.classList.remove(...FederwerkPaper.allCssClasses());
  st.classList.add(...FederwerkPaper.cssClasses(book && book.paper));
  // Buehnen-Verhältnis folgt der tatsaechlichen Seite (page.size gesetzt vom
  // Vorlagenwechsel bzw. Bild-/PDF-Format). Im Slot kommt die Hoehe aus dem
  // aspect-ratio des .page-slot, dann waere hier ein Inline-Format schaedlich.
  try {
    if (st.closest && st.closest('.page-slot')) return;
    const pd = pageDimsOf(page, book && book.paper);
    if (pd && pd.w > 0 && pd.h > 0) st.style.aspectRatio = pd.w + ' / ' + pd.h;
  } catch { /* CSS-Default (210/297) bleibt */ }
}
function applyPaperFor(idx) { applyPaperToStage($(eid('stage', idx)), panePage(idx), paneBook(idx)); }
function applyBgToLayer(bg, p) {
  if (!bg) return;
  let src = (p && p.bg) || null;
  if (src) src = GrimoireStore.url(src) || null;
  // Keep the unresolved reference on its own layer, even when focus moves.
  if (!src && p && p.bg) bg.setAttribute('data-pending-bg', p.bg);
  else bg.removeAttribute('data-pending-bg');
  bg.style.backgroundImage = src ? 'url("' + src + '")' : 'none';
}
function applyBgFor(idx) { applyBgToLayer($(eid('bgLayer', idx)), panePage(idx)); }
function clearPageBg() {
  const p = currentPage(); if (!p || !p.bg) return;
  snapshot();
  p.bg = null;
  sealStep();
  touchBook(); persistSoon(); renderAll();
}
function renderAllFor(idx) {
  const key = idx === 1 ? 1 : 0;
  // 1) Slot-Stack an die Seiten anpassen (Seitenanzahl/Format).
  ensureStackFor(key);
  const b = paneBook(key);
  // Aktive Seite validieren (z.B. nach Import/Undo auf eine entfernte Seite).
  if (b && b.pages.length) {
    let cur = panePageId(key);
    if (!cur || !b.pages.some(p => p.id === cur)) {
      const fallback = b.pages[0].id;
      GrimoireSplit.setPaneDoc(split, key, paneBookId(key), fallback);
      if (key === 0) state.openPageId = fallback;
      syncSplitToState();
    }
  }
  // 2) Sichtbar-Hoehe des Scrollers bestimmen (die haengt an Header/Toolbar),
  //    dann Geometrie messen und das Mount-Fenster fuellen.
  syncStageViewport();
  // Kein Guard vor measureFlow: gemessen ist der Durchlauf bei 40 Seiten mit
  // 0,06 ms praktisch gratis – die Bremse brachte nichts, kostete aber einen
  // zusaetzlichen Layout-Read. Der echte Engpass von renderAll() ist die Rail
  // (siehe syncRailFor).
  measureFlow(key);
  syncMountFor(key);
  // 3) Aktive Seite behaelt die kanonischen IDs, danach wird sie gezeichnet.
  //    Sie kann ausserhalb des Mount-Fensters liegen (Seitensprung per Rail,
  //    Undo, Import) – dann erst mounten, sonst hinge #stage noch an der
  //    vorherigen Seite.
  const actStage = stageForPageId(key, panePageId(key)) || mountSlotFor(key, pageIndexInPane(key, panePageId(key)));
  promoteStageEl(actStage, key);
  applyPaperFor(key); applyBgFor(key); renderCanvasFor(key);
  renderTextLayerFor(key); renderImgLayerFor(key);
  markActiveSlot(key);
  repaintMountedNeighbors(key);
  syncRailFor(key);
  // 4) Scrollposition an die aktive Seite anpassen (rueckt nur, wenn noetig).
  scrollPaneToPage(key, panePageId(key), false);
  syncPaneChrome(key);
}
function renderAll() {
  applySplitLayout();
  renderAllFor(0);
  if (splitEnabled()) renderAllFor(1);
}

/* ---------- Export / Import ---------- */
/* KI-lesbares Format: Exporte tragen $schema/formatVersion/formatDoc/_ai
 * (js/format-doc.js). */
function withFormatMeta(obj) { return GrimoireFormat.attachFormatMeta(obj); }
function download(filename, text, type) {
  const blob = new Blob([text], { type: type || 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
function exportAllJSON() {
  (async () => {
    const owned = permanentBooks(state.books);
    const books = await Promise.all(owned.map(b => GrimoireStore.inlineBook(b)));
    const selected = owned.some(b => b.id === state.openBookId);
    ensureFoldersLocal();
    download('grimoire-export.json', JSON.stringify(withFormatMeta({ books, folders: state.folders || [], openBookId: selected ? state.openBookId : null, openPageId: selected ? state.openPageId : null }), null, 2));
    globalThis.posthog?.capture('document_exported', { format: 'json', scope: 'library', document_count: books.length });
  })().catch(e => alert('Export fehlgeschlagen: ' + e.message));
}
function exportBookJSON(id, ev) {
  if (ev) ev.stopPropagation();
  const b = state.books.find(x => x.id === id); if (!b || guestExportDenied(b)) return;
  (async () => {
    const out = await GrimoireStore.inlineBook(b);
    download('grimoire-' + (b.title || 'buch').replace(/[^\wäöüÄÖÜß-]+/gi, '_') + '.json', JSON.stringify(withFormatMeta(out), null, 2));
    globalThis.posthog?.capture('document_exported', { format: 'json', scope: 'document' });
  })().catch(e => alert('Export fehlgeschlagen: ' + e.message));
}
function exportGoodNotes(id, ev) {
  if (ev) ev.stopPropagation();
  const b = state.books.find(x => x.id === id); if (!b || guestExportDenied(b)) return;
  (async () => {
    try {
      const out = await GrimoireStore.inlineBook(b);
      download((b.title || 'grimoire').replace(/[^\wäöüÄÖÜß-]+/gi, '_') + '.goodnotes', GoodNotes.exportGoodNotes(out), 'application/zip');
      setSaveStatus('✅ .goodnotes exportiert');
      globalThis.posthog?.capture('document_exported', { format: 'goodnotes' });
    } catch (e) {
      alert('GoodNotes-Export fehlgeschlagen: ' + e.message);
    }
  })();
}
function normalizeBook(obj) {
  if (!obj || typeof obj !== 'object') return null;
  if (Array.isArray(obj.books)) return obj.books.map(normalizeBook).filter(Boolean);
  if (!Array.isArray(obj.pages)) return null;
  const b = JSON.parse(JSON.stringify(obj));
  b.id = uid();
  b.title = String(b.title || 'Importiertes Buch');
  // Papier-ID normalisieren (Legacy '' | 'lined' | 'grid' -> Katalog-ID;
  // Unbekanntes -> Default; rendern geht immer, siehe FederwerkPaper.resolve)
  b.paper = FederwerkPaper.normalizeId(b.paper);
  b.updatedAt = Date.now();
  // Ordner-Referenz aus Alt-Exporten verwerfen (IDs sind neu) – landet in Unsortiert/aktivem Ordner
  b.folderId = currentFolderId();
  b.pages.forEach(p => {
    p.id = uid();
    p.strokes = Array.isArray(p.strokes) ? p.strokes : [];
    p.texts = Array.isArray(p.texts) ? p.texts : [];
    p.images = Array.isArray(p.images) ? p.images : [];
    p.bg = typeof p.bg === 'string' ? p.bg : null;
    // Seitenformat aus Export übernehmen (ungültig -> Default/A4)
    const s = PagesImport.sanitizePageSize(p.size);
    if (s) p.size = s; else delete p.size;
  });
  if (!b.pages.length && !isOfficeDoc(b)) b.pages.push(newPage());
  // Dokumenttyp + Karteikarten erhalten (legacy ohne kind = Notizbuch)
  b.kind = (obj.kind === 'flashcards' || obj.kind === 'deck') ? 'flashcards' : obj.kind === 'pdf' ? 'pdf' : 'notebook';
  if (b.kind === 'flashcards') {
    // Importierte Karten-IDs sind gerätefremd -> frische IDs, Lernstand bleibt
    if (Array.isArray(b.cards)) b.cards.forEach(c => { if (c && typeof c === 'object') c.id = uid(); });
    FederwerkFlashcards.ensureDeck(b);
  } else if (Array.isArray(b.cards) && !b.cards.length) delete b.cards;
  return b;
}
// Zusammenführen nach Name (IDs aus Export sind gerätefremd)
function normalizeFoldersImported(raw) {
  for (const f of raw) {
    const name = String(f && f.name || '').trim().slice(0, 60);
    if (!name) continue;
    if (!state.folders.some(x => String(x.name || '').toLowerCase() === name.toLowerCase())) {
      GrimoireFolders.createFolder(state.folders, name);
    }
  }
}
function importAllJSON(ev) {
  const files = ev.target.files; if (!files || !files.length) return;
  let pending = files.length;
  const added = [];
  const skipped = [];
  Array.from(files).forEach(f => {
    const r = new FileReader();
    r.onload = async () => {
      if (importTooBig(f, 'json')) {
        skipped.push('• ' + (f.name || 'JSON') + ' (zu groß)');
      } else {
      try {
        const p = JSON.parse(r.result);
        // Ordner aus Gesamt-Export übernehmen (nach Name gemergt)
        try {
          if (p && Array.isArray(p.folders) && p.folders.length) {
            ensureFoldersLocal();
            normalizeFoldersImported(p.folders);
          }
        } catch { /* Ordner optional */ }
        const books = [].concat(normalizeBook(Array.isArray(p) ? { books: p } : p) || []);
        // Importierte dataURLs in Blob-Store auslagern (kleiner State)
        for (const b of books) await GrimoireStore.extractBook(b);
        books.forEach(b => { state.books.unshift(b); added.push(b.title); });
      } catch { /* einzelne defekte Datei ignorieren, Rest zählt */ }
      }
      if (--pending === 0) {
        ev.target.value = '';
        if (skipped.length) importReject(skipped.join('\n'), 'json');
        if (!added.length) { if (!skipped.length) alert('Keine gültige Federwerk-JSON-Datei dabei.'); return; }
        persistNow(); renderLibrary(); showLibrary();
        globalThis.posthog?.capture('document_imported', { format: 'json', document_count: added.length });
        alert(added.length + ' Dokument(e) importiert:\n• ' + added.join('\n• '));
      }
    };
    r.readAsText(f);
  });
}
/* ---------- GoodNotes-Import (.goodnotes, mehrere Dateien) ---------- */
// Same-origin pinned renderer. Asset URLs are absolute so module imports work
// from source, hashed app bundle and the dedicated render worker alike.
function gnPdfBase() { return new URL('js/vendor/pdfjs-4.10.38/', document.baseURI).href; }
function gnPdfModules() { const base = gnPdfBase(); return { lib: base + 'pdf.min.mjs', worker: base + 'pdf.worker.min.mjs' }; }
function gnPdfOptions(data) {
  return { data, isEvalSupported: false, enableXfa: false, cMapUrl: gnPdfBase() + 'cmaps/',
    cMapPacked: true, standardFontDataUrl: gnPdfBase() + 'standard_fonts/',
    maxImageSize: 16000000, canvasMaxAreaInBytes: 64000000 };
}
let gnPdfJsPromise = null;
function gnPdfJs() {
  if (!gnPdfJsPromise) {
    const modules = gnPdfModules();
    gnPdfJsPromise = import(modules.lib).then(lib => {
      lib.GlobalWorkerOptions.workerSrc = modules.worker;
      return lib;
    }).catch(err => { gnPdfJsPromise = null; throw err; });
  }
  return gnPdfJsPromise;
}
async function gnRenderPdfWorker(pdfBytes, pageNo, targetW, cdn, timeoutMs) {
  // Worker-Pfad mit harter Timeout-Garantie (terminate blockiert nie den Main-Thread)
  return new Promise((resolve, reject) => {
    let worker = null;
    const timer = setTimeout(() => {
      try { worker && worker.terminate(); } catch { /* ignore */ }
      reject(new Error('pdf-timeout'));
    }, timeoutMs || 30000);
    try {
      worker = new Worker('js/gnpdf-worker.js', { type: 'module' });
    } catch (e) { clearTimeout(timer); reject(e); return; }
    worker.onmessage = (ev) => {
      const d = ev.data || {};
      // Fremd-Messages (z.B. Browser-Infra) ignorieren, nur eigene Antworten werten
      if (d.ok !== true && !d.error) return;
      clearTimeout(timer);
      try { worker.terminate(); } catch { /* ignore */ }
      if (d.ok && d.url) resolve(d.url);
      else reject(new Error(d.error || 'pdf-worker'));
    };
    worker.onerror = (ev) => {
      clearTimeout(timer);
      try { worker.terminate(); } catch { /* ignore */ }
      reject(new Error((ev && ev.message) || 'worker-fehler'));
    };
    try {
      worker.postMessage({ libUrl: cdn.lib, workerUrl: cdn.worker, baseUrl: gnPdfBase(), pdf: pdfBytes, pageNo, targetW });
    } catch (e) { clearTimeout(timer); try { worker.terminate(); } catch { /* ignore */ } reject(e); }
  });
}
async function gnPdfPageToJpeg(page, targetW, withTimeout) {
  const base = page.getViewport({ scale: 1 });
  if (!(base.width > 0) || !(base.height > 0) || !Number.isFinite(base.width) || !Number.isFinite(base.height))
    throw new Error('Ungültige PDF-Seitengröße');
  const viewport = page.getViewport({ scale: Math.min(targetW / base.width, 2400 / Math.max(base.width, base.height)) });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));
  await withTimeout(page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise);
  return canvas.toDataURL('image/jpeg', 0.85);
}
async function gnRenderPdfPageMain(pdfBytes, pageNo, targetW, timeoutMs) {
  // Fallback nur für Browser ohne Worker/OffscreenCanvas (kann hängen -> kurzes Timeout)
  const pdfjs = await gnPdfJs();
  // PDF.js may transfer/detach the ArrayBuffer to its worker. Each page render
  // gets an isolated copy so later pages can reuse the archive's PDF bytes.
  const task = pdfjs.getDocument(gnPdfOptions(pdfBytes.slice()));
  let timer;
  const deadline = new Promise((_, reject) => {timer = setTimeout(() => reject(new Error('pdf-timeout')), timeoutMs || 20000);});
  try {
    const pdf = await Promise.race([task.promise, deadline]);
    const page = await Promise.race([pdf.getPage(Math.max(1, Math.min(pageNo, pdf.numPages))), deadline]);
    return await gnPdfPageToJpeg(page, targetW, promise => Promise.race([promise, deadline]));
  } finally {
    clearTimeout(timer);
    try { await task.destroy(); } catch { /* ignore */ }
  }
}
async function gnRenderPdfDocumentPages(pdfBytes, pageCount, onPage, timeoutMs) {
  const pdfjs = await gnPdfJs();
  const task = pdfjs.getDocument(gnPdfOptions(pdfBytes.slice()));
  const withTimeout = promise => {
    let timer;
    return Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('pdf-timeout')), timeoutMs || 90000);
    })]).finally(() => clearTimeout(timer));
  };
  try {
    const pdf = await withTimeout(task.promise);
    for (let pi = 0; pi < pageCount; pi++) {
      const page = await withTimeout(pdf.getPage(Math.max(1, Math.min(pi + 1, pdf.numPages))));
      await onPage(pi, await gnPdfPageToJpeg(page, 1000, withTimeout));
      try { page.cleanup(); } catch { /* ignore */ }
    }
  } finally {
    try { await task.destroy(); } catch { /* ignore */ }
  }
}
async function gnRenderPdfPage(pdfBytes, pageNo, targetW, timeoutMs) {
  const canWorker = (typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined');
  // The custom worker clones the full PDF for every page. Keep large files on
  // the PDF.js path, which already has its own worker, to bound peak memory.
  if (canWorker && pdfBytes.byteLength <= 64 * 1024 * 1024) {
    try { return await gnRenderPdfWorker(pdfBytes.slice(), pageNo, targetW, gnPdfModules(), timeoutMs || 30000); }
    catch (err) {
      // Some browsers can load PDF.js but fail in the module worker (canvas,
      // font or worker policy). Retry on the main thread; malformed documents
      // fail there too and the caller reports both causes.
      try { return await gnRenderPdfPageMain(pdfBytes, pageNo, targetW, 30000); }
      catch (fallbackError) {
        throw new Error('PDF.js Worker: ' + String(err.message || err) + '; Hauptthread: ' + String(fallbackError.message || fallbackError));
      }
    }
  }
  return gnRenderPdfPageMain(pdfBytes, pageNo, targetW, timeoutMs || 30000);
}
function gnImageToDataURL(bytes, mime) {
  return new Promise(res => {
    let url = null;
    try {
      url = URL.createObjectURL(new Blob([bytes], { type: mime }));
    } catch { res(null); return; }
    const img = new Image();
    img.onload = () => {
      try {
        const max = 1000;
        const sc = Math.min(1, max / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.width * sc));
        c.height = Math.max(1, Math.round(img.height * sc));
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        res(c.toDataURL(mime === 'image/png' ? 'image/png' : 'image/jpeg', 0.85));
      } catch { URL.revokeObjectURL(url); res(null); }
    };
    img.onerror = () => { URL.revokeObjectURL(url); res(null); };
    img.src = url;
  });
}
async function buildBookFromGN(doc, fileName, members, options) {
  options = options || {};
  const DPI = 132 / 72;
  const book = { id: uid(), title: doc.title || fileName.replace(/\.goodnotes$/i, ''), paper: '', updatedAt: Date.now(), folderId: currentFolderId(), pages: [] };
  let pdfBytes = null;
  if (members) {
    for (const k of Object.keys(members)) {
      const b = members[k];
      if (k.startsWith('attachments/') && b.length > 5 && b[0] === 0x25 && b[1] === 0x50) { pdfBytes = b; break; }
    }
  }
  for (let pi = 0; pi < doc.pages.length; pi++) {
    const pg = doc.pages[pi];
    const m = GoodNotes.mapPage(pg);
    // Bewusst KEIN page.size: mapPage rechnet alles in den fixen A4-Raum
    // (1000×1414, inkl. offY) – natives GN-Format käme erst mit Re-Mapping.
    const page = { id: uid(), strokes: m.strokes, texts: [], images: [], bg: null };
    // Ältere/teilweise exportierte GoodNotes-Dateien enthalten keine
    // Seitenabmessungen. In diesem Fall auf das Standard-A4-Format zurückfallen.
    const dimW = Number(pg.dim && pg.dim.w) > 0 ? Number(pg.dim.w) : (595.28 / DPI);
    const dimH = Number(pg.dim && pg.dim.h) > 0 ? Number(pg.dim.h) : (841.89 / DPI);
    const iw = dimW * DPI, ih = dimH * DPI;
    const sc = CANVAS_W / iw, offY = (CANVAS_H - ih * sc) / 2;
    for (const t of m.texts) {
      page.texts.push({ id: uid(), x: Math.max(0, Math.min(0.9, t.x)), y: Math.max(0, Math.min(0.95, t.y)), html: t.html });
    }
    for (const im of pg.images) {
      const dataUrl = await gnImageToDataURL(im.bytes, im.mime);
      if (!dataUrl) continue;
      page.images.push({
        id: uid(),
        x: Math.round((im.ie.x * sc) / CANVAS_W * 10000) / 10000,
        y: Math.round((im.ie.y * sc + offY) / CANVAS_H * 10000) / 10000,
        w: Math.round((im.ie.w * sc) / CANVAS_W * 10000) / 10000,
        src: dataUrl
      });
    }
    book.pages.push(page);
  }
  if (!book.pages.length) book.pages.push(newPage());
  // Bilder/bg in Blob-Store auslagern (kleiner State, kein localStorage-Overflow)
  await GrimoireStore.extractBook(book);
  // PDF-Hintergrund LAZY: Import bleibt schnell & offline-fähig, Rendering läuft nach.
  let pdfPending = 0;
  if (pdfBytes && doc.stats.pdfBg && !options.deferPdfBackground) {
    pdfPending = book.pages.length;
    book.pages.forEach((page, pi) => {
      gnRenderPdfPageLazy(pdfBytes, pi + 1, book.id, page.id);
    });
  }
  return { book, pdfPending, pdfBytes: options.deferPdfBackground ? pdfBytes : null };
}
// PDF-Render mit Timeout; Erfolg -> bg setzen, Fehlschlag -> Hinweis-Box
async function gnStorePdfBackground(ok, url, bookId, pageId, renderError) {
  const b = state.books.find(x => x.id === bookId);
  const p = b && b.pages.find(x => x.id === pageId);
  if (!p) return;
  if (ok && url) {
    p.bg = await GrimoireStore.putDataUrl(url);
    p.texts = p.texts.filter(t => !stripHtml(t.html).includes('PDF-Hintergrund des Originals'));
  } else if (!p.bg) {
    const reason = String(renderError || 'unbekannter Renderfehler').slice(0, 180)
      .replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    p.texts.push({ id: uid(), x: 0.06, y: 0.015, html: '<p><i>GoodNotes-Import: PDF-Hintergrund nicht gerendert (' + reason + '). Dokument erneut importieren, um es noch einmal zu versuchen.</i></p>' });
  }
  // Ein nachgereichter Hintergrund ist keine Bearbeitung durch den Nutzer.
  const untouched = b.archiveImportedAt === b.updatedAt;
  b.updatedAt = Date.now();
  if (untouched) b.archiveImportedAt = b.updatedAt;
  persistSoon();
  const inBook = [0, 1].some(i => paneBookId(i) === bookId);
  if (inBook) renderAll();
}
async function gnRenderPdfPageLazy(pdfBytes, pageNo, bookId, pageId) {
  const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error('pdf-timeout')), 90000));
  try {
    const url = await Promise.race([gnRenderPdfPage(pdfBytes, pageNo, 1000), timeout]);
    await gnStorePdfBackground(true, url, bookId, pageId);
  } catch (e) {
    console.warn('PDF-Hintergrund Seite ' + pageNo + ':', e);
    await gnStorePdfBackground(false, '', bookId, pageId, e && e.message || e);
  }
}
/* Ordner-Export (ZIP): GoodNotes legt die Ordnerstruktur als Pfade an. Jede
 * enthaltene .goodnotes-Datei wird erneut entpackt (der Container steckt im
 * Ordner-ZIP), PDFs/Bilder werden zu eigenen Notizbüchern. Die Ordnerpfade
 * werden als verschachtelte Federwerk-Ordner übernommen (gleiche Namen
 * wiederverwendet). */
async function buildBookFromArchivePdf(bytes, title, folderId) {
  if (bytes.length > IMPORT_LIMITS.pdf) throw new Error('PDF zu groß');
  const book = { id: uid(), title: title || 'PDF', paper: '', updatedAt: Date.now(), folderId: folderId || null, pages: [] };
  const file = new File([bytes], (title || 'Scan') + '.pdf', { type: 'application/pdf' });
  const pages = await importPdfAsNewPages(file, '', { detached: book, strict: true });
  if (!pages.length) throw new Error('PDF enthält keine Seiten');
  book.pages = pages;
  return book;
}
async function buildBookFromArchiveImage(bytes, name, title, folderId) {
  if (bytes.length > IMPORT_LIMITS.image) throw new Error('Bild zu groß');
  const ext = String(name || '').toLowerCase().split('.').pop();
  const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'png' ? 'image/png' : ext === 'gif' ? 'image/gif' : ext === 'webp' ? 'image/webp' : 'image/png';
  const dataUrl = await gnImageToDataURL(bytes, mime);
  if (!dataUrl) throw new Error('Bild konnte nicht gelesen werden');
  const page = newPage();
  page.bg = await GrimoireStore.putDataUrl(dataUrl);
  return { id: uid(), title: title || 'Scan', paper: '', updatedAt: Date.now(), folderId: folderId || null, pages: [page] };
}
async function importGoodNotesFolderArchive(file, members) {
  const plan = GNFolder.planArchive(members.entries, { maxFiles: 500 });
  if (!plan.files.length) throw new Error('keine unterstützten Dateien im Ordner (GoodNotes/PDF/Bild)');
  ensureFoldersLocal();
  const failures = [], details = [];
  let imported = 0, totalPages = 0;
  // Ein erneuter Import darf nur das Ergebnis genau derselben Datei ersetzen, und
  // das nur, solange es seitdem niemand bearbeitet hat. Sonst kommt ein neues Buch dazu.
  const placeBook = (book, item) => {
    const { crc, uSize } = members.entries[item.path];
    const key = JSON.stringify([file.name, item.path, crc, uSize]);
    const oldAt = state.books.findIndex(b => b && b.archiveImportKey === key && b.archiveImportedAt === b.updatedAt);
    book.archiveImportKey = key;
    book.archiveImportedAt = book.updatedAt;
    if (oldAt >= 0) { book.id = state.books[oldAt].id; state.books[oldAt] = book; }
    else state.books.unshift(book);
  };
  for (const item of plan.files) {
    try {
      setSaveStatus('Importiere ' + (imported + 1) + '/' + plan.files.length + ' · ' + item.name + ' …');
      const itemBytes = await members.readEntry(item.path, { maxEntry: 1024 * 1024 * 1024 });
      if (totalPages >= 20000) throw new Error('zu viele Seiten im Ordner (max. 20000)');
      const folderId = GNFolder.ensureFolderPath(GrimoireFolders, state.folders, item.folderPath);
      let book;
      if (item.kind === 'goodnotes') {
        if (itemBytes.length > IMPORT_LIMITS.goodnotes) throw new Error('GoodNotes-Datei zu groß');
        const sub = await GNZip.readZip(itemBytes, { maxEntry: 1024 * 1024 * 1024, maxTotal: 1536 * 1024 * 1024 });
        const doc = GoodNotes.parseDocument(sub, item.title);
        if (doc.pages.length > 1200) throw new Error('zu viele Seiten (max. 1200)');
        const built = await buildBookFromGN(doc, item.name, sub, { deferPdfBackground: true });
        book = built.book;
        book.folderId = folderId || null;
        placeBook(book, item);
        // Save annotations and page order before rendering any PDF backgrounds.
        persistNow();
        if (built.pdfBytes && doc.stats.pdfBg) {
          let renderedPages = 0;
          try {
            await gnRenderPdfDocumentPages(built.pdfBytes, book.pages.length, async (pi, url) => {
              setSaveStatus('Importiere ' + (imported + 1) + '/' + plan.files.length + ' · PDF-Seite ' + (pi + 1) + '/' + book.pages.length + ' …');
              await gnStorePdfBackground(true, url, book.id, book.pages[pi].id);
              renderedPages++;
            });
          } catch (renderError) {
            const reason = String(renderError && renderError.message || renderError);
            console.warn('PDF-Hintergrund für ' + item.name + ':', renderError);
            for (let pi = renderedPages; pi < book.pages.length; pi++) {
              await gnStorePdfBackground(false, '', book.id, book.pages[pi].id, reason);
            }
            failures.push(item.path + ': PDF-Hintergrund konnte nicht vollständig gerendert werden (' + reason + ')');
          }
        }
      } else {
        book = item.kind === 'pdf'
          ? await buildBookFromArchivePdf(itemBytes, item.title, folderId)
          : await buildBookFromArchiveImage(itemBytes, item.name, item.title, folderId);
        placeBook(book, item);
      }
      imported++;
      totalPages += book.pages.length;
      details.push(item.path + ' → ' + book.title + ' (' + book.pages.length + ' S.)');
      persistNow();
      await new Promise(resolve => setTimeout(resolve, 0));
    } catch (err) {
      failures.push(item.path + ': ' + (err && err.message || 'Importfehler'));
    }
  }
  return { imported, totalPages, failures, details, unsupported: plan.unsupported };
}
async function importGoodNotes(ev) {
  const list = ev.target.files ? Array.from(ev.target.files) : [];
  if (!list.length) return;
  ev.target.value = '';
  const ok = [], fail = [];
  for (let i = 0; i < list.length; i++) {
    const f = list[i];
    setSaveStatus('Importiere ' + (i + 1) + '/' + list.length + ' …');
    if (!/\.zip$/i.test(f.name) && importTooBig(f, 'goodnotes')) { fail.push('• ' + f.name + ' (zu groß)'); continue; }
    try {
      const members = /\.zip$/i.test(f.name)
        ? await GNZip.readZipFile(f)
        : await GNZip.readZip(new Uint8Array(await f.arrayBuffer()), { maxEntry: 1024 * 1024 * 1024, maxTotal: 1536 * 1024 * 1024 });
      const keys = members.entries ? Object.keys(members.entries) : Object.keys(members);
      const archiveKind = PagesImport.archiveKind(Object.fromEntries(keys.map(k => [k, new Uint8Array(0)])));
      if (/\.zip$/i.test(f.name) && archiveKind === 'zip') {
        const result = await importGoodNotesFolderArchive(f, members);
        if (result.imported) {
          ok.push('• ' + f.name + ': ' + result.imported + ' Dokument(e), ' + result.totalPages + ' Seite(n), Ordnerstruktur übernommen'
            + (result.unsupported ? ', ' + result.unsupported + ' nicht unterstützte Datei(en) ignoriert' : ''));
        }
        if (result.failures.length) fail.push(...result.failures.map(x => '• ' + f.name + ' → ' + x));
        if (!result.imported && !result.failures.length) fail.push('• ' + f.name + ' (keine Dokumente im Ordner)');
        continue;
      }
      const doc = GoodNotes.parseDocument(members, f.name.replace(/\.goodnotes$/i, ''));
      if (!doc.pages.length) throw new Error('keine Seiten');
      const { book, pdfPending } = await buildBookFromGN(doc, f.name, members);
      const nStrokes = book.pages.reduce((n, p) => n + p.strokes.length, 0);
      const nImg = book.pages.reduce((n, p) => n + p.images.length, 0);
      const nTexts = book.pages.reduce((n, p) => n + p.texts.length, 0);
      state.books.unshift(book);
      persistNow();
      let extra = '';
      if (pdfPending) extra += ', PDF-HG rendert nach';
      if (doc.stats.texts) extra += ', ' + doc.stats.texts + ' Textbox(en)';
      if (doc.stats.shapes) extra += ', ' + doc.stats.shapes + ' Shape(s)';
      ok.push('• ' + book.title + ' (' + book.pages.length + ' S., ' + nStrokes + ' Striche, ' + nImg + ' Bilder, ' + nTexts + ' Texte' + extra + ')');
    } catch (err) {
      console.warn('GoodNotes-Import fehlgeschlagen:', f.name, err);
      fail.push('• ' + f.name + ' (' + (err && err.message || 'unbekannt') + ')');
    }
  }
  renderLibrary(); showLibrary();
  if (ok.length) globalThis.posthog?.capture('document_imported', { format: 'goodnotes', file_count: ok.length });
  let msg = ok.length ? ok.length + ' Dokument(e) importiert:\n' + ok.join('\n') : 'Nichts importiert.';
  if (fail.length) msg += '\nFehlgeschlagen:\n' + fail.join('\n');
  alert(msg);
}
// Gemeinsamer Seitenimport: Dateien bleiben lokal. Office/HTML werden als
// editierbarer Text importiert; für visuelle Layouttreue vorher PDF exportieren.
let documentImportRunning = false;
async function importDocumentsAsPages(ev) {
  const files = ev.target.files ? Array.from(ev.target.files) : [];
  ev.target.value = '';
  const book = openBook();
  if (!book || !files.length || liveReadonly()) return;
  if (documentImportRunning) { alert('Ein Import läuft bereits.'); return; }
  documentImportRunning = true;
  const failed = [], imported = [], craftNotes = [];
  let textOnly = false;
  const verifyTarget = () => {
    if (openBook() !== book || liveReadonly()) throw new Error('Notizbuch während des Imports gewechselt');
  };
  const append = (pages) => {
    verifyTarget();
    if (!pages.length) throw new Error('Keine Seiten gefunden');
    const at = Math.max(0, book.pages.findIndex(p => p.id === activePageId()) + 1);
    book.pages.splice(at, 0, ...pages);
    setActivePageId(pages[pages.length-1].id);
    touchBook(); persistSoon(); renderAll();
    return pages.map(p => p.id);
  };
  const importOne = async (file, nested) => {
    verifyTarget();
    const craftKind = typeof CraftNotebookImport !== 'undefined' && CraftNotebookImport.kind(file.name);
    if (craftKind) {
      const converted = await CraftNotebookImport.convert(file);
      verifyTarget();
      const pageIds = converted.image
        ? [await importImageAsNewPage(converted.image, {target:book})].filter(Boolean)
        : append(PagesImport.documentTextPages(converted.sections, file.name));
      if (!pageIds.length) throw new Error('Grafik konnte nicht eingefügt werden');
      craftNotes.push(file.name + ': ' + converted.note);
      return pageIds;
    }
    const kind = PagesImport.documentKind(file.name, file.type);
    if (!kind) throw new Error('Dateityp nicht unterstützt; bitte als PDF exportieren');
    if (kind === 'image') {
      const id = await importImageAsNewPage(file, {target:book});
      if (!id) throw new Error('Bild konnte nicht geladen werden');
      return [id];
    }
    if (kind === 'pdf') {
      const ids = await importPdfAsNewPages(file, '', {strict:true});
      if (!ids.length) throw new Error('PDF konnte nicht geladen werden');
      setActivePageId(ids[ids.length-1]); return ids;
    }
    if (['goodnotes','zip','docx','xlsx','pptx'].includes(kind)) {
      if (file.size > (kind === 'goodnotes' || kind === 'zip' ? IMPORT_LIMITS.goodnotes : PagesImport.DOCUMENT_LIMIT))
        throw new Error('Datei ist zu groß');
      const members = await GNZip.readZip(new Uint8Array(await file.arrayBuffer()), { maxEntry: 1024 * 1024 * 1024, maxTotal: 1536 * 1024 * 1024 });
      const actual = PagesImport.archiveKind(members);
      if (kind !== 'zip' && actual !== kind) throw new Error('Archivinhalt stimmt nicht mit Dateityp überein');
      if (actual === 'goodnotes') {
        const doc = GoodNotes.parseDocument(members,file.name.replace(/\.(goodnotes|zip)$/i,''));
        if (!doc.pages.length || doc.pages.length > 1200) throw new Error('Keine oder zu viele GoodNotes-Seiten');
        const built = await buildBookFromGN(doc,file.name,members,{deferPdfBackground:true});
        const ids = append(built.book.pages);
        if (built.pdfBytes && doc.stats.pdfBg) built.book.pages.forEach((p,i) => gnRenderPdfPageLazy(built.pdfBytes,i+1,book.id,p.id));
        return ids;
      }
      if (actual !== 'zip') {
        const pages = PagesImport.documentTextPages(PagesImport.officeSections(actual,members),file.name);
        textOnly = true; return append(pages);
      }
      if (nested) throw new Error('Verschachtelte ZIP-Archive werden nicht unterstützt');
      const keys = Object.keys(members).filter(k => !k.startsWith('__MACOSX/') && (PagesImport.documentKind(k,'') || (typeof CraftNotebookImport !== 'undefined' && CraftNotebookImport.kind(k))) && PagesImport.documentKind(k,'') !== 'zip');
      if (!keys.length || keys.length > 40) throw new Error('ZIP enthält keine oder zu viele unterstützte Dateien (max. 40)');
      const ids = [];
      for (const key of keys) {
        try { ids.push(...await importOne(new File([members[key]],key.split('/').pop()),true)); }
        catch (e) { failed.push(key + ': ' + (e.message || 'Importfehler')); }
      }
      return ids;
    }
    if (file.size > PagesImport.DOCUMENT_LIMIT) throw new Error('Datei ist zu groß (maximal 32 MB)');
    let value = new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());
    if (kind === 'html' || kind === 'htm') value = PagesImport.htmlToText(value);
    textOnly = true;
    return append(PagesImport.documentTextPages([{title:'Text',text:value}],file.name));
  };
  try {
    const track = trackPages();
    for (const f of files) {
      setSaveStatus('Importiere ' + f.name + ' …');
      try { imported.push(...await importOne(f,false)); }
      catch (e) { failed.push(f.name + ': ' + (e.message || 'Importfehler')); }
    }
    track(imported); // Während des Imports kann im anderen Bereich gezeichnet werden.
    if (openBook() === book && imported.length) { setActivePageId(imported[0]); renderAll(); }
    persistSoon();
    setSaveStatus('💾 ' + imported.length + ' Seite(n) importiert');
    if (imported.length) globalThis.posthog?.capture('document_imported', { format: 'pages', file_count: files.length, page_count: imported.length });
    if (failed.length || textOnly || craftNotes.length) alert((imported.length + ' Seite(n) importiert.') +
      (craftNotes.length ? '\nGrafik/IDML:\n• ' + craftNotes.join('\n• ') : '') +
      (textOnly ? '\nOffice/HTML/Text: Text übernommen, Original-Layout, Formeln und eingebettete Bilder nicht. Für Layouttreue als PDF importieren.' : '') +
      (failed.length ? '\nNicht importiert:\n• ' + failed.join('\n• ') : ''));
  } finally { documentImportRunning = false; }
}

function federwerkCanvasAttachment(canvas, filename) {
  const maxBytes=5*1024*1024,qualities=[0.9,0.82,0.72,0.62];
  const rawName=String(filename||'Federwerk-Seite.jpg').replace(/[^\w .()-]/g,'_').trim();
  const stem=(rawName.replace(/\.(?:png|jpe?g|pdf)$/i,'').replace(/[ .]+$/g,'')||'Federwerk-Seite').slice(0,196);
  const safeFilename=stem+'.jpg';
  for(let scale=1;scale>=0.42;scale*=0.82){
    let target=canvas;
    if(scale<0.999){target=document.createElement('canvas');target.width=Math.max(1,Math.floor(canvas.width*scale));target.height=Math.max(1,Math.floor(canvas.height*scale));target.getContext('2d').drawImage(canvas,0,0,target.width,target.height)}
    for(const quality of qualities){const base64=target.toDataURL('image/jpeg',quality).split(',')[1],padding=(base64.match(/=*$/)||[''])[0].length,bytes=Math.floor(base64.length*3/4)-padding;if(bytes<=maxBytes)return {filename:safeFilename,mime:'image/jpeg',base64}}
  }
  throw new Error('Die Dokumentseite bleibt nach der Komprimierung größer als 5 MB.');
}

async function federwerkPageImageBase64() {
  const book=openBook(), page=currentPage();if(!book||!page)throw new Error('Kein geöffnetes Dokument.');
  const canvas=await renderPageToCanvas(page,book);
  return federwerkCanvasAttachment(canvas,(book.title||'Federwerk-Seite')+'.jpg');
}

function exportPagePNG() {
  const _book = openBook(); if (guestExportDenied(_book)) return;
  const p = currentPage(); if (!p) return;
  (async () => {
    const c = await renderPageToCanvas(p, _book);
    const a = document.createElement('a');
    a.href = c.toDataURL('image/png');
    a.download = 'seite.png';
    a.click();
    globalThis.posthog?.capture('document_exported', { format: 'png' });
  })().catch(e => alert('PNG-Export fehlgeschlagen: ' + e.message));
}

/* ---------- Init (async: IndexedDB + Legacy-Migration + Split-Restore) ---------- */
function restoreSplitFromState() {
  try {
    if (state.split) split = GrimoireSplit.restore(state.split);
    // Ungültige Buch-IDs (gelöscht) auf vorhandene Bücher zurücksetzen
    const valid = id => state.books.some(b => b.id === id);
    [0, 1].forEach(i => {
      const p = split.panes && split.panes[i];
      if (!p) return;
      if (p.bookId && !valid(p.bookId)) { p.bookId = null; p.pageId = null; }
      if (p.bookId) {
        const b = state.books.find(x => x.id === p.bookId);
        if (b && !b.pages.some(x => x.id === p.pageId)) p.pageId = b.pages[0] && b.pages[0].id;
      }
    });
    if (!split.panes[0] || !split.panes[0].bookId) {
      split.panes[0] = { bookId: state.openBookId, pageId: state.openPageId };
    }
    if (!splitEnabled()) split.active = 0;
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
  const ratioFromEvent = (ev) => {
    const r = cont.getBoundingClientRect();
    if (!r.width) return null;
    const vertical = window.innerWidth <= 860;
    if (vertical) {
      if (!r.height) return null;
      return (ev.clientY - r.top) / r.height;
    }
    return (ev.clientX - r.left) / r.width;
  };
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
/* Resize: Sichtbar-Hoehe neu bestimmen, Slot-Geometrie neu messen und alle
 * gemounteten Seiten neu zeichnen (nicht nur die aktive – Nachbarseiten sind
 * sichtbar und wachsen mit). */
let flowResizeRaf = 0;
function onViewportResize() {
  if (flowResizeRaf) return;
  const run = () => {
    flowResizeRaf = 0;
    if (!openBook()) return;
    syncStageViewport();
    [0, 1].forEach(i => {
      if (i === 1 && !splitEnabled()) return;
      const f = flowOf(i);
      f.layout = null;
      measureFlow(i);
      // Aktive Seite mit den kanonischen IDs zuerst, dann der Rest.
      promoteStageEl(stageForPageId(i, panePageId(i)), i);
      f.mounted.forEach((el, pid) => {
        const b = paneBook(i);
        const pg = b && b.pages ? b.pages.find(p => p.id === pid) : null;
        if (!pg) return;
        renderPageCanvas(el, pg, pageDimsOf(pg, b && b.paper));
        if (pid === panePageId(i)) applyPaperFor(i);
      });
      syncMountFor(i);
    });
    alignBookViewWindow();
    // Der Finger-Knopf hat auf dem Handy eine Kurzform: beim Drehen nachziehen.
    try { syncToolbar(); } catch { /* Toolbar optional */ }
  };
  flowResizeRaf = requestAnimationFrame(run);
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
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'b' && e.shiftKey) { e.preventDefault(); toggleSplit(); return; }
      if (mod && e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        e.preventDefault();
        setActivePane(e.key === 'ArrowRight' ? 1 : 0, true);
        return;
      }
      // Werkzeug-Kürzel: L = Laserpointer (speichert nichts), Esc verlässt den Laser.
      if (!mod && !e.altKey && (e.key === 'l' || e.key === 'L')) { e.preventDefault(); setTool('laser'); return; }
      if (!mod && !e.altKey && (e.key === 'p' || e.key === 'P')) { e.preventDefault(); setTool('pen'); return; }
      if (e.key === 'Escape' && isLaserActive()) { e.preventDefault(); setTool('pen'); return; }
      // Seiten-Navigation: Bild auf/ab blättert eine Seite, Pos1/Ende an den
      // Rand. Der aeussere Guard schliesst Eingabefelder und Overlays aus.
      if (!mod && !e.altKey) {
        const b = openBook();
        if (b && b.pages && b.pages.length) {
          const ai = activePaneIdx();
          if (e.key === 'PageDown') { e.preventDefault(); stepPanePage(ai, 1); return; }
          if (e.key === 'PageUp') { e.preventDefault(); stepPanePage(ai, -1); return; }
          if (e.key === 'Home') { e.preventDefault(); jumpToPageEdge(ai, 0); return; }
          if (e.key === 'End') { e.preventDefault(); jumpToPageEdge(ai, b.pages.length - 1); return; }
        }
      }
    }
  } catch { /* Shortcuts optional */ }
});
window.federwerkReady = (async function boot() {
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
  libraryRevision = contentRevision();
  showLibrary();
  setTool('pen');
  if (GrimoireStore.backupOnly() && !state.books.length) {
    alert('Die Bibliothek konnte gerade nicht gelesen werden. Deine Dokumente sind nicht gelöscht – bitte Federwerk neu laden.');
  }
  if (migrated) setSaveStatus('💾 gespeichert (☁ ' + migrated + ' Bild(er) in Bildspeicher migriert)');
})();

/* ---------- Graph-View (SPEC-09 light, V1) ---------- */
// V1-Limit (dokumentiert): statisches Radial-/Kreis-Layout, kein Force-Layout,
// kein Pan/Zoom, keine Filter-/Gruppen-Farben. Knoten = Bücher (Radius nach
// In-Degree), Kanten = [[Wikilink]]-Treffer (s. js/graph.js, DOM-frei).
const GRAPH_W = 800, GRAPH_H = 500;
let graphMode = 'global';
let graphLayout = []; // [{x, y, r, node}] in GRAPH_W x GRAPH_H-Koordinaten

function openGraphOverlay() {
  const o = $('graphOverlay'); if (!o) return;
  const sel = $('graphBookSelect');
  if (sel) {
    sel.innerHTML = state.books.map(b => '<option value="' + esc(b.title) + '">' + esc(b.title) + '</option>').join('');
    const cur = openBook();
    const want = cur ? cur.title : (state.books[0] && state.books[0].title);
    if (want != null) sel.value = want;
  }
  o.classList.add('active');
  renderGraph();
}
function closeGraphOverlay() {
  const o = $('graphOverlay');
  if (o) o.classList.remove('active');
}
function setGraphMode(m) {
  graphMode = (m === 'local') ? 'local' : 'global';
  renderGraph();
}
function graphNodeAt(ev) {
  const canvas = $('graphCanvas'); if (!canvas || !graphLayout.length) return null;
  const r = canvas.getBoundingClientRect();
  if (!r.width || !r.height) return null;
  const x = (ev.clientX - r.left) / r.width * GRAPH_W;
  const y = (ev.clientY - r.top) / r.height * GRAPH_H;
  for (let i = graphLayout.length - 1; i >= 0; i--) {
    const L = graphLayout[i];
    if (Math.hypot(L.x - x, L.y - y) <= L.r + 5) return L.node;
  }
  return null;
}
function onGraphClick(ev) {
  const n = graphNodeAt(ev);
  if (n && n.bookId) { closeGraphOverlay(); openBookView(n.bookId); }
}
function onGraphHover(ev) {
  const canvas = $('graphCanvas'), tip = $('graphTip');
  const n = graphNodeAt(ev);
  if (canvas) {
    canvas.style.cursor = n ? 'pointer' : 'default';
    canvas.title = n ? n.title + ' – klicken zum Öffnen' : '';
  }
  if (tip) {
    if (n && canvas) {
      const r = canvas.getBoundingClientRect();
      tip.style.display = 'block';
      tip.textContent = n.title;
      tip.style.left = (ev.clientX - r.left + 12) + 'px';
      tip.style.top = (ev.clientY - r.top + 12) + 'px';
    } else {
      tip.style.display = 'none';
    }
  }
}
function renderGraph() {
  const canvas = $('graphCanvas'), info = $('graphInfo');
  if (!canvas) return;
  const setInfo = t => { if (info) info.textContent = t; };
  if (typeof GrimoireGraph === 'undefined') { setInfo('Graph-Modul nicht geladen.'); return; }
  const full = GrimoireGraph.buildGraph(state.books);
  const bG = $('graphModeGlobal'), bL = $('graphModeLocal'), dw = $('graphDepthWrap');
  if (bG) bG.classList.toggle('picked', graphMode === 'global');
  if (bL) bL.classList.toggle('picked', graphMode === 'local');
  const depthEl = $('graphDepth');
  const depth = depthEl ? (Math.min(2, Math.max(1, +depthEl.value || 1))) : 1;
  const dl = $('graphDepthLabel');
  if (dl) dl.textContent = String(depth);
  if (dw) dw.style.display = graphMode === 'local' ? '' : 'none';
  let g = full;
  if (graphMode === 'local') {
    const sel = $('graphBookSelect');
    const title = sel ? sel.value : ((openBook() && openBook().title) || '');
    g = GrimoireGraph.localGraph(full, title || '', depth);
  }
  const centerId = g.center;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = GRAPH_W * dpr; canvas.height = GRAPH_H * dpr;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, GRAPH_W, GRAPH_H);
  let cssText = '#2a1a0e';
  try {
    const v = getComputedStyle(document.documentElement).getPropertyValue('--text');
    if (v && v.trim()) cssText = v.trim();
  } catch { /* Fallback */ }
  setInfo(g.nodes.length + ' Knoten · ' + g.edges.length + ' Kanten' +
    (graphMode === 'local' ? ' · lokal (Tiefe ' + depth + ')' : ' · global'));
  graphLayout = [];
  if (!g.nodes.length) {
    ctx.fillStyle = cssText; ctx.font = '16px serif'; ctx.textAlign = 'center';
    ctx.fillText(
      graphMode === 'local' ? 'Kein Startbuch / keine Nachbarn – Buch wählen oder [[Links]] anlegen.' : 'Keine Bücher – lege zuerst ein Buch an.',
      GRAPH_W / 2, GRAPH_H / 2);
    return;
  }
  // In-Degree (im sichtbaren Teilgraphen) -> Knotenradius
  const indeg = {};
  g.nodes.forEach(n => { indeg[n.id] = 0; });
  g.edges.forEach(e => { if (e.to in indeg) indeg[e.to]++; });
  const radOf = n => Math.min(30, 12 + 5 * Math.sqrt(indeg[n.id] || 0));
  // Positionen: global = Kreis, lokal = Zentrum + Ringe nach BFS-Tiefe
  const pos = {};
  if (graphMode === 'local' && centerId) {
    const rings = {};
    g.nodes.forEach(n => {
      if (n.id === centerId) return;
      const dd = g.depths[n.id];
      (rings[dd] = rings[dd] || []).push(n);
    });
    pos[centerId] = { x: GRAPH_W / 2, y: GRAPH_H / 2 };
    Object.keys(rings).map(Number).sort((a, b) => a - b).forEach((dd, ri) => {
      const ring = rings[dd];
      const rad = Math.min(150 + ri * 100, Math.min(GRAPH_W, GRAPH_H) / 2 - 40);
      ring.forEach((n, i) => {
        const a = (i / ring.length) * Math.PI * 2 - Math.PI / 2;
        pos[n.id] = {
          x: GRAPH_W / 2 + Math.cos(a) * rad * 1.5,
          y: GRAPH_H / 2 + Math.sin(a) * rad * 0.85
        };
      });
    });
  } else if (g.nodes.length === 1) {
    pos[g.nodes[0].id] = { x: GRAPH_W / 2, y: GRAPH_H / 2 };
  } else {
    const rad = Math.min(GRAPH_W, GRAPH_H) / 2 - 60;
    g.nodes.forEach((n, i) => {
      const a = (i / g.nodes.length) * Math.PI * 2 - Math.PI / 2;
      pos[n.id] = {
        x: GRAPH_W / 2 + Math.cos(a) * rad * 1.5,
        y: GRAPH_H / 2 + Math.sin(a) * rad
      };
    });
  }
  // Kanten (Selbstlink = kleiner Loop über dem Knoten)
  ctx.strokeStyle = '#c9a87c'; ctx.lineWidth = 1.5;
  g.edges.forEach(e => {
    const a = pos[e.from], b = pos[e.to];
    if (!a || !b) return;
    ctx.beginPath();
    if (e.from === e.to) {
      const nb = g.nodes.find(n => n.id === e.from);
      const rr = nb ? radOf(nb) : 14;
      ctx.arc(a.x, a.y - rr - 9, 10, 0, 7);
    } else {
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
    }
    ctx.stroke();
  });
  // Knoten + Labels
  ctx.textAlign = 'center';
  g.nodes.forEach(n => {
    const p = pos[n.id]; if (!p) return;
    const r = radOf(n);
    graphLayout.push({ x: p.x, y: p.y, r, node: n });
    ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, 7);
    ctx.fillStyle = (graphMode === 'local' && n.id === centerId) ? '#654321' : '#8b5a2b';
    ctx.fill();
    ctx.strokeStyle = '#e5d5c0'; ctx.lineWidth = 2; ctx.stroke();
    ctx.fillStyle = cssText; ctx.font = '12px serif';
    const label = n.title.length > 18 ? n.title.slice(0, 17) + '…' : n.title;
    ctx.fillText(label, p.x, p.y + r + 14);
  });
  if (g.nodes.length === 1 && !g.edges.length) {
    ctx.fillStyle = cssText; ctx.font = '13px serif'; ctx.textAlign = 'center';
    ctx.fillText('Noch keine [[Links]] – lege Wikilinks zwischen Büchern an.', GRAPH_W / 2, 24);
  }
}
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
  grid.innerHTML = CRAFT_APPS.map(app => {
    const editor = app.kind && typeof FederwerkOfficeWriter !== 'undefined' &&
      typeof FederwerkOfficeDoc !== 'undefined';
    const formats = (app.formats || []).map(f => '<code class="craft-app__fmt">' + esc(f) + '</code>').join(' ');
    const hasWorkspace = editor || app.pdfWorkspace;
    const badge = editor ? 'Editor integriert' : app.pdfWorkspace ? 'PDF-Notizbuch – Raster' : 'Original-App integriert';
    const docs = hasWorkspace ? craftProjectDocs(app.pdfWorkspace ? 'pdf' : app.kind, state.books, folderId) : [];
    const actions = hasWorkspace ? (app.pdfWorkspace
      ? '<button type="button" class="mini-button" data-craft-pdf="true">PDF-Notizbuch importieren</button><p>Seiten annotieren und als neues Raster-PDF exportieren; Originaltext, Formulare und Signaturen bleiben nicht erhalten.</p>'
      : '<button type="button" class="mini-button" data-craft-create="' + esc(app.kind) + '">Neues Dokument</button>') +
      (docs.length ? '<div class="craft-app__docs">' + docs.map(book =>
        '<button type="button" class="mini-button" data-craft-open="' + esc(book.id) + '">' + esc(book.title || 'Ohne Titel') + '</button>').join('') + '</div>' : '') : '';
    const launch = app.webId ? '<button type="button" class="mini-button" data-craft-launch="' + esc(app.webId) + '">Original-App starten</button>' : '';
    return '<section class="craft-app" role="listitem"><h3>' + esc(app.name) +
      ' <span class="craft-app__badge">' + esc(badge) + '</span></h3>' +
      '<p class="craft-app__role">' + esc(app.role) + '</p><p>' + formats +
      '</p>' + actions + launch + '</section>';
  }).join('');
}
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

/* ---------- Werkzeug-Dock: verschiebbar + nur im Buch sichtbar ----------
 * Der Griff (#toolbarGrip) zieht die schwebende Werkzeugleiste frei ueber den
 * Bildschirm; die Position liegt in localStorage und ueberlebt das Neuladen.
 * Doppelklick auf den Griff setzt sie zurueck (unten mittig). Beim Loslassen
 * an einer linken/rechten Kante wird sie vertikal angedockt. In der
 * Bibliothek ist das Dock ausgeblendet – die Werkzeuge brauchen eine Seite. */
(function bindToolbarDock() {
  try {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const dock = document.getElementById('toolbar');
    if (!dock) return;
    const grip = document.getElementById('toolbarGrip');
    const bookView = document.getElementById('viewBook');

    /* Sichtbarkeit folgt der Buch-Ansicht (alle Wege hinein und heraus). */
    if (bookView) {
      const syncVisibility = () => {
        dock.classList.toggle('is-hidden', !bookView.classList.contains('active'));
      };
      new MutationObserver(syncVisibility).observe(bookView, { attributes: true, attributeFilter: ['class'] });
      syncVisibility();
    }

    const KEY = 'fw-toolbar-dock';
    const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
    const saved = () => {
      try {
        const p = JSON.parse(localStorage.getItem(KEY) || 'null');
        return p && Number.isFinite(p.x) && Number.isFinite(p.y) ? p : null;
      } catch { return null; }
    };
    const place = (x, y) => {
      const r = dock.getBoundingClientRect();
      const px = clamp(x, 0, Math.max(0, window.innerWidth - r.width));
      const py = clamp(y, 0, Math.max(0, window.innerHeight - r.height));
      dock.style.left = px + 'px';
      dock.style.top = py + 'px';
      dock.style.bottom = 'auto';
      dock.style.transform = 'none';
      return { x: Math.round(px), y: Math.round(py) };
    };
    const restore = () => {
      if (window.innerWidth <= 800) {
        dock.classList.remove('is-vertical');
        for (const prop of ['left','top','bottom','transform']) dock.style.removeProperty(prop);
        return;
      }
      const p = saved();
      if (!p) return;
      dock.classList.toggle('is-vertical', p.edge === 'left' || p.edge === 'right');
      // Nach dem Wechsel der Ausrichtung erst die neuen Abmessungen messen.
      requestAnimationFrame(() => {
        const r = dock.getBoundingClientRect();
        const x = p.edge === 'left' ? 12 : p.edge === 'right' ? window.innerWidth - r.width - 12 : p.x;
        place(x, clamp(p.y, 12, Math.max(12, window.innerHeight - r.height - 12)));
      });
    };
    restore();
    window.addEventListener('resize', restore);
    window.addEventListener('orientationchange', restore);

    if (grip) {
      let drag = null;
      let last = null;
      grip.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        const r = dock.getBoundingClientRect();
        drag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
        last = { x: r.left, y: r.top };
        try { grip.setPointerCapture(e.pointerId); } catch { /* optional */ }
        dock.classList.add('is-dragging');
        e.preventDefault();
      });
      grip.addEventListener('pointermove', (e) => {
        if (!drag) return;
        last = place(e.clientX - drag.dx, e.clientY - drag.dy);
      });
      const end = () => {
        if (drag && last) {
          const margin = 12;
          const threshold = 48;
          const before = dock.getBoundingClientRect();
          const vertical = before.left < threshold || before.right > window.innerWidth - threshold;
          dock.classList.toggle('is-vertical', vertical);
          const r = dock.getBoundingClientRect();
          const edge = vertical ? (before.left < threshold ? 'left' : 'right') : '';
          let x = vertical ? (edge === 'left' ? margin : window.innerWidth - r.width - margin) : before.left;
          let y = clamp(before.top, margin, Math.max(margin, window.innerHeight - r.height - margin));
          if (!vertical) {
            x = clamp(x, margin, Math.max(margin, window.innerWidth - r.width - margin));
            if (before.top < threshold) y = margin;
            else if (before.bottom > window.innerHeight - threshold) y = window.innerHeight - r.height - margin;
          }
          last = place(x, y);
          try { localStorage.setItem(KEY, JSON.stringify({ ...last, edge })); } catch { /* optional */ }
        }
        drag = null;
        dock.classList.remove('is-dragging');
      };
      grip.addEventListener('pointerup', end);
      grip.addEventListener('pointercancel', end);
      grip.addEventListener('dblclick', () => {
        try { localStorage.removeItem(KEY); } catch { /* optional */ }
        dock.classList.remove('is-vertical');
        dock.style.left = '';
        dock.style.top = '';
        dock.style.bottom = '';
        dock.style.transform = '';
      });
    }

    /* ⋯-Menue: schliesst nach einem Eintrag und bei Klick daneben. */
    const menu = document.getElementById('appMenu');
    if (menu) {
      menu.addEventListener('click', (e) => {
        if (e.target.closest && e.target.closest('.app-menu-item')) {
          menu.open = false;
          menu.querySelector('summary').focus();
        }
      });
      document.addEventListener('click', (e) => {
        if (menu.open && !menu.contains(e.target)) menu.open = false;
      });
      menu.addEventListener('keydown', e => {
        if (e.key === 'Escape' && menu.open) {
          e.preventDefault();
          menu.open = false;
          menu.querySelector('summary').focus();
        }
      });
    }
  } catch { /* Dock optional */ }
})();

/* ---------- Einstellungen & Konto ----------
 * Eine Seite fuer Account, Darstellung, Sync und Liveshare. Die Inhalte
 * (Login, Sync, Live) kommen aus den vorhandenen Modulen – hier wird nur
 * geoeffnet, geschlossen und der aktive Helligkeits-Knopf markiert. */
function openSettingsPage() {
  const ov = document.getElementById('settingsOverlay');
  if (!ov) return;
  ov.classList.add('active');
  syncSettingsPage();
  try { if (window.FederwerkTimetable) window.FederwerkTimetable.onSettingsOpen(); } catch { /* optional */ }
  try { if (window.FederwerkFilesUI) window.FederwerkFilesUI.refresh(true); } catch { /* optional */ }
}
function openIservSettings() {
  document.getElementById("iservOverlay")?.classList.remove("active");
  openSettingsPage();
  document.getElementById('setIserv')?.closest('.settings-section')?.scrollIntoView({ block: 'start' });
  document.getElementById('iservServer')?.focus({ preventScroll: true });
}
function closeSettingsPage() {
  const ov = document.getElementById('settingsOverlay');
  if (ov) ov.classList.remove('active');
}
function syncSettingsPage() {
  const ov = document.getElementById('settingsOverlay');
  if (!ov) return;
  const sch = document.documentElement.getAttribute('data-scheme') || 'auto';
  ov.querySelectorAll('[data-settings-scheme]').forEach((b) => {
    b.classList.toggle('picked', b.getAttribute('data-settings-scheme') === sch);
  });
  try { if (window.FWAutoCorrect) window.FWAutoCorrect.syncSettings(); } catch { /* optional */ }
}
function setSettingsScheme(s) {
  try { if (window.FederwerkThemes) window.FederwerkThemes.setScheme(s); } catch { /* optional */ }
  syncSettingsPage();
}
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeSettingsPage();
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
