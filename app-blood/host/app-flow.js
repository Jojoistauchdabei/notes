/* Buchansicht: Seitenstapel, Ein- und Aushaengen, Spruenge, Zoom, Seitenvorschau.
 * Gehoert zu app.js (gleicher Gueltigkeitsbereich, siehe PARTS.json). Entscheidungen: src/app_flow.blood. */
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
    // Hoehe passt -> Breite, plus etwas Luft fuer die Seiten-Nummer unterhalb des
    // Papiers. Der Scroller rueckt an die breiteste Seite heran: die Bildlaufleiste
    // gehoert neben das Papier, nicht an den Fensterrand 700px weiter aussen.
    const fit = FederwerkAppCore.fitWidths(viewH, avail, b.pages.map(p => p && pageDimsOf(p, b.paper)));
    fit.pages.forEach((w, k) => { if (w > 0) f.slots[k].style.setProperty('--slot-max-w', w + 'px'); });
    if (sc && fit.scroller > 0) sc.style.maxWidth = sc.closest?.('.ink-editor') ? '100%' : fit.scroller + 'px';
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
  else for (const part of ['imgLayer', 'textLayer']) FederwerkAppCore.dropLayer(stagePartOf(el, part));
}

/* Sichtbares Fenster (+Overscan) mounten, alles andere ausklappen. */
function syncMountFor(i) {
  const f = flowOf(i);
  const b = paneBook(i);
  if (!b || !b.pages.length || !f.slots.length) return;
  if (!f.layout) measureFlow(i);
  const sc = scrollerFor(i), ids = [...f.mounted.keys()];
  // Die aktive Seite bleibt IMMER gemountet: sie traegt die kanonischen IDs und ist der
  // Anker fuer Koordinaten, Export und Undo.
  const plan = FederwerkAppCore.mountPlan(f.mountAll || !sc ? null : f.layout, {
    top: sc?.scrollTop, view: sc?.clientHeight, overscan: PAGE_OVERSCAN, pages: f.slots.length,
    active: pageIndexInPane(i, panePageId(i)), mounted: ids.map(pid => b.pages.findIndex(p => p.id === pid)) });
  plan.mount.forEach(k => mountSlotFor(i, k));
  plan.drop.forEach(k => unmountPageId(i, ids[k]));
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
    const count = b ? b.pages.length : 0, k = Math.max(0, pageIndexInPane(i, panePageId(i)));
    const own = count ? PagesImport.sanitizePageSize(b.pages[k].size) : null;
    st.textContent = FederwerkAppCore.say('page', { k: k + 1, n: count,
      format: count ? (own ? PagesImport.formatLabel(own) : FederwerkPaper.resolve(b.paper).name) : '' });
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
  const k = pageIndexInPane(key, pageId);
  if (!sc || k < 0) return false;
  const f = flowOf(key);
  if (!f.layout) measureFlow(key);
  if (!f.layout) return false;
  // Steht die Seite schon an der Fokuslinie, nicht ruecken (kein Sprung, wenn der
  // Nutzer mitten in einer Seite liest).
  const target = FederwerkAppCore.scrollTarget(f.layout, k, sc.scrollTop, sc.clientHeight, PAGE_LEAD);
  if (target === null) { markActiveSlot(key); return false; }
  if (smooth) sc.scrollTo({ top: target, behavior: 'smooth' });
  else { sc.scrollTop = target; f.autoTop = sc.scrollTop; }
  return true;
}
/* Tastatur-/Rail-Navigation: eine Seite vor/zurueck. */
function stepPanePage(i, dir) {
  const key = i === 1 ? 1 : 0, next = nextPage(key, pageIndexInPane(key, panePageId(key)), dir);
  if (next) { turnToPage(key, next); return true; }
  if (paneBook(key)?.pages.length) flowBoundaryFeedback(key);
  return false;
}
/* dir 0: `at` selbst, in die vorhandenen Seiten geklemmt. */
function nextPage(key, at, dir) {
  const pages = paneBook(key)?.pages;
  const k = pages?.length ? FederwerkAppCore.goPage(at, dir, pages.length) : null;
  return k === null ? null : pages[k].id;
}
function turnToPage(key, pid) {
  if (activePaneIdx() !== key) setActivePane(key, true);
  if (activatePanePage(key, pid)) syncStatusPageFor(key);
  return scrollPaneToPage(key, pid, true);
}
/* Sprung an den ersten/letzten Seitenindex (Pos1/Ende). Weicher Scroll, damit
 * der Weg durch die Seiten sichtbar bleibt. */
