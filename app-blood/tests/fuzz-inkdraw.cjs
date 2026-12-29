const K = require('./fuzzkit.cjs'), { r, f, pick } = K;
const [O, H] = K.pair('inkdraw'), [P] = K.pair('pencil');
// Zeichnet Aufrufe und gesetzte Eigenschaften in Reihenfolge auf.
function recorder() {
  const log = [], state = { globalAlpha: 1 };
  const c = new Proxy({}, {
    get: (_, k) => (k in state ? state[k] : (...a) => { log.push([k, ...a.map((v) => (Array.isArray(v) ? v : Number(v)))]); }),
    set: (_, k, v) => { state[k] = v; log.push(['=' + String(k), v]); return true; },
  });
  return { c, log };
}
const coord = () => (r(25) ? (f() - 0.2) * 1500 : pick([undefined, null, NaN, -0, 0, 1e300, Infinity]));
const press = () => (r(8) ? f() * 1.2 : pick([undefined, null, NaN, 0, -1, 7, '0.4', Infinity]));
const points = (n, druck) => Array.from({ length: n }, () => (druck ? { x: coord(), y: coord(), p: press() } : { x: coord(), y: coord() }));
const stroke = () => {
  const s = { color: '#123', size: r(20) ? f() * 12 : pick([undefined, 0, -3, '4', NaN]), tool: pick(['pen', 'marker', undefined]), points: points(r(5) ? r(9) : r(60), r(3)) };
  if (!r(4)) s.alpha = f() * 1.4;
  if (!r(8)) s.closed = true;
  if (!r(8)) { s.fill = '#fed'; if (r(2)) s.fillAlpha = f(); }
  if (!r(8)) s.dash = pick([[], [5, 4]]);
  if (!r(6)) s.presmoothed = true;
  return s;
};
const draw = (M, s) => { const { c, log } = recorder(); M.drawStroke(c, s); return log; };
for (let i = 0; i < 24000; i++) {
  if (i % 3) globalThis.GrimoirePencil = P; else delete globalThis.GrimoirePencil;
  const s = stroke();
  K.compare('drawStroke', () => draw(O, s), () => draw(H, s), s);
}
// Laufende Striche: mehrere gleichzeitig (mehr als offene Handles), Wachsen, Schrumpfen, Groessenwechsel.
globalThis.GrimoirePencil = P;
for (let round = 0; round < 400; round++) {
  const live = Array.from({ length: 1 + r(7) }, () => ({ raw: [], a: O.liveStroke(), b: H.liveStroke(), size: 1 + f() * 9 }));
  for (let step = 0; step < 40; step++) {
    const l = pick(live);
    if (r(30)) l.raw.push(...points(r(5), true));
    else if (r(2)) {
      l.raw.length = r(l.raw.length + 1);
      // Die App legt beim Schrumpfen einen neuen liveStroke an (app.js previewStroke). Ohne das
      // behaelt das Original Restpunkte; nach verdraengtem Handle waere der Neuaufbau sauberer.
      if (live.length > 4) { l.a = O.liveStroke(); l.b = H.liveStroke(); }
    } else l.size = f() * 5;
    const a = l.a.update(l.raw), b = l.b.update(l.raw);
    K.check('liveStroke', a, b, l.raw);
    K.check('sourceCount', l.a.sourceCount(), l.b.sourceCount());
    const s = { color: '#000', size: l.size, tool: 'pen', presmoothed: true };
    if (r(3)) K.compare('live zeichnen', () => draw(O, { ...s, points: a }), () => draw(H, { ...s, points: b }), l.raw);
  }
}
K.done('inkdraw');
