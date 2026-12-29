/* Gemeinsames fuer die Zufallsvergleiche: Generator, Vergleich, Zeitmessung. */
const path = require('path'), fs = require('fs');
const js = fs.existsSync(path.join(__dirname, '../.repo')) ? path.join(__dirname, '../.repo/js') : path.join(__dirname, '../../js');
const N = (n) => (process.env.TIME ? 50 : n);
let rnd = Number(process.env.SEED) || 7;
const r = (n) => (rnd = (rnd * 48271) % 2147483647) % n;
const pick = (a) => a[r(a.length)];
const COMMON = [' ', ' ', ' ', '\n', '\n', '\n\n', '\t', '\r\n', '\u00a0', '\u2028', 'ä', 'Ü', 'ß', '😀', 'wort', 'Text', 'a', 'b', '1', '12', '&', '&amp;', '&lt;', '&gt;', '&quot;', '&#39;', '&#x27;', '&nbsp;', ';', '<', '>', '"', "'", '=', '/', '\\', '.', ',', '!', '\0', '\uE000', '\uE000CB0\uE000', '\uE000CS0\uE000'];
const MD = ['# ', '## ', '#### ', '- ', '* ', '+ ', '1. ', '2) ', '10. ', '- [ ] ', '- [x] ', '- [/] ', '> ', '>', '> [!note] ', '> [!TIP]- ', '> [!foo]+', '```', '```js\n', '~~~', '`', '``', '**', '*', '__', '_', '~~', '==', '%%', '---', '***', '===', '| a | b |', '| --- | --- |', '|', '\\|', '[[', ']]', '[[Ziel|Alias]]', '![[bild.png|300]]', '![[Notiz]]', '[', ']', '(', ')', '[l](http://a.de)', '[x](javascript:alert)', '![alt](data:image/png;base64,AA)', '![b](x.png &quot;t&quot;)', '[l](u "t")', 'https://a.de/x?a=b&c=d.', 'mail@a.de', '#tag', '  ', '    ', '\\*', '\\', '%'];
const HTML = ['<p>', '</p>', '<b>', '</b>', '<strong>', '</strong>', '<i>', '</i>', '<em>', '</em>', '<del>', '</del>', '<s>', '</s>', '<mark>', '</mark>', '<code>', '</code>', '<pre>', '</pre>', '<pre><code class="language-js">', '</code></pre>', '<h1>', '</h1>', '<H2 id="x">', '</H2>', '<h3>', '</h3>', '<ul>', '</ul>', '<ol>', '<ol start="3">', '</ol>', '<li>', '</li>', '<br>', '<br/>', '<hr>', '<a href="http://a.de">', '<a class="wikilink" href="#wl:Ziel">', '</a>', '<img src="a.png" alt="b">', '<img class="md-embed" src="c.png" width="30">', '<IMG alt=x>', '<input type="checkbox">', '<input type="checkbox" checked>', '<input type="checkbox" data-marker="/">', '<input type="checkbox" data-marker="X" disabled="">', '<span class="wikilink">', '<span class="md-marker">', '<span class="md-half"></span>', '<span class="md-comment">', '<span>', '</span>', '<u>', '</u>', '<blockquote>', '</blockquote>', '<div>', '</div>', '<div class="callout callout-tip" data-fold="closed">', '<div class="callout-title">', '<div class="callout-body">', '<div class="md-callout md-callout-tip" data-fold="open">', '<div class="md-callout-title">', '<div class="md-callout-body">', '<table>', '<thead>', '<tr>', '<th>', '</th>', '<td>', '</td>', '</tr>', '</table>', '<script>', '</script>', '<style>', '</style>', '<!-- x -->', '<x y', "<a href='q'>"];
const gen = (toks, max) => { let s = ''; for (let k = r(max); k > 0; k--) s += pick(toks); return s; };
/* Wohlgeformte Verschachtelung, damit nicht nur Truemmer geprueft werden. */
function tree(d) {
  let s = '';
  for (let k = r(3) + 1; k > 0; k--) {
    const t = pick(['p', 'b', 'em', 'ul', 'ol', 'blockquote', 'h2', 'table', 'code', 'pre', 'a', 'del', 'mark', 'text', 'text', 'text', 'br', 'task', 'callout', 'div', 'hr', 'img']);
    if (t === 'text' || d <= 0) s += gen(COMMON.concat(['**', '- ', '# ', '`', '|', '[', '1. ', '---', '~', '%%']), 5);
    else if (t === 'br' || t === 'hr') s += '<' + t + '>';
    else if (t === 'img') s += pick(['<img src="a b.png" alt="x&amp;y">', '<img class="md-embed" src="c.png" alt="c.png" width="30">', '<img alt="ohne">']);
    else if (t === 'ul' || t === 'ol') { s += '<' + t + pick(['', '', ' start="4"', ' class="q"']) + '>'; for (let i = r(4); i >= 0; i--) s += pick(['<li>', '<li>', '<li><p>', '<li><input type="checkbox" checked>', '<li><input type="checkbox"> <span class="md-half"></span>']) + tree(d - 1) + pick(['</li>', '</li>', '</li>\n', '</p></li>']); s += '</' + t + '>\n'; }
    else if (t === 'task') s += '<ul>\n<li><input type="checkbox" disabled="disabled"' + pick(['', ' checked', ' data-marker="/"']) + '> ' + tree(d - 1) + '</li>\n</ul>';
    else if (t === 'table') { s += '<table>'; for (let i = r(3); i >= 0; i--) { s += '<tr>'; for (let j = r(3); j >= 0; j--) { const c = pick(['th', 'td']); s += '<' + c + '>' + tree(d - 2) + '</' + c + '>'; } s += '</tr>'; } s += '</table>'; }
    else if (t === 'callout') s += '<div class="md-callout md-callout-' + pick(['tip', 'note', 'XX']) + '" data-fold="' + pick(['', 'open', 'closed']) + '"><div class="md-callout-title">' + tree(0) + '</div><div class="md-callout-body">' + tree(d - 1) + '</div></div>';
    else if (t === 'a') s += pick(['<a href="http://a.de/x">', '<a href="#wl:Ziel" class="wikilink">', '<a class="md-embed" href="#wl:N">', '<a href="mailto:a@b.de">', '<a href="a (b)">', '<a>']) + tree(d - 1) + '</a>';
    else s += '<' + t + '>' + tree(d - 1) + '</' + t + '>' + pick(['', '\n']);
  }
  return s;
}
const bad = {}; let total = 0, wrong = 0;
const norm = (v) => JSON.stringify(v, (k, x) => (typeof x === 'string' ? x.toWellFormed() : x === undefined ? null : x));
function same(name, input, got, want) {
  total++;
  const a = norm(got), b = norm(want);
  if (a === b) return;
  wrong++;
  if ((bad[name] = (bad[name] || 0) + 1) <= 3) console.log('ABWEICHUNG ' + name + '\n  ein ' + JSON.stringify(input) + '\n  B   ' + a + '\n  JS  ' + b);
}
// Zeiten nur mit TIME=1 und dann allein laufen lassen; der Vergleich selbst darf parallel laufen.
function time(name, a, b, runs = 20) {
  if (!process.env.TIME) return;
  const one = (f) => { for (let i = 0; i < runs; i++) f(); const t = performance.now(); for (let i = 0; i < runs; i++) f(); return (performance.now() - t) / runs; };
  console.log(name.padEnd(34) + ' JS ' + one(a).toFixed(3) + ' ms   Blood ' + one(b).toFixed(3) + ' ms');
}
const done = () => { console.log(wrong ? 'ABWEICHUNGEN ' + wrong + ' von ' + total + ' ' + JSON.stringify(bad) : 'identisch: ' + total + ' Vergleiche'); process.exitCode = wrong ? 1 : 0; };
const DOC = '# Kapitel eins\n\nEin Absatz mit **fettem** Text, *kursiv*, `Code` und [[Wikilink|Alias]] sowie [Link](https://a.de/x).\nZweite Zeile mit ==Marke== und Umlauten äöü.\n\n- [x] erledigt\n- [ ] offen **wichtig**\n- Punkt\n  - Unterpunkt\n\n> [!note] Hinweis\n> Inhalt des Hinweises\n\n| a | b |\n| --- | --- |\n| 1 | `x` |\n\n```js\nconst a = "<b>";\n```\n\n';
module.exports = { js, N, r, pick, gen, tree, COMMON, MD, HTML, same, time, done, DOC, orig: (f) => require(path.join(js, f)), port: (f) => require(path.join(__dirname, '../host', f)) };
