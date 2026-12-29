const { r, pick, some, N, cmp, load, done, noIds } = require('./fuzzkit-import.cjs'); const [A, B] = load('office-doc');
const bits = ['<p>', '</p>', '</P>', '<br>', '<br / >', '<BR/>', '<li>', '<link x>', '</li>', '<li', '<hr/>', '<hr class=x>', '</h3>', '</h7>', '</pre>', '</tr >', '<b>', '<', '>', '&nbsp;', '&amp;', '&amp;lt;', '&lt;', '&#39;', '&quot;', 'Wort', 'ä 😀', ' ', '\t', '\n', '\n\n', ' \n', '\u00a0', '\ufeff', '\r'];
const html = () => pick([null, undefined, 5, ...some(9, () => 0)]) || some(r(12), () => pick(bits)).join('');
const book = () => { const kind = pick(['doc', 'sheet', 'slides', 'web', 'x']); return pick([null, { office: 1 }, ...some(12, () => ({ pages: pick([[], null]), office: { kind, source: html(), revision: pick([1, 0, 'x']), previous: 3,
  blocks: pick([undefined, some(r(4), () => ({ type: pick(['p', 'hr', 'q']), html: html() }))]),
  sheets: pick([undefined, some(r(3), () => ({ name: pick(['T', undefined]), rows: pick([5, 9e9, 'x', 2.5]), cells: { A1: pick([html(), 3, { v: 1.5 }, { f: '=A1', v: 2 }, { v: null }, true, ' ']), B2: html() } }))]),
  slides: pick([undefined, some(r(3), () => ({ name: 'F', items: pick([undefined, some(r(3), () => ({ text: html(), x: pick([1, -1, 'x', 200]) }))]) }))]) } }))]); };
for (let i = 0; i < N; i++) {
  const h = html(), b = book();
  cmp('stripHtml', () => A.stripHtml(h), () => B.stripHtml(h), h); cmp('wordCount', () => A.wordCount(h), () => B.wordCount(h), h);
  cmp('plainText', () => A.plainText(b), () => B.plainText(b), b); cmp('stats', () => A.stats(b), () => B.stats(b), b);
  cmp('normalize', () => noIds(A.normalize(structuredClone(b))), () => noIds(B.normalize(structuredClone(b))), b);
}
done('office-doc');
