const K = require('./fuzzkit.cjs'), { r, f, pick, junk } = K;
const [O, H] = K.pair('voice');
const some = (v, odds = 30) => (r(odds) ? v : junk());
const t = () => pick([f() * 9000, r(9000), r(5) * 100, -r(50), 0, -0]);
const points = () => some(Array.from({ length: r(7) }, () => some({ x: some(f() * 100 - 20), y: some(f() * 100) }, 15)), 20);
const stroke = () => some({ id: r(99), size: some(r(9)), points: points(), rec: pick(['a', 'a', 'a', 'b', undefined]), recT: some(t(), 12), color: 'x' }, 25);
const words = ['Hallo', ' Hallo ', 'Grüße 😀', '\u00a0x\ufeff', '', '  ', '\n', 'Straße', 'Welt'];
const seg = () => some({ from: some(t(), 12), to: some(t(), 12), text: some(pick(words), 12), conf: some(f(), 5) }, 12);
const opts = () => pick([undefined, null, { min: r(300), max: r(1200), tail: r(900) }, { min: NaN, max: 5, tail: 0 }]);
for (let i = 0; i < 12000; i++) {
  const page = some({ strokes: some(Array.from({ length: r(9) }, stroke)), audio: some({ id: some('a'), src: some('x', 3), dur: some(pick([0, 5000]), 9), segments: some(Array.from({ length: r(4) }, seg), 8) }, 9) });
  const now = pick([t(), t(), Infinity, NaN]), o = opts(), a = r(8);
  K.compare('timeline', () => O.timeline(page), () => H.timeline(page), page);
  let tl = null; try { tl = O.timeline(page); } catch { /* beide werfen gleich */ }
  K.compare('durationOf', () => O.durationOf(page, now), () => H.durationOf(page, now), page);
  if (tl) for (const n of ['renderPlan', 'paintOrder']) K.compare(n, () => O[n](tl, now, o), () => H[n](tl, now, o), [tl, now, o]);
  if (tl) {
    K.compare('countUpTo', () => O.countUpTo(tl.marks, now), () => H.countUpTo(tl.marks, now), [tl.marks, now]);
    K.compare('windowFor', () => O.windowFor(tl.marks, a, o), () => H.windowFor(tl.marks, a, o), [tl.marks, a, o]);
    K.compare('fracAt', () => O.fracAt(tl.marks, a, now, o), () => H.fracAt(tl.marks, a, now, o), [tl.marks, a, now, o]);
  }
  const segs = some(Array.from({ length: r(9) }, seg)), dur = pick([0, 5000, 4000.5, undefined, NaN, Infinity]);
  K.compare('normalizeSegments', () => O.normalizeSegments(segs, dur), () => H.normalizeSegments(segs, dur), [segs, dur]);
  // Loecher in der Liste: die Vorlage wirft je nach Suchweg, die Huelle nie.
  if (!Array.isArray(segs) || segs.every((x) => x != null)) K.compare('segmentAt', () => O.segmentAt(segs, now), () => H.segmentAt(segs, now), [segs, now]);
  K.compare('transcriptText', () => O.transcriptText(segs, pick([undefined])), () => H.transcriptText(segs), segs);
  const s = stroke(), all = some(Array.from({ length: r(6) }, stroke)), x = f() * 100, y = f() * 100, pad = pick([0, 6, undefined]);
  for (const [n, ...args] of [['bboxOf', s], ['hitStroke', all, x, y, pad], ['sliceStroke', s, pick([f(), 0, 1, 5, -1])], ['takeOf', page], ['hasAudio', page],
    ['peakFrom', some(Array.from({ length: r(40) }, () => some(f() * 1.4 - 0.2, 12))), pick([undefined, 1, r(50), 2.5, -3, NaN])]])
    K.compare(n, () => O[n](...args), () => H[n](...args), args);
  const n = pick([junk(), f() * 1e4, r(1e9), f() * 1e10, f() * Math.pow(10, r(300)), f() * 1e-7]);
  K.compare('fmtTime', () => O.fmtTime(n), () => H.fmtTime(n), n);
  K.compare('fmtBytes', () => O.fmtBytes(n), () => H.fmtBytes(n), n);
}
K.done('voice');
const big = { strokes: Array.from({ length: 3000 }, (_, i) => ({ rec: 'a', recT: (i * 7919) % 600000, size: 3, points: K.line(60, i % 900, i % 1300) })), audio: { id: 'a', dur: 600000, segments: Array.from({ length: 300 }, (_, i) => ({ from: i * 2000, to: i * 2000 + 1900, text: 'Satz ' + i })) } };
const tl = O.timeline(big), order = O.paintOrder(tl);
for (const [n, k, ...a] of [['timeline', 60, big], ['renderPlan', 200, tl, 550000], ['segmentAt', 200, big.audio.segments, 5e5], ['normalizeSegments', 100, big.audio.segments, 6e5], ['hitStroke', 30, order, -900, -900, 6], ['fmtTime', 200, 83000], ['peakFrom', 100, Array.from({ length: 12000 }, K.f), 96]])
  K.timing(n, () => O[n](...a), () => H[n](...a), k);
