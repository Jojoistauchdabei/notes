/* Federwerk – Import-als-neue-Seite Helfer (SPEC-32 + SPEC-15, ohne Cloud).
 *
 * Reine, DOM-freie Helfer für Bild-/PDF-Import als neue Seite(n).
 * TypeScript-ESM-Port von js/pages-import.js (vorher global `PagesImport` +
 * Node-`module.exports`; hier reines ESM, kein `window`, kein `document`).
 * - Kein Build nötig; Tests importieren dieses Modul direkt.
 * - DOM-Flows (Canvas-Resize, pdf.js-Render, Blob-Store, Navigation) leben in
 *   js/app.js (importImageAsNewPage, importPdfAsNewPages, Handler) und nutzen
 *   diese Helfer.
 * - Bild-Kompression (`compressImageDataUrl`, `FederwerkOptimize`) ist bewusst
 *   NICHT Teil dieses Moduls ("image compression separate", DOM-frei hier).
 */

/* ---------- Seitenformate: unterschiedlich große Seiten in einem Dokument ----------
 * Jede Seite darf optional `size = { w, h }` tragen (Canvas-Einheiten).
 * Fehlt size (oder ungültig) -> Default A4-Hoch (1000×1414), d. h. Altbestand
 * und GoodNotes-Importe (fix auf A4 gemappt) bleiben unverändert.
 * Breite 1000 = Referenz (Stiftstärken/Fonts wie bisher); Bild-/PDF-Seiten
 * übernehmen ihr natives Seitenverhältnis bei Breite 1000. */

/** Seitenmaße in Canvas-px. */
export interface PageSize { w: number; h: number }

/** Preset-Key in PAGE_FORMATS. */
export type PageFormatKey = 'a4p' | 'a4l' | 'square';

const PAGE_DEFAULT_W = 1000;
const PAGE_DEFAULT_H = 1414;
const PAGE_MIN_EDGE = 200;
const PAGE_MAX_EDGE = 2400;

export const PAGE_FORMATS: Record<PageFormatKey, PageSize> = {
  a4p: { w: 1000, h: 1414 },
  a4l: { w: 1414, h: 1000 },
  square: { w: 1000, h: 1000 },
};

/** Hinweis für Offline-Fallback-HTML (SPEC-15 PDF-Hintergrund). */
export const OFFLINE_PHRASE = 'PDF-Hintergrund offline nicht ladbar';

/* size sanitizen -> {w,h} | null (null = Default A4-Hoch, wird nicht
 * persistiert, damit alte Exporte/Leser unverändert funktionieren).
 * Strings werden als Preset-Key aus PAGE_FORMATS aufgelöst; unbekannte
 * Strings -> null. Zahlen werden gerundet, auf 200..2400 geclampt.
 * Exakter Default (1000×1414) -> null (kein Ballast im State). */
export function sanitizePageSize(v: unknown): PageSize | null {
  if (v == null) return null;
  let val: unknown = v;
  if (typeof val === 'string') {
    const preset = (PAGE_FORMATS as Record<string, PageSize | undefined>)[val];
    if (preset) val = preset;
    else return null;
  }
  if (!val || typeof val !== 'object') return null;
  const rec = val as { w?: unknown; h?: unknown };
  let w = Math.round(Number(rec.w));
  let h = Math.round(Number(rec.h));
  if (!isFiniteNum(w) || !isFiniteNum(h)) return null;
  w = Math.min(PAGE_MAX_EDGE, Math.max(PAGE_MIN_EDGE, w));
  h = Math.min(PAGE_MAX_EDGE, Math.max(PAGE_MIN_EDGE, h));
  // Exakter Default -> null (kein Ballast im State)
  if (w === PAGE_DEFAULT_W && h === PAGE_DEFAULT_H) return null;
  return { w, h };
}

