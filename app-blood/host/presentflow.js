/* Federwerk – Präsentations-Logik. Huelle um Blood (src/flow.blood), Schnittstelle wie js/presentflow.js. */
(function () {
  'use strict';
  const B = typeof module !== 'undefined' && module.exports ? require('./bridge.js') : globalThis.FederBlood;

  /* Muss in Controller (js/present.js) und Empfänger (js/present-view.js) identisch sein. */
  const CHANNEL = 'federwerk-present', RECEIVER_PAGE = 'present.html';
  const DEFAULT_DIMS = { w: 1000, h: 1414 }, MIN_DIM = 200, MAX_DIM = 2400;
  const call = (op, values) => new Float64Array(B.callBytes(op, new Uint8Array(Float64Array.from(values, Number).buffer)).buffer);

  function clamp(v, lo, hi) {
    if (!(hi >= lo)) return lo;
    return v < lo ? lo : (v > hi ? hi : v);
  }
  /* Maße aus der Leitung; null bei Müll. */
  function safeDims(d) {
    if (!d || typeof d !== 'object') return null;
    const r = call(244, [d.w, d.h]);
    return r.length ? { w: r[0], h: r[1] } : null;
  }
  /* Seite ganz in den Sichtbereich einpassen (beide Achsen), nie kleiner als 1. */
  function fitPage(dims, viewW, viewH, pad) {
    const d = dims && typeof dims === 'object' ? dims : {};
    const r = call(245, [d.w, d.h, viewW, viewH, pad]);
    return { w: r[0], h: r[1] };
  }
  /* Nächste/vorige Folie, null am Rand (kein Rundlauf). */
  function stepIndex(i, dir, count) {
    const v = call(243, [i, dir, count, 0])[0];
    return Number.isNaN(v) ? null : v;
  }

  /* Folienliste ab der gerade gelesenen Seite; `from` außerhalb → 0. */
  function planSlides(pages, from) {
    const src = (pages && typeof pages.length === 'number') ? pages : [];
    let start = Math.floor(Number(from));
    if (!(start >= 0) || start >= src.length) start = 0;
    const ids = [];
    for (let i = 0; i < src.length; i++) ids.push(src[i] && src[i].id != null ? String(src[i].id) : '');
    return { ids, start, count: ids.length };
  }
  /* Presentation API zuerst (Bildschirmdialog des Browsers), sonst zweites Fenster. */
  function detectTransport(env) {
    const e = env || {}, secure = !!e.secure;
    const canPresent = secure && !!e.presentationRequest;
    const canWindow = secure && !!e.broadcastChannel && !!e.windowOpen;
    return { canLoop: canPresent || canWindow, mode: canPresent ? 'presentation' : (canWindow ? 'window' : 'none') };
  }

  const api = { CHANNEL, RECEIVER_PAGE, DEFAULT_DIMS, MIN_DIM, MAX_DIM, clamp, safeDims, fitPage, stepIndex, planSlides, detectTransport };
  if (typeof window !== 'undefined') window.FederwerkPresentFlow = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
