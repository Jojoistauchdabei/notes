/* Zufallsvergleich goodnotes gegen das Original: gebaute, veraenderte und kaputte Dateien. */
const path = require('path');
const A = require(path.join(__dirname, '../.repo/js/goodnotes.js')), Z = require('../host/goodnotes.js');
const I = A._internals, J = Z._internals;
let rnd = Number(process.argv[2]) || 11; const r = (n) => (rnd = (rnd * 48271) % 2147483647) % n;
const pick = (a) => a[r(a.length)], f = (a, b) => a + (b - a) * r(1e6) / 1e6, some = (n, g) => Array.from({ length: n }, g);
const N = Number(process.argv[3]) || 10000;
let bad = 0, count = 0; const seen = {};
// Winkelfunktionen duerfen sich in der letzten Stelle unterscheiden (nur Ellipsen); -0 zaehlt als 0.
const near = (a, b) => a === b || (a !== a && b !== b) || Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a));
function same(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return near(a, b);
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return a === b;
  if (ArrayBuffer.isView(a)) return ArrayBuffer.isView(b) && Buffer.compare(a, b) === 0;
  if (a instanceof Set) return b instanceof Set && same([...a].sort(), [...b].sort());
  const k = Object.keys(a); if (k.length !== Object.keys(b).length) return false;
  return k.every((x) => Object.hasOwn(b, x) && same(a[x], b[x]));
}
const run = (g) => { try { return g(); } catch (e) { return { fehler: e.message }; } };
function cmp(what, g, h, arg) {
  count++; const a = run(g), b = run(h);
  const t = what + (a && a.fehler ? ' !' : ''); seen[t] = (seen[t] || 0) + 1;
  if (!same(a, b)) { if (ArrayBuffer.isView(a) && ArrayBuffer.isView(b)) { const d = []; for (let k = 0; k < a.length && d.length < 14; k++) if (a[k] !== b[k]) d.push(k + ':' + a[k] + '/' + b[k]); if (bad++ < 8) console.log('ABWEICHUNG', what, a.length, b.length, d.join(' '), JSON.stringify(arg)?.slice(0, 1500)); return; }
    if (bad++ < 8) console.log('ABWEICHUNG', what, JSON.stringify(a)?.slice(0, 500), '\n   |', JSON.stringify(b)?.slice(0, 500), arg === undefined ? '' : '\n   <' + JSON.stringify(arg).slice(0, 500)); }
}
// ---------- Bausteine ----------
const S = (s) => Buffer.from(s), M = (...x) => I.wmsg(x.filter(Boolean));
const ids = some(6, (_, i) => 'aaaaaaa' + i + '-bbbb-4ccc-8ddd-eeeeeeeeeee' + i).concat(['zzzzzzzz-bbbb-4ccc-8ddd-äöüäöüäöüäöü', '\ufeffaaaaaaa0-bbbb-4ccc-8ddd-eeeeeeeeeee0']);
const id = () => pick(ids);
const num = () => pick([0, 1, -1, 5, 10, 50, 300, 1e-7, 1e9, NaN, Infinity]), co = () => (r(15) ? Math.fround(f(-50, 700)) : num());
const pt = (x = co(), y = co()) => M(r(30) && [1, 5, x], r(30) && [2, 5, y]);
const col = () => M(...[1, 2, 3, 4].filter(() => r(10)).map((n) => [n, 5, r(20) ? f(0, 1) : num()]));
const F32 = (...x) => { const b = Buffer.alloc(4 * x.length); x.forEach((v, i) => b.writeFloatLE(v, 4 * i)); return b; };
function tplBytes(fmt, body) { const h = Buffer.alloc(8); h.write('tpl'); const b = Buffer.concat([h, S(fmt), Buffer.alloc(1), body]); b.writeUInt32LE(b.length, 4); return b; }
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; }, u16 = (n) => u32(n).subarray(0, 2);
// S(uA(…)): das Original macht aus der inneren Liste eine Koordinate ("206.7" oder []); hier gilt sie als ungueltig.
function tpl(mixed) {
  const n = r(8), walk = (k) => { let x = f(0, 500), y = f(0, 700); return some(k, () => [x += f(-9, 9) + (r(20) ? 0 : 400), y += f(-9, 9)]); };
  switch (r(9)) {
    case 0: case 1: { // Schema 1
      const p = walk(n + 1), vis = some(r(n + 3), () => (r(4) ? 1 : 0));
      return tplBytes('vuA(v)A(S(uu))A(S(uuuu))vA(f)', Buffer.concat([u16(0), F32(pick([2.5, 0.01, 7])), u32(vis.length), ...vis.map(u16), u32(1), F32(...p[0]), u32(n), ...some(n, (_, i) => F32(...p[i], ...p[i + 1])), u16(0), u32(0)]));
    }
    case 2: case 3: { // Schema 2
      const a = some(r(3), () => F32(co(), co(), 1, 1, f(0, 4))), b = some(n, () => F32(0, co(), co(), 0, 0, f(-1, 4), co(), co(), 0, 0, num()));
      return tplBytes('uvuA(S(uuuuu))A(S(uuuuuuuuuuu))', Buffer.concat([F32(3), u16(1), u32(4), u32(a.length), ...a, u32(b.length), ...b]));
    }
    case 4: { // radiert
      const p = walk(n + 1), q = some(n, (_, i) => F32(...p[i], ...p[i + 1], f(0, 9), f(0, 9)));
      return tplBytes('uuuuA(u)uuuuA(u)', Buffer.concat([F32(2, 0, 0, 0), u32(6 * n), ...q, u32(0), u32(0), u32(0), u32(0), u32(r(2)), F32(...[1].slice(0, 1))]).subarray(0));
    }
    case 5: case 6: { // flache Listen
      const w = pick([2, 3, 5]), p = walk(n), row = ([x, y]) => F32(...[x, y, f(0.1, 3), 1, 1].slice(0, w));
      const q = walk(n);
      return tplBytes('A(u)uA(u)', Buffer.concat([u32(w * n), ...p.map(row), F32(1.5), u32(2 * n), ...q.map((x) => F32(...x))]));
    }
    case 7: return tplBytes(pick(['A(S(us))B', 'cjviuIUfsB', ...(mixed ? ['S(uA(S(uu)))'] : []), 'A(A(u))', 'A(uu)A(S(ff))', 'S()A(S(uuB))', 'A(', 'A)', 'x', '']), Buffer.concat(some(r(9), () => pick([u32(r(4)), F32(co()), u32(0), u32(1), Buffer.from([65])]))));
    default: return tplBytes('uA(S(uu))A(u)A(S(uuuu))A(S(uuuu))', Buffer.concat([u32(1), u32(1), F32(co(), co()), u32(0), u32(n), ...some(n, () => F32(co(), co(), co(), co())), u32(n), ...some(n, () => F32(co(), co(), co(), co()))]));
  }
}
// LZ4 mit echten Rueckbezuegen
function lz4(raw) {
  const out = [], put = (lit, ml, off) => {
    const L = lit.length, m = ml ? ml - 4 : 0; out.push((Math.min(L, 15) << 4) | Math.min(m, 15));
    const ext = (v) => { for (v -= 15; v >= 255; v -= 255) out.push(255); out.push(v); };
    if (L >= 15) ext(L); out.push(...lit); if (ml) { out.push(off & 255, off >> 8); if (m >= 15) ext(m); }
  };
  let i = 0, s = 0;
  while (i + 4 < raw.length) {
    let best = 0, off = 0; for (let o = 1; o <= Math.min(i, 40); o++) { let k = 0; while (i + k < raw.length - 1 && raw[i + k] === raw[i + k - o]) k++; if (k > best) { best = k; off = o; } }
    if (best >= 4) { put(raw.subarray(s, i), best, off); i += best; s = i; } else i++;
  }
  put(raw.subarray(s), 0, 0); return Buffer.from(out);
}
function bv(raw) {
  const c = []; const cut = r(3) ? raw.length : r(raw.length + 1);
  for (const [a, b] of cut === raw.length ? [[0, cut]] : [[0, cut], [cut, raw.length]]) {
    const p = raw.subarray(a, b), z = r(4) ? lz4(p) : p, st = z === p;
    c.push(S(st ? 'bv4-' : 'bv41'), u32(p.length + (r(60) ? 0 : 1)), u32(z.length), z);
  }
  return Buffer.concat([...c, S(r(60) ? 'bv4$' : 'bv4x')]);
}
const stroke = (u) => Buffer.concat([M([1, 2, S(u)]), r(10) ? I.wmsg([[2, 2, bv(tpl())]]) : bv(tpl()), M(r(5) && [4, 2, col()], !r(4) && [6, 2, pt()])]);
function curve() { return M(...some(1 + r(5), () => [1 + r(5), 2, r(2) ? pt() : M([1 + r(5), 2, pt()], !r(6) && [2, 2, pt()])])); }
const line = () => M(r(8) && [1, 5, pick([1, 2.5, 0])], !r(3) && [2, 2, M([2, 2, M([1, 5, 4], [2, 5, 2])])], r(4) && [3, 2, M([1, 2, col()])]);
const s31 = (u) => M([1, 2, S(u)], [2, 0, 31], r(2) && [21, 2, curve()], [20, 2, M(...some(r(4), () => [2, 2, pt()]))], [32, 2, line()], !r(4) && [14, 2, pt()], !r(4) && [6, 2, pt()]);
const geo = () => pick([() => M([3, 2, M([1, 2, M(...some(r(5), () => [1, 2, M([1, 2, pt(f(0, 1), f(0, 1))])]))])]), () => M([2, 0, 1]), () => M([1, 2, M([1, 5, pick([50, 10])])]), () => M([9, 0, 1])])();
const s35 = (u, b) => M([1, 2, S(u)], [20, 2, M([1, 2, b ? pt(b[0], b[1]) : pt()])], [21, 2, M([2, 2, b ? pt(b[2], b[3]) : pt(f(1, 90), f(1, 90))])], [22, 2, geo()], r(3) && [30, 2, M([1, 2, M([1, 2, col()])])], [31, 2, line()], !r(5) && [14, 2, pt()], !r(9) && [21, 2, S(id())]);
const s9 = () => M(r(3) && [3, 2, M([1, 2, pt()], [2, 2, pt()])], !r(3) && [4, 2, M([1, 2, pt()], [2, 2, pt()], r(2) && [3, 5, f(0, 3)])], !r(3) && [pick([1, 2]), 2, curve()], !r(3) && [5, 2, M([1, 2, F32(...some(r(4), () => pick([0, 3, -1])))])], [15, 5, pick([0, 2])]);
const words = ['Hallo', 'Größe & <b>', '😀 x', '\n', 'a"b\'c', ' ', '\ufeffBOM', 'Zeile\nzwei'];
const runs = () => M(...some(r(4), () => [1, 2, M([1, 2, S(pick(words))], r(6) && [2, 2, M(r(2) && [30, 2, S(pick(['Arial', 'Arial Bold', '']))], r(2) && [40, 5, pick([12, 28, 32, 41, 0])], r(2) && [3, 2, col()], !r(4) && [1, 0, 1], !r(4) && [2, 0, 1], !r(4) && [50, 0, 1], !r(4) && [60, 0, pick([5, 18446744073709551615])])], r(2) && [3, 2, M(!r(2) && [3, 2, pick([S(''), M([1, 0, 1]), M([1, 0, 2])])], [4, 0, r(5)])])]));
const box = [10, 20, 200, 100];
const text = (u, b) => M([1, 2, S(u)], [21, 2, M(!r(5) && [1, 2, S(id())], [20, 2, M([1, 2, b ? pt(b[0], b[1]) : pt()])], [32, 2, M([1, 2, M([2, 2, bv(Buffer.from(runs()))])], [2, 2, b ? pt(b[2], b[3]) : pt()], !r(4) && [10, 2, pt(1, 2)], !r(3) && [5, 2, M([1, 2, M([30, 2, S('Times')], [40, 5, 18])])])], !r(3) && [30, 2, M([1, 2, M([1, 2, col()])])], !r(3) && [7, 2, S('x' + id() + 'y')])]);
const sticky = () => M([20, 2, M([1, 2, S(id())], [2, 0, pick([35, 35, 4])], [20, 2, M([1, 2, pt()])], [31, 2, M([1, 2, M([2, 2, bv(Buffer.from(runs()))])])])]);
const image = () => M([1, 2, S(id())], [pick([7, 4]), 2, S(id())], !r(6) && [3, 0, r(3)], r(5) && [8, 2, M([2, 2, M([1, 2, pt()], [2, 2, pt()])], !r(3) && [3, 2, M([1, 2, pt()], [2, 2, pt()], r(2) && [3, 5, 0.5])])]);
function record() {
  const u = id();
  return pick([
    () => M([1, 2, S(u)], !r(2) && [3, 0, r(2)]),
    () => M([1, 2, S(u)], [7, 2, stroke(u)]), () => M([1, 2, S(u)], [7, 2, stroke(id())]), () => M(r(2) && [1, 2, S(u)], [9, 2, stroke(id())]), () => M([7, 2, stroke('')]),
    () => M([1, 2, S(u)], [22, 2, s31(u)]), () => M([21, 2, s35(u, r(2) && box)]), () => M([1, 2, S(u)], [7, 2, M([21, 2, s35(u)])]),
    () => M([1, 2, S(u)], [7, 2, M([1, 2, S(u)], r(2) && [4, 2, r(5) ? col() : S('')], [9, 2, s9()], !r(4) && [6, 2, pt()])], !r(4) && [6, 2, pt()]),
    () => text(u, r(2) && box), sticky, image, image, () => Buffer.from(some(r(20), () => r(256))), () => I.metaRecord(u),
  ])();
}
const jpeg = (n) => Buffer.concat([Buffer.from([255, 216]), ...some(r(4), () => { const l = 2 + r(n); return Buffer.concat([Buffer.from([255, pick([0xe0, 0xe1, 0xdb, 0xff, 0x01, 0xc4]), l >> 8, l & 255]), Buffer.alloc(l - 2, r(256))]); }), Buffer.from([255, pick([0xc0, 0xc2, 0xc8, 0xda]), 0, 17, 8, r(9), r(256), r(9), r(256), 3]), Buffer.alloc(r(30))]);
const png = () => { const b = Buffer.alloc(20 + r(20)); b.set([0x89, 0x50, 0x4e, 0x47]); if (b.length > 24) { b.writeUInt32BE(r(25000), 16); b.writeUInt32BE(r(900), 20); } return b; };
const spoil = (b) => { b = Buffer.from(b); if (!r(6) && b.length) for (let k = r(3); k >= 0; k--) b[r(b.length)] = pick([0, 255, r(256)]); return !r(40) ? b.subarray(0, r(b.length + 1)) : b; };
const pdfText = () => '%PDF' + pick(['', '/MediaBox [0 0 100 200', '/MediaBox[a]']) + pick(['/MediaBox [0 0 595.28 841.89]', '/MediaBox\n[ -10 +5\t600.5  800 ]', '/MediaBox [0 0 0 0]', '/MediaBox [1. 2 3 4]', '/MediaBox [0 0 1 2 3]', '']) + '/MediaBox [0 0 7 9]';
function members() {
  const m = Object.create(null), n = r(3);
  const pages = some(n, () => pick(['notes/' + id(), 'notes/x']));
  for (const p of pages) m[p] = spoil(I.wdelimited(some(r(9), record)));
  if (r(3)) m['index.notes.pb'] = spoil(I.wdelimited(pages.concat('notes/fehlt').map((p) => M(r(2) && [1, 2, S(id())], [2, 2, S(p)]))));
  if (r(3)) m['index.events.pb'] = spoil(r(2) ? I.indexEventsPb(pick(words.concat('Titel', 'x'.repeat(130)))) : I.wdelimited(some(r(4), () => M([1, 2, S(pick(['Mein Heft', 'ab', 'a', id(), '--']))], !r(3) && [5, 2, M([1, 2, S('Tief')])]))));
  for (const a of ids) if (r(2)) m['attachments/' + a] = pick([png, () => jpeg(50), () => S('nichts'), () => Buffer.from(pdfText(), 'latin1')])();
  return m;
}
const tags = ['<p>', '</p>', '<b>', '</b>', '<i>', '</i>', '<u>', '<s>', '</s>', '<ul>', '<li>', '</li>', '</ul>', '<ol>', '</ol>', '<br>', '<br/>', '<h1>', '</h1>', '<h3 class=x>', '<tr>', '<a href="x">', '</a>', '<>', '<', '>', '< b>', '</ p>', '<P>', '<strike>', '</del>', '<h7>', '<\u00a0b>',
  '<span style="color:#FF0000">', "<p style='text-align: center; font-size: 200px'>", '<p style=text-align:right>', '<span style="background-color:#zz;color : rgb( 1, 2 ,300 )">', '<div style="font-size:3px;color:rgb(1,2)">', '<font style = "font-weight : bold;font-style:italic">', '<span style="text-decoration: x underline;y:line-through">', '<span style="text-decoration:none;a:underline">', '<b style="x>', '<p style="" style="color:#00ff00">', '<span style=>', '</span>', '</div>'];
