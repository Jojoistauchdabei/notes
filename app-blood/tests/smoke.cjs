const B = require('../host/bridge.js'), fs = require('fs'), path = require('path');

const ref = require(require('fs').existsSync(__dirname + '/../.repo') ? '../.repo/js/ink-index.js' : '../../js/ink-index.js');
let bad = 0, rnd = 7; const r = (n) => (rnd = (rnd * 48271) % 2147483647) % n;
const bits = ['<p>', '</p>', '<li>', '<br/>', '<input checked>', '<input data-marker="/">', '&amp;', '&lt;', '&#228;', '&#x20AC;', '&nbsp;', '&quot', '#Tag', '#a/b-', '-', '/', 'ä', 'Ü', '😀', ' ', '\r\n', '\r', '<', '>', '"', '„#x', 'a#b', '</DIV >', '&#0039;', '1', '\n', 'wort', '&#38;', '#x41;', 'amp;', 'lt;', '&#x26;', '&#x27;', '&APOS;', '&#0;', '<hr', 'checked'];
for (let i = 0; i < 20000; i++) {
  let s = ''; for (let k = r(14); k >= 0; k--) s += bits[r(bits.length)];
  if (B.callText(1, s) !== ref.stripHtml(s)) { if (bad++ < 4) console.log('strip', JSON.stringify([s, B.callText(1, s), ref.stripHtml(s)])); }
  const a = JSON.stringify(JSON.parse(B.callText(2, s))), b = JSON.stringify(ref.extractTags(s));
  if (a !== b) { if (bad++ < 8) console.log('tags', JSON.stringify(s), a, b); }
}
console.log(bad ? 'ABWEICHUNGEN ' + bad : 'identisch: 40000 Vergleiche');
const big = '<p>Hallo <b>Welt</b> &amp; #tag</p>'.repeat(30000);
for (const [n, f] of [['JS', () => ref.stripHtml(big)], ['Blood', () => B.callText(1, big)]]) { f(); const t = performance.now(); for (let i = 0; i < 5; i++) f(); console.log(n, ((performance.now() - t) / 5).toFixed(1) + ' ms / 1 MB'); }
process.exit(bad ? 1 : 0);
