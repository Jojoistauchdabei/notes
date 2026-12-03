/* Federwerk – Strich-Renderer (geteilt).
 *
 * TypeScript-ESM-Port von js/inkdraw.js (FederwerkInk), rein/DOM-frei/testbar.
 *
 * Ein einziger Renderer fuer Tinte. Bewusst unveraendert uebernommen ist die
 * Reihenfolge von Glaettung (Chaikin 1x), Druckbreite und Fuellung – das ist
 * das geprueffte Verhalten (SPEC-25, siehe tests/highlighter-eraser.test.js).
 *
 * - drawStroke(ctx, stroke): zeichnet auf einen minimalen
 *   CanvasRenderingContext2D-aehnlichen Kontext (`InkContext`); ein echter
 *   CanvasRenderingContext2D ist zuweisbar.
 * - liveStroke(): inkrementelle Chaikin-Glaettung fuer die Live-Vorschau
 *   (O(N) pro pointermove statt O(N^2); punktweise identisch zu
 *   chaikinSmooth(raw, 1)).
 * - strokeToSvgPath(stroke): reine Funktion, liefert SVG-Path-Daten (`d`)
 *   ohne DOM – No-DOM-Alternative zum Canvas-Rendering. Reproduziert dieselbe
 *   Punkt-Aufbereitung (Normalisierung, Chaikin 1x, closed/dash/presmoothed)
 *   und dieselbe Midpoint-Quadratics-Geometrie; Druck-BREITE, Alpha, Dash und
 *   Marker-Compositing sind Kontext-Style, nicht Teil von `d`, und werden
 *   nicht emittiert.
 *
 * Die Pressure-Regeln entsprechen GrimoirePencil (js/pencil.js):
 * normalizePressure (Fallback 0.5, clamp 0..1) und
 * pressureWidth = base * (0.35 + 0.9 * p), geclampt auf 0.5x..3x der Basis.
 */

/* ---------- Datentypen ---------- */

/** Strichpunkt. `p` = Druck 0..1; fehlend/ungueltig -> 0.5 (normalizePressure). */
export interface InkPoint {
  x: number;
  y: number;
  p?: number;
}

/** Ein Strich (Federwerk-Format federwerk-1; optionale Felder wie im Original). */
export interface InkStroke {
  /** Rohpunkte; werden wie im Original verwendet (geglaettet wenn noetig). */
  points: InkPoint[];
  /** Strichfarbe. */
  color: string;
  /** Basisbreite. */
  size: number;
  /** Werkzeug; 'marker' -> globalAlpha 0.35 + globalCompositeOperation 'multiply'. */
  tool?: string;
  /** Zusaetzlicher globalAlpha-Faktor; angewandt wenn != null && < 1. */
  alpha?: number | null;
  /** Strichmuster (Canvas setLineDash); aktiv wenn nicht leer. */
  dash?: number[] | null;
  /** Geschlossene Form (+ closePath). */
  closed?: boolean;
  /** Fuellung; true-artig -> bei >2 Punkten auch closed. */
  fill?: string | null;
  /** Fuellungs-Alpha (default 1); multipliziert auf globalAlpha beim fill. */
  fillAlpha?: number | null;
  /** Punkte sind bereits geglaettet (z.B. liveStroke) -> kein erneutes Chaikin. */
  presmoothed?: boolean;
}

/** Minimaler CanvasRenderingContext2D-aehnlicher Kontext (Teilmenge). */
export interface InkContext {
  strokeStyle: string | object;
  fillStyle: string | object;
  lineWidth: number;
  lineCap: string;
  lineJoin: string;
  globalAlpha: number;
  globalCompositeOperation: string;
  save(): void;
  restore(): void;
  beginPath(): void;
  closePath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void;
  arc(x: number, y: number, radius: number, startAngle: number, endAngle: number, counterclockwise?: boolean): void;
  stroke(): void;
  fill(): void;
  setLineDash(segments: number[]): void;
}

