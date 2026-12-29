/* Federwerk Pencil-Engine. Huelle um Blood (src/ink.blood, src/paper.blood), Schnittstelle wie js/pencil.js.
 * Stabilisator, Glaettung und Textstil rechnet Blood. Hier bleiben localStorage, Pointer-
 * Ereignisse und normalizePressure: ein Vergleich je Ereignis, der Aufruf waere teurer. */
var GrimoirePencil = (function () {
  'use strict';
  const B = typeof module !== 'undefined' && module.exports ? require('./bridge.js') : globalThis.FederBlood;

  const TEXT_DEFAULT_KEY = 'grimoireTextDefault', INPUT_PREFS_KEY = 'grimoireInputPrefs';

  function normalizePressure(p) {
    if (typeof p !== 'number' || !isFinite(p) || p <= 0) return 0.5;
    return p > 1 ? 1 : p;
  }
  function normalizePoint(pt) {
    pt = pt || {};
    return { x: +pt.x || 0, y: +pt.y || 0, p: normalizePressure(pt.p) };
  }

  /* ---------- Text-Default-Stil ---------- */

  // Einzelne Ersatzhaelften sind in keiner gueltigen Farbe oder Ausrichtung.
  const plain = (v) => (/[\ud800-\udfff]/.test(v) ? '' : v);
  function sanitizeTextStyle(input) {
    const s = input && typeof input === 'object' ? input : {};
    const size = +s.fontSize;
    const [fontSize, color, align] = B.callText(232, JSON.stringify({
      size: isFinite(size) ? size : null,
      color: typeof s.color === 'string' ? plain(s.color) : '',
      align: plain(String(s.align == null ? '' : s.align)),
    })).split('\n');
    return { fontSize: +fontSize, color, align };
  }

  function resolveStore(store) {
    if (store) return store;
    try { if (typeof localStorage !== 'undefined') return localStorage; } catch { /* kein Storage */ }
    return null;
  }
  function loadPref(key, sanitize, store) {
    let raw = null;
    try { raw = JSON.parse(resolveStore(store).getItem(key)); } catch { /* Defaults */ }
    return sanitize(raw);
  }
  function savePref(key, value, sanitize, store) {
    const clean = sanitize(value);
    try { resolveStore(store).setItem(key, JSON.stringify(clean)); } catch { /* Storage gesperrt/voll/readonly */ }
    return clean;
  }
  const getTextDefault = (store) => loadPref(TEXT_DEFAULT_KEY, sanitizeTextStyle, store);
  const setTextDefault = (style, store) => savePref(TEXT_DEFAULT_KEY, style, sanitizeTextStyle, store);

  // Füllt nur fehlende Felder einer Box (bestehende Boxen bleiben unangetastet).
  function applyDefaultToBox(box, style) {
    box = (box && typeof box === 'object') ? box : {};
    const def = sanitizeTextStyle(style);
    for (const k of ['fontSize', 'color', 'align']) if (box[k] == null) box[k] = def[k];
    return box;
  }
  function editorStyleFromComputed(c) {
    c = c || {};
    return sanitizeTextStyle({ fontSize: parseFloat(c.fontSize), color: c.color, align: c.textAlign });
  }

  const sanitizeInputPrefs = (input) => ({ fingerDraw: !!(input && input.fingerDraw) });
  const getInputPrefs = (store) => loadPref(INPUT_PREFS_KEY, sanitizeInputPrefs, store);
  const setInputPrefs = (prefs, store) => savePref(INPUT_PREFS_KEY, prefs, sanitizeInputPrefs, store);

  /* ---------- Stabilisator ----------
   * push({x,y,p}, tMs) -> geglätteter Punkt oder null (Jitter-Falle). Der Filterzustand
   * (19 Werte) gehoert Blood und wandert unbesehen mit; so muss kein Handle freigegeben werden. */
  function createStabilizer(opts) {
    opts = opts || {};
    const st = new Float64Array(24), raw = new Uint8Array(st.buffer);
    st[0] = opts.minCutoff || 1.4; st[1] = opts.beta ?? 0.03; st[2] = opts.dcutoff || 1.0; st[3] = opts.minDistance ?? 0.9;
    st[18] = 0.5;
    return {
      push(pt, t) {
        pt = pt || {};
        st[19] = pt.x; st[20] = pt.y; st[21] = typeof pt.p === 'number' ? pt.p : NaN; st[22] = t; st[23] = t == null ? 0 : 1;
        const out = new Float64Array(B.callBytes(206, raw).buffer);
        for (let i = 0; i < 19; i++) st[i] = out[i];
        return out[19] === 1 ? { x: out[16], y: out[17], p: out[20] } : null;
      },
    };
  }

  // Chaikin-Corner-Cutting (1 Iteration, Endpunkte bleiben); p wird mit interpoliert.
  function chaikinSmooth(points) {
    const pts = points || [], b = new Float64Array(pts.length * 3);
    for (let i = 0; i < pts.length; i++) {
      const q = pts[i] || {};
      b[i * 3] = q.x; b[i * 3 + 1] = q.y; b[i * 3 + 2] = typeof q.p === 'number' ? q.p : NaN;
    }
    if (!pts.length) return [];
    return B.callFloats(201, new Uint8Array(b.buffer), (d) => {
      const out = new Array(d.length / 3);
      for (let i = 0; i < out.length; i++) out[i] = { x: d[i * 3], y: d[i * 3 + 1], p: d[i * 3 + 2] };
      return out;
    });
  }

  // Coalesced Events einsammeln (High-Freq-Punkte vom OS, sonst [ev]).
  function collectCoalesced(ev) {
    if (!ev) return [];
    try {
      if (typeof ev.getCoalescedEvents === 'function') {
        const list = ev.getCoalescedEvents();
        if (list && list.length) return list;
      }
    } catch { /* Fallback unten */ }
    return [ev];
  }

  /* Pen schreibt immer, Maus mit linker Taste, Finger nur mit fingerDraw. */
  function shouldInkForPointer(ev, prefs) {
    const type = String(ev.pointerType || 'mouse').toLowerCase();
    if (type === 'pen') return true;
    if (type === 'touch') return !!(prefs && prefs.fingerDraw);
    if (ev.button === 2) return false;
    return !ev.buttons || !!(ev.buttons & 1);
  }

  // Palm-Guard: Touch kurz nach Pen-Kontakt = Handballen.
  function createPalmGuard(timeoutMs) {
    const timeout = (typeof timeoutMs === 'number' && timeoutMs > 0) ? timeoutMs : 1200;
    const at = (now) => (typeof now === 'number' && isFinite(now)) ? now : Date.now();
    let lastPen = 0;
    return {
      markPen(now) { lastPen = at(now); },
      isPalmTouch: (now) => (at(now) - lastPen) < timeout,
    };
  }

  return {
    TEXT_DEFAULT_KEY, normalizePressure, normalizePoint, sanitizeTextStyle, getTextDefault, setTextDefault,
    applyDefaultToBox, editorStyleFromComputed, sanitizeInputPrefs, getInputPrefs, setInputPrefs,
    createStabilizer, chaikinSmooth, collectCoalesced, shouldInkForPointer, createPalmGuard,
  };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = GrimoirePencil;
