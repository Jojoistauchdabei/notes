/* Gemeinsames fuer tests/fuzz-*.cjs: Original und Huelle mit denselben Zufallswerten,
 * derselben Uhr und denselben IDs aufrufen und Ergebnis, Aenderungen an den Argumenten,
 * Schluesselreihenfolge und Fehler vergleichen. */
const fs = require('fs'), path = require('path'), util = require('util');
const repo = path.join(__dirname, fs.existsSync(path.join(__dirname, '../.repo')) ? '../.repo/js' : '../../js');
let rnd = Number(process.env.SEED) || 7;
const r = (n) => (rnd = (rnd * 48271) % 2147483647) % n;
const pick = (list) => list[r(list.length)];
const clock = { now: 1767000000000, ids: 0 };
Date.now = () => clock.now;
crypto.randomUUID = () => String(clock.ids++).padStart(8, '0') + '-0000-4000-8000-000000000000';
const random = Math.random; let randoms = 1;
Math.random = () => (randoms = (randoms * 16807) % 2147483647) / 2147483647;

const words = ['a', 'B', 'ä', 'Ö', 'ß', '😀', '👩‍👧', ' ', '\u00a0', '\n', '\r\n', '\t', ';', ',', '"', '""', "'", '&', '<', '>', '<b>', '</b>', '&amp;', '&lt;', '&#39;', '&#X27;', '<script>', '</SCRIPT>', '<style', '</style>', '(Konflikt ', ')', '-', '.', '_', '1', '\u212a', 'İ', 'ſ', '\ufeff', 'wort', '\0'];
const str = (max = 8) => { let s = ''; for (let k = r(max + 1); k > 0; k--) s += pick(words); return s; };
const numbers = [0, -0, 1, 2, 3, 0.5, 1.5, 2.4999, -1, -0.2, 7, 21, 29, 30, 365, 1000, 86400, 1e21, 1.5e-7, 1767000000000, 1766900000000, 1767100000000, 8.64e15, 9e15, NaN, Infinity, -Infinity, 2 ** 53, 0.1];
const num = () => pick([() => r(50), () => r(1e6) / 1000, () => pick(numbers), () => 1767000000000 + (r(40) - 30) * 43200000 + r(3) * 1000])();
const junk = () => pick([undefined, null, true, false, '', '5', ' 7 ', 'x', '0', [], {}, [3], num(), num(), num(), str(3)]);
const maybe = (good) => (r(6) ? good() : junk());

let cases = 0, bad = 0;
const run = (f, args) => {
  clock.ids = 0; randoms = 1;
  let out, error = null;
  try { out = f(...args); } catch (e) { error = e.name + ': ' + (e instanceof RangeError || !/^(TypeError|SyntaxError)$/.test(e.name) ? e.message : ''); }
  return { out, args, error };
};
const same = (a, b) => util.isDeepStrictEqual(a, b) && safeJson(a) === safeJson(b);
const safeJson = (v) => { try { return JSON.stringify(v); } catch { return 'x'; } };
function report(name, input, a, b) {
  cases++;
  if (same(a, b)) return true;
  if (bad++ < 8) console.log('ABWEICHUNG', name, util.inspect(input, { depth: 6 }).slice(0, 900), '\n  Original:', util.inspect(a, { depth: 6 }).slice(0, 700), '\n  Blood:   ', util.inspect(b, { depth: 6 }).slice(0, 700));
  return false;
}
// Beide bekommen eigene tiefe Kopien; doppelte Objekte bleiben doppelt.
const check = (name, f, g, ...args) => report(name, args, run(f, structuredClone(args)), run(g, structuredClone(args)));
const time = (name, f, g, n = 200) => {
  const ms = (h) => { for (let i = 0; i < n; i++) h(); const t = performance.now(); for (let i = 0; i < n; i++) h(); return (performance.now() - t) / n; };
  console.log(name.padEnd(44), 'JS', ms(f).toFixed(4), 'ms   Blood', ms(g).toFixed(4), 'ms');
};
const done = () => { console.log(bad ? 'ABWEICHUNGEN ' + bad + ' von ' + cases : 'identisch: ' + cases + ' Vergleiche'); process.exit(bad ? 1 : 0); };
const reset = () => { clock.ids = 0; randoms = 1; };
const define = (key, value) => Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
module.exports = { reset, define, repo, r, pick, str, num, junk, maybe, clock, check, report, time, done, load: (m) => [require(path.join(repo, m)), require('../host/' + m)] };
