/* Federwerk – Page-Flow (Continuous Scroll: alle Seiten in einem Scroll-Container).
 *
 * DOM-freie, testbare Layout-Logik. Das DOM-Glue (Slots bauen, Seiten mounten,
 * Scrollposition -> aktive Seite) lebt in app.js – hier nur reine Funktionen.
 *
 * Modell: die Seiten liegen untereinander in einem Stack mit Luecke `gap`.
 * Slot i hat die Hoehe heights[i] und beginnt bei tops[i]. Der Scroll-Container
 * zeigt [scrollTop, scrollTop + viewH]. `lead` ist die Fokuslinie: die Seite, die
 * sie schneidet, ist die gelesene/aktive Seite.
 *
 * TypeScript-ESM-Port von js/pageflow.js (GrimoirePageFlow). Reine Geometrie.
 */

export const PAGE_GAP = 18;
export const PAGE_LEAD = 12; // Fokuslinie nahe der Oberkante des Sichtbereichs
export const PAGE_OVERSCAN = 600;

/** Stack-Geometrie aus Seitenhoehen (siehe buildLayout). */
export interface Layout {
  count: number;
  gap: number;
  tops: number[];
  heights: number[];
  height: number;
}

/** Sichtbares Slot-Fenster inkl. Overscan (start..end inklusive; leer: start 0, end -1). */
export interface WindowRange {
  start: number;
  end: number;
}

function num(v: unknown, fb: number): number {
  const n = Number(v);
  return isFinite(n) ? n : fb;
}

export function clamp(v: number, lo: number, hi: number): number {
  if (!(hi >= lo)) return lo;
  return v < lo ? lo : v > hi ? hi : v;
}

/* Seitenhoehen normalisieren: positive Zahlen, Rest faellt auf 1 zurueck,
 * damit ein kaputter Seitenwert das Layout nicht mit NaN zerstoert. */
function normalizeHeights(heights: ArrayLike<number> | null | undefined): number[] {
  const out: number[] = [];
  if (!heights || typeof heights.length !== 'number') return out;
  for (let i = 0; i < heights.length; i++) {
    const h = num(heights[i], 0);
    out.push(h > 0 ? h : 1);
  }
  return out;
}

/* Stack-Geometrie aus Seitenhoehen. Zurueck:
 * { count, gap, tops: number[], height, heights: number[] }
 * height = Summe Hoehen + (count-1)*gap, nie negativ. */
export function buildLayout(
  heights: ArrayLike<number> | null | undefined,
  gap?: number,
): Layout {
  const hs = normalizeHeights(heights);
  let g = num(gap, PAGE_GAP);
  if (!(g >= 0)) g = PAGE_GAP;
  const tops: number[] = [];
  let y = 0;
  for (let i = 0; i < hs.length; i++) {
    tops.push(y);
    y += hs[i]!;
    if (i < hs.length - 1) y += g;
  }
  return { count: hs.length, gap: g, tops, heights: hs, height: hs.length ? y : 0 };
}

export function maxScrollOf(layout: Layout | null | undefined, viewH: number): number {
  const l = layout || buildLayout([]);
  return Math.max(0, l.height - Math.max(0, num(viewH, 0)));
}

/* Groesster gueltiger Scroll-Offset (Rand: ganz oben / ganz unten). */
export function clampScroll(
  scrollTop: number,
  layout: Layout | null | undefined,
  viewH: number,
): number {
  const v = num(scrollTop, 0);
  return clamp(v, 0, maxScrollOf(layout, viewH));
}

/* Welche Seite gilt als gelesen/aktiv?
 * Erste Seite, deren Unterkante die Fokuslinie (scrollTop + lead) noch nicht
 * passiert hat – also die oberste sichtbare Seite.
 * Sonderfall Anschlag: steht der Scroll-Container ganz unten (letzte Seite
 * passt nicht mehr auf den Sichtbereich), ist die Fokuslinie praktisch in
 * der letzten Seite, zeigt aber noch die davor. Dann gilt die letzte Seite
 * als aktiv – sonst zeigte die Statuszeile am Dokumentende "Seite 9/12".
 * Ohne Scrollbereich (alles passt auf einen Blick) bleibt Seite 0 aktiv.
 * -1 bei leerem Stack. */
