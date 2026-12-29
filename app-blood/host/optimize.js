/* Huelle um Blood (src/optimize.blood). Schnittstelle wie js/optimize.js.
 * Hier bleiben Canvas, die Suche nach der Bildqualitaet (sie wartet auf den Encoder des
 * Browsers), Base64 und die Oberflaeche. */
(function () {
  'use strict';
  const P = typeof module !== 'undefined' && module.exports ? require('./import-pack.js') : globalThis.FederImport;

  const MAX_EDGE = 1600;
  const TARGET_BYTES = 350 * 1024;
  const DEFAULT_Q = { 'image/jpeg': 0.82, 'image/webp': 0.85 };
  const MIN_Q = 0.4;
  const SMALL_RECOMPRESS = 200 * 1024; // nie über diesem Schwellwert anfangen

  const normalizeMime = (m) => P.text(356, String(m || ''));
  const defaultQualityFor = (mime) => DEFAULT_Q[normalizeMime(mime)] || 0.82;
  function scaledSize(w, h, limit) {
    const r = P.nums(354, [Number(w) || 1, Number(h) || 1, Number(limit) || MAX_EDGE]);
    return { w: r[0], h: r[1], scale: r[2] };
  }

  /* ---------- Striche: Ramer-Douglas-Peucker ---------- */

  function ptXY(p) {
    if (Array.isArray(p)) return [Number(p[0]) || 0, Number(p[1]) || 0];
    return [Number(p && p.x) || 0, Number(p && p.y) || 0];
  }
  const perpDist = (p, a, b) => P.nums(353, [...ptXY(p), ...ptXY(a), ...ptXY(b)])[0];
  // Feine Linien wenig, Marker mehr vereinfachen.
  function epsilonForPenSize(size) {
    const s = Number(size);
    return Math.max(0.75, (isFinite(s) && s > 0 ? s : 3) * 0.35);
  }
  /* jobs: [{ points, eps }]; ein Aufruf fuer alle. Punkte bleiben dieselben Objekte. */
  function simplifyAll(jobs) {
    if (!jobs.length) return [];
    const d = new Float64Array(jobs.reduce((n, j) => n + 2 + 2 * j.points.length, 0));
    let o = 0;
    for (const { points, eps } of jobs) {
      d[o++] = eps; d[o++] = points.length;
      for (const p of points) {
        const list = Array.isArray(p);
        d[o++] = Number(list ? p[0] : p && p.x) || 0;
        d[o++] = Number(list ? p[1] : p && p.y) || 0;
      }
    }
    const r = P.B.callBytes(352, new Uint8Array(d.buffer)), at = new Uint32Array(r.buffer, r.byteOffset, r.length >> 2);
    let i = 0;
    return jobs.map(({ points }) => {
      const n = at[i++], out = new Array(n);
      for (let k = 0; k < n; k++) out[k] = points[at[i++]];
      return out;
    });
  }
  const dedupePoints = (points) => simplifyAll([{ points: Array.from(points), eps: 0 }])[0];
  const simplifyPoints = (points, epsilon) => simplifyAll([{ points: Array.isArray(points) ? points : [], eps: Math.max(0, Number(epsilon) || 0) }])[0];

  /* Aendert das Buch und zaehlt mit; je Seite ein Aufruf. */
  function simplifyBookStrokes(book, opts) {
    opts = opts || {};
    let strokes = 0, removed = 0, kept = 0;
    if (!book || !Array.isArray(book.pages)) return { strokes: 0, removed: 0, kept: 0 };
    for (const page of book.pages) {
      if (!page || !Array.isArray(page.strokes)) continue;
      const jobs = [];
      page.strokes.forEach((s, at) => {
        if (!s || !Array.isArray(s.points) || s.points.length < 3) return;
        jobs.push({ at, points: s.points, eps: Math.max(0, Number(opts.epsilon != null ? opts.epsilon : epsilonForPenSize(s.size)) || 0) });
      });
      simplifyAll(jobs).forEach((pts, i) => {
        const { at, points } = jobs[i];
        strokes++;
        removed += points.length - pts.length;
        kept += pts.length;
        if (pts.length !== points.length) page.strokes[at] = Object.assign({}, page.strokes[at], { points: pts });
      });
    }
    return { strokes, removed, kept };
  }

  const formatBytes = (n) => P.text(355, new Uint8Array(new Float64Array([Number(n) || 0]).buffer));

  /* ---------- Adaptive Bild-Kompression (Browser + mockbar) ---------- */

  function hasCanvas() {
    try {
      if (typeof document !== 'undefined' && document.createElement) {
        const c = document.createElement('canvas');
        if (c && c.getContext && c.toBlob) return true;
      }
    } catch { /* ignore */ }
    return false;
  }
  function parseDataUrl(du) {
    const m = /^data:([^;,]+)?(;base64)?,(.*)$/.exec(du || '');
    if (!m) throw new Error('kein dataURL');
    const mime = normalizeMime(m[1] || 'image/jpeg');
    let bytes;
    if (m[2]) {
      const bin = (typeof atob !== 'undefined')
        ? atob(m[3])
        : Buffer.from(m[3], 'base64').toString('binary');
      bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    } else {
      bytes = new TextEncoder().encode(decodeURIComponent(m[3]));
    }
    return { mime, bytes };
  }
  // Bitmap + Maße; EXIF Orientation beachtet (from-image, Fallback ohne).
  async function defaultDecode(bytes, mime) {
    const blob = new Blob([bytes], { type: mime });
    try {
      return await createImageBitmap(blob, { imageOrientation: 'from-image' });
    } catch {
      return createImageBitmap(blob);
    }
  }
  function drawToCanvas(bmp, w, h) {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bmp, 0, 0, w, h);
    return { canvas, ctx };
  }
  function detectCanvasAlpha(ctx, w, h) {
    try {
      const d = ctx.getImageData(0, 0, w, h).data;
      for (let i = 3; i < d.length; i += 4) {
        if (d[i] < 250) return false; // transparent -> nicht opak
      }
      return true;
    } catch { return null; } // unbekannt (z. B. getImageData blockiert)
  }
  async function canvasEncode(canvas, mime, quality) {
    const b = await new Promise((resolve) => canvas.toBlob(resolve, mime, quality));
    return b && { bytes: new Uint8Array(await b.arrayBuffer()), mime: normalizeMime(b.type || mime) };
  }
  // Kern: skaliert auf MAX_EDGE, wählt Format nach Alpha, sucht Qualität
  // per Binary Search auf TARGET_BYTES. deps injizierbar für Tests:
  // { decode(bytes,mime)->{width,height,close?}|Bitmap, draw?(bmp,w,h)->{canvas,ctx},
  //   encode(canvas,mime,q)->{bytes,mime}, detectAlpha(ctx,w,h)->bool|null (true = opak) }
  async function optimizeImageAdaptive(bytes, mime, deps) {
    deps = deps || {};
    mime = normalizeMime(mime);
    if (!(bytes instanceof Uint8Array)) {
      try { bytes = new Uint8Array(bytes); }
      catch { return { bytes, mime, optimized: false, reason: 'bad-input' }; }
    }
    if (mime === 'application/pdf' || mime === 'image/gif') {
      return { bytes, mime, optimized: false, reason: 'keep' };
    }
    if (mime !== 'image/jpeg' && mime !== 'image/png' && mime !== 'image/webp') {
      return { bytes, mime, optimized: false, reason: 'unknown' };
    }
    const decode = deps.decode || ((typeof createImageBitmap !== 'undefined' && typeof document !== 'undefined') ? defaultDecode : null);
    const encode = deps.encode || ((typeof document !== 'undefined') ? canvasEncode : null);
    const detectAlpha = deps.detectAlpha || detectCanvasAlpha;
    if (!decode || !encode) return { bytes, mime, optimized: false, reason: 'no-canvas' };

    let bmp = null;
    try {
      bmp = await decode(bytes, mime);
    } catch {
      return { bytes, mime, optimized: false, reason: 'decode-error' };
    }
    try {
      const bw = (bmp && (bmp.width || bmp.naturalWidth)) || 0;
      const bh = (bmp && (bmp.height || bmp.naturalHeight)) || 0;
      if (!bw || !bh) return { bytes, mime, optimized: false, reason: 'no-size' };
      const sc = scaledSize(bw, bh, MAX_EDGE);
      const smallEnough = bytes.length < Math.min(SMALL_RECOMPRESS, Math.floor(TARGET_BYTES / 2));
      if (sc.scale >= 1 && smallEnough) {
        return { bytes, mime, optimized: false, reason: 'small', w: bw, h: bh };
      }
      // Zeichnen: Mock-deps liefern canvas-ähnliches Objekt direkt.
      let canvas = null, ctx = null;
      if (deps.draw) {
        const d = deps.draw(bmp, sc.w, sc.h);
        canvas = d && d.canvas ? d.canvas : d;
        ctx = (d && d.ctx) || null;
      } else {
        const d = drawToCanvas(bmp, sc.w, sc.h);
        canvas = d.canvas;
        ctx = d.ctx;
      }
      let opaque = null;
      try {
        if (ctx) opaque = detectAlpha(ctx, sc.w, sc.h);
        if (opaque == null) opaque = !(mime === 'image/png' || mime === 'image/webp');
      } catch { opaque = !(mime === 'image/png' || mime === 'image/webp'); }
      // Transparente Bilder nie als JPEG: das würde sie schwarz hinterlegen.
      const tm = opaque ? 'image/jpeg' : 'image/webp';
      const noGain = { bytes, mime, optimized: false, reason: 'no-gain', w: sc.w, h: sc.h };
      const q0 = defaultQualityFor(tm);
      const first = await encode(canvas, tm, q0);
      if (!first || !first.bytes || !first.bytes.length) return noGain;
      if (first.bytes.length >= bytes.length && sc.scale >= 1) return noGain;
      if (first.bytes.length <= TARGET_BYTES) {
        const smaller = first.bytes.length < bytes.length;
        return {
          bytes: first.bytes, mime: normalizeMime(first.mime || tm),
          optimized: smaller,
          reason: smaller ? (opaque ? 'jpeg' : 'alpha') : 'no-gain',
          w: sc.w, h: sc.h, quality: q0,
        };
      }
      // Über Ziel: Binary Search nach unten.
      let lo = MIN_Q, hi = q0;
      let best = null;
      for (let i = 0; i < 5; i++) {
        const mid = (lo + hi) / 2;
        const out = await encode(canvas, tm, mid);
        if (out && out.bytes && out.bytes.length <= TARGET_BYTES) { best = { out, q: mid }; lo = mid; }
        else hi = mid;
      }
      if (best && best.out.bytes.length < bytes.length) {
        return {
          bytes: best.out.bytes, mime: normalizeMime(best.out.mime || tm),
          optimized: true, reason: opaque ? 'jpeg-target' : 'alpha-target',
          w: sc.w, h: sc.h, quality: best.q,
        };
      }
      // Auch Minimum zu groß: nimm kleinstes, wenn überhaupt kleiner.
      const minOut = await encode(canvas, tm, MIN_Q);
      if (minOut && minOut.bytes && minOut.bytes.length < bytes.length) {
        return {
          bytes: minOut.bytes, mime: normalizeMime(minOut.mime || tm),
          optimized: true, reason: opaque ? 'jpeg-min' : 'alpha-min',
          w: sc.w, h: sc.h, quality: MIN_Q,
        };
      }
      return noGain;
    } finally {
      try { if (bmp && bmp.close) bmp.close(); } catch { /* ignore */ }
    }
  }

  const Optimize = {
    MAX_EDGE, TARGET_BYTES, DEFAULT_Q, MIN_Q,
    normalizeMime, defaultQualityFor, scaledSize,
    ptXY, perpDist, dedupePoints, epsilonForPenSize,
    simplifyPoints, simplifyBookStrokes,
    formatBytes, hasCanvas, parseDataUrl,
    optimizeImageAdaptive,
  };

  /* ---------- UI-Glue: Bibliothek optimieren (nur Browser) ---------- */

  function statusSay(t) {
    try {
      const el = (typeof document !== 'undefined' && document.getElementById('awStatus')) || null;
      if (el) el.textContent = t;
      const msg = (typeof document !== 'undefined' && document.getElementById('awMsg')) || null;
      if (msg) msg.textContent = t;
    } catch { /* ignore */ }
  }
  function savedSay(stats) {
    try {
      const el = (typeof document !== 'undefined' && document.getElementById('awSaved')) || null;
      if (el && stats) el.textContent = 'Ersparnis: ' + (stats.label || formatBytes(stats.savedBytes || 0));
    } catch { /* ignore */ }
  }

  async function optimizeLibrary(progress) {
    const say = typeof progress === 'function' ? progress : statusSay;
    const W = (typeof window !== 'undefined') ? window : null;
    const state = W && W.state;
    if (!state || !Array.isArray(state.books)) {
      say('Bibliothek optimieren: kein State gefunden.');
      return { strokes: 0, removed: 0, images: 0, savedBytes: 0, label: formatBytes(0) + ' gespart' };
    }
    const store = W.GrimoireStore || null;
    let strokeStats = { strokes: 0, removed: 0, kept: 0 };
    let images = 0, imgSaved = 0;
    const totalBooks = state.books.length;
    // 1) Strokes: synchron, billig, immer möglich.
    for (let bi = 0; bi < state.books.length; bi++) {
      const r = simplifyBookStrokes(state.books[bi]);
      strokeStats.strokes += r.strokes;
      strokeStats.removed += r.removed;
      strokeStats.kept += r.kept;
    }
    // Grob: ~12 Byte pro entferntem Punkt (x,y,p + JSON-Overhead).
    let savedBytes = strokeStats.removed * 12;
    say('Optimiere Bibliothek … Strokes vereinfacht (' + strokeStats.removed + ' Punkte), prüfe Bilder …');
    // 2) Bilder: nur mit Canvas + Store (Fehler pro Bild tolerant).
    if (store && hasCanvas()) {
      let n = 0;
      for (const book of state.books) {
        if (!book || !Array.isArray(book.pages)) continue;
        for (const page of book.pages) {
          const slots = [];
          if (page && Array.isArray(page.images)) {
            for (const im of page.images) if (im && im.src) slots.push({ obj: im, key: 'src' });
          }
          if (page && page.bg) slots.push({ obj: page, key: 'bg' });
          for (const slot of slots) {
            const ref = slot.obj[slot.key];
            if (typeof ref !== 'string' || (!ref.startsWith('blob:') && !ref.startsWith('data:'))) continue;
            n++;
            if (n % 5 === 0) say('Optimiere Bibliothek … Bild ' + n + ' …');
            try {
              const du = ref.startsWith('data:') ? ref : await store.dataUrl(ref);
              if (!du || !du.startsWith('data:')) continue;
              const parsed = parseDataUrl(du);
              if (parsed.mime === 'application/pdf') continue;
              const before = parsed.bytes.length;
              const out = await optimizeImageAdaptive(parsed.bytes, parsed.mime);
              if (out && out.optimized && out.bytes && out.bytes.length < before) {
                let newRef = null;
                try {
                  newRef = await store.putBlob(new Blob([out.bytes], { type: out.mime }));
                  // putBlob ohne IDB fällt auf dataURL zurück – ok.
                  if (newRef && !newRef.startsWith('blob:') && !newRef.startsWith('data:')) newRef = null;
                } catch { newRef = null; }
                if (newRef) {
                  slot.obj[slot.key] = newRef;
                  images++;
                  imgSaved += before - out.bytes.length;
                }
              }
            } catch { /* einzelnes Bild überspringen */ }
          }
        }
      }
    }
    savedBytes += imgSaved;
    const stats = {
      strokes: strokeStats.strokes,
      removed: strokeStats.removed,
      images,
      savedBytes,
      label: formatBytes(savedBytes) + ' gespart',
    };
    try {
      if (store) await store.saveNow(state);
    } catch { /* ignore */ }
    try {
      if (W.renderLibrary) W.renderLibrary();
      else if (W.renderAll) W.renderAll();
    } catch { /* ignore */ }
    say('Bibliothek optimiert: ' + stats.label +
      ' (' + stats.removed + ' Punkte, ' + stats.images + ' Bilder, ' +
      totalBooks + ' Bücher) · ' + new Date().toLocaleTimeString('de-DE'));
    savedSay(stats);
    return stats;
  }

  if (typeof window !== 'undefined') {
    window.FederwerkOptimize = Optimize;
    window.FederwerkOptimizeUI = { optimizeLibrary };
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = Optimize;
})();
