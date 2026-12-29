/* Bedienung fuer run-app.cjs: Einstellungen, geteilte Ansicht, Ordnerdialoge, Konflikte, Graph.
 *   STEPS=steps-parts.js node tests/browser/run-app.cjs */
(() => {
  const shots = [], errors = [], times = {};
  window.addEventListener('error', (e) => errors.push(String(e.message)));
  window.addEventListener('unhandledrejection', (e) => errors.push('Promise: ' + (e.reason?.stack || e.reason)));
  const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms)), $ = (q) => document.querySelector(q), $$ = (q) => [...document.querySelectorAll(q)];
  // Inline-Handler, leere Klassen und die Reihenfolge im style zaehlen nicht.
  function flat(n) {
    if (!n) return 'fehlt';
    if (n.nodeType === 3) return n.nodeValue.replace(/\s+/g, ' ');
    if (n.nodeType !== 1) return '';
    const attrs = [...n.attributes].filter((a) => !/^on/.test(a.name) && !['style', 'value', 'selected', 'data-paper-built'].includes(a.name) && !(a.name === 'class' && !a.value)).map((a) => a.name + '=' + (a.name === 'class' ? a.value.trim().split(/\s+/).sort().join(' ') : a.value));
    const style = n.style.cssText.split(';').map((x) => x.replace(/\s/g, '')).filter(Boolean).sort().join(';'); if (style) attrs.push('style=' + style);
    if (/^(SELECT|INPUT)$/.test(n.tagName)) attrs.push('.value=' + n.value);
    if (n.tagName === 'SELECT') attrs.push('.index=' + n.selectedIndex);
    if (n.tagName === 'DETAILS') attrs.push('.open=' + n.open);
    if (n.tagName === 'CANVAS') { let h = 0; for (const c of n.width && n.height ? n.toDataURL() : '') h = (h * 31 + c.charCodeAt(0)) >>> 0; attrs.push('.bild=' + n.width + 'x' + n.height + ':' + h); }
    return `<${n.tagName.toLowerCase()} ${attrs.sort().join('|')}>${[...n.childNodes].map(flat).join('').trim()}</>`;
  }
  const shot = (name, ...qs) => shots.push([name, qs.map((q) => q + ' ' + flat($(q))).join('\n')]);
  const note = (name, v) => shots.push([name, JSON.stringify(v) ?? 'undefined']);
  const click = async (q) => { const el = typeof q === 'string' ? $(q) : q; if (!el) { note('fehlt ' + q, 1); return; } el.click(); await wait(); };

  async function run() {
    await window.federwerkReady; await wait(700);
    let id = 0; const T = 1767000000000; Date.now = () => T; Math.random = () => { id++; return 0.1 + (id % 800) / 1000; };
    const line = (x) => ({ id: 's' + x, tool: 'pen', color: '#224488', size: 4, points: [{ x, y: 300, p: 0.5 }, { x: x + 300, y: 700, p: 0.7 }] });
    const page = (n, o = {}) => ({ id: 'p' + n, strokes: [], texts: [], images: [], bg: null, ...o });
    const text = (html) => [{ id: 't', x: 0.1, y: 0.1, html }];
    const book = (n, title, pages, o = {}) => ({ id: n, title, kind: 'notebook', paper: '', pages, updatedAt: T, folderId: null, ...o });
    const reset = () => {
      state.books = [
        book('b1', 'Mathe & <i>Analysis</i>', [page(1, { strokes: [line(100)], texts: text('siehe [[Übung]] und [[Ganz langer Titel eines Buches]]') }), page(2)], { paper: 'dots-a4' }),
        book('b2', 'Übung', [page(3, { size: { w: 1414, h: 1000 }, texts: text('[[Mathe & <i>Analysis</i>]] [[Übung]]') })], { paper: 'grid' }),
        book('b3', '', [page(4, { size: { w: 777, h: 555 } })]), book('b4', 'Ganz langer Titel eines Buches', [page(5)], { folderId: 'f2' }),
      ];
      state.folders = [['f1', 'Schule', null], ['f2', 'Mathe <x>', 'f1'], ['f3', 'Büro', null]].map(([i, name, parentId]) => ({ id: i, name, parentId, createdAt: 1, updatedAt: 1 }));
    };

    /* Einstellungen */
    const SET = ['#settingsOverlay .settings-actions', '[data-settings-scheme="auto"]', '[data-settings-scheme="light"]', '[data-settings-scheme="dark"]'], open = () => $('#settingsOverlay').classList.contains('active');
    openSettingsPage(); await wait(); note('einstellungen', open()); shot('schema', ...SET);
    for (const s of ['dark', 'light', 'auto']) { await click(`[data-settings-scheme="${s}"]`); shot('schema ' + s, ...SET); }
    const key = (k) => document.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
    key('a'); note('taste a', open()); key('Escape'); note('taste esc', open()); openIservSettings(); await wait(); note('iserv', [open(), document.activeElement?.id]); closeSettingsPage(); note('zu', open());

    /* Geteilte Ansicht */
    const SPLIT = ['#pane0 .pane-bar', '#pane1 .pane-bar', '#splitToggle', '#splitSwap', '#splitClose', '#splitRatioWrap', '#splitDivider'];
    const look = (name) => { shot(name, ...SPLIT); note(name + ' stand', [split, state.openBookId, state.openPageId, document.body.classList.contains('split-on'), ['pane0', 'pane1'].map((p) => [$('#' + p).style.flexGrow, $('#' + p).style.display, $('#' + p).classList.contains('active')])]); };
    reset(); openBookView('b1'); await wait(120); look('einzeln');
    toggleSplit(); await wait(150); look('geteilt'); setActivePane(0); await wait(); look('links aktiv'); swapSplitPanes(); await wait(); look('getauscht');
    for (const r of [0.3, 0.05, 0.99, 'x', null]) { setSplitRatio(r); note('verhaeltnis ' + r, [split.ratio, $('#splitRatio').value, $('#pane0').style.flexGrow, $('#pane1').style.flexGrow]); }
    { const d = $('#splitDivider'), c = $('#splitContainer').getBoundingClientRect(), ev = (t, x) => new PointerEvent(t, { bubbles: true, cancelable: true, pointerId: 1, clientX: c.left + c.width * x, clientY: c.top + 50 }); d.dispatchEvent(ev('pointerdown', 0.5)); for (const x of [0.4, 0.61, 0.9]) { window.dispatchEvent(ev('pointermove', x)); note('ziehen ' + x, split.ratio.toFixed(4)); } window.dispatchEvent(ev('pointerup', 0.9)); window.dispatchEvent(ev('pointermove', 0.3)); note('losgelassen', split.ratio.toFixed(4)); }
    openBookInPane('b3', 1); await wait(120); look('ohne titel, eigenes format'); openBookInPane('b2', 0); await wait(120); look('querformat links');
    setPageSizeInPane('a4l', 1); await wait(); look('format gesetzt'); setPageSizeInPane('__auto', 1); await wait(); look('format auto');
    { const t = $('#bookTitle'); t.focus(); t.value = 'Halb getip'; syncPaneChrome(0); note('titel im fokus', t.value); t.value = 'Neu <b>'; t.dispatchEvent(new Event('change', { bubbles: true })); await wait(); t.blur(); syncPaneChrome(0); look('umbenannt'); }
    { const f = $('#pageFormat'); f.focus(); f.value = f.options[1].value; syncPaneChrome(0); note('format im fokus', f.value === f.options[1].value); f.blur(); syncPaneChrome(0); look('format zurueck'); }
    { const s = $('#bookSelect'); s.focus(); const n = s.options.length; state.books.push(book('b9', 'Dazu', [page(9)])); syncBookSelects(); note('auswahl im fokus', [n === s.options.length, $('#bookSelectB').options.length]); s.blur(); syncBookSelects(); look('auswahl danach'); }
    setActivePane(1); closeSplit(); await wait(120); look('rechts behalten'); state.books = []; syncBookSelects(); shot('keine buecher', '#bookSelect'); reset();
    for (const [n, saved] of [['weg', { enabled: true, active: 1, ratio: 0.7, panes: [{ bookId: 'fehlt', pageId: 'x' }, { bookId: 'b2', pageId: 'fehlt' }] }], ['aus', { enabled: false, active: 1, ratio: 9, panes: [{ bookId: 'b1', pageId: 'p2' }, {}] }], ['kaputt', { panes: 'x', ratio: 'y' }], ['leer', { enabled: true, panes: [null, { bookId: 7 }] }]]) { state.openBookId = 'b1'; state.openPageId = 'p1'; state.split = saved; restoreSplitFromState(); note('geladen ' + n, split); }
    state.split = null; split = GrimoireSplit.createSplitState(); applySplitLayout();

    /* Ordner */
    const called = (id) => state.folders.find((f) => f.id === id)?.name ?? id; // neue Ordner haben zufaellige IDs
    const FOLDERS = () => note('ordner ' + shots.length, [state.folders.map((f) => [f.name, called(f.parentId)]), state.books.map((b) => [called(b.folderId), b.updatedAt === T]), called(activeFolderId), libraryMode, [...removedFolders].length]);
    const answer = async (value, ok = true) => { await wait(); shot('dialog ' + shots.length, '#fwDlgOverlay'); if (value !== undefined) $('#fwDlgInput').value = value; $(ok ? '#fwDlgOk' : '#fwDlgCancel').click(); await wait(); };
    reset(); libraryPage('home');
    for (const [parent, value, ok] of [[undefined, ' Neu ', true], [undefined, 'Unter', true], ['f1', 'Kind', true], ['f1', '   ', true], [null, 'x', false], ['f2', 'Emoji 😀 <b>', true]]) { const p = createFolderUI(parent); await answer(value, ok); await p; FOLDERS(); }
    await createFolderUI('gibtsnicht'); FOLDERS();
    for (const [f, value, ok] of [['f3', 'Amt', true], ['f3', '', true], ['f2', 'y', false]]) { const p = promptRenameFolder(f); await answer(value, ok); await p; FOLDERS(); }
    await promptRenameFolder('gibtsnicht');
    for (const [f, ok] of [['f1', false], ['f1', true], ['f3', true]]) { const p = deleteFolderUI(f); await answer(undefined, ok); await p; FOLDERS(); }
    { const a = createFolderUI(null), b = createFolderUI(null); await answer('Eins'); await answer('Zwei'); await Promise.all([a, b]); FOLDERS(); }

    /* Konflikte */
    const title = 'Mathe (Konflikt 1.1.2026, 10:00:00)', D = 'dialog.conflict-review', LIB = ['#conflictBanner', '#libraryGrid'];
    const clash = (more = {}) => { reset(); state.books.push(book('k1', title, [page(1, { strokes: [line(50), line(90)], texts: [{ id: 't', text: 'alt' }] }), page(8, { images: [] })], { conflictSource: 'b1', ...more }), book('k2', 'Waise (Konflikt x)', [page(20)], { conflictSource: 'fehlt' })); libraryPage('files'); };
    clash(); await wait(); shot('leiste', ...LIB); await click('#conflictBanner button'); shot('nur konflikte', ...LIB); await click('#conflictBanner button'); shot('wieder alle', ...LIB);
    const press = async (label) => { await click($$(D + ' button').find((b) => b.textContent === label)); };
    const choose = async (i, v) => { const s = $$(D + ' fieldset select')[i]; s.value = v; s.dispatchEvent(new Event('change', { bubbles: true })); await wait(); };
    const saved = () => note('buecher ' + shots.length, state.books.map((b) => [b.id, b.title, b.pages.map((p) => [p.id.length, p.strokes.length]), b.conflictSource || null, b.updatedAt === T]));
    await click($$('#conflictBanner button')[1]); shot('vergleich', D); $(D + ' details').open = true; await wait(80); shot('einzelheiten', D); $(D + ' details').open = false; await wait(80); shot('zugeklappt', D);
    await press('Zusammenführen'); shot('ohne wahl', D); await choose(0, 'both'); await choose(1, 'cloud'); await choose(2, 'local'); shot('gewaehlt', D); await press('Zusammenführen'); shot('fertig', D, ...LIB); saved();
    clash(); showConflictResolver(); await wait(); for (const i of [0, 1, 2]) await choose(i, i ? 'local' : 'local'); await press('Zusammenführen'); saved();
    clash(); showConflictResolver(); await wait(); await press('Lokal übernehmen'); saved(); clash(); showConflictResolver(); await wait(); await press('Cloud übernehmen'); saved(); clash(); showConflictResolver(); await wait(); await press('Beide behalten'); saved(); shot('danach', ...LIB);
    clash(); showConflictResolver(); await wait(); state.books[0].title = 'geaendert'; await press('Cloud übernehmen'); shot('veraltet', D); await press('Schließen'); shot('geschlossen', D);
    clash(); showConflictResolver(); await wait(); { const s = $(D + ' select'); s.selectedIndex = 1; s.dispatchEvent(new Event('change', { bubbles: true })); await wait(); } shot('gewechselt', D); await press('Als eigene Datei behalten'); saved();
    clash({ kind: 'flashcards', cards: [{ id: 'c', front: 'a', back: 'b' }] }); showConflictResolver(); await wait(); $(D + ' details').open = true; await wait(80); shot('stapel', D); { const ui = window.FederwerkSyncUI, keep = ui.running; ui.running = true; await press('Beide behalten'); shot('sync laeuft', D); ui.running = keep; } $(D).close(); await wait(); note('dialoge', $$(D).length);

    /* Graph */
    const G = ['#graphOverlay', '#graphTip'], hover = (x, y, t = 'mousemove') => { const c = $('#graphCanvas'), r = c.getBoundingClientRect(); c.dispatchEvent(new MouseEvent(t, { bubbles: t !== 'mouseleave', clientX: r.left + r.width * x, clientY: r.top + r.height * y })); };
    reset(); openBookView('b2'); await wait(80); openGraphOverlay(); shot('graph', ...G); for (let i = 0; i < 40; i++) hover((i % 8) / 8 + 0.06, Math.floor(i / 8) / 5 + 0.1); shot('graph zeigen', ...G);
    { const hits = []; for (let y = 0; y < 20; y++) for (let x = 0; x < 30; x++) { hover(x / 30, y / 20); hits.push($('#graphTip').style.display === 'block' ? $('#graphTip').textContent + '|' + $('#graphCanvas').title + '|' + $('#graphTip').style.left : 0); } note('graph treffer', hits); } hover(0, 0, 'mouseleave'); shot('graph verlassen', ...G);
    await click('#graphModeLocal'); shot('graph lokal', ...G); { const s = $('#graphBookSelect'); for (const v of ['', 'Ganz langer Titel eines Buches']) { s.value = v; s.dispatchEvent(new Event('change', { bubbles: true })); shot('graph buch ' + v, ...G); } const d = $('#graphDepth'); for (const v of ['2', '1']) { d.value = v; d.dispatchEvent(new Event('input', { bubbles: true })); shot('graph tiefe ' + v, ...G); } }
    await click('#graphModeGlobal'); closeGraphOverlay(); shot('graph zu', '#graphModeGlobal'); note('graph offen', $('#graphOverlay').classList.contains('active'));
    state.books = [book('x', 'Allein', [page(1)])]; openGraphOverlay(); shot('graph allein', ...G); state.books = []; openGraphOverlay(); shot('graph leer', ...G); setGraphMode('local'); shot('graph leer lokal', ...G); setGraphMode('global'); closeGraphOverlay();

    /* Zeiten mit 500 Dokumenten */
    const time = (name, f, n = 40) => { const all = []; for (let i = 0; i < n; i++) { const t = performance.now(); f(i); all.push(performance.now() - t); } all.sort((a, b) => a - b); times[name] = [+all[n >> 1].toFixed(2), +all[Math.floor(n * 0.95)].toFixed(2)]; };
    reset(); const base = state.books; state.books = Array.from({ length: 500 }, (_, i) => ({ ...base[i % 4], id: 'g' + i, title: 'Buch ' + i })); openBookView('g0'); await wait(100); toggleSplit(); await wait(100);
    time('Leisten abgleichen', () => applySplitLayout()); time('Leisten nach Umbenennen', (i) => { state.books[3].title = 'n' + i; applySplitLayout(); }); time('Verhaeltnis ziehen', (i) => setSplitRatio(0.3 + i / 100)); openGraphOverlay(); time('Graph zeigen', (i) => hover((i % 30) / 30, 0.4)); time('Graph zeichnen', () => renderGraph(), 8); closeGraphOverlay();
  }
  run().catch((e) => errors.push('Ablauf: ' + (e.stack || e))).finally(() => fetch('/__result', { method: 'POST', body: JSON.stringify({ shots, errors, times }) }));
})();
