'use strict';
/* Federwerk – iPad-UI.
 *
 * Richtung (Vorlage: schlanke Dokument-Ansicht): weniger feste Leisten,
 * Werkzeuge schweben rechts, alles Seltene liegt in einem Sheet.
 *
 * Wichtig: Hier wird NICHTS nachgebaut. Die vorhandenen Gruppen aus Kopf-
 * und Werkzeugleiste werden nur verschoben – IDs, inline-onclick-Handler
 * und syncToolbar() (#toolButtons .mini-button) funktionieren dadurch
 * unverändert weiter. Auf dem Desktop kehrt die Funktion sofort zurück.
 *
 * Vorschau am Desktop:  index.html?ipad=1
 */
(() => {
  const doc = document;
  if (doc.querySelector('#viewBook.ink-editor')) return;
  const $ = (id) => doc.getElementById(id);
  const force = /[?&]ipad=1(?:&|$)/.test(location.search);
  const touch =
    (navigator.maxTouchPoints || 0) > 0 ||
    (window.matchMedia && matchMedia('(pointer: coarse)').matches);
  if (!force && (!touch || window.innerWidth > 1366)) return;

  const root = doc.documentElement;
  const rail = $('ipadRail');
  if (!rail) return;
  root.classList.add('ipad-ui');
  rail.hidden = false;

  /* ---------- Verschieben statt kopieren ---------- */
  const move = (el, parent) => {
    if (el && parent && el.parentNode !== parent) parent.appendChild(el);
  };

  const sheetBody = $('ipadSheetBody');
  const railTools = $('ipadRailTools');
  const railActions = $('ipadRailActions');

  const section = (title) => {
    const wrap = doc.createElement('section');
    wrap.className = 'ipad-sheet-section';
    const h = doc.createElement('h3');
    h.textContent = title;
    const row = doc.createElement('div');
    row.className = 'ipad-sheet-row';
    wrap.append(h, row);
    sheetBody.appendChild(wrap);
    return row;
  };

  // Werkzeuge + Farben ins Rail.
  move($('toolButtons'), railTools);
  move(doc.querySelector('.tool-group--colors'), railTools);

  // Undo/Redo aus der Aktionsgruppe ins Rail.
  const actionsGroup = doc.querySelector('#toolbar .tool-group--actions');
  if (actionsGroup) {
    actionsGroup.querySelectorAll('button').forEach((b) => {
      const fn = b.getAttribute('onclick') || '';
      if (fn === 'undo()' || fn === 'redo()') move(b, railActions);
    });
  }

  // Kurzbeschriftung: Icon bleibt, Text verschwindet im Rail (CSS).
  railTools.querySelectorAll('.mini-button').forEach((btn) => {
    if (btn.dataset.ipadWrapped || btn.querySelector('.ipad-ico')) return;
    btn.dataset.ipadWrapped = '1';
    const text = (btn.textContent || '').trim();
    const m = text.match(/^(\S+)\s+(.+)$/);
    if (!m) return;
    btn.textContent = '';
    const ico = doc.createElement('span');
    ico.className = 'ipad-ico';
    ico.textContent = m[1];
    const lbl = doc.createElement('span');
    lbl.className = 'ipad-lbl';
    lbl.textContent = m[2];
    btn.append(ico, lbl);
  });

  // Dokument- und Seiten-Einstellungen ins Sheet.
  const docRow = section('Dokument');
  move($('paperSelect'), docRow);
  move($('pageFormat'), docRow);

  const pageRow = section('Seite');
  [
    'addPageInPane',
    'duplicatePageInPane',
    'deletePageInPane',
    'exportPagePNGInPane',
    'clearPageBgInPane',
  ].forEach((fn) => {
    move(doc.querySelector(`#pane0 .pane-bar button[onclick^="${fn}"]`), pageRow);
  });

  const toolRow = section('Werkzeuge');
  // Der Canvas-Schreibfluss ist ein eigener Modus, kein Stift – er gehoert
  // ins Sheet, damit das Rail kuerzer bleibt.
  move($('toolButtons') && $('toolButtons').querySelector('[onclick="openCanvasFlow()"]'), toolRow);
  move($('eraserMode') && $('eraserMode').closest('.tool-group'), toolRow);
  move($('fingerDrawToggle') && $('fingerDrawToggle').closest('.tool-group'), toolRow);

  if (actionsGroup) move(actionsGroup, section('Aktionen'));
  move(doc.querySelector('.app-header .header-buttons'), section('App'));

  /* ---------- Zoom ---------- */
  // Die Seite wird ueber CSS-zoom auf dem Seitenstapel skaliert (app.js
  // rechnet Rechtecke ueber getBoundingClientRect, das skaliert mit).
  // Der Wert ueberlebt das Neuladen. Zwei kleine Knoepfe in der Status-Pille.
  const ZOOM_KEY = 'fw-ipad-zoom';
  let zoom = 1;
  try {
    const saved = parseFloat(localStorage.getItem(ZOOM_KEY));
    if (saved >= 0.5 && saved <= 3) zoom = saved;
  } catch { /* Speicher optional */ }
  const zoomLabel = () => {
    const el = $('ipadZoomLabel');
    if (el) el.textContent = Math.round(zoom * 100) + '%';
  };
  const applyZoom = () => {
    root.style.setProperty('--stage-zoom', String(zoom));
    zoomLabel();
    try { localStorage.setItem(ZOOM_KEY, String(zoom)); } catch { /* optional */ }
    // Seitenbreite haengt am Zoom: neu vermessen statt nur CSS zu skalieren,
    // damit Papier, Raster und Handschrift gemeinsam wachsen.
    try { measureFlow(0); } catch { /* optional */ }
    try { measureFlow(1); } catch { /* optional */ }
  };
  const stepZoom = (d) => {
    zoom = Math.min(3, Math.max(0.5, Math.round((zoom + d) * 10) / 10));
    applyZoom();
  };
  const status = doc.querySelector('#pane0 .status-line');
  if (status) {
    const wrap = doc.createElement('span');
    wrap.className = 'ipad-zoom';
    wrap.innerHTML =
      '<button type="button" class="ipad-zoom-btn" id="ipadZoomOut" aria-label="Verkleinern">−</button>' +
      '<span id="ipadZoomLabel" class="ipad-zoom-label" aria-live="polite">100%</span>' +
      '<button type="button" class="ipad-zoom-btn" id="ipadZoomIn" aria-label="Vergrößern">+</button>';
    status.appendChild(wrap);
    $('ipadZoomIn').addEventListener('click', () => stepZoom(0.1));
    $('ipadZoomOut').addEventListener('click', () => stepZoom(-0.1));
    applyZoom();
  }

  /* ---------- Sheet auf/zu ---------- */
  const sheet = $('ipadSheet');
  const sheetBackdrop = $('ipadSheetBackdrop');
  const moreBtn = $('ipadRailMore');

  const setSheet = (open) => {
    sheet.hidden = !open;
    sheetBackdrop.hidden = !open;
    moreBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
  };
  moreBtn.addEventListener('click', () => setSheet(sheet.hidden));
  $('ipadSheetClose').addEventListener('click', () => setSheet(false));
  sheetBackdrop.addEventListener('click', () => setSheet(false));
  doc.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !sheet.hidden) setSheet(false);
  });

  /* ---------- Seitenübersicht als Overlay ---------- */
  const pageRail = $('pageRail');
  const pagesBackdrop = $('ipadPagesBackdrop');
  const syncPages = () => {
    const open = !!pageRail && !pageRail.classList.contains('is-collapsed');
    root.classList.toggle('ipad-pages-open', open);
    if (pagesBackdrop) pagesBackdrop.hidden = !open;
  };
  // Erst nach app.js-Init anfassen: applyRailState() setzt den Zustand dort.
  const initPages = () => {
    if (!pageRail) return;
    // Auf dem iPad startet die Übersicht geschlossen – sie überdeckt sonst
    // das Dokument. Der Zustand wird wie bisher in localStorage gemerkt.
    if (!pageRail.classList.contains('is-collapsed')) {
      try {
        toggleRail(0);
      } catch {
        /* optional */
      }
    }
    new MutationObserver(syncPages).observe(pageRail, {
      attributes: true,
      attributeFilter: ['class'],
    });
    syncPages();
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initPages, { once: true });
  } else {
    initPages();
  }
  if (pagesBackdrop) {
    pagesBackdrop.addEventListener('click', () => {
      try {
        toggleRail(0);
      } catch {
        /* optional */
      }
    });
  }

  /* ---------- Kopfzeile im Dokument ausblenden ---------- */
  // Im Buch zählt jede Zeile Höhe: die globale Markenleiste verschwindet,
  // die Buchleiste (Zurück, Titel, Werkzeuge) übernimmt oben.
  const bookView = $('viewBook');
  if (bookView) {
    const syncBook = () =>
      root.classList.toggle('ipad-book-open', bookView.classList.contains('active'));
    new MutationObserver(syncBook).observe(bookView, {
      attributes: true,
      attributeFilter: ['class'],
    });
    syncBook();
  }
})();
