/* Federwerk – Handschrift-Notizbuch im Papier-Stil. LocalStorage, kein Server. */
/* Seitenformat: Default A4 (210:297), Canvas 1000×1414 – jede Seite darf per
 * page.size = { w, h } ein eigenes Format tragen (Quer/Quadrat/Bildformat). */
const LS_KEY = 'grimoire-dnd-v1';
const CANVAS_W = 1000, CANVAS_H = 1414;
/* Strich-Renderer: sitzt in js/inkdraw.js, weil die Praesentations-Seite
 * (present.html) dieselbe Tinte ohne die ganze App zeichnen soll – ein Renderer,
 * eine Wahrheit. Hier nur noch die Weiterleitung fuer die fuenf Aufrufer in
 * dieser Datei (Vorschau, Buehne, Overlay-Vorschau, Rail, PNG-Export). */
const drawStroke = (typeof FederwerkInk !== 'undefined' && FederwerkInk.drawStroke)
  ? FederwerkInk.drawStroke
  /* Notfallpfad, falls js/inkdraw.js nicht geladen wurde (z.B. fremder Host):
   * einfache Polylinie ohne Druckbreite – Tinte verschwindet nicht stumm. */
  : function (c, s) {
    if (!s || !s.points || !s.points.length) return;
    c.save();
    c.strokeStyle = s.color; c.lineWidth = s.size;
    c.lineCap = 'round'; c.lineJoin = 'round';
    c.beginPath();
    c.moveTo(s.points[0].x, s.points[0].y);
    for (let i = 1; i < s.points.length; i++) c.lineTo(s.points[i].x, s.points[i].y);
    c.stroke();
    c.restore();
  };

/* Effektive Seitenmaße (immer gültig): `page.size` gewinnt (eigene Formate
 * wie Bild/PDF/Quer/Quadrat), sonst Buch-Papiervorlage, sonst A4-Default.
 * Nutzt FederwerkPaper.effectiveDims wenn verfügbar (Buch-Template-System),
 * sonst eigenes size bzw. A4 (Altbestand, GoodNotes-A4-Mapping). */
function pageDimsOf(page, paperId) {
  try {
    if (typeof FederwerkPaper !== 'undefined' && FederwerkPaper.effectiveDims) {
      const d = FederwerkPaper.effectiveDims(page, paperId);
      if (d) {
        const w = Math.round(Number(d.w)), h = Math.round(Number(d.h));
        if (isFinite(w) && isFinite(h) && w >= 200 && w <= 2400 && h >= 200 && h <= 2400) return { w, h };
      }
    }
  } catch { /* Fallback unten */ }
  try {
    if (typeof PagesImport !== 'undefined' && PagesImport.pageDims) return PagesImport.pageDims(page);
  } catch { /* Fallback unten */ }
  const s = page && page.size;
  const w = Math.round(Number(s && s.w)), h = Math.round(Number(s && s.h));
  if (isFinite(w) && isFinite(h) && w >= 200 && w <= 2400 && h >= 200 && h <= 2400) return { w, h };
  return { w: CANVAS_W, h: CANVAS_H };
}
/* Maße der Seite in Pane idx (inkl. Buch-Vorlagen-Fallback). */
function paneDims(idx) {
  try {
    const b = paneBook(idx);
    return pageDimsOf(panePage(idx), b && b.paper);
  } catch { return { w: CANVAS_W, h: CANVAS_H }; }
}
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
  button(dialog, 'Schließen', () => dialog.close());
  add(dialog, 'h2', 'Konflikt lösen');
  const picker = add(dialog, 'select', '');
  picker.setAttribute('aria-label', 'Konflikt auswählen');
  copies.forEach(b => { add(picker, 'option', b.title).selected = b === copy; });
  picker.onchange = () => { dialog.close(); showConflictResolver(copies[picker.selectedIndex]); };
  const title = copy.title.replace(/\s*\(Konflikt [^)]*\)\s*$/, '').trim() || 'Notizen';
  const describe = b => b.office?.kind || (b.drawing ? 'Zeichnung' :
    b.cards?.length ? b.cards.length + ' Karten' : b.pages.length + ' Seiten');
  add(dialog, 'p', 'Lokal · ' + title + ' · ' + describe(copy));
  add(dialog, 'p', source ? 'Cloud · ' + source.title + ' · ' + describe(source)
    : 'Original nicht zugeordnet. Die Kopie kann als eigene Datei erhalten bleiben.');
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
  const actions = add(dialog, 'div', '');
  function apply(mode) {
    if (window.FederwerkSyncUI?.running) {
      status.textContent = 'Sync läuft. Bitte danach erneut anwenden.';
      return;
    }
    if (!state.books.includes(copy) || (source && !state.books.includes(source)) || before !== snapshot()) {
      status.textContent = 'Die Dateien haben sich geändert. Bitte den Vergleich neu öffnen.';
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
  document.body.append(dialog);
  dialog.showModal();
}

let tool = 'pen', penColor = '#292738', penSize = 3;
// SPEC-25: Radierer-Modi + "Nur Highlighter" (persistiert, localStorage grimoireEraserMode)
let eraserMode = 'standard', eraserHighlighterOnly = false;
try {
  if (typeof GrimoireErase !== 'undefined') {
    const es = GrimoireErase.loadEraserSettings(typeof localStorage !== 'undefined' ? localStorage : null);
    eraserMode = es.mode; eraserHighlighterOnly = es.highlighterOnly;
  } else {
    const raw = localStorage.getItem('grimoireEraserMode');
    if (raw) { const p = JSON.parse(raw); if (p.mode) eraserMode = p.mode; eraserHighlighterOnly = !!p.highlighterOnly; }
  }
} catch { /* ignore */ }
function saveEraserPrefs() {
  try {
    if (typeof GrimoireErase !== 'undefined') GrimoireErase.saveEraserSettings({ mode: eraserMode, highlighterOnly: eraserHighlighterOnly }, typeof localStorage !== 'undefined' ? localStorage : null);
    else localStorage.setItem('grimoireEraserMode', JSON.stringify({ mode: eraserMode, highlighterOnly: eraserHighlighterOnly }));
  } catch { /* ignore */ }
}
function setEraserMode(v) { eraserMode = (v === 'precision' || v === 'stroke') ? v : 'standard'; saveEraserPrefs(); syncToolbar(); }
function setEraserHighlighterOnly(v) { eraserHighlighterOnly = !!v; saveEraserPrefs(); syncToolbar(); }
/* ---------- Eingabe: Apple Pencil vs. Finger ----------
 * Apple Pencil schreibt immer. Finger und Maus scrollen standardmäßig; der
 * eine Schreib-Button schaltet Finger-Eingabe zum Zeichnen frei.
 * Palm-Rejection: Touch kurz nach Pen-Kontakt wird ignoriert. */
let inputPrefs = { fingerDraw: false, penOnly: true };
try {
  if (typeof GrimoirePencil !== 'undefined' && GrimoirePencil.getInputPrefs) {
    inputPrefs = GrimoirePencil.getInputPrefs(typeof localStorage !== 'undefined' ? localStorage : null);
  }
} catch { /* Default bleibt */ }
let palmGuard = (typeof GrimoirePencil !== 'undefined' && GrimoirePencil.createPalmGuard)
  ? GrimoirePencil.createPalmGuard(1200) : null;
let penActive = false;
function saveInputPrefs() {
  try {
    if (typeof GrimoirePencil !== 'undefined' && GrimoirePencil.setInputPrefs) {
      inputPrefs = GrimoirePencil.setInputPrefs(inputPrefs, typeof localStorage !== 'undefined' ? localStorage : null);
    } else {
      localStorage.setItem('grimoireInputPrefs', JSON.stringify(inputPrefs));
    }
  } catch { /* ignore */ }
}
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
    const laserOn = (typeof GrimoireLaser !== 'undefined' && GrimoireLaser.isLaserTool)
      ? GrimoireLaser.isLaserTool(tool) : tool === 'laser';
    [0, 1].forEach(i => {
      flowOf(i).mounted.forEach(el => applyTouchActionToStage(el, laserOn));
    });
  } catch { /* ignore */ }
}
/* Cursor passend zum Werkzeug. Gilt fuer jede gemountete Seite – im
 * Continuous-Scroll-Modus ist der Zeiger auch auf Nachbarseiten, die sonst
 * mit dem Standardpfeil statt mit dem Werkzeug-Cursor da stuenden. */
function stageCursorFor(t) {
  const isLaser = (typeof GrimoireLaser !== 'undefined' && GrimoireLaser.isLaserTool)
    ? GrimoireLaser.isLaserTool(t) : t === 'laser';
  if (isLaser) return 'none';
  if (t === 'text') return 'text';
  if (t === 'move') return 'move';
  return 'crosshair';
}
/* Zustand einer einzelnen Buehne setzen. Wird auch direkt beim Mounten
 * aufgerufen, damit eine neu eingeblendete Seite sofort richtig reagiert. */
function applyTouchActionToStage(el, laserOn) {
  if (!el) return;
  const on = laserOn == null
    ? ((typeof GrimoireLaser !== 'undefined' && GrimoireLaser.isLaserTool) ? GrimoireLaser.isLaserTool(tool) : tool === 'laser')
    : !!laserOn;
  // Pinch-Zoom bleibt erlaubt, solange der Finger nicht zeichnet: auf dem
  // iPad ist die Seite der einzige Ort, an dem man die Seite vergroessern
  // kann – "none" sperrte Scrollen UND Zoom komplett. Mit aktiven
  // Schreibwerkzeugen zeichnet der Finger weiterhin (fingerDraw), dann bleibt
  // die Geste gesperrt.
  el.style.touchAction = (on || inputPrefs.fingerDraw) ? 'none' : 'pan-x pan-y pinch-zoom';
  el.classList.toggle('finger-ink', !!inputPrefs.fingerDraw);
  el.classList.toggle('tool-laser', !!on);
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
  const ids = { stage: 'stage' + sfx, bgLayer: 'bgLayer' + sfx, drawCanvas: 'drawCanvas' + sfx,
    overlayCanvas: 'overlayCanvas' + sfx, imgLayer: 'imgLayer' + sfx, textLayer: 'textLayer' + sfx };
  Object.keys(ids).forEach(part => {
    const el = stagePartOf(stageEl, part);
    if (!el) return;
    try {
      const old = document.getElementById(ids[part]);
      if (old && old !== el) old.removeAttribute('id');
      el.id = ids[part];
    } catch { /* ignore */ }
  });
}
function demoteStageEl(stageEl) {
  if (!stageEl) return;
  try { stageEl.removeAttribute('id'); } catch { /* ignore */ }
  STAGE_PARTS.forEach(part => {
    const el = stagePartOf(stageEl, part);
    if (el) { try { el.removeAttribute('id'); } catch { /* ignore */ } }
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
      try { if (el.parentNode) el.parentNode.removeChild(el); } catch { /* ignore */ }
      f.pool.push(el);
    });
    f.mounted.clear();
    try { stack.innerHTML = ''; } catch { /* ignore */ }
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
    // Auf dem iPad zaehlt die BREITE: quer ist reichlich Platz, und eine
    // seitenhohe A4-Seite waere nur ein schmaler Streifen links. Am Desktop
    // bleibt es bei "Seite passt komplett in den Sichtbereich".
    const ipad = document.documentElement.classList.contains('ipad-ui');
    let zoom = 1;
    if (ipad) {
      try { zoom = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--stage-zoom')) || 1; } catch { zoom = 1; }
    }
    let widest = 0;
    for (let k = 0; k < f.slots.length; k++) {
      const p = b.pages[k];
      if (!p) continue;
      const d = pageDimsOf(p, b.paper);
      if (!(d.w > 0) || !(d.h > 0)) continue;
      // Hoehe passt -> Breite, plus etwas Luft, damit die Seiten-Nummer
      // unterhalb des Papiers Platz hat und nicht am Rand klebt.
      // Zoom vergroessert die Seite ueber den Sichtbereich hinaus – dann
      // scrollt der Scroller (overflow-x), statt die Seite zu verkleinern.
      const base = ipad && avail > 0
        ? Math.min(760, avail - 8)
        : Math.min(760, (viewH - 26) * d.w / d.h);
      const fit = Math.max(160, Math.floor(base * (ipad ? zoom : 1)));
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
  if (!heights.length) { f.layout = PF ? PF.buildLayout([], PAGE_GAP) : null; return f.layout; }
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
  el._pageId = p.id;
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
  if (stageForActiveHasId(el)) demoteStageEl(el);
  try { if (el.parentNode) el.parentNode.removeChild(el); } catch { /* ignore */ }
  el._pageId = '';
  el.setAttribute('data-page-id', '');
  if (f.pool.length < 8) f.pool.push(el); // Pool deckeln
}
function stageForActiveHasId(el) { return !!(el && el.id); }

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
  const d = pageDimsOf(page, book && book.paper);
  applyPaperToStage(st, page, book);
  applyBgToLayer(stagePartOf(st, 'bgLayer'), page);
  renderPageCanvas(st, page, d);
  const ui = paneUI[i] || {};
  const act = (i === activePaneIdx());
  renderTextInto(stagePartOf(st, 'textLayer'), page, act ? selectedBox : (ui.selBox || null), i);
  renderImgInto(stagePartOf(st, 'imgLayer'), page, act ? selectedImg : (ui.selImg || null), i);
  st._pageId = page.id;
}

/* Eine Seite zur gelesen Seite machen: Page-State setzen, IDs umhaengen, die
 * aktive Seite frisch zeichnen, Rail/Status nachziehen. `keepUndo` bleibt
 * beim Blättern standardmaessig true: der Undo-Stapel ist dokumentweit, und
 * ein Undo springt ueber restore() ohnehin auf die richtige Seite. */
function activatePanePage(i, pageId, opts) {
  const o = opts || {};
  const key = i === 1 ? 1 : 0;
  if (!pageId) return false;
  if (panePageId(key) === pageId) return false;
  const prev = stageForPageId(key, panePageId(key));
  const api = splitApi();
  const bid = paneBookId(key);
  if (api) api.setPaneDoc(split, key, bid, pageId);
  else split.panes[key] = { bookId: bid, pageId: pageId };
  if (key === 0) state.openPageId = pageId;
  syncSplitToState();
  const ui = paneUI[key];
  if (!o.keepUndo) {
    if (ui) { ui.undo = []; ui.redo = []; }
    if (key === activePaneIdx()) { undoStack = []; redoStack = []; }
  }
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
  if (prev && prev !== st) {
    // Die eben verlassene Seite verliert ihre Auswahl-Markierung.
    try { renderTextInto(stagePartOf(prev, 'textLayer'), panePage(key), null, key); } catch { /* ignore */ }
    try { renderImgInto(stagePartOf(prev, 'imgLayer'), panePage(key), null, key); } catch { /* ignore */ }
  }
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
    // renderRailFor legt rail._thumbByPage an (Seiten-ID -> Thumb). Ohne den
    // Index (sehr alter DOM-Stand) faellt es auf den linearen Weg zurueck.
    const byPage = rail._thumbByPage;
    if (byPage && byPage.get) {
      const next = cur ? byPage.get(cur) : null;
      const prev = rail._selectedThumb || null;
      if (prev === next) return;
      if (prev) prev.classList.remove('selected');
      if (next) next.classList.add('selected');
      rail._selectedThumb = next || null;
      return;
    }
    const thumbs = rail.querySelectorAll('.page-thumb');
    for (let k = 0; k < thumbs.length; k++) {
      const on = !!(thumbs[k].getAttribute('data-pid') === cur);
      if (thumbs[k].classList.contains('selected') !== on) thumbs[k].classList.toggle('selected', on);
    }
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
    let fmt = '';
    try {
      const cur = b.pages[k < 0 ? 0 : k];
      let own = null;
      if (typeof PagesImport !== 'undefined' && PagesImport.sanitizePageSize) own = PagesImport.sanitizePageSize(cur && cur.size);
      if (own && typeof PagesImport !== 'undefined' && PagesImport.formatLabel) fmt = ' · ' + PagesImport.formatLabel(own);
      else if (typeof FederwerkPaper !== 'undefined' && FederwerkPaper.resolve) {
        const t = FederwerkPaper.resolve(b.paper);
        fmt = ' · ' + ((t && t.name) || 'Buchvorlage');
      }
    } catch { /* Format-Label optional */ }
    st.textContent = 'Seite ' + ((k < 0 ? 0 : k) + 1) + '/' + b.pages.length + fmt;
  } catch { /* Status optional */ }
}

/* Scrollposition -> aktive Seite. Wird aus dem scroll-Event getrieben und
 * nutzt rAF, damit ein Wheel-Sturm nicht pro Event rendert. */
function onFlowScrollFor(i) {
  const f = flowOf(i);
  if (f.raf) return;
  f.raf = (typeof requestAnimationFrame === 'function')
    ? requestAnimationFrame(() => { f.raf = 0; applyFlowScroll(i); })
    : 0;
  if (!f.raf) applyFlowScroll(i);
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
  if (activePaneIdx() !== key) { try { setActivePane(key, true); } catch { /* ignore */ } }
  // Reihenfolge ist wichtig: erst die neue aktive Seite setzen, DANN fenstern.
  // Sonst blockiert die noch aktive alte Seite ihren eigenen Unmount und ihre
  // Canvas bleibt fuer immer belegt.
  const changed = activatePanePage(key, p.id, { keepUndo: true });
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
    else sc.scrollTop = target;
  } catch { try { sc.scrollTop = target; } catch { /* ignore */ } }
  return true;
}
/* Tastatur-/Rail-Navigation: eine Seite vor/zurueck. */
function stepPanePage(i, dir) {
  const key = i === 1 ? 1 : 0;
  const b = paneBook(key);
  if (!b || !b.pages.length) return false;
  const sc = scrollerFor(key);
  const f = flowOf(key);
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
  if (sc && f) { /* f bleibt fuer spaetere Nutzung referenziert */ }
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
  if (activatePanePage(key, pid, { keepUndo: true })) {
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
    let edgeGap = 0;
    try { edgeGap = parseFloat(getComputedStyle(root).getPropertyValue('--edge-gap')) || 0; }
    catch { /* Zuschlag optional */ }
    const paneTop = hH + edgeGap + (dockAtTop ? tH : 0);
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
    const avail = vh - hH - navH - edgeGap - tH - barH - railH - statusH - reserve;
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
    if (!(h > 0) || h >= vhSafe() * 0.6) return 0; // versteckt / Unsinnswert
    const st = scrollerFor(i);
    if (st) {
      const sr = st.getBoundingClientRect();
      if (rr.bottom > sr.top) return 0; // steht neben der Buehne, nicht darueber
    }
    return h;
  } catch { /* Vorschau optional */ return 0; }
}
function vhSafe() { try { return window.innerHeight || 0; } catch { return 0; } }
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
  const ui = paneUI[i] || {};
  f.mounted.forEach((el, pid) => {
    if (pid === cur) return;
    const pg = b.pages.find(p => p.id === pid);
    if (!pg) return;
    // Nachbarseiten zeigen nie eine Auswahl (die gehoert der aktiven Seite).
    try {
      applyPaperToStage(el, pg, b);
      applyBgToLayer(stagePartOf(el, 'bgLayer'), pg);
      renderPageCanvas(el, pg, pageDimsOf(pg, b.paper));
      renderTextInto(stagePartOf(el, 'textLayer'), pg, null, i);
      renderImgInto(stagePartOf(el, 'imgLayer'), pg, null, i);
    } catch { /* Nachbar-Render optional */ }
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
    const isActive = (pageId === panePageId(i));
    const act = (i === activePaneIdx());
    try {
      applyPaperToStage(el, pg, b);
      applyBgToLayer(stagePartOf(el, 'bgLayer'), pg);
      renderPageCanvas(el, pg, pageDimsOf(pg, b.paper));
      const ui = paneUI[i] || {};
      renderTextInto(stagePartOf(el, 'textLayer'), pg, isActive && act ? selectedBox : (isActive ? (ui.selBox || null) : null), i);
      renderImgInto(stagePartOf(el, 'imgLayer'), pg, isActive && act ? selectedImg : (isActive ? (ui.selImg || null) : null), i);
    } catch { /* Render optional */ }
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
  [0, 1].forEach(i => {
    const key = i === 1 ? 1 : 0;
    paneRailOpen[key] = railOpenState(key);
    const rail = $(eid('pageRail', key));
    if (rail) rail.classList.toggle('is-collapsed', !paneRailOpen[key]);
    const btn = $(eid('railToggle', key));
    if (btn) btn.setAttribute('aria-expanded', paneRailOpen[key] ? 'true' : 'false');
  });
}
function bindRailToggle() {
  [0, 1].forEach(i => {
    const key = i === 1 ? 1 : 0;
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
      activatePanePage(i, pid, { keepUndo: false });
    } catch { /* Seitenwechsel beim Tippen optional */ }
  }, true);
}
function bindFlow() { bindFlowFor(0); bindFlowFor(1); }

