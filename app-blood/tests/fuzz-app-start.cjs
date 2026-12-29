/* Die ersten Schritte nach dem Start: ab wann gilt die Bibliothek als geaendert?
 * Jede Folge beginnt mit frisch geladenen Kontexten. node tests/fuzz-app-start.cjs [Folgen] */
const { load, firstDiff } = require('./pair.cjs');
const N = +(process.argv[2] || 150);
let rnd = 99; const r = (n) => (rnd = (rnd * 48271) % 2147483647) % n;
const patch = process.env.BREAK && ((src) => { const [a, b] = process.env.BREAK.split('=>'); if (!src.includes(a)) throw new Error('Stelle fehlt'); return src.replace(a, b); });
const STEPS = [
  (g) => g.persistNow(), (g) => g.persistNow('sync'), (g) => g.flushLibraryBeforeSwitch(), (g) => g.persistSoon(), (g, t) => t.tick(401),
  (g) => { g.state.books[0].updatedAt++; }, (g) => { g.state.books[0].title += '\ud83d'; }, (g) => { g.state.folders.push({ id: 'n', name: 'N', parentId: null, createdAt: 1, updatedAt: 1 }); },
  (g, t) => { t.env.other = (st) => { t.env.other = null; st.books[0].title = 'Fremd'; return new Set(['b0']); }; t.windowEvent('storage', { key: 'fw-stamp' }); },
  (g) => g.openBookView('b0'), (g) => { g.state.books[0].pages[0].strokes.push({ id: 's', tool: 'pen', color: '#000', size: 1, points: [{ x: 1, y: 1, p: 1 }] }); },
];
(async () => {
  const saves = [0, 0];
  for (let i = 0; i < N; i++) {
    const books = [{ id: 'b0', title: 'T', kind: 'notebook', paper: '', updatedAt: 5, folderId: null, pages: [{ id: 'p', strokes: [], texts: [], images: [], bg: null }] }];
    const steps = Array.from({ length: 1 + r(6) }, () => r(STEPS.length)), out = [];
    for (const port of [false, true]) {
      const t = load(port, { books, patch: port ? patch : undefined });
      await t.settle();
      let log = t.dump();
      for (const s of steps) { await STEPS[s](t.g, t); await t.settle(); log += '\n' + t.dump(); }
      if (log.includes('federwerk:local-change')) saves[0]++; else saves[1]++;
      out.push(log);
    }
    const d = firstDiff(...out);
    if (d) { console.log('ABWEICHUNG Start, Schritte', steps, d.slice(0, 900)); process.exit(1); }
  }
  console.log(`identisch: ${N} Startfolgen (${saves[0] / 2} mit, ${saves[1] / 2} ohne Aenderungsmeldung)`);
})().catch((e) => { console.error(e); process.exit(1); });