/* ---------- Punkt-Normalisierung + Glaettung ----------
 * Dieselben Regeln wie GrimoirePencil.normalizePoint/normalizePressure. */

/** `+v || 0`: JS-Zahlen-Coercion, NaN -> 0 (±Infinity bleibt, wie im Original). */
function num(v: unknown): number {
  const n = Number(v);
  return n || 0;
}

/** normalizePressure: nicht-number/!isFinite/<=0 -> 0.5; >1 -> 1. */
export function normalizePressure(p: unknown): number {
  if (typeof p !== 'number' || !isFinite(p) || p <= 0) return 0.5;
  if (p > 1) return 1;
  return p;
}

/** pressureWidth: base * (0.35 + 0.9 * p), geclampt auf 0.5x..3x; ungueltige base -> base. */
export function pressureWidth(base: number, p: number): number {
  const b = +base;
  if (!(b > 0) || !isFinite(b)) return b;
  const pp = (typeof p === 'number' && isFinite(p)) ? p : 0.5;
  let w = b * (0.35 + 0.9 * pp);
  const lo = b * 0.5;
  const hi = b * 3;
  if (w < lo) w = lo;
  if (w > hi) w = hi;
  return w;
}

/** Normalisierter Punkt: x/y numerisch, `p` garantiert gesetzt. */
export interface NormedPoint extends InkPoint {
  x: number;
  y: number;
  p: number;
}

/** Punkt-Normalisierung: fehlendes p -> 0.5, x/y numerisch, `|| {}`. */
function normPoint(pt: InkPoint | null | undefined): NormedPoint {
  const q = pt || ({} as InkPoint);
  return { x: num(q.x), y: num(q.y), p: normalizePressure(q.p) };
}

/** Ein Chaikin-Schnittpunkt: a mit wa, b mit wb (Summe 1). */
function cut(a: InkPoint, b: InkPoint, wa: number, wb: number): InkPoint {
  return {
    x: num(a.x) * wa + num(b.x) * wb,
    y: num(a.y) * wa + num(b.y) * wb,
    p: normalizePressure(normalizePressure(a.p) * wa + normalizePressure(b.p) * wb),
  };
}

/** Punkte normalisieren (`(points || []).map(normalizePoint)`). */
function normalizePoints(points: InkPoint[] | null | undefined): NormedPoint[] {
  return (points || []).map((pt) => normPoint(pt));
}

/** Chaikin-Corner-Cutting (Endpunkte bleiben; p wird mit interpoliert; <3 identisch). */
export function chaikinSmooth(points: InkPoint[] | null | undefined, iterations = 1): NormedPoint[] {
  let pts = normalizePoints(points);
  const n = (typeof iterations === 'number' && iterations > 0) ? Math.min(3, Math.floor(iterations)) : 1;
  if (pts.length < 3) return pts;
  for (let k = 0; k < n; k++) {
    const out: NormedPoint[] = [pts[0]!];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i]!;
      const b = pts[i + 1]!;
      out.push({
        x: a.x * 0.75 + b.x * 0.25,
        y: a.y * 0.75 + b.y * 0.25,
        p: normalizePressure(a.p * 0.75 + b.p * 0.25),
      });
      out.push({
        x: a.x * 0.25 + b.x * 0.75,
        y: a.y * 0.25 + b.y * 0.75,
        p: normalizePressure(a.p * 0.25 + b.p * 0.75),
      });
    }
    out.push(pts[pts.length - 1]!);
    pts = out;
  }
  return pts;
}

