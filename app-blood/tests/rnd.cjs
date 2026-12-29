/* Reproduzierbarer Zufall und Hilfen fuer die Vergleiche mit dem Original. */
let seed = Number(process.env.SEED || 7);
const r = (n) => (seed = (seed * 48271) % 2147483647) % n;
const pick = (xs) => xs[r(xs.length)];
const bits = ['Mathe', 'ä', 'Ü', 'ß', '😀', ' ', '  ', '\n', '<b>', '"', "'", '&', '\\ud800', 'x', '1', '', '–', '\u00a0', 'Straße', '\ud83d', 'é'];
const text = (max = 6) => { let s = ''; for (let k = r(max + 1); k > 0; k--) s += pick(bits); return s; };
let bad = 0, count = 0;
function same(what, mine, ref, input) {
  count++;
  // UTF-8 kennt keine halben Surrogate; die Grenze ersetzt sie durch U+FFFD.
  const whole = (k, v) => (typeof v === 'string' ? v.toWellFormed() : v);
  const a = JSON.stringify(mine, whole), b = JSON.stringify(ref, whole);
  if (a === b) return;
  if (bad++ < 5) console.log('ABWEICHUNG', what, '\n  Eingabe ', JSON.stringify(input), '\n  Blood   ', a, '\n  Original', b);
}
function end(name) { console.log(`${name}: ${count} Vergleiche, ${bad} Abweichungen`); process.exit(bad ? 1 : 0); }
function time(name, fn, n = 2000) { for (let i = 0; i < 200; i++) fn(i); const t = performance.now(); for (let i = 0; i < n; i++) fn(i); console.log(`${name}: ${(((performance.now() - t) / n) * 1000).toFixed(1)} µs`); }
/* Es gibt hoechstens 1022 lebende Bauteile (std.hot); jede Versuchswelt raeumt deshalb auf. */
function tracked(Dom) {
  const open = [], keep = (c) => (open.push(c), c);
  return { Dom: { ...Dom, mount: (...a) => keep(Dom.mount(...a)), start: (...a) => keep(Dom.start(...a)) }, closeAll: () => { for (const c of open.splice(0)) c.close(); } };
}
const js = require('path').join(__dirname, require('fs').existsSync(__dirname + '/../.repo') ? '../.repo/js/' : '../../js/');
module.exports = { r, pick, text, same, end, time, js, tracked };
