/* Zufallsvergleich ganzer Ablaeufe: Original und Port bekommen dieselben Aktionen, nach
 * jeder Aktion muessen Zustand, Verlauf, Speicheraufrufe, Meldungen und Masse gleich sein.
 *   node tests/fuzz-app.cjs [Saat] [Aktionen] */
const { load, firstDiff } = require('./pair.cjs');
let seed = +(process.argv[2] || 7), rounds = +(process.argv[3] || 4000);
const total = rounds; let rnd = seed * 7919 + 1;
const r = (n) => (rnd = (rnd * 48271) % 2147483647) % n, pick = (a) => a[r(a.length)];
const page = (id) => ({ id, strokes: Array.from({ length: r(5) }, (_, i) => stroke(id + 's' + i)), texts: r(3) ? [] : Array.from({ length: 1 + r(3) }, (_, i) => ({ id: id + 't' + i, x: r(1000) / 997, y: r(100) / 100, html: pick(['Tä <b>x</b>', '', 'lang 😀']), ...(r(2) ? {} : { fontSize: pick([12, 17.5, 0, '20']), color: pick(['#2a1a0e', 'rgb(1, 2, 3)', '']), align: pick(['left', 'center', undefined]) }) })), images: r(4) ? [] : Array.from({ length: 1 + r(2) }, (_, i) => ({ id: id + 'i' + i, x: r(90) / 100, y: 0.1, w: 0.05 + r(90) / 100, src: pick(['data:image/png;base64,AA', 'blob:abc']) })), bg: r(4) ? null : 'data:x', ...(r(4) ? {} : { size: pick([{ w: 1000, h: 1000 }, { w: 1414, h: 1000 }, { w: 700, h: 900 }]) }) });
const stroke = (id) => { let x = r(900), y = r(1200); return { id, tool: pick(['pen', 'pen', 'marker']), color: '#123456', size: 1 + r(4), points: Array.from({ length: 1 + r(20) }, () => ({ x: (x += r(41) - 20), y: (y += r(41) - 20), p: r(11) / 10 })) }; };
const books = ['A', 'B', 'C'].map((k, i) => ({ id: 'b' + k, title: pick(['Mathe', 'Über 😀', 'Dokument 3']) + k, kind: 'notebook', paper: pick(['dots-a4', 'blank-square', 'lined', '']), updatedAt: 1000 + i, folderId: null, pages: Array.from({ length: 1 + r(5) }, (_, n) => page('p' + k + n)) }));
const folders = [{ id: 'f1', name: 'Schule', parentId: null, createdAt: 1, updatedAt: 1 }, { id: 'f2', name: 'Ä', parentId: 'f1', createdAt: 1, updatedAt: 1 }];

