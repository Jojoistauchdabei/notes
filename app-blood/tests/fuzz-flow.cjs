const K = require('./fuzzkit.cjs'), { r, f, pick, junk } = K;
const [O, H] = K.pair('pageflow'), [PO, PH] = K.pair('presentflow');
const any = (v, odds = 25) => (r(odds) ? v : junk());
for (let i = 0; i < 12000; i++) {
  const hs = r(60) ? Array.from({ length: r(14) }, () => any(pick([100, 1414, f() * 900]))) : pick([null, undefined, {}, 'abc', 5]);
  const gap = any(pick([0, 18, 20.5, -3]), 8);
  K.compare('buildLayout', () => O.buildLayout(hs, gap), () => H.buildLayout(hs, gap), [hs, gap]);
  K.compare('normalizeHeights', () => O.normalizeHeights(hs), () => H.normalizeHeights(hs), hs);
  const l = r(40) ? O.buildLayout(hs, gap) : pick([null, undefined]);
  const top = any(pick([f() * 9000, (l && l.height) || 0, 0, -20])), view = any(pick([f() * 1500, 100, 0])), x = any(pick([12, 0, 600, f() * 900, -4]), 8);
  for (const [name, args] of [['maxScrollOf', [l, view]], ['clampScroll', [top, l, view]], ['pageFromScroll', [l, top, view, x]], ['windowRange', [l, top, view, x]],
    ['offsetForPage', [l, any(r(16) - 1 + pick([0, 0.5]), 9), view, x]], ['neighborIndex', [any(r(14) - 2, 9), any(pick([-1, 0, 1, 2.5]), 9), any(r(12), 9)]], ['clamp', [f(), f(), f()]]])
    K.compare(name, () => O[name](...args), () => H[name](...args), args);
  const d = any({ w: any(pick([1000, 199.5, 199.4, 2400.4, 2400.5, f() * 2600])), h: any(pick([1414, f() * 2600])) }, 15);
  for (const [name, args] of [['safeDims', [d]], ['fitPage', [d, any(f() * 2000), any(f() * 1500), any(pick([0, 24, 900, -5]), 9)]], ['stepIndex', [any(r(9) - 1.5, 9), any(pick([-1, 0, 1]), 9), any(r(8), 9)]],
    ['planSlides', [any(Array.from({ length: r(5) }, () => pick([{ id: 'a' }, { id: 0 }, {}, null])), 9), any(r(7) - 1, 9)]], ['detectTransport', [pick([null, { secure: true, presentationRequest: r(2), broadcastChannel: r(2), windowOpen: r(2) }, { secure: false, presentationRequest: true }])]]])
    K.compare(name, () => PO[name](...args), () => PH[name](...args), args);
}
K.done('pageflow + presentflow');
