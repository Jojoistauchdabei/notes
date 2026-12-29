const K = require('./fuzzkit.cjs'), { r, f, pick, junk } = K;
const [O, H] = K.pair('smart-ink-core');
const maybe = (v, odds) => (r(odds) ? v : junk());
const pt = (odds) => (r(odds * 3) ? { x: maybe(r(20) ? f() * 3 - 0.5 : f() * 22 - 5, odds), y: maybe(f() * 4 - 2, odds), p: maybe(f(), odds) } : junk());
const sample = (odds) => (r(odds) ? {
  strokes: maybe(Array.from({ length: r(30) ? 1 + r(3) : pick([0, 65]) }, () => (r(odds) ? { points: maybe(Array.from({ length: 1 + r(5) }, () => pt(odds)), odds) } : junk())), odds),
  advance: maybe(0.2 + f() * 2, odds),
} : junk());
const keys = ['a', 'b', 'ä', 'Ü', '7', '.', '-', '√', '_'], names = ['und', 'süße', 'Mia', 'ab', 'a', 'constructor'];
function profile(odds) {
  const p = { version: 1, id: 'p', name: 'Schrift', glyphs: {}, words: {} };
  for (const k of keys) if (r(6)) p.glyphs[k] = Array.from({ length: r(20) ? 1 + r(3) : pick([0, 9]) }, () => sample(odds));
  for (const k of names) if (!r(3)) p.words[k] = Array.from({ length: 1 + r(3) }, () => sample(odds));
  if (!r(odds)) p.glyphs[pick(['😀', 'xx', ' '])] = [sample(odds)];
  if (!r(odds)) p[pick(['version', 'id', 'name', 'glyphs', 'words'])] = junk();
  return p;
}
const bits = ['a', 'b', 'ä', 'a\u0308', 'U\u0308', '7', '.', '-', '√', '_', ' ', '  ', '\n', '\r\n', '\t', '\u00a0', 'und', 'süße', 'Mia', 'ab', ' und ', ' Mia.', 'constructor'];
const text = () => { let s = ''; for (let k = r(14); k >= 0; k--) s += r(60) ? pick(bits) : pick(['😀', 'z', '\u200b']); return s; };
for (let i = 0; i < 14000; i++) {
  const odds = pick([20, 300, 1e6]), p = profile(odds), t = r(200) ? text() : junk();
  const o = r(4) ? { seed: pick(['a', 'Schule', 'ä😀', 7, '', i]), em: maybe(12 + f() * 60, 60), maxWidth: maybe(100 + f() * 500, 60), lineGap: maybe(1.1 + f(), 60), color: pick(['#112233', undefined, '#ABCDEF', '#ABCDEF', 'rot']) } : undefined;
  K.compare('generate', () => O.generate(p, t, o), () => H.generate(p, t, o), [p, t, o]);
  K.compare('validateProfile', () => O.validateProfile(p) === p, () => H.validateProfile(p) === p, p);
  const s = sample(12);
  K.compare('validateSample', () => O.validateSample(s) === s, () => H.validateSample(s) === s, s);
  const strokes = Array.from({ length: r(4) }, () => (r(60) ? { points: Array.from({ length: r(20) ? 1 + r(6) : 0 }, () => ({ x: maybe(f() * 610, 90), y: maybe(f() * 200, 30), p: maybe(f() * 1.2, 20) })) } : {}));
  const cap = [strokes, maybe(38 + f() * 140, 60), maybe(19 + f() * 82, 60)];
  K.compare('normalizeCapture', () => O.normalizeCapture(...cap), () => H.normalizeCapture(...cap), cap);
  if (i % 10 === 0) K.compare('coverage', () => O.coverage(p), () => H.coverage(p), p);
}
// Grenzen: Punkte je Probe, Punkte im Profil, Varianten, Ausgabemenge.
const dense = (n) => ({ strokes: [{ points: Array.from({ length: n }, (_, i) => ({ x: i / 2500, y: 0, p: 0.5 })) }], advance: 1 });
for (const n of [1, 4999, 5000, 5001]) for (const k of [1, 2, 8]) for (const t of ['a', 'a'.repeat(11), 'a b '.repeat(60)]) {
  const p = { version: 1, id: 'p', name: 'x', glyphs: { a: Array(k).fill(dense(n)), b: Array(3).fill(dense(1)) }, words: {} };
  K.compare('Grenzen', () => O.generate(p, t), () => H.generate(p, t), [n, k, t]);
}
const tiny = { version: 1, id: 'p', name: 'x', glyphs: { a: [dense(1)] }, words: {} };
for (const n of [3999, 4000, 4001, 5000, 5001]) K.compare('Strichzahl', () => O.generate(tiny, 'a'.repeat(n)), () => H.generate(tiny, 'a'.repeat(n)), n);
K.done('smart-ink-core');