const html = () => some(r(12), () => pick(r(3) ? tags : words.concat('&lt;', '&amp;lt;', '&#39;', '&quot', 'wort', ' '))).join('');
function book() {
  const p = () => ({ x: r(20) ? f(0, 1000) : undefined, y: r(20) ? r(1400) : null });
  const src = () => 'data:image/' + pick(['png;base64,', 'jpeg;base64,', 'jpg,', 'gif;base64,', 'png;base64,!']) + pick([png, () => jpeg(50), () => jpeg(6000)])().toString('base64');
  const c = () => pick(['#ff0000', '#12', '', undefined, '#1g2-3+', '#aabbcc80', '#0x1 2 ', 'rot', '#äöüäöü']);
  return { title: pick(['Heft', '', 'Größe 😀']), pages: some(r(4), () => ({
    size: pick([undefined, null, { w: 1414, h: 1000 }, { w: 50, h: 1 }, { w: 1000, h: 1414 }]),
    strokes: some(r(5), () => ({ points: some(r(5), p), color: c(), size: pick([3, 0.01, undefined, 7]), tool: pick(['pen', 'marker']), alpha: pick([undefined, 0.5, 1, 2]), closed: !r(4), fill: pick([null, '#00ff00', undefined]), fillAlpha: pick([undefined, 0.3, 5]), dash: pick([null, [], [4, 2], [0, 5], undefined]) })),
    texts: some(r(3), () => ({ html: pick([html(), html(), '', undefined]), x: f(0, 1), y: pick([f(0, 1), undefined]) })),
    images: some(r(3), () => ({ src: pick([src(), src(), 'blob:x', undefined]), x: f(0, 1), y: f(0, 1), w: pick([f(0, 1), 0, undefined]) })), bg: r(3) ? null : src(),
  })) };
}
// alpha NaN fehlt absichtlich: das Vorzeichenbit von NaN ist in JavaScript nicht festgelegt.
// Zufall und Uhr festhalten, damit ganze Dateien bytegleich sein muessen.
Object.defineProperty(globalThis, 'crypto', { value: { getRandomValues: (b) => b.fill(7) }, configurable: true });
Date.prototype.toISOString = () => '2026-01-01T00:00:00.000Z';
for (let i = 0; i < N; i++) {
  const m = members(); let a, b;
  cmp('parseDocument', () => (a = A.parseDocument(m, 'Name')), () => (b = Z.parseDocument(m, 'Name')));
  if (a && b) a.pages.forEach((p, k) => cmp('mapPage', () => A.mapPage(p), () => Z.mapPage(p)));
  const h = html(); cmp('parseHtmlToRuns', () => I.parseHtmlToRuns(h), () => J.parseHtmlToRuns(h), h);
  if (i % 2) { const k = book(); cmp('exportGoodNotes', () => A.exportGoodNotes(k), () => Z.exportGoodNotes(k), k); }
  const w = spoil(tpl(true)); cmp('decodeTpl', () => I.decodeTpl(w), () => J.decodeTpl(w));
  const t = spoil(tpl());
  const v = run(() => I.decodeTpl(t)); if (!v.fehler) cmp('extractPoints', () => I.extractPoints(v), () => J.extractPoints(v), v);
  const z = spoil(bv(t)); cmp('decodeAppleLz4', () => I.decodeAppleLz4(z), () => J.decodeAppleLz4(z));
  const c = spoil(record()); cmp('decodeMessage', () => I.decodeMessage(c), () => J.decodeMessage(c));
  const d = spoil(r(2) ? png() : jpeg(r(9) ? 40 : 9000)); cmp('imageFileDims', () => I.imageFileDims(d), () => J.imageFileDims(d));
  const msg = run(() => I.decodeMessage(c));
  if (!msg.fehler) { const q = [msg]; for (const n of ['parseTexts', 'parseImageElements']) cmp(n, () => I[n](q), () => J[n](q)); for (const x of [false, true]) cmp('parseShapeRecord', () => I.parseShapeRecord(msg, x), () => J.parseShapeRecord(msg, x)); cmp('parseCurves', () => I.parseCurves(msg), () => J.parseCurves(msg)); cmp('geometryFromField9', () => I.geometryFromField9(msg), () => J.geometryFromField9(msg)); }
  const s = stroke(id()); cmp('parseStrokeField', () => I.parseStrokeField('u', s), () => J.parseStrokeField('u', s));
}
console.log(seen); console.log(bad ? 'ABWEICHUNGEN ' + bad : 'identisch: ' + count + ' Vergleiche');
process.exit(bad ? 1 : 0);