let undoStack = [], redoStack = [];
let drawing = null, selectedBox = null, selectedImg = null;
let selectedStrokeIds = [], selectedStrokePageId = null;
let saveTimer = null, lastLibraryWrite;
async function flushLibraryBeforeSwitch() {
  await window.federwerkReady;
  // A passive tab must not overwrite edits saved by the active tab on logout.
  if (saveTimer || libraryRevision !== contentRevision()) persistNow('sync');
  await lastLibraryWrite;
}
// SPEC-25: Scribble-Trail (Radierer) für Scribble-Erase
let eraseTrail = null;

/* ---------- Split-Screen: 2 Dokumente in einem Fenster ---------- */
// Aktiver Pane besitzt die globalen undo/selected/drawing-Stapel; beim Wechsel
// werden sie in paneUI geparkt (sequentielles Editieren, kein Parallel-Draw).
let split = (typeof GrimoireSplit !== 'undefined')
  ? GrimoireSplit.createSplitState()
  : { enabled: false, active: 0, ratio: 0.5, panes: [{ bookId: null, pageId: null }, { bookId: null, pageId: null }] };
let paneUI = [
  { undo: [], redo: [], selBox: null, selImg: null },
  { undo: [], redo: [], selBox: null, selImg: null },
];
let editorPaneIdx = 0;
function splitApi() { return (typeof GrimoireSplit !== 'undefined') ? GrimoireSplit : null; }
function activePaneIdx() { return (split && split.active === 1) ? 1 : 0; }
function splitEnabled() { const api = splitApi(); return api ? api.isEnabled(split) : !!split.enabled; }
function paneSuffix(i) { return i === 1 ? 'B' : ''; }
function eid(base, idx) { return base + paneSuffix(idx == null ? activePaneIdx() : idx); }
function paneBookId(i) {
  const p = split && split.panes && split.panes[i === 1 ? 1 : 0];
  if (p && p.bookId) return p.bookId;
  if ((i || 0) === 0) return state.openBookId;
  return null;
}
function panePageId(i) {
  const p = split && split.panes && split.panes[i === 1 ? 1 : 0];
  if (p && p.pageId) return p.pageId;
  if ((i || 0) === 0) return state.openPageId;
  return null;
}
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
  try {
    if (split && split.panes && split.panes[0]) {
      if (split.panes[0].bookId) state.openBookId = split.panes[0].bookId;
      if (split.panes[0].pageId) state.openPageId = split.panes[0].pageId;
    }
    const api = splitApi();
    if (api) state.split = api.serialize(split);
  } catch { /* ignore */ }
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
const stripHtml = h => {
  const src = String(h == null ? '' : h);
  if (typeof DOMParser !== 'undefined') {
    try { return new DOMParser().parseFromString('<body>' + src + '</body>', 'text/html').body.textContent || ''; }
    catch { /* Regex-Fallback */ }
  }
  return src.replace(/<br\s*\/?>/gi, '\n').replace(/<\/?(p|div|h[1-6]|li|ul|ol|tr)[^>]*>/gi, '\n').replace(/<[^>]*>/g, '');
};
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
  try {
    if (typeof GrimoireFolders !== 'undefined' && GrimoireFolders.ensureFolders) {
      GrimoireFolders.ensureFolders(state);
    } else {
      if (!Array.isArray(state.folders)) state.folders = [];
      const valid = new Set(state.folders.map(f => f && f.id));
      for (const b of state.books) {
        if (b && b.folderId != null && !valid.has(b.folderId)) b.folderId = null;
      }
    }
  } catch { if (!Array.isArray(state.folders)) state.folders = []; }
  if (activeFolderId !== 'all' && activeFolderId !== 'unsorted') {
    const ok = (state.folders || []).some(f => f.id === activeFolderId);
    if (!ok) setActiveFolderId('all');
  }
}
const removedFolders = new Set();
function pushFoldersToMirror() {
  try {
    if (typeof GrimoireFolders === 'undefined' || typeof localStorage === 'undefined') return;
    const mirror = GrimoireFolders.toMirror(state.folders || []);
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
    if (typeof GrimoireFolders === 'undefined' || typeof localStorage === 'undefined') return false;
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
  try {
    const next = contentRevision();
    if (origin !== 'sync' && libraryRevision !== next && typeof window !== 'undefined') {
      window.dispatchEvent?.(new CustomEvent('federwerk:local-change'));
    }
    libraryRevision = next;
    syncSplitToState();
    ensureFoldersLocal();
    pushFoldersToMirror();
    if (typeof GrimoireStore !== 'undefined') {
      lastLibraryWrite = GrimoireStore.saveNow(state).then(() => setSaveStatus('Lokal gespeichert'), () => setSaveStatus('⚠ Speichern fehlgeschlagen'));
    } else {
      (globalThis.FederwerkScope?.storage || localStorage).setItem(LS_KEY, JSON.stringify(state, (k,v) => k === 'books' && Array.isArray(v) ? permanentBooks(v) : (k && k[0] === '_' ? undefined : v)));
      setSaveStatus('💾 gespeichert');
    }
  } catch {
    setSaveStatus('⚠ Speicher voll (Bilder verkleinern)');
  }
}
function persistSoon() {
  setSaveStatus('● speichern…');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(persistNow, 400);
}
function setSaveStatus(t) { const el = $('statusSave'); if (el) el.textContent = t; }

/* ---------- Modell ---------- */
function newPage() { return { id: uid(), strokes: [], texts: [], images: [], bg: null }; }
function newBook(title, withStarter, kind) {
  const b = { id: uid(), title: title || 'Neues Buch', kind: (kind === 'flashcards' ? 'flashcards' : 'notebook'), paper: 'dots-a4', updatedAt: Date.now(), folderId: null, pages: [newPage()] };
  // Neues Buch landet im aktiven Ordner (falls einer gewählt ist)
  try {
    if (activeFolderId && activeFolderId !== 'all' && activeFolderId !== 'unsorted') {
      const ok = (state.folders || []).some(f => f.id === activeFolderId);
      if (ok) b.folderId = activeFolderId;
    }
  } catch { /* ignore */ }
  // SPEC-31 light: Suchsprache pro Buch (book.lang, Default Gerätesprache/'de').
  // V1 bewusst ohne UI-Bruch (kein Dialog-Feld); Umstellung später hier im
  // Buch-Flow, aktuell per GrimoireInkIndex.setBookLang(book, 'en').
  try { b.lang = (typeof GrimoireInkIndex !== 'undefined' && GrimoireInkIndex.defaultLang) ? GrimoireInkIndex.defaultLang() : 'de'; } catch { b.lang = 'de'; }
  // Karteikarten-Deck (js/flashcards.js): cards[] + deckOptions, 1 Notizseite bleibt.
  if (b.kind === 'flashcards') {
    try {
      if (typeof FederwerkFlashcards !== 'undefined' && FederwerkFlashcards.ensureDeck) FederwerkFlashcards.ensureDeck(b);
      else { b.cards = []; b.deckOptions = { newPerDay: 20, maxReviewsPerDay: 100 }; }
    } catch { b.cards = []; b.deckOptions = { newPerDay: 20, maxReviewsPerDay: 100 }; }
    if (withStarter) {
      try {
        const FC = (typeof FederwerkFlashcards !== 'undefined') ? FederwerkFlashcards : null;
        const mk = (f, bk) => FC ? FC.newCard(f, bk) : { id: uid(), front: f, back: bk, frontImg: null, backImg: null, createdAt: Date.now(), updatedAt: Date.now(), ease: 2.5, interval: 0, reps: 0, lapses: 0, due: Date.now(), lastReview: null, suspended: false, totalReviews: 0, correctReviews: 0 };
        b.cards.push(mk('Was ist die Hauptstadt von Frankreich?', 'Paris'));
        b.cards.push(mk('Vorderseite antippen → umdrehen, dann ehrlich bewerten: Nochmal / Hart / Gut / Leicht.', 'So plant das SM-2-System deine nächste Wiederholung.'));
      } catch { /* Starter optional */ }
    }
  } else if (withStarter) {
    b.pages[0].texts.push({ id: uid(), x: 0.08, y: 0.05, html: '<h2>Willkommen im Federwerk</h2><p>• <b>Stift/Marker:</b> auf der Seite malen (Maus, Touch, Stylus)<br>• <b>Text:</b> Tool „T Text“ → auf Seite klicken → Doppelklick öffnet den großen Texteditor<br>• <b>Bild:</b> über 🖼 einfügen, in Auswahl-Modus ✥ verschieben &amp; skalieren<br>• <b>Radierer:</b> Striche antippen zum Löschen</p>' });
  }
  return b;
}
/* Karteikarten-Deck anlegen: landet wie ein Notizbuch in Ordner/Bibliothek, öffnet die Deck-Ansicht. */
function createFlashDeck() {
  const b = newBook('Neues Deck ' + (state.books.filter(x => x && x.kind === 'flashcards').length + 1), false, 'flashcards');
  state.books.unshift(b);
  persistNow(); renderLibrary();
  openBookView(b.id);
}
/* Office (SPEC-40): eigenes Office in derselben Bibliothek. Ein Office-Dokument
   ist ein Buch mit office-Feld, kein eigener Bestand – Ordner, Suche und der
   Appwrite-Sync laufen dadurch unverändert mit. */
function isOfficeDoc(b) {
  try {
    if (typeof FederwerkOfficeDoc !== 'undefined' && FederwerkOfficeDoc.isOfficeBook) return FederwerkOfficeDoc.isOfficeBook(b);
  } catch { /* Fallback unten */ }
  return !!(b && b.office && (b.office.kind === 'doc' || b.office.kind === 'sheet' || b.office.kind === 'slides' || b.office.kind === 'web'));
}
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
  const label = (typeof FederwerkOfficeDoc !== 'undefined') ? FederwerkOfficeDoc.kindLabel(k) : 'Dokument';
  const n = nextOfficeNumber(k, label);
  const b = (typeof FederwerkOfficeDoc !== 'undefined')
    ? FederwerkOfficeDoc.create(k, label + ' ' + n)
    : { id: uid(), title: label + ' ' + n, updatedAt: Date.now(), folderId: null, pages: [], office: { kind: k, blocks: [{ id: uid(), type: 'p', html: '' }] } };
  // Wie ein Notizbuch in den aktiven Ordner legen.
  try {
    if (activeFolderId && activeFolderId !== 'all' && activeFolderId !== 'unsorted') {
      if ((state.folders || []).some(function (f) { return f.id === activeFolderId; })) b.folderId = activeFolderId;
    }
  } catch { /* ignore */ }
  state.books.unshift(b);
  persistNow(); renderLibrary();
  openBookView(b.id);
}
function openOfficeDoc(id) {
  const book = state.books.find(b => b.id === id);
  if (book && ['doc', 'sheet', 'slides'].includes(book.office?.kind) && window.openArtCraft) return window.openArtCraft(book);
  if (typeof FederwerkOfficeWriter === 'undefined') { showLibrary(); return; }
  FederwerkOfficeWriter.openBook(id);
}
function isFlashDeck(b) {
  try {
    if (typeof FederwerkFlashcards !== 'undefined' && FederwerkFlashcards.isDeck) return FederwerkFlashcards.isDeck(b);
  } catch { /* Fallback unten */ }
  return !!(b && b.kind === 'flashcards');
}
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
  // Der Canvas-Schreibfluss gehoert zum Dokument: beim Zurueck in die
  // Bibliothek schliessen, sonst bleibt seine Toolbar ueber der Liste stehen
  // (und body.canvas-writing blendet weiter App-Toolbar/Statuszeile aus).
  try { if (typeof closeCanvasFlow === 'function') closeCanvasFlow(); } catch { /* optional */ }
  $('viewLibrary').classList.add('active');
  $('viewBook').classList.remove('active');
  const vo = $('viewOffice');
  if (vo && vo.classList.contains('active') && typeof window !== 'undefined') window.FederwerkWebEditor?.close();
  if (vo) vo.classList.remove('active');
  renderLibrary();
}
function openBookView(id, pageId, paneIdx) {
  const b0 = state.books.find(x => x.id === id);
  if (b0) rememberOpen(b0);
  if (b0?.drawing) return showDrawing(b0);
  // Office (SPEC-40): eigenes Fenster mit Editor, kein Zeichen-Canvas.
  if (b0 && isOfficeDoc(b0)) { openOfficeDoc(id); return; }
  // Karteikarten-Decks öffnen die Deck-Ansicht (Lernen + Kartenliste), kein Zeichen-Canvas.
  if (b0 && isFlashDeck(b0)) {
    if (typeof openDeckView === 'function') { openDeckView(id); return; }
    // Fallback ohne Deck-UI: Bibliothek zeigen statt leerem Canvas
    showLibrary();
    return;
  }
  const api = splitApi();
  const target = (paneIdx === 1 || paneIdx === 0) ? paneIdx : activePaneIdx();
  const b = state.books.find(x => x.id === id);
  if (!b) return;
  const pid = pageId || (b.pages[0] && b.pages[0].id);
  parkActiveUI();
  if (api) api.setPaneDoc(split, target, id, pid);
  else { split.panes[target] = { bookId: id, pageId: pid }; }
  if (paneUI[target]) { paneUI[target].undo = []; paneUI[target].redo = []; paneUI[target].selBox = null; paneUI[target].selImg = null; }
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
function openBookInPane(id, paneIdx) {
  if (!id) return;
  const b = state.books.find(x => x.id === id);
  if (!b) return;
  openBookView(id, b.pages[0] && b.pages[0].id, paneIdx === 1 ? 1 : 0);
}
/* Bibliothek: Buch direkt im rechten Split-Bereich öffnen (ohne Fenster) */
function openBookInSplit(id, ev) {
  if (ev) ev.stopPropagation();
  const b = state.books.find(x => x.id === id);
  if (!b) return;
  const api = splitApi();
  if (!splitEnabled()) {
    if (api) api.enableSplit(split, id, b.pages[0] && b.pages[0].id);
    else { split.enabled = true; split.panes[1] = { bookId: id, pageId: b.pages[0] && b.pages[0].id }; }
    if (paneUI[1]) { paneUI[1].undo = []; paneUI[1].redo = []; paneUI[1].selBox = null; paneUI[1].selImg = null; }
    if (!paneBookId(0)) {
      if (api) api.setPaneDoc(split, 0, state.openBookId, state.openPageId);
      else split.panes[0] = { bookId: state.openBookId, pageId: state.openPageId };
    }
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
    await window.openDrawingEditor(book, file, (scene, first) => {
      if (first && !state.books.includes(book)) {
        state.books.unshift(book);
        rememberOpen(book);
      }
      book.drawing = scene;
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
  const ok = (typeof FederwerkDialog !== 'undefined' && FederwerkDialog.confirm)
    ? await FederwerkDialog.confirm('„' + (b.title || 'Unbenannt') + '“ wirklich löschen?', { title: 'Buch löschen', danger: true }).catch(() => false)
    : (typeof confirm !== 'undefined' ? confirm('Buch wirklich löschen?') : true);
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
    const api = splitApi();
    const fb = state.books[0] || null;
    const fallback = fb ? { bookId: fb.id, pageId: fb.pages[0] && fb.pages[0].id } : { bookId: null, pageId: null };
    if (api) api.handleBookDeleted(split, id, fallback);
    else split.panes.forEach(p => { if (p && p.bookId === id) { p.bookId = fallback.bookId; p.pageId = fallback.pageId; } });
    if (state.openBookId === id) { state.openBookId = fallback.bookId; state.openPageId = fallback.pageId; }
    syncSplitToState();
  } catch { /* ignore */ }
  persistNow(); renderLibrary(); renderAll();
  // Hinweis: Cloud-Tombstone übernimmt der Appwrite-Sync per Meta-Diff.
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
function folderList() {
  ensureFoldersLocal();
  return state.folders || [];
}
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
  let name = null;
  try {
    name = (typeof FederwerkDialog !== 'undefined' && FederwerkDialog.prompt)
      ? await FederwerkDialog.prompt('Neuer Ordner' + pname + ' – Name:', '', { title: 'Neuer Ordner', maxLength: 60 }).catch(() => null)
      : prompt('Neuer Ordner' + pname + ' – Name:', '');
  } catch { name = null; }
  if (name === null) return;
  name = String(name || '').trim();
  if (!name) return;
  try {
    if (typeof GrimoireFolders !== 'undefined') {
      const f = GrimoireFolders.createFolder(state.folders, name, pid);
      if (!f) return;
      persistNow();
      $('librarySearch').value = '';
      libraryMode = 'folders';
      setActiveFolderId(f.id);
      renderLibrary();
    }
  } catch (e) { alert('Ordner konnte nicht angelegt werden.'); }
}
function createSubfolderUI(id, ev) {
  if (ev) ev.stopPropagation();
  createFolderUI(id);
}
function renameFolderUI(id, ev) {
  if (ev) ev.stopPropagation();
  startFolderRename(id);
}
async function promptRenameFolder(id) {
  const f = (state.folders || []).find(x => x && x.id === id);
  if (!f) return;
  let name = null;
  try {
    name = (typeof FederwerkDialog !== 'undefined' && FederwerkDialog.prompt)
      ? await FederwerkDialog.prompt('Ordner umbenennen:', f.name || '', { title: 'Ordner umbenennen', maxLength: 60 }).catch(() => null)
      : prompt('Ordner umbenennen:', f.name || '');
  } catch { return; }
  if (name === null) return;
  name = String(name || '').trim();
  if (!name) return;
  try {
    if (typeof GrimoireFolders !== 'undefined') GrimoireFolders.renameFolder(state.folders, id, name);
    else f.name = name;
    persistNow(); renderLibrary();
  } catch { /* ignore */ }
}
// Die Tree-Sidebar wurde entfernt; Ordner werden in der Bibliothek verwaltet.
function startFolderRename(id) {
  promptRenameFolder(id);
}
async function deleteFolderUI(id, ev) {
  if (ev) ev.stopPropagation();
  const f = (state.folders || []).find(x => x && x.id === id);
  if (!f) return;
  let extra = '';
  try {
    if (typeof GrimoireFolders !== 'undefined') {
      const n = GrimoireFolders.getDescendants(state.folders || [], id).length;
      if (n) extra = ' (inkl. ' + n + ' Unterordner)';
    }
  } catch { /* ignore */ }
  const ok = (typeof FederwerkDialog !== 'undefined' && FederwerkDialog.confirm)
    ? await FederwerkDialog.confirm('Ordner „' + (f.name || '') + '“' + extra + ' löschen? Bücher bleiben erhalten (werden zu „Unsortiert“).', { title: 'Ordner löschen', danger: true }).catch(() => false)
    : (typeof confirm !== 'undefined' ? confirm('Ordner „' + (f.name || '') + '“' + extra + ' löschen? Bücher bleiben erhalten (werden zu „Unsortiert“).') : true);
  if (!ok) return;
  try {
    const before = state.folders.map(folder => folder.id);
    const assigned = state.books.filter(book => book.folderId);
    if (typeof GrimoireFolders !== 'undefined') GrimoireFolders.deleteFolder(state, id);
    else {
      state.folders = (state.folders || []).filter(x => x && x.id !== id);
      for (const b of state.books) if (b && b.folderId === id) b.folderId = null;
    }
    for (const fid of before) if (!state.folders.some(folder => folder.id === fid)) removedFolders.add(fid);
    for (const book of assigned) if (!book.folderId) book.updatedAt = Date.now();
    if (activeFolderId === id) setActiveFolderId('all');
    else {
      // Falls aktiver Ordner ein gelöschter Nachfahre war -> Alle
      const ok = (activeFolderId === 'all' || activeFolderId === 'unsorted')
        || (state.folders || []).some(x => x && x.id === activeFolderId);
      if (!ok) setActiveFolderId('all');
    }
    persistNow(); renderLibrary();
  } catch { /* ignore */ }
}
function moveFolderUI(id, newParentId, ev) {
  if (ev) { try { ev.stopPropagation(); } catch { /* ignore */ } }
  try {
    let ok = false;
    if (typeof GrimoireFolders !== 'undefined') ok = GrimoireFolders.moveFolder(state.folders || [], id, newParentId || null);
    else {
      const f = (state.folders || []).find(x => x && x.id === id);
      if (f) { f.parentId = newParentId || null; f.updatedAt = Date.now(); ok = true; }
    }
    if (!ok) { alert('Ordner kann nicht hierher verschoben werden (Zirkel-Schutz).'); return false; }
    persistNow(); renderLibrary();
    return true;
  } catch { /* ignore */ return false; }
}
function moveBookToFolder(bookId, folderId, ev) {
  if (ev) ev.stopPropagation();
  try {
    let ok = false;
    if (typeof GrimoireFolders !== 'undefined') ok = GrimoireFolders.moveBook(state.books, bookId, folderId || null, state.folders);
    else {
      const b = state.books.find(x => x.id === bookId);
      if (b) { b.folderId = folderId || null; b.updatedAt = Date.now(); ok = true; }
    }
    if (ok) { persistNow(); renderLibrary(); }
  } catch { /* ignore */ }
}
function folderDepth(id) {
  try {
    if (typeof GrimoireFolders !== 'undefined' && GrimoireFolders.getPath) {
      return Math.max(0, GrimoireFolders.getPath(state.folders || [], id).length - 1);
    }
  } catch { /* ignore */ }
  return 0;
}
function folderOptionsHtml(selectedId) {
  let ordered = (state.folders || []).slice();
  try {
    if (typeof GrimoireFolders !== 'undefined' && GrimoireFolders.sortTree) {
      ordered = GrimoireFolders.sortTree(ordered.slice());
    } else {
      ordered.sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'de'));
    }
  } catch { /* ignore */ }
  const opts = ['<option value="">Unsortiert</option>'].concat(
    ordered.map(f => {
      let depth = 0;
      try { depth = folderDepth(f.id); } catch { depth = 0; }
      const indent = depth ? new Array(depth + 1).join('— ') : '';
      return '<option value="' + esc(f.id) + '"' + (f.id === selectedId ? ' selected' : '') + '>' + esc('📁 ' + indent + (f.name || '')) + '</option>';
    })
  );
  return opts.join('');
}
function refreshFoldersFromMirror() {
  try {
    if (pullFoldersFromMirror()) { persistSoon(); renderLibrary(); return true; }
  } catch { /* ignore */ }
  return false;
}
function renameBook(v) { const b = openBook(); if (!b) return; b.title = v || 'Unbenannt'; touchBook(); persistSoon(); syncPaneChrome(activePaneIdx()); syncBookSelects(); }
// SPEC-31: book.lang bleibt beim Umbenennen erhalten; Sprachwechsel später
// im Buch-Dialog (z. B. <select>), V1 nur per GrimoireInkIndex.setBookLang().
/* ---------- Papier-Vorlagen (js/paper-templates.js, Buch-weit) ----------
 * book.paper = Template-ID (kanonisch, z. B. 'grid-a4'). Legacy-IDs
 * ('' | 'lined' | 'grid') werden beim Setzen/Laden normalisiert, rendern
 * aber auch unnormalisiert korrekt (FederwerkPaper.resolve als Fallback).
 * Maße: Template-Wechsel schreibt page.size auf template-folgende Seiten
 * (Seiten mit eigenem Bild-/PDF-Format bleiben unangetastet); Strokes
 * werden proportional umgerechnet. KEIN pro-Seite-Template-Override
 * (bewusst: ein Design pro Buch, ein Format pro Seite via page.size). */
function paperApi() {
  try { if (typeof FederwerkPaper !== 'undefined' && FederwerkPaper.normalizeId) return FederwerkPaper; } catch { /* ignore */ }
  return null;
}
function stampPageSizeForBook(p, bookPaper) {
  const P = paperApi();
  if (!P) return;
  try {
    const s = P.sizeForTemplateId(bookPaper);
    if (s) p.size = s;
    else delete p.size;
  } catch { /* Format-Stempel optional */ }
}
function setPaper(v) {
  const b = openBook(); if (!b) return;
  const P = paperApi();
  const id = P ? P.normalizeId(v) : (v || '');
  const oldDims = P ? P.dimsFor(b.paper) : { w: CANVAS_W, h: CANVAS_H };
  const newDims = P ? P.dimsFor(id) : { w: CANVAS_W, h: CANVAS_H };
  b.paper = id;
  // Maße auf template-folgende Seiten übertragen (PDF-/Bildseiten behalten
  // ihr Format); Strokes proportional mitnehmen wie bei setPageSize.
  if (P && (oldDims.w !== newDims.w || oldDims.h !== newDims.h) && Array.isArray(b.pages)) {
    try { snapshot(true); } catch { /* History optional */ }
    const targetSize = P.sizeForTemplateId(id); // null = A4-Default -> nicht persistieren
    b.pages.forEach(p => {
      if (!p) return;
      let follows = true;
      try { follows = P.followsTemplate(p, oldDims); } catch { follows = true; }
      if (!follows) return;
      let from = null;
      try { from = P.sanitizeSize(p.size); } catch { from = null; }
      from = from || { w: CANVAS_W, h: CANVAS_H };
      if (from.w === newDims.w && from.h === newDims.h) {
        if (p.size && !targetSize) { try { delete p.size; } catch { /* ignore */ } }
        else if (targetSize) { try { p.size = { w: targetSize.w, h: targetSize.h }; } catch { /* ignore */ } }
        return;
      }
      try {
        if (typeof PagesImport !== 'undefined' && PagesImport.retargetStrokes) {
          p.strokes = PagesImport.retargetStrokes(p.strokes, from, newDims) || [];
        }
      } catch { /* Inhalt bleibt, nur Format wechselt */ }
      if (targetSize) { try { p.size = { w: targetSize.w, h: targetSize.h }; } catch { /* ignore */ } }
      else { try { delete p.size; } catch { /* ignore */ } }
    });
  }
  touchBook(); persistSoon(); renderAll();
}
/* Buch-Vorlagenmaße (für __auto-Fallback und Persistenz-Entscheidung). */
function bookTemplateDims() {
  try {
    const P = paperApi();
    if (P && P.dimsFor) {
      const b = openBook();
      const d = P.dimsFor(b && b.paper);
      if (d) {
        const w = Math.round(Number(d.w)), h = Math.round(Number(d.h));
        if (isFinite(w) && isFinite(h) && w >= 200 && w <= 2400 && h >= 200 && h <= 2400) return { w, h };
      }
    }
  } catch { /* A4 unten */ }
  return { w: CANVAS_W, h: CANVAS_H };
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
  const tpl = bookTemplateDims();
  let target = null; // null = folgen (__auto)
  if (v !== '__auto' && v != null) {
    try {
      if (typeof PagesImport !== 'undefined' && PagesImport.PAGE_FORMATS && typeof v === 'string' && PagesImport.PAGE_FORMATS[v]) {
        const pr = PagesImport.PAGE_FORMATS[v];
        target = { w: pr.w, h: pr.h };
      } else if (typeof PagesImport !== 'undefined' && PagesImport.sanitizePageSize) {
        target = PagesImport.sanitizePageSize(v) || { w: CANVAS_W, h: CANVAS_H };
      }
    } catch { target = { w: CANVAS_W, h: CANVAS_H }; }
    if (!target) target = { w: CANVAS_W, h: CANVAS_H };
  }
  const from = pageDimsOf(p, b.paper);
  const to = target || tpl;
  if (from.w === to.w && from.h === to.h) {
    // Maße stimmen schon: ggf. auf Folgen normalisieren (Ballast löschen)
    if (!target) {
      if (p.size) { snapshot(true); delete p.size; touchBook(); persistSoon(); renderAll(); }
      else syncPaneChrome(activePaneIdx());
    } else if (target.w === tpl.w && target.h === tpl.h) {
      if (p.size) { snapshot(true); delete p.size; touchBook(); persistSoon(); renderAll(); }
      else syncPaneChrome(activePaneIdx());
    } else {
      if (!p.size || p.size.w !== target.w || p.size.h !== target.h) {
        snapshot(true); p.size = { w: target.w, h: target.h }; touchBook(); persistSoon(); renderAll();
      } else syncPaneChrome(activePaneIdx());
    }
    return;
  }
  snapshot(true);
  try {
    if (typeof PagesImport !== 'undefined' && PagesImport.retargetStrokes) {
      p.strokes = PagesImport.retargetStrokes(p.strokes, from, to) || [];
    }
  } catch { /* Inhalt bleibt, nur Format wechselt */ }
  if (!target || (target.w === tpl.w && target.h === tpl.h)) delete p.size;
  else p.size = { w: target.w, h: target.h };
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
  parkActiveUI();
  if (splitApi()) splitApi().setActive(split, next);
  else split.active = next;
  drawing = null; eraseTrail = null;
  try { if (typeof stopLaser === 'function') stopLaser(); } catch { /* ignore */ }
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
  const api = splitApi();
  if (!splitEnabled()) {
    // Zweites Dokument: anderes Buch als Pane 0, sonst aktuelles dupliziert
    const other = state.books.find(b => b.id !== paneBookId(0)) || paneBook(0);
    const bid = other ? other.id : null;
    const bObj = other || null;
    const pid = bObj ? (bObj.pages[0] && bObj.pages[0].id) : null;
    if (api) api.enableSplit(split, bid, pid);
    else { split.enabled = true; split.panes[1] = { bookId: bid, pageId: pid }; }
    if (paneUI[1]) { paneUI[1].undo = []; paneUI[1].redo = []; paneUI[1].selBox = null; paneUI[1].selImg = null; }
    syncSplitToState(); applySplitLayout(); renderAll(); persistSoon();
    setActivePane(1, true);
  } else {
    closeSplit(ev);
  }
}
function closeSplit(ev) {
  if (ev) { try { ev.stopPropagation(); } catch { /* ignore */ } }
  const api = splitApi();
  parkActiveUI();
  // Offenen Pane behalten: wer aktiv ist, überlebt
  const keep = activePaneIdx();
  if (api) api.disableSplit(split, keep);
  else { split.enabled = false; split.active = 0; }
  // Falls Pane 1 aktiv war, dessen Doku nach Pane 0 übernehmen (disableSplit tut das)
  if (keep === 0 && split.panes && split.panes[0]) { state.openBookId = split.panes[0].bookId; state.openPageId = split.panes[0].pageId; }
  else if (split.panes && split.panes[0]) { state.openBookId = split.panes[0].bookId; state.openPageId = split.panes[0].pageId; }
  if (keep === 1 && paneUI[1]) { paneUI[0] = { undo: paneUI[1].undo || [], redo: paneUI[1].redo || [], selBox: paneUI[1].selBox || null, selImg: paneUI[1].selImg || null }; }
  unparkActiveUI();
  // Nach dem Zusammenführen liegt alles in Pane 0
  if (split.active !== 0) { split.active = 0; unparkActiveUI(); }
  drawing = null; eraseTrail = null;
  syncSplitToState(); applySplitLayout(); syncToolbar(); renderAll(); persistSoon();
}
function swapSplitPanes(ev) {
  if (ev) { try { ev.stopPropagation(); } catch { /* ignore */ } }
  if (!splitEnabled()) return;
  parkActiveUI();
  const api = splitApi();
  if (api) api.swapPanes(split);
  else { const t = split.panes[0]; split.panes[0] = split.panes[1]; split.panes[1] = t; split.active = split.active === 1 ? 0 : 1; }
  { const t = paneUI[0]; paneUI[0] = paneUI[1]; paneUI[1] = t; } // Undo-Verlauf wandert mit dem Dokument
  if (split.panes[0]) { state.openBookId = split.panes[0].bookId; state.openPageId = split.panes[0].pageId; }
  unparkActiveUI();
  syncSplitToState(); renderAll(); persistSoon();
}
function setSplitRatio(r) {
  const api = splitApi();
  const v = api ? api.setRatio(split, Number(r)) : Math.min(0.8, Math.max(0.2, Number(r) || 0.5));
  split.ratio = v;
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
    // Optionen aus dem Vorlagen-Katalog nachziehen (Single Source of Truth:
    // js/paper-templates.js; statische <optgroup>s in index.html als Fallback)
    try {
      const P = paperApi();
      if (P && P.groups && (!ps.dataset.paperBuilt || ps.options.length < P.TEMPLATES.length)) {
        ps.innerHTML = P.groups().map(g =>
          '<optgroup label="' + esc(g.label) + '">' + g.items.map(o =>
            '<option value="' + esc(o.id) + '">' + esc(o.name) + '</option>').join('') + '</optgroup>'
        ).join('');
        ps.dataset.paperBuilt = '1';
      }
    } catch { /* statische Optionen bleiben */ }
    let cur = (b && b.paper) || '';
    try { const P = paperApi(); if (P) cur = P.normalizeId(cur); } catch { /* Rohwert */ }
    ps.value = cur;
  }
  // Seitenformat-Select: eigenes Format (Preset/Custom) oder Buchvorlage (auto).
  // Ohne eigenes size folgt die Seite der Vorlage -> '__auto' zeigen.
  const fs = $(i === 1 ? 'pageFormatB' : 'pageFormat');
  if (fs && document.activeElement !== fs) {
    try {
      const p = panePage(i);
      let own = null;
      try {
        if (typeof PagesImport !== 'undefined' && PagesImport.sanitizePageSize) own = PagesImport.sanitizePageSize(p && p.size);
        else if (p && p.size) own = { w: Math.round(Number(p.size.w)), h: Math.round(Number(p.size.h)) };
      } catch { own = null; }
      let customOpt = fs.querySelector('option[data-custom="1"]');
      if (!own) {
        if (customOpt) customOpt.remove();
        fs.value = '__auto';
      } else {
        const m = (typeof PagesImport !== 'undefined' && PagesImport.matchPageFormat)
          ? PagesImport.matchPageFormat(own) : null;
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
function folderPathTitle(id) {
  try {
    if (typeof GrimoireFolders !== 'undefined' && GrimoireFolders.folderPathName) {
      return GrimoireFolders.folderPathName(state.folders || [], id);
    }
  } catch { /* ignore */ }
  const f = (state.folders || []).find(x => x && x.id === id);
  return f ? f.name : '';
}
function chipLabel(id) {
  try {
    if (typeof GrimoireFolders !== 'undefined' && GrimoireFolders.folderPathName) {
      const p = GrimoireFolders.folderPathName(state.folders || [], id);
      return p.length > 28 ? '…' + p.slice(-27) : p;
    }
  } catch { /* ignore */ }
  const f = (state.folders || []).find(x => x && x.id === id);
  return (f && f.name) || 'Ordner';
}
function renderBreadcrumb(title, folders) {
  let label = 'Alle Bücher';
  if (activeFolderId === 'unsorted') label = 'Unsortiert';
  else if (activeFolderId !== 'all') {
    let path = [];
    try {
      if (typeof GrimoireFolders !== 'undefined' && GrimoireFolders.getPath) {
        path = GrimoireFolders.getPath(folders, activeFolderId);
      } else {
        const f = folders.find(x => x.id === activeFolderId);
        if (f) path = [f];
      }
    } catch { path = []; }
    if (!path.length) {
      title.textContent = 'Alle Bücher';
      return;
    }
    title.innerHTML = '';
    const mkBtn = (id, text, cls) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'crumb' + (cls ? ' ' + cls : '');
      b.textContent = text;
      b.setAttribute('onclick', "setActiveFolder('" + id + "',event)");
      return b;
    };
    title.appendChild(mkBtn('all', 'Alle', ''));
    path.forEach((f, i) => {
      const sep = document.createElement('span');
      sep.className = 'crumb-sep';
      sep.textContent = ' / ';
      sep.setAttribute('aria-hidden', 'true');
      title.appendChild(sep);
      const last = i === path.length - 1;
      title.appendChild(mkBtn(f.id, (last ? '📁 ' : '') + (f.name || 'Ordner'), last ? 'crumb--current' : ''));
    });
    return;
  }
  title.textContent = label;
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
  const useIndex = (typeof GrimoireInkIndex !== 'undefined' && GrimoireInkIndex.searchBooks);
  const useQuery = (typeof GrimoireSearch !== 'undefined' && GrimoireSearch.parseQuery && GrimoireSearch.rankBooks);
  const searched = !!rawQ.trim();
  // SPEC-07 light: Query-Sprache (OR/-/""/file:/path:/tag:/task-todo:/task-done:)
  // filtert + rankt; Badge/Snippet-Anzeige weiter via InkIndex. Reine
  // Text-Einfachqueries laufen weiter über den Index (unverändert).
  // Syntaxfehler -> Index-/Fallback-Ergebnis, kein Crash.
  let parsed = null, queryLang = false;
  try {
    if (searched && useQuery) {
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
        if (useIndex && GrimoireInkIndex.matchBook) {
          const t = parsed.terms.find(x => !x.negated && x.field === 'text' && x.value);
          const mm = GrimoireInkIndex.matchBook(r.book, t ? t.value : '');
          if (mm && mm.kind && mm.kind !== 'none') { kind = mm.kind; snippet = mm.snippet || ''; }
        }
      } catch { /* Anzeige-Only: Badge bleibt aus */ }
      return { book: r.book, match: kind, snippet };
    });
  } else if (useIndex) {
    try { matches = GrimoireInkIndex.searchBooks(scoped, rawQ); }
    catch { matches = scoped.map(b => ({ book: b, match: 'none', snippet: '' })); }
  } else {
    // Fallback ohne Index-Modul (altes Verhalten: Titel + getippter Text).
    matches = scoped.filter(b => {
      if (!q) return true;
      if ((b.title || '').toLowerCase().includes(q)) return true;
      return (b.pages || []).some(p => (p.texts || []).some(t => stripHtml(t.html).toLowerCase().includes(q)));
    }).map(b => ({ book: b, match: 'none', snippet: '' }));
  }
  const hintHtml = '';
  // SPEC-07 light: Treffer-Zähler bei aktiver Query (klein, im Grid-Header).
  const counterHtml = searched
    ? '<div style="font-size:12px;opacity:.75;margin-bottom:8px">' + matches.length + ' Treffer für &bdquo;' + esc(rawQ.trim().slice(0, 80)) + '&ldquo;</div>'
    : '';
  // Hinweise sind keine Karten: als eigener Block ueber dem Grid-Raster, sonst
  // belegt der Text die erste Rasterzelle und die erste Buchkarte rutscht
  // in die zweite Spalte.
  const hintsHtml = (hintHtml || counterHtml)
    ? '<div class="library-hints">' + hintHtml + counterHtml + '</div>'
    : '';
  let childFolders = [];
  if (!searched && !conflictsOnly && libraryMode !== 'files' && activeFolderId !== 'unsorted') {
    try {
      childFolders = (typeof GrimoireFolders !== 'undefined' && GrimoireFolders.childrenOf)
        ? GrimoireFolders.childrenOf(state.folders || [], activeFolderId === 'all' ? null : activeFolderId)
        : [];
    } catch { childFolders = []; }
  }
  // Ordner-Zähler für Explorer-Karten.
  let counts = { all: (state.books || []).length, unsorted: 0, byId: {} };
  try {
    if (typeof GrimoireFolders !== 'undefined' && GrimoireFolders.countSubtree) {
      counts = GrimoireFolders.countSubtree(state.books || [], state.folders || []);
    } else if (typeof GrimoireFolders !== 'undefined' && GrimoireFolders.countByFolder) {
      counts = GrimoireFolders.countByFolder(state.books || []);
    }
  } catch { /* Fallback-Zähler oben bleibt */ }
  const folderCards = childFolders.map(f => {
    const n = (counts.byId && counts.byId[f.id]) || 0;
    return '<button type="button" class="explorer-folder-card" style="--folder-tint:' + folderTint(f.id) + '" ondblclick="openFolderFromLibrary(\'' + jsArg(f.id) + '\',event)" onclick="setActiveFolder(\'' + jsArg(f.id) + '\',event)" title="Ordner öffnen">'
      + '<span class="explorer-folder-icon" aria-hidden="true"><svg class="ico" aria-hidden="true"><use href="#i-folder"/></svg></span>'
      + '<span class="explorer-folder-name">' + esc(f.name || 'Ordner') + '</span>'
      + '<span class="explorer-folder-count">' + n + ' Dokument' + (n === 1 ? '' : 'e') + '</span>'
      + '</button>';
  }).join('');
  if (!searched && !conflictsOnly && activeFolderId === 'all' && libraryMode !== 'files') matches = [];
  if (!matches.length) {
    if (folderCards) {
      grid.innerHTML = hintsHtml + '<div class="explorer-section-label">Ordner</div><div class="explorer-folder-grid">' + folderCards + '</div>'
        + '<div class="explorer-empty">' + (searched ? 'Keine Treffer.' : (activeFolderId === 'all' ? 'Keine Dokumente vorhanden.' : 'Dieser Ordner ist leer.')) + '</div>';
      renderDashboardRecent();
      return;
    }
    grid.innerHTML = hintsHtml + libraryEmptyState(searched, conflictsOnly, activeFolderId !== 'all');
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
      const OD = (typeof FederwerkOfficeDoc !== 'undefined') ? FederwerkOfficeDoc : null;
      const text = OD ? OD.plainText(b) : '';
      const st = OD ? OD.stats(b) : { words: 0, unit: '' };
      preview = text ? esc(text.slice(0, 120)) : 'Leeres Dokument – tippen zum Schreiben.';
      metaLine = st.words + ' Wörter · ' + st.unit + ' · ' + new Date(b.updatedAt).toLocaleDateString('de-DE');
      typeBadge = '<span class="fw-office-badge" title="Office-Dokument (SPEC-40)">' + esc(OD ? OD.kindLabel(b.office.kind) : 'Office') + '</span>';
    } else if (drawingDoc) {
      preview = 'Excalidraw-Zeichnung – tippen zum Bearbeiten.';
      metaLine = new Date(b.updatedAt).toLocaleDateString('de-DE');
      typeBadge = '<span class="fw-office-badge">Excalidraw</span>';
    } else if (deck) {
      let stats = null;
      try {
        if (typeof FederwerkFlashcards !== 'undefined' && FederwerkFlashcards.deckStats) stats = FederwerkFlashcards.deckStats(b, Date.now());
      } catch { stats = null; }
      const n = Array.isArray(b.cards) ? b.cards.length : 0;
      const due = stats ? stats.due : 0;
      const learned = stats ? stats.learned : 0;
      const mature = (stats && stats.maturity) ? (stats.maturity.mature || 0) : 0;
      const young = (stats && stats.maturity) ? (stats.maturity.young || 0) : 0;
      const learning = (stats && stats.maturity) ? (stats.maturity.learning || 0) : 0;
      const fresh = (stats && stats.maturity) ? (stats.maturity.new || 0) : n;
      const progressTotal = Math.max(1, mature + young + learning + fresh);
      const donePct = Math.round(((mature + young) / progressTotal) * 100);
      let first = '';
      try {
        const c0 = (b.cards || [])[0];
        if (c0) {
          const FC = (typeof FederwerkFlashcards !== 'undefined') ? FederwerkFlashcards : null;
          first = FC ? FC.stripTags(c0.front).slice(0, 120) : String(c0.front || '').slice(0, 120);
        }
      } catch { first = ''; }
      preview = first ? esc(first) : (n ? 'Tippen zum Lernen.' : 'Noch keine Karten – tippen zum Anlegen.');
      metaLine = n + ' Karte(n) · ' + due + ' fällig · ' + learned + ' gelernt · ' + new Date(b.updatedAt).toLocaleDateString('de-DE');
      typeBadge = '<span style="display:inline-block;font-size:11px;border:1px solid currentColor;border-radius:999px;padding:0 8px;margin-left:8px;opacity:.9" title="Karteikarten-Deck mit SM-2-Lernsystem">Deck</span>';
      deckProgress = n ? '<div class="deck-progress" title="Reif ' + mature + ' · Jung ' + young + ' · Lernend ' + learning + ' · Neu ' + fresh + '">'
        + '<i class="deck-bar-mature" style="width:' + Math.round((mature / progressTotal) * 100) + '%"></i>'
        + '<i class="deck-bar-young" style="width:' + Math.round((young / progressTotal) * 100) + '%"></i>'
        + '<i class="deck-bar-learning" style="width:' + Math.round((learning / progressTotal) * 100) + '%"></i>'
        + '<i class="deck-bar-new" style="width:' + Math.round((fresh / progressTotal) * 100) + '%"></i>'
        + '</div><div class="deck-progress-label">' + donePct + ' % gefestigt · '
        + (stats && stats.streak ? stats.streak + ' Tage' : 'noch kein Streak') + '</div>' : '';
      deckActions = '<button class="mini-button" onclick="openDeckLearn(\'' + b.id + '\',event)" title="Lernmodus starten (fällige Karten)">Lernen' + (due ? ' (' + due + ')' : '') + '</button>'
        + '<button class="mini-button" onclick="openDeckView(\'' + b.id + '\',event)" title="Karten verwalten">Karten</button>'
        + '<button class="mini-button" onclick="openDeckStats(\'' + b.id + '\',event)" title="Auswertungen und Lernfortschritt">Auswertung</button>';
    } else {
      const pages = b.pages || [];
      const count = pages.length;
      const ink = pages.find(page => page.strokes?.length);
      const text = pages.find(page => page.texts?.length)?.texts[0];
      const hue = [154, 216, 26, 272, 347][Array.from(String(b.id)).reduce((n,c) => n+c.charCodeAt(0),0) % 5];
      metaLine = count + (count === 1 ? ' Seite' : ' Seiten') + ' · ' + new Date(b.updatedAt).toLocaleDateString('de-DE');
      const paper = ink ? '<canvas data-card-index="' + cardIndex + '"></canvas>'
        : text ? '<span>' + esc(stripHtml(text.html).slice(0,160)) + '</span>'
        : '<svg class="ico"><use href="#i-pages"/></svg>';
      preview = '<div class="book-art" aria-hidden="true" style="--hue:' + hue + '"><div class="book-sheet">' + paper + '</div></div>';
    }
    const needles = (queryLang
      ? parsed.terms.filter(t => !t.negated && t.field === 'text' && t.value).map(t => t.value)
      : [rawQ.trim()]).filter(Boolean).map(v => v.toLowerCase());
    const hit = needles.length && match && match !== 'title' && match !== 'none' && useIndex && !deck && !office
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
    return '<div class="notebook-cover' + (deck || office || drawingDoc ? '' : ' ink-card') + '" onclick="openBookView(\'' + jsArg(b.id) + '\'' + pageArg + ')">'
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
      + '<label onclick="event.stopPropagation()">Verschieben<select onchange="moveBookToFolder(\'' + jsArg(b.id) + '\',this.value,event)">' + folderOptionsHtml(b.folderId) + '</select></label>'
      + (deck || office || drawingDoc ? deckActions : '<button class="mini-button" onclick="openBookInSplit(\'' + jsArg(b.id) + '\',event)" title="Als zweites Dokument daneben öffnen (Split-Screen, ein Fenster)">Split</button>')
      + '<button class="mini-button" onclick="exportBookJSON(\'' + jsArg(b.id) + '\',event)">Export</button>'
      + (deck || office || drawingDoc ? '' : '<button class="mini-button" onclick="exportGoodNotes(\'' + jsArg(b.id) + '\',event)" aria-label="Buch als GoodNotes-Datei exportieren">GoodNotes</button>')
      + '<button class="mini-button" onclick="duplicateBook(\'' + jsArg(b.id) + '\',event)">Duplizieren</button>'
      + '<button class="mini-button" onclick="deleteBook(\'' + jsArg(b.id) + '\',event)">Löschen</button>'
      + '</div>'
      + '</div>'
      + '</div></div>';
  }).join('');
  for (const canvas of grid.querySelectorAll('canvas[data-card-index]')) {
    const book = matches[Number(canvas.dataset.cardIndex)].book;
    const page = book.pages.find(p => p.strokes?.length);
    if (page) paintThumbCanvas(canvas, page, book);
  }
  renderDashboardRecent();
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
      button.onclick = () => { $('librarySearch').value = ''; libraryMode = 'folders'; setActiveFolder(item.id); };
      if (trail.childNodes.length) trail.append(' / ');
      trail.append(button);
    }
  }
  $('folderRename').hidden = $('folderDelete').hidden = !folder;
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
    button.textContent = row.area ? row.title : books.get(row.id).title || 'Ohne Titel';
    const detail = document.createElement('small');
    detail.textContent = row.label + ' · ' + displayDate(row.at);
    button.append(detail);
    button.onclick = () => row.area ? FederwerkIserv.visit(row) : openBookView(row.id);
    target.append(button);
  }
  if (!entries.length) target.textContent = 'Noch keine Aktivität.';
  for (const row of opened.slice(0,4)) {
    const book = books.get(row.id);
    const card = document.createElement('button');
    card.className = 'dash-recent-card';
    const preview = book.office?.blocks?.[0]?.html || book.pages?.[0]?.texts?.[0]?.html || '';
    const icon = isFlashDeck(book) ? 'i-copy' : isOfficeDoc(book) ? 'i-outline-file' : 'i-solid-pen';
    card.innerHTML = '<div class="dash-document-preview"><svg class="ico"><use href="#'+icon+'"/></svg><span>'+esc(stripHtml(preview).slice(0,80))+'</span></div><b>'+esc(book.title || 'Ohne Titel')+'</b><small>'+displayDate(row.at)+'</small>';
    card.onclick = () => openBookView(row.id);
    recent.append(card);
  }
  if (!opened.length) {
    if (!state.books.length) recent.innerHTML = libraryEmptyState(false, false, false);
    else recent.textContent = 'Hier erscheinen die Dokumente, die du auf diesem Gerät öffnest.';
  }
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
  menu.hidden = !open;
  if (btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false');
}
document.addEventListener('click', (e) => {
  const t = e.target;
  if (t && t.closest && t.closest('.notebook-menu-btn')) return;
  const menus = document.querySelectorAll('.notebook-menu');
  for (let i = 0; i < menus.length; i++) {
    if (!menus[i].hidden && !(t && menus[i].contains(t))) menus[i].hidden = true;
  }
});

