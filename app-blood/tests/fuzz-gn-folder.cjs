const { r, pick, some, N, cmp, load, done } = require('./fuzzkit-import.cjs'); const [A, B] = load('gn-folder');
const bits = ['Ordner', 'A', 'b', '..', '.', '', '__MACOSX', '.DS_Store', '._x', 'Thumbs.db', 'Übung 😀', 'x.goodnotes', 'Scan 10.PDF', 'Scan 2.pdf', 'b.JpG', 'c.jpeg', 'n.txt', '.pdf', 'a.', 'a.b.c.png', 'z.webp ', 'x\u2028.pdf'];
const key = () => some(1 + r(5), () => pick(bits)).join(pick(['/', '/', '\\', '//']));
for (let i = 0; i < N; i++) {
  const k = r(50) ? key() : pick([null, undefined, 5, '']);
  for (const fn of ['normalizePath', 'ignored', 'kindOf']) cmp(fn, () => A[fn](k), () => B[fn](k), k);
  const m = {}; for (let j = r(8); j > 0; j--) m[key()] = j;
  cmp('planArchive', () => A.planArchive(m, { maxFiles: 4 }), () => B.planArchive(m, { maxFiles: 4 }), m);
}
const api = (log) => ({ createFolder: (f, n, p) => (n ? (log.push([n, p]), { id: n + 1 }) : null) });
for (const p of [[], ['a', 'b'], ['a', '']]) { const x = [], y = []; cmp('ensure', () => [A.ensureFolderPath(api(x), [], p), x], () => [B.ensureFolderPath(api(y), [], p), y], p); }
done('gn-folder');
