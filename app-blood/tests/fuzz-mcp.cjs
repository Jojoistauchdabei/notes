const K = require('./fuzzkit.cjs'), { r, f, pick, junk } = K, [O, H] = K.pair('mcp');
const bits = ['Hund', 'ÄPFEL', 'straße', '#tag', ' ', '\n', '\u00a0', '<b>', '</b>', '<', '>', '&amp;', '😀', 'İx', 'ΑΣ', 'a', 'ab', '-', '1', ',', 'ẞ', 'K', 'und', '\u2028', 'ü', 'wort '];
const text = (n = 12) => Array.from({ length: r(n) }, () => pick(bits)).join('');
const some = (v, n = 20) => (r(n) ? v : junk());
const list = (n, make) => Array.from({ length: r(n) }, make);
const book = (i) => some({ id: some('b' + i), title: some(text(5)), pages: some(list(4, () => some({ texts: some(list(4, () => some({ html: some(text(30)) })), 9) })), 9), cards: some(list(3, () => some({ front: text(), back: some(text()) })), 9) });
// Ein halbes Emoji am Schnitt wird auf der Leitung ohnehin zu U+FFFD.
const well = (v) => JSON.parse(JSON.stringify(v ?? null), (k, x) => (typeof x === 'string' ? x.toWellFormed() : x));
const both = (n, ...a) => K.compare(n, () => well(O[n](...a)), () => well(H[n](...a)), a);
for (let i = 0; i < 12000; i++) {
  const books = some(list(6, (_, k) => book(k))), q = some(text(6)), s = text(60);
  both('stripTags', some(s)); both('tokensOf', some(s)); both('bookText', book(1)); both('norm', q);
  both('snippetFor', s, O.tokensOf(q), pick([undefined, 160, 20, 5, 7]));
  both('searchBooks', books, q, pick([undefined, 1, 99, 'x', 0])); both('answerPrompt', books, q, 5);
}
K.done('mcp');
const big = Array.from({ length: 200 }, (_, i) => ({ id: 'b' + i, title: 'Buch ' + i, pages: Array.from({ length: 10 }, () => ({ texts: [{ html: '<p>Ein laengerer Absatz mit <b>Text</b> über Äpfel und Birnen. </p>'.repeat(8) }] })) }));
K.timing('searchBooks 200 Buecher, 1 MB', () => O.searchBooks(big, 'äpfel birnen', 5), () => H.searchBooks(big, 'äpfel birnen', 5), 8);