/* ---------- Seiten (pane-bewusst: aktiver Pane) ---------- */
function activePageId() { return panePageId(activePaneIdx()) || state.openPageId; }
function setActivePageId(pid) {
  const i = activePaneIdx();
  const api = splitApi();
  const bid = paneBookId(i);
  if (api) api.setPaneDoc(split, i, bid, pid);
  else split.panes[i] = { bookId: bid, pageId: pid };
  if (i === 0) state.openPageId = pid;
  syncSplitToState();
  // Praesentationsmodus (SPEC-38): die Hauptansicht steuert die Show. Wer hier
  // blättert, blättert auch auf dem zweiten Schirm – ohne dass sich die
  // Haupt-UI im geringsten veraendert.
  try { if (typeof window !== 'undefined' && window.FederwerkPresent) window.FederwerkPresent.onPage(pid); } catch { /* Praesentation optional */ }
}
function historyState(allPages = false, pageId) {
  const b = openBook(); if (!b) return null;
  const pid = pageId || activePageId();
  if (allPages) return JSON.stringify({ bookId: b.id, pageId: pid, pages: b.pages });
  const p = b.pages.find(p => p.id === pid); if (!p) return null;
  return JSON.stringify({ bookId: b.id, pageId: p.id, page: p });
}
/* Undo-Budget. Bisher nur 60 Eintraege – das begrenzt die Tiefe, aber nicht
 * den Speicher: eine vollgeschriebene Seite serialisiert in die Groessenordnung
 * Megabyte, und snapshot() feuert bei jedem pointerdown eines Strichs. 60
 * davon im Speicher zu halten ist der eigentliche Kostentreiber. Deshalb
 * zusaetzlich ein Byte-Budget, das den aeltesten Eintrag zuerst fallen laesst.
 * Mindestens ein Eintrag bleibt immer stehen, damit Undo symmetrisch bleibt. */
