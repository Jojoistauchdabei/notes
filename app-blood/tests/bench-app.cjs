/* Grosse Buecher: Zeit und Bytes ueber die Grenze, Original gegen Port.
 *   node tests/bench-app.cjs [MB] */
const { load } = require('./pair.cjs'), B = require('../host/bridge.js'), Core = require('../host/app-core.js');
const MB = +(process.argv[2] || 64);
let bytes = 0, calls = 0; const enc = new TextEncoder(), size = (x) => (typeof x === 'string' ? enc.encode(x).length : x.length);
for (const k of ['callBytes', 'callText', 'callFloats']) if (B[k]) { const f = B[k]; B[k] = (op, input, ...r) => { calls++; bytes += size(input); const v = f(op, input, ...r); if (k !== 'callFloats') bytes += size(v); return v; }; }
const median = (a) => a.sort((x, y) => x - y)[a.length >> 1];
const line = (id) => ({ id, tool: 'pen', color: '#123456', size: 3, points: Array.from({ length: 100 }, (_, i) => ({ x: 100.123 + i, y: 200.456 + i, p: 0.5 })) });
(async () => {
  const pages = 400, one = JSON.stringify(line('s')).length, per = Math.round(MB * 1048576 / pages / one);
  const book = { id: 'g', title: 'Gross', kind: 'notebook', paper: 'dots-a4', updatedAt: 1, folderId: null, pages: Array.from({ length: pages }, (_, i) => ({ id: 'p' + i, strokes: Array.from({ length: per }, (_, k) => line(i + '-' + k)), texts: [], images: [], bg: null })) };
  console.log(`Buch: ${pages} Seiten, ${(JSON.stringify(book).length / 1048576).toFixed(1)} MB JSON`);
  const rows = {};
  for (const port of [false, true]) {
    const t = load(port, { books: [book] }); await t.settle(); const { g } = t;
    g.renderAll = g.renderCanvas = g.renderLibrary = () => {}; g.__note = () => {}; t.env.log.length = 0;
    g.__set((x) => { x.split.panes[0] = { bookId: 'g', pageId: 'p7' }; });
    const run = async (name, f, n) => { const times = []; bytes = calls = 0; for (let i = 0; i < n; i++) { const t0 = performance.now(); await f(i); times.push(performance.now() - t0); t.env.log.length = 0; } (rows[name] ||= {})[port ? 'Port ms' : 'JS ms'] = +median(times).toFixed(3); if (port) { rows[name]['Bytes je Aktion'] = Math.round(bytes / n); rows[name].Aufrufe = +(calls / n).toFixed(1); } };
    g.GrimoireStore.saveNow = async () => {}; // gemessen wird die Entscheidung, nicht das Schreiben
    const did = (name, f) => run(name, () => { const n = book2().pages.length; f(); if (book2().pages.length === n) throw new Error(name + ' ohne Wirkung'); }, 1), book2 = () => g.openBook();
    await did('Seite dazu', () => g.addPage()); await did('Rueckgaengig', () => g.undo()); await did('Wiederholen', () => g.redo());
    await run('Strich merken (snapshot)', () => g.snapshot(), 9); await run('persistNow', () => g.persistNow(), 9);
    g.state.books = [...g.state.books, ...Array.from({ length: 2000 }, (_, i) => ({ id: 'k' + i, title: 'Heft Nummer ' + i, updatedAt: i, folderId: null, pages: [] }))];
    await run('persistNow, 2000 Buecher', () => g.persistNow(), 9);
    const p = book.pages[0], poly = [[90, 190], [260, 190], [260, 330], [90, 330]].map(([x, y]) => ({ x, y }));
    await run(`Lasso ueber ${p.strokes.length} Striche`, () => g.finishStrokeLasso(p, poly), 9);
  }
  console.table(rows);
  const ev = { pointerType: 'pen', isPrimary: true, buttons: 1 }, s = { tool: 'pen', drawing: { pointerType: 'pen' } }, box = { left: 1, right: 9, top: 1, bottom: 9 };
  for (const [name, f] of [['Entscheidung je pointermove', () => Core.pointerMove(ev, s)], ['Auswahl ziehen je pointermove', (i) => Core.dragStep(box, { w: 1000, h: 1414 }, { x: 0, y: 0 }, { x: i % 50, y: 3 }, true)]]) {
    const all = []; for (let i = 0; i < 100000; i++) { const t0 = performance.now(); f(i); all.push(performance.now() - t0); }
    all.sort((a, b) => a - b); console.log(`${name}: Median ${(all[50000] * 1000).toFixed(1)} µs, 99,9 % ${(all[99900] * 1000).toFixed(1)} µs, Maximum ${all[99999].toFixed(2)} ms`);
  }
})();
