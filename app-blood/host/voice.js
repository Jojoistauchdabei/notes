/* Huelle um Blood (src/voice.blood). Schnittstelle und Datenmodell wie js/voice.js.
 * Hier bleiben Seiten- und Strichobjekte (Identitaet, Marken) und ihre Typpruefung;
 * Reihenfolge, Fenster, Malplan, Transkript, Pegel, Treffer und Anzeige rechnet Blood. */
(function () {
  'use strict';
  const B = typeof module !== 'undefined' && module.exports ? require('./bridge.js') : globalThis.FederBlood;

  const VERSION = 1, FIELD_ID = 'rec', FIELD_T = 'recT', PEAK_BARS = 96;
  const DEFAULT_OPTS = { min: 120, max: 900, tail: 600 };
  const num = (v) => (typeof v === 'number' && isFinite(v) ? v : 0);
  const f64 = (op, a) => {
    const v = a instanceof Float64Array ? a : Float64Array.from(a);
    return new Float64Array(B.callBytes(op, new Uint8Array(v.buffer, v.byteOffset, v.byteLength)).buffer);
  };
  const wellFormed = (s) => (s.isWellFormed && !s.isWellFormed() ? s.toWellFormed() : s);

  /* ---------- Take ---------- */
  function makeTake(opts) {
    const o = opts || {};
    return {
      v: VERSION,
      id: o.id || ('t' + num(o.now || Date.now()).toString(36) + Math.random().toString(36).slice(2, 8)),
      src: null, mime: o.mime || '', dur: 0, startedAt: num(o.now || Date.now()),
      stt: null, lang: o.lang || '', segments: [], peak: [], marks: 0,
    };
  }
  const isTake = (a) => !!a && typeof a === 'object' && typeof a.id === 'string' && a.id.length > 0;
  const takeOf = (page) => (page && isTake(page.audio) ? page.audio : null);
  function hasAudio(page) { const t = takeOf(page); return !!(t && t.src); }

  /* ---------- Marken am Stroke ---------- */
  function recTOf(stroke, takeId) {
    if (!stroke) return null;
    if (takeId && stroke[FIELD_ID] !== takeId) return null;
    const t = stroke[FIELD_T];
    return typeof t === 'number' && isFinite(t) ? t : null;
  }
  function stamp(stroke, takeId, recT) {
    if (!stroke) return stroke;
    if (typeof takeId === 'string' && takeId) stroke[FIELD_ID] = takeId;
    if (typeof recT === 'number' && isFinite(recT)) stroke[FIELD_T] = Math.max(0, Math.round(recT));
    return stroke;
  }
  function unstamp(stroke) {
    if (!stroke) return stroke;
    try { delete stroke[FIELD_ID]; delete stroke[FIELD_T]; } catch { /* eingefroren */ }
    return stroke;
  }
  function unstampTake(page, takeId) {
    let n = 0;
    if (!page || !Array.isArray(page.strokes)) return 0;
    for (const s of page.strokes) if (s && takeId && s[FIELD_ID] === takeId) { unstamp(s); n++; }
    return n;
  }

  /* ---------- Zeitleiste ---------- */
  function timeline(page) {
    const take = takeOf(page), id = take ? take.id : null;
    const strokes = page && Array.isArray(page.strokes) ? page.strokes : [];
    const base = [], times = new Float64Array(strokes.length);
    strokes.forEach((s, i) => {
      const t = recTOf(s, id);
      if (t == null) base.push(s);
      times[i] = t == null ? NaN : t;
    });
    const marks = base.length === strokes.length ? [] : Array.from(f64(700, times), (i) => ({ i, recT: times[i], stroke: strokes[i] }));
    return { take, marks, base, duration: durationOf(page, marks.length ? marks[marks.length - 1].recT : 0) };
  }
  function durationOf(page, lastMark) {
    const take = takeOf(page);
    const seg = take && Array.isArray(take.segments) ? take.segments[take.segments.length - 1] : null;
    return f64(701, [take ? num(take.dur) : 0, num(lastMark), seg ? num(seg.to) : 0])[0];
  }
  const recT = (m) => (m ? m.recT : NaN);
  function grow(marks, i, t, opts) {
    const o = opts || DEFAULT_OPTS, a = [t, o.min, o.max, o.tail, recT(marks[i])];
    if (marks[i + 1]) a.push(marks[i + 1].recT);
    return f64(702, a);
  }
  const windowFor = (marks, i, opts) => (marks[i] ? grow(marks, i, 0, opts)[0] : (opts || DEFAULT_OPTS).max);
  const fracAt = (marks, i, t, opts) => (marks[i] ? grow(marks, i, t, opts)[1] : 1);
  function countUpTo(marks, t) {
    const a = new Float64Array(marks.length + 1);
    a[0] = t;
    for (let i = 0; i < marks.length; i++) a[i + 1] = marks[i].recT;
    return f64(704, a)[0];
  }
  function sliceStroke(stroke, frac) {
    const pts = stroke && Array.isArray(stroke.points) ? stroke.points : [];
    if (frac >= 1 || pts.length < 2) return stroke;
    return Object.assign({}, stroke, { points: pts.slice(0, f64(705, [frac, pts.length])[0]) });
  }
  function renderPlan(tl, t, opts) {
    const marks = (tl && tl.marks) || [], o = opts || DEFAULT_OPTS;
    const out = { base: (tl && tl.base) || [], done: [], partial: null, frac: 0, partialIndex: -1 };
    if (!marks.length) return out;
    const a = new Float64Array(marks.length + 4);
    a[0] = t; a[1] = o.min; a[2] = o.max; a[3] = o.tail;
    for (let i = 0; i < marks.length; i++) a[i + 4] = marks[i].recT;
    const [done, partial, frac] = f64(703, a);
    for (let i = 0; i < done; i++) out.done.push(marks[i].stroke);
    if (partial >= 0) { out.partial = sliceStroke(marks[partial].stroke, frac); out.frac = frac; out.partialIndex = partial; }
    return out;
  }
  function paintOrder(tl) {
    const out = ((tl && tl.base) || []).slice();
    for (const m of (tl && tl.marks) || []) out.push(m.stroke);
    return out;
  }

  /* ---------- Transkript ---------- */
  function segmentAt(segments, t) {
    if (!Array.isArray(segments) || !segments.length) return { index: -1, seg: null };
    const a = new Float64Array(segments.length + 1);
    a[0] = t;
    for (let i = 0; i < segments.length; i++) a[i + 1] = segments[i] ? num(segments[i].from) : 0;
    const index = f64(713, a)[0] - 1;
    return { index, seg: index < 0 ? null : segments[index] };
  }
  function normalizeSegments(list, dur) {
    const src = (Array.isArray(list) ? list : []).filter((s) => s && typeof s.text === 'string');
    if (!src.length) return [];
    const texts = src.map((s) => new TextEncoder().encode(s.text));
    const head = new Float64Array(2 + src.length * 3);
    head[0] = dur; head[1] = src.length;
    let size = head.byteLength;
    src.forEach((s, i) => { head.set([num(s.from), num(s.to), texts[i].length], 2 + i * 3); size += texts[i].length; });
    const all = new Uint8Array(size);
    all.set(new Uint8Array(head.buffer));
    size = head.byteLength;
    for (const t of texts) { all.set(t, size); size += t.length; }
    const r = new Float64Array(B.callBytes(706, all).buffer), out = [];
    for (let i = 0; i < r.length; i += 3) {
      const s = src[r[i]];
      out.push({ from: r[i + 1], to: r[i + 2], text: s.text.trim(), conf: typeof s.conf === 'number' ? s.conf : undefined });
    }
    return out;
  }
  function transcriptText(segments, sep) {
    if (!Array.isArray(segments)) return '';
    return B.callText(707, JSON.stringify([sep || '\n\n'].concat(segments.map((s) => String((s && s.text) || ''))).map((s) => wellFormed(String(s)))));
  }

  /* ---------- Pegel, Treffer, Anzeige ---------- */
  function peakFrom(samples, n) {
    const src = Array.isArray(samples) ? samples : [];
    const a = new Float64Array(src.length + 1);
    a[0] = Math.max(1, Math.round(n || PEAK_BARS));
    for (let i = 0; i < src.length; i++) a[i + 1] = num(src[i]);
    return Array.from(f64(708, a));
  }
  // Umriss-Eingabe ab Stelle `at`: Dicke, Punktzahl, Punkte. Liefert die Stelle dahinter.
  const pointsOf = (s) => (s && Array.isArray(s.points) ? s.points : []);
  function outline(stroke, a, at) {
    const head = at;
    at += 2;
    for (const p of pointsOf(stroke)) if (p) { a[at++] = num(p.x); a[at++] = num(p.y); }
    a[head] = stroke ? num(stroke.size) : 0;
    a[head + 1] = (at - head) / 2 - 1;
    return at;
  }
  function bboxOf(stroke) {
    const a = new Float64Array(2 + pointsOf(stroke).length * 2), end = outline(stroke, a, 0);
    if (!a[1]) return null;
    const [x, y, w, h] = f64(709, a.subarray(0, end));
    return { x, y, w, h };
  }
  function hitStroke(strokes, x, y, pad) {
    if (!Array.isArray(strokes)) return -1;
    let size = 3;
    for (const s of strokes) size += 2 + pointsOf(s).length * 2;
    const a = new Float64Array(size);
    a[0] = x; a[1] = y; a[2] = num(pad);
    let at = 3;
    for (const s of strokes) at = outline(s, a, at);
    return f64(710, a.subarray(0, at))[0];
  }
  const show = (op, n) => B.callText(op, new Uint8Array(Float64Array.of(num(n)).buffer));
  const fmtTime = (ms) => show(711, ms);
  const fmtBytes = (n) => show(712, n);

  const api = {
    VERSION, FIELD_ID, FIELD_T, PEAK_BARS, DEFAULT_OPTS, makeTake, isTake, takeOf, hasAudio, recTOf, stamp, unstamp,
    unstampTake, timeline, durationOf, windowFor, countUpTo, fracAt, sliceStroke, renderPlan, paintOrder, segmentAt,
    normalizeSegments, transcriptText, peakFrom, bboxOf, hitStroke, fmtTime, fmtBytes,
  };
  if (typeof window !== 'undefined') window.FederwerkVoice = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
