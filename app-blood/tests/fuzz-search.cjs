const F = require('./fuzzkit-text.cjs'), { r, pick, gen, same } = F;
const O = F.orig('search.js'), P = F.port('search.js');
const words = ['Zelle', 'zelle', 'Mitose', 'ÄPFEL', 'äpfel', 'Straße', 'STRASSE', 'ΣΑΣ', 'İstanbul', 'bio/logie', '😀', 'x-y', 'Seite', '2', 'a b'];
const q = [' ', ' ', ' ', 'OR', ' OR ', 'or', '-', '"', '""', 'file:', 'path:', 'TAG:', 'tag:', '#', 'task:', 'task-todo:', 'task-done:', 'line:', ':', '\u00a0', '\n', 'seite 1', 'sei'].concat(words);
const body = F.COMMON.concat(F.HTML, words, words, ['#', ' #tag', ' #a/b-c', '\n#x', '- [ ] ', '- [x] ', '- [X]', '-[ ]', '- [/] ', 'constructor']);
const book = () => ({ id: r(5), title: pick([null, undefined, 3, gen(words.concat([' ', ' #t']), 5)]), updatedAt: r(3), pages: pick([null, Array.from({ length: r(4) }, () => pick([null, { texts: Array.from({ length: r(4) }, () => pick([null, {}, { html: gen(body, 14) }, { html: gen(body, 14), updatedAt: r(9) }])) }, {}]))]), cards: pick([undefined, undefined, [null, { front: gen(body, 5), back: null }, { front: 5, back: gen(body, 5) }]]) });
for (let i = 0; i < F.N(12000); i++) {
  const s = gen(body, 16), t = gen(q, 9);
  same('stripHtml', s, P.stripHtml(s), O.stripHtml(s));
  same('extractTags', s, P.extractTags(s), O.extractTags(s));
  same('extractTasks', s, P.extractTasks([s, null], O.stripHtml(s)), O.extractTasks([s, null], O.stripHtml(s)));
  same('parseQuery', t, P.parseQuery(t), O.parseQuery(t));
  const books = Array.from({ length: r(4) }, book), slim = (l) => l.map((x) => [books.indexOf(x.book), x.score, x.index]);
  same('rankBooks', [t, books], slim(P.rankBooks(books, t)), slim(O.rankBooks(books, t)));
  if (books[0]) { same('matchBook', [t, books[0]], P.matchBook(books[0], t), O.matchBook(books[0], t)); same('scoreBook', [t, books[0]], P.scoreBook(books[0], P.parseQuery(t)), O.scoreBook(books[0], O.parseQuery(t))); }
}
for (const v of [null, undefined, 5, {}, []]) for (const f of ['stripHtml', 'extractTags', 'parseQuery']) same(f, v, P[f](v), O[f](v));
for (const v of [5, {}, { groups: [] }, { groups: [[null]] }, { isEmpty: true, groups: [[{ field: 'text', value: 'q' }]] }]) same('fremde Abfrage', v, [P.matchBook({}, v), P.scoreBook({}, v)], [O.matchBook({}, v), O.scoreBook({}, v)]);
F.done();
const doc = O.stripHtml ? '<p>Die Mitose ist die Zellteilung &amp; mehr #bio</p><ul><li><input type="checkbox"> lernen</li></ul>' : '';
const lib = Array.from({ length: 40 }, (_, i) => ({ id: i, title: 'Buch ' + i, updatedAt: 1, pages: Array.from({ length: 30 }, (_, k) => ({ texts: [{ html: doc.repeat(8) + k }] })) }));
F.time('40 Buecher, 1 MB, warm', () => O.rankBooks(lib, 'mitose tag:bio'), () => P.rankBooks(lib, 'mitose tag:bio'));
F.time('dito, kalter Cache', () => { O.dropCorpusCache(); O.rankBooks(lib, 'mitose tag:bio'); }, () => { P.dropCorpusCache(); P.rankBooks(lib, 'mitose tag:bio'); }, 5);
F.time('parseQuery', () => O.parseQuery('mitose tag:bio -"a b" OR x'), () => P.parseQuery('mitose tag:bio -"a b" OR x'), 500);
