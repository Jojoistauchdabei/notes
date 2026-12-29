const B = require('../host/bridge.js');
const fs = require('fs'), path = require('path');
// Alle Regex-Literale der Originalmodule plus Sonderfaelle.
const pats = [];
for (const f of ['markdown', 'md-render', 'search', 'rag', 'graph']) {
  const src = fs.readFileSync(path.join(__dirname, '../.repo/js', f + '.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  for (const m of src.matchAll(/(?<=[(,=:|&!?]\s?|return )\/((?:\\.|\[(?:\\.|[^\]\\])*\]|[^\/\\\n[])+)\/([gimu]*)/g)) {
    if (m[2].includes('u')) continue;
    try { new RegExp(m[1], m[2]); pats.push([m[1], m[2].replace('g', '')]); } catch {}
  }
}
const CONT = '(?:[ \\t]*(?:>|(?:[-*+]|\\d{1,9}[.)])(?=[ \\t])))*[ \\t]*';
pats.push(['^(' + CONT + ')(`{3,}(?=[^`]*$)|~{3,})(.*)$', ''], ['^' + CONT + '\\|', ''], ['^(' + CONT + '(?:[-*+]|\\d{1,9}[.)])[ \\t]+)\\[/\\][ \\t]*', 'm'], ['a*?b|(a+)c?', ''], ['(?:a|b?)*c', ''], ['(a|ä)+?ü', ''], ['[^a]{2,3}', ''], ['.{1,2}$', 'm'], ['^', 'm'], ['$', 'm'], ['\\b', ''], ['[\\S]+|\\W', '']);
console.log(pats.length, 'Muster');
let rnd = 11; const r = (n) => (rnd = (rnd * 48271) % 2147483647) % n;
const toks = '<ul> </ul> <ol> <li> </li> <b> </b> <strong> </strong> <i> </i> <em> <del> <s> </s> <mark> </mark> <code> </code> <a_href="x"> </a> <p> </p> <h1> </h1> <h2_id="q"> <br> <br/> <hr> <pre> </pre> <input_type="checkbox"_checked> <input_type="checkbox"_data-marker="x"_disabled=""> <span_class="md-marker"> </span> <span_class="wikilink"> <div_class="callout_callout-note"> <div_class="callout-title"> </div> <img_src="a.png"_alt="b"> <blockquote> <script> </script> <style> </style> < > " \' = & &lt; &amp; &#39; &#x27; &nbsp; ; ` `` ``` ~~~ ~~ ~ ** * __ _ == %% # ## #tag [ ] [[ ]] [[a|b]] ![[x.png]] ![a](b) [a](b) ( ) | \\ \\| / - + 1. 2) - [x] [_] [/] [!note]- > >_ a b c ä Ü ß 😀 wort x1 http://a.de/x. mailto: data:image/png; 12 0 --- *** === . , ! : tag:"a file:x task-todo: OR'.split(' ').map((t) => t.replace(/_/g, ' ')).concat([' ', ' ', '\n', '\n', '\t', '\r', '\u00a0', '\u2028', '\ufeff', '  ', '\n\n', 'ab', 'aab']);
let n = 0, bad = 0;
for (let i = 0; i < 1500; i++) for (const [p, f] of pats) {
  let s = ''; for (let k = r(16); k >= 0; k--) s += toks[r(toks.length)];
  const off = [0]; for (const c of s) { const w = Buffer.byteLength(c); off.push(off[off.length - 1] + w); if (c.length === 2) off.push(off[off.length - 1]); }
  let want = '';
  for (const m of s.matchAll(new RegExp(p, 'gd' + f))) { want += m.indices.map((x) => (x ? off[x[0]] + ',' + off[x[1]] : '-') + ';').join('') + '|'; }
// Halbe Ersatzpaare gibt es in UTF-8 nicht: Muster, die genau ein UTF-16-Zeichen zaehlen, ohne Emoji pruefen.
  if (/😀/.test(s) && (/\{1,2\}|\{2,3\}/.test(p) || /^\[\^[^\]]*\]$/.test(p))) continue;
  const got = B.callText(199, f + '\u0001' + p + '\u0001' + s);
  n++;
  if (got !== want) { if (bad++ < 12) console.log(p, f, JSON.stringify(s), '\n  B ' + got, '\n  JS ' + want); }
}
console.log(bad ? 'ABWEICHUNGEN ' + bad : 'identisch', n);
process.exit(bad ? 1 : 0);
