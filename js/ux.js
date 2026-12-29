/* Federwerk – UX-Schicht (js/ux.js)
 *
 * Bedienkomfort, der quer ueber die App liegt und keine eigenen Daten haelt:
 *   - Befehlspalette (Strg/⌘+K): Dokumente, Ordner, Inhalte und Aktionen
 *   - Startseite: Begruessung, Kennzahlen, Schnellstart-Kacheln
 *   - Tastenkuerzel-Uebersicht (?), "/" springt in die Suche
 *   - Hinweise (Toasts), Online/Offline-Rueckmeldung
 *   - Dateien per Drag & Drop in die Bibliothek importieren
 *   - Abschnittsnavigation in den Einstellungen
 *
 * Laeuft nach js/app.js und greift nur ueber dessen globale Funktionen zu.
 * Jeder Zugriff ist abgesichert: fehlt ein Modul, bleibt der Rest nutzbar.
 * Die reinen Helfer (Treffer-Bewertung, Begruessung) sind DOM-frei und per
 * module.exports testbar (tests/ux.test.js).
 */
(function () {
  'use strict';

  /* ---------- DOM-freie Helfer ---------- */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  /* Umlaute und Akzente angleichen, damit "uber" auch "Über" findet. */
  function fold(s) {
    return String(s == null ? '' : s).toLowerCase()
      .replace(/ß/g, 'ss').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  }
  /* Bewertet einen Suchbegriff gegen einen Text. Jedes Wort der Anfrage muss
   * vorkommen: als Wortanfang (beste Wertung), irgendwo im Text oder notfalls
   * als Buchstabenfolge (strict: nur Wortanfaenge). Liefert null ohne Treffer, sonst { score, ranges }
   * mit den zu markierenden Zeichenbereichen im Originaltext. */
  function score(query, text, strict) {
    var q = fold(query).trim();
    var t = fold(text);
    if (!q) return { score: 0, ranges: [] };
    if (!t) return null;
    var total = 0, ranges = [];
    var words = q.split(/\s+/);
    for (var w = 0; w < words.length; w++) {
      var word = words[w];
      var at = t.indexOf(word);
      if (at >= 0) {
        var best = at, starts = at === 0 || /[\s\-–_/.(„"]/.test(t[at - 1]);
        // Einen Treffer am Wortanfang bevorzugen, falls es spaeter einen gibt.
        for (var from = at; !starts && from >= 0; from = t.indexOf(word, from + 1)) {
          if (from === 0 || /[\s\-–_/.(„"]/.test(t[from - 1])) { best = from; starts = true; }
        }
        if (strict && !starts) return null;
        total += (starts ? 100 : 60) + (best === 0 ? 25 : 0) + Math.max(0, 20 - best) + word.length * 2;
        ranges.push([best, best + word.length]);
        continue;
      }
      // Buchstabenfolge: nur fuer Woerter ab drei Zeichen, sonst trifft alles.
      if (strict || word.length < 3) return null;
      var pos = -1, first = -1, gaps = 0, hit = [];
      for (var i = 0; i < word.length; i++) {
        var next = t.indexOf(word[i], pos + 1);
        if (next < 0) return null;
        if (first < 0) {
          // Die Folge muss an einem Wortanfang beginnen, sonst trifft fast alles.
          while (next > 0 && !/[\s\-–_/.(„"]/.test(t[next - 1])) { next = t.indexOf(word[i], next + 1); if (next < 0) return null; }
          first = next;
        }
        if (pos >= 0) gaps += next - pos - 1;
        hit.push([next, next + 1]);
        pos = next;
      }
      if (gaps > word.length) return null;
      total += Math.max(5, 40 - gaps * 3);
      ranges = ranges.concat(hit);
    }
    return { score: total - Math.min(15, t.length / 12), ranges: mergeRanges(ranges) };
  }
  function mergeRanges(ranges) {
    var sorted = ranges.slice().sort(function (a, b) { return a[0] - b[0]; });
    var out = [];
    for (var i = 0; i < sorted.length; i++) {
      var last = out[out.length - 1];
      if (last && sorted[i][0] <= last[1]) last[1] = Math.max(last[1], sorted[i][1]);
      else out.push([sorted[i][0], sorted[i][1]]);
    }
    return out;
  }
  /* fold() kann Laengen aendern (ß -> ss). Nur markieren, wenn die Laenge
   * gleich geblieben ist; sonst den Text unmarkiert ausgeben. */
  function mark(text, ranges) {
    text = String(text == null ? '' : text);
    if (!ranges || !ranges.length || fold(text).length !== text.length) return esc(text);
    var out = '', at = 0;
    for (var i = 0; i < ranges.length; i++) {
      out += esc(text.slice(at, ranges[i][0])) + '<mark>' + esc(text.slice(ranges[i][0], ranges[i][1])) + '</mark>';
      at = ranges[i][1];
    }
    return out + esc(text.slice(at));
  }
  function greeting(date) {
    var h = (date || new Date()).getHours();
    if (h >= 5 && h < 11) return 'Guten Morgen';
    if (h >= 11 && h < 18) return 'Guten Tag';
    return 'Guten Abend';
  }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }

  var api = { score: score, mark: mark, fold: fold, greeting: greeting, plural: plural };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  window.FederwerkUX = api;

  /* ---------- Zugriff auf die App ---------- */
  var $ = function (id) { return document.getElementById(id); };
  var isMac = /Mac|iPhone|iPad/.test(navigator.platform || '');
  var MOD = isMac ? '⌘' : 'Strg';
  function app(name) { try { return typeof window[name] === 'function' ? window[name] : null; } catch (e) { return null; } }
  function call(name) {
    var fn = app(name);
    if (!fn) return undefined;
    try { return fn.apply(window, Array.prototype.slice.call(arguments, 1)); }
    catch (e) { console.warn('FederwerkUX: ' + name + ' fehlgeschlagen', e); return undefined; }
  }
  /* `state` ist eine globale let-Bindung aus app.js, kein window-Feld. */
  function books() { try { return (typeof state !== 'undefined' && state && state.books) || []; } catch (e) { return []; } }
  function folders() { try { return (typeof state !== 'undefined' && state && state.folders) || []; } catch (e) { return []; } }
  function kindOf(b) { return call('bookKind', b) || 'notebook'; }
  var KIND_LABEL = { doc: 'Text', sheet: 'Tabelle', slides: 'Präsentation', web: 'Webseite', deck: 'Karteikarten', drawing: 'Zeichnung', notebook: 'Notizbuch' };
  var KIND_ICON = { doc: 'i-solid-doc', sheet: 'i-solid-calc', slides: 'i-solid-slides', web: 'i-solid-monitor', deck: 'i-copy', drawing: 'i-brush', notebook: 'i-solid-pen' };
  function icon(id) { return '<svg class="ico" aria-hidden="true"><use href="#' + id + '"/></svg>'; }
  function reducedMotion() { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; } }
  function store(key, value) {
    try {
      if (value === undefined) return JSON.parse(localStorage.getItem(key));
      localStorage.setItem(key, JSON.stringify(value));
    } catch (e) { /* Privatmodus: nur fuer diese Sitzung */ }
    return null;
  }

  /* ---------- Hinweise (Toasts) ---------- */
  var toastHost = null;
  function toast(text, opts) {
    opts = opts || {};
    if (!toastHost) {
      toastHost = document.createElement('div');
      toastHost.id = 'fxToasts';
      toastHost.className = 'no-print';
      toastHost.setAttribute('role', 'status');
      toastHost.setAttribute('aria-live', 'polite');
      document.body.appendChild(toastHost);
    }
    var el = document.createElement('div');
    el.className = 'fx-toast' + (opts.kind ? ' fx-toast--' + opts.kind : '');
    var label = document.createElement('span');
    label.textContent = text;
    el.appendChild(label);
    var timer = 0;
    function close() {
      clearTimeout(timer);
      if (!el.isConnected) return;
      el.classList.add('is-leaving');
      setTimeout(function () { el.remove(); }, reducedMotion() ? 0 : 180);
    }
    if (opts.action && opts.action.label) {
      var button = document.createElement('button');
      button.type = 'button';
      button.textContent = opts.action.label;
      button.onclick = function () { close(); try { opts.action.run(); } catch (e) { console.warn(e); } };
      el.appendChild(button);
    }
    // Hoechstens drei gleichzeitig; aeltere weichen.
    while (toastHost.children.length >= 3) toastHost.firstChild.remove();
    toastHost.appendChild(el);
    timer = setTimeout(close, opts.timeout || (opts.action ? 6500 : 3200));
    return close;
  }
  api.toast = toast;

  /* ---------- Aktionen der Befehlspalette ---------- */
  function goLibrary(page) { return function () { call('libraryPage', page); }; }
  function newOffice(kind) { return function () { call('createOfficeDoc', kind); }; }
  function setScheme(s, label) {
    return function () {
      try { window.FederwerkThemes.setScheme(s); } catch (e) { return; }
      call('syncSettingsPage');
      toast('Helligkeit: ' + label);
    };
  }
  function actions() {
    var list = [
      { id: 'new-notebook', group: 'Erstellen', title: 'Neues Notizbuch', hint: 'Handschrift, Skizzen, PDF', icon: 'i-solid-pen', kw: 'heft buch schreiben anlegen', run: function () { call('createNotebook'); } },
      { id: 'new-doc', group: 'Erstellen', title: 'Neues Textdokument', icon: 'i-solid-doc', kw: 'word office schreiben', run: newOffice('doc') },
      { id: 'new-sheet', group: 'Erstellen', title: 'Neue Tabelle', icon: 'i-solid-calc', kw: 'excel office rechnen', run: newOffice('sheet') },
      { id: 'new-slides', group: 'Erstellen', title: 'Neue Präsentation', icon: 'i-solid-slides', kw: 'powerpoint folien vortrag', run: newOffice('slides') },
      { id: 'new-web', group: 'Erstellen', title: 'Neue Webseite', icon: 'i-solid-monitor', kw: 'html', run: newOffice('web') },
      { id: 'new-deck', group: 'Erstellen', title: 'Neue Karteikarten', icon: 'i-copy', kw: 'deck lernen vokabeln anki', run: function () { call('createFlashDeck'); } },
      { id: 'new-drawing', group: 'Erstellen', title: 'Neue Zeichnung', hint: 'Excalidraw', icon: 'i-brush', kw: 'skizze diagramm', run: function () { call('createDrawing'); } },
      { id: 'new-folder', group: 'Erstellen', title: 'Neuer Ordner', icon: 'i-folder', kw: 'arbeitsbereich', run: function () { call('createFolderUI'); } },
      { id: 'import', group: 'Erstellen', title: 'Dateien importieren', hint: 'PDF, GoodNotes, Office, Bilder', icon: 'i-file-down', kw: 'hochladen öffnen upload', run: function () { var i = $('libraryImport'); if (i) i.click(); } },

      { id: 'go-home', group: 'Gehe zu', title: 'Startseite', icon: 'i-solid-home', kw: 'dashboard übersicht', run: goLibrary('home') },
      { id: 'go-folders', group: 'Gehe zu', title: 'Arbeitsbereiche', icon: 'i-outline-folder', kw: 'ordner', run: goLibrary('folders') },
      { id: 'go-files', group: 'Gehe zu', title: 'Alle Dateien', icon: 'i-outline-file', kw: 'dokumente bibliothek', run: goLibrary('files') },
      { id: 'go-activity', group: 'Gehe zu', title: 'Aktivität', icon: 'i-chart', kw: 'verlauf zuletzt', run: goLibrary('activity') },
      { id: 'go-timetable', group: 'Gehe zu', title: 'Stundenplan', icon: 'i-calendar', kw: 'webuntis schule', run: function () { try { window.FederwerkTimetable.open(); } catch (e) { /* optional */ } } },
      { id: 'go-iserv', group: 'Gehe zu', title: 'IServ', icon: 'i-chat', kw: 'schule dateien', run: function () { try { window.FederwerkIserv.open('folders'); } catch (e) { /* optional */ } } },
      { id: 'go-settings', group: 'Gehe zu', title: 'Einstellungen', icon: 'i-outline-gear', kw: 'optionen konto', run: function () { call('openSettingsPage'); } },

      { id: 'tool-chat', group: 'Werkzeuge', title: 'KI-Chat öffnen', icon: 'i-chat', kw: 'assistent fragen ai', run: function () { call('toggleHomeChat'); } },
      { id: 'tool-learn', group: 'Werkzeuge', title: 'Lernen', hint: 'Quiz-Missionen', icon: 'i-solid-bolt', kw: 'quiz xp streak', run: function () { call('federwerkLearnOpen'); } },
      { id: 'tool-graph', group: 'Werkzeuge', title: 'Graph-Ansicht', hint: 'Verknüpfungen zwischen Dokumenten', icon: 'i-grip-tools', kw: 'links netz wikilink', run: function () { call('openGraphOverlay'); } },
      { id: 'tool-craft', group: 'Werkzeuge', title: 'ArtCraft-Apps', icon: 'i-solid-image', kw: 'design foto pdf video', run: function () { call('openCraftOverlay'); } },
      { id: 'tool-code', group: 'Werkzeuge', title: 'Code-Editor', icon: 'i-text', kw: 'programmieren python java', run: function () { location.href = 'code/index.html'; } },
      { id: 'tool-md', group: 'Werkzeuge', title: 'Markdown-Editor', icon: 'i-pen-square', kw: 'md text', run: function () { location.href = 'md.html'; } },
      { id: 'tool-export', group: 'Werkzeuge', title: 'Alles als JSON exportieren', icon: 'i-file-down', kw: 'backup sicherung', run: function () { call('exportAllJSON'); } },
      { id: 'tool-print', group: 'Werkzeuge', title: 'Drucken / als PDF sichern', icon: 'i-file-down', kw: 'pdf', run: function () { window.print(); } },
      { id: 'tool-keys', group: 'Werkzeuge', title: 'Tastenkürzel anzeigen', hint: '?', icon: 'i-help', kw: 'shortcuts hilfe tastatur', run: openShortcuts },

      { id: 'scheme-light', group: 'Darstellung', title: 'Helles Design', icon: 'i-solid-sun', kw: 'light tag', run: setScheme('light', 'Hell') },
      { id: 'scheme-dark', group: 'Darstellung', title: 'Dunkles Design', icon: 'i-solid-monitor', kw: 'dark nacht', run: setScheme('dark', 'Dunkel') },
      { id: 'scheme-auto', group: 'Darstellung', title: 'Helligkeit wie das System', icon: 'i-solid-refresh', kw: 'auto automatisch', run: setScheme('auto', 'Wie das System') }
    ];
    try {
      var themes = window.FederwerkThemes.list();
      var current = window.FederwerkThemes.current().id;
      themes.forEach(function (t) {
        list.push({
          id: 'theme-' + t.id, group: 'Darstellung', title: 'Design: ' + t.name, hint: t.id === current ? 'aktiv' : '',
          icon: 'i-brush', kw: 'theme farben aussehen ' + (t.desc || ''), swatches: t.sw,
          run: function () {
            var before = window.FederwerkThemes.current().id;
            window.FederwerkThemes.apply(t.id);
            toast('Design: ' + t.name, before === t.id ? {} : { action: { label: 'Rückgängig', run: function () { window.FederwerkThemes.apply(before); } } });
          }
        });
      });
    } catch (e) { /* Theme-System optional */ }
    return list;
  }

  /* ---------- Befehlspalette ---------- */
  var RECENT_KEY = 'fw-ux-commands';
  var palette = null, paletteInput = null, paletteList = null, paletteRows = [], paletteIndex = 0;
  function recentDocs(limit) {
    var all = books();
    var byId = {};
    all.forEach(function (b) { byId[b.id] = b; });
    var out = [], seen = {};
    var history = call('openHistory') || [];
    history.forEach(function (row) { if (byId[row.id] && !seen[row.id]) { seen[row.id] = 1; out.push(byId[row.id]); } });
    all.slice().sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); })
      .forEach(function (b) { if (!seen[b.id]) { seen[b.id] = 1; out.push(b); } });
    return out.slice(0, limit);
  }
  function docRow(b, ranges, snippet) {
    var kind = kindOf(b);
    var folder = '';
    try { folder = b.folderId ? window.GrimoireFolders.folderName(folders(), b.folderId) : ''; } catch (e) { folder = ''; }
    return {
      group: snippet ? 'Im Inhalt' : 'Dokumente', icon: KIND_ICON[kind], kind: kind,
      html: mark(b.title || 'Ohne Titel', ranges), sub: snippet || [KIND_LABEL[kind], folder].filter(Boolean).join(' · '),
      run: function () { call('openBookView', b.id); }
    };
  }
  function paletteResults(query) {
    var q = query.trim();
    var acts = actions();
    var rows = [];
    if (!q) {
      recentDocs(5).forEach(function (b) { var r = docRow(b); r.group = 'Zuletzt'; rows.push(r); });
      var used = store(RECENT_KEY) || [];
      var top = used.map(function (id) { return acts.filter(function (a) { return a.id === id; })[0]; }).filter(Boolean);
      ['new-notebook', 'new-doc', 'import', 'go-files', 'go-settings', 'tool-keys'].forEach(function (id) {
        var a = acts.filter(function (x) { return x.id === id; })[0];
        if (a && top.indexOf(a) < 0) top.push(a);
      });
      top.slice(0, 7).forEach(function (a) { rows.push(actionRow(a, null, 'Vorschläge')); });
      return rows;
    }
    var scored = [];
    books().forEach(function (b) {
      var m = score(q, b.title || 'Ohne Titel');
      if (m) scored.push({ s: m.score + 12, row: docRow(b, m.ranges), id: b.id });
    });
    folders().forEach(function (f) {
      var m = score(q, f.name || 'Ordner');
      if (m) scored.push({
        s: m.score + 6, row: {
          group: 'Ordner', icon: 'i-folder', html: mark(f.name || 'Ordner', m.ranges), sub: 'Ordner',
          run: function () { call('libraryPage', 'folders'); call('setActiveFolder', f.id); }
        }
      });
    });
    acts.forEach(function (a) {
      var m = score(q, a.title);
      var k = m ? null : score(q, a.kw + ' ' + a.group + ' ' + (a.hint || ''), true);
      if (m) scored.push({ s: m.score, row: actionRow(a, m.ranges) });
      else if (k) scored.push({ s: k.score * 0.5, row: actionRow(a) });
    });
    scored.sort(function (a, b) { return b.s - a.s; });
    var order = ['Dokumente', 'Ordner', 'Erstellen', 'Gehe zu', 'Werkzeuge', 'Darstellung'];
    var groups = {};
    scored.slice(0, 40).forEach(function (x) { (groups[x.row.group] = groups[x.row.group] || []).push(x); });
    // Gruppen nach ihrem besten Treffer ordnen, innerhalb nach Wertung.
    order.filter(function (g) { return groups[g]; })
      .sort(function (a, b) { return groups[b][0].s - groups[a][0].s; })
      .forEach(function (g) { groups[g].slice(0, 8).forEach(function (x) { rows.push(x.row); }); });
    // Volltext: Handschrift-Index und getippter Text, ohne reine Titeltreffer.
    if (q.length >= 2) {
      try {
        var titled = {};
        scored.forEach(function (x) { if (x.id) titled[x.id] = 1; });
        window.GrimoireInkIndex.searchBooks(books(), q).filter(function (m) {
          return m.match && m.match !== 'none' && m.match !== 'title' && !titled[m.book.id];
        }).slice(0, 5).forEach(function (m) { rows.push(docRow(m.book, null, m.snippet || 'Treffer im Inhalt')); });
      } catch (e) { /* Index optional */ }
    }
    return rows;
  }
  function actionRow(a, ranges, group) {
    return {
      group: group || a.group, icon: a.icon, html: mark(a.title, ranges), sub: a.hint || '', swatches: a.swatches,
      run: function () {
        var used = (store(RECENT_KEY) || []).filter(function (id) { return id !== a.id; });
        used.unshift(a.id);
        store(RECENT_KEY, used.slice(0, 5));
        a.run();
      }
    };
  }
  function buildPalette() {
    palette = document.createElement('dialog');
    palette.id = 'fxPalette';
    palette.className = 'fx-palette no-print';
    palette.setAttribute('aria-label', 'Befehlspalette');
    palette.innerHTML = '<div class="fx-palette-box">'
      + '<label class="fx-palette-field">' + icon('i-solid-search')
      + '<input id="fxPaletteInput" type="text" role="combobox" aria-expanded="true" aria-controls="fxPaletteList" aria-autocomplete="list" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Dokumente, Befehle, Designs …">'
      + '<kbd>Esc</kbd></label>'
      + '<div id="fxPaletteList" class="fx-palette-list" role="listbox" aria-label="Ergebnisse"></div>'
      + '<footer class="fx-palette-foot"><span><kbd>↑</kbd><kbd>↓</kbd> wählen</span><span><kbd>↵</kbd> öffnen</span><span class="fx-palette-count" aria-live="polite"></span></footer>'
      + '</div>';
    document.body.appendChild(palette);
    paletteInput = palette.querySelector('input');
    paletteList = palette.querySelector('.fx-palette-list');
    paletteInput.addEventListener('input', function () { renderPalette(); });
    palette.addEventListener('click', function (e) { if (e.target === palette) palette.close(); });
    palette.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.stopPropagation(); return; } // Dialog schliesst selbst, darunterliegende Overlays bleiben offen
      var move = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
      if (move) { e.preventDefault(); selectRow((paletteIndex + move + paletteRows.length) % (paletteRows.length || 1), true); return; }
      if (e.key === 'Home' && !paletteInput.value) { e.preventDefault(); selectRow(0, true); return; }
      if (e.key === 'End' && !paletteInput.value) { e.preventDefault(); selectRow(paletteRows.length - 1, true); return; }
      if (e.key === 'Enter') { e.preventDefault(); runRow(paletteIndex); }
    });
    paletteList.addEventListener('click', function (e) {
      var el = e.target.closest('[data-row]');
      if (el) runRow(Number(el.dataset.row));
    });
    paletteList.addEventListener('pointermove', function (e) {
      var el = e.target.closest('[data-row]');
      if (el && Number(el.dataset.row) !== paletteIndex) selectRow(Number(el.dataset.row), false);
    });
  }
  function renderPalette() {
    paletteRows = paletteResults(paletteInput.value);
    var html = '', group = null;
    paletteRows.forEach(function (row, i) {
      if (row.group !== group) { group = row.group; html += '<div class="fx-palette-group" role="presentation">' + esc(group) + '</div>'; }
      html += '<div class="fx-palette-row" role="option" id="fxRow' + i + '" data-row="' + i + '"' + (row.kind ? ' data-kind="' + row.kind + '"' : '') + ' aria-selected="false">'
        + '<i>' + icon(row.icon || 'i-outline-file') + '</i>'
        + '<span class="fx-palette-title">' + row.html + (row.sub ? '<small>' + esc(row.sub) + '</small>' : '') + '</span>'
        + (row.swatches ? '<span class="fx-swatches" aria-hidden="true">' + row.swatches.map(function (c) { return '<b style="background:' + esc(c) + '"></b>'; }).join('') + '</span>' : '')
        + '<kbd aria-hidden="true">↵</kbd></div>';
    });
    if (!paletteRows.length) {
      html = '<div class="fx-palette-empty">' + icon('i-solid-search') + '<b>Nichts gefunden</b><span>Kein Dokument und kein Befehl passt zu „' + esc(paletteInput.value.trim().slice(0, 60)) + '“.</span></div>';
    }
    paletteList.innerHTML = html;
    palette.querySelector('.fx-palette-count').textContent = paletteRows.length ? plural(paletteRows.length, 'Ergebnis', 'Ergebnisse') : '';
    selectRow(0, true);
  }
  function selectRow(i, scroll) {
    paletteIndex = Math.max(0, Math.min(i, paletteRows.length - 1));
    var rows = paletteList.querySelectorAll('[data-row]');
    for (var k = 0; k < rows.length; k++) rows[k].setAttribute('aria-selected', k === paletteIndex ? 'true' : 'false');
    var active = rows[paletteIndex];
    if (active) {
      paletteInput.setAttribute('aria-activedescendant', active.id);
      if (scroll) active.scrollIntoView({ block: 'nearest' });
    } else paletteInput.removeAttribute('aria-activedescendant');
  }
  function runRow(i) {
    var row = paletteRows[i];
    if (!row) return;
    palette.close();
    // Erst nach dem Schliessen ausfuehren, damit Folgedialoge den Fokus bekommen.
    setTimeout(function () { try { row.run(); } catch (e) { console.warn('FederwerkUX: Aktion fehlgeschlagen', e); } }, 0);
  }
  function openPalette(initial) {
    if (!palette) buildPalette();
    if (palette.open) { palette.close(); return; }
    paletteInput.value = initial || '';
    try { palette.showModal(); } catch (e) { return; }
    renderPalette();
    paletteInput.focus();
    paletteInput.select();
  }
  api.openPalette = openPalette;

  /* ---------- Tastenkuerzel-Uebersicht ---------- */
  var sheet = null;
  var SHORTCUTS = [
    ['Überall', [[MOD + ' K', 'Befehlspalette: suchen und Befehle ausführen'], ['/', 'Suche in der Bibliothek'], ['?', 'Diese Übersicht'], ['Esc', 'Dialog oder Menü schließen']]],
    ['Notizbuch', [['P', 'Stift'], ['L', 'Laserpointer'], ['Bild ↑ / ↓', 'Seite zurück / vor'], ['Pos1 / Ende', 'Erste / letzte Seite'], [MOD + ' + Mausrad', 'Seite zoomen']]],
    ['Geteilte Ansicht', [[MOD + ' ⇧ B', 'Zweites Dokument daneben öffnen'], [MOD + ' Alt ← / →', 'Linken / rechten Bereich aktivieren']]],
    ['Texte', [[MOD + ' B / I / U', 'Fett / kursiv / unterstrichen'], [MOD + ' S', 'Dokument sofort sichern'], [MOD + ' ↵', 'Texteditor übernehmen und schließen']]]
  ];
  function openShortcuts() {
    if (!sheet) {
      sheet = document.createElement('dialog');
      sheet.id = 'fxShortcuts';
      sheet.className = 'fx-sheet no-print';
      sheet.setAttribute('aria-labelledby', 'fxShortcutsTitle');
      sheet.innerHTML = '<header><h2 id="fxShortcutsTitle">Tastenkürzel</h2><button type="button" class="fx-icon-btn" aria-label="Schließen">✕</button></header>'
        + '<div class="fx-sheet-body">' + SHORTCUTS.map(function (group) {
          return '<section><h3>' + esc(group[0]) + '</h3><dl>' + group[1].map(function (row) {
            return '<div><dt>' + row[0].split(' ').map(function (k) { return /^[+/]$/.test(k) && row[0].length > 1 ? '<span>' + esc(k) + '</span>' : '<kbd>' + esc(k) + '</kbd>'; }).join('') + '</dt><dd>' + esc(row[1]) + '</dd></div>';
          }).join('') + '</dl></section>';
        }).join('') + '</div>';
      document.body.appendChild(sheet);
      sheet.querySelector('button').onclick = function () { sheet.close(); };
      sheet.addEventListener('click', function (e) { if (e.target === sheet) sheet.close(); });
      sheet.addEventListener('keydown', function (e) { if (e.key === 'Escape') e.stopPropagation(); });
    }
    if (!sheet.open) { try { sheet.showModal(); } catch (e) { /* ignore */ } }
  }
  api.openShortcuts = openShortcuts;

  function typingTarget(el) {
    if (!el || !el.tagName) return false;
    return /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable || !!(el.closest && el.closest('.excalidraw,[contenteditable="true"]'));
  }
  function anyModalOpen() {
    return !!document.querySelector('dialog[open], .editor-overlay.active');
  }
  document.addEventListener('keydown', function (e) {
    if (e.defaultPrevented) return;
    var mod = e.ctrlKey || e.metaKey;
    if (mod && !e.altKey && !e.shiftKey && (e.key === 'k' || e.key === 'K')) {
      // Excalidraw nutzt Strg+K selbst (Link einfuegen).
      if (e.target && e.target.closest && e.target.closest('.excalidraw')) return;
      e.preventDefault();
      openPalette();
      return;
    }
    if (mod || e.altKey || typingTarget(e.target) || anyModalOpen()) return;
    if (e.key === '?') { e.preventDefault(); openShortcuts(); return; }
    if (e.key === '/') {
      var lib = $('viewLibrary'), input = $('librarySearch');
      if (lib && lib.classList.contains('active') && input) { e.preventDefault(); input.focus(); input.select(); }
      else { e.preventDefault(); openPalette(); }
    }
  });

  /* ---------- Startseite: Begruessung und Schnellstart ---------- */
  var QUICK = [
    { title: 'Notizbuch', sub: 'Handschrift', icon: 'i-solid-pen', hue: 24, run: function () { call('createNotebook'); } },
    { title: 'Text', sub: 'Dokument', icon: 'i-solid-doc', hue: 214, run: newOffice('doc') },
    { title: 'Tabelle', sub: 'Rechnen', icon: 'i-solid-calc', hue: 142, run: newOffice('sheet') },
    { title: 'Präsentation', sub: 'Folien', icon: 'i-solid-slides', hue: 4, run: newOffice('slides') },
    { title: 'Karteikarten', sub: 'Lernen', icon: 'i-copy', hue: 42, run: function () { call('createFlashDeck'); } },
    { title: 'Importieren', sub: 'PDF & mehr', icon: 'i-file-down', hue: 262, run: function () { var i = $('libraryImport'); if (i) i.click(); } }
  ];
  var hero = null, quick = null;
  function buildHero() {
    var main = document.querySelector('#viewLibrary .library-main');
    if (!main) return false;
    hero = document.createElement('section');
    hero.id = 'fxHero';
    hero.className = 'fx-hero';
    hero.setAttribute('aria-label', 'Übersicht');
    hero.innerHTML = '<div class="fx-hero-copy"><p class="fx-hero-date"></p><h1></h1><p class="fx-hero-sub"></p><div class="fx-hero-cta"></div></div>'
      + '<svg class="fx-hero-feather" viewBox="0 0 64 64" aria-hidden="true"><path d="M8 56C13 34 27 14 53 6c4 21-6 40-31 47 4-7 10-14 17-20-10 5-20 12-31 23Z"/><path d="M7 58C18 41 31 27 48 14" fill="none" stroke-width="1.6" stroke-linecap="round"/></svg>';
    quick = document.createElement('div');
    quick.id = 'fxQuick';
    quick.className = 'fx-quick';
    quick.setAttribute('role', 'group');
    quick.setAttribute('aria-label', 'Schnell erstellen');
    QUICK.forEach(function (item, i) {
      var b = document.createElement('button');
      b.type = 'button';
      b.style.setProperty('--hue', item.hue);
      b.style.setProperty('--i', i);
      b.innerHTML = '<i>' + icon(item.icon) + '</i><span><b>' + esc(item.title) + '</b><small>' + esc(item.sub) + '</small></span>';
      b.onclick = item.run;
      quick.appendChild(b);
    });
    main.prepend(hero, quick);
    return true;
  }
  function renderHero() {
    if (!hero && !buildHero()) return;
    var all = books();
    var now = new Date();
    var pages = 0, due = 0;
    var lib = $('viewLibrary');
    if (lib) lib.classList.toggle('fx-empty', !all.length);
    all.forEach(function (b) {
      var kind = kindOf(b);
      if (kind === 'notebook') pages += (b.pages || []).length;
      if (kind === 'deck') { try { due += window.FederwerkFlashcards.deckStats(b, now.getTime()).due || 0; } catch (e) { /* optional */ } }
    });
    hero.querySelector('.fx-hero-date').textContent = now.toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' });
    hero.querySelector('h1').textContent = greeting(now);
    var sub = hero.querySelector('.fx-hero-sub');
    if (!all.length) sub.textContent = 'Dein Notizbuch ist noch leer. Leg los – alles bleibt auf diesem Gerät, bis du dich anmeldest.';
    else {
      var parts = [plural(all.length, 'Dokument', 'Dokumente')];
      if (pages) parts.push(plural(pages, 'Seite', 'Seiten'));
      sub.innerHTML = esc(parts.join(' · ')) + (due ? ' · <b>' + esc(plural(due, 'Karte', 'Karten')) + ' fällig</b>' : '');
    }
    var cta = hero.querySelector('.fx-hero-cta');
    cta.replaceChildren();
    var last = recentDocs(1)[0];
    var primary = document.createElement('button');
    primary.type = 'button';
    primary.className = 'fx-btn fx-btn--primary';
    if (last) {
      primary.innerHTML = icon(KIND_ICON[kindOf(last)]) + '<span>Weiter mit <b></b></span>';
      primary.querySelector('b').textContent = last.title || 'Ohne Titel';
      primary.onclick = function () { call('openBookView', last.id); };
    } else {
      primary.innerHTML = icon('i-solid-pen') + '<span>Erstes Notizbuch anlegen</span>';
      primary.onclick = function () { call('createNotebook'); };
    }
    var search = document.createElement('button');
    search.type = 'button';
    search.className = 'fx-btn';
    search.innerHTML = icon('i-solid-search') + '<span>Suchen &amp; Befehle</span><kbd>' + MOD + ' K</kbd>';
    search.onclick = function () { openPalette(); };
    cta.append(primary, search);
    if (due) {
      var learn = document.createElement('button');
      learn.type = 'button';
      learn.className = 'fx-btn';
      learn.innerHTML = icon('i-copy') + '<span>' + esc(plural(due, 'Karte', 'Karten')) + ' lernen</span>';
      learn.onclick = function () {
        var deck = books().filter(function (b) {
          try { return kindOf(b) === 'deck' && window.FederwerkFlashcards.deckStats(b, Date.now()).due > 0; } catch (e) { return false; }
        })[0];
        if (deck) call('openDeckLearn', deck.id);
      };
      cta.append(learn);
    }
  }
  var lastPlace = '';
  document.addEventListener('federwerk:library', function (e) {
    try { renderHero(); } catch (err) { console.warn('FederwerkUX: Startseite', err); }
    // Einblend-Animation nur beim Seitenwechsel, nicht bei jedem Neuzeichnen
    // (die Suche zeichnet bei jedem Tastendruck neu).
    var lib = $('viewLibrary');
    var place = (e.detail && e.detail.page) + '|' + (lib && lib.querySelector('#folderTrail') ? lib.querySelector('#folderTrail').textContent : '');
    if (lib && place !== lastPlace) {
      lastPlace = place;
      lib.classList.remove('fx-enter');
      void lib.offsetWidth;
      lib.classList.add('fx-enter');
      clearTimeout(renderHero.timer);
      renderHero.timer = setTimeout(function () { lib.classList.remove('fx-enter'); }, 900);
    }
  });

  /* ---------- Suchfeld: Hinweis auf die Befehlspalette ---------- */
  function decorateSearch() {
    var label = document.querySelector('.dash-search');
    if (!label || label.querySelector('.fx-kbd')) return;
    var hint = document.createElement('button');
    hint.type = 'button';
    hint.className = 'fx-kbd';
    hint.title = 'Befehlspalette öffnen';
    hint.setAttribute('aria-label', 'Befehlspalette öffnen');
    hint.innerHTML = '<kbd>' + MOD + '</kbd><kbd>K</kbd>';
    hint.onclick = function (e) { e.preventDefault(); openPalette($('librarySearch') ? $('librarySearch').value : ''); };
    label.appendChild(hint);
  }

  /* ---------- Einstellungen: Abschnittsnavigation ---------- */
  function buildSettingsNav() {
    var modal = document.querySelector('#settingsOverlay .settings-modal');
    var body = modal && modal.querySelector('.settings-body');
    if (!body) return;
    var nav = modal.querySelector('.fx-settings-nav');
    if (!nav) {
      nav = document.createElement('nav');
      nav.className = 'fx-settings-nav';
      nav.setAttribute('aria-label', 'Abschnitte');
      body.before(nav);
      body.addEventListener('scroll', function () { syncSettingsNav(nav, body); }, { passive: true });
    }
    nav.replaceChildren();
    body.querySelectorAll('.settings-section').forEach(function (section) {
      var title = section.querySelector('.settings-title');
      if (!title || section.hidden || !section.offsetParent) return;
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = title.textContent.replace(/\s*[·(].*$/, '').trim();
      b.onclick = function () {
        body.scrollTo({ top: section.offsetTop - body.offsetTop - 4, behavior: reducedMotion() ? 'auto' : 'smooth' });
      };
      b._section = section;
      nav.appendChild(b);
    });
    syncSettingsNav(nav, body);
  }
  function syncSettingsNav(nav, body) {
    var current = null;
    var atEnd = body.scrollTop + body.clientHeight >= body.scrollHeight - 4;
    for (var i = 0; i < nav.children.length; i++) {
      var b = nav.children[i];
      if (b._section.offsetTop - body.offsetTop <= body.scrollTop + 24) current = b;
    }
    if (atEnd && nav.lastElementChild) current = nav.lastElementChild;
    current = current || nav.firstElementChild;
    for (var k = 0; k < nav.children.length; k++) {
      var on = nav.children[k] === current;
      if (on) nav.children[k].setAttribute('aria-current', 'true'); else nav.children[k].removeAttribute('aria-current');
    }
    if (current && nav.scrollWidth > nav.clientWidth) {
      nav.scrollTo({ left: current.offsetLeft - nav.clientWidth / 2 + current.offsetWidth / 2, behavior: 'auto' });
    }
  }
  function watchSettings() {
    var ov = $('settingsOverlay');
    if (!ov || typeof MutationObserver === 'undefined') return;
    var wasOpen = false;
    new MutationObserver(function () {
      var open = ov.classList.contains('active');
      if (open && !wasOpen) { try { buildSettingsNav(); } catch (e) { console.warn(e); } }
      wasOpen = open;
    }).observe(ov, { attributes: true, attributeFilter: ['class'] });
  }

  /* ---------- Dateien in die Bibliothek ziehen ---------- */
  function bindDropImport() {
    var lib = $('viewLibrary');
    if (!lib) return;
    var zone = null, depth = 0;
    function hasFiles(e) {
      var types = e.dataTransfer && e.dataTransfer.types;
      return !!types && Array.prototype.indexOf.call(types, 'Files') >= 0;
    }
    function show(on) {
      if (on && !zone) {
        zone = document.createElement('div');
        zone.className = 'fx-drop no-print';
        zone.innerHTML = '<div>' + icon('i-file-down') + '<b>Zum Importieren loslassen</b><span>PDF, GoodNotes, Word, Excel, PowerPoint, Bilder, JSON</span></div>';
        document.body.appendChild(zone);
      }
      if (zone) zone.classList.toggle('is-active', !!on);
    }
    window.addEventListener('dragenter', function (e) {
      if (!hasFiles(e) || !lib.classList.contains('active') || anyModalOpen()) return;
      depth++; show(true);
    });
    window.addEventListener('dragleave', function (e) {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (!depth) show(false);
    });
    window.addEventListener('dragover', function (e) {
      if (zone && zone.classList.contains('is-active') && hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; }
    });
    window.addEventListener('drop', function (e) {
      if (!zone || !zone.classList.contains('is-active')) return;
      e.preventDefault();
      depth = 0; show(false);
      var files = e.dataTransfer && e.dataTransfer.files;
      if (!files || !files.length || !app('importLibraryFiles')) return;
      toast(plural(files.length, 'Datei wird', 'Dateien werden') + ' importiert …');
      Promise.resolve(window.importLibraryFiles({ files: files, value: '' })).catch(function (err) {
        console.warn(err);
        toast('Import fehlgeschlagen.', { kind: 'error' });
      });
    });
  }

  /* ---------- Dokumentkarten: Tastatur und Rechtsklick ---------- */
  function bindCards() {
    var grid = $('libraryGrid');
    if (!grid) return;
    function focusable() {
      var cards = grid.querySelectorAll('.notebook-cover[data-book-id]');
      for (var i = 0; i < cards.length; i++) {
        if (cards[i].hasAttribute('tabindex')) continue;
        cards[i].tabIndex = 0;
        cards[i].setAttribute('role', 'link');
        var title = cards[i].querySelector('.notebook-title');
        if (title) cards[i].setAttribute('aria-label', title.textContent.trim() + ' öffnen');
      }
    }
    document.addEventListener('federwerk:library', focusable);
    focusable();
    grid.addEventListener('keydown', function (e) {
      var card = e.target;
      if (!card.classList || !card.classList.contains('notebook-cover')) return;
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); card.click(); return; }
      var step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (!step) return;
      var cards = Array.prototype.slice.call(grid.querySelectorAll('.notebook-cover[data-book-id]'));
      var next = cards[cards.indexOf(card) + step];
      if (next) { e.preventDefault(); next.focus(); }
    });
    grid.addEventListener('contextmenu', function (e) {
      var card = e.target.closest && e.target.closest('.notebook-cover[data-book-id]');
      var button = card && card.querySelector('.notebook-menu-btn');
      if (!button) return;
      e.preventDefault();
      var open = card.querySelector('.notebook-menu:not([hidden])');
      grid.querySelectorAll('.notebook-menu:not([hidden])').forEach(function (m) { m.hidden = true; });
      if (!open) call('toggleNotebookMenu', button);
    });
  }

  /* ---------- Verbindung ---------- */
  window.addEventListener('offline', function () { toast('Offline – deine Änderungen bleiben auf diesem Gerät gespeichert.', { kind: 'warn', timeout: 5000 }); });
  window.addEventListener('online', function () { toast('Wieder online.'); });

  function init() {
    try { decorateSearch(); } catch (e) { console.warn(e); }
    try { watchSettings(); } catch (e) { console.warn(e); }
    try { bindDropImport(); } catch (e) { console.warn(e); }
    try { bindCards(); } catch (e) { console.warn(e); }
    document.querySelectorAll('kbd[data-fx-mod]').forEach(function (k) { k.textContent = k.textContent.replace('Strg', MOD); });
    try { renderHero(); } catch (e) { console.warn(e); }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
