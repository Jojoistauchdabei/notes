const F = require('./fuzzkit-text.cjs'), { r, pick, gen, same } = F;
const O = F.orig('graph.js'), P = F.port('graph.js');
const names = ['A', 'b', 'Über', 'ÜBER ', ' c d ', '😀', 'Σς', 'İ', ''];
const toks = ['[[', ']]', '|', '#', '[', ']', '\n', '[[A]]', '[[b|x]]', '[[über#k]]', '[[ C D ]]', '[[😀]]', '&amp;'].concat(names);
const id = () => pick([1, '1', 2, 'x', 'y-1', 'z', null, undefined]);
const book = () => pick([null, { id: id(), title: pick(names.concat([null, 7])), pages: pick([undefined, Array.from({ length: r(3) }, () => pick([null, {}, { texts: [null, { html: gen(toks, 9) }, { html: null }] }]))]) }, { id: 'n' + r(20), title: pick(names), pages: [{ texts: [{ html: gen(toks, 14) }] }] }, { id: 'n' + r(20), title: pick(names), pages: [{ texts: [{ html: gen(toks, 14) }] }] }]);
for (let i = 0; i < F.N(20000); i++) {
  const s = gen(toks, 14), books = Array.from({ length: r(8) }, book);
  same('extractWikilinks', s, P.extractWikilinks(s), O.extractWikilinks(s));
  const g = O.buildGraph(books);
  same('buildGraph', books, P.buildGraph(books), g);
  const t = pick(names.concat(['fehlt', null])), d = pick([undefined, null, 0, 1, 2, 5, -1, 1.9, '2']);
  same('localGraph', [g, t, d], P.localGraph(g, t, d), O.localGraph(g, t, d));
}
for (const v of [null, undefined, 5, {}]) { same('links', v, P.extractWikilinks(v), O.extractWikilinks(v)); same('build', v, P.buildGraph(v), O.buildGraph(v)); same('local', v, P.localGraph(v, v, v), O.localGraph(v, v, v)); }
F.done();
const lib = Array.from({ length: 200 }, (_, i) => ({ id: 'b' + i, title: 'Buch ' + i, pages: Array.from({ length: 20 }, (_, k) => ({ texts: [{ html: '<p>Text ohne Verweis, etwas laenger</p>'.repeat(10) + '[[Buch ' + (i * 7 + k) % 200 + '|x]]' }] })) }));
const g = O.buildGraph(lib);
F.time('buildGraph, 200 Buecher, 1.6 MB', () => O.buildGraph(lib), () => P.buildGraph(lib));
F.time('localGraph, 4000 Kanten', () => O.localGraph(g, 'Buch 5', 2), () => P.localGraph(g, 'Buch 5', 2));
