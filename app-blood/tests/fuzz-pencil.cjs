const K = require('./fuzzkit.cjs'), { r, f, pick, junk } = K;
const [O, H] = K.pair('pencil');
const val = () => (r(12) ? f() * 1000 : pick([undefined, null, NaN, -0, Infinity, 1e300, 5e-324]));
const pt = () => (r(40) ? { x: val(), y: val(), p: r(5) ? f() * 1.1 : pick([0, NaN, undefined, 3, '1']) } : pick([null, undefined, {}]));
for (let i = 0; i < 12000; i++) {
  const pts = r(200) ? Array.from({ length: r(9) }, pt) : null;
  K.compare('chaikin', () => O.chaikinSmooth(pts), () => H.chaikinSmooth(pts), pts);
}
for (let i = 0; i < 1500; i++) {
  const opts = r(3) ? { minDistance: f() * 2, minCutoff: f() * 3, beta: f() / 10, dcutoff: f() * 3 } : pick([undefined, {}, { minDistance: 0, beta: null }, { minCutoff: 0, dcutoff: NaN }]);
  const a = O.createStabilizer(opts), b = H.createStabilizer(opts);
  let t = r(1000), x = 500, y = 500;
  for (let k = 0; k < 25; k++) {
    t += r(20); x += (f() - 0.5) * 20; y += (f() - 0.5) * 20;
    const q = r(30) ? { x, y, p: f() } : pt(), at = r(60) ? t : pick([undefined, null, NaN, -5]);
    K.compare('stabilizer', () => a.push(q, at), () => b.push(q, at), [opts, q, at]);
  }
}
const bits = ['#', 'a', 'F', '0', '9', 'g', 'rgb(', 'rgba(', ')', ',', ' ', '255', '12', '1000', '.5', '\u00a0', 'ä', '😀', '\n', '-1', '\ud800', '"', '\\', '#aabbcc', '#ABC', 'rgb(1, 2,3)', 'rgba(300,0,7 , 0.5 )'];
const text = () => { let s = ''; for (let k = r(9); k >= 0; k--) s += pick(bits); return s; };
for (let i = 0; i < 12000; i++) {
  const s = r(50) ? { fontSize: r(2) ? f() * 120 : pick([junk(), '24', 8.5, -0.5]), color: r(6) ? text() : junk(), align: r(3) ? pick(['center', ' Middle', 'RIGHT\n', 'end', 'left', 'justify', 'Right\u00a0']) : pick([junk(), text()]) } : junk();
  K.compare('sanitizeTextStyle', () => O.sanitizeTextStyle(s), () => H.sanitizeTextStyle(s), s);
}
const ev = () => ({ pointerType: pick(['pen', 'touch', 'mouse', 'PEN', undefined, '']), button: pick([0, 1, 2, undefined]), buttons: pick([0, 1, 2, 3, undefined]) });
for (let i = 0; i < 2000; i++) {
  const e = ev(), p = pick([null, {}, { fingerDraw: true }]), q = junk();
  K.compare('shouldInk', () => O.shouldInkForPointer(e, p), () => H.shouldInkForPointer(e, p), [e, p]);
  K.compare('pressure', () => [O.normalizePressure(q), O.normalizePoint({ x: q, y: 1, p: q })], () => [H.normalizePressure(q), H.normalizePoint({ x: q, y: 1, p: q })], q);
}
K.done('pencil');