const UNDO_MAX_ENTRIES = 60;
const UNDO_MAX_BYTES = 48 * 1024 * 1024;
function trimHistory(stack) {
  if (!Array.isArray(stack)) return stack;
  while (stack.length > UNDO_MAX_ENTRIES) stack.shift();
  let bytes = 0;
  for (let i = 0; i < stack.length; i++) bytes += (stack[i] && stack[i].length) || 0;
  while (stack.length > 1 && bytes > UNDO_MAX_BYTES) {
    bytes -= (stack[0] && stack[0].length) || 0;
    stack.shift();
  }
  return stack;
}
function snapshot(allPages = false) {
  const entry = historyState(allPages); if (!entry) return;
  undoStack.push(entry);
  trimHistory(undoStack);
  redoStack = [];
  window.refreshInkEditor?.();
}
function restore(json) {
  const b = openBook(); if (!b) return;
  const s = JSON.parse(json);
  if (s.bookId !== b.id) return;
  // Strokes aendern sich hier ohne den Seitenstempel -> Rail neu aufbauen.
  invalidateRail();
  if (s.pages) {
    b.pages = s.pages;
    if (!b.pages.some(p => p.id === s.pageId)) s.pageId = (b.pages[0] && b.pages[0].id) || null;
  } else {
    const idx = b.pages.findIndex(p => p.id === s.pageId);
    if (idx === -1) return;
    b.pages[idx] = s.page;
  }
  if (s.pageId) setActivePageId(s.pageId);
  selectedBox = null; selectedImg = null;
  selectedStrokeIds = []; selectedStrokePageId = null;
  try { clearOverlayFor(0); clearOverlayFor(1); } catch { /* optional */ }
  touchBook(); persistSoon(); renderAll();
}
function moveHistory(from, to) {
  if (!from.length) return;
  const entry = from[from.length - 1], s = JSON.parse(entry);
  const b = openBook(); if (!b || b.id !== s.bookId) return;
  // Die Gegen-Aufzeichnung traegt die Seiten-ID, die VOR dem Rueckgang aktiv
  // war – historyState() liest sie selbst. Damit holt ein Undo die Seite aus
  // der Historie und ein Redo die davor: Seitenwechsel sind Teil des Zustands,
  // den die Historie aufzeichnet (u.a. abgesichert in tests/app-history.test.js).
  const inverse = historyState(!!s.pages); if (!inverse) return;
  to.push(inverse);
  trimHistory(to); // auch die Gegen-Aufzeichnung budgetieren
  from.pop();
  restore(entry);
  window.refreshInkEditor?.();
}
function undo() { moveHistory(undoStack, redoStack); }
function redo() { moveHistory(redoStack, undoStack); }
/* Expliziter Seitenwechsel (Rail, Tastatur, Vorlagen-Button, Import). Die
 * Undo-Historie bleibt bewusst erhalten: sie ist dokumentweit, und restore()
 * springt ueber die gespeicherte Seiten-ID ohnehin auf die richtige Seite
 * zurueck. Sie zu leeren wuerde im Continuous-Scroll-Modus jeden Undo nach
 * dem Scrollen unmoeglich machen. */
function setPanePageAndRender(i, pid) {
  try { if (typeof stopLaser === 'function') stopLaser(); } catch { /* ignore */ }
  activatePanePage(i, pid, { keepUndo: true });
  persistSoon(); renderAll();
  // renderAll rueckt nur, wenn noetig; der weiche Lauf laesst den Weg durch
  // die Seiten beim Rail-Klick sichtbar.
  if (i === 0 || splitEnabled()) { try { scrollPaneToPage(i, pid, true); } catch { /* ignore */ } }
}
function addPage() {
  const b = openBook(); if (!b) return;
  snapshot(true);
  const p = newPage();
  stampPageSizeForBook(p, b.paper); // neue Seite erbt das Buch-Format
  const idx = b.pages.findIndex(x => x.id === activePageId());
  b.pages.splice(idx + 1, 0, p);
  setActivePageId(p.id);
  touchBook(); persistSoon(); renderAll();
}
function duplicatePage() {
  const b = openBook(); const p = currentPage(); if (!b || !p) return;
  snapshot(true);
  const copy = JSON.parse(JSON.stringify(p)); copy.id = uid();
  const idx = b.pages.findIndex(x => x.id === p.id);
  b.pages.splice(idx + 1, 0, copy);
  setActivePageId(copy.id);
  touchBook(); persistSoon(); renderAll();
}
/* Vorlage duplizieren: gleiche Struktur (Hintergrund), aber OHNE Handschrift
 * (strokes inkl. Marker), OHNE Textfelder (texts) und OHNE Bild-Overlays –
 * also eine saubere, leere Seite mit demselben Papier/Hintergrund.
 * Button hängt am Ende des Rails nach der letzten Seite. */
function duplicatePageAsTemplate() {
  const b = openBook(); const p = currentPage(); if (!b || !p) return;
  snapshot(true);
  let tpl;
  try {
    if (typeof PagesImport !== 'undefined' && PagesImport.buildTemplatePage) {
      tpl = PagesImport.buildTemplatePage(p);
      tpl.id = uid();
    } else {
      tpl = newPage(); tpl.bg = (typeof p.bg === 'string') ? p.bg : null;
    }
  } catch { tpl = newPage(); tpl.bg = (typeof p.bg === 'string') ? p.bg : null; }
  const idx = b.pages.findIndex(x => x.id === p.id);
  b.pages.splice(idx + 1, 0, tpl);
  setActivePageId(tpl.id);
  touchBook(); persistSoon(); renderAll();
}
function duplicatePageTemplateInPane(i, ev) { return withPane(i, duplicatePageAsTemplate, ev); }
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
  let wanted = null;
  try {
    if (typeof PagesImport !== 'undefined' && PagesImport.parsePageRange) {
      wanted = (pageRangeStr == null || String(pageRangeStr).trim() === '')
        ? null : PagesImport.parsePageRange(pageRangeStr, total);
      if (wanted && !wanted.length) return [];
    }
  } catch { wanted = null; }
  let clones = [];
  try {
    if (typeof PagesImport !== 'undefined' && PagesImport.clonePagesForImport) {
      clones = PagesImport.clonePagesForImport(src.pages, wanted);
    } else {
      clones = (src.pages || []).map(p => {
        const c = JSON.parse(JSON.stringify(p)); c.id = uid();
        (c.texts || []).forEach(t => { t.id = uid(); });
        (c.images || []).forEach(im => { im.id = uid(); });
        return c;
      });
    }
  } catch { return []; }
  if (!clones.length) return [];
  setActivePane(ti, true);
  snapshot(true);
  const b = openBook(); if (!b) return [];
  const at = b.pages.findIndex(x => x.id === activePageId());
  b.pages.splice(at + 1, 0, ...clones);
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
  const useDlg = (typeof FederwerkDialog !== 'undefined' && FederwerkDialog.prompt);
  let choice = null;
  try {
    choice = useDlg
      ? await FederwerkDialog.prompt('Aus welchem Dokument importieren? (Nummer eingeben)\nZiel: ' + (target.title || '') + '\n\n' + names, '1', { title: 'Dokument-Import', maxLength: 8 }).catch(() => null)
      : prompt('Aus welchem Dokument importieren? (Nummer eingeben)\nZiel: ' + (target.title || '') + '\n\n' + names, '1');
  } catch { return; }
  if (choice == null) return;
  const n = Math.floor(Number(String(choice).trim()));
  if (!isFinite(n) || n < 1 || n > others.length) return;
  const src = others[n - 1];
  let range = '';
  try {
    if (useDlg) {
      const ans = await FederwerkDialog.prompt('Seitenbereich aus „' + (src.title || '') + '“ (z. B. 1-3,5 – leer = alle ' + (src.pages || []).length + ' Seiten):', '', { title: 'Seitenbereich' }).catch(() => null);
      if (ans === null) return;
      range = ans || '';
    } else {
      const ans = prompt('Seitenbereich aus „' + (src.title || '') + '“ (z. B. 1-3,5 – leer = alle ' + (src.pages || []).length + ' Seiten):', '');
      if (ans === null) return;
      range = ans || '';
    }
  } catch { range = ''; }
  const ids = importPagesFromBook(src.id, range, ti);
  if (!ids.length) alert('Nichts importiert (Bereich prüfen).');
  else setSaveStatus('💾 gespeichert (' + ids.length + ' Seite(n) aus „' + (src.title || '') + '“ importiert)');
}
async function deletePage() {
  const b = openBook(); if (!b || b.pages.length <= 1) { alert('Die letzte Seite kann nicht gelöscht werden.'); return; }
  const ok = (typeof FederwerkDialog !== 'undefined' && FederwerkDialog.confirm)
    ? await FederwerkDialog.confirm('Seite löschen?', { title: 'Seite löschen', danger: true }).catch(() => false)
    : (typeof confirm !== 'undefined' ? confirm('Seite löschen?') : true);
  if (!ok) return;
  snapshot(true);
  const idx = b.pages.findIndex(x => x.id === activePageId());
  b.pages.splice(idx, 1);
  setActivePageId(b.pages[Math.max(0, idx - 1)].id);
  touchBook(); persistSoon(); renderAll();
}
async function clearPage() {
  const p = currentPage(); if (!p) return;
  const ok = (typeof FederwerkDialog !== 'undefined' && FederwerkDialog.confirm)
    ? await FederwerkDialog.confirm('Seite wirklich leeren?', { title: 'Seite leeren', danger: true }).catch(() => false)
    : (typeof confirm !== 'undefined' ? confirm('Seite wirklich leeren?') : true);
  if (!ok) return;
  snapshot();
  p.strokes = []; p.texts = []; p.images = [];
  touchBook(); persistSoon(); renderAll();
}
function gotoPage(id) { setPanePageAndRender(activePaneIdx(), id); }
// Pane-Wrapper für die pro-Pane Buttons (aktivieren erst den Pane, dann Aktion)
function withPane(i, fn, ev) {
  if (ev) { try { ev.stopPropagation(); } catch { /* ignore */ } }
  if (i === 1 || i === 0) setActivePane(i, true);
  return fn();
}
function addPageInPane(i, ev) { return withPane(i, addPage, ev); }
function duplicatePageInPane(i, ev) { return withPane(i, duplicatePage, ev); }
function deletePageInPane(i, ev) { return withPane(i, deletePage, ev); }
function clearPageInPane(i, ev) { return withPane(i, clearPage, ev); }
function gotoPageInPane(id, i) { setActivePane(i === 1 ? 1 : 0, true); gotoPage(id); }
function exportPagePNGInPane(i, ev) { if (ev) { try { ev.stopPropagation(); } catch { /* ignore */ } } setActivePane(i === 1 ? 1 : 0, true); exportPagePNG(); }
function clearPageBgInPane(i, ev) { if (ev) { try { ev.stopPropagation(); } catch { /* ignore */ } } setActivePane(i === 1 ? 1 : 0, true); clearPageBg(); }
function renameBookInPane(v, i) { setActivePane(i === 1 ? 1 : 0, true); renameBook(v); }
function setPaperInPane(v, i) { setActivePane(i === 1 ? 1 : 0, true); setPaper(v); }
function setPageSizeInPane(v, i) { setActivePane(i === 1 ? 1 : 0, true); setPageSize(v); }

