const F = require('./fuzzkit-text.cjs'), { r, pick, gen, same } = F;
const O = F.orig('rag.js'), P = F.port('rag.js');
const B = require('../host/bridge.js');
globalThis.inkTranscript = (p) => p && p.ink;
const words = ['Zelle', 'zelle', 'Mitose', 'die', 'DER', 'für', 'ÄPFEL', 'Straße', 'ΣΑΣ', 'İstanbul', '😀', '𝒳𝒴', '漢字', 'e\u0301a', '٣٤', 'x', 'b2', '&NBSP;', '&AMP;', '&LT;', '</LI>', '</h4>'];
const body = F.COMMON.concat(F.HTML, words, words, words), q = [' ', ' ', ' ', '-', '?', 'ist'].concat(words);
const page = () => pick([null, {}, { id: r(9), ink: pick([null, '', ' OCR ' + gen(words, 4)]), texts: Array.from({ length: r(3) }, () => pick([null, { html: gen(body, 30) }, { html: null }])) }]);
const book = () => pick([null, {}, { id: 'b' + r(9), title: pick(['', 'Bio', 'Zelle 😀', null]), pages: Array.from({ length: r(5) }, page) }]);
for (let i = 0; i < F.N(12000); i++) {
  const s = gen(body, 40), t = gen(q, 7), books = Array.from({ length: r(4) }, book);
  same('stripHtml', s, P.stripHtml(s), O.stripHtml(s));
  same('terms', t, P.terms(t), O.terms(t));
  const list = O.terms(t), max = pick([undefined, 80, 81, 90, 101.5, 5]);
  same('excerpt', [s, list, max], P.excerpt(s, list, max), O.excerpt(s, list, max));
  same('buildChunks', books, P.buildChunks(books), O.buildChunks(books));
  const opts = pick([undefined, {}, { limit: 1 + r(4) }, { maxChars: 500 + r(300), perChunk: r(500) }, { limit: 'x', perChunk: 130.7 }]);
  same('retrieve', [t, books, opts], P.retrieve(t, books, opts), O.retrieve(t, books, opts));
}
for (const v of [null, undefined, 5, {}]) { same('strip', v, P.stripHtml(v), O.stripHtml(v)); same('terms', v, P.terms(v), O.terms(v)); same('excerpt', v, P.excerpt(v), O.excerpt(v)); same('retrieve', v, P.retrieve(v, v, null), O.retrieve(v, v, null)); }
// Kleinschreibung ueber den ganzen Zeichenvorrat.
let newer = 0;
for (let c = 0; c < 0x20000; c++) { if (c >= 0xd800 && c < 0xe000) continue; const x = String.fromCodePoint(c), s = 'a' + x; if (/\p{Cn}/u.test(x)) { newer++; continue; } same('toLowerCase', s, B.callText(198, s), s.toLowerCase()); }
F.done();
const doc = '<p>Die Mitose ist die Zellteilung &amp; mehr zum Lernen</p>';
const lib = Array.from({ length: 40 }, (_, i) => ({ id: 'b' + i, title: 'Buch ' + i, pages: Array.from({ length: 30 }, (_, k) => ({ id: k, texts: [{ html: doc.repeat(14) + k }] })) }));
F.time('retrieve, 40 Buecher, 1 MB', () => O.retrieve('Was ist Mitose Lernen', lib), () => P.retrieve('Was ist Mitose Lernen', lib), 5);
