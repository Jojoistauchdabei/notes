/* Bedienung fuer run-app.cjs; laeuft unveraendert gegen Original und Port. */
(() => {
  const shots = [], errors = [], times = {};
  window.addEventListener('error', (e) => errors.push(String(e.message)));
  window.addEventListener('unhandledrejection', (e) => errors.push('Promise: ' + (e.reason?.stack || e.reason)));
  const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms)), $ = (q) => document.querySelector(q), $$ = (q) => [...document.querySelectorAll(q)];
  /* onclick und Leerraum zaehlen nicht; Leinwaende mit ihrem Bildinhalt. */
  function flat(n) {
    if (!n) return 'fehlt';
    if (n.nodeType === 3) return n.nodeValue.replace(/\s+/g, ' ');
    if (n.nodeType !== 1) return '';
    if (n.classList.contains('explorer-section-label') && n.hidden) return '';
    const attrs = [...n.attributes].filter((a) => !['onclick', 'ondblclick', 'onchange', 'style', 'value', 'selected'].includes(a.name) && !(a.name === 'class' && !a.value)).map((a) => a.name + '=' + (a.name === 'class' ? a.value.trim().split(/\s+/).sort().join(' ') : a.value));
    const style = n.style.cssText.replace(/\s/g, ''); if (style) attrs.push('style=' + style);
    if (n.tagName === 'SELECT') attrs.push('.value=' + n.value);
    if (n.tagName === 'CANVAS') { let h = 0; for (const c of n.width && n.height ? n.toDataURL() : '') h = (h * 31 + c.charCodeAt(0)) >>> 0; attrs.push('.bild=' + n.width + 'x' + n.height + ':' + h); }
    return `<${n.tagName.toLowerCase()} ${attrs.sort().join('|')}>${[...n.childNodes].map(flat).join('').replace(/> +/g, '>').replace(/ +</g, '<').trim()}</>`;
  }
  const LIB = ['#libraryGrid', '#libraryTools', '#dashRecent', '#activityItems', '#folderTrail', '#libraryHeading', '.dash-sidebar nav', '#conflictBanner'];
  const shot = (name, ...qs) => shots.push([name, (qs.length ? qs : LIB).map((q) => q + ' ' + flat($(q))).join('\n') + (qs.length ? '' : '\n' + $('#viewLibrary').dataset.page)]);
  const note = (name, v) => shots.push([name, JSON.stringify(v) ?? 'undefined']);
  const click = async (q) => { const el = typeof q === 'string' ? $(q) : q; if (!el) { note('fehlt ' + q, 1); return; } el.click(); await wait(); };

  async function run() {
    await window.federwerkReady; await wait(700);
    let id = 0; const T = 1767000000000; Date.now = () => T; Math.random = () => { id++; return 0.1 + (id % 800) / 1000; };
    const line = (x, y) => ({ id: 's' + x + y, tool: 'pen', color: '#224488', size: 4, points: Array.from({ length: 30 }, (_, i) => ({ x: x + i * 20, y: y + Math.sin(i / 3) * 80, p: 0.5 })) });
    const page = (n, o = {}) => ({ id: 'p' + n, strokes: [], texts: [], images: [], bg: null, ...o });
    const day = 86400000, card = (i) => ({ id: 'c' + i, front: '<b>Frage</b> ' + i, back: 'x', due: i % 2 ? 0 : T + 9e9, lastReview: i % 3 ? T - 9e8 : 0, interval: i * 9, totalReviews: i, correctReviews: i });
    const fresh = () => [
      { id: 'b1', title: 'Mathe – <i>Analysis</i>', kind: 'notebook', paper: 'dots-a4', pages: [page(1, { strokes: [line(100, 300)] }), page(2, { texts: [{ id: 't', x: 0.1, y: 0.1, html: '<p>Integral &amp; #Ableitung</p>' }] })], updatedAt: T - 3 * 3600000, folderId: 'f1' },
      { id: 'b2', title: 'Übung 10', kind: 'notebook', paper: 'grid', pages: [page(3, { texts: [{ id: 't', x: 0.1, y: 0.1, html: 'Mitose im Zellkern 😀' }] })], updatedAt: T - 30000, folderId: null },
      { id: 'b:3"\'', title: 'Übung 2', kind: 'notebook', paper: '', pages: [page(4)], updatedAt: T - 2 * day, folderId: null },
      { id: 'b4', title: '', kind: 'notebook', paper: '', pages: [page(5, { texts: [{ id: 't', x: 0, y: 0, html: '' }] })], updatedAt: T - 40 * day, folderId: 'f2' },
      { id: 'b5', title: 'Vokabeln', kind: 'flashcards', cards: Array.from({ length: 7 }, (_, i) => card(i)), pages: [page(6)], updatedAt: T - day, folderId: null },
      { id: 'b6', title: 'Leeres Deck', kind: 'flashcards', cards: [], pages: [page(7)], updatedAt: 0, folderId: null },
      { ...FederwerkOfficeDoc.create('doc', 'Brief'), id: 'b7', updatedAt: T - 5 * 60000, folderId: 'f3' },
      { ...FederwerkOfficeDoc.create('sheet', 'Zahlen'), id: 'b8', updatedAt: T - 6 * day, folderId: null }, { ...FederwerkOfficeDoc.create('web', 'Seite'), id: 'b9', updatedAt: T - 8 * day, folderId: null },
      { id: 'b10', title: 'Skizze (Konflikt x)', drawing: { elements: [] }, pages: [page(8)], updatedAt: T - 9000, folderId: 'f1' },
    ];
    const folders = () => [['f1', 'Schule', null], ['f2', 'Mathe <x>', 'f1'], ['f3', 'Büro', null]].map(([i, name, parentId]) => ({ id: i, name, parentId, createdAt: 1, updatedAt: 1 }));
    const reset = () => { state.books = fresh(); state.folders = folders(); state.split = null; };
    localStorage.removeItem('federwerkRecentV1');

    /* Bibliothek: Seiten, Ordner, Filter, Sortierung */
    reset(); libraryPage('home'); await wait(); shot('start');
    for (const p of ['folders', 'files', 'activity', 'home', 'activity', 'files']) { libraryPage(p); await wait(5); shot('seite ' + p + shots.length); }
    for (const s of ['name', 'kind', 'recent']) { const el = $('#librarySort'); el.value = s; el.dispatchEvent(new Event('change', { bubbles: true })); await wait(); shot('sortiert ' + s); }
    for (const i of [1, 2, 3, 0]) { await click($$('.library-chip')[i]); shot('art ' + i); }
    for (const f of ['f1', 'f2', 'unsorted', 'f3']) { setActiveFolder(f); shot('ordner ' + f); }
    libraryPage('home'); await click('[data-folder-id="f1"]'); shot('ordner geklickt'); await click('.folder-badge'); shot('marke geklickt'); await click('#folderTrail button'); shot('pfad geklickt');
    await click('#folderTrail button'); libraryPage('files');
    for (const q of ['übung', 'zell', '#ableitung', 'file:mathe', 'integral OR mitose', '"im zell"', 'gibtsnicht <x>', '-mathe zell', '   ', 'x"y', '']) { $('#librarySearch').value = q; renderLibrary(); await wait(2); shot('suche ' + q); }
    toggleConflictsOnly(); await wait(); shot('konflikte'); toggleConflictsOnly();
    state.books = []; state.folders = []; libraryPage('files'); shot('leer dateien'); libraryPage('home'); shot('leer start'); libraryPage('activity'); shot('leer aktivitaet'); reset(); libraryPage('files');

    /* Kartenmenue */
    const menu = (b) => $(`[data-book-id="${CSS.escape(b)}"] .notebook-menu-btn`), card1 = '#libraryGrid [data-book-id="b1"]';
    await click(menu('b1')); shot('menue auf'); await click(menu('b2')); shot('menue wechselt'); await click(menu('b2')); shot('menue zu');
    await click(menu('b1')); await click('#libraryHeading'); shot('menue daneben'); await click(menu('b1')); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await wait(); shot('menue esc'); note('menue fokus', document.activeElement === menu('b1'));
    $(card1).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); await wait(); shot('menue rechtsklick');
    const calls = [], keep = {}; for (const f of ['openBookInSplit', 'exportBookJSON', 'exportGoodNotes', 'duplicateBook', 'deleteBook', 'openBookView', 'openDeckLearn', 'openDeckView', 'openDeckStats', 'openCreationWheel']) { keep[f] = window[f]; window[f] = (a, b) => { b?.stopPropagation?.(); calls.push([f, a?.id ?? a, typeof b === 'object' ? 'ereignis' : b ?? null]); }; }
    const pick = FederwerkMove.pickForBook; FederwerkMove.pickForBook = (a, e) => { e?.stopPropagation(); calls.push(['pick', a]); };
    for (const b of ['b1', 'b5', 'b:3"\'', 'b7']) for (let i = 0; i < $$(`[data-book-id="${CSS.escape(b)}"] .notebook-menu button`).length; i++) await click($$(`[data-book-id="${CSS.escape(b)}"] .notebook-menu button`)[i]);
    await click(card1); $('#librarySearch').value = 'integral'; renderLibrary(); await click(card1); $('#librarySearch').value = ''; libraryPage('home'); await click('#dashNewWorkspace'); await click('.dash-recent-card'); await click('#activityItems button'); libraryPage('activity'); await click('#libraryGrid button:nth-child(3)');
    note('aufrufe', calls); Object.assign(window, keep); FederwerkMove.pickForBook = pick;

    /* Echte Aenderungen aus der Bibliothek */
    libraryPage('files'); duplicateBook('b1'); await wait(); shot('dupliziert'); moveBookToFolder('b2', 'f1'); await wait(); shot('verschoben'); note('buecher', state.books.map((b) => [b.title, b.folderId, b.pages.length]));
    state.books[0].title = 'Umbenannt ä'; renderLibrary(); await wait(); shot('umbenannt');
    window.FederwerkIserv && (FederwerkIserv.linked = true); renderDashboardRecent(); libraryPage('home'); await wait(); shot('mit iserv');

    /* Buchansicht: Seiten, Papier, Werkzeuge, Zeichnen, Rueckgaengig */
    const BOOK = ['#pageRail', '#stageStack', '#statusPage', '#statusTool', '#fingerDrawToggle'];
    reset(); openBookView('b1'); await wait(120); shot('buch', ...BOOK);
    addPage(); await wait(); setPaper('blank-square'); await wait(); shot('seite neu, quadratisch', ...BOOK); setPageSize('a4l'); await wait(); shot('querformat', ...BOOK); undo(); undo(); undo(); await wait(); shot('dreimal zurueck', ...BOOK); redo(); await wait(); shot('wieder vor', ...BOOK); undo();
    await click('#pageRail .page-thumb:nth-child(2)'); await wait(400); shot('vorschau geklickt', ...BOOK); { const d = $('#pageRail .page-thumb'); const e = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }); d.dispatchEvent(e); note('vorschau taste', e.defaultPrevented); } await wait(400); shot('vorschau enter', ...BOOK);
    await click('.page-thumb--template'); await wait(300); note('vorlage', openBook().pages.map((p) => [p.strokes.length, p.texts.length])); shot('vorlage', ...BOOK); undo();
    { const got = [], keep = FederwerkMove.pickForPage; FederwerkMove.pickForPage = (i, p, e) => { e.stopPropagation(); got.push([i, p]); }; await click('#pageRail .thumb-move'); FederwerkMove.pickForPage = keep; note('seite verschieben', [got, panePageId(0)]); } renderAll(); shot('vorschau danach', ...BOOK);
    gotoPageInPane('p1', 0); await wait(900);
    const at = (x, y, type, more) => { const st = $('#stage'), r = st.getBoundingClientRect(); st.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, isPrimary: true, pointerType: 'pen', pressure: 0.5, buttons: 1, clientX: r.left + r.width * x, clientY: r.top + r.height * y, ...more })); };
    const draw = (points, more) => { at(...points[0], 'pointerdown', more); for (const p of points.slice(1)) at(...p, 'pointermove', more); at(...points[points.length - 1], 'pointerup', more); };
    const ids = () => state.books.find((b) => b.id === 'b1').pages.map((p) => p.strokes.map((s) => [s.tool, s.points.length, s.points[0].x.toFixed(3), s.points.at(-1).y.toFixed(3)]));
    setTool('pen'); draw([[0.2, 0.5], [0.3, 0.6], [0.5, 0.55], [0.7, 0.7]]); note('strich', ids()); shot('strich', '#stage', '#pageRail');
    setTool('move'); draw([[0.05, 0.1], [0.95, 0.1], [0.95, 0.95], [0.05, 0.95], [0.05, 0.2]]); shot('lasso', '#stage'); draw([[0.4, 0.55], [0.45, 0.6], [0.5, 0.65]]); note('verschoben', ids()); shot('verschoben tinte', '#stage');
    setTool('eraser'); draw([[0.2, 0.5], [0.3, 0.6], [0.5, 0.55]]); note('radiert', ids()); undo(); note('radiert zurueck', ids());
    setTool('pen'); draw(Array.from({ length: 40 }, (_, i) => [0.3 + (Math.floor(i / 5) % 2 ? 4 - (i % 5) : i % 5) * 0.05, 0.6 + (i % 3) * 0.004])); note('gekritzelt', ids()); shot('buehne danach', '#stage', '#pageRail');
    document.activeElement?.blur?.(); for (const k of ['l', 'p', 'End', 'Home', 'PageDown']) { document.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); await wait(700); shot('taste ' + k, '#statusTool', '#statusPage'); }
    toggleSplit(); await wait(150); note('geteilt', [split.enabled, split.active, split.panes]); closeSplit(); await wait(60);

    openCraftOverlay(); shot('artcraft', '#craftAppGrid'); state.books.push({ id: 'pdf', title: '', kind: 'pdf', pages: [page(99)], updatedAt: 1 }); setActiveFolderId('all'); renderCraftApps(); shot('artcraft mit pdf', '#craftAppGrid'); state.books.pop(); closeCraftOverlay();

    /* Graph */
    state.books[1].pages[0].texts[0].html = 'siehe [[Brief]] und [[Übung 2]] und [[Übung 10]]'; openGraphOverlay(); shot('graph', '#graphCanvas', '#graphInfo'); setGraphMode('local'); shot('graph lokal', '#graphCanvas', '#graphInfo');
    { const c = $('#graphCanvas'), r = c.getBoundingClientRect(), hits = []; for (let y = 0; y < r.height; y += 23) for (let x = 0; x < r.width; x += 23) hits.push(graphNodeAt({ clientX: r.left + x, clientY: r.top + y })?.title || 0); note('graph treffer', hits.join()); } closeGraphOverlay();

    /* Zeiten: grosse Bibliothek, grosses Buch */
    const time = (name, f, n = 12) => { f(); const all = []; for (let i = 0; i < n; i++) { const t = performance.now(); f(i); all.push(performance.now() - t); } all.sort((a, b) => a - b); times[name] = +all[n >> 1].toFixed(2); };
    showLibrary(); state.books = Array.from({ length: 500 }, (_, i) => ({ ...fresh()[i % 10], id: 'g' + i, title: 'Buch ' + i })); libraryPage('files');
    time('Bibliothek 500 neu', () => renderLibrary()); time('Bibliothek 500, Ordner und zurueck', (i) => setActiveFolder(i % 2 ? 'f1' : 'all'));
    const big = { ...fresh()[0], id: 'gross', pages: Array.from({ length: 300 }, (_, i) => page('g' + i, { strokes: Array.from({ length: 40 }, (_, k) => ({ ...line(50 + k, 60 + k * 30), id: 'k' + i + '-' + k })) })) };
    state.books = [big]; openBookView('gross'); await wait(200); setTool('pen');
    { at(0.2, 0.5, 'pointerdown'); const all = []; for (let i = 0; i < 400; i++) { const t = performance.now(); at(0.2 + i / 900, 0.5 + Math.sin(i / 9) / 9, 'pointermove'); all.push(performance.now() - t); } at(0.6, 0.5, 'pointerup'); all.sort((a, b) => a - b); times['pointermove Stift Median'] = +all[200].toFixed(3); times['pointermove Stift 95 %'] = +all[380].toFixed(3); }
    time('Seite dazu und zurueck, 300 Seiten', () => { addPage(); undo(); }, 5); time('Vorschau neu, 300 Seiten', () => { invalidateRail(0); renderAll(); }, 5); time('persistNow, 300 Seiten', () => persistNow(), 5);
  }
  run().catch((e) => errors.push('Ablauf: ' + (e.stack || e))).finally(() => fetch('/__result', { method: 'POST', body: JSON.stringify({ shots, errors, times }) }));
})();
