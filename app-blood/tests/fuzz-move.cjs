const T = require('./fuzz-lib.cjs'), { r, pick, junk, maybe, check } = T;
const [A, B] = T.load('move.js'), [F, G] = T.load('folders.js');
const id = () => pick(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 1, '1', undefined, null, NaN]);
const pages = () => { const l = Array.from({ length: r(9) }, () => ({ id: r(4) ? 'p' + r(20) : id(), n: r(99) })); if (l.length && !r(6)) l.splice(r(l.length), 0, l[0]); return l; };
const some = (l) => (l.length && r(5) ? pick(l).id : id());
const order = (api) => (l, o) => api.applyOrder(l, o).map((p) => [l.indexOf(p), p]);
for (let i = 0; i < 20000; i++) {
  const l = pages();
  check('reorder', A.reorder, B.reorder, l, some(l), some(l)); check('beforeIdFor', A.beforeIdFor, B.beforeIdFor, l, some(l), maybe(() => r(12) - 1));
  check('applyOrder', order(A), order(B), l, Array.from({ length: r(9) }, () => some(l)));
  const f = Array.from({ length: r(8) }, () => ({ id: pick(['a', 'b', 'c', 'd']), parentId: pick([null, 'a', 'b', 'c', 'd', undefined, '']) }));
  check('canDropFolder', (...a) => A.canDropFolder(F, ...a), (...a) => B.canDropFolder(G, ...a), f, pick(['a', 'b', 'x']), pick([null, 'a', 'b', 'c', 'x', '']));
}
const big = Array.from({ length: 1000 }, (_, i) => ({ id: 'seite-' + i })), back = big.map((p) => p.id).filter((_, i) => i % 7).reverse();
T.time('reorder (je Zeigerbewegung), 1000 Seiten', () => A.reorder(big.slice(), 'seite-900', 'seite-3'), () => B.reorder(big.slice(), 'seite-900', 'seite-3'), 1000);
T.time('applyOrder, 1000 Seiten', () => A.applyOrder(big, back), () => B.applyOrder(big, back), 50);
T.done();
