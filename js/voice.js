/* Federwerk Voice – Zeitachse zwischen Sprachaufnahme und Strichen (SPEC-39).
 *
 * Reiner Logik-Kern: kein DOM, kein Audio, keine Browser-API. Alles hier ist
 * mit `node --test` ohne Browser pruefbar (tests/voice.test.js); die Aufnahme
 * (js/voice-rec.js) und die Replay-Oberflaeche (js/voice-view.js) bauen nur
 * darauf auf. Die Uhr kommt immer als Parameter herein – wie
 * `GrimoireLaser.prune(trail, now, fadeMs)`.
 *
 * Datenmodell (dokumentiert in FEDERWERK_FORMAT.md):
 *   page.audio = { v, id, src, mime, dur, startedAt, stt, lang, segments[], peak[] }
 *     - src:  'blob:<id>' (Store) oder dataURL im JSON-Export
 *     - dur:  gemessene Aufnahmedauer in ms
 *     - peak: ~96 Balken 0..1 fuer die Zeitleiste im Replay
 *     - segments: [{ from, to, text, conf? }], from/to in ms seit Aufnahme
 *   stroke.rec  = page.audio.id  -> zu welcher Aufnahme der Strich gehoert
 *   stroke.recT = <ms>            -> sein Offset in dieser Aufnahme
 *   stroke.updT = <ms-Epoch>      -> erfasst, falls die Aufnahme keine ID hat
 *
 * Ein Take (eine Aufnahme) pro Seite: `page.audio` ist genau ein Objekt, und
 * ein Strich gehoert genau einer Aufnahme. Striche mit fremdem oder fehlendem
 * `rec` sind "Basis" – sie werden im Replay sofort gezeigt, ohne Animation.
 * Eine zweite Aufnahme ersetzt die erste (`unstampTake` raeumt die Marken der
 * alten auf), damit `recT` nie auf zwei widersprechende Audios zeigt.
 *
 * Kein Build, plain <script> (global `FederwerkVoice`) + Node-Export fuer Tests.
 */