/* Effektive Maße einer Seite (immer gültig, nie null). */
export function pageDims(page: { size?: unknown } | null | undefined): PageSize {
  const s = sanitizePageSize(page ? page.size : null);
  if (s) return s;
  return { w: PAGE_DEFAULT_W, h: PAGE_DEFAULT_H };
}

/* Natives Bild-/PDF-Seitenverhältnis als Seitengröße (Breite normiert 1000).
 * Ungültige/nicht-positive Eingaben -> null. */
export function sizeForImage(natW: number, natH: number): PageSize | null {
  const w = Number(natW);
  const h = Number(natH);
  if (!isFiniteNum(w) || !isFiniteNum(h) || w <= 0 || h <= 0) return null;
  return sanitizePageSize({ w: PAGE_DEFAULT_W, h: Math.round(PAGE_DEFAULT_W * h / w) });
}

/** Punkt-artiges Objekt (x/y Zahlen, Rest bleibt erhalten). */
export interface StrokePoint { x: number; y: number; [key: string]: unknown }

/** Stroke-artiges Objekt; unbekannte Felder bleiben erhalten. */
export interface RetargetStroke {
  size?: number;
  dash?: unknown[];
  points?: unknown[];
  [key: string]: unknown;
}

/* Strokes beim Formatwechsel proportional umrechnen (Inhalt bleibt sichtbar).
 * Rein: gibt neue Array-Struktur zurück (Punkte kopiert, Rest per Referenz
 * übernommen; Strokes ohne `points`-Array bleiben unverändert, ebenso die
 * eigene Referenz, wenn nichts zu skalieren ist: sx===1 && sy===1 oder
 * ungültige from/to-Maße -> Original-Referenz; Nicht-Arrays -> unverändert).
 * Punkte: x/y × sx/sy, gerundet auf 0.1; `size` × (sx+sy)/2 gerundet auf
 * 2 Nachkommastellen, min 0.5; `dash`-Zahlen ebenso (min 0); ungültige
 * Werte bleiben unangetastet.
 * from/to: {w,h} (pageDims-Ergebnisse); identisch -> Original-Referenz. */
export function retargetStrokes(
  strokes: RetargetStroke[] | unknown,
  from: { w?: unknown; h?: unknown } | null | undefined,
  to: { w?: unknown; h?: unknown } | null | undefined,
): RetargetStroke[] | unknown {
  if (!Array.isArray(strokes)) return strokes;
  const fw = Number(from && from.w);
  const fh = Number(from && from.h);
  const tw = Number(to && to.w);
  const th = Number(to && to.h);
  if (!isFiniteNum(fw) || !isFiniteNum(fh) || !isFiniteNum(tw) || !isFiniteNum(th) || fw <= 0 || fh <= 0) return strokes;
  const sx = tw / fw;
  const sy = th / fh;
  if (sx === 1 && sy === 1) return strokes;
  return (strokes as RetargetStroke[]).map((s) => {
    if (!s || !Array.isArray(s.points)) return s;
    const size = (typeof s.size === 'number' && isFinite(s.size) && s.size > 0)
      ? Math.max(0.5, Math.round(s.size * (sx + sy) / 2 * 100) / 100) : s.size;
    const dash = Array.isArray(s.dash) && s.dash.length
      ? s.dash.map((d) => (typeof d === 'number' && isFinite(d)) ? Math.max(0, Math.round(d * (sx + sy) / 2 * 100) / 100) : d)
      : s.dash;
    const out: RetargetStroke = Object.assign({}, s, {
      points: s.points.map((p) => (isPointNum(p)
        ? Object.assign({}, p, { x: Math.round(p.x * sx * 10) / 10, y: Math.round(p.y * sy * 10) / 10 })
        : p)),
    });
    if (size !== s.size) out.size = size!;
    if (dash !== s.dash) out.dash = dash!;
    return out;
  });
}

function isPointNum(p: unknown): p is StrokePoint {
  return !!p && typeof (p as StrokePoint).x === 'number' && typeof (p as StrokePoint).y === 'number';
}

