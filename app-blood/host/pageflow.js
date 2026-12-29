/* Federwerk – Page-Flow. Huelle um Blood (src/flow.blood), Schnittstelle wie js/pageflow.js.
 * Hier werden nur Zahlen gepackt; Layout, aktive Seite und Mount-Fenster rechnet Blood. */
(function () {
  'use strict';
  const B = typeof module !== 'undefined' && module.exports ? require('./bridge.js') : globalThis.FederBlood;

  const DEFAULT_GAP = 18, DEFAULT_LEAD = 12, DEFAULT_OVERSCAN = 600;
  const call = (op, values) => new Float64Array(B.callBytes(op, new Uint8Array(Float64Array.from(values, Number).buffer)).buffer);
  const listOf = (heights) => (heights && typeof heights.length === 'number' ? Array.from(heights) : []);

  function clamp(v, lo, hi) {
    if (!(hi >= lo)) return lo;
    return v < lo ? lo : (v > hi ? hi : v);
  }

  /* { count, gap, tops, height, heights }; kaputte Hoehen werden 1. */
  function buildLayout(heights, gap) {
    const hs = listOf(heights), n = hs.length;
    const out = call(240, [gap, ...hs]);
    return { count: n, gap: out[0], tops: Array.from(out.subarray(2, 2 + n)), heights: Array.from(out.subarray(2 + n)), height: out[1] };
  }
  const normalizeHeights = (heights) => buildLayout(heights, 0).heights;

  const clampScroll = (scrollTop, layout, viewH) => call(241, [scrollTop, layout ? layout.height : 0, viewH])[0];
  const maxScrollOf = (layout, viewH) => clampScroll(Number.MAX_VALUE, layout, viewH);

  function pages(kind, l, scrollTop, viewH, extra) {
    const n = l ? l.count : 0, b = new Float64Array(5 + (n || 0) * 2);
    b[0] = kind; b[1] = scrollTop; b[2] = viewH; b[3] = extra; b[4] = l ? l.height : 0;
    for (let i = 0; i < n; i++) { b[5 + i * 2] = l.tops[i]; b[6 + i * 2] = l.heights[i]; }
    return new Float64Array(B.callBytes(242, new Uint8Array(b.buffer)).buffer);
  }
  /* Oberste sichtbare Seite an der Fokuslinie; ganz unten die letzte, -1 bei leerem Stack. */
  const pageFromScroll = (layout, scrollTop, viewH, lead) => pages(0, layout, scrollTop, viewH, lead)[0];
  /* Sichtbarer Slot-Bereich inkl. Overscan. */
  function windowRange(layout, scrollTop, viewH, overscan) {
    const r = pages(1, layout, scrollTop, viewH, overscan);
    return { start: r[0], end: r[1] };
  }

  /* Scroll-Offset, damit Seite `index` an der Fokuslinie landet; 0 ausserhalb. */
  function offsetForPage(layout, index, viewH, lead) {
    if (!layout || !layout.count) return 0;
    const i = Math.floor(Number(index));
    if (!(i >= 0) || i >= layout.count) return clampScroll(0, layout, viewH);
    const ld = Number(lead);
    return clampScroll(layout.tops[i] - (isFinite(ld) && ld >= 0 ? ld : DEFAULT_LEAD), layout, viewH);
  }

  /* Nachbar-Index ohne Wrap (Kanten liefern null) – Tastatur-Blättern. */
  function neighborIndex(pos, dir, total) {
    const v = call(243, [pos, dir, total, 1])[0];
    return Number.isNaN(v) ? null : v;
  }

  const api = {
    DEFAULT_GAP, DEFAULT_LEAD, DEFAULT_OVERSCAN, clamp, normalizeHeights, buildLayout, maxScrollOf, clampScroll,
    pageFromScroll, windowRange, offsetForPage, neighborIndex,
  };
  if (typeof window !== 'undefined') window.GrimoirePageFlow = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
