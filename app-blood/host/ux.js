/* Huelle um Blood (src/ux.blood). Schnittstelle wie js/ux.js: window.FederwerkUX mit score, mark,
 * fold, greeting, plural, toast, openPalette, openShortcuts. Hier bleibt der Zugriff auf die App
 * (globale Funktionen aus app.js), Fokus, Geometrie und Drag & Drop. */
(function () {
  'use strict';
  const node = typeof module !== 'undefined' && module.exports;
  const B = node ? require('./bridge.js') : globalThis.FederBlood;

  const text = (v) => String(v == null ? '' : v);
  /* Umlaute und Akzente angleichen, damit "uber" auch "Über" findet. */
  const fold = (s) => text(s).toLowerCase().replace(/ß/g, 'ss').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const score = (query, s, strict) => B.callJson(514, { q: fold(query), t: fold(s), strict: !!strict });
  const mark = (s, ranges) => B.callText(515, JSON.stringify({ text: text(s), folded: fold(s).length, ranges: ranges || [] }));
  const greeting = (date) => B.callText(516, String((date || new Date()).getHours()));
  const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);

  const api = { score, mark, fold, greeting, plural };
  if (node) module.exports = api;
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  window.FederwerkUX = api;
  const Dom = globalThis.FederDom;

  /* ---------- Zugriff auf die App ---------- */
  const $ = (id) => document.getElementById(id);
  const MOD = /Mac|iPhone|iPad/.test(navigator.platform || '') ? '⌘' : 'Strg';
  function call(name, ...args) {
    if (typeof window[name] !== 'function') return undefined;
    try { return window[name](...args); } catch (e) { console.warn('FederwerkUX: ' + name + ' fehlgeschlagen', e); return undefined; }
  }
  const attempt = (fn, fallback) => { try { return fn(); } catch { return fallback; } };
  // `state` ist eine globale let-Bindung aus app.js, kein window-Feld.
  const books = () => attempt(() => (typeof state !== 'undefined' && state && state.books) || [], []);
  const folders = () => attempt(() => (typeof state !== 'undefined' && state && state.folders) || [], []);
  const kindOf = (b) => call('bookKind', b) || 'notebook';
  const reducedMotion = () => attempt(() => matchMedia('(prefers-reduced-motion: reduce)').matches, false);
  const history = () => (call('openHistory') || []).map((row) => text(row.id));
  const book = (id) => books().find((b) => text(b.id) === id);
  const stored = (key) => attempt(() => JSON.parse(localStorage.getItem(key)), null);
  const flat = (b) => ({ id: text(b.id), title: text(b.title || 'Ohne Titel'), kind: kindOf(b), updated: Number(b.updatedAt) || 0 });

  /* ---------- Hinweise ---------- */
  let toasts = null, nextToast = 0;
  const toastActions = new Map();
  function toast(message, opts) {
    const o = opts || {}, id = String(++nextToast);
    if (!toasts) {
      const root = document.createElement('div');
      toasts = Dom.mount(root, 'toasts', null, {
        'toast-timer': ({ ms, msg }) => { setTimeout(() => { if (msg.startsWith('gone:')) toastActions.delete(msg.slice(5)); void toasts.send(msg); }, ms); },
        'toast-act': (which) => { const run = toastActions.get(which); if (run) try { run(); } catch (e) { console.warn(e); } },
      });
      document.body.appendChild(root);
    }
    if (o.action?.label) toastActions.set(id, o.action.run);
    void toasts.send('show', { id, text: text(message), kind: text(o.kind), action: text(o.action?.label), timeout: Number(o.timeout) || 0, reduced: reducedMotion() });
    return () => void toasts.send('close:' + id);
  }
  api.toast = toast;

  /* ---------- Aktionen ---------- */
  const office = (kind) => () => call('createOfficeDoc', kind);
  const page = (name) => () => call('libraryPage', name);
  const scheme = (id, label) => () => {
    try { window.FederwerkThemes.setScheme(id); } catch { return; }
    call('syncSettingsPage');
    toast('Helligkeit: ' + label);
  };
  const ACTIONS = {
    'new-notebook': () => call('createNotebook'), 'new-doc': office('doc'), 'new-sheet': office('sheet'), 'new-slides': office('slides'), 'new-web': office('web'),
    'new-deck': () => call('createFlashDeck'), 'new-drawing': () => call('createDrawing'), 'new-folder': () => call('createFolderUI'), import: () => $('libraryImport')?.click(),
    'go-home': page('home'), 'go-folders': page('folders'), 'go-files': page('files'), 'go-activity': page('activity'),
    'go-timetable': () => window.FederwerkTimetable?.open(), 'go-iserv': () => window.FederwerkIserv?.open('folders'), 'go-settings': () => call('openSettingsPage'),
    'tool-chat': () => call('toggleHomeChat'), 'tool-learn': () => call('federwerkLearnOpen'), 'tool-graph': () => call('openGraphOverlay'), 'tool-craft': () => call('openCraftOverlay'),
    'tool-code': () => { location.href = 'code/index.html'; }, 'tool-md': () => { location.href = 'md.html'; }, 'tool-export': () => call('exportAllJSON'),
    'tool-print': () => window.print(), 'tool-keys': () => openShortcuts(),
    'scheme-light': scheme('light', 'Hell'), 'scheme-dark': scheme('dark', 'Dunkel'), 'scheme-auto': scheme('auto', 'Wie das System'),
  };
  function applyTheme(id) {
    const themes = window.FederwerkThemes, before = themes.current().id;
    themes.apply(id);
    const name = themes.list().find((t) => t.id === id)?.name || id;
    toast('Design: ' + name, before === id ? {} : { action: { label: 'Rückgängig', run: () => themes.apply(before) } });
  }
  /* Ziele aus Blood: "act:…", "doc:…", "folder:…", "palette", "learn". */
  function run(target) {
    const [what] = target.split(':', 1), id = target.slice(what.length + 1);
    if (what === 'act') { if (id.startsWith('theme-')) applyTheme(id.slice(6)); else ACTIONS[id]?.(); }
    else if (what === 'doc') { const b = book(id); if (b) call('openBookView', b.id); }
    else if (what === 'folder') { const f = folders().find((x) => text(x.id) === id); call('libraryPage', 'folders'); if (f) call('setActiveFolder', f.id); }
    else if (what === 'palette') openPalette();
    else if (what === 'learn') {
      const deck = books().find((b) => attempt(() => kindOf(b) === 'deck' && window.FederwerkFlashcards.deckStats(b, Date.now()).due > 0, false));
      if (deck) call('openDeckLearn', deck.id);
    }
  }

  /* ---------- Befehlspalette ---------- */
  const RECENT_KEY = 'fw-ux-commands';
  let palette = null;
  function buildPalette() {
    const root = document.createElement('dialog');
    palette = Dom.mount(root, 'palette', null, {
      'palette-find'(value) {
        const q = value.trim();
        const hits = q.length < 2 ? [] : attempt(() => window.GrimoireInkIndex.searchBooks(books(), q)
          .filter((m) => m.match && m.match !== 'none' && m.match !== 'title').map((m) => ({ id: text(m.book.id), snippet: text(m.snippet) })), []);
        return { fold: fold(value), hits };
      },
      'palette-scroll': (id) => $(id)?.scrollIntoView({ block: 'nearest' }),
      'palette-close': () => root.close(),
      'palette-used': (list) => attempt(() => localStorage.setItem(RECENT_KEY, list)),
      'palette-run'(target) {
        root.close();
        // Erst nach dem Schliessen, damit Folgedialoge den Fokus bekommen.
        setTimeout(() => { try { run(target); } catch (e) { console.warn('FederwerkUX: Aktion fehlgeschlagen', e); } }, 0);
      },
    });
    document.body.appendChild(root);
  }
  function openPalette(initial) {
    if (!palette) buildPalette();
    const root = palette.root;
    if (root.open) { root.close(); return; }
    try { root.showModal(); } catch { return; }
    const themes = attempt(() => {
      const current = window.FederwerkThemes.current().id;
      return window.FederwerkThemes.list().map((t) => ({
        id: text(t.id), name: text(t.name), active: t.id === current, swatches: (t.sw || []).map(text), fold: fold('Design: ' + t.name),
        foldKw: fold('theme farben aussehen ' + (t.desc || '') + ' Darstellung ' + (t.id === current ? 'aktiv' : '')),
      }));
    }, []);
    const used = stored(RECENT_KEY);
    void palette.send('open', {
      value: text(initial || ''), history: history(), used: Array.isArray(used) ? used.map(text) : [], themes,
      docs: books().map((b) => ({ ...flat(b), fold: fold(b.title || 'Ohne Titel'), folder: b.folderId ? text(attempt(() => window.GrimoireFolders.folderName(folders(), b.folderId), '')) : '' })),
      folders: folders().map((f) => ({ id: text(f.id), name: text(f.name || 'Ordner'), fold: fold(f.name || 'Ordner') })),
    });
    const input = $('fxPaletteInput');
    input.focus();
    input.select();
  }
  api.openPalette = openPalette;

  /* ---------- Tastenkuerzel ---------- */
  let sheet = null;
  function openShortcuts() {
    if (!sheet) {
      const root = document.createElement('dialog');
      sheet = Dom.mount(root, 'ux-fixed', { what: 'shortcuts', mod: MOD }, { 'ux-run': () => root.close() });
      document.body.appendChild(root);
    }
    if (!sheet.root.open) attempt(() => sheet.root.showModal());
  }
  api.openShortcuts = openShortcuts;

  const typing = (el) => !!el?.tagName && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable || !!el.closest?.('.excalidraw,[contenteditable="true"]'));
  const modalOpen = () => !!document.querySelector('dialog[open], .editor-overlay.active');
  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.altKey && !e.shiftKey && (e.key === 'k' || e.key === 'K')) {
      if (e.target?.closest?.('.excalidraw')) return; // Excalidraw fuegt damit Links ein
      e.preventDefault();
      openPalette();
      return;
    }
    if (mod || e.altKey || typing(e.target) || modalOpen()) return;
    if (e.key === '?') { e.preventDefault(); openShortcuts(); return; }
    if (e.key !== '/') return;
    e.preventDefault();
    const input = $('librarySearch');
    if ($('viewLibrary')?.classList.contains('active') && input) { input.focus(); input.select(); } else openPalette();
  });

  /* ---------- Startseite ---------- */
  let hero = null;
  function renderHero() {
    if (!hero) {
      const main = document.querySelector('#viewLibrary .library-main');
      if (!main) return;
      const own = { 'ux-run': run }, quick = document.createElement('div'), top = document.createElement('section');
      hero = Dom.mount(top, 'hero', null, own);
      Dom.mount(quick, 'ux-fixed', { what: 'quick', mod: MOD }, own);
      main.prepend(top, quick);
    }
    const all = books(), now = new Date(), list = all.map(flat);
    let pages = 0, due = 0;
    all.forEach((b, i) => {
      if (list[i].kind === 'notebook') pages += (b.pages || []).length;
      if (list[i].kind === 'deck') due += attempt(() => window.FederwerkFlashcards.deckStats(b, now.getTime()).due || 0, 0);
    });
    $('viewLibrary')?.classList.toggle('fx-empty', !all.length);
    void hero.send('stats', { docs: all.length, pages, due, hour: now.getHours(), mod: MOD, list, history: history(), date: now.toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' }) });
  }
  let lastPlace = '', enterTimer = 0;
  document.addEventListener('federwerk:library', (e) => B.whenReady(() => {
    try { renderHero(); } catch (err) { console.warn('FederwerkUX: Startseite', err); }
    // Einblenden nur beim Seitenwechsel: die Suche zeichnet bei jedem Tastendruck neu.
    const lib = $('viewLibrary');
    const place = e.detail?.page + '|' + (lib?.querySelector('#folderTrail')?.textContent || '');
    if (!lib || place === lastPlace) return;
    lastPlace = place;
    lib.classList.remove('fx-enter');
    void lib.offsetWidth;
    lib.classList.add('fx-enter');
    clearTimeout(enterTimer);
    enterTimer = setTimeout(() => lib.classList.remove('fx-enter'), 900);
  }));

  function decorateSearch() {
    const label = document.querySelector('.dash-search');
    if (!label || label.querySelector('.fx-kbd')) return;
    const root = document.createElement('button');
    Dom.mount(root, 'ux-fixed', { what: 'search-hint', mod: MOD }, { 'ux-run': () => openPalette($('librarySearch')?.value || '') });
    label.appendChild(root);
  }

  /* ---------- Einstellungen: Abschnittsnavigation ---------- */
  function watchSettings() {
    const overlay = $('settingsOverlay');
    if (!overlay || typeof MutationObserver === 'undefined') return;
    let nav = null, body = null, sections = [], wasOpen = false;
    const measure = (first) => void nav.send('scroll', {
      top: body.scrollTop, end: body.scrollTop + body.clientHeight >= body.scrollHeight - 4, first, tops: sections.map((s) => s.offsetTop - body.offsetTop),
    });
    function build() {
      body = overlay.querySelector('.settings-modal .settings-body');
      if (!body) return;
      if (!nav) {
        const root = document.createElement('nav');
        nav = Dom.mount(root, 'settings-nav', null, {
          'nav-go': (i) => body.scrollTo({ top: sections[i].offsetTop - body.offsetTop - 4, behavior: reducedMotion() ? 'auto' : 'smooth' }),
          'nav-center'(i) {
            const b = root.children[i];
            if (b && root.scrollWidth > root.clientWidth) root.scrollTo({ left: b.offsetLeft - root.clientWidth / 2 + b.offsetWidth / 2, behavior: 'auto' });
          },
        });
        body.before(root);
        body.addEventListener('scroll', () => measure(false), { passive: true });
      }
      sections = [...body.querySelectorAll('.settings-section')].filter((s) => s.querySelector('.settings-title') && !s.hidden && s.offsetParent);
      void nav.send('titles', { list: sections.map((s) => s.querySelector('.settings-title').textContent) });
      measure(true);
    }
    new MutationObserver(() => {
      const open = overlay.classList.contains('active');
      if (open && !wasOpen) try { build(); } catch (e) { console.warn(e); }
      wasOpen = open;
    }).observe(overlay, { attributes: true, attributeFilter: ['class'] });
  }

  /* ---------- Dateien in die Bibliothek ziehen ---------- */
  function bindDropImport() {
    const lib = $('viewLibrary');
    if (!lib) return;
    let zone = null;
    const hasFiles = (e) => !!e.dataTransfer?.types && [...e.dataTransfer.types].includes('Files');
    const active = () => !!zone && zone.root.classList.contains('is-active');
    window.addEventListener('dragenter', (e) => {
      if (!hasFiles(e) || !lib.classList.contains('active') || modalOpen()) return;
      if (!zone) {
        const root = document.createElement('div');
        zone = Dom.mount(root, 'ux-fixed', { what: 'drop', mod: MOD });
        document.body.appendChild(root);
      }
      void zone.send('drag-in');
    });
    window.addEventListener('dragleave', (e) => { if (zone && hasFiles(e)) void zone.send('drag-out'); });
    window.addEventListener('dragover', (e) => { if (active() && hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
    window.addEventListener('drop', (e) => {
      if (!active()) return;
      e.preventDefault();
      void zone.send('drag-end');
      const files = e.dataTransfer?.files;
      if (!files?.length || typeof window.importLibraryFiles !== 'function') return;
      toast(plural(files.length, 'Datei wird', 'Dateien werden') + ' importiert …');
      Promise.resolve(window.importLibraryFiles({ files, value: '' })).catch((err) => { console.warn(err); toast('Import fehlgeschlagen.', { kind: 'error' }); });
    });
  }

  /* ---------- Dokumentkarten: Tastatur und Rechtsklick (die Karten gehoeren app.js) ---------- */
  function bindCards() {
    const grid = $('libraryGrid');
    if (!grid) return;
    const CARD = '.notebook-cover[data-book-id]';
    function focusable() {
      for (const card of grid.querySelectorAll(CARD + ':not([tabindex])')) {
        card.tabIndex = 0;
        card.setAttribute('role', 'link');
        const title = card.querySelector('.notebook-title');
        if (title) card.setAttribute('aria-label', title.textContent.trim() + ' öffnen');
      }
    }
    document.addEventListener('federwerk:library', focusable);
    focusable();
    grid.addEventListener('keydown', (e) => {
      const card = e.target;
      if (!card.classList?.contains('notebook-cover')) return;
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); card.click(); return; }
      const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (!step) return;
      const cards = [...grid.querySelectorAll(CARD)], next = cards[cards.indexOf(card) + step];
      if (next) { e.preventDefault(); next.focus(); }
    });
    grid.addEventListener('contextmenu', (e) => {
      const button = e.target.closest?.(CARD)?.querySelector('.notebook-menu-btn');
      if (button) { e.preventDefault(); call('toggleNotebookMenu', button); }
    });
  }

  window.addEventListener('offline', () => toast('Offline – deine Änderungen bleiben auf diesem Gerät gespeichert.', { kind: 'warn', timeout: 5000 }));
  window.addEventListener('online', () => toast('Wieder online.'));

  function init() {
    for (const part of [decorateSearch, watchSettings, bindDropImport, bindCards]) try { part(); } catch (e) { console.warn(e); }
    document.querySelectorAll('kbd[data-fx-mod]').forEach((k) => { k.textContent = k.textContent.replace('Strg', MOD); });
    try { renderHero(); } catch (e) { console.warn(e); }
  }
  const start = () => B.whenReady(init);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
