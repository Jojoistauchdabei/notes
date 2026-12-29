/* Federwerk – Highlighter & Radierer. Huelle um Blood (src/erase.blood), Schnittstelle wie js/erase.js.
 * Rechtecke und Treffertests rechnet Blood. Hier bleiben Objektidentitaet (welcher Strich
 * behalten wird), der Rechteck-Cache je Strich-Objekt und localStorage. */
(function () {
  'use strict';
  const B = typeof module !== 'undefined' && module.exports ? require('./bridge.js') : globalThis.FederBlood;

  const ERASER_LS_KEY = 'grimoireEraserMode';
  const ERASER_RADII = { precision: 6, standard: 12, stroke: 14 };

  let buf = new Float64Array(1024);
  function room(n) { if (buf.length < n) { const more = new Float64Array(n * 2); more.set(buf); buf = more; } return buf; }
  const bytes = (a, n) => new Uint8Array(a.buffer, 0, n * 8);
  const floats = (op, n) => new Float64Array(B.callBytes(op, bytes(buf, n)).buffer);
  function packPoints(pts, at) {
    const b = room(at + pts.length * 2);
    for (let i = 0; i < pts.length; i++) { const q = pts[i]; b[at++] = q.x; b[at++] = q.y; }
    return at;
  }

  const isMarkerStroke = (s) => !!s && (s.tool === 'marker' || s.highlighter === true);
  const half = (s) => (s.size || 0) / 2;

  /* ---------- Rechtecke ----------
   * boxCache: je Strich-Objekt (nie am Strich selbst, das liefe in die Persistenz), gueltig
   * solange die Punktzahl stimmt. pageCache: dieselben Rechtecke dicht gepackt je Strichliste,
   * damit ein pointermove ueber freie Stellen nur einen Puffer vergleicht. */
  const boxCache = new WeakMap(), pageCache = new WeakMap();
  const pointCount = (s) => { const p = s && s.points; return Array.isArray(p) ? p.length : 0; };

  function boxesFor(strokes, ns) {
    let missing = [], at = 0;
    const flush = () => {
      if (!missing.length) return;
      const out = floats(210, at);
      missing.forEach((s, i) => boxCache.set(s, { n: pointCount(s), box: out.subarray(i * 4, i * 4 + 4) }));
      missing = []; at = 0;
    };
    for (let i = 0; i < strokes.length; i++) {
      const s = strokes[i], n = ns[i];
      if (!n) continue;
      const hit = boxCache.get(s);
      if (hit && hit.n === n) continue;
      room(at + 1)[at] = n;
      at = packPoints(s.points, at + 1);
      missing.push(s);
      if (at > 4096) flush(); // kleine Portionen: bleibt im Cache, WASM-Speicher waechst nicht
    }
    flush();
  }

  // Zeilen [x0,y0,x1,y1,halbe Breite] ab Index 5; davor das Suchrechteck. Ausgenommene
  // Striche (kein Marker, leer) zaehlen 0 Punkte und bekommen auch kein Rechteck.
  function pageOf(strokes, highlighterOnly) {
    const count = (s) => (highlighterOnly && !isMarkerStroke(s) ? 0 : pointCount(s));
    let page = pageCache.get(strokes);
    let ok = !!page && page.refs.length === strokes.length;
    for (let i = 0; ok && i < strokes.length; i++) ok = page.refs[i] === strokes[i] && page.ns[i] === count(strokes[i]);
    if (ok) return page;
    page = { refs: strokes.slice(), ns: strokes.map(count), rows: new Float64Array((strokes.length + 1) * 5) };
    boxesFor(strokes, page.ns);
    strokes.forEach((s, i) => { if (page.ns[i]) page.rows.set(boxCache.get(s).box, (i + 1) * 5); });
    pageCache.set(strokes, page);
    return page;
  }

  // Indizes der Striche, deren Rechteck in Reichweite liegt.
  function candidates(strokes, x0, y0, x1, y1, radius, highlighterOnly) {
    const page = pageOf(strokes, highlighterOnly), rows = page.rows;
    rows[0] = x0; rows[1] = y0; rows[2] = x1; rows[3] = y1; rows[4] = radius;
    for (let i = 0; i < strokes.length; i++) rows[i * 5 + 9] = page.ns[i] ? half(strokes[i]) : NaN;
    return new Uint32Array(B.callBytes(211, bytes(rows, rows.length)).buffer);
  }

  function hitTest(pt, precise, list, radius) {
    let at = 3;
    room(3); buf[0] = pt.x; buf[1] = pt.y; buf[2] = precise ? 1 : 0;
    for (const s of list) {
      room(at + 2); buf[at] = radius + half(s); buf[at + 1] = s.points.length;
      at = packPoints(s.points, at + 2);
    }
    return floats(212, at);
  }

  function distToStroke(pt, s, radius) {
    if (!pointCount(s)) return false;
    const r = radius || 0;
    return candidates([s], pt.x, pt.y, pt.x, pt.y, r, false).length > 0 && hitTest(pt, false, [s], r)[0] === 1;
  }

  function effectiveRadius(mode, fallbackRadius) {
    if (mode && Object.prototype.hasOwnProperty.call(ERASER_RADII, mode)) return ERASER_RADII[mode];
    return fallbackRadius == null ? ERASER_RADII.standard : fallbackRadius;
  }

  /* { kept, removed }: 'precision' entfernt nur getroffene Punkte und behaelt die Reststuecke
   * als Kopien, alle anderen Modi loeschen den ganzen Strich bei Beruehrung. */
  function filterStrokesForErase(strokes, pt, radius, opts) {
    opts = opts || {};
    const list = strokes || [], precise = (opts.mode || 'standard') === 'precision';
    const r = effectiveRadius(opts.mode || 'standard', radius) || 0;
    const kept = [], removed = [];
    if (!list.length) return { kept, removed };
    const near = candidates(list, pt.x, pt.y, pt.x, pt.y, r, !!opts.highlighterOnly);
    if (!near.length) return { kept: list.slice(), removed };
    const out = hitTest(pt, precise, Array.from(near, (i) => list[i]), r);
    let next = 0, at = 0;
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      if (near[next] !== i) { kept.push(s); continue; }
      next++;
      const hit = out[at++] === 1;
      if (!precise) { (hit ? removed : kept).push(s); continue; }
      const runs = out[at++], first = at;
      at += runs * 2;
      if (!hit) { kept.push(s); continue; }
      if (!runs) { removed.push(s); continue; }
      for (let k = first; k < at; k += 2)
        kept.push(Object.assign({}, s, { points: s.points.slice(out[k], out[k + 1]), closed: false, fill: null }));
    }
    return { kept, removed };
  }

  /* Scribble-Erkennung über Trail [{x,y,t}]. */
  function isScribbleGesture(trail) {
    if (!Array.isArray(trail) || trail.length < 4) return false;
    const b = room(trail.length * 3);
    let at = 0;
    for (const p of trail) { b[at++] = p.x; b[at++] = p.y; b[at++] = p.t; }
    return B.callBytes(214, bytes(b, at))[0] === 1;
  }

  /* Alle Strokes, die der Trail berührt (ganz), unter Beachtung von highlighterOnly. */
  function collectScribbleVictims(strokes, trail, radius, opts) {
    opts = opts || {};
    const list = strokes || [], r = effectiveRadius(opts.mode || 'stroke', radius) || 0;
    if (!list.length || !trail || !trail.length) return [];
    room(1)[0] = trail.length;
    const tb = floats(210, packPoints(trail, 1));
    const near = candidates(list, tb[0], tb[1], tb[2], tb[3], r, !!opts.highlighterOnly);
    if (!near.length) return [];
    const page = pageOf(list, !!opts.highlighterOnly);
    room(1)[0] = trail.length;
    let at = packPoints(trail, 1);
    for (const i of near) {
      const s = list[i];
      room(at + 6)[at] = r + half(s);
      buf.set(page.rows.subarray(i * 5 + 5, i * 5 + 9), at + 1);
      buf[at + 5] = s.points.length;
      at = packPoints(s.points, at + 6);
    }
    const hits = B.callBytes(213, bytes(buf, at));
    return Array.from(near).filter((_, k) => hits[k] === 1).map((i) => list[i]);
  }

  /* Zwei-Finger-Tap = undo, Drei-Finger-Tap = redo, sonst null (Pinch-Zoom). */
  function gestureActionForTap(touchCount, durationMs, moveDistPx) {
    const b = room(3);
    b[0] = typeof touchCount === 'number' ? touchCount : NaN; b[1] = durationMs; b[2] = moveDistPx;
    return [null, null, 'undo', 'redo'][B.callBytes(215, bytes(b, 3))[0]];
  }

  const defaultEraserSettings = () => ({ highlighterOnly: false, mode: 'standard' });
  const cleanEraserSettings = (s) => ({
    highlighterOnly: !!(s && s.highlighterOnly),
    mode: (s && (s.mode === 'precision' || s.mode === 'stroke')) ? s.mode : 'standard',
  });
  function loadEraserSettings(storage) {
    try { return cleanEraserSettings(JSON.parse(storage.getItem(ERASER_LS_KEY))); }
    catch { return defaultEraserSettings(); }
  }
  function saveEraserSettings(settings, storage) {
    const clean = cleanEraserSettings(settings);
    try { storage.setItem(ERASER_LS_KEY, JSON.stringify(clean)); } catch { /* ignore */ }
    return clean;
  }

  const api = {
    isMarkerStroke, distToStroke, effectiveRadius, filterStrokesForErase, isScribbleGesture,
    collectScribbleVictims, gestureActionForTap, defaultEraserSettings, loadEraserSettings, saveEraserSettings,
  };
  if (typeof window !== 'undefined') window.GrimoireErase = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
