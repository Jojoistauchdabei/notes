/* Gemeinsames fuer tests/fuzz-*.cjs: Zufall mit Startwert, Original und Huelle, Vergleich. */
const path = require('path');
let rnd = Number(process.argv[2]) || 7;
const r = (n) => (rnd = (rnd * 48271) % 2147483647) % n;
const pick = (a) => a[r(a.length)], some = (n, g) => Array.from({ length: n }, g), f = (a, b) => a + (b - a) * r(1e6) / 1e6;
const N = Number(process.argv[3]) || 10000;
let bad = 0, count = 0;
function same(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return a === b || (a !== a && b !== b);
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return a === b;
  if (ArrayBuffer.isView(a)) return a === b || Buffer.compare(a, b) === 0;
  const k = Object.keys(a);
  return Array.isArray(a) === Array.isArray(b) && k.length === Object.keys(b).length && k.every((x) => Object.hasOwn(b, x) && same(a[x], b[x]));
}
const run = (g) => { try { return g(); } catch (e) { return { fehler: e.message }; } };
const short = (v) => String(JSON.stringify(v)).slice(0, 400);
/* IDs entstehen aus Zaehlern und Zufall: vor dem Vergleich entfernen. */
const noIds = (v) => JSON.parse(JSON.stringify(v, (k, x) => (k === 'id' ? undefined : x)) ?? 'null');
module.exports = {
  r, pick, some, f, N, noIds, run,
  load: (name) => [require(path.join(__dirname, '../.repo/js', name + '.js')), require('../host/' + name + '.js')],
  cmp(what, g, h, arg) { count++; const a = run(g), b = run(h); if (!same(a, b) && bad++ < 8) console.log('ABWEICHUNG', what, short(a), '\n   |', short(b), '\n   <', short(arg)); },
  done(name) { console.log(name + ': ' + (bad ? 'ABWEICHUNGEN ' + bad + ' von ' : 'identisch: ') + count + ' Vergleiche'); process.exit(bad ? 1 : 0); },
};
