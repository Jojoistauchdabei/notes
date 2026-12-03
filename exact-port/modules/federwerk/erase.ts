// Federwerk SPEC-25 – reine Helfer für Highlighter & Radierer (kein DOM, kein Build).
//
// TypeScript-ESM-Port von js/erase.js (GrimoireErase). Keine Abhängigkeiten,
// keine DOM-Referenzen. In den Original-Node-Tests per require() nutzbar,
// jetzt als ESM-Modul: `import { filterStrokesForErase } from './erase.ts'`.
//
// Offene SPEC-25-Entscheidung "Stroke-Modus vs. Standard": umgesetzt als
// eraserMode 'precision' (Teil-Löschung: nur getroffene Punkte entfernen) vs.
// 'standard'/'stroke' (ganzer Stroke bei Berührung). Persistiert zusammen mit
// dem Toggle "Nur Highlighter" unter localStorage-Key 'grimoireEraserMode'.

// Marker-Konstanten (vgl. drawStroke in js/app.js): Alpha 0.35 + Multiply,
// damit Doppel-Übermalung nicht über 0.35 hinaus abdunkelt.
export const MARKER_ALPHA = 0.35
export const MARKER_COMPOSITE = 'multiply'

export const ERASER_LS_KEY = 'grimoireEraserMode'

export const ERASER_RADII = { precision: 6, standard: 12, stroke: 14 } as const

/** Spezieller Radierer-Modus. Unbekannte Strings fallen auf 'standard' zurück. */
export type EraseMode = keyof typeof ERASER_RADII

// Scribble-Erkennung: >=2 Richtungswechsel auf X innerhalb 400ms, kleiner Radius ~40px.
export const SCRIBBLE_MIN_CHANGES = 2
export const SCRIBBLE_WINDOW_MS = 400
export const SCRIBBLE_RADIUS = 40
export const SCRIBBLE_MIN_DX = 4

// Undo-Gesten: Tap-Dauer <300ms, kaum Bewegung (<12px), sonst Pinch-Zoom-Verdacht.
export const GESTURE_MAX_DURATION_MS = 300
export const GESTURE_MAX_MOVE_PX = 12

/** 2D-Punkt. */
export interface ErasePoint { x: number; y: number }

/** Punkt eines Scribble-Trails ({x,y,t}). */
export interface ScribblePoint extends ErasePoint { t: number }

/**
 * Stroke, so weit der Radierer ihn liest. Alle Felder sind optional außer den
 * Punkten-Lesarten, die zur Laufzeit geprüft werden (Array.isArray). Zusätzliche
 * Felder bleiben zur Laufzeit erhalten (Precision-Kopien kopieren alle eigenen Felder).
 * Rückwärtskompatibel: alte Strokes ohne tool-Flag gelten als Pen.
 */
export interface EraseStroke {
  tool?: string
  highlighter?: boolean
  size?: number
  points?: ErasePoint[]
  closed?: boolean
  fill?: string | null
}

/** Optionen für filterStrokesForErase. */
export interface FilterStrokesForEraseOptions {
  mode?: string
  highlighterOnly?: boolean
}

/** Optionen für isScribbleGesture. */
export interface ScribbleOptions {
  minChanges?: number
  windowMs?: number
  radius?: number
  minDx?: number
}

/** Optionen für collectScribbleVictims. */
export interface CollectScribbleVictimsOptions {
  mode?: string
  highlighterOnly?: boolean
}

/** Persistierte Radierer-Einstellungen. */
export interface EraserSettings {
  highlighterOnly: boolean
  mode: EraseMode
}

/** Minimaler Storage-Vertrag (kompatibel mit DOM-localStorage, hier DOM-frei). */
export interface EraseStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

/** Ergebnis von filterStrokesForErase. */
export interface EraseFilterResult {
  kept: EraseStroke[]
  removed: EraseStroke[]
}

function isMarkerStroke(s: EraseStroke | null | undefined): boolean {
  return !!s && (s.tool === 'marker' || s.highlighter === true)
}
export { isMarkerStroke }

// Bounding-Box je Stroke, gecacht in einer WeakMap. Bewusst NICHT am Stroke-
// Objekt: das würde (a) in die Persistenz-Keys auslaufen und (b) die
// deepEqual-Zusicherungen der Tests brechen. WeakMap räumt sich mit dem
// Stroke selbst auf. Ohne diese Rejection läuft der Radierer bei jedem
// pointermove über jeden Punkt jedes Strokes der Seite.
interface BBox { n: number; x0: number; y0: number; x1: number; y1: number }