export function pageFromScroll(
  layout: Layout | null | undefined,
  scrollTop: number,
  viewH: number,
  lead?: number,
): number {
  const l = layout || buildLayout([]);
  if (!l.count) return -1;
  const top = clampScroll(scrollTop, l, viewH);
  let ld = num(lead, PAGE_LEAD);
  if (!(ld >= 0)) ld = PAGE_LEAD;
  const line = top + ld;
  const maxScroll = maxScrollOf(l, viewH);
  const atBottom = maxScroll > 0 && top >= maxScroll;
  // Erste Seite, die die Linie noch nicht ganz passiert hat.
  for (let i = 0; i < l.count; i++) {
    if (l.tops[i]! + l.heights[i]! > line) return atBottom ? l.count - 1 : i;
  }
  return l.count - 1; // Fokus unterhalb des Stacks: letzte Seite
}

/* Sichtbarer Slot-Bereich inkl. Overscan (Vorab-Rendern beim Scrollen).
 * Leeres Fenster, wenn nichts gemountet werden soll. */
export function windowRange(
  layout: Layout | null | undefined,
  scrollTop: number,
  viewH: number,
  overscan?: number,
): WindowRange {
  const l = layout || buildLayout([]);
  if (!l.count) return { start: 0, end: -1 };
  const top = clampScroll(scrollTop, l, viewH);
  const h = Math.max(0, num(viewH, 0));
  const os = Math.max(0, num(overscan, PAGE_OVERSCAN));
  const from = top - os;
  const to = top + h + os;
  let start = l.count - 1;
  let end = 0;
  let seen = false;
  for (let i = 0; i < l.count; i++) {
    const b = l.tops[i]! + l.heights[i]!;
    // Strikt: eine Seite, die genau am Rand endet/beginnt, hat keinen
    // sichtbaren Pixel und gehoert nicht ins Mount-Fenster.
    if (b <= from) continue; // komplett ueberhalb -> spaeter
    if (l.tops[i]! >= to) break; // komplett unterhalb -> fertig
    if (!seen) { start = i; seen = true; }
    end = i;
  }
  if (!seen) {
    // Alles ausserhalb (z.B. wildly ueber den Anschlag hinaus): naechste Seite.
    const idx = pageFromScroll(l, top, h, 0);
    return { start: idx, end: idx };
  }
  return { start, end };
}

/* Index der Seite, die den Sichtbereich "am staerksten" fuellt – Basis fuer
 * Tastatur-Navigation (Bild auf/ab) und Sprungziele. Bei Gleichstand gewinnt
 * die oberste sichtbare Seite. */
export function dominantPageIndex(
  layout: Layout | null | undefined,
  scrollTop: number,
  viewH: number,
): number {
  const l = layout || buildLayout([]);
  if (!l.count) return -1;
  const top = clampScroll(scrollTop, l, viewH);
  const h = Math.max(0, num(viewH, 0));
  let best = -1;
  let bestOv = 0;
  for (let i = 0; i < l.count; i++) {
    const s = l.tops[i]!;
    const e = l.tops[i]! + l.heights[i]!;
    const ov = Math.min(e, top + h) - Math.max(s, top);
    if (ov > bestOv) { bestOv = ov; best = i; }
  }
  return best < 0 ? 0 : best;
}

/* Scroll-Offset, damit Seite `index` an der Fokuslinie landet, geklemmt auf
 * den zulaessigen Bereich. Unveraendert, wenn index ausserhalb liegt. */
export function offsetForPage(
  layout: Layout | null | undefined,
  index: number,
  viewH: number,
  lead?: number,
): number {
  const l = layout || buildLayout([]);
  if (!l.count) return 0;
  const i = Math.floor(num(index, -1));
  if (!(i >= 0) || i >= l.count) return clampScroll(0, l, viewH);
  let ld = num(lead, PAGE_LEAD);
  if (!(ld >= 0)) ld = PAGE_LEAD;
  return clampScroll(l.tops[i]! - ld, l, viewH);
}

/* Nachbar-Index ohne Wrap (Kanten liefern null) – Tastatur-Blaettern. */
export function neighborIndex(pos: number, dir: number, total: number): number | null {
  const p = Math.floor(num(pos, -1));
  const t = Math.floor(num(total, 0));
  const d = dir > 0 ? 1 : dir < 0 ? -1 : 0;
  if (!(p >= 0) || !(t > 0) || d === 0) return null;
  const clampedPos = p >= t ? t - 1 : p;
  const next = clampedPos + d;
  if (next < 0 || next >= t) return null;
  return next;
}
