const { r, pick, some, f, N, cmp, load, done, noIds, run } = require('./fuzzkit-import.cjs'); const [A, B] = load('office-bridge');
const bits = ['<b>', '</b>', '<STRONG a="1">', '</strong>', '<i>', '</i>', '<em>', '<s>', '</del>', '<strike>', '<a href="x">', '</a>', '<a_b>', '<1>', '<', '>', '&lt;', '&amp;lt;', '&nbsp;', '&#39;', '&quot;', 'Wort', 'ä', '😀', ' ', '\n', '"', '\\', '\u0001', '\u2028'];
const txt = () => some(r(8), () => pick(bits)).join(''), title = () => pick([txt(), '', null, undefined, ' a/b\\c:*?"<>|--d  ', '-x-', 'ü'.repeat(90)]);
const val = () => pick([1, 1.5, -0.1, 1e21, 1e-7, 0, NaN, Infinity, '', ' ', '12', ' 7 ', '0x1f', '1e3', '1_0', 'Text', 'ü"', true, false, null, undefined, '-', '.5', 123456789.125, f(-1e6, 1e6)]);
const key = () => pick(['A1', 'b2', '$C$3', 'A$4', 'AA100', 'ZZ9999', 'A0', '1A', 'A', '', ' D5 ', 'A64', 'A65', 'A1B', 'A-1']) || 'E7';
const cells = () => { const c = {}; for (let i = r(7); i > 0; i--) c[key()] = pick([val, () => ({ v: val() }), () => ({ v: val(), f: pick(['A1+1', '', null, '"x"', 5]) })])(); return c; };
const props = () => pick([undefined, null, {}, { bold: true }, { italic: true, strike: true }, { bold: 0, italic: 'x' }]);
const node = (d) => pick([() => 'str', () => ({ text: txt() }), () => null, () => 7, () => (d ? some(r(3), () => node(d - 1)) : []), () => (d ? { props: { text: 'nein' }, rows: node(d - 1), b: 'kein Objekt', cells: node(d - 1) } : {})])();
const para = () => { const text = pick([txt(), '---', ' --- ', null, 5, undefined]); return { kind: 'para', text, props: pick([undefined, { style: pick(['Heading1', 'Heading3', 'ListParagraph', 'Normal', null]) }]), runs: pick([undefined, some(r(4), () => ({ len: pick([1, 2, 3, 5, 0, -1, '2', null, 1.5, 99]), props: props() }))]) }; };
// Ganze Zahlen als Schluessel: JavaScript zieht sie nach vorn, im Text stehen sie irgendwo.
const mixed = () => { const ks = some(1 + r(5), () => pick(['b', '10', '2', '01', '0', '4294967294', '4294967295', '-1', '1.5', 'a'])); return '{"body":[{"kind":"table",' + [...new Set(ks)].map((k) => JSON.stringify(k) + ':{"text":' + JSON.stringify('<' + k + '>') + '}').join() + '}]}'; };
const J = (g) => () => JSON.parse(g());
for (let i = 0; i < N; i++) {
  const b = { title: title(), office: { blocks: pick([undefined, some(r(5), () => ({ type: pick(['p', 'h1', 'h2', 'h3', 'ul', 'ol', 'hr', 'code', undefined]), html: pick([txt(), txt(), null]) }))]) } };
  cmp('toDocJson', () => A.toDocJson(b), () => B.toDocJson(b), b); // Zeichen fuer Zeichen
  const d = { core: pick([undefined, null, { title: title() }]), body: pick([undefined, some(r(5), () => pick([para, para, () => ({ kind: 'table', rows: node(3), grid: node(1) }), () => null, () => ({ kind: 'x' }), () => 5])())]) };
  cmp('fromDocJson', () => noIds(A.fromDocJson(JSON.stringify(d))), () => noIds(B.fromDocJson(JSON.stringify(d))), d);
  if (!(i % 9)) { const s = JSON.stringify(d), t = pick([s.slice(0, r(s.length)), 'null', '5', '[]', '""', d]); cmp('fromDocJson kaputt', () => noIds(A.fromDocJson(t)), () => noIds(B.fromDocJson(t)), t); }
  if (!(i % 5)) { const m = mixed(); cmp('Schluesselfolge', () => noIds(A.fromDocJson(m)), () => noIds(B.fromDocJson(m)), m); }
  const c = cells(); cmp('toCellStore', () => JSON.parse(JSON.stringify(A.toCellStore(c))), () => B.toCellStore(c), c);
  const w = { title: title(), office: { sheets: pick([undefined, some(r(3), () => pick([{ name: title(), cells: cells() }, null]))]) } }; cmp('toSheetJson', J(() => A.toSheetJson(w)), J(() => B.toSheetJson(w)), w);
  const p = { title: title(), office: { slides: pick([undefined, some(r(3), () => pick([null, { name: title(), items: pick([undefined, some(r(3), () => pick([null, { text: pick([txt(), null, '\n\na\n', 7]), x: val(), y: f(0, 100), w: val(), h: val() }]))]) }]))]) } };
  cmp('toDeckJson', () => A.toDeckJson(p), () => B.toDeckJson(p), p);
  const t = title(); cmp('fileName', () => A.fileName({ title: t }, 'docx'), () => B.fileName({ title: t }, 'docx'), t);
  const n = pick([r(1e6), r(800), -1, 2.7, NaN, 'x', '30', null]); cmp('spalte', () => A.spalteZuBuchstaben(n), () => B.spalteZuBuchstaben(n), n);
  const k = pick([key(), 'xfd', 'ß', 'ä', '', null, 'A1']); cmp('buchstaben', () => A.spalteAusBuchstaben(k), () => B.spalteAusBuchstaben(k), k); cmp('ref', () => A.cellRefAus(k), () => B.cellRefAus(k), k);
}
done('office-bridge');