/* ---------- Live-Vorschau mit inkrementeller Glaettung ----------
 *
 * drawStroke glaettet seine Punkte bei jedem Aufruf neu. Die Vorschau ruft es
 * pro pointermove auf – bei einem Strich mit N Bildern also O(N^2)
 * Allokationen. `liveStroke()` haelt die geglaettete Liste und haengt nur das
 * Neue an: Chaikin ist ein lokaler Filter, out[i] haengt ausschliesslich an
 * roh[0..i]. Nach einer Verlaengerung von n auf m Punkte bleiben die Eintraege
 * 0..2n-2 exakt gleich, nur Index 2n-1 (bisher der Roh-Endpunkt) wird zum
 * Schnittpunkt und der echte Endpunkt wandert ans neue Ende. Das Ergebnis ist
 * punktweise identisch zu einem vollstaendigen chaikinSmooth(raw, 1).
 * Die zurueckgegebene Liste ist die interne Liste (wird wiederverwendet). */
export interface LiveStroke {
  /** Rohe Eingabepunkte -> geglaettete Punkte (dieselbe Liste, neu gefuellt). */
  update(raw: InkPoint[] | null | undefined): InkPoint[];
  reset(): void;
  points(): InkPoint[];
  sourceCount(): number;
}

export function liveStroke(): LiveStroke {
  let pts: InkPoint[] = [];
  let n = 0;

  function rebuild(src: InkPoint[], m: number): void {
    pts.length = 0;
    if (m <= 0) return;
    pts.push(normPoint(src[0]));
    for (let j = 0; j < m - 1; j++) {
      pts.push(cut(src[j]!, src[j + 1]!, 0.75, 0.25), cut(src[j]!, src[j + 1]!, 0.25, 0.75));
    }
    if (m > 1) pts.push(normPoint(src[m - 1]));
  }

  return {
    update(raw: InkPoint[] | null | undefined): InkPoint[] {
      const src = raw || [];
      const m = src.length;
      if (m < 3) {
        // Chaikin ist bei <3 Punkten die Identitaet.
        pts.length = 0;
        for (let q = 0; q < m; q++) pts.push(normPoint(src[q]));
        n = 0; // beim 3. Punkt wird der volle Aufbau einmal erzwungen
        return pts;
      }
      if (n < 3 || pts.length < 2 * n - 1) { rebuild(src, m); n = m; return pts; }
      const w = 2 * n - 1; // stabile Praefix-Laenge
      let wi = w;
      for (let i = n - 1; i < m - 1; i++) {
        pts[wi++] = cut(src[i]!, src[i + 1]!, 0.75, 0.25);
        pts[wi++] = cut(src[i]!, src[i + 1]!, 0.25, 0.75);
      }
      pts[wi++] = normPoint(src[m - 1]);
      pts.length = wi;
      n = m;
      return pts;
    },
    reset(): void { pts = []; n = 0; },
    points(): InkPoint[] { return pts; },
    sourceCount(): number { return n; },
  };
}

/* ---------- drawStroke ---------- */

interface PreparedStroke {
  pts: InkPoint[];
  closed: boolean;
  dashed: boolean;
}

/** Punkt-Aufbereitung, identisch fuer Canvas (drawStroke) und SVG (strokeToSvgPath). */
function prepareStroke(s: InkStroke): PreparedStroke {
  const rawPoints = s.points || [];
  let pts: InkPoint[] = rawPoints;
  const closed = !!s.closed || (!!s.fill && rawPoints.length > 2);
  const dashed = !!(s.dash && s.dash.length);
  // Cleaner-Look: Punkte vor dem Rendern leicht glaetten (Chaikin, 1x),
  // aber Altbestand/Shapes unverfaelscht lassen bei closed/fill/dash.
  // `presmoothed`: die Punkte sind bereits geglaettet (liveStroke), sonst
  // wuerde der Renderer sie ein zweites Mal glaetten.
  if (!s.presmoothed && !closed && !dashed && rawPoints.length >= 3) {
    try { pts = chaikinSmooth(rawPoints, 1); } catch { pts = rawPoints; }
  }
  return { pts, closed, dashed };
}