(async () => {
  const pair = [load(false, { books, folders }), load(true, { books, folders, patch: process.env.BREAK && ((src) => { const [a, b] = process.env.BREAK.split('=>'); if (!src.includes(a)) throw new Error('Stelle fehlt'); return src.replace(a, b); }) })];
  const both = async (f) => { for (const t of pair) { let v; try { v = await f(t.g, t); } catch (e) { v = 'Fehler ' + e.message; } t.env.log.push(['ergebnis', v === undefined || v?.target ? null : typeof v === 'object' ? JSON.parse(JSON.stringify(v ?? null)) : v]); } };
  const seen = {};
  let last = 'Start', gesture = null;
  const events = {}; // was wirklich passiert ist: ohne Treffer waere der Vergleich blind
  const count = () => { for (const [n, v] of pair[0].env.log) { const k = n === 'ergebnis' ? (typeof v === 'string' && v.startsWith('Fehler') ? v.slice(0, 70) : null) : n; if (k) events[k] = (events[k] || 0) + 1; } };
  const compare = (full) => { count(); const d = firstDiff(pair[0].dump(full), pair[1].dump(full)); if (d) { console.log(`ABWEICHUNG nach "${last}" (Saat ${seed}, noch ${rounds})${d}`); process.exit(1); } };
  for (const t of pair) await t.settle();
  await both((g) => g.openBookView('bA')); compare(true);
  const at = () => ({ clientX: r(1400), clientY: r(1400), pressure: r(12) / 10 });
  const point = (type) => ({ pointerId: 1, pointerType: type, isPrimary: true, button: 0, buttons: 1, timeStamp: 0, ...at() });
  const ops = {
    addPage: (g) => g.addPage(), duplicatePage: (g) => g.duplicatePage(), template: (g) => g.duplicatePageAsTemplate(), deletePage: (g) => g.deletePage(), clearPage: (g) => g.clearPage(), clearBg: (g) => g.clearPageBg(),
    undo: (g) => g.undo(), undo2: (g) => g.undo(), undo3: (g) => { g.undo(); g.undo(); g.undo(); }, redo: (g) => g.redo(), redo2: (g) => { g.redo(); g.redo(); },
    paper: () => { const v = pick(['blank-square', 'dots-a4', 'blank-a5', 'grid', 'quatsch']); return (g) => g.setPaper(v); },
    pageSize: () => { const v = pick(['__auto', 'a4p', 'a4l', 'square', '__custom', null, { w: 800, h: 1200 }, { w: 'x' }, { w: 1000, h: 1000 }]); return (g) => g.setPageSize(v); },
    importPages: () => { const id = pick(['bA', 'bB', 'bC', 'x']), range = pick(['', '1', '2-3', '9']); return (g) => g.importPagesFromBook(id, range); },
    open: () => { const id = pick(['bA', 'bB', 'bC', 'x']); return (g) => g.openBookView(id); }, split: (g) => g.toggleSplit(), swap: (g) => g.swapSplitPanes(),
    pane: () => { const i = r(2); return (g) => g.setActivePane(i, true); }, goto: () => { const n = r(6); return (g) => { const b = g.openBook(); if (b) g.gotoPageInPane(b.pages[n % b.pages.length].id, g.activePaneIdx()); }; },
    rename: () => { const v = pick(['', 'Neu', 'Über 😀']); return (g) => g.renameBook(v); }, duplicateBook: () => { const id = pick(['bA', 'bB']); return (g) => { if (g.state.books.length < 9) g.duplicateBook(id); }; }, notebook: (g) => { if (g.state.books.length < 9) g.createNotebook(); },
    deleteBook: (g) => { if (g.state.books.length > 4) return g.deleteBook(g.state.books[0].id); }, office: () => { const k = pick(['doc', 'sheet', 'x']); return (g) => g.nextOfficeNumber(k, 'Dokument'); },
    tool: () => { const v = pick(['pen', 'pen', 'marker', 'eraser', 'text', 'move', 'move', 'laser']); return (g) => g.setTool(v); }, finger: () => { const v = r(2); return (g) => g.setFingerDraw(v); }, eraser: () => { const v = pick(['standard', 'precision', 'stroke']), h = r(2); return (g) => { g.setEraserMode(v); g.setEraserHighlighterOnly(h); }; },
    persist: () => { const o = pick([undefined, 'sync']); return (g) => g.persistNow(o); }, flush: (g) => g.flushLibraryBeforeSwitch(), touch: (g) => { g.touchBook(); g.persistSoon(); },
    otherTab: () => { // geaendert, neu oder geloescht; per Speicherereignis oder erst beim eigenen Speichern
      const kind = r(3), n = r(4), now = r(2), stamp = rounds; return async (g, t) => {
        t.env.other = (st) => { t.env.other = null; const b = st.books[n % st.books.length], ids = new Set(); if (kind === 0) { b.title = 'Fremd ' + stamp; b.updatedAt = stamp; b.pages[0].strokes = []; ids.add(b.id); } else if (kind === 1) { st.books.push({ ...JSON.parse(JSON.stringify(b)), id: 'tab' + stamp, title: 'Neu' }); ids.add('tab' + stamp); } else if (st.books.length > 3) { st.books = st.books.filter((x) => x !== b); ids.add(b.id); } return ids; };
        if (now) { t.windowEvent('storage', { key: 'x:fw-stamp' }); t.windowEvent('storage', { key: 'sonstwas' }); await t.settle(); } else g.persistNow();
      }; },
    folder: (g) => g.createFolderUI(null), dropFolder: () => { const i = r(3); return (g) => { const f = g.state.folders[i]; return f && g.deleteFolderUI(f.id); }; }, moveBook: () => { const i = r(3); return (g) => g.moveBookToFolder(g.state.books[0].id, g.state.folders[i]?.id || null); },
    mirror: () => { const v = pick([{ old: { deleted: true, updatedAtMs: 5 } }, { f1: { deleted: true, updatedAtMs: 1 }, f9: { name: 'Fern', updatedAtMs: 9e12 } }, { a: null }]); return (g, t) => { t.env.storage.set('federwerkFoldersV1', JSON.stringify(v)); return g.refreshFoldersFromMirror(); }; },
    tick: () => { const ms = pick([1, 50, 399, 401, 1300]); return (g, t) => t.tick(ms); }, resize: () => { const n = r(1000), w = 300 + r(1300), h = 400 + r(900); return (g, t) => { t.env.sizes = n; g.innerWidth = w; g.innerHeight = h; t.windowEvent('resize', {}); }; },
    key: () => { const e = { key: pick(['b', 'B', 'l', 'P', 'p', 'Escape', 'PageDown', 'PageUp', 'Home', 'End', 'ArrowLeft', 'ArrowRight', 'Delete', undefined, 'ß']), ctrlKey: !r(3), altKey: !r(3), shiftKey: !r(2) }; return (g, t) => t.keydown(e); },
    tap: () => { // ein bis vier Finger, auch mit Stift, Zittern, Abbruch, Zoom dazwischen
      const at1 = at(), n = 1 + r(4), wild = !r(4), ms = pick([5, 60, 250, 299, 300, 700]), odd = r(8), idx = r(2), fingers = Array.from({ length: n }, (_, i) => ({ clientX: at1.clientX + i * 60, clientY: at1.clientY, touchType: odd === 1 ? 'stylus' : 'direct' })), jitter = wild ? 40 : r(14);
      return (g, t) => { const s = t.stage(idx) || t.stage(0); if (!s) return; for (let i = 1; i <= n; i++) s.fire('touchstart', { touches: fingers.slice(0, i) }); s.fire('touchmove', { touches: fingers.map((f) => ({ ...f, clientX: f.clientX + jitter })) }); if (odd === 2) s.fire('paperzoom'); if (odd === 3) s.fire('touchcancel', { touches: [] }); t.tick(ms); for (let i = n - 1; i >= 0; i--) s.fire('touchend', { touches: fingers.slice(0, i) }); }; },
    box: () => { // Textfeld oder Bild ziehen, Bild skalieren, anklicken; danach oft Rueckgaengig
      const kind = pick(['textLayer', 'imgLayer', 'imgLayer']), i = r(2), a = at(), list = Array.from({ length: r(4) }, at), how = r(4), back = r(2), idx = r(3) ? 0 : 1, move = r(4), full = r(3); return (g, t) => {
        if (move) g.setTool('move'); const p = g.currentPage(); if (full && p && !g.liveReadonly() && !p.texts.length && !p.images.length) { p.texts.push({ id: 'neu', x: 0.3, y: 0.4, html: 'n' }); p.images.push({ id: 'neub', x: 0.3, y: 0.4, w: 0.2, src: 'data:n' }); g.renderAll(); }
        const layer = t.el(kind + (idx ? 'B' : '')) || t.el(kind), node = layer?.childNodes[i]; if (!node || !(node.onclick)) return; const ev = { ...a, target: node, preventDefault() {}, stopPropagation() {} };
        if (how === 0) node.onclick(ev); else if (how === 1 && kind === 'imgLayer') node.childNodes[1].onpointerdown(ev); else node.onpointerdown?.(ev);
        for (const e of list) t.windowEvent('pointermove', e); t.windowEvent('pointerup', {}); if (back) g.undo(); }; },
    select: () => { // alles einfangen, dann an der Auswahl ziehen: Zittern, weit ueber den Rand, Abbruch
      const steps = Array.from({ length: 1 + r(5) }, () => [r(3) ? r(500) - 250 : r(3) / 10, r(3) ? r(500) - 250 : r(3) / 10]), cancel = !r(5), back = r(2), del = !r(6); return (g, t) => {
        g.setTool('move'); const s = t.stage(0), p = g.panePage(0); if (!s || !p) return; g.setActivePane(0, true); const b = s.getBoundingClientRect(), d = g.paneDims(0), ev = (x, y) => ({ pointerId: 1, pointerType: 'pen', isPrimary: true, button: 0, buttons: 1, clientX: b.left + x / d.w * b.width, clientY: b.top + y / d.h * b.height }), ink = () => t.env.log.push(['auflage', s.querySelector('[data-part="overlayCanvas"]')?.ink]);
        const corners = [[-900, -900], [3000, -900], [3000, 4000], [-900, 4000]]; s.fire('pointerdown', ev(...corners[0])); for (const c of corners) s.fire('pointermove', ev(...c)); ink(); s.fire('pointerup', ev(...corners[3])); ink();
        const first = p.strokes.find((x) => x.points.length)?.points[0]; if (!first) return; s.fire('pointerdown', ev(first.x, first.y)); for (const m of steps) { s.fire('pointermove', ev(first.x + m[0], first.y + m[1])); ink(); } s.fire(cancel ? 'pointercancel' : 'pointerup', ev(first.x, first.y)); if (del) t.keydown({ key: 'Delete' }); if (back) g.undo(); }; },
    laser: () => { const list = Array.from({ length: 3 + r(30) }, at), gaps = list.map(() => pick([1, 9, 9, 40, 300])); return (g, t) => { g.setTool('laser'); const s = t.stage(0); if (!s) return; list.forEach((e, i) => { s.fire(i ? 'pointermove' : 'pointerdown', { ...e, pointerId: 1, pointerType: 'mouse', isPrimary: true, buttons: 1 }); t.tick(gaps[i]); t.env.log.push(['auflage', s.querySelector('[data-part="overlayCanvas"]')?.ink]); }); }; },
    scroll: () => { const y = r(9) ? r(6000) : -5, i = r(2); return (g, t) => { const sc = t.el('stageScroll' + (i ? 'B' : '')); sc.scrollTop = y; sc.fire('scroll'); t.tick(20); }; },
    print: (g) => { g.setFlowMountAll(true); g.setFlowMountAll(false); }, size: () => { const v = pick(['1', '7', '24']); return (g, t) => { const c = '#00' + v.padStart(4, '0'); /* wie im Browser: erst der Regler, dann der Aufruf */ t.el('penSize').value = v; g.setSize(v); t.el('penColor').value = c; g.setColor(c); }; },
    json: () => { const pages = Array.from({ length: r(3) }, () => ({ strokes: pick([[], null, [stroke('x')]]), texts: pick([[{ html: 'x' }], {}, undefined]), images: pick([[], 'a']), bg: pick([null, 3, 'data:y']), size: pick([null, 'square', 'a4p', 'nix', { w: 1000, h: 1414 }, { w: 90, h: 5000 }, { w: '800', h: 900 }, 7]) })), b = { id: 'alt', title: pick(['Alt', '', 0, 'ä😀']), paper: pick(['', 'grid', 'x', null]), kind: pick(['flashcards', 'deck', 'pdf', 'notebook', undefined, 5]), folderId: 'weg', pages, ...pick([{}, { cards: [] }, { cards: [{ id: 'c', front: 'a' }, null] }, { cards: 'x' }, { office: { kind: 'doc', blocks: [] } }]) }, all = r(3) ? b : { books: [b, 7, { pages: 1 }] };
      return (g) => { const got = [].concat(g.normalizeBook(all) || []); if (g.state.books.length < 9 && got[0] && !got[0].office && got[0].kind !== 'flashcards') g.state.books.push(got[0]); return got; }; },
    readonly: () => { const v = !r(4); return (g, t) => { t.env.readonly = v; }; },
    dock: () => { const a = at(), list = Array.from({ length: 1 + r(5) }, at), reset = !r(6), type = pick(['mouse', 'touch']), button = r(5) ? 0 : 2; return (g, t) => { const grip = t.el('toolbarGrip'); if (reset) grip.fire('dblclick'); grip.fire('pointerdown', { ...a, pointerType: type, button, pointerId: 1 }); for (const e of list) grip.fire('pointermove', e); t.env.sizes++; grip.fire('pointerup'); t.windowEvent('orientationchange', {}); }; },
    wheel: () => { const e = { ...at(), ctrlKey: !!r(5), deltaY: r(400) - 200, deltaMode: r(3) }; return (g, t) => t.el('stageScroll').fire('wheel', e); },
    pinch: () => { const list = Array.from({ length: 2 + r(8) }, () => [at(), at()]), near = r(2); if (near) for (let i = 1; i < list.length; i++) list[i] = list[i - 1].map((q) => ({ clientX: q.clientX + r(5) - 2, clientY: q.clientY + r(5) - 2 })); return (g, t) => { const sc = t.el('stageScroll'), on = (two) => ({ touches: two.map((q) => ({ ...q, target: sc })) }); sc.fire('touchstart', on(list[0])); for (const two of list.slice(1)) sc.fire('touchmove', on(two)); sc.fire('touchend', on([])); }; },
    graph: () => { const m = pick(['local', 'global']), d = 1 + r(2); return (g, t) => { t.el('graphDepth').value = String(d); g.openGraphOverlay(); g.setGraphMode(m); t.el('graphOverlay').classes.clear(); return Array.from({ length: 12 }, (_, i) => g.graphNodeAt({ clientX: 100 * i, clientY: 60 * i })?.id || null); }; },
    names: () => { const s = pick(['Mathe 1/2', 'Ä😀 b', '..', 'x.PNG', 'a:b*c?', '']); return (g) => { const b = g.openBook(); if (!b) return; const t = b.title; b.title = s; const out = [], keep = g.download; g.download = (n) => out.push(n); g.exportBookJSON(b.id); g.exportGoodNotes(b.id); return new Promise((ok) => setTimeout(() => { g.download = keep; b.title = t; ok(out); }, 2)); }; },
    smart: () => { const s = Array.from({ length: 1 + r(3) }, (_, i) => ({ ...stroke('n' + rounds + i), tool: pick(['pen', 'pen', 'pen', 'x']), size: pick([1, 2, 0.1, NaN]) })); if (r(2)) for (const q of s) for (const p of q.points) { p.x = Math.abs(p.x) % 900; p.y = Math.abs(p.y) % 900; } return (g) => g.window.FederwerkSmartInkHost.insert(JSON.parse(JSON.stringify(s))); },
    gesture: () => { // vollstaendige Zeigergeste, auch mit Zweitfinger, Handballen und Abbruch
      const type = pick(['pen', 'pen', 'mouse', 'touch']), kind = r(4), steps = 1 + r(30), start = point(type), list = [];
      let x = start.clientX, y = start.clientY;
      for (let i = 0; i < steps; i++) { if (kind === 0) x += (Math.floor(i / 3) % 2 ? -1 : 1) * (14 + r(8)); else { x += r(61) - 30; y += r(61) - 30; } list.push({ ...point(r(12) ? type : 'touch'), clientX: x, clientY: y, isPrimary: !!r(15), timeStamp: i * 9, buttons: r(9) ? 1 : 0 }); }
      const second = !r(8), cancel = !r(8), idx = r(2), hover = { ...point('pen'), buttons: 0 };
      return (g, t) => { const s = t.stage(idx) || t.stage(0); if (!s) return; s.fire('pointermove', hover); s.fire('pointerdown', start); list.forEach((e, i) => { if (second && i === 2) s.fire('pointerdown', { ...e, isPrimary: false, pointerType: 'touch' }); if (i % 4 === 3) t.tick(7); s.fire('pointermove', e); if (i % 5 === 2 || i === list.length - 1) t.env.log.push(['auflage', s.querySelector('[data-part="overlayCanvas"]')?.ink]); }); const end = list[list.length - 1]; s.fire(cancel ? 'pointercancel' : 'pointerup', end); };
    },
  };
  const direct = new Set(Object.keys(ops).filter((k) => ops[k].length));
  const names = Object.keys(ops).concat(Array(14).fill('gesture'), Array(4).fill('box'), 'tap', 'tap', 'scroll', 'select', 'select', 'undo', 'redo', 'undo', 'key', 'tick', 'tool', 'tool');
  while (rounds-- > 0) {
    last = pick(names); seen[last] = (seen[last] || 0) + 1;
    await both(direct.has(last) ? ops[last] : ops[last]());
    if (!r(6)) for (const t of pair) await t.settle();
    compare(!!process.env.FULL || last === 'box' || rounds % 5 === 0);
  }
  for (const t of pair) { t.tick(5000); await t.settle(); }
  compare(true);
  const s = pair[1].get();
  console.log(`identisch: ${total} Aktionen, Saat ${seed}; am Ende ${s.state.books.length} Buecher, ${s.state.books.reduce((n, b) => n + b.pages.length, 0)} Seiten, ${s.undoStack.length} Verlaufseintraege`);
  if (process.env.SEEN) console.log(seen, events);
})().catch((e) => { console.error(e); process.exit(1); });
