/* Zufallsvergleich je Funktion: Original aus js/app.js gegen Port, auch mit kaputten Werten.
 *   node tests/fuzz-app-core.cjs [Faelle je Funktion] */
const { load, firstDiff, plain } = require('./pair.cjs');
const N = +(process.argv[2] || 12000);
let rnd = 4711; const r = (n) => (rnd = (rnd * 48271) % 2147483647) % n, pick = (a) => a[r(a.length)], f = () => r(1e6) / 997;
const text = () => { let s = ''; for (let i = r(9); i > 0; i--) s += pick(['Dokument', ' ', '3', '12', '\t', '\u00a0', 'ä', 'Ö', 'ß', '😀', '/', ':', '"', '.', '..', '.pdf', '.JPEG', '.png', '-', '_', '(', '1e3', '\n', '\ud83d', 'K', 'é', '٣', '.json', '.GoodNotes', '.excalidraw', '.pdf', 'x'.repeat(120)]); return s; };
(async () => {
  const a = load(false), b = load(true);
  await a.settle(); await b.settle();
  let bad = 0, total = 0; const time = {};
  const check = (name, n, make, run, hits) => {
    let useful = 0; const t0 = performance.now(), spent = [0, 0];
    for (let i = 0; i < n; i++) {
      const input = make(), out = [a, b].map((t, k) => { const arg = structuredClone(input), t1 = performance.now(); let v; try { v = run(t.g, arg, t); } catch (e) { v = 'Fehler ' + e.message; } spent[k] += performance.now() - t1; return JSON.stringify(v === undefined ? null : v); });
      if (!hits || hits(out[0], input)) useful++;
      total++;
      if (out[0] !== out[1] && bad++ < 6) console.log('ABWEICHUNG', name, JSON.stringify(input).slice(0, 400), firstDiff(...out));
    }
    time[name] = { Faelle: n, wirksam: useful, 'µs JS': +(spent[0] / n * 1000).toFixed(1), 'µs Port': +(spent[1] / n * 1000).toFixed(1) };
  };
  const strokes = (n, near) => Array.from({ length: n }, (_, i) => { let x = near + r(80) - 40, y = near + r(60) - 30; return { id: 's' + i, tool: pick(['pen', 'pen', 'pen', 'marker']), closed: !r(9), size: 1 + r(5), points: Array.from({ length: r(12) }, () => ({ x: (x += r(31) - 15), y: r(60) ? (y += r(31) - 15) : pick([NaN, Infinity, undefined]), p: 0.5 })) }; });

  check('trimHistory', N, () => Array.from({ length: r(90) }, () => ({ n: r(9) ? r(1e6) : r(6e7) })), (g, list) => { const s = list.map((x) => ({ length: x.n })); g.trimHistory(s); return s; }, (o, i) => JSON.parse(o).length < i.length);
  check('replayPageChange', N, () => {
    const ids = 'abcdefg'.split(''), p = (id) => ({ id, v: r(3) }), some = () => ids.filter(() => r(3)).sort(() => r(3) - 1);
    const from = some(), to = r(4) ? from.filter(() => r(5)).concat(r(2) ? ['n'] : []) : some(), now = (r(3) ? to : some()).slice();
    if (!r(6) && now.length) now.push(pick(now)); // doppelte ID
    const all = [...new Set([...from, ...to])].filter(() => r(3)), pages = all.map((id) => ({ id, from: from.includes(id) ? p(id) : undefined, to: to.includes(id) ? p(id) : undefined }));
    if (!r(8) && pages.length) pages.push({ ...pick(pages) });
    const live = now.map((id) => { const c = pages.find((x) => x.id === id); return r(5) && c?.to ? c.to : !r(3) && c?.from ? c.from : p(id); });
    return { live: live.length ? live : [p('z')], s: { bookId: 'x', pageId: 'a', change: { from, to }, pages } };
  }, (g, { live, s }, t) => { const book = { id: 'x', pages: live }, to = []; let after; const keep = g.restore, toast = []; g.restore = (j) => { after = j; }; g.FederwerkUX = { toast: (m) => toast.push(m) }; g.replayPageChange([1], to, plain(s), book); g.restore = keep; return [after, to, toast]; }, (o, i) => JSON.stringify(JSON.parse(JSON.parse(o)[0]).pages) !== JSON.stringify(i.live));
  check('Lasso', N, () => { const q = 100 + r(200); let x = q - 60, y = q - 60; return { page: { id: 'p', strokes: strokes(1 + r(12), q) }, poly: Array.from({ length: r(20) }, () => ({ x: (x += r(61) - 15), y: r(99) ? (y += r(61) - 20) : NaN })) }; },
    (g, { page, poly }, t) => { g.finishStrokeLasso(page, poly); const s = t.get(); return [s.selectedStrokeIds, s.selectedStrokePageId]; }, (o) => JSON.parse(o)[0].length);
  check('Kritzeln', N, () => { const q = 200 + r(200); let x = q, y = q; const w = 2 + r(5), step = 6 + r(16); return { list: strokes(1 + r(8), q), trail: r(40) ? Array.from({ length: r(45) }, (_, i) => ({ x: (x += (Math.floor(i / w) % 2 ? -1 : 1) * (step + r(5)) + f() / 1e4), y: (y += r(5) - 2 + f() / 1e4) })) : null }; },
    (g, { list, trail }) => g.scratchVictims(list, trail).map((s) => s.id), (o) => JSON.parse(o).length);
  check('freie Nummer', N, () => ({ k: pick(['doc', 'sheet']), titles: Array.from({ length: r(8) }, () => (r(2) ? 'Dokument ' + r(40) : text())) }), (g, { k, titles }) => { g.state.books = titles.map((title) => ({ id: '1', title, pages: [], office: { kind: 'doc' } })); const n = g.nextOfficeNumber(k, 'Dokument'); g.state.books = []; return n; }, (o) => o !== '1');
  check('Anhangsname', N, text, (g, s) => g.federwerkCanvasAttachment({ toDataURL: () => 'data:,AAAA', width: 1, height: 1 }, s).filename);
  check('Dateiweg', N, () => text() + pick(['', '.PDF', '.json', '.Excalidraw', '.goodnotes', '.goodnotes ']), (g, name, t) => { const log = []; const keep = {}; for (const k of ['createDrawing', 'importPdfWorkspace', 'importGoodNotes', 'importAllJSON', 'openBookView', 'importDocumentsAsPages']) { keep[k] = g[k]; g[k] = (x) => { log.push([k, x?.target?.files?.[0]?.name ?? x?.name ?? 0]); }; } void g.importLibraryFiles({ files: [{ name }], value: '' }); for (const k in keep) g[k] = keep[k]; g.state.books = []; return log; });
  check('Strichpruefung', N, () => { const l = strokes(1 + r(4), 300).map((s) => ({ ...s, tool: r(12) ? 'pen' : 'x', color: r(12) ? '#a0B1c2' : pick(['rot', null, '#12345']), size: pick([0.3, 3, 12, 12.1, NaN, '3', undefined].concat([2, 2, 2, 2, 2, 2])) })); if (r(3)) for (const s of l) s.points = s.points.map((p) => ({ x: Math.abs(p.x) || 1, y: Number.isFinite(p.y) ? Math.abs(p.y) : 2, p: r(30) ? 0.5 : pick([1.1, null, '1']) })).concat([{ x: 1, y: 1, p: 1 }]); return l; },
    (g, l) => { g.state.books = [{ id: 'q', kind: 'notebook', paper: 'dots-a4', pages: [{ id: 'p', strokes: [], texts: [], images: [] }] }]; g.__set((x) => { x.split.panes[0] = { bookId: 'q', pageId: 'p' }; }); g.renderCanvas = g.redrawPageThumb = () => {}; g.window.FederwerkSmartInkHost.insert(l); return g.state.books[0].pages[0].strokes.length; }, (o) => !o.includes('Fehler'));
  check('Loeschvermerke', N, () => { const o = () => { const m = {}; for (const k of ['a', 'b', '7', 'ä', 'c', '1']) if (r(2)) m[k] = pick([null, { deleted: true, updatedAtMs: 1 }, { deleted: 0, name: 'x' }, { name: 'y' }, { deleted: 'ja' }]); return m; }; return { folders: ['a', 'b', '7', 'ä'].filter(() => r(2)).map((id) => ({ id, name: id, updatedAt: 1 })), prev: r(20) ? JSON.stringify(o()) : pick(['', 'null', '[]', 'kaputt', '3']) }; },
    (g, { folders, prev }, t) => { g.state.folders = folders; t.env.storage.set('federwerkFoldersV1', prev); g.pushFoldersToMirror(); g.state.folders = []; return t.env.storage.get('federwerkFoldersV1'); });
  check('Seitenbreiten', N, () => ({ n: r(1e6), w: 200 + r(1500), h: r(1400), sizes: Array.from({ length: 1 + r(5) }, () => pick([undefined, { w: 1 + r(3000), h: 1 + r(3000) }, { w: 1000, h: 1000 }])) }), (g, { n, w, h, sizes }, t) => { t.env.sizes = n; g.innerWidth = w; g.innerHeight = h; g.state.books = [{ id: 'm', paper: '', pages: sizes.map((size, i) => ({ id: 'p' + i, size, strokes: [], texts: [], images: [] })) }]; g.__set((x) => { x.split.panes[0] = { bookId: 'm', pageId: 'p0' }; }); g.ensureStackFor(0); g.measureFlow(0); g.syncStageViewport(); return [t.el('stageStack').childNodes.map((c) => c.css), t.el('stageScroll').css, t.el('root').css]; });

  const Search = require(require('path').join(require('./pair.cjs').repo, 'js/search.js')), Core = require('../host/app-core.js');
  const word = () => pick(['mathe', 'Übung', 'OR', '-x', '"im zell"', '"offen', 'file:A b', 'tag:#Ä', 'task:', 'task-todo:x', '-', 'path:', 'İ', '😀', 'ß', '   ', '\u00a0', 'x'.repeat(50), '-"a b"', 'File:"Q r"']);
  check('Suchanfrage', N, () => Array.from({ length: r(5) }, word).join(pick([' ', '  ', ''])), (g, raw) => { // Original: renderLibrary in js/app.js
    if (g === b.g) { const q = Core.question(raw); return [q.searched, q.lang, q.text, q.needles, q.shown]; }
    const searched = !!raw.trim(), parsed = searched ? Search.parseQuery(raw) : null, lang = !!(parsed && !parsed.isEmpty && (parsed.groups.length > 1 || parsed.terms.some((t) => t.field !== 'text' || t.negated || t.phrase)));
    return [searched, lang, (lang && parsed.terms.find((x) => !x.negated && x.field === 'text' && x.value)?.value) || '', (lang ? parsed.terms.filter((t) => !t.negated && t.field === 'text' && t.value).map((t) => t.value) : [raw.trim()]).filter(Boolean).map((v) => v.toLowerCase()), raw.trim().slice(0, 80)]; }, (o) => JSON.parse(o)[1]);
  const tidy = (html) => html.replace(/&#39;/g, "'").replace(/>\s+/g, '>').replace(/\s+</g, '<').replace(/<use ([^>]*?)\/?>(<\/use>)?/g, '<use $1>');
  check('leere Ansicht', 200, () => [r(2), r(2), r(2)].map(Boolean), (g, a) => tidy(g.libraryEmptyState(...a)));
  check('Suchblock im Text', 3000, () => ({ q: Array.from({ length: r(4) }, word).join(' '), books: Array.from({ length: r(8) }, () => ({ title: pick([text(), null, '<b>&"x\'']), pages: pick([[], undefined, [{ texts: [{ html: '<p>' + text() + '</p>' }] }]]) })) }), (g, { q, books }) => {
    let got; g.GrimoireSearch = { parseQuery: () => ({ isEmpty: false }), rankBooks: (l) => l.map((book) => ({ book })) }; g.renderQueryBlocks({ querySelectorAll: () => [{ textContent: q, parentElement: { replaceWith: (x) => { got = [x.className, x.innerHTML.replace(/\ud83d(?![\udc00-\udfff])/g, '\ufffd')]; } } }] }, books); delete g.GrimoireSearch; return got; });

  // GoodNotes laeuft asynchron.
  for (let i = 0; i < N; i++) {
    const doc = { title: 'x', stats: {}, pages: [{ dim: pick([null, { w: 0, h: 0 }, { w: f(), h: f() }, { w: '400', h: 'x' }]), images: Array.from({ length: r(4) }, () => ({ ie: { x: f(), y: f(), w: f() }, bytes: 0 })), texts: Array.from({ length: r(4) }, () => ({ x: f() / 500 - 0.5, y: f() / 500 - 0.5, html: 'h' })) }] };
    const out = []; for (const t of [a, b]) { t.g.gnImageToDataURL = async () => 'data:x'; const { book } = await t.g.buildBookFromGN(structuredClone(doc), 'x', null); out.push(JSON.stringify(book.pages.map((p) => [p.images.map(({ x, y, w }) => [x, y, w]), p.texts.map(({ x, y }) => [x, y])]))); }
    total++; if (out[0] !== out[1] && bad++ < 6) console.log('ABWEICHUNG GoodNotes', JSON.stringify(doc.pages[0]), out);
  }
  // Das Speichern selbst: zufaellige Folgen, verglichen wird, was wann gemeldet und geschrieben wird.
  for (let i = 0; i < N; i++) {
    const step = r(7), v = r(3), out = [];
    for (const t of [a, b]) { const { g } = t; if (!g.state.books.length || step === 0) g.state.books = [{ id: 'k' + v, updatedAt: v, title: v ? 'ä' : '\ud83d', folderId: null, pages: [] }]; if (step === 1) g.state.books[0].updatedAt = v; if (step === 2) g.persistSoon(); if (step === 3) g.persistNow(v ? 'sync' : undefined); if (step === 4) t.tick([100, 400, 401][v]); if (step === 5) await g.flushLibraryBeforeSwitch(); if (step === 6) g.persistNow({ type: 'x' }); out.push(t.dump()); }
    total++; if (out[0] !== out[1] && bad++ < 6) console.log('ABWEICHUNG Speichern', step, v, firstDiff(...out));
  }
  console.table(time);
  console.log(bad ? 'ABWEICHUNGEN ' + bad + ' von ' + total : 'identisch: ' + total + ' Vergleiche');
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
