const T = require('./fuzz-lib.cjs'), { r, pick, num, junk, maybe, check } = T;
const [A, B] = T.load('focus-timer.js');
// Ganze Ablaeufe samt gespeichertem Stand und Anzahl der Uhrabfragen.
const play = (api) => (steps, saved) => {
  const log = [], values = new Map(saved === undefined ? [] : [['fw-focus-timer-v1', saved]]);
  let ms = 1767000000000, reads = 0;
  const timer = api.create(() => { reads++; return ms; }, { scope: 's', storage: { getItem: (k) => values.get(k) ?? null, setItem: (k, v) => values.set(k, v), removeItem: (k) => values.delete(k) } });
  for (const [name, wait, ...args] of [['snapshot', 0], ...steps]) {
    ms += wait;
    let out; try { out = timer[name](...args); } catch (e) { out = e.message; }
    log.push(out, [...values], reads);
  }
  return log;
};
const step = () => pick([() => ['toggle', r(9000)], () => ['toggle', r(9e6)], () => ['snapshot', r(5000)], () => ['reset', r(10)], () => ['snapshot', -r(9000)], () => ['configure', 5, pick(['countdown', 'stopwatch', 'x']), maybe(() => r(90000))]])();
const saved = () => pick([undefined, 'x{', 'null', JSON.stringify({ scope: pick(['s', 's', 's', 't']), mode: pick(['countdown', 'stopwatch', 'countdown', 'x', 1]), duration: maybe(() => 1 + r(2000)), value: maybe(() => r(1500) / 3), started: pick([null, 1767000000000 - r(9e5), maybe(num)]), savedAt: maybe(() => 1767000000000 - r(4000)) })]);
for (let i = 0; i < 20000; i++) { check('Ablauf', play(A), play(B), Array.from({ length: r(9) }, step), saved()); check('format', A.format, B.format, maybe(num)); }
const a = A.create(), b = B.create(); a.toggle(); b.toggle();
T.time('snapshot + format', () => A.format(a.snapshot().value), () => B.format(b.snapshot().value), 5000);
T.done();