/* ---------- Toolbar ---------- */
function setTool(t) {
  tool = t; selectedBox = null; selectedImg = null;
  try { if (typeof stopLaser === 'function') stopLaser(); } catch { /* ignore */ }
  parkActiveUI();
  syncToolbar(); renderTextLayer(); renderImgLayer();
  const names = { pen: '✒ Stift', marker: '🖍 Marker', eraser: '⌫ Radierer', text: 'T Text', move: '✥ Auswahl', laser: '🔦 Laser' };
  const st0 = $('statusTool'), st1 = $('statusToolB');
  if (st0) st0.textContent = names[t] || t;
  if (st1) st1.textContent = names[t] || t;
  // Cursor + Touch-Aktion fuer ALLE gemounteten Seiten setzen, nicht nur fuer
  // #stage: im Continuous-Scroll-Modus sind Nachbarseiten sichtbar.
  try { if (typeof applyStageTouchAction === 'function') applyStageTouchAction(); } catch { /* ignore */ }
  const s0 = $('stage'), s1 = $('stageB');
  if (s0) s0.style.cursor = stageCursorFor(t);
  if (s1) s1.style.cursor = stageCursorFor(t);
}
function setColor(v) { penColor = v; window.refreshInkEditor?.(); }
function setSize(v) { penSize = +v; $('sizeLabel').textContent = v + 'px'; }
function syncToolbar() {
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
    // Das Label steckt in einem Span (Icon-only-Dock); auf dem iPad hat
    // js/ipad.js den Text in .ipad-lbl umgehaengt – beide Faelle bedienen.
    const lbl = fd.querySelector('.btn-label') || fd.querySelector('.ipad-lbl');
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
  const st0 = $('statusTool');
  if (st0) {
    const names = { pen: 'Stift', marker: 'Marker', eraser: 'Radierer', text: 'Text', move: 'Auswahl', laser: 'Laser' };
    st0.textContent = (names[tool] || tool) + (inputPrefs.fingerDraw ? ' · Finger schreiben' : ' · Finger scrollen');
  }
}
function openTextEditorForSelected() {
  if (selectedBox) { editorPaneIdx = activePaneIdx(); openTextEditorForBox(selectedBox, 'Textbox'); }
  else alert('Erst eine Textbox anklicken (Tool „T Text“ oder „✥ Auswahl“).');
}

/* ---------- Canvas (pane-bewusst, Suffix '' / 'B') ---------- */
function canvas(idx) { return $(eid('drawCanvas', idx)); }
function overlayEl(idx) { return $(eid('overlayCanvas', idx)); }
function fitCanvasIn(st, d) {
  const c = stagePartOf(st, 'drawCanvas'), o = stagePartOf(st, 'overlayCanvas');
  if (!c || !o) return;
  // Backing folgt dem Seitenformat (gedeckelt, damit große Formate
  // nicht den Speicher sprengen); Koordinaten bleiben Seiten-Einheiten.
  let dpr = Math.min(2, window.devicePixelRatio || 1);
  try {
    if (typeof PagesImport !== 'undefined' && PagesImport.backingForPage) {
      const bk = PagesImport.backingForPage(d.w, d.h, dpr);
      [c, o].forEach(x => { x.width = bk.w; x.height = bk.h; });
      c.getContext('2d').setTransform(bk.dpr, 0, 0, bk.dpr, 0, 0);
      o.getContext('2d').setTransform(bk.dpr, 0, 0, bk.dpr, 0, 0);
      return;
    }
  } catch { /* Fallback unten */ }
  [c, o].forEach(x => { x.width = d.w * dpr; x.height = d.h * dpr; });
  c.getContext('2d').setTransform(dpr, 0, 0, dpr, 0, 0);
  o.getContext('2d').setTransform(dpr, 0, 0, dpr, 0, 0);
}
function fitCanvasFor(idx) { fitCanvasIn($(eid('stage', idx)), paneDims(idx)); }
function fitCanvas() { fitCanvasFor(activePaneIdx()); }
/* Client -> Seiten-Koordinaten. `st` ist optional: im Continuous-Scroll-Modus
 * kann der Zeiger auf einer Nachbarseite stehen, die nicht die aktive ist –
 * dann zaehlt deren Rechteck, nicht das der aktiven Seite. */
function stagePosFor(ev, idx, st) {
  const stage = st || $(eid('stage', idx));
  if (!stage) return { x: 0, y: 0, nx: 0, ny: 0, p: 0.5 };
  const r = stage.getBoundingClientRect();
  if (!r.width || !r.height) return { x: 0, y: 0, nx: 0, ny: 0, p: 0.5 };
  // Apple Pencil Pressure miterfassen (Fallback 0.5 bei 0/unbekannt: Hover, Maus, fehlende Sensorik)
  let p = 0.5;
  try {
    if (typeof GrimoirePencil !== 'undefined' && GrimoirePencil.normalizePressure) p = GrimoirePencil.normalizePressure(ev.pressure);
    else if (typeof ev.pressure === 'number' && ev.pressure > 0) p = Math.min(1, ev.pressure);
  } catch { /* Fallback 0.5 */ }
  const d = paneDims(idx);
  return { x: (ev.clientX - r.left) / r.width * d.w, y: (ev.clientY - r.top) / r.height * d.h, nx: (ev.clientX - r.left) / r.width, ny: (ev.clientY - r.top) / r.height, p };
}
function stagePos(ev) { return stagePosFor(ev, activePaneIdx()); }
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
  renderCanvasFor(activePaneIdx());
  // SPEC-38: einziger Sammelpunkt fuer inhaltliche Aenderungen der aktiven
  // Seite (Strich, Radierer, Undo, Import, Live-Uebernahme). Wer waehrend einer
  // Praesentation im Hauptfenster etwas ergaenzt, traegt es damit sofort auf den
  // zweiten Schirm. `renderPageCanvas` (Resize/Nachbarseiten) ruft das bewusst
  // NICHT auf – sonst wuerde ein Fenstergroessenwechsel die Show neu senden.
  try { if (typeof window !== 'undefined' && window.FederwerkPresent) window.FederwerkPresent.onCanvas(); } catch { /* Praesentation optional */ }
}
/* Overlay der Buehne, auf der gerade gezeichnet wird. Ohne `st` die aktive
 * Seite – im Continuous-Scroll-Modus kann der Zeiger aber auch auf einer
 * Nachbarseite stehen, dann zaehlt deren eigenes Overlay. */
function overlayFor(st, idx) {
  const key = (idx == null) ? activePaneIdx() : idx;
  if (st) {
    const el = stagePartOf(st, 'overlayCanvas');
    if (el) return el;
  }
  return overlayEl(key);
}
/* Live-Vorschau eines laufenden Strichs. Die geglätteten Punkte werden
 * inkrementell gepflegt (js/inkdraw.js -> liveStroke) statt pro pointermove neu
 * berechnet: chaikinSmooth legt pro Aufruf ~3N Objekte an, was über einen
 * Strich mit N Bildern auf O(N^2) hinausläuft. Der Cache bindet an die
 * Punkt-Liste des aktuellen Strichs; ein neuer Strich hat eine neue Liste und
 * setzt ihn damit automatisch zurück. */
