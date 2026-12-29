const K = require('./fuzzkit.cjs'), { r, f, pick } = K;
const [O, H] = K.pair('erase');
const at = (s) => (r(40) ? Math.round(f() * s * 4) / 4 : pick([NaN, undefined, null, Infinity, -Infinity, -0]));
const point = () => ({ x: at(60), y: at(60), t: r(500) });
let id = 0;
const stroke = () => {
  const s = { id: ++id, tool: pick(['pen', 'marker', undefined]), size: r(9) ? f() * 6 : pick([undefined, null, 0, -4, NaN]), points: Array.from({ length: r(8) }, point) };
  if (!r(6)) s.highlighter = true;
  if (!r(6)) { s.closed = true; s.fill = '#fff'; }
  if (!r(40)) s.points = undefined;
  return s;
};
// Ergebnis mit Identitaet: welches Objekt, nicht nur welcher Inhalt.
const mark = (list, all) => list.map((s) => [all.indexOf(s), s]);
for (let i = 0; i < 3000; i++) {
  const strokes = Array.from({ length: r(12) }, stroke);
  for (let k = 0; k < 6; k++) {
    const pt = r(60) ? { x: f() * 60, y: f() * 60 } : point(), radius = pick([undefined, null, 5, 0, 12]);
    const opts = pick([undefined, {}, { mode: pick(['precision', 'standard', 'stroke', 'foo']), highlighterOnly: !r(3) }]);
    K.compare('filter', () => { const o = O.filterStrokesForErase(strokes, pt, radius, opts); return [mark(o.kept, strokes), mark(o.removed, strokes)]; },
      () => { const o = H.filterStrokesForErase(strokes, pt, radius, opts); return [mark(o.kept, strokes), mark(o.removed, strokes)]; }, [strokes, pt, radius, opts]);
    const trail = Array.from({ length: r(9) }, point);
    K.compare('opfer', () => mark(O.collectScribbleVictims(strokes, trail, radius, opts), strokes), () => mark(H.collectScribbleVictims(strokes, trail, radius, opts), strokes), [strokes, trail, radius, opts]);
    const s = pick(strokes);
    K.compare('dist', () => O.distToStroke(pt, s, radius), () => H.distToStroke(pt, s, radius), [pt, s, radius]);
    // Aenderungen am Bestand: wachsen, verschieben (gleiche Laenge -> altes Rechteck, wie im Original), tauschen.
    if (s && s.points && r(2)) s.points.push(point());
    else if (s && s.points && s.points[0] && r(2)) s.points[0].x += 7;
    else if (r(2)) strokes.push(stroke()); else strokes.splice(r(strokes.length + 1), 1);
  }
}
for (let i = 0; i < 20000; i++) {
  let t = 0;
  const trail = Array.from({ length: r(14) }, () => ({ x: r(30) ? r(pick([40, 90])) : at(9), y: r(pick([40, 90])), t: t += r(90) }));
  K.compare('scribble', () => O.isScribbleGesture(trail), () => H.isScribbleGesture(trail), trail);
  const tap = [pick([1, 2, 3, 4, '2', null, undefined]), pick([0, 150, 299, 300, 500, undefined, NaN]), pick([0, 11, 12, 50, undefined])];
  K.compare('tap', () => O.gestureActionForTap(...tap), () => H.gestureActionForTap(...tap), tap);
}
K.done('erase');
