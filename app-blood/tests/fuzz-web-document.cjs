/* Abgeschirmte Vorschau: Rahmen, Rechte, Richtlinie, Maskierung und Groessengrenze gegen das Original. */
const K = require('./fuzzkit.cjs'), [js, blood] = K.pair('web-document');
const bits = ['<', '>', '"', '&', '&amp;', "'", 'ä', '😀', '\ud83d', '\udc00', '<script>', '</iframe>', '" sandbox="allow-same-origin', '<base href=x>', '\0', '\r\n', ' ', 'text'];
const text = () => Array.from({ length: K.r(12) }, () => K.pick(bits)).join('');
const frame = (lib, html, title) => { const log = [], el = { setAttribute: (k, v) => log.push([k, v]) }; const got = lib.preview({ createElement: (t) => { log.push(t); return el; } }, html, title); return [log.sort((a, b) => (String(a) < String(b) ? -1 : 1)), got === el, el.srcdoc]; };
K.check('Grenze', js.MAX_HTML_BYTES, blood.MAX_HTML_BYTES);
for (let i = 0; i < 20000; i++) {
  const html = K.r(20) ? text() : K.junk(), title = K.pick([undefined, '', '<b>"', 'T', 0, null]);
  K.compare('source', () => js.source(html), () => blood.source(html), html);
  K.compare('preview', () => frame(js, html, title), () => frame(blood, html, title), [html, title]);
}
for (const n of [0, 1, 2]) for (const c of ['a', 'ä', '😀', '\ud800']) { const s = c.repeat(Math.floor((2097152 - 1 + n) / Buffer.byteLength(c))) + 'x'.repeat(n); K.compare('Rand', () => js.source(s).length, () => blood.source(s).length, [c, n]); }
if (process.env.TIME) for (const [name, s] of [['1 KB', '<p class="x">Hallo & ä</p>'.repeat(40)], ['200 KB', '<p class="x">Hallo & ä</p>'.repeat(7700)], ['2 MB', '<p class="x">Hallo & ä</p>'.repeat(74000)]]) K.timing('preview ' + name, () => frame(js, s, 'T'), () => frame(blood, s, 'T'), name === '2 MB' ? 15 : 60);
K.done('web-document');
