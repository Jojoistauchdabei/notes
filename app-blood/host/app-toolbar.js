/* Werkzeugleiste und schwebendes Dock. Gehoert zu app.js (siehe PARTS.json).
 * Zustand und Texte: src/app_toolbar.blood. */
/* ---------- Toolbar ---------- */
function setTool(t) {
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
function setSize(v) { penSize = +v; showTools(); }
/* Texte, Markierungen und Regler: src/app_toolbar.blood. */
function showTools() {
  FederwerkAppCore.syncTools(document, { tool, color: penColor, size: penSize, eraser: eraserMode, marker_only: eraserHighlighterOnly, finger: !!inputPrefs.fingerDraw });
}
function syncToolbar() {
  window.FederwerkVoice?.syncChrome?.();
  window.refreshInkEditor?.();
  showTools();
}
function openTextEditorForSelected() {
  if (selectedBox) { editorPaneIdx = activePaneIdx(); openTextEditorForBox(selectedBox, 'Textbox'); }
  else alert('Erst eine Textbox anklicken (Tool „T Text“ oder „✥ Auswahl“).');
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

    /* Ziehen, Einrasten und Merken entscheidet src/app_toolbar.blood; hier wird gemessen und gesetzt. */
    const KEY = 'fw-toolbar-dock';
    const measure = () => {
      const { left, top, right, bottom, width, height } = dock.getBoundingClientRect();
      return { left, top, right, bottom, width, height, winW: window.innerWidth, winH: window.innerHeight };
    };
    const put = (left, top, bottom, transform) => Object.assign(dock.style, { left, top, bottom, transform });
    let parts = null;
    const send = (msg, e) => parts?.send(msg, { ...measure(), ...(e && { x: e.clientX, y: e.clientY, pointer: e.pointerType, button: e.button }) }, e);
    let pointer = 0;
    const restore = () => {
      try {
        const p = JSON.parse(localStorage.getItem(KEY) || 'null');
        if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) void parts?.send('restore', { x: p.x, y: p.y, edge: p.edge });
      } catch { /* bleibt unten mittig */ }
    };
    FederwerkAppCore.ready().then(() => {
      parts = FederwerkAppCore.attach(document, 'toolbar-dock', null, {
        'dock-frame': () => { requestAnimationFrame(() => send('restored')); },
        'dock-grab': () => { try { grip.setPointerCapture(pointer); } catch { /* optional */ } },
        'dock-measure': measure,
        'dock-place': ({ left, top }) => put(left + 'px', top + 'px', 'auto', 'none'),
        'dock-save': (p) => { try { localStorage.setItem(KEY, JSON.stringify(p)); } catch { /* optional */ } },
        'dock-reset': () => { try { localStorage.removeItem(KEY); } catch { /* optional */ } put('', '', '', ''); },
      });
      restore();
    });
    for (const type of ['resize', 'orientationchange']) window.addEventListener(type, restore);
    if (grip) {
      grip.addEventListener('pointerdown', (e) => { pointer = e.pointerId; send('down', e); });
      grip.addEventListener('pointermove', (e) => { send('move', e); });
      for (const type of ['pointerup', 'pointercancel']) grip.addEventListener(type, () => { send('up'); });
      grip.addEventListener('dblclick', () => { send('reset'); });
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
