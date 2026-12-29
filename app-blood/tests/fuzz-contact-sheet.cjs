const K = require('./fuzzkit.cjs'), { r, f, pick, junk } = K;
const [O, H] = K.pair('contact-sheet');
for (let i = 0; i < 12000; i++) {
  const n = r(50) ? 1 + r(40) : pick([0, 41]), edge = () => (r(300) ? pick([1000, 1414, 200, 2400, 1 + f() * 3000]) : pick([0, 1e-9, 1e9]));
  const sizes = Array.from({ length: n }, () => ({ w: edge(), h: edge() }));
  // 0/0 ergibt NaN; dafuer ist die Sortierreihenfolge der Engine nicht festgelegt.
  if (sizes.some((s) => s.w === 0 && s.h === 0)) continue;
  K.compare('sheetLayout', () => O.sheetLayout(sizes), () => H.sheetLayout(sizes), sizes);
}
const bits = ['<p>', '</p>', '<h1>', '</h1>', '<H3 class="x">', '</h3>', '<h7>', '<li>', '</li>', '<br/>', '<br', '<td>', '</td>', '</th >', '<script>', '</script>', '<SCRIPT a="b">', '</Script\u00a0>', '<style', '<style>', '</style>', '<scripts>', '<!--', '-->', '<!-->', '<', '>', '</', '/', '&amp;', '&Auml;', '&AUML;', '&nbsp;', '&#228;', '&#x1F600;', '&#X41;', '&#0;', '&#99999999999999999999999;', '&#x;', '&foo;', '&', ';', 'ä', '😀', ' ', '\t', '\n', '\r', '\u00a0', '\u2028', 'wort', 'x', '•', '<pre>', '<blockquote>', '<1>', '<ä>', '<b>', '</b>', '"'];
for (let i = 0; i < 40000; i++) {
  let s = ''; for (let k = r(16); k >= 0; k--) s += pick(bits);
  K.compare('textBlocks', () => O.textBlocks(s), () => H.textBlocks(s), s);
}
for (const v of [null, undefined, 0, 12, true, [], ['<p>a</p>'], '']) K.compare('textBlocks', () => O.textBlocks(v), () => H.textBlocks(v), v);
for (let i = 0; i < 200; i++) { const a = Array.from({ length: r(90) }, (_, k) => k), n = pick([undefined, 0, 7]); K.compare('chunk', () => O.chunk(a, n), () => H.chunk(a, n), [a.length, n]); }
K.done('contact-sheet');