function jumpToPageEdge(i, k) {
  const key = i === 1 ? 1 : 0, pid = nextPage(key, k | 0, 0);
  return pid ? turnToPage(key, pid) : false;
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
    let satTop = 0;
    try { satTop = parseFloat(getComputedStyle(root).getPropertyValue('--sat')) || 0; }
    catch { /* Safe-Area optional */ }
    // Oberkante fuer die klebende Pane-Bar (Buchtitel-Zeile).
    root.style.setProperty('--toolbar-bottom', FederwerkAppCore.toolbarBottom(vh, hH, tRect, satTop) + 'px');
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
    // Das Dock kostet immer Sichtbereich – oben im Fluss, unten als Overlay.
    root.style.setProperty('--stage-h', FederwerkAppCore.stageHeight(vh, hH, navH, tH, barH, railH, satTop) + 'px');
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
    return FederwerkAppCore.railSpace(rail.getBoundingClientRect(), scrollerFor(i)?.getBoundingClientRect(), window.innerHeight);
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
    const y = FederwerkAppCore.alignWindow(sc.getBoundingClientRect().top, window.scrollY || 0, tb, paneBarHeight(), railHeight(),
      document.scrollingElement.scrollHeight, window.innerHeight);
    if (y !== null) window.scrollTo(0, y);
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
  const geometry = touches => FederwerkAppCore.twoFingers(touches, sc.getBoundingClientRect());
  function anchor(start) {
    const frame = sc.getBoundingClientRect();
    const flow = flowOf(i);
    const slot = flow.slots.find(node => node.getBoundingClientRect().bottom >= start.y + frame.top);
    if (!slot) return null;
    return {start,slot,zoom:flow.paperZoom || 1, ...FederwerkAppCore.zoomAnchor(start, frame, slot.getBoundingClientRect())};
  }
  function applyZoom(point, now, scale) {
    const flow = flowOf(i);
    if (scale !== flow.paperZoom) {
      flow.paperZoom = scale;
      stackFor(i).style.setProperty('--paper-scale',String(scale));
      measureFlow(i);
    }
    const [left, top] = FederwerkAppCore.zoomFollow(point, sc.getBoundingClientRect(), point.slot.getBoundingClientRect(), now);
    sc.scrollLeft += left;
    sc.scrollTop += top;
    onFlowScrollFor(i);
  }
  sc.addEventListener('wheel', e => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    const frame = sc.getBoundingClientRect();
    const point = {x:e.clientX-frame.left,y:e.clientY-frame.top};
    const origin = anchor(point);
    if (!origin) return;
    applyZoom(origin,point,FederwerkAppCore.wheelZoom(origin.zoom,e.deltaY,e.deltaMode,frame.height));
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
    const scale = FederwerkAppCore.pinchZoom(start,now,zoom,pinch.moved);
    if (!scale) return;
    if (!pinch.moved) {
      for (const touch of touches) touch.target.closest?.('.stage')?.dispatchEvent(new Event('paperzoom'));
      pinch.moved = true;
    }
    applyZoom(pinch,now,scale);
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
/* Einen Thumb-Canvas bemalen (Contain in 140×198-Box). Aus renderRailFor
 * ausgelagert, weil derselbe Code zwei Wege bedient: der Volldurchlauf unten
 * und der Einzelfall `redrawPageThumb`, wenn sich nur eine Seite geaendert hat. */
function paintThumbCanvas(c, page, book) {
  const pd = pageDimsOf(page, book && book.paper);
  const { w: tw, h: th } = FederwerkAppCore.thumbSize(pd);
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
  const b = paneBook(idx);
  const pages = b ? b.pages : [];
  // Aufbau und Bedienung: src/app_views.blood. Vorhandene Vorschauen bleiben stehen.
  (railViews[idx] ||= FederwerkAppCore.views(({ act, id }, { event }) => onRail(idx, act, id, event)))
    .show('page-rail', rail, 'show', { book: !!b, ids: pages.map(p => String(p.id || '')) });
  // Index Seiten-ID -> Thumb, damit das Blättern im Continuous-Scroll-Modus
  // O(1) markieren kann, statt bei jeder Seite ueber alle Thumbnails zu laufen.
  const thumbByPage = rail._thumbByPage = b ? new Map() : null;
  rail._selectedThumb?.classList.remove('selected');
  rail._selectedThumb = null;
  if (!b) return;
  pages.forEach((p, i) => {
    const d = rail.childNodes[i];
    if (p.id) thumbByPage.set(p.id, d);
    // Thumbnail im nativen Seitenverhältnis (Contain in 140×198-Box)
    paintThumbCanvas(d.firstChild, p, b);
  });
  updateRailSelection(idx);
  syncStatusPageFor(idx);
}
const railViews = [null, null];
function onRail(idx, act, id, event) {
  if (act === 'move') { FederwerkMove.pickForPage(idx, id, event); return; }
  queueMicrotask(() => { // erst nach dem Ereignis: das Bauteil zeichnet sich sonst selbst um
    setActivePane(idx, true);
    if (act === 'open') { gotoPageInPane(id, idx); return; }
    // Auf letzte Seite springen, dann deren saubere Vorlage anhängen.
    const b = paneBook(idx);
    if (b && b.pages.length) setPanePageAndRender(idx, b.pages[b.pages.length - 1].id);
    duplicatePageAsTemplate();
  });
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
