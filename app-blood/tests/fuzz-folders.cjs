const T = require('./fuzz-lib.cjs'), { r, pick, str, num, junk, maybe, check } = T;
const [A, B] = T.load('folders.js');
const id = () => pick(['a', 'b', 'c', 'd', 'e', 'f', 'g', '1', 'ä!', '__x', '\0root', 'unsorted']);
const folder = () => (r(15) ? { id: maybe(id), name: maybe(() => pick(['Mathe', 'mathe', 'Äpfel', 'Zoo', ' 😀 ', str(3), 'x'.repeat(58) + str(4)])), parentId: r(3) ? maybe(id) : null, createdAt: maybe(num), updatedAt: maybe(num) } : junk());
const clean = () => { const f = folder(); return f && typeof f === 'object' && !Array.isArray(f) ? f : { id: id(), name: 'n', parentId: null }; };
const list = (f, n = 9) => Array.from({ length: r(n) }, f);
const books = () => list(() => (r(9) ? { id: id(), folderId: maybe(id) } : junk()), 12);
const mirror = () => { const m = {}; for (let k = r(8); k > 0; k--) m[id()] = r(12) ? { name: maybe(() => str(2)), parentId: r(2) ? maybe(id) : null, updatedAtMs: maybe(num), ...(r(5) ? {} : { deleted: pick([true, 1, false]) }) } : junk(); return m; };
const both = (name, ...args) => check(name, A[name], B[name], ...args);
for (let i = 0; i < 8000; i++) {
  both('ensureFolders', maybe(() => ({ books: books(), folders: maybe(() => list(folder)) })));
  both('createFolder', list(folder), maybe(() => str(2)), maybe(id)); both('deleteFolder', { folders: list(folder), books: books() }, id());
  both('getDescendants', maybe(() => list(folder)), maybe(id)); both('getPath', maybe(() => list(folder)), maybe(id));
  both('isDescendant', list(folder), id(), id()); both('moveFolder', list(folder), id(), maybe(id)); both('sortTree', list(clean));
  both('sortTree', list(folder)); both('countSubtree', books(), maybe(() => list(folder))); both('filterBooksTree', books(), maybe(id), list(folder));
  both('mergeFolders', list(folder), maybe(mirror)); both('fromMirror', maybe(mirror)); both('childrenOf', list(folder), maybe(id)); both('renameFolder', list(folder), id(), str(2));
}
const tree = () => Array.from({ length: 500 }, (_, i) => ({ id: 'f' + i, name: 'Ordner ' + (i * 7919) % 500, parentId: i ? 'f' + (i >> 1) : null, createdAt: 1, updatedAt: 2 }));
const many = Array.from({ length: 2000 }, (_, i) => ({ id: 'b' + i, folderId: 'f' + i % 500 })), t = tree();
T.time('ensureFolders, 500 Ordner / 2000 Buecher', () => A.ensureFolders({ folders: tree(), books: many }), () => B.ensureFolders({ folders: tree(), books: many }), 50);
T.time('countSubtree, 500 / 2000', () => A.countSubtree(many, t), () => B.countSubtree(many, t), 50);
T.time('sortTree, 500', () => A.sortTree(t.slice()), () => B.sortTree(t.slice()), 20);
T.time('getPath, 500', () => A.getPath(t, 'f499'), () => B.getPath(t, 'f499'));
T.time('getPath, 20 Ordner', () => A.getPath(t.slice(0, 20), 'f19'), () => B.getPath(t.slice(0, 20), 'f19'), 2000);
T.done();