let previewLive = null, previewSrc = null;
function previewStroke(points, color, size, toolName, st, idx) {
  const oc = overlayFor(st, idx); if (!oc) return;
  const o = oc.getContext('2d');
  const d = paneDims((idx == null) ? activePaneIdx() : idx);
  o.clearRect(0, 0, d.w, d.h);
  if (!points || !points.length) return;
  const INK = (typeof FederwerkInk !== 'undefined') ? FederwerkInk : null;
  if (!INK || typeof INK.liveStroke !== 'function') {
    drawStroke(o, { tool: toolName, color, size, points }); // Notfallpfad
    return;
  }
  // Neue Liste oder kuerzer geworden (neuer Strich, undo) -> Cache neu aufbauen.
  if (!previewLive || previewSrc !== points || points.length < previewLive.sourceCount()) {
    previewLive = INK.liveStroke();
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
  snapshot(); page.strokes = page.strokes.filter(stroke => !ids.has(stroke.id));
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
  const oc = overlayFor(st, idx); if (!oc) return;
  const g = oc.getContext('2d');
  const d = paneDims((idx == null) ? activePaneIdx() : idx);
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
let laserTrail = [], laserIdx = 0, laserRaf = 0, laserDown = false;
function laserApi() { try { return (typeof GrimoireLaser !== 'undefined') ? GrimoireLaser : null; } catch { return null; } }
function isLaserActive() { const L = laserApi(); return L ? L.isLaserTool(tool) : tool === 'laser'; }
function laserColor() { const L = laserApi(); return (L && L.COLOR) || '#ff2211'; }
function laserFadeMs() { const L = laserApi(); return (L && L.FADE_MS) || 700; }
function drawLaserFrame() {
  laserRaf = 0;
  const L = laserApi();
  const now = Date.now();
  laserTrail = L ? L.prune(laserTrail, now, laserFadeMs()) : [];
  const oc = overlayEl(laserIdx);
  if (!oc) { if (laserTrail.length) scheduleLaserFrame(); return; }
  const g = oc.getContext('2d');
  let d = { w: 1000, h: 1414 };
  try { d = paneDims(laserIdx); } catch { /* Fallback */ }
  try { g.clearRect(0, 0, d.w, d.h); } catch { /* ignore */ }
  if (!laserTrail.length) return;
  const col = laserColor(), fade = laserFadeMs();
  const dotR = (L && L.DOT_R) || 9;
  g.save();
  g.lineCap = 'round'; g.lineJoin = 'round';
  // Spur (älter = transparenter, dünner)
  for (let i = 1; i < laserTrail.length; i++) {
    const a = L ? L.alphaFor(now - laserTrail[i].t, fade) : 1;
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
  const ha = L ? L.alphaFor(now - head.t, fade) : 1;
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
function scheduleLaserFrame() {
  if (laserRaf) return;
  try {
    laserRaf = requestAnimationFrame(drawLaserFrame);
  } catch {
    // Node/kein rAF (Tests): synchron einmal rendern
    try { drawLaserFrame(); } catch { /* ignore */ }
    laserRaf = 0;
  }
}
function laserPushFor(idx, pos) {
  const L = laserApi();
  laserIdx = idx;
  if (L) laserTrail = L.push(laserTrail, { x: pos.x, y: pos.y, t: Date.now() });
  else { laserTrail.push({ x: pos.x, y: pos.y, t: Date.now() }); while (laserTrail.length > 24) laserTrail.shift(); }
  scheduleLaserFrame();
  // SPEC-38: denselben Punkt an den zweiten Schirm weiterreichen. Das
  // Hauptfenster zeigt den Laser weiterhin lokal – nur die Show sieht ihn mit.
  try { if (typeof window !== 'undefined' && window.FederwerkPresent) window.FederwerkPresent.onLaser(idx, pos); } catch { /* Praesentation optional */ }
}
function stopLaser() {
  laserTrail = []; laserDown = false;
  if (laserRaf) { try { cancelAnimationFrame(laserRaf); } catch { /* ignore */ } laserRaf = 0; }
  try { clearOverlayFor(laserIdx); } catch { /* ignore */ }
  try { clearOverlayFor(activePaneIdx()); } catch { /* ignore */ }
}
function clearHoverPreview() {
  if (drawing) return;
  clearOverlayFor(activePaneIdx());
}
function distToStroke(pt, s, radius) {
  return s.points.some(q => Math.hypot(q.x - pt.x, q.y - pt.y) <= radius + s.size / 2);
}

// A pen scratch must cross the same ink on at least two of four
// substantial alternating passes. Use raw samples so smoothing cannot
// swallow reversals. The trail is transient, never part of the document.
function scratchVictims(strokes, trail) {
  if (!trail || trail.length < 5 || typeof GrimoireErase === 'undefined') return [];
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
  const activePointers = new Set();
  // Pencil-vs-Finger-Entscheidung (rein lesbar, auch ohne Pencil-Modul sicher):
  // Stift/Maus -> schreiben, Finger -> scrollen (außer fingerDraw an).
  // Text-/Auswahl-Werkzeug bleibt per Tap auch mit Finger bedienbar.
  const wantsInk = (ev) => {
    try {
      if (typeof GrimoirePencil !== 'undefined' && GrimoirePencil.shouldInkForPointer) {
        return GrimoirePencil.shouldInkForPointer(ev, inputPrefs);
      }
    } catch { /* Fallback unten */ }
    const t = (ev.pointerType || 'mouse');
    if (t === 'pen' || t === 'mouse') return ev.button !== 2;
    if (t === 'touch') return !!inputPrefs.fingerDraw;
    return false;
  };
  const pushCoalesced = (ev, into) => {
    let list = [ev];
    try {
      if (typeof GrimoirePencil !== 'undefined' && GrimoirePencil.collectCoalesced) {
        list = GrimoirePencil.collectCoalesced(ev);
      } else if (typeof ev.getCoalescedEvents === 'function') {
        const l = ev.getCoalescedEvents();
        if (l && l.length) list = l;
      }
    } catch { list = [ev]; }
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
      activePointers.add(ev.pointerId);
      if (drawing && !drawing.erasing) {
        drawing = null;
        try { clearOverlayFor(idx); } catch { /* ignore */ }
        undoStack.pop(); // eben genommener Snapshot war leer -> zurückrollen
      } else if (drawing) { drawing = null; }
      eraseTrail = null;
      return;
    }
    // Palm-Rejection: Touch kurz nach Stift = Handballen -> ignorieren.
    try {
      const pt = String(ev.pointerType || '');
      if (pt === 'pen') {
        penActive = true;
        if (palmGuard) palmGuard.markPen(Date.now());
      } else if (pt === 'touch' && palmGuard && palmGuard.isPalmTouch(Date.now())) {
        return;
      }
    } catch { /* Palm-Guard optional */ }
    // Finger scrollt nativ: kein Ink-Start, kein Capture, kein preventDefault
    // (Browser übernimmt das Scrollen). Nur Ink-Tools sind betroffen;
    // Text/Auswahl bleiben per Tap bedienbar.
    // Laserpointer: immer aktiv (auch Finger), speichert nichts.
    if (isLaserActive()) {
      if (ev.isPrimary === false) return;
      activePointers.add(ev.pointerId);
      const posL = stagePosFor(ev, idx, stage);
      if (!currentPage()) return;
      try { stage.setPointerCapture(ev.pointerId); } catch { /* ignore */ }
      try { ev.preventDefault(); } catch { /* ignore */ }
      laserDown = true;
      laserPushFor(idx, posL);
      return;
    }
    const inkTool = (tool === 'pen' || tool === 'marker' || tool === 'eraser');
    if (inkTool && !wantsInk(ev)) return;
    if (inkTool && ev.pointerType === 'pen' && ev.cancelable) ev.preventDefault();
    activePointers.add(ev.pointerId);
    const pos = stagePosFor(ev, idx, stage);
    const p = currentPage(); if (!p) return;
    if (tool === 'pen' || tool === 'marker') {
      snapshot();
      try { stage.setPointerCapture(ev.pointerId); } catch { /* Touch-Scroll darf nicht capturen */ }
      const stab = (typeof GrimoirePencil !== 'undefined' && GrimoirePencil.createStabilizer)
        ? GrimoirePencil.createStabilizer({ minDistance: 0.45, minCutoff: 1.65, beta: 0.035, dcutoff: 2.5 }) : null;
      drawing = { tool, color: penColor, size: tool === 'marker' ? penSize * 3 : penSize, points: [], started: Date.now(), trail: tool === 'pen' ? [] : null, stabilizer: stab, pointerType: String(ev.pointerType || 'mouse') };
      pushCoalesced(ev, drawing);
      if (!drawing.points.length) drawing.points.push({ x: pos.x, y: pos.y, p: pos.p });
      previewStroke(drawing.points, drawing.color, drawing.size, drawing.tool, stage, idx);
    } else if (tool === 'eraser') {
      snapshot();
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
      snapshot();
      if (liveReadonly()) return; // Liveshare-Gast im Lesemodus legt keine Texte an
      const box = { id: uid(), x: pos.nx, y: pos.ny, html: 'Neuer Text – doppelklicken für Editor', updatedAt: Date.now() };
      // Textfeld-Upgrade: neue Boxen übernehmen den Default-Stil (grimoireTextDefault).
      try {
        if (typeof GrimoirePencil !== 'undefined' && GrimoirePencil.applyDefaultToBox) {
          GrimoirePencil.applyDefaultToBox(box, GrimoirePencil.getTextDefault());
        }
      } catch { /* Default-Stil optional */ }
      p.texts.push(box);
      selectedBox = box.id;
      touchBook(); persistSoon(); renderTextLayer();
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
    if (ev && ev.pointerId != null) activePointers.delete(ev.pointerId);
    if (ev.pointerType === 'touch' && drawing?.pointerType === 'pen') return;
    // Laser: Button loslassen beendet nur den Druck – der Trail verblasst von selbst.
    if (isLaserActive()) { laserDown = false; return; }
    try {
      if (ev && String(ev.pointerType || '') === 'pen') {
        penActive = false;
        if (palmGuard) palmGuard.markPen(Date.now());
      }
    } catch { /* ignore */ }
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
        const isScribble = (typeof GrimoireErase !== 'undefined')
          ? GrimoireErase.isScribbleGesture(eraseTrail)
          : false;
        if (isScribble) {
          const victims = GrimoireErase.collectScribbleVictims(p.strokes, eraseTrail, undefined, { mode: 'stroke', highlighterOnly: eraserHighlighterOnly });
          if (victims.length) {
            const gone = new Set(victims);
            const goneIds = victims.map(s => s && s.id).filter(Boolean);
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
          p.strokes = p.strokes.filter(s => !gone.has(s));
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
        p.strokes.push(clean);
        touchBook(); persistSoon(); renderCanvas(); redrawPageThumb(p.id);
        try { if (typeof window !== 'undefined' && window.FederwerkLive) window.FederwerkLive.emitLocalStroke(clean); } catch { /* Liveshare optional */ }
      }
    }
    drawing = null;
    try { clearOverlayFor(activePaneIdx()); } catch { /* ignore */ }
  };
  stage.addEventListener('pointerup', finish);
  stage.addEventListener('pointercancel', finish);
}
function bindStage() { bindStageFor(0); bindStageFor(1); }
function eraseAt(pos) {
  const p = currentPage(); if (!p) return;
  if (liveReadonly()) return; // Liveshare-Gast im Lesemodus radiert nicht
  // SPEC-25: Eraser-Modi + "Nur Highlighter" (Fallback ohne Helper = altes Verhalten)
  if (typeof GrimoireErase === 'undefined') {
    const gone = p.strokes.filter(s => distToStroke(pos, s, 12));
    const goneIds = gone.map(s => s && s.id).filter(Boolean);
    if (gone.length) {
      const goneSet = new Set(gone); // statt gone.indexOf(s) pro Stroke (war O(n^2))
      p.strokes = p.strokes.filter(s => !goneSet.has(s));
      touchBook(); persistSoon(); renderCanvas(); redrawPageThumb(p.id);
      try { if (goneIds.length && typeof window !== 'undefined' && window.FederwerkLive) window.FederwerkLive.emitLocalStrokeDeletes(goneIds); } catch { /* Liveshare optional */ }
    }
    return;
  }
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
    let action = null;
    try {
      action = (typeof GrimoireErase !== 'undefined')
        ? GrimoireErase.gestureActionForTap(n, dur, maxMove)
        : (dur < 300 && maxMove < 12 ? (n === 2 ? 'undo' : n === 3 ? 'redo' : null) : null);
    } catch { action = null; }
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
      if (typeof GrimoireSearch !== 'undefined' && (t.html || '').indexOf('data-lang="query"') !== -1) {
        renderQueryBlocks(d, state.books);
      }
    } catch { /* kaputter Block bleibt Code, kein Crash */ }
    d.onclick = e => { e.stopPropagation(); setActivePane(idx, true); selectedBox = t.id; selectedImg = null; parkActiveUI(); renderAll(); };
    d.ondblclick = e => { e.stopPropagation(); setActivePane(idx, true); openTextEditorForBox(t.id, 'Textbox'); };
    if (tool === 'move' || tool === 'text') makeDraggable(d, t, 'text');
    layer.appendChild(d);
  });
}
function renderTextLayerFor(idx) {
  const ui = paneUI[idx] || {};
  const sel = (idx === activePaneIdx()) ? selectedBox : (ui.selBox || null);
  renderTextInto($(eid('textLayer', idx)), panePage(idx), sel, idx);
}
function renderTextLayer() { renderTextLayerFor(activePaneIdx()); }
/* SPEC-07 light: eingebetteter ```query-Block in Textboxen.
 * Rendert die Query als Live-Trefferliste (Titel + Snippet), max 5 Treffer
 * (GrimoireSearch.QUERY_MAX_RESULTS). LIMIT (bewusst Anzeige-only):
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
    const limit = (typeof GrimoireSearch.QUERY_MAX_RESULTS === 'number') ? GrimoireSearch.QUERY_MAX_RESULTS : 5;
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
    const isBlobRef = typeof GrimoireStore !== 'undefined' && im.src && String(im.src).startsWith('blob:');
    if (isBlobRef) {
      // Merksatz, damit patchResolvedAssetUrls() genau dieses Bild treffen kann,
      // ohne den ganzen Layer neu aufzubauen.
      img.setAttribute('data-asset-ref', String(im.src));
      img.setAttribute('data-asset-url', '');
    }
    img.src = safeAssetUrl(typeof GrimoireStore !== 'undefined' ? (GrimoireStore.url(im.src) || TRANSPARENT_PIXEL) : im.src, true) || TRANSPARENT_PIXEL;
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
      const ok = (typeof FederwerkDialog !== 'undefined' && FederwerkDialog.confirm)
        ? await FederwerkDialog.confirm('Bild entfernen?', { title: 'Bild entfernen', danger: true }).catch(() => false)
        : (typeof confirm !== 'undefined' ? confirm('Bild entfernen?') : true);
      if (ok) { snapshot(); const pg = currentPage(); pg.images = pg.images.filter(x => x.id !== im.id); selectedImg = null; touchBook(); persistSoon(); renderAll(); }
    };
    if (tool === 'move') makeDraggable(d, im, 'img');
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
 * 20 x 20 Element-Konstruktionen. Gibt zurueck, ob überhaupt blob:-, also
 * patchbare, <img>-Knoten vorhanden sind – sonst muss der Aufrufer neu rendern. */
function patchResolvedAssetUrls() {
  let found = 0, patched = 0;
  for (const layer of document.querySelectorAll('.stage > [data-part="imgLayer"]')) {
    if (!layer) continue;
    let imgs = [];
    try { imgs = layer.querySelectorAll('img[data-asset-ref]'); } catch { continue; }
    for (let k = 0; k < imgs.length; k++) {
      const el = imgs[k];
      const ref = el.getAttribute('data-asset-ref');
      if (!ref) continue;
      found++;
      if (typeof GrimoireStore === 'undefined') continue;
      const raw = GrimoireStore.url(ref);
      if (!raw) continue;
      const u = safeAssetUrl(raw, true);
      if (!u || u === TRANSPARENT_PIXEL) continue;
      if (el.getAttribute('data-asset-url') === u) continue;
      el.setAttribute('data-asset-url', u);
      el.src = u;
      patched++;
    }
  }
  return { found: found, patched: patched };
}
function makeDraggable(el, obj, kind) {
  el.onpointerdown = e => {
    if (tool !== 'move' && !(kind === 'text' && tool === 'text')) return;
    if (e.target.classList && e.target.classList.contains('img-handle')) return;
    e.preventDefault();
    const stage = $(eid('stage', activePaneIdx())).getBoundingClientRect();
    const startX = e.clientX, startY = e.clientY, ox = obj.x, oy = obj.y;
    e.stopPropagation();
    selectedBox = kind === 'text' ? obj.id : null;
    selectedImg = kind === 'img' ? obj.id : null;
    document.querySelectorAll('.text-box.selected, .img-item.selected').forEach(node => node.classList.remove('selected'));
    el.classList.add('selected');
    if (kind === 'text') return dragText(e, obj, stage, startX, startY, ox, oy);
    const move = me => { obj.x = Math.min(.95, Math.max(0, ox + (me.clientX - startX) / stage.width)); obj.y = Math.min(.95, Math.max(0, oy + (me.clientY - startY) / stage.height)); el.style.left = obj.x * 100 + '%'; el.style.top = obj.y * 100 + '%'; };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); touchBook(); persistSoon(); };
    snapshotOnceDrag();
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };
}
let dragSnapshotTaken = false;
function snapshotOnceDrag() { if (!dragSnapshotTaken) { snapshot(); dragSnapshotTaken = true; setTimeout(() => dragSnapshotTaken = false, 0); } }
function dragText(e, obj, stage, startX, startY, ox, oy) {
  snapshotOnceDrag();
  const el = e.currentTarget;
  const move = me => { obj.x = Math.min(.9, Math.max(0, ox + (me.clientX - startX) / stage.width)); obj.y = Math.min(.95, Math.max(0, oy + (me.clientY - startY) / stage.height)); el.style.left = obj.x * 100 + '%'; el.style.top = obj.y * 100 + '%'; };
  const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); touchBook(); persistSoon(); };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
}
function startResize(e, im) {
  const stage = $(eid('stage', activePaneIdx())).getBoundingClientRect();
  const startX = e.clientX, ow = im.w;
  snapshot();
  const move = me => { im.w = Math.min(.95, Math.max(.05, ow + (me.clientX - startX) / stage.width)); renderImgLayer(); };
  const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); touchBook(); persistSoon(); renderImgLayer(); };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
}
function importImage(ev) {
  const files = ev.target.files && Array.from(ev.target.files); if (!files || !files.length) return;
  const p = currentPage(); if (!p) return;
  // Rückwärtskompatibel: Einzelfall wie bisher; mehrere Dateien -> mehrere Overlays nacheinander.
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
    touchBook(); persistSoon();
    setTool('move');
  };
  img.src = URL.createObjectURL(f);
  // NOTE: importImageBlob übernimmt push/render (async Blob-Store)
}
function importImageBlob(blob) {
  // Canvas-Blob (oder Datei) in Blob-Store legen -> kurze blob:-Ref statt dataURL
  const p = currentPage(); if (!p) return;
  const done = async (src) => {
    if (!src) return;
    if (typeof GrimoireStore !== 'undefined' && GrimoireStore.putDataUrl && src.startsWith('data:')) {
      src = await GrimoireStore.putDataUrl(src);
    }
    snapshot();
    p.images.push({ id: uid(), x: 0.15, y: 0.25, w: 0.5, src });
    touchBook(); persistSoon(); renderImgLayer();
    setTool('move');
  };
  if (typeof GrimoireStore !== 'undefined' && GrimoireStore.putBlob) {
    GrimoireStore.putBlob(blob).then(done);
  } else {
    const r = new FileReader();
    r.onload = () => done(r.result);
    r.readAsDataURL(blob);
  }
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
    const needPage = () => currentPage();
    if (!needPage()) { resolve(null); return; }
    const finishWithDataUrl = async (dataUrl, natW, natH) => {
      try {
        let src = dataUrl;
        // Aufgabe 4: Import-Kompression (Seiten-Kontext) vor dem Einlagern.
        if (typeof PagesImport !== 'undefined' && PagesImport.compressImageDataUrl && typeof src === 'string') {
          try { src = await PagesImport.compressImageDataUrl(src, 'page'); } catch { /* Original behalten */ }
        }
        if (typeof GrimoireStore !== 'undefined' && GrimoireStore.putDataUrl && typeof src === 'string' && src.startsWith('data:')) {
          src = await GrimoireStore.putDataUrl(src);
        }
        const book = openBook(); if (!book || (opts.target && opts.target !== book) || liveReadonly()) { resolve(null); return; }
        // Bild-Seite im nativen Seitenverhältnis (Breite 1000, Höhe proportional)
        let size = null;
        try {
          if (typeof PagesImport !== 'undefined' && PagesImport.sizeForImage) {
            size = PagesImport.sizeForImage(natW, natH);
          }
        } catch { size = null; }
        const mk = (typeof PagesImport !== 'undefined' && PagesImport.buildNewPageModel)
          ? (bg => { const m = PagesImport.buildNewPageModel({ bg, size }); m.id = uid(); return { id: m.id, strokes: [], texts: [], images: [], bg: m.bg, ...(m.size ? { size: m.size } : {}) }; })
          : (bg => ({ id: uid(), strokes: [], texts: [], images: [], bg, ...(size ? { size } : {}) }));
        const page = mk(src || null);
        const idx = book.pages.findIndex(x => x.id === activePageId());
        book.pages.splice(idx + 1, 0, page);
        if (jump) setActivePageId(page.id);
        else if (!opts._bulkFirstId) opts._bulkFirstId = page.id;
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
        const lim = (typeof PagesImport !== 'undefined' && PagesImport.MAX_IMAGE_LONG_EDGE) || 1600;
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
    const bulk = { jump: false, _bulkFirstId: null };
    const ids = [];
    for (let i = 0; i < files.length; i++) {
      setSaveStatus('Importiere Bild ' + (i + 1) + '/' + files.length + ' …');
      const id = await importImageAsNewPage(files[i], bulk);
      if (id) ids.push(id);
    }
    const first = bulk._bulkFirstId || ids[0];
    if (first) { setActivePageId(first); renderAll(); }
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
  if (opts.detached && !opts.strict) throw new Error('Separater PDF-Import benötigt strikten Modus');
  if (importTooBig(file, 'pdf')) { importReject(file.name, 'pdf'); return []; }
  let pdfBytes;
  try { pdfBytes = new Uint8Array(await file.arrayBuffer()); }
  catch { return []; }
  if (!pdfBytes.length) return [];
  const fallbackHtml = (pgNo) => {
    if (typeof PagesImport !== 'undefined' && PagesImport.offlinePdfFallbackHtml) {
      return PagesImport.offlinePdfFallbackHtml(file.name, pgNo);
    }
    return '<p><i>PDF-Hintergrund offline nicht ladbar (' + file.name + ', Seite ' + pgNo + ').</i></p>';
  };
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
    const page = (typeof PagesImport !== 'undefined' && PagesImport.buildNewPageModel)
      ? (() => { const m = PagesImport.buildNewPageModel({}); m.id = uid(); return { id: m.id, strokes: [], texts: [], images: [], bg: null }; })()
      : newPage();
    page.texts.push({ id: uid(), x: 0.06, y: 0.015, html: fallbackHtml(null) });
    book.pages.splice(insertAfterIdx() + 1, 0, page);
    createdIds.push(page.id);
    setActivePageId(page.id);
    touchBook(); persistSoon(); renderAll();
    return createdIds;
  }
  if (!String(pageRangeStr || '').trim() && total > 200) throw new Error('PDF enthält mehr als 200 Seiten; bitte Seitenbereich auswählen');
  const wanted = (typeof PagesImport !== 'undefined' && PagesImport.parsePageRange)
    ? PagesImport.parsePageRange(pageRangeStr, total)
    : (() => { const a = []; for (let i = 1; i <= total; i++) a.push(i); return a; })();
  if (!wanted.length) return [];
  if (wanted.length > 200) throw new Error('PDF enthält mehr als 200 Seiten');
  const staged = [];
  const status = (typeof PagesImport !== 'undefined' && PagesImport.pdfImportStatus)
    ? PagesImport.pdfImportStatus : ((d, t) => 'Importiere PDF – Seite ' + d + '/' + t + ' …');
  const firstNewId = { v: null };
  for (let i = 0; i < wanted.length; i++) {
    const pgNo = wanted[i];
    setSaveStatus(status(i + 1, wanted.length, file.name));
    // UI zwischen Seiten atmen lassen (große PDFs frieren nicht ein)
    await new Promise(r => setTimeout(r, 0));
    let bg = null;
    let bgW = 0, bgH = 0;
    try {
      const url = await gnRenderPdfPage(pdfBytes.slice(), pgNo, 1000);
      let cUrl = url;
      // Aufgabe 4: PDF-Seitenbild vor dem Einlagern komprimieren.
      if (typeof PagesImport !== 'undefined' && PagesImport.compressImageDataUrl && typeof cUrl === 'string') {
        try { cUrl = await PagesImport.compressImageDataUrl(cUrl, 'page'); } catch { /* Original behalten */ }
      }
      bg = (typeof GrimoireStore !== 'undefined' && GrimoireStore.putDataUrl)
        ? await GrimoireStore.putDataUrl(cUrl) : cUrl;
      // Gerenderte PDF-Maße -> natives Seitenformat (statt A4-Streckung)
      try {
        const nat = await naturalSizeOfDataUrl(typeof cUrl === 'string' ? cUrl : url);
        if (nat && nat.w > 0 && nat.h > 0) { bgW = nat.w; bgH = nat.h; }
      } catch { /* Default-Format */ }
    } catch (e) {
      console.warn('PDF-Hintergrund Seite ' + pgNo + ':', e);
      bg = null;
    }
    let pageSize = null;
    try {
      if (bg && bgW > 0 && bgH > 0 && typeof PagesImport !== 'undefined' && PagesImport.sizeForImage) {
        pageSize = PagesImport.sizeForImage(bgW, bgH);
      }
    } catch { pageSize = null; }
    const page = (typeof PagesImport !== 'undefined' && PagesImport.buildNewPageModel)
      ? (() => { const m = PagesImport.buildNewPageModel({ bg, size: pageSize }); m.id = uid(); return { id: m.id, strokes: [], texts: [], images: [], bg: m.bg, ...(m.size ? { size: m.size } : {}) }; })()
      : (() => { const p = newPage(); p.bg = bg; if (pageSize) p.size = pageSize; return p; })();
    if (!bg) {
      if (opts.strict) throw new Error('PDF-Seite ' + pgNo + ' konnte nicht gerendert werden');
      page.texts.push({ id: uid(), x: 0.06, y: 0.015, html: fallbackHtml(pgNo) });
    }
    if (opts.strict) staged.push(page);
    else {
      const at = insertAfterIdx() + 1 + i;
      book.pages.splice(at, 0, page);
    }
    createdIds.push(page.id);
    if (!firstNewId.v) firstNewId.v = page.id;
    if (!opts.strict) { touchBook(); persistSoon(); }
    // Kein renderRail() pro Seite: der Lauf am Ende (renderAll) baut die Rail
    // ohnehin einmal komplett neu auf. Bei 200 PDF-Seiten waeren das 200 Volldurchlaeufe.
  }
  if (opts.detached) return staged;
  if (opts.strict) {
    if (openBook() !== book || liveReadonly()) throw new Error('Notizbuch während des Imports gewechselt');
    book.pages.splice(insertAfterIdx() + 1, 0, ...staged);
  }
  if (firstNewId.v) setActivePageId(firstNewId.v);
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
    const book = newBook(pages[0].name.replace(/\.[^.]+$/, ''), false);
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
  const book = newBook(file.name.replace(/\.pdf$/i, '') || 'PDF', false);
  book.kind = 'pdf';
  try {
    let range = '';
    if (typeof FederwerkDialog !== 'undefined') {
      range = await FederwerkDialog.prompt('Seitenbereich (z. B. 1–3,5; leer = alle Seiten). Seiten werden als annotierbare Bilder importiert.', '', {title:'PDF-Notizbuch'});
      if (range === null) return;
      range = range.replace(/–/g, '-');
    }
    const pages = await importPdfAsNewPages(file, range, {strict:true,detached:book});
    if (!pages.length) throw new Error('Keine PDF-Seiten ausgewählt');
    if (openBook()?._guestSession) throw new Error('Import in Gastansicht nicht verfügbar');
    if (book.folderId && !(state.folders || []).some(f=>f.id===book.folderId)) throw new Error('Zielordner nicht mehr vorhanden');
    book.pages = pages; book.updatedAt = Date.now();
    state.books.unshift(book);
    persistNow(); renderLibrary(); openBookView(book.id);
    setSaveStatus('💾 PDF-Notizbuch gespeichert');
  } catch(e) { alert('PDF-Notizbuch konnte nicht importiert werden: '+e.message); }
  finally { pdfWorkspaceImportRunning = false; }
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
    const resolve=ref=>(typeof GrimoireStore !== 'undefined'?GrimoireStore.dataUrl(ref):Promise.resolve(ref));
    async function image(ref) {
      const src=await resolve(ref);
      if(!src) throw new Error('Ein Bild fehlt – bitte synchronisieren und erneut versuchen');
      return new Promise((ok,fail)=>{const img=new Image();img.onload=()=>ok(img);img.onerror=()=>fail(new Error('Bild konnte nicht geladen werden'));img.src=src;});
    }
    const pages=[];let totalBytes=0;
    for(const page of snapshot.pages) {
      const dims=pageDimsOf(page,snapshot.paper), canvas=document.createElement('canvas');
      canvas.width=dims.w;canvas.height=dims.h;
      const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,dims.w,dims.h);
      if(page.bg) ctx.drawImage(await image(page.bg),0,0,dims.w,dims.h);
      for(const im of page.images || []) {
        const img=await image(im.src),w=im.w*dims.w;
        ctx.drawImage(img,im.x*dims.w,im.y*dims.h,w,img.height*w/img.width);
      }
      for(const stroke of page.strokes || []) drawStroke(ctx,stroke);
      ctx.fillStyle='#2a1a0e';ctx.font='22px serif';
      for(const t of page.texts || []) {
        let y=t.y*dims.h+24,x=t.x*dims.w+8;
        const maxWidth=Math.max(1,dims.w-x-8);
        for(const paragraph of stripHtml(t.html).split('\n')) {
          let line='';
          for(const token of paragraph.split(/\s+/)) {
            const next=line?line+' '+token:token;
            if(line && ctx.measureText(next).width>maxWidth) {ctx.fillText(line,x,y,maxWidth);y+=26;line=token;}
            else line=next;
          }
          if(line) ctx.fillText(line,x,y,maxWidth);
          y+=26;
        }
      }
      const blob=await new Promise((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(new Error('Seitenbild nicht exportierbar')), 'image/jpeg',.9));
      const jpeg=new Uint8Array(await blob.arrayBuffer());totalBytes+=jpeg.length;
      if(totalBytes>64*1024*1024) throw new Error('PDF-Export über 64 MB');
      pages.push({width:dims.w,height:dims.h,jpeg}); canvas.width=1;canvas.height=1;
    }
    const bytes=FederwerkPdfWorkspace.buildPdf(pages);
    const url=URL.createObjectURL(new Blob([bytes],{type:'application/pdf'}));
    const a=document.createElement('a');a.href=url;a.download=(snapshot.title || 'Notizbuch').replace(/[\\/:*?"<>|]/g,'_')+'.pdf';a.click();
    setTimeout(()=>URL.revokeObjectURL(url),2000);
    setSaveStatus('✅ PDF mit Anmerkungen exportiert');
  } catch(e) { alert('PDF-Export fehlgeschlagen: '+e.message); }
  finally { pdfWorkspaceExportRunning=false; }
}

// <input>-Handler für PDF-Import als neue Seiten (Bereich per Dialog wählbar).
async function importPdfAsPages(ev, presetRange) {
  const files = (ev.target.files && Array.from(ev.target.files)) || [];
  if (!files.length) return;
  ev.target.value = '';
  let range = presetRange;
  if (range === undefined) {
    try {
      if (typeof FederwerkDialog !== 'undefined' && FederwerkDialog.prompt) {
        const ans = await FederwerkDialog.prompt('Seitenbereich (z. B. 1-3,5 – leer = alle Seiten):', '', { title: 'PDF-Import' }).catch(() => null);
        if (ans === null) return; // Abbrechen -> kein Import
        range = ans;
      } else {
        const ans = prompt('Seitenbereich (z. B. 1-3,5 – leer = alle Seiten):', '');
        if (ans === null) return; // Abbrechen -> kein Import
        range = ans;
      }
    } catch { range = ''; }
  }
  (async () => {
    for (const f of files) {
      await importPdfAsNewPages(f, range);
    }
  })().catch(e => { console.warn('PDF-Import:', e); setSaveStatus('💾 gespeichert'); });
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
  let _tbg = '#fffdf6';
  try { const P = paperApi(); if (P) _tbg = P.bgFor(book && book.paper); } catch { /* Default */ }
  g.fillStyle = _tbg; g.fillRect(0, 0, tw, th);
  g.save(); g.scale(tw / pd.w, th / pd.h);
  (page.strokes || []).forEach(s => drawStroke(g, s));
  g.restore();
}
/* Genau EINEN Thumb neu bemalen. Jede Ink-Aenderung (Strich, Radierer, Text)
 * betrifft nur die aktive Seite. Ein renderRail() wuerde dagegen den kompletten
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
    d.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); d.click(); } };
    d.appendChild(c); d.appendChild(label);
    d.title = 'Zum Seiteninhalt scrollen (Doppelklick: direkt öffnen)';
    d.onclick = () => { setActivePane(idx, true); gotoPageInPane(p.id, idx); };
    d.ondblclick = (e) => { if (e) e.stopPropagation(); gotoPageInPane(p.id, idx); };
    rail.appendChild(d);
  });
  // Button am Ende der letzten Seite: saubere Vorlagen-Kopie (ohne
  // Handschrift/Textfelder/Marker, nur Hintergrund-Struktur).
  try {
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
  } catch { /* Rail-Button optional */ }
  const pos = b.pages.findIndex(p => p.id === curPid);
  const st = $(eid('statusPage', idx));
  if (st) {
    let fmt = '';
    try {
      const cur = b.pages[pos];
      // Eigenes Format -> benennen; sonst folgt die Seite der Buchvorlage.
      let own = null;
      if (typeof PagesImport !== 'undefined' && PagesImport.sanitizePageSize) {
        own = PagesImport.sanitizePageSize(cur && cur.size);
      }
      if (own && typeof PagesImport !== 'undefined' && PagesImport.formatLabel) {
        fmt = ' · ' + PagesImport.formatLabel(own);
      } else if (typeof FederwerkPaper !== 'undefined' && FederwerkPaper.resolve) {
        const t = FederwerkPaper.resolve(b.paper);
        fmt = ' · ' + ((t && t.name) || 'Buchvorlage');
      }
    } catch { /* Format-Label optional */ }
    st.textContent = 'Seite ' + (pos + 1) + '/' + b.pages.length + fmt;
  }
}
function renderRail() { renderRailFor(activePaneIdx()); }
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
  // aufgelösten Vorlage legen. Ohne Lib: Legacy-Verhalten (book.paper direkt).
  const P = paperApi();
  try {
    if (P) st.classList.remove.apply(st.classList, P.allCssClasses());
    else st.classList.remove('lined', 'grid');
  } catch { try { st.classList.remove('lined', 'grid'); } catch { /* ignore */ } }
  if (P) {
    try { P.cssClasses(book && book.paper).forEach(c => st.classList.add(c)); } catch { /* ohne Pattern */ }
  } else if (book && book.paper) {
    try { st.classList.add(book.paper); } catch { /* ignore */ }
  }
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
function applyPaper() { applyPaperFor(activePaneIdx()); }
function applyBgToLayer(bg, p) {
  if (!bg) return;
  let src = (p && p.bg) || null;
  if (src && typeof GrimoireStore !== 'undefined') src = GrimoireStore.url(src) || null;
  // Keep the unresolved reference on its own layer, even when focus moves.
  if (!src && p && p.bg) bg.setAttribute('data-pending-bg', p.bg);
  else bg.removeAttribute('data-pending-bg');
  bg.style.backgroundImage = src ? 'url("' + src + '")' : 'none';
}
function applyBgFor(idx) { applyBgToLayer($(eid('bgLayer', idx)), panePage(idx)); }
function applyBg() { applyBgFor(activePaneIdx()); }
function clearPageBg() {
  const p = currentPage(); if (!p || !p.bg) return;
  snapshot();
  p.bg = null;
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
      const api = splitApi();
      if (api) api.setPaneDoc(split, key, paneBookId(key), fallback);
      else split.panes[key] = { bookId: paneBookId(key), pageId: fallback };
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
/* Aufgabe 5 (KI-lesbares Format): Exporte tragen $schema/formatVersion/
 * formatDoc/_ai (gesetzt via js/format-doc.js, GrimoireFormat). Fallback,
 * falls das Skript fehlt: skalare Meta-Felder direkt setzen. */
function withFormatMeta(obj) {
  try {
    if (typeof GrimoireFormat !== 'undefined' && GrimoireFormat.attachFormatMeta) return GrimoireFormat.attachFormatMeta(obj);
  } catch { /* Fallback unten */ }
  try {
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
      if (!obj.formatVersion) obj.formatVersion = 'federwerk-1';
      if (!obj.$schema) obj.$schema = './federwerk.schema.json';
      if (!obj.formatDoc) obj.formatDoc = './FEDERWERK_FORMAT.md';
    }
  } catch { /* ignore */ }
  return obj;
}
function download(filename, text, type) {
  const blob = new Blob([text], { type: type || 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
function exportAllJSON() {
  (async () => {
    const owned = permanentBooks(state.books);
    const books = (typeof GrimoireStore !== 'undefined')
      ? await Promise.all(owned.map(b => GrimoireStore.inlineBook(b)))
      : owned;
    const selected = owned.some(b => b.id === state.openBookId);
    ensureFoldersLocal();
    download('grimoire-export.json', JSON.stringify(withFormatMeta({ books, folders: state.folders || [], openBookId: selected ? state.openBookId : null, openPageId: selected ? state.openPageId : null }), null, 2));
  })().catch(e => alert('Export fehlgeschlagen: ' + e.message));
}
function exportBookJSON(id, ev) {
  if (ev) ev.stopPropagation();
  const b = state.books.find(x => x.id === id); if (!b || guestExportDenied(b)) return;
  (async () => {
    const out = (typeof GrimoireStore !== 'undefined') ? await GrimoireStore.inlineBook(b) : b;
    download('grimoire-' + (b.title || 'buch').replace(/[^\wäöüÄÖÜß-]+/gi, '_') + '.json', JSON.stringify(withFormatMeta(out), null, 2));
  })().catch(e => alert('Export fehlgeschlagen: ' + e.message));
}
function exportGoodNotes(id, ev) {
  if (ev) ev.stopPropagation();
  const b = state.books.find(x => x.id === id); if (!b || guestExportDenied(b)) return;
  (async () => {
    try {
      const out = (typeof GrimoireStore !== 'undefined') ? await GrimoireStore.inlineBook(b) : b;
      const zipData = GoodNotes.exportGoodNotes(out);
      const blob = new Blob([zipData], { type: 'application/zip' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = (b.title || 'grimoire').replace(/[^\wäöüÄÖÜß-]+/gi, '_') + '.goodnotes';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      setSaveStatus('✅ .goodnotes exportiert');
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
  try { const P = paperApi(); b.paper = P ? P.normalizeId(b.paper) : (b.paper || ''); }
  catch { b.paper = b.paper || ''; }
  b.updatedAt = Date.now();
  // Ordner-Referenz aus Alt-Exporten verwerfen (IDs sind neu) – landet in Unsortiert/aktivem Ordner
  b.folderId = null;
  try {
    if (activeFolderId && activeFolderId !== 'all' && activeFolderId !== 'unsorted') {
      const ok = (state.folders || []).some(f => f.id === activeFolderId);
      if (ok) b.folderId = activeFolderId;
    }
  } catch { /* ignore */ }
  b.pages.forEach(p => {
    p.id = uid();
    p.strokes = Array.isArray(p.strokes) ? p.strokes : [];
    p.texts = Array.isArray(p.texts) ? p.texts : [];
    p.images = Array.isArray(p.images) ? p.images : [];
    p.bg = typeof p.bg === 'string' ? p.bg : null;
    // Seitenformat aus Export übernehmen (ungültig -> Default/A4)
    try {
      if (typeof PagesImport !== 'undefined' && PagesImport.sanitizePageSize) {
        const s = PagesImport.sanitizePageSize(p.size);
        if (s) p.size = s;
        else delete p.size;
      } else if (p.size != null) {
        const w = Math.round(Number(p.size.w)), h = Math.round(Number(p.size.h));
        if (!(isFinite(w) && isFinite(h) && w >= 200 && w <= 2400 && h >= 200 && h <= 2400)) delete p.size;
        else if (w === CANVAS_W && h === CANVAS_H) delete p.size;
      }
    } catch { try { delete p.size; } catch { /* ignore */ } }
  });
  if (!b.pages.length && !isOfficeDoc(b)) b.pages.push(newPage());
  // Dokumenttyp + Karteikarten erhalten (legacy ohne kind = Notizbuch)
  b.kind = (obj.kind === 'flashcards' || obj.kind === 'deck') ? 'flashcards' : obj.kind === 'pdf' ? 'pdf' : 'notebook';
  if (b.kind === 'flashcards') {
    try {
      if (typeof FederwerkFlashcards !== 'undefined' && FederwerkFlashcards.ensureDeck) {
        const rawCards = Array.isArray(obj.cards) ? obj.cards : [];
        b.cards = JSON.parse(JSON.stringify(rawCards));
        // Importierte Karten-IDs sind gerätefremd -> frische IDs, Lernstand bleibt
        const seen = new Set();
        b.cards.forEach(c => { if (c && typeof c === 'object') { c.id = uid(); if (seen.has(c.id)) c.id = uid(); seen.add(c.id); } });
        if (obj.deckOptions && typeof obj.deckOptions === 'object') {
          b.deckOptions = JSON.parse(JSON.stringify(obj.deckOptions));
        }
        FederwerkFlashcards.ensureDeck(b);
      } else {
        b.cards = Array.isArray(obj.cards) ? obj.cards : [];
        b.deckOptions = { newPerDay: 20, maxReviewsPerDay: 100 };
      }
    } catch { b.cards = []; b.deckOptions = { newPerDay: 20, maxReviewsPerDay: 100 }; }
  } else {
    if (Array.isArray(b.cards) && !b.cards.length) { try { delete b.cards; } catch { /* ignore */ } }
  }
  return b;
}
function normalizeFoldersImported(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const f of raw) {
    if (!f || typeof f !== 'object') continue;
    const name = String(f.name || '').trim().slice(0, 60);
    if (!name) continue;
    // Zusammenführen nach Name (IDs aus Export sind gerätefremd)
    let target = (state.folders || []).find(x => String(x.name || '').toLowerCase() === name.toLowerCase())
      || out.find(x => String(x.name || '').toLowerCase() === name.toLowerCase());
    if (!target) {
      if (typeof GrimoireFolders !== 'undefined') target = GrimoireFolders.createFolder(state.folders, name);
      else { target = { id: uid(), name, parentId: null, createdAt: Date.now(), updatedAt: Date.now() }; state.folders.push(target); }
    }
    if (target && !seen.has(target.id)) { seen.add(target.id); out.push(target); }
  }
  return out;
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
        const books = Array.isArray(p) ? p.map(normalizeBook).filter(Boolean)
          : (p.books ? p.books.map(normalizeBook).filter(Boolean)
          : (normalizeBook(p) ? (Array.isArray(normalizeBook(p)) ? normalizeBook(p) : [normalizeBook(p)]) : []));
        // Importierte dataURLs in Blob-Store auslagern (kleiner State)
        if (typeof GrimoireStore !== 'undefined') {
          for (const b of books) await GrimoireStore.extractBook(b);
        }
        books.forEach(b => { state.books.unshift(b); added.push(b.title); });
      } catch { /* einzelne defekte Datei ignorieren, Rest zählt */ }
      }
      if (--pending === 0) {
        ev.target.value = '';
        if (skipped.length) importReject(skipped.join('\n'), 'json');
        if (!added.length) { if (!skipped.length) alert('Keine gültige Federwerk-JSON-Datei dabei.'); return; }
        persistNow(); renderLibrary(); showLibrary();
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
  if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') {
    throw new Error('kein worker/offscreen-canvas');
  }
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
    const v1 = page.getViewport({ scale: 1 });
    if (!(v1.width > 0) || !(v1.height > 0) || !Number.isFinite(v1.width) || !Number.isFinite(v1.height)) throw new Error('Ungültige PDF-Seitengröße');
    const vp = page.getViewport({ scale: Math.min(targetW / v1.width, 2400 / Math.max(v1.width,v1.height)) });
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(vp.width)); c.height = Math.max(1, Math.round(vp.height));
    const render = page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
    await Promise.race([render, deadline]);
    return c.toDataURL('image/jpeg', 0.85);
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
      const base = page.getViewport({ scale: 1 });
      if (!(base.width > 0) || !(base.height > 0) || !Number.isFinite(base.width) || !Number.isFinite(base.height))
        throw new Error('Ungültige PDF-Seitengröße');
      const viewport = page.getViewport({ scale: Math.min(1000 / base.width, 2400 / Math.max(base.width, base.height)) });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      await withTimeout(page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise);
      await onPage(pi, canvas.toDataURL('image/jpeg', 0.85));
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
  const book = { id: uid(), title: doc.title || fileName.replace(/\.goodnotes$/i, ''), paper: '', updatedAt: Date.now(), folderId: null, pages: [] };
  try {
    if (activeFolderId && activeFolderId !== 'all' && activeFolderId !== 'unsorted') {
      const ok = (state.folders || []).some(f => f.id === activeFolderId);
      if (ok) book.folderId = activeFolderId;
    }
  } catch { /* ignore */ }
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
  if (typeof GrimoireStore !== 'undefined') await GrimoireStore.extractBook(book);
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
    p.bg = (typeof GrimoireStore !== 'undefined') ? await GrimoireStore.putDataUrl(url) : url;
    p.texts = p.texts.filter(t => !stripHtml(t.html).includes('PDF-Hintergrund des Originals'));
  } else if (!p.bg) {
    const reason = String(renderError || 'unbekannter Renderfehler').slice(0, 180)
      .replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    p.texts.push({ id: uid(), x: 0.06, y: 0.015, html: '<p><i>GoodNotes-Import: PDF-Hintergrund nicht gerendert (' + reason + '). Dokument erneut importieren, um es noch einmal zu versuchen.</i></p>' });
  }
  touchBookLazy(bookId);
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
function touchBookLazy(bookId) {
  const b = state.books.find(x => x.id === bookId);
  if (b) b.updatedAt = Date.now();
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
  book.folderId = folderId || null;
  return book;
}
async function buildBookFromArchiveImage(bytes, name, title, folderId) {
  if (bytes.length > IMPORT_LIMITS.image) throw new Error('Bild zu groß');
  const ext = String(name || '').toLowerCase().split('.').pop();
  const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'png' ? 'image/png' : ext === 'gif' ? 'image/gif' : ext === 'webp' ? 'image/webp' : 'image/png';
  const dataUrl = await gnImageToDataURL(bytes, mime);
  if (!dataUrl) throw new Error('Bild konnte nicht gelesen werden');
  let page;
  try {
    if (typeof PagesImport !== 'undefined' && PagesImport.buildNewPageModel) {
      const m = PagesImport.buildNewPageModel({});
      page = { id: uid(), strokes: m.strokes || [], texts: m.texts || [], images: m.images || [], bg: null };
    } else page = newPage();
  } catch { page = newPage(); }
  page.id = uid();
  page.bg = (typeof GrimoireStore !== 'undefined' && GrimoireStore.putDataUrl)
    ? await GrimoireStore.putDataUrl(dataUrl) : dataUrl;
  return { id: uid(), title: title || 'Scan', paper: '', updatedAt: Date.now(), folderId: folderId || null, pages: [page] };
}
async function importGoodNotesFolderArchive(file, members) {
  const isRangeArchive = members && typeof members.readEntry === 'function';
  const sourceMembers = isRangeArchive
    ? Object.fromEntries(Object.keys(members.entries).map(k => [k, new Uint8Array(0)]))
    : members;
  const plan = GNFolder.planArchive(sourceMembers, { maxFiles: 500 });
  if (!plan.files.length) throw new Error('keine unterstützten Dateien im Ordner (GoodNotes/PDF/Bild)');
  ensureFoldersLocal();
  if (typeof GrimoireFolders === 'undefined') throw new Error('Ordnerverwaltung nicht verfügbar');
  const failures = [], details = [];
  let imported = 0, totalPages = 0;
  for (const item of plan.files) {
    try {
      setSaveStatus('Importiere ' + (imported + 1) + '/' + plan.files.length + ' · ' + item.name + ' …');
      const itemBytes = isRangeArchive
        ? await members.readEntry(item.path, { maxEntry: 1024 * 1024 * 1024 })
        : item.bytes;
      if (totalPages >= 20000) throw new Error('zu viele Seiten im Ordner (max. 20000)');
      const folderId = GNFolder.ensureFolderPath(GrimoireFolders, state.folders, item.folderPath);
      let book;
      if (item.kind === 'goodnotes') {
        if (itemBytes.length > IMPORT_LIMITS.goodnotes) throw new Error('GoodNotes-Datei zu groß');
        const sub = await GNZip.readZip(itemBytes instanceof Uint8Array ? itemBytes : new Uint8Array(itemBytes), { maxEntry: 1024 * 1024 * 1024, maxTotal: 1536 * 1024 * 1024 });
        const doc = GoodNotes.parseDocument(sub, item.title);
        if (doc.pages.length > 1200) throw new Error('zu viele Seiten (max. 1200)');
        const built = await buildBookFromGN(doc, item.name, sub, { deferPdfBackground: true });
        book = built.book;
        book.folderId = folderId || null;
        book.archiveImportPath = item.path;
        const oldAt = state.books.findIndex(b => b && (b.archiveImportPath === item.path ||
          (b.folderId === book.folderId && b.title === book.title)));
        if (oldAt >= 0) { book.id = state.books[oldAt].id; state.books[oldAt] = book; }
        else state.books.unshift(book);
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
      } else if (item.kind === 'pdf') {
        book = await buildBookFromArchivePdf(itemBytes, item.title, folderId);
        const oldAt = state.books.findIndex(b => b && b.folderId === book.folderId && b.title === book.title);
        if (oldAt >= 0) { book.id = state.books[oldAt].id; state.books[oldAt] = book; }
        else state.books.unshift(book);
      } else {
        book = await buildBookFromArchiveImage(itemBytes, item.name, item.title, folderId);
        const oldAt = state.books.findIndex(b => b && b.folderId === book.folderId && b.title === book.title);
        if (oldAt >= 0) { book.id = state.books[oldAt].id; state.books[oldAt] = book; }
        else state.books.unshift(book);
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
  if (imported) persistNow();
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
      const archiveKind = (typeof PagesImport !== 'undefined' && PagesImport.archiveKind)
        ? PagesImport.archiveKind(Object.fromEntries(keys.map(k => [k, new Uint8Array(0)]))) : '';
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
  let msg = ok.length ? ok.length + ' Dokument(e) importiert:\n' + ok.join('\n') : 'Nichts importiert.';
  if (fail.length) msg += '\nFehlgeschlagen:\n' + fail.join('\n');
  alert(msg);
}
// GoodNotes-Seiten an das geöffnete Buch anhängen (Originalbuch bleibt unangetastet).
// PDF-Hintergründe werden erst gestartet, nachdem die Seiten im Zielbuch liegen,
// damit der Lazy-Renderer sie zuverlässig über Zielbuch- und Seiten-ID findet.
async function importGoodNotesAsPages(ev) {
  const files = ev.target.files ? Array.from(ev.target.files) : [];
  ev.target.value = '';
  const target = openBook();
  if (!files.length || !target) return;
  const inserted = [], failed = [];
  let insertAt = Math.max(0, target.pages.findIndex(p => p.id === activePageId()) + 1);
  for (let fi = 0; fi < files.length; fi++) {
    const file = files[fi];
    setSaveStatus('Importiere GoodNotes ' + (fi + 1) + '/' + files.length + ' …');
    if (importTooBig(file, 'goodnotes')) { failed.push(file.name + ' (zu groß)'); continue; }
    try {
      const members = await GNZip.readZip(new Uint8Array(await file.arrayBuffer()), { maxEntry: 1024 * 1024 * 1024, maxTotal: 1536 * 1024 * 1024 });
      const doc = GoodNotes.parseDocument(members, file.name.replace(/\.goodnotes$/i, ''));
      if (!doc.pages.length) throw new Error('keine Seiten');
      const built = await buildBookFromGN(doc, file.name, members, { deferPdfBackground: true });
      const pages = built.book.pages;
      for (const page of pages) target.pages.splice(insertAt++, 0, page);
      inserted.push(...pages.map(p => p.id));
      if (built.pdfBytes && doc.stats.pdfBg) {
        pages.forEach((page, pi) => gnRenderPdfPageLazy(built.pdfBytes, pi + 1, target.id, page.id));
      }
      touchBook();
      persistSoon();
    } catch (err) {
      console.warn('GoodNotes-Seitenimport fehlgeschlagen:', file.name, err);
      failed.push(file.name + ' (' + (err && err.message || 'Importfehler') + ')');
    }
  }
  if (inserted.length) setActivePageId(inserted[0]);
  renderAll();
  persistNow();
  if (failed.length) alert('Fehlgeschlagene Dateien:\n• ' + failed.join('\n• '));
  setSaveStatus(inserted.length ? '💾 gespeichert (' + inserted.length + ' GoodNotes-Seite(n))' : '💾 gespeichert');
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
        if (!doc.pages.length || doc.pages.length > 400) throw new Error('Keine oder zu viele GoodNotes-Seiten');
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
    snapshot(true);
    for (const f of files) {
      setSaveStatus('Importiere ' + f.name + ' …');
      try { imported.push(...await importOne(f,false)); }
      catch (e) { failed.push(f.name + ': ' + (e.message || 'Importfehler')); }
    }
    if (openBook() === book && imported.length) { setActivePageId(imported[0]); renderAll(); }
    persistSoon();
    setSaveStatus('💾 ' + imported.length + ' Seite(n) importiert');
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
  const dims=pageDimsOf(page,book.paper),canvas=document.createElement('canvas');canvas.width=dims.w;canvas.height=dims.h;const ctx=canvas.getContext('2d');let paper='#fffdf6';try{const P=paperApi();if(P)paper=P.bgFor(book.paper);else if(book.paper==='grid')paper='#fff'}catch{}ctx.fillStyle=paper;ctx.fillRect(0,0,dims.w,dims.h);
  const resolve=ref=>(typeof GrimoireStore!=='undefined'?GrimoireStore.dataUrl(ref):Promise.resolve(ref));
  async function image(ref){const src=await resolve(ref);if(!src)return null;return new Promise(ok=>{const img=new Image();img.onload=()=>ok(img);img.onerror=()=>ok(null);img.src=src})}
  if(page.bg){const bg=await image(page.bg);if(bg)try{ctx.drawImage(bg,0,0,dims.w,dims.h)}catch{}}
  await Promise.all((page.images||[]).map(async item=>{const img=await image(item.src);if(!img)return;const w=item.w*dims.w;try{ctx.drawImage(img,item.x*dims.w,item.y*dims.h,w,img.height*w/img.width)}catch{}}));
  (page.strokes||[]).forEach(s=>drawStroke(ctx,s));ctx.fillStyle='#2a1a0e';ctx.font='22px serif';for(const t of page.texts||[]){const x=t.x*dims.w+8,maxWidth=Math.max(1,dims.w-x-8);let y=t.y*dims.h+24;for(const paragraph of stripHtml(t.html).split('\n')){let line='';for(const word of paragraph.split(/\s+/)){const next=line?line+' '+word:word;if(line&&ctx.measureText(next).width>maxWidth){ctx.fillText(line,x,y,maxWidth);y+=26;line=word}else line=next}if(line)ctx.fillText(line,x,y,maxWidth);y+=26}}
  return federwerkCanvasAttachment(canvas,(book.title||'Federwerk-Seite')+'.jpg');
}

function exportPagePNG() {
  const _book = openBook(); if (guestExportDenied(_book)) return;
  const p = currentPage(); if (!p) return;
  (async () => {
    const resolve = (typeof GrimoireStore !== 'undefined')
      ? (ref => GrimoireStore.dataUrl(ref)) : (async ref => ref);
    const pd = pageDimsOf(p, _book && _book.paper);
    const c = document.createElement('canvas');
    c.width = pd.w; c.height = pd.h;
    const g = c.getContext('2d');
    let _bg = '#fffdf6';
    try { const P = paperApi(); if (P) _bg = P.bgFor(_book && _book.paper); else if (_book && _book.paper === 'grid') _bg = '#ffffff'; }
    catch { _bg = (_book && _book.paper === 'grid') ? '#ffffff' : '#fffdf6'; }
    g.fillStyle = _bg; g.fillRect(0, 0, pd.w, pd.h);
    // Hintergrund (bg, blob:-Ref möglich) zuerst
    if (p.bg) {
      const bgSrc = await resolve(p.bg);
      if (bgSrc) {
        await new Promise(res => {
          const bgImg = new Image();
          bgImg.onload = () => { try { g.drawImage(bgImg, 0, 0, pd.w, pd.h); } catch { /* ignore */ } res(); };
          bgImg.onerror = res; bgImg.src = bgSrc;
        });
      }
    }
    const jobs = p.images.map(im => (async () => {
      const src = await resolve(im.src);
      if (!src) return;
      await new Promise(res => {
        const img = new Image();
        img.onload = () => { try { g.drawImage(img, im.x * pd.w, im.y * pd.h, im.w * pd.w, img.height * (im.w * pd.w / img.width)); } catch { /* ignore */ } res(); };
        img.onerror = res; img.src = src;
      });
    })());
    await Promise.all(jobs);
    p.strokes.forEach(s => drawStroke(g, s));
    g.fillStyle = '#2a1a0e'; g.font = '22px serif';
    p.texts.forEach(t => {
      const lines = stripHtml(t.html).split('\n');
      lines.slice(0, 20).forEach((ln, i) => g.fillText(ln.slice(0, 60), t.x * pd.w + 8, t.y * pd.h + 24 + i * 26));
    });
    const a = document.createElement('a');
    a.href = c.toDataURL('image/png');
    a.download = 'seite.png';
    a.click();
  })().catch(e => alert('PNG-Export fehlgeschlagen: ' + e.message));
}

/* ---------- Init (async: IndexedDB + Legacy-Migration + Split-Restore) ---------- */
function restoreSplitFromState() {
  try {
    const api = splitApi();
    if (api && state.split) {
      split = api.restore(state.split);
    } else if (state.split && typeof state.split === 'object') {
      split = {
        enabled: !!state.split.enabled,
        active: state.split.active === 1 ? 1 : 0,
        ratio: typeof state.split.ratio === 'number' ? state.split.ratio : 0.5,
        panes: Array.isArray(state.split.panes) ? state.split.panes : [{ bookId: null, pageId: null }, { bookId: null, pageId: null }],
      };
    }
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
    try { div.releasePointerCapture && div.hasPointerCapture && div.hasPointerCapture(1); } catch { /* ignore */ }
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
  flowResizeRaf = (typeof requestAnimationFrame === 'function') ? requestAnimationFrame(run) : 0;
  if (!flowResizeRaf) run();
}
/* Etwas ueber dem Dokument aendert seine Hoehe (Update-Banner, Font-Laden
 * der Webfonts) und schiebt die Buehne nach unten. --stage-h ist dann
 * veraltet und die Seite verliert genau die Hoehe, die sie eingeräumt
 * bekommen hat. Deshalb bei jeder solchen Meldung neu vermessen – nicht
 * geraten und nicht per Polling. */
try {
  window.addEventListener('federwerk:chrome-height', () => { onViewportResize(); });
} catch { /* addEventListener ist ueberall da; der catch ist Formsache */ }

window.addEventListener('resize', onViewportResize);
window.addEventListener('orientationchange', () => {
  // Beim Drehen wechselt der Default (breit = offen, schmal = zu). Ohne
  // gespeicherten Nutzerentscheid der Aufruf, sonst springt die Seite beim
  // Rotate zwischen zwei Hoehen hin und her.
  let stored = null;
  try { if (typeof localStorage !== 'undefined') stored = localStorage.getItem(railStorageKey(0)); } catch { /* optional */ }
  if (stored == null) applyRailState();
  onViewportResize();
});
/* Druck: der Scroller verliert seine Hoehenbegrenzung (siehe @media print),
 * also muessen vorher ALLE Seiten gemountet werden – sonst kommen leere
 * Seiten mit raus. */
if (typeof window !== 'undefined') {
  window.addEventListener('beforeprint', () => { try { setFlowMountAll(true); } catch { /* ignore */ } });
  window.addEventListener('afterprint', () => { try { setFlowMountAll(false); } catch { /* ignore */ } });
}
bindStage();
bindTapGestures();
bindFlow();
bindSplitDivider();
bindRailToggle();
applyRailState();
if (typeof GrimoireStore !== 'undefined') {
  // Blob-URLs trudeln asynchron ein -> sichtbare Ebenen nachrendern
  GrimoireStore.subscribe(() => {
      if (!($('viewBook') && $('viewBook').classList.contains('active'))) return;
      // Nachgeladene Dateien auch auf sichtbaren Nachbarseiten einsetzen.
      const r = patchResolvedAssetUrls();
      for (const layer of document.querySelectorAll('.stage > [data-pending-bg]')) {
        applyBgToLayer(layer, { bg: layer.getAttribute('data-pending-bg') });
      }
      if (!r.found) {
        // Keine patchbaren <img> vorhanden (keine Bilder, oder noch sehr alter
        // DOM-Stand) -> wie bisher komplett neu zeichnen.
        renderImgLayerFor(0);
        if (splitEnabled()) renderImgLayerFor(1);
      }
    });
}
document.addEventListener('keydown', e => {
  // Split-Shortcuts (nur in Buchansicht, ohne Editor/Overlays/Input-Fokus)
  try {
    const tag = (document.activeElement && document.activeElement.tagName) || '';
    const typing = /INPUT|TEXTAREA|SELECT/.test(tag) || (document.activeElement && document.activeElement.isContentEditable);
    const overlayOpen = ($('editorOverlay') && $('editorOverlay').classList.contains('active'))
      || ($('graphOverlay') && $('graphOverlay').classList.contains('active'))
      || ($('awOverlay') && $('awOverlay').classList.contains('active'));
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
    if (typeof GrimoireStore !== 'undefined') {
      const s = await GrimoireStore.init();
      if (s && Array.isArray(s.books)) {
        state = s;
        migrated = s._migratedImages || 0;
        delete state._migratedImages;
        ensureFoldersLocal();
      } else {
        load();
      }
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
  bindStage(); bindTapGestures(); bindFlow(); bindSplitDivider();
  try { bindRailToggle(); applyRailState(); } catch { /* Rail-Knopf optional */ }
  try { applyStageTouchAction(); } catch { /* Eingabe-Prefs optional */ }
  libraryRevision = contentRevision();
  showLibrary();
  setTool('pen');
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
function graphFullSafe() {
  if (typeof GrimoireGraph === 'undefined') return { nodes: [], edges: [] };
  try { return GrimoireGraph.buildGraph(state.books); }
  catch { return { nodes: [], edges: [] }; }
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
  const full = graphFullSafe();
  const bG = $('graphModeGlobal'), bL = $('graphModeLocal'), dw = $('graphDepthWrap');
  if (bG) bG.classList.toggle('picked', graphMode === 'global');
  if (bL) bL.classList.toggle('picked', graphMode === 'local');
  const depthEl = $('graphDepth');
  const depth = depthEl ? (Math.min(2, Math.max(1, +depthEl.value || 1))) : 1;
  const dl = $('graphDepthLabel');
  if (dl) dl.textContent = String(depth);
  if (dw) dw.style.display = graphMode === 'local' ? '' : 'none';
  let g = full, centerId = null;
  if (graphMode === 'local') {
    const sel = $('graphBookSelect');
    const title = sel ? sel.value : ((openBook() && openBook().title) || '');
    try { g = GrimoireGraph.localGraph(full, title || '', depth); }
    catch { g = { nodes: [], edges: [] }; }
    const want = String(title || '').trim().toLowerCase();
    const c = g.nodes.find(n => String(n.title || '').trim().toLowerCase() === want);
    centerId = c ? c.id : (g.nodes[0] && g.nodes[0].id);
  }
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
    const adj = {};
    g.nodes.forEach(n => { adj[n.id] = []; });
    g.edges.forEach(e => {
      if (adj[e.from] && adj[e.to]) {
        if (adj[e.from].indexOf(e.to) === -1) adj[e.from].push(e.to);
        if (adj[e.to].indexOf(e.from) === -1) adj[e.to].push(e.from);
      }
    });
    const dep = {}; dep[centerId] = 0;
    const q = [centerId];
    while (q.length) {
      const c = q.shift();
      adj[c].forEach(nb => { if (!(nb in dep)) { dep[nb] = dep[c] + 1; q.push(nb); } });
    }
    const rings = {};
    g.nodes.forEach(n => {
      if (n.id === centerId) return;
      const dd = dep[n.id] || 1;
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
  { name: 'WordCraft', role: 'Textverarbeitung', formats: ['.docx'], kind: 'doc', engine: 'office-wasm' },
  { name: 'GridCraft', role: 'Tabellen', formats: ['.xlsx'], kind: 'sheet', engine: 'office-wasm' },
  { name: 'DeckCraft', role: 'Präsentationen', formats: ['.pptx'], kind: 'slides', engine: 'office-wasm' },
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
    const standalone = !!app.webId;
    const hasWorkspace = editor || app.pdfWorkspace;
    const badge = editor ? 'Editor integriert' : app.pdfWorkspace ? 'PDF-Notizbuch – Raster' : standalone ? 'Original-App integriert' : 'Kein Web-Release verfügbar';
    const docs = hasWorkspace ? craftProjectDocs(app.pdfWorkspace ? 'pdf' : app.kind, state.books, folderId) : [];
    const actions = (editor || app.pdfWorkspace) ? (app.pdfWorkspace
      ? '<button type="button" class="mini-button" data-craft-pdf="true">PDF-Notizbuch importieren</button><p>Seiten annotieren und als neues Raster-PDF exportieren; Originaltext, Formulare und Signaturen bleiben nicht erhalten.</p>'
      : '<button type="button" class="mini-button" data-craft-create="' + esc(app.kind) + '">Neues Dokument</button>') +
      (docs.length ? '<div class="craft-app__docs">' + docs.map(book =>
        '<button type="button" class="mini-button" data-craft-open="' + esc(book.id) + '">' + esc(book.title || 'Ohne Titel') + '</button>').join('') + '</div>' : '') : '';
    const launch = standalone ? '<button type="button" class="mini-button" data-craft-launch="' + esc(app.webId) + '">Original-App starten</button>' : '';
    const note = !hasWorkspace && !standalone ? '<p class="craft-app__note">Für diese App ist derzeit kein offizielles ArtCraft-Web-Release verfügbar.</p>' : '';
    const appActions = actions + launch + note;
    return '<section class="craft-app" role="listitem"><h3>' + esc(app.name) +
      ' <span class="craft-app__badge">' + esc(badge) + '</span></h3>' +
      '<p class="craft-app__role">' + esc(app.role) + '</p><p>' + formats +
      '</p>' + appActions + '</section>';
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
  if (e.key !== 'Escape') return;
  const o = $('craftOverlay');
  if (!o || !o.classList.contains('active')) return;
  closeCraftOverlay();
});

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    // The CDN can retain an unversioned script across multiple releases.
    const build = document.getElementById('settingsBuild')?.textContent.trim();
    const script = build ? 'sw.js?v=' + encodeURIComponent(build.replace(/^v(?=\d)/, '')) : 'sw.js';
    navigator.serviceWorker.register(script, { updateViaCache: 'none' }).catch(() => {});
  });
}

/* ---------- iPad Safe-Area: --header-h live nachmessen ----------
 * Der Header bricht je nach Breakpoint/Orientation um (ein-/zweizeilig).
 * CSS liefert statische Fallbacks pro Breakpoint, JS korrigiert --header-h
 * auf die echte Höhe, damit .toolbar (top: var(--toolbar-top) + sat) und
 * verfuegbare App-Elemente an den Header anpassen – Portrait/Landscape,
 * Safari-Tab (--sat≈0) wie PWA-standalone (Notch-Inset). Node-sicher (Tests). */
(function syncHeaderH() {
  try {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const root = document.documentElement;
    const update = () => {
      try {
        const h = document.querySelector('.header');
        if (!h || !root || !root.style || typeof h.getBoundingClientRect !== 'function') return;
        const rectH = Math.round(h.getBoundingClientRect().height);
        if (rectH >= 40 && rectH <= 400) {
          root.style.setProperty('--header-h', rectH + 'px');
          // Toolbar-Offset = Header-Höhe + Lücke (12px mobil / 20px desktop-Nähe).
          // Kurz halten: Header + 20px, mindestens 66px (historischer Mobil-Wert).
          // Den Zuschlag --edge-gap legt CSS selbst auf beide Leisten (dieselbe
          // 6px), hier bleibt es deshalb bei der sichtbaren Lücke von 20px.
          const gap = (typeof window.innerWidth === 'number' && window.innerWidth <= 860) ? 20 : 20;
          root.style.setProperty('--toolbar-top', Math.max(66, rectH + gap) + 'px');
        }
      } catch { /* ignore */ }
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', update, { once: true });
    else update();
    window.addEventListener('load', update);
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    try {
      if (typeof ResizeObserver !== 'undefined') {
        const h = document.querySelector('.header');
        if (h) new ResizeObserver(update).observe(h);
      }
    } catch { /* ignore */ }
    // Nach Fonts/Layout-Shift (Cinzel/Crimson via Google Fonts) erneut messen.
    try { setTimeout(update, 500); setTimeout(update, 1500); } catch { /* ignore */ }
  } catch { /* ignore */ }
})();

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
  if (e.key !== 'Escape') return;
  const ov = document.getElementById('settingsOverlay');
  if (ov && ov.classList.contains('active')) closeSettingsPage();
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
  const timer = FederwerkFocusTimer.create();
  let interval;
  function updateTimer() {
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
    document.dispatchEvent(new CustomEvent('federwerk:timer-update',{detail:state}));
    return state;
  }
  toggle.onclick = () => {
    timer.toggle();
    const state = updateTimer();
    if (state.running && !interval) interval = setInterval(updateTimer,200);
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
  window.addEventListener('resize', () => {
    if (panel.hidden || (!panel.style.left && !panel.style.top)) return;
    const rect = panel.getBoundingClientRect();
    panel.style.left = `${clamp(rect.left, 0, Math.max(0, window.innerWidth - rect.width))}px`;
    panel.style.top = `${clamp(rect.top, 0, Math.max(0, window.innerHeight - rect.height))}px`;
  });
})();