const bbCache: WeakMap<object, BBox> | null = typeof WeakMap !== 'undefined' ? new WeakMap() : null

function strokeBounds(s: EraseStroke | null | undefined): BBox | null {
  if (!s) return null
  const pts = s.points
  if (!Array.isArray(pts) || !pts.length) return null
  const hit = bbCache ? bbCache.get(s) : null
  // Längenguard: ist der Stroke gewachsen, ist die Box veraltet.
  if (hit && hit.n === pts.length) return hit
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (let i = 0; i < pts.length; i++) {
    const q = pts[i]
    if (q.x < x0) x0 = q.x
    if (q.x > x1) x1 = q.x
    if (q.y < y0) y0 = q.y
    if (q.y > y1) y1 = q.y
  }
  const box: BBox = { n: pts.length, x0, y0, x1, y1 }
  if (bbCache) bbCache.set(s, box)
  return box
}

// Liegt pt (Radius r) überhaupt in der Box? 4 Vergleiche statt eines
// Punktdurchlaufs.
function boxesNear(pt: ErasePoint, bb: BBox, r: number): boolean {
  return pt.x >= bb.x0 - r && pt.x <= bb.x1 + r
    && pt.y >= bb.y0 - r && pt.y <= bb.y1 + r
}

// Zwei Achten-Boxen mit Radius r: schneiden sie sich? (symmetrisch)
function boxesOverlap(a: BBox, b: BBox, r: number): boolean {
  return a.x0 - r <= b.x1 && a.x1 + r >= b.x0
    && a.y0 - r <= b.y1 && a.y1 + r >= b.y0
}

export function distToStroke(pt: ErasePoint, s: EraseStroke | null | undefined, radius?: number | null): boolean {
  if (!s) return false
  const pts = s.points
  if (!Array.isArray(pts) || !pts.length) return false
  const r = (radius || 0) + (s.size || 0) / 2
  const bb = strokeBounds(s)
  if (bb && !boxesNear(pt, bb, r)) return false // AABB-Rejection
  // Quadrierter Vergleich statt Math.hypot: keine Wurzel, und Math.hypot ist
  // in V8 um ein Vielfaches langsamer (Overflow-/Mehrargument-Behandlung).
  const rr = r * r
  for (let i = 0; i < pts.length; i++) {
    const q = pts[i]
    const dx = q.x - pt.x, dy = q.y - pt.y
    if (dx * dx + dy * dy <= rr) return true
  }
  return false
}

export function effectiveRadius(mode: string | null | undefined, fallbackRadius?: number | null): number {
  if (mode && Object.prototype.hasOwnProperty.call(ERASER_RADII, mode)) {
    return (ERASER_RADII as Record<string, number>)[mode]
  }
  return fallbackRadius == null ? ERASER_RADII.standard : fallbackRadius
}

/* Eraser-Filter: gibt { kept, removed } zurück.
 * - highlighterOnly=true: nur Marker-Strokes sind Lösch-Kandidaten (Pen bleibt).
 * - mode 'standard'/'stroke': ganzer Stroke bei Berührung (Stroke-Delete).
 * - mode 'precision': Teil-Löschung – nur getroffene Punkte entfernen; der
 *   (ggf. gekürzte) Stroke bleibt in `kept`, nur komplett leere in `removed`.
 * Rückwärtskompatibel: alte Strokes ohne tool-Flag gelten als Pen (löscht
 * Standard-Modus normal, Highlighter-Only lässt sie in Ruhe).
 */
export function filterStrokesForErase(
  strokes: EraseStroke[] | null | undefined,
  pt: ErasePoint,
  radius?: number | null,
  opts?: FilterStrokesForEraseOptions | null,
): EraseFilterResult {
  const o = opts || {}
  const mode = o.mode || 'standard'
  const highlighterOnly = !!o.highlighterOnly
  const effR = effectiveRadius(mode, radius)
  const kept: EraseStroke[] = []
  const removed: EraseStroke[] = []
  ;(strokes || []).forEach((s) => {
    if (highlighterOnly && !isMarkerStroke(s)) { kept.push(s); return }
    if (mode === 'precision') {
      const r = effR + (s.size || 0) / 2
      const runs: ErasePoint[][] = []
      let run: ErasePoint[] = []
      let hit = false
      const sb = strokeBounds(s)
      // Precision-Modus läuft sonst über ALLE Punkte ALLER Strokes, obwohl
      // fast keiner in Radierreichweite liegt. Box erst prüfen.
      if (!sb || !boxesNear(pt, sb, r)) { kept.push(s); return }
      const spts = s.points || []
      const rr2 = r * r
      for (let pi = 0; pi < spts.length; pi++) {
        const sq = spts[pi]
        const sdx = sq.x - pt.x, sdy = sq.y - pt.y
        if (sdx * sdx + sdy * sdy <= rr2) {
          hit = true
          if (run.length) runs.push(run)
          run = []
        } else run.push(sq)
      }
      if (run.length) runs.push(run)
      if (!hit) { kept.push(s); return }
      if (!runs.length) { removed.push(s); return }
      runs.forEach((points) => {
        kept.push({ ...s, points, closed: false, fill: null })
      })
      return
    }
    // standard + stroke (+ unbekannte Modi): ganzer Stroke bei Berührung
    if (distToStroke(pt, s, effR)) removed.push(s)
    else kept.push(s)
  })
  return { kept, removed }
}