(function () {
  'use strict';

  var VERSION = 1;        // Version des Aufnahme-Objekts
  var FIELD_ID = 'rec';   // Feld am Stroke: ID des Takes
  var FIELD_T = 'recT';   // Feld am Stroke: Offset in ms
  var PEAK_BARS = 96;     // Balken in der Zeitleiste
  var DEFAULT_OPTS = { min: 120, max: 900, tail: 600 };

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function num(v) { return typeof v === 'number' && isFinite(v) ? v : 0; }

  /* ---------- Take ---------- */
  // Neue Aufnahme (noch ohne Bytes). `seed` macht die ID im Test deterministisch.
  function makeTake(opts) {
    var o = opts || {};
    return {
      v: VERSION,
      id: o.id || ('t' + num(o.now || Date.now()).toString(36) + Math.random().toString(36).slice(2, 8)),
      src: null,
      mime: o.mime || '',
      dur: 0,
      startedAt: num(o.now || Date.now()),
      stt: null,
      lang: o.lang || '',
      segments: [],
      peak: [],
      marks: 0
    };
  }
  function isTake(a) {
    return !!a && typeof a === 'object' && typeof a.id === 'string' && a.id.length > 0;
  }
  function takeOf(page) { return (page && isTake(page.audio)) ? page.audio : null; }
  function hasAudio(page) { const t = takeOf(page); return !!(t && t.src); }

  /* ---------- Marken am Stroke ---------- */
  // Offset eines Strokes in ms, oder null (Basis / fremder Take).
  function recTOf(stroke, takeId) {
    if (!stroke) return null;
    if (takeId && stroke[FIELD_ID] !== takeId) return null;
    var t = stroke[FIELD_T];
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
    try { delete stroke[FIELD_ID]; delete stroke[FIELD_T]; } catch { /* ignore */ }
    return stroke;
  }
  // Marken eines Takes von der Seite nehmen (Take wird ersetzt oder verworfen).
  function unstampTake(page, takeId) {
    let n = 0;
    if (!page || !Array.isArray(page.strokes)) return 0;
    for (const s of page.strokes) {
      if (s && takeId && s[FIELD_ID] === takeId) { unstamp(s); n++; }
    }
    return n;
  }

  /* ---------- Zeitleiste ---------- */
  // { take, marks: [{i, recT, stroke}] (nach recT, dann Array-Index),
  //   base: [stroke…] ohne Marke, duration }
  function timeline(page) {
    const take = takeOf(page);
    const strokes = (page && Array.isArray(page.strokes)) ? page.strokes : [];
    const marks = [];
    const base = [];
    strokes.forEach((s, i) => {
      const t = recTOf(s, take ? take.id : null);
      if (t == null) base.push(s);
      else marks.push({ i: i, recT: t, stroke: s });
    });
    marks.sort((a, b) => (a.recT - b.recT) || (a.i - b.i));
    const last = marks.length ? marks[marks.length - 1].recT : 0;
    return {
      take: take,
      marks: marks,
      base: base,
      duration: durationOf(page, last)
    };
  }
  // Gesamtdauer: gemessene Aufnahme, sonst letzter Strich + Schweif.
  function durationOf(page, lastMark) {
    const take = takeOf(page);
    if (take && num(take.dur) > 0) return num(take.dur);
    const tail = num(lastMark) > 0 ? num(lastMark) + DEFAULT_OPTS.tail : 0;
    const seg = take && Array.isArray(take.segments) ? take.segments[take.segments.length - 1] : null;
    return Math.max(tail, seg ? num(seg.to) : 0);
  }

  // Wie lange ein frisch gesetzter Strich sichtbar waechst: Luecke zum
  // naechsten Strich, sonst `tail` – gedeckelt auf [min, max].
  function windowFor(marks, i, opts) {
    const o = opts || DEFAULT_OPTS;
    const m = marks[i];
    if (!m) return o.max;
    const next = marks[i + 1];
    const gap = next ? (next.recT - m.recT) : o.tail;
    return clamp(gap, o.min, o.max);
  }
  // Wie viele Striche sind bei t schon vollstaendig da?
  function countUpTo(marks, t) {
    let lo = 0, hi = marks.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (marks[mid].recT <= t) lo = mid + 1; else hi = mid; }
    return lo;
  }
  function fracAt(marks, i, t, opts) {
    const m = marks[i];
    if (!m) return 1;
    const w = windowFor(marks, i, opts) || 1;
    return clamp((t - m.recT) / w, 0, 1);
  }
  // Strich auf einen Bruchteil kuerzen (Punktzahl, Formfelder bleiben).
  function sliceStroke(stroke, frac) {
    const f = clamp(frac, 0, 1);
    const pts = (stroke && Array.isArray(stroke.points)) ? stroke.points : [];
    if (f >= 1 || pts.length < 2) return stroke;
    const n = Math.max(1, Math.round(f * pts.length));
    const copy = {};
    for (const k in stroke) if (Object.prototype.hasOwnProperty.call(stroke, k)) copy[k] = stroke[k];
    copy.points = pts.slice(0, n);
    return copy;
  }
  // Malplan fuer die Zeit t: { base, done[], partial, frac, partialIndex }.
  // Hoechstens ein Strich ist angefasst – der aktuelle waechst sichtbar nach.
  function renderPlan(tl, t, opts) {
    const marks = (tl && tl.marks) || [];
    const out = { base: (tl && tl.base) || [], done: [], partial: null, frac: 0, partialIndex: -1 };
    for (let i = 0; i < marks.length; i++) {
      const m = marks[i];
      if (m.recT > t) break;
      const f = fracAt(marks, i, t, opts);
      if (f >= 1) out.done.push(m.stroke);
      else { out.partial = sliceStroke(m.stroke, f); out.frac = f; out.partialIndex = i; break; }
    }
    return out;
  }
  // Alle Striche in Malreihenfolge (Basis zuerst, dann zeitlich sortiert) –
  // fuer Treffer-Tests und Thumbnails.
  function paintOrder(tl) {
    const out = ((tl && tl.base) || []).slice();
    for (const m of (tl && tl.marks) || []) out.push(m.stroke);
    return out;
  }

  /* ---------- Transkript ---------- */
  // Segment an/hinter t (letztes mit from <= t) – binaer gesucht.
  function segmentAt(segments, t) {
    if (!Array.isArray(segments) || !segments.length) return { index: -1, seg: null };
    let lo = 0, hi = segments.length - 1, hit = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (num(segments[mid].from) <= t) { hit = mid; lo = mid + 1; } else hi = mid - 1; }
    return { index: hit, seg: hit < 0 ? null : segments[hit] };
  }
  // Saubere Segmentliste: nach `from` sortiert, Luecken gefuellt, leere raus,
  // auf dur geklemmt, gleiche Texte direkt hintereinander verschmolzen.
  function normalizeSegments(list, dur) {
    const out = [];
    const src = (Array.isArray(list) ? list : [])
      .filter(s => s && typeof s.text === 'string' && s.text.trim())
      .map(s => ({
        from: Math.max(0, Math.round(num(s.from))),
        to: Math.max(0, Math.round(num(s.to))),
        text: String(s.text).trim(),
        conf: typeof s.conf === 'number' ? s.conf : undefined
      }))
      .sort((a, b) => a.from - b.from);
    for (const s of src) {
      if (dur > 0 && s.from >= dur) continue;
      if (s.to > 0 && s.to <= s.from) s.to = s.from;
      if (dur > 0 && s.to > dur) s.to = Math.round(dur);
      const prev = out[out.length - 1];
      if (prev && prev.text === s.text) { prev.to = Math.max(prev.to, s.to); continue; }
      out.push(s);
    }
    return out;
  }
  function transcriptText(segments, sep) {
    if (!Array.isArray(segments)) return '';
    return segments.map(s => String((s && s.text) || '').trim()).filter(Boolean).join(sep || '\n\n');
  }

  /* ---------- Pegel (Zeitleiste) ---------- */
  // Level-Samples auf n Balken 0..1 mitteln (Maximum je Bucket).
  function peakFrom(samples, n) {
    const bars = Math.max(1, Math.round(n || PEAK_BARS));
    const src = Array.isArray(samples) ? samples : [];
    const out = new Array(bars).fill(0);
    if (!src.length) return out;
    for (let i = 0; i < bars; i++) {
      const a = Math.floor(i * src.length / bars);
      const b = Math.max(a + 1, Math.floor((i + 1) * src.length / bars));
      let m = 0;
      for (let j = a; j < b && j < src.length; j++) m = Math.max(m, clamp(num(src[j]), 0, 1));
      out[i] = m;
    }
    return out;
  }

  /* ---------- Treffer-Tests ---------- */
  function bboxOf(stroke) {
    if (!stroke || !Array.isArray(stroke.points) || !stroke.points.length) return null;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of stroke.points) {
      if (!p) continue;
      const x = num(p.x), y = num(p.y);
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    if (!isFinite(x0)) return null;
    const r = num(stroke.size);
    return { x: x0 - r, y: y0 - r, w: (x1 - x0) + 2 * r, h: (y1 - y0) + 2 * r };
  }
  function inBox(b, x, y, pad) {
    if (!b) return false;
    const p = num(pad);
    return x >= b.x - p && x <= b.x + b.w + p && y >= b.y - p && y <= b.y + b.h + p;
  }
  // Index des obersten Strichs unter (x, y) – letzter gewinnt, wie beim Malen.
  function hitStroke(strokes, x, y, pad) {
    if (!Array.isArray(strokes)) return -1;
    for (let i = strokes.length - 1; i >= 0; i--) if (inBox(bboxOf(strokes[i]), x, y, pad)) return i;
    return -1;
  }

  /* ---------- Anzeige ---------- */
  // 0:07 / 1:23 / 1:02:03
  function fmtTime(ms) {
    const total = Math.max(0, Math.round(num(ms) / 1000));
    const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
    const mm = h ? String(m).padStart(2, '0') : String(m);
    return (h ? h + ':' : '') + mm + ':' + String(s).padStart(2, '0');
  }
  function fmtBytes(n) {
    const b = num(n);
    if (b < 1024) return b + ' B';
    if (b < 1024 * 1024) return Math.round(b / 1024) + ' KB';
    return (b / (1024 * 1024)).toFixed(1) + ' MB';
  }

  var api = {
    VERSION: VERSION,
    FIELD_ID: FIELD_ID,
    FIELD_T: FIELD_T,
    PEAK_BARS: PEAK_BARS,
    DEFAULT_OPTS: DEFAULT_OPTS,
    makeTake: makeTake,
    isTake: isTake,
    takeOf: takeOf,
    hasAudio: hasAudio,
    recTOf: recTOf,
    stamp: stamp,
    unstamp: unstamp,
    unstampTake: unstampTake,
    timeline: timeline,
    durationOf: durationOf,
    windowFor: windowFor,
    countUpTo: countUpTo,
    fracAt: fracAt,
    sliceStroke: sliceStroke,
    renderPlan: renderPlan,
    paintOrder: paintOrder,
    segmentAt: segmentAt,
    normalizeSegments: normalizeSegments,
    transcriptText: transcriptText,
    peakFrom: peakFrom,
    bboxOf: bboxOf,
    hitStroke: hitStroke,
    fmtTime: fmtTime,
    fmtBytes: fmtBytes
  };

  if (typeof window !== 'undefined') window.FederwerkVoice = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();