export function drawStroke(c: InkContext, s: InkStroke): void {
  if (!s.points || !s.points.length) return;
  c.save();
  c.strokeStyle = s.color;
  c.lineWidth = s.size;
  c.lineCap = 'round';
  c.lineJoin = 'round';
  if (s.tool === 'marker') { c.globalAlpha = 0.35; c.globalCompositeOperation = 'multiply'; }
  if (s.alpha != null && s.alpha < 1) c.globalAlpha *= s.alpha;
  if (s.dash && s.dash.length) { try { c.setLineDash(s.dash); } catch { /* ignore */ } }

  const { pts, closed, dashed } = prepareStroke(s);

  // Pressure-Stift: Punkte mit p -> segweise variable Breite (round caps),
  // gerendert als Midpoint-Quadratics statt LineTo-Polygon (cleaner, ruhiger);
  // Punkte ohne p (Altbestand, Shapes, Fills, Dashes) -> single size wie bisher.
  const usePressure = !closed && !dashed && pts.some(q => q && typeof q.p === 'number');
  if (usePressure) {
    // Mapping: base * (0.35 + 0.9 * p), geclampt auf 0.5x..3x der Basis.
    const wOf = (q: InkPoint): number => pressureWidth(s.size, normalizePressure(q.p));
    if (pts.length === 1) {
      c.fillStyle = s.color;
      c.beginPath();
      c.arc(pts[0]!.x, pts[0]!.y, wOf(pts[0]!) / 2, 0, 7);
      c.fill();
      c.restore();
      return;
    }
    if (pts.length === 2) {
      c.lineWidth = (wOf(pts[0]!) + wOf(pts[1]!)) / 2;
      c.beginPath();
      c.moveTo(pts[0]!.x, pts[0]!.y);
      c.lineTo(pts[1]!.x, pts[1]!.y);
      c.stroke();
      c.restore();
      return;
    }
    // Midpoint-Quadratics mit variabler Breite: pro Segment ein Pfad,
    // Breite = Mittel der Endpunkt-Breiten (weich, ohne Stufen).
    let prevMx = (pts[0]!.x + pts[1]!.x) / 2;
    let prevMy = (pts[0]!.y + pts[1]!.y) / 2;
    c.lineWidth = (wOf(pts[0]!) + wOf(pts[1]!)) / 2;
    c.beginPath();
    c.moveTo(pts[0]!.x, pts[0]!.y);
    c.lineTo(prevMx, prevMy);
    c.stroke();
    for (let i = 1; i < pts.length - 1; i++) {
      const mx = (pts[i]!.x + pts[i + 1]!.x) / 2;
      const my = (pts[i]!.y + pts[i + 1]!.y) / 2;
      c.lineWidth = (wOf(pts[i]!) + wOf(pts[i + 1]!)) / 2;
      c.beginPath();
      c.moveTo(prevMx, prevMy);
      c.quadraticCurveTo(pts[i]!.x, pts[i]!.y, mx, my);
      c.stroke();
      prevMx = mx;
      prevMy = my;
    }
    c.restore();
    return;
  }

  // Ohne Pressure: ebenfalls Midpoint-Quadratics (sichtbar runder als LineTo).
  if (!closed && !dashed && pts.length > 2) {
    c.beginPath();
    c.moveTo(pts[0]!.x, pts[0]!.y);
    c.lineTo((pts[0]!.x + pts[1]!.x) / 2, (pts[0]!.y + pts[1]!.y) / 2);
    for (let i = 1; i < pts.length - 1; i++) {
      c.quadraticCurveTo(pts[i]!.x, pts[i]!.y, (pts[i]!.x + pts[i + 1]!.x) / 2, (pts[i]!.y + pts[i + 1]!.y) / 2);
    }
    c.lineTo(pts[pts.length - 1]!.x, pts[pts.length - 1]!.y);
    c.stroke();
    c.restore();
    return;
  }

  c.beginPath();
  c.moveTo(pts[0]!.x, pts[0]!.y);
  for (let i = 1; i < pts.length; i++) c.lineTo(pts[i]!.x, pts[i]!.y);
  if (pts.length === 1) {
    c.fillStyle = s.color;
    c.beginPath();
    c.arc(pts[0]!.x, pts[0]!.y, s.size / 2, 0, 7);
    c.fill();
  } else {
    if (closed) c.closePath();
    if (s.fill) {
      c.fillStyle = s.fill;
      const ga = c.globalAlpha;
      c.globalAlpha = ga * (s.fillAlpha == null ? 1 : s.fillAlpha);
      c.fill();
      c.globalAlpha = ga;
    }
    c.stroke();
  }
  c.restore();
}

