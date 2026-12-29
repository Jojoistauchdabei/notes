/* Federwerk Pencil-Engine: Apple-Pencil-Pressure + Text-Default-Stil.
   Reine Helper, DOM-frei (kein DOM auf Top-Level), Browser-global + Node-require. */
var GrimoirePencil = (function () {
  'use strict';

  var TEXT_DEFAULT_KEY = 'grimoireTextDefault';
  var DEFAULT_TEXT_STYLE = Object.freeze({ fontSize: 17, color: '#2a1a0e', align: 'left' });

  /* ---------- Pressure ---------- */

  // Fallback 0.5, wenn 0/unbekannt (Hover, Maus ohne Druck, fehlende Sensorik).
  function normalizePressure(p) {
    if (typeof p !== 'number' || !isFinite(p) || p <= 0) return 0.5;
    if (p > 1) return 1;
    return p;
  }

  // Punkt-Normalisierung: fehlendes p -> 0.5, x/y bleiben erhalten.
  function normalizePoint(pt) {
    pt = pt || {};
    return { x: +pt.x || 0, y: +pt.y || 0, p: normalizePressure(pt.p) };
  }

  function normalizePoints(points) {
    return (points || []).map(normalizePoint);
  }

  /* ---------- Text-Default-Stil ---------- */

  function toHexColor(v) {
    if (typeof v !== 'string') return null;
    v = v.trim();
    var m;
    if ((m = /^#([0-9a-fA-F]{6})$/.exec(v))) return '#' + m[1].toLowerCase();
    if ((m = /^#([0-9a-fA-F]{3})$/.exec(v))) {
      return '#' + m[1].toLowerCase().split('').map(function (c) { return c + c; }).join('');
    }
    if ((m = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*[\d.]+)?\s*\)$/.exec(v))) {
      var rgb = [m[1], m[2], m[3]].map(function (n) {
        var h = Math.min(255, Math.max(0, +n)).toString(16);
        return h.length < 2 ? '0' + h : h;
      });
      return '#' + rgb.join('');
    }
    return null;
  }

  // Reiner Sanitizer: ungültige Felder fallen auf Defaults zurück.
  function sanitizeTextStyle(input) {
    var out = { fontSize: DEFAULT_TEXT_STYLE.fontSize, color: DEFAULT_TEXT_STYLE.color, align: DEFAULT_TEXT_STYLE.align };
    if (!input || typeof input !== 'object') return out;
    var fs = +input.fontSize;
    if (isFinite(fs)) out.fontSize = Math.min(96, Math.max(8, Math.round(fs)));
    var c = toHexColor(input.color);
    if (c) out.color = c;
    var a = String(input.align == null ? '' : input.align).toLowerCase().trim();
    if (a === 'center' || a === 'middle') out.align = 'center';
    else if (a === 'right' || a === 'end') out.align = 'right';
    else if (a === 'left' || a === 'start' || a === 'justify') out.align = 'left';
    return out;
  }

  function resolveStore(store) {
    if (store) return store;
    try {
      if (typeof localStorage !== 'undefined') return localStorage;
    } catch (e) { /* kein Storage (z. B. Node-Test ohne Mock) */ }
    return null;
  }

  function loadPref(key, sanitize, store) {
    try { return sanitize(JSON.parse(resolveStore(store).getItem(key))); } catch (e) { return sanitize(null); }
  }

  function savePref(key, value, sanitize, store) {
    var clean = sanitize(value);
    try { resolveStore(store).setItem(key, JSON.stringify(clean)); } catch (e) { /* Storage gesperrt/voll/readonly */ }
    return clean;
  }

  function getTextDefault(store) { return loadPref(TEXT_DEFAULT_KEY, sanitizeTextStyle, store); }
  function setTextDefault(style, store) { return savePref(TEXT_DEFAULT_KEY, style, sanitizeTextStyle, store); }

  // Füllt nur fehlende Felder einer Box (bestehende Boxen bleiben unangetastet).
  function applyDefaultToBox(box, style) {
    box = (box && typeof box === 'object') ? box : {};
    var def = sanitizeTextStyle(style);
    if (box.fontSize == null) box.fontSize = def.fontSize;
    if (box.color == null) box.color = def.color;
    if (box.align == null) box.align = def.align;
    return box;
  }

  // Reiner Parser für computed CSS des contenteditable (DOM-frei testbar).
  function editorStyleFromComputed(c) {
    c = c || {};
    return sanitizeTextStyle({ fontSize: parseFloat(c.fontSize), color: c.color, align: c.textAlign });
  }

  /* ---------- Cleaner-Stroke-Algorithmus (Stiftgefühl) ----------
   * Ziel: ruhigere Linie ohne Zacken, aber ohne spürbaren Lag.
   * Bausteine (alle DOM-frei, testbar):
   *  1) One-Euro-Filter pro Achse (x/y/p) -> entfernt hochfrequentes Zittern,
   *     folgt schnellen Bewegungen trotzdem (beta-Anteil).
   *  2) Mindest-Distanz (Jitter-Falle) -> Micro-Rauschen < minDistance wird
   *     geschluckt, kein Punkte-Müll bei ruhiger Hand.
   *  3) Pressure-EMA -> weiche Breitenübergänge statt Sprünge.
   *  4) Chaikin-Corner-Cutting + Midpoint-Quadratics beim Rendern ->
   *     runde, "cleanere" Kurven statt LineTo-Polygon.
   * App-Flow: pro Stroke ein createStabilizer(), jeder (coalesced)
   * Pointer-Punkt durch push() jagen, gerendert wird in js/inkdraw.js. */

  var INPUT_PREFS_KEY = 'grimoireInputPrefs';

  function sanitizeInputPrefs(input) {
    return { fingerDraw: !!(input && input.fingerDraw) };
  }

  function getInputPrefs(store) { return loadPref(INPUT_PREFS_KEY, sanitizeInputPrefs, store); }
  function setInputPrefs(prefs, store) { return savePref(INPUT_PREFS_KEY, prefs, sanitizeInputPrefs, store); }

  function oneEuroAlpha(cutoff, freq) {
    var te = 1 / freq;
    var tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / te);
  }

  // One-Euro-Filter für einen Skalar (x, y oder p getrennt instanziieren).
  function createOneEuro(minCutoff, beta, dcutoff) {
    var lastT = null, lastX = 0, xHat = 0, dHat = 0;
    return function (value, t) {
      if (lastT == null) {
        xHat = value;
      } else {
        var f = 1000 / Math.max(1, t - lastT);
        var a = oneEuroAlpha(dcutoff, f);
        dHat = a * ((value - lastX) * f) + (1 - a) * dHat;
        a = oneEuroAlpha(minCutoff + beta * Math.abs(dHat), f);
        xHat = a * value + (1 - a) * xHat;
      }
      lastT = t; lastX = value;
      return xHat;
    };
  }

  // Stabilizer für einen Stroke: frisst Jitter, glättet x/y/p.
  // push({x,y,p}, tMs) -> geglätteter Punkt oder null (Jitter-Falle).
  function createStabilizer(opts) {
    opts = opts || {};
    var minCutoff = opts.minCutoff || 1.4, beta = opts.beta ?? 0.03, dcutoff = opts.dcutoff || 1.0;
    var fx = createOneEuro(minCutoff, beta, dcutoff);
    var fy = createOneEuro(minCutoff, beta, dcutoff);
    var fp = createOneEuro(0.9, 0.01, 1.0);
    var minDistance = opts.minDistance ?? 0.9;
    var lastOut = null, lastP = 0.5;
    return {
      push: function (pt, t) {
        pt = normalizePoint(pt);
        var sx = fx(pt.x, t), sy = fy(pt.y, t);
        lastP += 0.4 * (fp(pt.p, t) - lastP);
        if (lastOut) {
          var dx = sx - lastOut.x, dy = sy - lastOut.y;
          if (dx * dx + dy * dy < minDistance * minDistance) return null;
        }
        lastOut = { x: sx, y: sy, p: normalizePressure(lastP) };
        return lastOut;
      }
    };
  }

  // Chaikin-Corner-Cutting (1 Iteration ≈ sichtbar cleaner, Endpunkte bleiben).
  // p wird mit interpoliert -> keine Breitenstufen.
  function chaikinSmooth(points) {
    var pts = normalizePoints(points);
    if (pts.length < 3) return pts;
    var out = [pts[0]];
    for (var i = 0; i < pts.length - 1; i++) {
      var a = pts[i], b = pts[i + 1];
      out.push({
        x: a.x * 0.75 + b.x * 0.25,
        y: a.y * 0.75 + b.y * 0.25,
        p: normalizePressure(a.p * 0.75 + b.p * 0.25)
      });
      out.push({
        x: a.x * 0.25 + b.x * 0.75,
        y: a.y * 0.25 + b.y * 0.75,
        p: normalizePressure(a.p * 0.25 + b.p * 0.75)
      });
    }
    out.push(pts[pts.length - 1]);
    return out;
  }

  // Coalesced Events einsammeln (High-Freq-Punkte vom OS, sonst [ev]).
  function collectCoalesced(ev) {
    if (!ev) return [];
    try {
      if (typeof ev.getCoalescedEvents === 'function') {
        var list = ev.getCoalescedEvents();
        if (list && list.length) return list;
      }
    } catch (e) { /* Fallback unten */ }
    return [ev];
  }

  /* ---------- Pencil-vs-Finger (Schreiben vs. Scrollen) ----------
   * Regel:
   *  - Apple Pencil / Pen (pointerType 'pen')  -> IMMER schreiben (Ink),
   *  - Maus ('mouse', linke Taste)             -> schreiben,
   *  - Finger ('touch')                        -> SCROLLEN (kein Ink),
   *    außer Nutzer aktiviert "Finger zeichnen" (fingerDraw=true).
   * Palm-Rejection: Touch kurz nach Pen-Kontakt wird ignoriert. */

  function shouldInkForPointer(ev, prefs) {
    var type = String(ev.pointerType || 'mouse').toLowerCase();
    if (type === 'pen') return true;
    if (type === 'touch') return !!(prefs && prefs.fingerDraw);
    // Maus: nur linke Taste / primärer Button (Rechtsklick = Kontext, kein Ink).
    if (ev.button === 2) return false;
    return !ev.buttons || !!(ev.buttons & 1);
  }

  // Palm-Guard: merkt sich letzten Pen-Kontakt; Touch in der Sperrzeit = Handballen.
  function createPalmGuard(timeoutMs) {
    var timeout = (typeof timeoutMs === 'number' && timeoutMs > 0) ? timeoutMs : 1200;
    var lastPen = 0;
    return {
      markPen: function (now) { lastPen = (typeof now === 'number' && isFinite(now)) ? now : Date.now(); },
      isPalmTouch: function (now) {
        var t = (typeof now === 'number' && isFinite(now)) ? now : Date.now();
        return (t - lastPen) < timeout;
      }
    };
  }

  return {
    TEXT_DEFAULT_KEY: TEXT_DEFAULT_KEY,
    normalizePressure: normalizePressure,
    normalizePoint: normalizePoint,
    sanitizeTextStyle: sanitizeTextStyle,
    getTextDefault: getTextDefault,
    setTextDefault: setTextDefault,
    applyDefaultToBox: applyDefaultToBox,
    editorStyleFromComputed: editorStyleFromComputed,
    sanitizeInputPrefs: sanitizeInputPrefs,
    getInputPrefs: getInputPrefs,
    setInputPrefs: setInputPrefs,
    createStabilizer: createStabilizer,
    chaikinSmooth: chaikinSmooth,
    collectCoalesced: collectCoalesced,
    shouldInkForPointer: shouldInkForPointer,
    createPalmGuard: createPalmGuard
  };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = GrimoirePencil;
