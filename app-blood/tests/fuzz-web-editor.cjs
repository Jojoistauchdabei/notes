/* HTML-Editor ohne Seite: Aendern samt Grenze, Zuschnitt der KI-Antwort, Dateipruefung und Dateiname
 * gegen das Original. Der Ablauf selbst: tests/ui-web-editor.cjs. */
const K = require('./fuzzkit.cjs'), B = require('../host/bridge.js'), fs = require('fs'), path = require('path');
const [js, blood] = K.pair('web-editor'), src = fs.readFileSync(path.join(__dirname, '../.repo/js/web-editor.js'), 'utf8');
const call = (f, a) => B.callText(803, JSON.stringify({ f, ...a }));
const cut = (re) => { const m = re.exec(src); if (!m) throw new Error('Original geaendert: ' + re); return m[1]; };
// Ausdruecke aus dem Quelltext des Originals, damit hier keine eigene Fassung geprueft wird.
const next = new Function('raw', 'return ' + cut(/const next=(raw\.replace\(.*\));\n/)), bad = new Function('next', 'return ' + cut(/if \((!next\.trim\(\) .*)\) throw new Error\('Keine/));
const refuse = new Function('file', 'return ' + cut(/if \((!\/.*'text\/html')\) return/)), name = new Function('s', 'return ' + cut(/window\.download\((.*?'\.html'), text/));
K.check('Grenze', js.MAX_DOCUMENT_BYTES, blood.MAX_DOCUMENT_BYTES);
const bits = ['```', '```', '`', 'html', 'HTML', 'htm', '\n', ' ', '\u00a0', '\ufeff', '\u2003', '<', '>', '<p>', '<h1 ', 'a', 'Z', '-', ':', '1', 'ä', '😀', '</b>', '<ſ>', '\u212a', '/'];
const text = (n) => Array.from({ length: K.r(n) }, () => K.pick(bits)).join('');
for (let i = 0; i < 40000; i++) {
  const t = text(14), raw = t.trim(), want = next(raw);
  const c = call('answer', { s: t }), [a, z] = c.split(' ').map(Number);
  K.check('Antwort', bad(want) ? null : want, c ? t.slice(a, z) : null, t);
  const file = { name: K.pick(['a.html', 'a.HTM', 'b.htm', 'x.html ', 'html', '.html', 'a.htmlx', 'ä.hTmL\n', '', 'a.ht']) + K.pick(['', '', '.txt', '\n']), type: K.pick(['', 'text/html', 'text/plain', 'TEXT/HTML']) };
  K.check('Datei', !refuse(file), call('html', file) === '1', file);
  const title = K.pick(['', text(6), 'Übung 1/a', 'a_b.c-d', '😀😀']);
  K.check('Name', name({ book: { title } }), call('file', { s: title }), title);
  const book = () => ({ updatedAt: up, office: { source: old, previous: null, revision: rev } }), old = K.pick(['', 'alt', t]), up = K.pick([undefined, 1, 9e15, 'x', '5']), rev = K.pick([1, 5, undefined, 0]);
  const html = K.pick([t, t, 'alt', null, undefined, 5]), keep = K.pick([undefined, true, false]), run = (lib) => { const b = book(), now = Date.now; Date.now = () => 1.8e12; try { return [lib.change(b, html, keep), b]; } finally { Date.now = now; } };
  K.compare('change', () => run(js), () => run(blood), [html, keep, old, up, rev]);
}
for (const s of ['ä'.repeat(262144), 'ä'.repeat(262144) + 'x', '\ud800'.repeat(174763), 'x'.repeat(524288), 'x'.repeat(524289)]) K.compare('Rand', () => js.change({ office: {} }, s), () => blood.change({ office: {} }, s), s.length);
if (process.env.TIME) for (const n of [2, 100, 500]) { const s = 'x'.repeat(n * 1024), run = (lib) => { const b = { office: { source: '', revision: 1 } }; return () => { b.office.source = ''; lib.change(b, s); }; }; K.timing('Eingabe bei ' + n + ' KB', run(js), run(blood), 100); }
K.done('web-editor');
