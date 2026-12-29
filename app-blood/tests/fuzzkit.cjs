/* Gemeinsames Werkzeug der Zufallsvergleiche: Original aus js/, Portierung aus host/. */
const fs = require('fs'), path = require('path');
const repo = fs.existsSync(path.join(__dirname, '../.repo')) ? path.join(__dirname, '../.repo') : path.join(__dirname, '../..');
const pair = (name) => [require(path.join(repo, 'js', name + '.js')), require('../host/' + name + '.js')];
let state = Number(process.env.SEED) || 7;
const r = (n) => (state = (state * 48271) % 2147483647) % n;
const f = () => r(1 << 30) / (1 << 30);
const pick = (a) => a[r(a.length)];
const junk = () => pick([undefined, null, NaN, Infinity, -Infinity, 0, -0, '', '3', 'x', -5, 1e300, 5e-324, {}, [], true, 'ä😀']);

/* Bitgleich (auch -0 gegen 0), Schluesselreihenfolge und undefined eingeschlossen. */
function same(a, b) {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b || Array.isArray(a) !== Array.isArray(b)) return false;
  const k = Object.keys(a), l = Object.keys(b);
  return k.length === l.length && k.every((x, i) => x === l[i] && same(a[x], b[x]));
}
const run = (fn) => { try { return { v: fn() }; } catch (e) { return { error: e instanceof TypeError ? 'TypeError' : e.message }; } };
let cases = 0, bad = 0;
function check(label, a, b, input) {
  cases++;
  if (same(a, b)) return true;
  if (bad++ < 6) console.log('ABWEICHUNG', label, JSON.stringify(input)?.slice(0, 700), '\n  JS   ', JSON.stringify(a)?.slice(0, 400), '\n  Blood', JSON.stringify(b)?.slice(0, 400));
  return false;
}
const compare = (label, js, blood, input) => check(label, run(js), run(blood), input);
function done(name) {
  console.log(name + ': ' + (bad ? bad + ' ABWEICHUNGEN von ' : 'identisch: ') + cases + ' Vergleiche');
  process.exitCode = bad ? 1 : 0;
}
function median(fn, k) {
  const t = [];
  for (let i = 0; i < k; i++) { const a = performance.now(); fn(); t.push(performance.now() - a); }
  return t.sort((a, b) => a - b)[k >> 1] * 1000;
}
/* Abwechselnd aufgewaermt, danach Median in Mikrosekunden. */
function timing(label, js, blood, k = 200) {
  median(js, k); median(blood, k);
  const a = [median(js, k), median(js, k)], b = [median(blood, k), median(blood, k)];
  console.log(('  ' + label).padEnd(44), 'JS', Math.min(...a).toFixed(1).padStart(9), 'us   Blood', Math.min(...b).toFixed(1).padStart(9), 'us');
}
const line = (n, dx = 0, dy = 0) => Array.from({ length: n }, (_, i) => ({ x: dx + 60 * Math.sin(i / 17) + i / 40, y: dy + 60 * Math.cos(i / 23), p: 0.3 + 0.4 * Math.abs(Math.sin(i / 9)) }));
module.exports = { pair, r, f, pick, junk, check, compare, run, done, timing, median, line };