/* Canvas-Backing (Gerätepixel) für Seitengröße: dpr gedeckelt, damit große
 * Formate nicht den GPU-Speicher sprengen (Ziel: <= ~9 MP pro Canvas).
 * Ungültige Maße -> Default-A4; dpr ungültig/<=0 -> 1; dpr max 2;
 * bei Überschreiten des ~9-MP-Budgets dpr auf 0.25-Schritte abgerundet,
 * min 0.5; Ausgabe-Pixel >= 1. */
export interface Backing { w: number; h: number; dpr: number }

export function backingForPage(w: number, h: number, deviceDpr?: number): Backing {
  let ww = Number(w);
  let hh = Number(h);
  if (!isFiniteNum(ww) || !isFiniteNum(hh) || ww <= 0 || hh <= 0) { ww = PAGE_DEFAULT_W; hh = PAGE_DEFAULT_H; }
  let dpr = Number(deviceDpr);
  if (!isFiniteNum(dpr) || dpr <= 0) dpr = 1;
  dpr = Math.min(2, dpr);
  const cap = Math.sqrt(9000000 / (ww * hh));
  if (cap < dpr) dpr = Math.max(0.5, Math.floor(cap * 4) / 4);
  return { w: Math.max(1, Math.round(ww * dpr)), h: Math.max(1, Math.round(hh * dpr)), dpr };
}

/* Contain-Fit: Quelle proportional in Ziel-Rechteck einpassen (z. B. Canvas).
 * Gibt { w, h, scale, dx, dy } zurück (dx/dy = zentrierte Offsets im Ziel).
 * Skaliert auch hoch (für Thumbnails); ungültige Eingaben -> Nullen. */
export interface ContainSize { w: number; h: number; scale: number; dx: number; dy: number }

export function calcContainSize(srcW: number, srcH: number, dstW: number, dstH: number): ContainSize {
  if (!isFiniteNum(srcW) || !isFiniteNum(srcH) || srcW <= 0 || srcH <= 0 ||
      !isFiniteNum(dstW) || !isFiniteNum(dstH) || dstW <= 0 || dstH <= 0) {
    return { w: 0, h: 0, scale: 0, dx: 0, dy: 0 };
  }
  const scale = Math.min(dstW / srcW, dstH / srcH);
  const w = srcW * scale;
  const h = srcH * scale;
  return { w, h, scale, dx: (dstW - w) / 2, dy: (dstH - h) / 2 };
}

function isFiniteNum(n: unknown): n is number {
  return typeof n === 'number' && isFinite(n);
}