/* Scribble-Erkennung über Trail [{x,y,t}].
 * Positiv wenn: Fenster der letzten SCRIBBLE_WINDOW_MS >=4 Punkte hat,
 * Bounding-Box <= 2*RADIUS (kleiner Radius) und >=2 X-Richtungswechsel
 * (Jitter < MIN_DX ignoriert) mit ausreichender Gesamt-X-Bewegung.
 */
export function isScribbleGesture(trail: ScribblePoint[] | null | undefined, opts?: ScribbleOptions | null): boolean {
  const o = opts || {}
  const minChanges = o.minChanges == null ? SCRIBBLE_MIN_CHANGES : o.minChanges
  const windowMs = o.windowMs == null ? SCRIBBLE_WINDOW_MS : o.windowMs
  const radius = o.radius == null ? SCRIBBLE_RADIUS : o.radius
  const minDx = o.minDx == null ? SCRIBBLE_MIN_DX : o.minDx
  if (!Array.isArray(trail) || trail.length < 4) return false
  const lastT = trail[trail.length - 1].t
  const win = trail.filter((p) => (lastT - p.t) <= windowMs)
  if (win.length < 4) return false
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
  for (let i = 0; i < win.length; i++) {
    const p = win[i]
    if (p.x < minX) minX = p.x
    if (p.x > maxX) maxX = p.x
    if (p.y < minY) minY = p.y
    if (p.y > maxY) maxY = p.y
  }
  if ((maxX - minX) > radius * 2 || (maxY - minY) > radius * 2) return false
  let changes = 0, lastSign = 0, totalX = 0
  for (let j = 1; j < win.length; j++) {
    const dx = win[j].x - win[j - 1].x
    if (Math.abs(dx) < minDx) continue
    totalX += Math.abs(dx)
    const sign = dx > 0 ? 1 : -1
    if (lastSign !== 0 && sign !== lastSign) changes++
    lastSign = sign
  }
  if (totalX < minDx * 6) return false
  return changes >= minChanges
}

/* Scribble-Opfer: alle Strokes, die der Trail berührt (Stroke-Delete, ganz),
 * unter Beachtung von highlighterOnly. Gibt Array der zu löschenden Strokes.
 */
export function collectScribbleVictims(
  strokes: EraseStroke[] | null | undefined,
  trail: ScribblePoint[] | null | undefined,
  radius?: number | null,
  opts?: CollectScribbleVictimsOptions | null,
): EraseStroke[] {
  const o = opts || {}
  const effR = effectiveRadius(o.mode || 'stroke', radius)
  const victims: EraseStroke[] = []
  const seen = new Set<EraseStroke>()
  // Box des Trails einmal vorab. Ein Scribble-Trail ist winzig (höchstens
  // 60 Punkte, Radius ~40px) – fast kein Stroke liegt darin. Ohne diese
  // Vorprüfung ist der Aufruf O(Trail x Strokes x Punkte).
  let tb: BBox | null = null
  if (Array.isArray(trail) && trail.length) {
    let tx0 = Infinity, ty0 = Infinity, tx1 = -Infinity, ty1 = -Infinity
    for (let ti = 0; ti < trail.length; ti++) {
      const tp = trail[ti]
      if (tp.x < tx0) tx0 = tp.x
      if (tp.x > tx1) tx1 = tp.x
      if (tp.y < ty0) ty0 = tp.y
      if (tp.y > ty1) ty1 = tp.y
    }
    tb = { n: trail.length, x0: tx0, y0: ty0, x1: tx1, y1: ty1 }
  }
  ;(strokes || []).forEach((s) => {
    if (o.highlighterOnly && !isMarkerStroke(s)) return
    if (tb) {
      const sb = strokeBounds(s)
      if (!sb || !boxesOverlap(tb, sb, effR + (s.size || 0) / 2)) return
    }
    const touched = (trail || []).some((pt) => distToStroke(pt, s, effR))
    if (touched && !seen.has(s)) { seen.add(s); victims.push(s) }
  })
  return victims
}