/* ---------- strokeToSvgPath (rein, no-DOM) ---------- */

/** Zahl fuer SVG-Path-Daten: numerisch normalisiert, nicht-endlich -> 0. */
function fmt(n: number): string {
  const v = num(n);
  return isFinite(v) ? String(v) : '0';
}

/**
 * Liefert SVG-Path-Daten (`d`) fuer den Strich – pure Funktion, kein DOM.
 *
 * Gleiche Punkt-Aufbereitung wie drawStroke: leer -> ''; normalisierte
 * Punkte; Chaikin-1x-Glaettung wenn `!presmoothed && !closed && !dash &&
 * punkte>=3`; `closed` (`closed || (fill && punkte>2)`); Dash-Auswahl
 * (gestrichelt -> keine Glaettung, keine Midpoint-Quadratics, Polylinie).
 * Geometrie wie der Canvas-Nicht-Druck-Pfad: Midpoint-Quadratics
 * (M p0 L mid Q p1 mid ... L last) wenn `!closed && !dash && punkte>2`,
 * sonst Polylinie + 'Z' bei closed. Einzelpunkt -> degenerierter Punkt
 * 'M x y L x y' (renderbar als Rundkappen-Punkt bzw. Fuellpunkt).
 *
 * Druck-BREITE (0.35+0.9p, 0.5..3x), Alpha, Marker-Compositing, Dash-Muster
 * und Fill/FillAlpha sind Style, NICHT Teil von `d`, und werden nicht
 * emittiert; die `d`-Ausgabe ist die Centerline im Nicht-Druck-Modus.
 */
export function strokeToSvgPath(stroke: InkStroke): string {
  if (!stroke || !stroke.points || !stroke.points.length) return '';
  const s = stroke;
  const { pts, closed, dashed } = prepareStroke(s);
  if (!pts.length) return '';

  const p0 = pts[0]!;
  const px = (pt: InkPoint): string => fmt(pt.x);
  const py = (pt: InkPoint): string => fmt(pt.y);
  const mx2 = (a: InkPoint, b: InkPoint): string => fmt((num(a.x) + num(b.x)) / 2);
  const my2 = (a: InkPoint, b: InkPoint): string => fmt((num(a.y) + num(b.y)) / 2);

  // Einzelpunkt: Canvas malt einen gefuellten Kreis; `d`-Aequivalent ist ein
  // degenerierter Punkt (Rundkappe rendert einen Punkt; fill faerbt ihn).
  if (pts.length === 1) {
    return `M ${px(p0)} ${py(p0)} L ${px(p0)} ${py(p0)}`;
  }

  if (!closed && !dashed && pts.length > 2) {
    const parts: string[] = [`M ${px(p0)} ${py(p0)}`, `L ${mx2(p0, pts[1]!)} ${my2(p0, pts[1]!)}`];
    for (let i = 1; i < pts.length - 1; i++) {
      const pi = pts[i]!;
      const pn = pts[i + 1]!;
      parts.push(`Q ${px(pi)} ${py(pi)} ${mx2(pi, pn)} ${my2(pi, pn)}`);
    }
    const last = pts[pts.length - 1]!;
    parts.push(`L ${px(last)} ${py(last)}`);
    return parts.join(' ');
  }

  const parts: string[] = [`M ${px(p0)} ${py(p0)}`];
  for (let i = 1; i < pts.length; i++) parts.push(`L ${px(pts[i]!)} ${py(pts[i]!)}`);
  if (closed) parts.push('Z');
  return parts.join(' ');
}
