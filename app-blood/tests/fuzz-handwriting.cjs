/* `lines` ist im Original nicht nach aussen sichtbar: beide Fassungen aus dem Quelltext geholt. */
const fs = require('fs'), path = require('path'), K = require('./fuzzkit.cjs'), { r, f, pick } = K, root = path.join(__dirname, '..');
globalThis.FederBlood = require('../host/bridge.js');
const get = (file) => { const s = fs.readFileSync(path.join(root, file), 'utf8'), i = s.indexOf('  function lines(p) {'); return new Function(s.slice(i, s.indexOf('  function ensureWorker()')) + ';return lines;')(); };
const A = get('.repo/js/handwriting.js'), B = get('host/handwriting.js');
const flat = (c) => c.map((x) => [x.l, x.r, x.t, x.b, x.separator, x.items.map((s) => s.id)]);
const stroke = (id, x, y) => ({ id, tool: r(12) ? 'pen' : 'marker', closed: r(20) === 0, fill: r(20) ? null : '#f00', points: r(25) ? Array.from({ length: 1 + r(6) }, () => (r(90) ? { x: x + f() * 30, y: y + f() * 25 } : pick([{ x: 5 }, { x: null, y: 3 }, { x: Infinity, y: 1 }]))) : pick([[], null, undefined]) });
for (let i = 0; i < 20000; i++) {
  const strokes = r(40) ? Array.from({ length: r(30) }, (_, k) => stroke(k, pick([10, 10, f() * 900, f() * 2500]), pick([40, 100, 160, f() * 300]))) : pick([null, undefined]);
  K.compare('lines', () => flat(A({ strokes })), () => flat(B({ strokes })), strokes);
}
K.done('handwriting (Zeilen)');
const page = { strokes: Array.from({ length: 1500 }, (_, i) => ({ id: i, tool: 'pen', points: K.line(40, (i % 60) * 15, Math.floor(i / 60) * 50) })) };
K.timing('Zeilen, 1500 Striche', () => A(page), () => B(page), 40);
