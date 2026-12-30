/* Zeit je Ereignis: neue Operationen gegen denselben Schritt im Original. node tests/bench-app-parts.cjs */
const { load, repo } = require('./pair.cjs'), path = require('path'), Core = require('../host/app-core.js');
const Pencil = require(path.join(repo, 'js/pencil.js')), Flow = require(path.join(repo, 'js/pageflow.js'));
const rows = {}, N = 20000;
function time(name, js, port, n = N) {
  const run = (f) => { for (let i = 0; i < n / 4; i++) f(i); const all = new Float64Array(n); for (let i = 0; i < n; i++) { const t = performance.now(); f(i); all[i] = performance.now() - t; } all.sort(); return [all[n >> 1], all[Math.floor(n * 0.999)], all[n - 1]]; };
  const a = js && run(js), b = run(port), us = (x) => +(x * 1000).toFixed(1);
  rows[name] = { 'JS µs': a ? us(a[0]) : '-', 'Port µs': us(b[0]), 'Port 99,9 % µs': us(b[1]), 'Port max ms': +b[2].toFixed(2) };
}
const rect = { left: 10, top: 20, width: 700, height: 990 }, dims = { w: 1000, h: 1414 }, at = (i) => ({ clientX: 100 + (i % 500), clientY: 200 + (i * 7) % 600, pressure: 0.4, timeStamp: i * 8 + 1 });
time('Zeiger -> Seite', (i) => { const e = at(i); return { x: (e.clientX - rect.left) / rect.width * dims.w, y: (e.clientY - rect.top) / rect.height * dims.h }; }, (i) => Core.stagePoint(rect, dims, at(i)));
for (const k of [1, 8]) {
  let st = Pencil.createStabilizer({ minDistance: 0.45, minCutoff: 1.65, beta: 0.035, dcutoff: 2.5 }), f = null;
  time(`Strichpunkte, ${k} Probe(n)`, (i) => { for (let j = 0; j < k; j++) { const e = at(i * k + j); st.push({ x: (e.clientX - rect.left) / rect.width * dims.w, y: (e.clientY - rect.top) / rect.height * dims.h, p: Pencil.normalizePressure(e.pressure) }, e.timeStamp); } },
    (i) => { f = Core.strokeSamples(f, rect, dims, Array.from({ length: k }, (_, j) => at(i * k + j)), 1).filter; });
}
const b = { left: 100, right: 300, top: 100, bottom: 400 };
time('Auswahl ziehen', null, (i) => Core.dragStep(b, dims, { x: 0, y: 0 }, { x: i % 90, y: 5 }, true));
const lasso = Array.from({ length: 200 }, (_, i) => ({ x: i, y: i })); time('Lasso weiterziehen', null, (i) => Core.lassoAdd(lasso.slice(-2), { x: i % 7, y: 3 }));
time('Textfeld ziehen', (i) => [Math.min(0.9, Math.max(0, 0.5 + i / rect.width)), Math.min(0.95, Math.max(0, 0.5 + i / rect.height))], (i) => Core.boxDrag('text', 0.5, 0.5, i % 99, i % 50, rect));
const tap = Core.tapGesture(); time('Fingerbewegung', null, (i) => tap(i % 9 ? 'move' : 'start', i, [at(i)], { visible: true }));
const trail = Array.from({ length: 24 }, (_, i) => ({ x: i, y: i, t: 1000 + i })); time('Laserbild, 24 Punkte', null, () => Core.laserFrame(1200, 700, 9, trail));
const layout = Flow.buildLayout(new Array(400).fill(900), 18), state = { view: 900, overscan: 600, pages: 400, active: 3 };
time('Scrollen, 400 Seiten: ein-/aushaengen', (i) => Flow.windowRange(layout, i * 11 % 300000, 900, 600), (i) => Core.mountPlan(layout, { ...state, top: i * 11 % 300000, mounted: [1, 2, 3, 4] }));
(async () => {
  const pages = [{ id: 'p', strokes: [], images: [], bg: null, texts: Array.from({ length: 12 }, (_, i) => ({ id: 't' + i, x: i / 20, y: i / 15, html: '<p>Text ' + i + '</p>' })) }], t = [load(false, { books: [{ id: 'b', title: 'x', pages, updatedAt: 1 }] }), load(true, { books: [{ id: 'b', title: 'x', pages, updatedAt: 1 }] })];
  for (const x of t) await x.settle();
  const draw = (x) => { const el = x.g.document.createElement('div'), p = x.get().state.books[0].pages[0]; return (i) => { p.texts[3].x = (i % 90) / 100; x.g.renderTextInto(el, p, i % 2 ? 't1' : null, 0); }; };
  time('Textebene, 12 Felder (ohne Browser-DOM)', draw(t[0]), draw(t[1]), 3000);
  const bar = (x) => (i) => { x.g.setTool(i % 2 ? 'pen' : 'marker'); }; time('Werkzeugwechsel', bar(t[0]), bar(t[1]), 3000);
  const grip = (x) => { const g = x.el('toolbarGrip'); g.fire('pointerdown', { clientX: 5, clientY: 5, pointerId: 1, pointerType: 'pen' }); return (i) => { g.fire('pointermove', { clientX: i % 700, clientY: i % 500 }); x.env.log.length = 0; }; }; time('Dock ziehen', grip(t[0]), grip(t[1]), 5000);
  console.table(rows);
})();