function genId(): string {
  try {
    const u = (globalThis as { uid?: unknown }).uid;
    if (typeof u === 'function') return (u as () => string)();
  } catch { /* ignore, Fallback unten */ }
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

/* Neues leeres Seitenmodell (Ink leer, Layer-Trennung: bg separat).
 * opts: undefined | string (wird als id genutzt, leer -> generieren)
 *     | { id?, bg?, title?, size? } (title wird als optionales Label abgelegt,
 *       NICHT als Textbox – Ink bleibt leer; size = {w,h} oder Preset-Key,
 *       null/Default = A4-Hoch und wird nicht persistiert). */
export interface NewPageOptions {
  id?: string;
  bg?: string | null;
  title?: string;
  size?: unknown;
}

/** Leeres Seitenmodell; `size` nur gesetzt, wenn sanitizePageSize != null;
 *  `title` nur gesetzt, wenn nicht-leerer String. */
export interface NewPageModel {
  id: string;
  strokes: unknown[];
  texts: unknown[];
  images: unknown[];
  bg: string | null;
  size?: PageSize;
  title?: string;
}

export function buildNewPageModel(opts?: string | NewPageOptions | null): NewPageModel {
  let id: string | null = null;
  let bg: string | null = null;
  let title: string | null = null;
  let size: PageSize | null = null;
  if (typeof opts === 'string') {
    if (opts) id = opts;
  } else if (opts && typeof opts === 'object') {
    if (typeof opts.id === 'string' && opts.id) id = opts.id;
    if (typeof opts.bg === 'string' && opts.bg) bg = opts.bg;
    else if (opts.bg == null) bg = null;
    if (typeof opts.title === 'string' && opts.title) title = opts.title;
    if (opts.size != null) size = sanitizePageSize(opts.size);
  }
  const page: NewPageModel = { id: id || genId(), strokes: [], texts: [], images: [], bg };
  if (size) page.size = size;
  if (title) page.title = title;
  return page;
}

/* Seitenbereich-Parser für PDF-Import („1-3,5", „2", „ 1 - 2 , 5 ").
 * - rangeStr leer/null -> alle Seiten 1..total
 * - Bereiche inklusiv, gedreht („3-1") wird normalisiert
 * - ungültige Tokens werden ignoriert, Ergebnis sortiert + deduped,
 *   auf 1..total geclampt. total<=0 -> []. */
export function parsePageRange(rangeStr: string | null | undefined, totalPages: number): number[] {
  let total = Math.floor(Number(totalPages));
  if (!isFiniteNum(total) || total <= 0) return [];
  if (rangeStr == null || String(rangeStr).trim() === '') {
    const all: number[] = [];
    for (let i = 1; i <= total; i++) all.push(i);
    return all;
  }
  const out = new Set<number>();
  const parts = String(rangeStr).split(',');
  for (let raw of parts) {
    raw = raw.trim();
    if (!raw) continue;
    const mRange = /^(\d+)\s*-\s*(\d+)$/.exec(raw);
    if (mRange) {
      let a = parseInt(mRange[1]!, 10);
      let b = parseInt(mRange[2]!, 10);
      if (!isFinite(a) || !isFinite(b)) continue;
      if (a > b) { const t = a; a = b; b = t; }
      for (let n = a; n <= b; n++) {
        if (n >= 1 && n <= total) out.add(n);
      }
      continue;
    }
    const mSingle = /^(\d+)$/.exec(raw);
    if (mSingle) {
      const n = parseInt(mSingle[1]!, 10);
      if (n >= 1 && n <= total) out.add(n);
      continue;
    }
    // Rest (z. B. „abc", „-", „2-") tolerant ignorieren
  }
  return Array.from(out).sort((x, y) => x - y);
}

const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/* Hinweis-HTML für Offline-Fallback (enthält OFFLINE_PHRASE).
 * Suffix "(<fileName>, Seite <pageNo>)" wird HTML-escaped; die Phrase nicht. */
export function offlinePdfFallbackHtml(fileName?: string | null, pageNo?: number | string | null): string {
  const bits: string[] = [];
  if (fileName) bits.push(String(fileName));
  if (pageNo != null) bits.push('Seite ' + pageNo);
  const suffix = bits.length ? ' (' + bits.join(', ') + ')' : '';
  const e = String(suffix).replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]!);
  return '<p><i>' + OFFLINE_PHRASE + e + ' – pdf.js konnte nicht geladen werden.</i></p>';
}

/* Statuszeilen-Text für sequentiellen PDF-Import. */
export function pdfImportStatus(done: number, total: number, fileName?: string | null): string {
  const name = fileName ? ' ' + String(fileName) : '';
  return 'Importiere PDF' + name + ' – Seite ' + done + '/' + total + ' …';
}

