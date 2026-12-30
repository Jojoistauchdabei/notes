/* Huelle um Blood (src/md_editor.blood). Seitenlogik von md.html wie js/md-editor.js.
 *
 * In Blood: Ansichtswechsel, Tastenkuerzel, Werkzeuge, Aenderungsstand, Einfuege-Erkennung,
 * Aufgabenzyklus, Dokumentliste und Gliederung. Hier: contenteditable, Cursor,
 * execCommand, das gerenderte HTML, der Dokumentspeicher und die Dateien. */
(function () {
  'use strict';

  var B = globalThis.FederBlood || window.FederBlood, Dom = globalThis.FederDom || window.FederDom;
  var call = function (f, args) { return B.callText(573, JSON.stringify(Object.assign({ f: f }, args))); };

  var state = {
    doc: null,
    docs: [],
    mode: 'live',       // live | source | preview - Spiegel des Automaten
    dirty: false,       // ebenso
    filter: '',
    captureTimer: null,
    saveTimer: null,
    activeBlock: null,
    lastSavedAt: 0,
    rafPending: false
  };

  function el(id) { return document.getElementById(id); }
  function md() { return window.FederwerkMarkdown || null; }
  function store() { return window.FederwerkMarkdownStore || null; }
  function dlg() { return window.FederwerkDialog || null; }

  /* ---------- Buehne ---------- */
  function stage() { return el('mdStage'); }
  function editable() { return el('mdLive'); }
  function sourceBox() { return el('mdSource'); }
  function previewBox() { return el('mdPreview'); }

  /* ---------- Rendern ---------- */
  function renderLive() {
    var box = editable();
    if (!box || !state.doc) return;
    box.innerHTML = md().render(state.doc.source, { editable: true });
    box.classList.toggle('md-empty', !state.doc.source.trim());
    updateActiveBlock();
  }

  function renderPreview() {
    var box = previewBox();
    if (!box || !state.doc) return;
    box.innerHTML = md().render(state.doc.source, { editable: false });
    /* Anker nur im Editier-Modus vergibt - hier nachziehen, damit die
     * Gliederung in der Leseansicht ebenfalls springen kann. */
    var heads = md().outline(state.doc.source);
    var tags = box.querySelectorAll('h1, h2, h3, h4, h5, h6');
    heads.forEach(function (h, i) { if (tags[i]) tags[i].id = h.id; });
  }

  function renderSource() {
    var box = sourceBox();
    if (!box || !state.doc) return;
    if (box.value !== state.doc.source) box.value = state.doc.source;
  }

  function paintAll() {
    if (state.mode === 'live') renderLive();
    else if (state.mode === 'source') renderSource();
    else renderPreview();
    renderDocList();
    renderOutline();
    renderStats();
    renderTitleBar();
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  /* ---------- Quelle aus der Live-DOM lesen ---------- */
  function capture() {
    if (state.mode !== 'live' || !state.doc) return;
    var box = editable();
    if (!box) return;
    var next;
    try { next = md().serialize(box.innerHTML); }
    catch (e) { state.unread = true; return; }
    state.unread = false;
    if (next === state.doc.source) return;
    state.doc.source = next;
    markDirty();
    renderOutline();
    scheduleSave();
  }

  /* Nach einem Ausfall von Blood: sichern, was die Quelle kennt. Zuletzt Getipptes, das noch nicht
   * aus der Live-Ansicht gelesen ist, kommt als reiner Text in ein eigenes Dokument. */
  async function rescue() {
    var doc = state.doc;
    if (!doc) return true;
    clearTimeout(state.saveTimer); clearTimeout(state.captureTimer);
    if (state.mode === 'source' && sourceBox()) doc.source = sourceBox().value;
    doc.updatedAt = Date.now();
    await store().put(doc);
    if (state.mode === 'live' && state.unread && editable()) {
      await store().put({ id: doc.id + '-rettung', title: (doc.title + ' (gerettet)').slice(0, 200), source: editable().innerText });
    }
    state.dirty = state.unread = false;
    return true;
  }

  function captureSoon() {
    state.unread = true;
    clearTimeout(state.captureTimer);
    state.captureTimer = setTimeout(capture, 350);
  }

  function markDirty() { drive('dirty'); }

  function scheduleSave() {
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(function () { save(); }, 700);
  }

  /* false: das Dokument ist nicht gespeichert und bleibt als geaendert markiert. */
  async function save() {
    if (!state.doc) return true;
    clearTimeout(state.saveTimer);
    var doc = state.doc, source = doc.source, title = doc.title;
    doc.updatedAt = Date.now();
    try {
      await store().put(doc);
    } catch (e) {
      setStatus('Speichern fehlgeschlagen: ' + (e && e.message ? e.message : e));
      return false;
    }
    // Die Liste stammt evtl. aus dem Speicher: ihre alte Kopie ersetzen, sonst
    // oeffnet ein spaeterer Klick den Stand vor dem Speichern.
    state.docs = state.docs.map(function (d) { return d.id === doc.id ? doc : d; });
    // Waehrend des Speicherns kann weitergetippt worden sein.
    if (state.doc === doc && doc.source === source && doc.title === title) {
      drive('clean');
      state.lastSavedAt = doc.updatedAt;
    }
    renderStats();
    renderDocList();
    return true;
  }

  /* ---------- Cursor: Blockindex + Textoffset ---------- */
  function blockOf(node) {
    var box = editable();
    while (node && node !== box) {
      if (node.parentNode === box) return node;
      node = node.parentNode;
    }
    return null;
  }

  function caretMark() {
    var box = editable();
    var sel = window.getSelection ? window.getSelection() : null;
    if (!box || !sel || !sel.rangeCount) return null;
    var range = sel.getRangeAt(0);
    var node = range.startContainer;
    if (!box.contains(node)) return null;
    var block = blockOf(node);
    if (!block) return null;
    var offset = 0;
    try {
      var r = document.createRange();
      r.selectNodeContents(block);
      r.setEnd(node, range.startOffset);
      offset = r.toString().length;
    } catch (e) { offset = 0; }
    return { index: Array.prototype.indexOf.call(box.children, block), offset: offset };
  }

  function restoreCaret(mark) {
    var box = editable();
    if (!box || !mark) return;
    var block = box.children[mark.index];
    if (!block) block = box.lastElementChild;
    if (!block) return;
    var walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT, null);
    var node, left = mark.offset;
    var lastText = null;
    while ((node = walker.nextNode())) {
      lastText = node;
      var len = node.nodeValue.length;
      if (left <= len) {
        placeCaret(node, left);
        return;
      }
      left -= len;
    }
    if (lastText) placeCaret(lastText, lastText.nodeValue.length);
  }

  function placeCaret(node, offset) {
    try {
      /* Erst fokussieren, dann setzen: focus() kann die Auswahl an den Anfang
       * zuruecksetzen – danach waere der gesetzte Cursor wieder weg. */
      box_focus();
      var sel = window.getSelection();
      var r = document.createRange();
      r.setStart(node, Math.max(0, Math.min(offset, node.nodeValue.length)));
      r.collapse(true);
      sel.removeAllRanges();
      sel.addRange(r);
    } catch (e) { /* ignore */ }
  }

  function box_focus() {
    var box = editable();
    try { if (box) box.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
  }

  /* Neu rendern, ohne den Cursor zu verlieren. */
  function rerender() {
    if (state.mode !== 'live') return;
    var mark = caretMark();
    renderLive();
    if (mark) restoreCaret(mark);
  }

  /* ---------- Marker nur im aktiven Block zeigen ---------- */
  function updateActiveBlock() {
    var box = editable();
    if (!box) return;
    var sel = window.getSelection ? window.getSelection() : null;
    var node = sel && sel.rangeCount ? sel.getRangeAt(0).startContainer : null;
    var block = node && box.contains(node) ? blockOf(node) : null;
    if (state.activeBlock === block) return;
    if (state.activeBlock && state.activeBlock.classList) {
      state.activeBlock.classList.remove('md-active');
    }
    state.activeBlock = block;
    if (block && block.classList) block.classList.add('md-active');
  }

  /* ---------- Dokumente ---------- */
  async function openDoc(doc) {
    if (!doc) return;
    capture();
    if (state.dirty && !(await save())) return;
    state.doc = docById(doc.id) || doc;
    drive('clean');
    store().setCurrentId(doc.id);
    try { if (location.hash.slice(1) !== doc.id) history.replaceState(null, '', '#' + doc.id); } catch (e) { /* ignore */ }
    paintAll();
    updateModeButtons();
    if (state.mode === 'live') setTimeout(function () { box_focus(); }, 0);
  }

  async function newDoc(title, source) {
    capture();
    if (state.dirty && !(await save())) return null;
    var doc;
    try { doc = await store().create(title || 'Ohne Titel', source || ''); }
    catch (e) { setStatus('Anlegen fehlgeschlagen: ' + (e && e.message ? e.message : e)); return null; }
    await refreshDocs();
    await openDoc(doc);
    return doc;
  }

  async function refreshDocs() {
    state.docs = await store().list();
  }

  function docByTitle(title) {
    var needle = String(title || '').trim().toLowerCase();
    if (!needle) return null;
    for (var i = 0; i < state.docs.length; i++) {
      if (String(state.docs[i].title || '').trim().toLowerCase() === needle) return state.docs[i];
    }
    return null;
  }

  /* Wikilink-Klick: Dokument suchen, sonst mit Ueberschrift anlegen. */
  async function followTarget(target) {
    var name = String(target || '').split('#')[0].trim();
    if (!name) return;
    var hit = docByTitle(name);
    if (hit) { await openDoc(hit); return; }
    if (await newDoc(name, '# ' + name + '\n\n')) setStatus('Neues Dokument "' + name + '" angelegt.');
  }

  /* ---------- Seitenleiste ---------- */
  function filteredDocs() {
    var needle = state.filter.trim().toLowerCase();
    if (!needle) return state.docs;
    return state.docs.filter(function (d) {
      return String(d.title || '').toLowerCase().indexOf(needle) >= 0
        || String(d.source || '').toLowerCase().indexOf(needle) >= 0;
    });
  }

  /* Bauteil im Knoten, einmal eingehaengt. */
  var parts = {};
  function part(id, name) {
    var node = el(id);
    if (!parts[id] && node && node.ownerDocument) parts[id] = Dom.mount(node, name);
    return parts[id] || null;
  }
  function renderDocList() {
    var list = part('mdDocList', 'md-docs');
    if (!list) return;
    list.send('docs', {
      docs: filteredDocs().map(function (d) { return { id: String(d.id), title: String(d.title || ''), when: timeAgo(d.updatedAt) }; }),
      active: state.doc ? String(state.doc.id) : '', any: state.docs.length > 0,
    });
  }

  function timeAgo(ts) {
    var t = Number(ts) || 0;
    if (!t) return '';
    return call('ago', { sec: Math.max(0, Math.round((Date.now() - t) / 1000)) }) || new Date(t).toLocaleDateString('de-DE');
  }

  function renderOutline() {
    var box = part('mdOutline', 'md-outline');
    if (!box || !state.doc) return;
    box.send('heads', { heads: md().outline(state.doc.source).map(function (h) { return { id: String(h.id), level: String(h.level), text: String(h.text || '') }; }) });
  }

  function renderStats() {
    var box = el('mdStats');
    if (!box || !state.doc) return;
    var s = md().stats(state.doc.source);
    var when = state.dirty ? 'ungesichert…' : (state.lastSavedAt ? 'gesichert ' + timeAgo(state.lastSavedAt) : 'gesichert');
    box.innerHTML = '<span>' + s.words + ' Wörter</span>'
      + '<span>' + s.chars + ' Zeichen</span>'
      + '<span>' + s.minutes + ' Min. Lesezeit</span>'
      + '<span class="' + (state.dirty ? 'md-dirty' : 'md-saved') + '">' + escapeHtml(when) + '</span>';
  }

  function renderTitleBar() {
    var input = el('mdTitle');
    if (input && state.doc && document.activeElement !== input && input.value !== state.doc.title) {
      input.value = state.doc.title;
    }
    var doc = el('mdDocTitle');
    if (doc) doc.textContent = state.doc ? (state.doc.title || 'Ohne Titel') : '—';
  }

  function setStatus(text) {
    var box = el('mdStatus');
    if (!box) return;
    box.textContent = String(text || '');
    box.classList.add('flash');
    setTimeout(function () { if (box) box.classList.remove('flash'); }, 1600);
  }

  /* ---------- Modus ---------- */
  function setMode(mode) { drive('mode', { name: mode }); }

  /* Der Automat hat umgeschaltet: Buehne nachziehen. */
  function showMode() {
    var mode = state.mode;
    var wrap = el('mdStageWrap');
    if (wrap) wrap.setAttribute('data-mode', mode);
    ['live', 'source', 'preview'].forEach(function (m) {
      var box = el('md' + m.charAt(0).toUpperCase() + m.slice(1));
      if (box) box.hidden = (m !== mode);
    });
    var tb = el('mdToolbar');
    if (tb) tb.classList.toggle('is-hidden', mode !== 'live');
    updateModeButtons();
    paintAll();
    if (mode === 'live') setTimeout(function () { box_focus(); }, 0);
  }

  function updateModeButtons() {
    ['live', 'source', 'preview'].forEach(function (m) {
      var btn = el('mdMode' + m.charAt(0).toUpperCase() + m.slice(1));
      if (btn) {
        btn.classList.toggle('picked', state.mode === m);
        btn.setAttribute('aria-pressed', state.mode === m ? 'true' : 'false');
      }
    });
  }

  /* ---------- Werkzeuge (wirken auf die Live-DOM) ---------- */
  function selectionRange() {
    var box = editable();
    var sel = window.getSelection ? window.getSelection() : null;
    if (!box || !sel || !sel.rangeCount) return null;
    var r = sel.getRangeAt(0);
    return box.contains(r.startContainer) ? r : null;
  }

  function insertHtml(html) {
    var box = editable();
    if (!box) return;
    box.focus();
    var ok = false;
    try { ok = document.execCommand('insertHTML', false, html); } catch (e) { ok = false; }
    if (!ok) {
      var r = selectionRange();
      if (!r) return;
      r.deleteContents();
      var tmp = document.createElement('div');
      tmp.innerHTML = html;
      var frag = document.createDocumentFragment();
      while (tmp.firstChild) frag.appendChild(tmp.firstChild);
      r.insertNode(frag);
    }
    capture();
    rerender();
  }

  /* Auswahl in ein Element gleicher Art einschliessen (fett, code, ...). */
  function wrapSelection(tag, attrs) {
    var r = selectionRange();
    if (!r) return;
    var sel = window.getSelection();
    var text = r.toString();
    var wrap = document.createElement(tag);
    if (attrs) for (var k in attrs) wrap.setAttribute(k, attrs[k]);
    wrap.textContent = text;
    r.deleteContents();
    r.insertNode(wrap);
    try {
      var nr = document.createRange();
      if (text) { nr.selectNodeContents(wrap); nr.collapse(false); }
      else { nr.setStart(wrap, 0); nr.setEnd(wrap, 0); }
      sel.removeAllRanges();
      sel.addRange(nr);
    } catch (e) { /* ignore */ }
    capture();
    rerender();
  }

  function blockWrap(tag) {
    var box = editable();
    var r = selectionRange();
    if (!box || !r) return;
    try {
      document.execCommand('formatBlock', false, '<' + tag + '>');
    } catch (e) { /* ignore */ }
    capture();
    rerender();
  }

  async function askLink(kind) {
    var r = selectionRange();
    var text = r ? r.toString() : '';
    var target = await dlg().prompt(
      kind === 'wiki' ? 'Wikilink-Ziel (Notizname)' : 'Link-Adresse (https://…)',
      kind === 'wiki' ? text : 'https://',
      { title: kind === 'wiki' ? 'Wikilink' : 'Link', placeholder: kind === 'wiki' ? 'Notizname' : 'https://beispiel.de' }
    ).catch(function () { return null; });
    if (target == null) return;
    target = String(target).trim();
    if (!target) return;
    if (kind === 'wiki') {
      insertHtml('<a class="wikilink" href="#wl:' + escapeHtml(target) + '">'
        + escapeHtml(text || target) + '</a>');
    } else {
      insertHtml('<a href="' + escapeHtml(target) + '">' + escapeHtml(text || target) + '</a>');
    }
    setStatus(kind === 'wiki' ? 'Wikilink eingefügt.' : 'Link eingefügt.');
  }

  function execOr(cmd) {
    var box = editable();
    if (!box) return;
    box.focus();
    try { document.execCommand(cmd, false, null); } catch (e) { /* ignore */ }
    capture();
    rerender();
  }

  /* ---------- Import / Export ---------- */
  function exportMd() {
    if (!state.doc) return;
    var name = call('export', { s: String(state.doc.title || 'notiz') }) || 'notiz';
    var blob = new Blob([state.doc.source], { type: 'text/markdown;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = name + '.md';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
    setStatus('Exportiert: ' + name + '.md');
  }

  function safeName(filename) { return call('import', { s: String(filename || 'notiz') }) || 'notiz'; }

  async function importFiles(files) {
    var list = Array.prototype.slice.call(files || []);
    if (!list.length) return;
    var made = [], failed = [];
    for (var i = 0; i < list.length; i++) {
      var file = list[i];
      try {
        var text = await file.text();
        made.push(await store().create(md().titleFromSource(text) || safeName(file.name), text));
      } catch (e) { failed.push(file.name); }
    }
    await refreshDocs();
    if (made.length) await openDoc(made[made.length - 1]);
    setStatus(made.length + ' Datei(en) importiert.' + (failed.length ? ' Nicht importiert: ' + failed.join(', ') : ''));
  }

  /* ---------- Tastatur ---------- */
  var event = null, pasted = '', box_ = null; // Gegenstand der laufenden Entscheidung
  var drive = Dom.automat('md-page', {
    state: function (s) { state.mode = s.mode; state.dirty = s.dirty; },
    nothing: function () {},
    capture: capture,
    'take-source': function () {
      if (!state.doc) return;
      state.doc.source = sourceBox() ? sourceBox().value : state.doc.source;
      markDirty();
      scheduleSave();
    },
    switch: function (mode) { drive('switched', { name: mode }); },
    show: showMode,
    stats: renderStats,
    rerender: rerender,
    prevent: function () { if (event) event.preventDefault(); },
    save: function () { save(); },
    indent: function () {
      try { document.execCommand('insertText', false, '  '); } catch (e) { /* ignore */ }
      captureSoon();
    },
    wrap: function (tag) { wrapSelection(tag); },
    block: blockWrap,
    exec: execOr,
    insert: insertHtml,
    say: setStatus,
    link: function (kind) { askLink(kind); },
    'paste-markdown': function () { insertHtml(md().render(pasted, { editable: true })); },
    'paste-text': function () { insertHtml(escapeHtml(pasted).replace(/\n/g, '<br>')); },
    mark: function (next) { markTask(box_, next); },
  });
  function onKeyDown(e) {
    event = e;
    try { drive('key', { key: String(e.key || ''), mod: !!(e.ctrlKey || e.metaKey), selected: e.key === 'Tab' && !!selectionRange() }); }
    finally { event = null; }
  }

  /* ---------- Ereignisse ---------- */
  function wire() {
    var box = editable();
    if (box) {
      box.addEventListener('input', function () { captureSoon(); });
      box.addEventListener('blur', function () {
        setTimeout(function () { if (state.mode === 'live') { capture(); rerender(); } }, 120);
      });
      box.addEventListener('paste', function (e) {
        e.preventDefault();
        var text = '';
        try { text = (e.clipboardData || window.clipboardData).getData('text/plain'); } catch (e2) { text = ''; }
        pasted = text;
        drive('paste', { text: text });
      });
      box.addEventListener('click', function (e) {
        var a = e.target && e.target.closest ? e.target.closest('a.wikilink, a.md-embed') : null;
        if (a) {
          e.preventDefault();
          var href = a.getAttribute('href') || '';
          followTarget(href.indexOf('#wl:') === 0 ? href.slice(4) : href);
        }
      });
      box.addEventListener('change', function (e) {
        var input = e.target;
        if (!input || input.type !== 'checkbox') return;
        cycleTask(input);
      });
    }

    var src = sourceBox();
    if (src) {
      src.addEventListener('input', function () {
        if (!state.doc || state.mode !== 'source') return;
        state.doc.source = src.value;
        markDirty();
        renderOutline();
        scheduleSave();
      });
    }

    document.addEventListener('selectionchange', function () {
      if (state.mode !== 'live' || state.rafPending) return;
      state.rafPending = true;
      requestAnimationFrame(function () { state.rafPending = false; updateActiveBlock(); });
    });

    document.addEventListener('keydown', onKeyDown);

    if (typeof FederBlood !== 'undefined') FederBlood.rescue?.(rescue);

    window.addEventListener('beforeunload', function (e) {
      if (!state.dirty) return;
      capture();
      if (!state.dirty) return;
      e.preventDefault();
      e.returnValue = '';
    });

    var filter = el('mdFilter');
    if (filter) filter.addEventListener('input', function () { state.filter = filter.value || ''; renderDocList(); });

    var title = el('mdTitle');
    if (title) {
      title.addEventListener('input', function () {
        if (!state.doc) return;
        state.doc.title = title.value.slice(0, 200);
        markDirty();
        renderDocList();
        renderTitleBar();
        scheduleSave();
      });
    }

    var list = el('mdDocList');
    if (list) {
      list.addEventListener('click', function (e) {
        var item = e.target.closest ? e.target.closest('.md-doc') : null;
        if (!item) return;
        var doc = docById(item.getAttribute('data-id'));
        if (doc) {
          document.body.classList.remove('md-sidebar-open');
          openDoc(doc);
        }
      });
      list.addEventListener('keydown', function (e) {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        var item = e.target.closest ? e.target.closest('.md-doc') : null;
        if (!item) return;
        e.preventDefault();
        var doc = docById(item.getAttribute('data-id'));
        if (doc) openDoc(doc);
      });
    }

    var outline = el('mdOutline');
    if (outline) {
      outline.addEventListener('click', function (e) {
        var btn = e.target.closest ? e.target.closest('.md-outline-item') : null;
        if (!btn) return;
        jumpTo(btn.getAttribute('data-id'));
      });
    }

    bind('mdNewBtn', function () { newDoc(); });
    bind('mdSidebarToggle', function () {
      document.body.classList.toggle('md-sidebar-open');
    });
    bind('mdSaveBtn', function () { save(); });
    bind('mdExportBtn', function () { exportMd(); });
    bind('mdImportBtn', function () { var i = el('mdImportFile'); if (i) i.click(); });
    bind('mdPrintBtn', function () { window.print(); });
    bind('mdRenameBtn', function () { renameDoc(); });
    bind('mdDuplicateBtn', function () { duplicateDoc(); });
    bind('mdDeleteBtn', function () { deleteDoc(); });
    bind('mdModeLive', function () { setMode('live'); });
    bind('mdModeSource', function () { setMode('source'); });
    bind('mdModePreview', function () { setMode('preview'); });
    bind('mdThemeBtn', function () {
      var t = window.FederwerkThemes;
      if (t && t.openPicker) t.openPicker();
      else setStatus('Designauswahl nicht verfügbar.');
    });
    bind('mdHelpBtn', function () { var h = el('mdHelp'); if (h) h.hidden = !h.hidden; });

    var toolbar = el('mdToolbar');
    if (toolbar) {
      toolbar.addEventListener('click', function (e) {
        var btn = e.target.closest ? e.target.closest('button[data-tool]') : null;
        if (!btn) return;
        e.preventDefault();
        drive('tool', { name: btn.getAttribute('data-tool') });
      });
      toolbar.addEventListener('mousedown', function (e) {
        /* Toolbar-Klick darf dem Editor nicht den Cursor nehmen. */
        if (e.target.closest && e.target.closest('button')) e.preventDefault();
      });
    }

    var importFile = el('mdImportFile');
    if (importFile) {
      importFile.addEventListener('change', function () {
        importFiles(importFile.files);
        importFile.value = '';
      });
    }
  }

  function bind(id, fn) {
    var node = el(id);
    if (node) node.addEventListener('click', function () { try { fn(); } catch (e) { setStatus('Fehler: ' + (e && e.message ? e.message : e)); } });
  }

  function docById(id) {
    for (var i = 0; i < state.docs.length; i++) if (state.docs[i].id === id) return state.docs[i];
    return null;
  }

  /* Aufgaben-Kästchen: offen -> erledigt -> halb -> offen. Der Zustand landet
   * im DOM (Attribut checked bzw. Halb-Marker-Span), damit serialize() ihn
   * korrekt als [ ] / [x] / [/] zurueckschreibt.
   *
   * Gelesen wird das ATTRIBUT, nicht die Eigenschaft: der Browser hat beim
   * Klick schon umgeschaltet, bevor 'change' ausloest – checked waere damit
   * schon der Zielzustand. Das Attribut aendert ein Klick nicht, und
   * serialize() liest ohnehin das Attribut. */
  function cycleTask(input) {
    var li = input.closest ? input.closest('li') : null;
    var half = li ? li.querySelector('.md-half') : null;
    box_ = input;
    drive('task', { half: !!half, checked: input.hasAttribute('checked') });
  }
  function markTask(input, next) {
    var li = input.closest ? input.closest('li') : null;
    var half = li ? li.querySelector('.md-half') : null;
    if (next === 'half') {
      input.checked = false;
      input.removeAttribute('checked');
      if (!half && li) {
        var span = document.createElement('span');
        span.className = 'md-half';
        input.parentNode.insertBefore(span, input.nextSibling);
      }
    } else {
      if (half && half.parentNode) half.parentNode.removeChild(half);
      input.checked = (next === 'done');
      if (input.checked) input.setAttribute('checked', '');
      else input.removeAttribute('checked');
    }
    capture();
    save();
  }

  function jumpTo(id) {
    var box = editable();
    if (!box) return;
    var target = id ? box.querySelector('[id="' + String(id).replace(/"/g, '') + '"]') : null;
    if (target) {
      target.scrollIntoView({ block: 'start', behavior: 'smooth' });
      try {
        var r = document.createRange();
        r.selectNodeContents(target);
        var sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(r);
        box_focus();
      } catch (e) { /* ignore */ }
      return;
    }
    setStatus('Überschrift nur in der Live- oder Quelltextansicht springbar.');
  }

  async function renameDoc() {
    if (!state.doc) return;
    var name = await dlg().prompt('Neuer Titel', state.doc.title, { title: 'Umbenennen' }).catch(function () { return null; });
    if (name == null) return;
    name = String(name).trim();
    if (!name) return;
    state.doc.title = name.slice(0, 200);
    markDirty();
    await save();
    renderDocList();
    renderTitleBar();
  }

  async function duplicateDoc() {
    if (!state.doc) return;
    capture();
    if (state.dirty && !(await save())) return;
    var copy;
    try { copy = await store().duplicate(state.doc.id); }
    catch (e) { setStatus('Duplizieren fehlgeschlagen: ' + (e && e.message ? e.message : e)); return; }
    await refreshDocs();
    if (copy) await openDoc(copy);
  }

  async function deleteDoc() {
    if (!state.doc) return;
    var ok = await dlg().confirm('"' + state.doc.title + '" endgültig löschen?', { title: 'Löschen', danger: true }).catch(function () { return false; });
    if (!ok) return;
    // Loslassen, sonst legt ein noch ausstehendes Speichern das Dokument neu an.
    var id = state.doc.id;
    clearTimeout(state.captureTimer);
    clearTimeout(state.saveTimer);
    state.doc = null;
    drive('clean');
    await store().remove(id);
    await refreshDocs();
    if (state.docs[0]) await openDoc(state.docs[0]);
    else await newDoc();
  }

  /* ---------- Start ---------- */
  async function boot() {
    if (!store() || !md()) {
      var stage0 = stage();
      if (stage0) stage0.innerHTML = '<p class="md-error">Editor-Dateien fehlen (js/md-render.js, js/md-store.js).</p>';
      return;
    }
    wire();
    var status = el('mdEngineStatus');
    try {
      await md().ready();
      if (status) { status.textContent = 'markdown-wasm bereit'; status.classList.remove('is-bad'); }
    } catch (e) {
      if (status) { status.textContent = 'markdown-wasm fehlt – nur Quelltext'; status.classList.add('is-bad'); }
    }
    await refreshDocs();
    var hashId = location.hash ? location.hash.slice(1) : '';
    var doc = (hashId && docById(hashId)) || (store().currentId() && docById(store().currentId())) || null;
    if (!doc) {
      try { doc = await store().init(); }
      catch (e) {
        // Ohne Speicher trotzdem schreiben lassen; save() meldet jeden Fehlschlag.
        var now = Date.now();
        doc = { id: 'm' + now.toString(36), title: 'Ohne Titel', source: '# Neues Dokument\n\n', createdAt: now, updatedAt: now };
      }
    }
    await refreshDocs();
    await openDoc(doc);
    setMode('live');
    setStatus('Bereit.');
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