/* Zwei-Finger-Tap = undo, Drei-Finger-Tap = redo. Dauer <300ms, kaum
 * Bewegung (<12px), sonst null (z.B. Pinch-Zoom: länger/mehr Bewegung).
 */
export function gestureActionForTap(touchCount: number, durationMs: number, moveDistPx: number): 'undo' | 'redo' | null {
  if (durationMs >= GESTURE_MAX_DURATION_MS) return null
  if (moveDistPx >= GESTURE_MAX_MOVE_PX) return null
  if (touchCount === 2) return 'undo'
  if (touchCount === 3) return 'redo'
  return null
}

// --- Einstellungen (Settings-Normalisierung) -------------------------------

function normalizeEraseMode(mode: unknown): EraseMode {
  return mode === 'precision' || mode === 'stroke' || mode === 'standard' ? mode : 'standard'
}

export function defaultEraserSettings(): EraserSettings {
  return { highlighterOnly: false, mode: 'standard' }
}

// DOM-frei: optionaler globaler localStorage, ohne `typeof localStorage` auf
// einen undeklarierten Namen. In Umgebungen ohne localStorage → null.
// Entspricht `typeof localStorage !== 'undefined'` im Original; niemals werfend.
interface GlobalWithLocalStorage { localStorage?: Partial<EraseStorage> | null }

function globalLocalStorage(): Partial<EraseStorage> | null {
  try {
    const g = globalThis as GlobalWithLocalStorage
    if (typeof g.localStorage === 'undefined' || g.localStorage === null) return null
    return g.localStorage
  } catch { return null }
}

export function loadEraserSettings(storage?: Partial<EraseStorage> | null): EraserSettings {
  const def = defaultEraserSettings()
  try {
    let raw: string | null
    if (storage && storage.getItem) {
      raw = storage.getItem(ERASER_LS_KEY)
    } else {
      const global = globalLocalStorage()
      raw = global && typeof global.getItem === 'function' ? global.getItem(ERASER_LS_KEY) : null
    }
    if (!raw) return def
    const p = JSON.parse(raw) as { highlighterOnly?: unknown; mode?: unknown } | null
    // Original: p.highlighterOnly auf p===null wirft -> catch -> def.
    const rec = p as { highlighterOnly?: unknown; mode?: unknown }
    return {
      highlighterOnly: !!rec.highlighterOnly,
      mode: normalizeEraseMode(rec.mode),
    }
  } catch { return def }
}

export function saveEraserSettings(
  settings: Partial<EraserSettings> | null | undefined,
  storage?: Partial<EraseStorage> | null,
): EraserSettings {
  const clean: EraserSettings = {
    highlighterOnly: !!(settings && settings.highlighterOnly),
    mode: normalizeEraseMode(settings && settings.mode),
  }
  try {
    const json = JSON.stringify(clean)
    if (storage && storage.setItem) storage.setItem(ERASER_LS_KEY, json)
    else {
      const global = globalLocalStorage()
      if (global && typeof global.setItem === 'function') global.setItem(ERASER_LS_KEY, json)
    }
  } catch { /* ignore */ }
  return clean
}

// Original lieferte ein einziges `api`-Objekt (module.exports / window.GrimoireErase).
// DOM-frei als ESM zusätzlich als benannter + Default-Export; alle Namen oben
// bleiben einzeln exportiert.
export const GrimoireErase = {
  MARKER_ALPHA,
  MARKER_COMPOSITE,
  ERASER_LS_KEY,
  ERASER_RADII,
  SCRIBBLE_MIN_CHANGES,
  SCRIBBLE_WINDOW_MS,
  SCRIBBLE_RADIUS,
  SCRIBBLE_MIN_DX,
  GESTURE_MAX_DURATION_MS,
  GESTURE_MAX_MOVE_PX,
  isMarkerStroke,
  distToStroke,
  effectiveRadius,
  filterStrokesForErase,
  isScribbleGesture,
  collectScribbleVictims,
  gestureActionForTap,
  defaultEraserSettings,
  loadEraserSettings,
  saveEraserSettings,
}

export default GrimoireErase