/* ---------- Dokument-in-Dokument-Import (Seiten übernehmen) ----------
 * clonePagesForImport(sourcePages, wanted): tiefe Kopie mit frischen IDs
 * (Strokes/Texte/Bilder/bg bleiben erhalten, blob:-Refs werden geteilt –
 * kein Byte-Copy nötig, Store-GC gibt es in V1 nicht).
 * wanted: null/undefined = alle; sonst Liste von 1-basierten Seiten-Nr.
 * (gefloort, NaN/ungültig verworfen, auf 1..len geclampt, sortiert, deduped;
 * leeres Array -> alle Seiten).
 * buildTemplatePage(sourcePage): "saubere" Kopie OHNE Handschrift
 * (strokes), OHNE Textfelder (texts), OHNE Marker – Marker sind Strokes
 * mit tool==='marker', werden also mit strokes entfernt. Übrig bleibt
 * nur das Struktur-Gerüst: id neu, bg übernommen, images leer.
 * (Bilder-Overlays zählen als Inhalt, nicht als Vorlage – bewusst leer.) */

/** Kopierte Seite; alle Original-Felder bleiben erhalten, id neu vergeben,
 *  strokes/texts/images garantiert Arrays, bg gesetzt, size sanitisiert. */
export interface ImportedPage {
  id: string;
  strokes: unknown[];
  texts: unknown[];
  images: unknown[];
  bg: string | null;
  size?: PageSize;
  [key: string]: unknown;
}

export function clonePagesForImport(sourcePages: unknown, wanted?: unknown): ImportedPage[] {
  if (!Array.isArray(sourcePages)) return [];
  const pages = sourcePages as unknown[];
  let idxs: number[];
  if (Array.isArray(wanted) && wanted.length) {
    const set = new Set<number>(
      wanted
        .map((n) => Math.floor(Number(n)))
        .filter((n) => isFinite(n) && n >= 1 && n <= pages.length),
    );
    idxs = Array.from(set).sort((a, b) => a - b).map((n) => n - 1);
  } else {
    idxs = pages.map((_, i) => i);
  }
  return idxs.map((i) => {
    const src = pages[i] || { strokes: [], texts: [], images: [], bg: null };
    let copy: Record<string, unknown>;
    try {
      copy = JSON.parse(JSON.stringify(src)) as Record<string, unknown>;
    } catch {
      copy = { strokes: [], texts: [], images: [], bg: null };
    }
    copy.id = genId();
    if (!Array.isArray(copy.strokes)) copy.strokes = [];
    if (!Array.isArray(copy.texts)) copy.texts = [];
    if (!Array.isArray(copy.images)) copy.images = [];
    if (typeof copy.bg !== 'string') copy.bg = copy.bg || null;
    // Seitenformat übernehmen (fremde/ungültige Werte -> Default/A4)
    const cSize = sanitizePageSize(copy.size);
    if (cSize) copy.size = cSize;
    else delete copy.size;
    // Neue IDs für Textfelder/Bilder; Strokes brauchen keine (anonyme Punkte).
    (copy.texts as unknown[]).forEach((t) => { (t as Record<string, unknown>).id = genId(); });
    (copy.images as unknown[]).forEach((im) => { (im as Record<string, unknown>).id = genId(); });
    return copy as ImportedPage;
  });
}

/** "Saubere" Vorlage: nur Struktur-Gerüst; id neu; bg übernommen
 *  (nur String, sonst null); Seitenformat übernommen (sonst wäre sie kein
 *  Abbild der Seite); strokes/texts/images leer (Marker sind Strokes und
 *  fallen mit strokes raus; Bilder-Overlays zählen als Inhalt, nicht Vorlage). */
export function buildTemplatePage(sourcePage: unknown): NewPageModel {
  const src = (sourcePage && typeof sourcePage === 'object')
    ? sourcePage as { bg?: unknown; size?: unknown }
    : null;
  const page = buildNewPageModel({});
  page.bg = (src && typeof src.bg === 'string') ? src.bg : null;
  // Vorlage übernimmt das Seitenformat (sonst wäre sie kein Abbild der Seite)
  const size = sanitizePageSize(src ? src.size : null);
  if (size) page.size = size;
  page.strokes = [];
  page.texts = [];
  page.images = [];
  return page;
}
