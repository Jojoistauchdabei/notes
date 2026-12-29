const K = require('./fuzzkit.cjs'), { r, f, pick, junk } = K;
/* ---- PSD ---- */
const [O, H] = K.pair('craft-notebook-import');
function pack(row) { const out = []; for (let i = 0; i < row.length;) { let n = 1; while (i + n < row.length && n < 128 && row[i + n] === row[i]) n++; if (n > 1) { out.push(257 - n, row[i]); i += n; } else { const from = i; do i++; while (i < row.length && i - from < 128 && row[i] !== row[i + 1]); out.push(i - from - 1, ...row.slice(from, i)); } if (!r(9)) out.push(128); } return out; }
function psd(w, h, channels, mode, compression, wreck) {
  const head = Buffer.alloc(26); head.write('8BPS'); head.writeUInt16BE(1, 4); head.writeUInt16BE(channels, 12); head.writeUInt32BE(h, 14); head.writeUInt32BE(w, 18); head.writeUInt16BE(8, 22); head.writeUInt16BE(mode, 24);
  const section = () => { const b = Buffer.alloc(4 + r(5)); b.writeUInt32BE(b.length - 4); return b; };
  const rows = Array.from({ length: channels * h }, () => Array.from({ length: w }, () => pick([0, 255, r(256)])));
  const c = Buffer.alloc(2); c.writeUInt16BE(compression);
  const packed = rows.map(pack), body = compression === 1 ? Buffer.concat([Buffer.concat(packed.map((p) => { const b = Buffer.alloc(2); b.writeUInt16BE(p.length); return b; })), Buffer.from(packed.flat())]) : Buffer.from(rows.flat());
  let all = Buffer.concat([head, section(), section(), section(), c, body]);
  for (let i = 0; i < wreck; i++) all[r(4) ? r(all.length) : 26 + r(all.length - 26)] = pick([0, 1, 128, 255, r(256)]);
  if (wreck && !r(3)) all = all.subarray(0, r(all.length));
  return new Uint8Array(all);
}
for (let i = 0; i < 14000; i++) {
  const mode = pick([1, 3, 3]), file = psd(1 + r(9), 1 + r(6), mode === 3 ? 3 + r(3) : 1 + r(3), mode, r(12) ? r(2) : 2, r(2) ? 0 : 1 + r(4));
  const shown = (M) => () => { const d = M.decodePsd(file); return [d.width, d.height, d.rgba.constructor.name, Buffer.from(d.rgba).toString('hex')]; };
  K.compare('decodePsd', shown(O), shown(H), Buffer.from(file).toString('hex'));
  const name = pick(['a.psd', 'x.SVG', '.idml', 'psd', 'a.psd ', 'ä.Psd', 'a.psd\n', null, 5, 'a.svg.png']);
  K.compare('kind', () => O.kind(name), () => H.kind(name), name);
}
/* ---- SVG: gestellter Baum, damit alle Regeln drankommen ---- */
const NS = 'http://www.w3.org/2000/svg';
const node = (name, attrs, ns = NS) => ({ localName: name, namespaceURI: ns, attributes: attrs.map(([localName, value]) => ({ localName, value })) });
for (let i = 0; i < 15000; i++) {
  const attrs = () => Array.from({ length: r(3) }, () => [pick(['fill', 'd', 'HREF', 'href', 'onClick', 'style', 'base', 'src', 'mask', 'on', 'one']),
    pick(['#a', ' #a-b.c:1 ', '#', '#ä', 'http://x', 'url(#g)', ' URL( #g\u00a0) ', 'url (#g)', 'url(#g) x', 'url(#g)url(#h)', 'url(//x)', 'curl(#x)', 'u rl(', 'url', 'x url\n(y', '', '😀url(', 'url(#g', 'javascript:1'])]);
  const kids = Array.from({ length: r(4) }, () => node(pick(['g', 'path', 'use', 'linearGradient', 'lineargradient', 'script', 'foreignObject', 'g defs', '']), attrs(), r(15) ? NS : 'http://evil'));
  const svg = Object.assign(node('svg', attrs()), { querySelectorAll: () => kids }), parser = { parseFromString: () => ({ documentElement: svg, querySelector: () => null }) };
  const go = (M) => () => M.sanitizeSvg('<svg/>', parser, { serializeToString: () => 'ok' });
  K.compare('sanitizeSvg', go(O), go(H), [svg.attributes, kids]);
}
/* ---- PDF ---- */
const [PO, PH] = K.pair('pdf-workspace');
for (let i = 0; i < 6000; i++) {
  const page = () => { const jpeg = new Uint8Array(4 + r(60)).map(() => r(256)); if (r(60)) { jpeg[0] = 255; jpeg[1] = 216; } return { width: r(60) ? 1 + r(2400) : pick([0, 2401, 1.5, NaN, '5']), height: 1 + r(2400), jpeg: r(90) ? jpeg : [255, 216, 1, 1] }; };
  const pages = r(40) ? Array.from({ length: 1 + r(6) }, page) : pick([[], null, 'x', Array.from({ length: 201 }, page)]);
  const go = (M) => () => Buffer.from(M.buildPdf(pages)).toString('latin1');
  K.compare('buildPdf', go(PO), go(PH), pages);
}
/* ---- isolierte Vorschau ---- */
const [WO, WH] = K.pair('web-document');
const bits = ['<', '>', '&', '"', "'", '&amp;', '<script>', '</iframe>', 'ä', '😀', '\0', '\r\n', 'text', '<meta http-equiv="Content-Security-Policy" content="*">', '<base href="//x">', '$&', '$1'];
for (let i = 0; i < 12000; i++) {
  const html = r(40) ? Array.from({ length: r(20) }, () => pick(bits)).join('') : pick([null, 5, {}, undefined, '']), title = pick(['<b>T</b>', '', null, 7]);
  const go = (M) => () => { const frame = { a: [], setAttribute(k, v) { this.a.push([k, v]); } }; M.preview({ createElement: (t) => { frame.a.push(t); return frame; } }, html, title); return [frame.a, frame.srcdoc, M.source(html)]; };
  K.compare('preview', go(WO), go(WH), html);
}
K.done('craft-notebook-import, pdf-workspace, web-document');
const big = psd(1, 1, 3, 3, 0, 0), W = 2000, HH = 2000, head = Buffer.from(big.subarray(0, 26)); head.writeUInt32BE(HH, 14); head.writeUInt32BE(W, 18);
const raw = new Uint8Array(Buffer.concat([head, Buffer.alloc(14), Buffer.alloc(W * HH * 3, 90)]));
K.timing('PSD roh 4 MP', () => O.decodePsd(raw), () => H.decodePsd(raw), 5);
const line = pack(Array.from({ length: W }, (_, i) => (i >> 5) & 255)), table = Buffer.alloc(HH * 6); for (let i = 0; i < HH * 3; i++) table.writeUInt16BE(line.length, i * 2);
const rle = new Uint8Array(Buffer.concat([head, Buffer.alloc(12), Buffer.from([0, 1]), table, Buffer.concat(Array(HH * 3).fill(Buffer.from(line)))]));
K.timing('PSD gepackt 4 MP', () => O.decodePsd(rle), () => H.decodePsd(rle), 5);
const html = '<p class="x">Übung &amp; Text</p>'.repeat(15000), doc = { createElement: () => ({ setAttribute() {} }) };
K.timing('Vorschau 0,5 MB', () => WO.preview(doc, html), () => WH.preview(doc, html), 10);
const pages = Array.from({ length: 50 }, () => ({ width: 2000, height: 2000, jpeg: Object.assign(new Uint8Array(400000), { 0: 255, 1: 216 }) }));
K.timing('PDF 50 Seiten, 20 MB', () => PO.buildPdf(pages), () => PH.buildPdf(pages), 5);
