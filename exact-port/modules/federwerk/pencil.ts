// Federwerk Pencil-Engine: Apple-Pencil pressure + text-default style.
// Pure helpers, DOM-free: pointer events are passed as plain data, no
// window/document/localStorage. TypeScript ESM port of js/pencil.js (GrimoirePencil).

/* ---------- Text-Default-Style ---------- */

export const TEXT_DEFAULT_KEY = 'grimoireTextDefault'

export type TextAlign = 'left' | 'center' | 'right'

export interface TextStyle {
  fontSize: number
  color: string
  align: TextAlign
}

export const DEFAULT_TEXT_STYLE: Readonly<TextStyle> = Object.freeze({
  fontSize: 17,
  color: '#2a1a0e',
  align: 'left'
})

const HEX6_RE = /^#([0-9a-fA-F]{6})$/
const HEX3_RE = /^#([0-9a-fA-F]{3})$/
const RGB_RE = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*[\d.]+)?\s*\)$/

// Pure color normalizer: #RGB/#RRGGBB (case-insensitive) + rgb()/rgba() -> lowercase #rrggbb, else null.
export function toHexColor(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const s = v.trim()
  let m = HEX6_RE.exec(s)
  if (m) return '#' + m[1].toLowerCase()
  m = HEX3_RE.exec(s)
  if (m) return '#' + m[1].toLowerCase().split('').map((c) => c + c).join('')
  m = RGB_RE.exec(s)
  if (m) {
    const rgb = [m[1], m[2], m[3]].map((n) => {
      const h = Math.min(255, Math.max(0, +n)).toString(16)
      return h.length < 2 ? '0' + h : h
    })
    return '#' + rgb.join('')
  }
  return null
}

// Pure sanitizer: invalid fields fall back to DEFAULT_TEXT_STYLE.
// fontSize clamped to 8..96 (rounded); align: center/middle->center, right/end->right,
// left/start/justify->left, anything else stays default.
export function sanitizeTextStyle(input: unknown): TextStyle {
  const out: TextStyle = {
    fontSize: DEFAULT_TEXT_STYLE.fontSize,
    color: DEFAULT_TEXT_STYLE.color,
    align: DEFAULT_TEXT_STYLE.align
  }
  if (!input || typeof input !== 'object') return out
  const rec = input as Record<string, unknown>
  const fs = +(rec.fontSize as number)
  if (isFinite(fs)) out.fontSize = Math.min(96, Math.max(8, Math.round(fs)))
  const c = toHexColor(rec.color)
  if (c) out.color = c
  const a = String(rec.align == null ? '' : rec.align).toLowerCase().trim()
  if (a === 'center' || a === 'middle') out.align = 'center'
  else if (a === 'right' || a === 'end') out.align = 'right'
  else if (a === 'left' || a === 'start' || a === 'justify') out.align = 'left'
  return out
}

/* ---------- Persistent defaults (explicit store; no DOM globals) ---------- */

// Minimal storage contract (localStorage-compatible subset).
export interface KeyValueStore {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

function resolveStore(store?: KeyValueStore | null): KeyValueStore | null {
  return store ? store : null
}

export function getTextDefault(store?: KeyValueStore | null): TextStyle {
  const st = resolveStore(store)
  if (!st) return sanitizeTextStyle(null)
  let raw: string | null = null
  try { raw = st.getItem(TEXT_DEFAULT_KEY) } catch { return sanitizeTextStyle(null) }
  if (!raw) return sanitizeTextStyle(null)
  try { return sanitizeTextStyle(JSON.parse(raw)) } catch { return sanitizeTextStyle(null) }
}

export function setTextDefault(style: unknown, store?: KeyValueStore | null): TextStyle {
  const clean = sanitizeTextStyle(style)
  const st = resolveStore(store)
  if (st) {
    try { st.setItem(TEXT_DEFAULT_KEY, JSON.stringify(clean)) } catch { /* storage full/readonly */ }
  }
  return clean
}

export interface TextBoxStyleFields {
  fontSize?: number
  color?: string
  align?: string
}

// Fills only missing fields of a box (existing boxes stay untouched); mutates + returns box.
export function applyDefaultToBox<T extends TextBoxStyleFields>(box: T | null | undefined, style?: unknown): T {
  const b = (box && typeof box === 'object' ? box : {}) as T
  const def = sanitizeTextStyle(style)
  if (b.fontSize == null) b.fontSize = def.fontSize
  if (b.color == null) b.color = def.color
  if (b.align == null) b.align = def.align
  return b
}

// Pure parser for computed CSS of a contenteditable (DOM-free testable).
export interface ComputedStyleLike {
  fontSize?: string | number
  color?: string
  textAlign?: string
}

export function editorStyleFromComputed(c?: ComputedStyleLike | null): TextStyle {
  const cc = c || {}
  return sanitizeTextStyle({ fontSize: parseFloat(cc.fontSize as string), color: cc.color, align: cc.textAlign })
}

/* ---------- Pressure ---------- */

// Fallback 0.5 when 0/unknown (hover, mouse without pressure, missing sensor).
export function normalizePressure(p: unknown): number {
  if (typeof p !== 'number' || !isFinite(p) || p <= 0) return 0.5
  if (p > 1) return 1
  return p
}

// Mapping: base * (0.35 + 0.9 * p), clamped to 0.5x..3x of base.
// Base = penSize (marker: penSize * 3, see app). p is any finite number; missing -> 0.5.
// Invalid base returned as-is (coerced number).
export function pressureWidth(base: number, p?: number): number {
  const b = +base
  if (!(b > 0) || !isFinite(b)) return b
  const pp = (typeof p === 'number' && isFinite(p)) ? p : 0.5
  let w = b * (0.35 + 0.9 * pp)
  const lo = b * 0.5
  const hi = b * 3
  if (w < lo) w = lo
  if (w > hi) w = hi
  return w
}

/* ---------- Point normalization ---------- */

export interface PencilPoint {
  x: number
  y: number
  p: number
}

// Missing p -> 0.5; x/y coerced (+x || 0), missing/invalid -> 0.
export function normalizePoint(pt: unknown): PencilPoint {
  const src = (pt ? pt : {}) as { x?: unknown; y?: unknown; p?: unknown }
  return {
    x: +(src.x as number) || 0,
    y: +(src.y as number) || 0,
    p: normalizePressure(src.p)
  }
}

export function normalizePoints(points?: readonly unknown[] | null): PencilPoint[] {
  return ((points || []) as readonly unknown[]).map((q) => normalizePoint(q))
}

// true once at least one point carries pressure (draw variable-width then).
export function strokeHasPressure(points: readonly unknown[] | null | undefined): boolean {
  return !!points && points.some((q) => !!q && typeof (q as { p?: unknown }).p === 'number')
}

/* ---------- Cleaner-stroke algorithm (pencil feel) ----------
 * Goal: calmer line without jaggies, no perceptible lag.
 * Building blocks (all DOM-free, testable):
 *  1) One-Euro filter per axis (x/y/p) -> removes high-frequency jitter,
 *     still follows fast motion (beta part).
 *  2) Minimum distance (jitter trap) -> micro-noise < minDistance swallowed.
 *  3) Pressure-EMA -> smooth width transitions instead of jumps (pressureAlpha).
 *  4) Chaikin corner-cutting + midpoint quadratics at render time ->
 *     round, cleaner curves instead of line-to polygon.
 * App flow: one createStabilizer() per stroke, run every (coalesced)
 * pointer point through push(), render via chaikinSmooth + midpointSegments. */

/* ---------- Input prefs (pencil vs finger) ---------- */

export const INPUT_PREFS_KEY = 'grimoireInputPrefs'

export interface InputPrefs {
  fingerDraw: boolean
  // penOnly=true means touch is treated as scroll/pinch (palm rejection on).
  penOnly: boolean
}

export const DEFAULT_INPUT_PREFS: Readonly<InputPrefs> = Object.freeze({ fingerDraw: false, penOnly: true })

export function sanitizeInputPrefs(input: unknown): InputPrefs {
  const out: InputPrefs = { fingerDraw: DEFAULT_INPUT_PREFS.fingerDraw, penOnly: DEFAULT_INPUT_PREFS.penOnly }
  if (!input || typeof input !== 'object') return out
  const rec = input as Record<string, unknown>
  out.fingerDraw = !!rec.fingerDraw
  out.penOnly = rec.penOnly !== false
  return out
}

export function getInputPrefs(store?: KeyValueStore | null): InputPrefs {
  const st = resolveStore(store)
  if (!st) return sanitizeInputPrefs(null)
  let raw: string | null = null
  try { raw = st.getItem(INPUT_PREFS_KEY) } catch { return sanitizeInputPrefs(null) }
  if (!raw) return sanitizeInputPrefs(null)
  try { return sanitizeInputPrefs(JSON.parse(raw)) } catch { return sanitizeInputPrefs(null) }
}

export function setInputPrefs(prefs: unknown, store?: KeyValueStore | null): InputPrefs {
  const clean = sanitizeInputPrefs(prefs)
  const st = resolveStore(store)
  if (st) {
    try { st.setItem(INPUT_PREFS_KEY, JSON.stringify(clean)) } catch { /* ignore */ }
  }
  return clean
}

/* ---------- One-Euro filter ---------- */

// Small low-pass building block for the One-Euro filter.
export interface LowPass {
  filter(value: number, alpha: number): number
  reset(): void
  last(): number | null
}

export function createLowPass(): LowPass {
  let last: number | null = null
  return {
    filter(value: number, alpha: number): number {
      if (last == null) { last = value; return value }
      last = alpha * value + (1 - alpha) * last
      return last
    },
    reset(): void { last = null },
    last(): number | null { return last }
  }
}

export function oneEuroAlpha(cutoff: number, freq: number): number {
  const te = 1 / (freq > 0 ? freq : 120)
  const tau = 1 / (2 * Math.PI * (cutoff > 0 ? cutoff : 1))
  return 1 / (1 + tau / te)
}

export interface OneEuroOptions {
  minCutoff?: number // default 1.1 (>0)
  beta?: number      // default 0.025 (>=0)
  dcutoff?: number   // default 1.0 (>0)
  freq?: number      // default 120 Hz (>0), fallback dt when no timestamps
}

export interface OneEuroFilter {
  filter(value: number, t?: number): number
  reset(): void
}

// One-Euro filter for a scalar (instantiate separately per x, y, p).
export function createOneEuro(opts?: OneEuroOptions): OneEuroFilter {
  const o = opts || {}
  const minCutoff = (typeof o.minCutoff === 'number' && o.minCutoff > 0) ? o.minCutoff : 1.1
  const beta = (typeof o.beta === 'number' && o.beta >= 0) ? o.beta : 0.025
  const dcutoff = (typeof o.dcutoff === 'number' && o.dcutoff > 0) ? o.dcutoff : 1.0
  const freq = (typeof o.freq === 'number' && o.freq > 0) ? o.freq : 120
  const xF = createLowPass()
  const dxF = createLowPass()
  let lastT: number | null = null
  let lastX: number | null = null
  return {
    filter(value: number, t?: number): number {
      const now = (typeof t === 'number' && isFinite(t))
        ? t
        : (lastT == null ? 0 : lastT + 1000 / freq)
      const dt = lastT == null ? (1000 / freq) : Math.max(1, now - lastT)
      const f = 1000 / dt
      const d = lastX == null ? 0 : (value - lastX) * f
      const dHat = dxF.filter(d, oneEuroAlpha(dcutoff, f))
      const cutoff = minCutoff + beta * Math.abs(dHat)
      const out = xF.filter(value, oneEuroAlpha(cutoff, f))
      lastT = now
      lastX = value
      return out
    },
    reset(): void { xF.reset(); dxF.reset(); lastT = null; lastX = null }
  }
}

/* ---------- Stabilizer (per stroke) ---------- */

export interface StabilizerOptions {
  minCutoff?: number    // x/y One-Euro minCutoff (default 1.4)
  beta?: number         // x/y One-Euro beta (default 0.03)
  dcutoff?: number      // x/y One-Euro dcutoff (default 1.0)
  freq?: number         // One-Euro freq (default 120)
  minDistance?: number  // jitter trap px (default 0.9, >=0)
  pressureAlpha?: number // pressure-EMA alpha (default 0.4, in (0,1])
}

export interface Stabilizer {
  // push({x,y,p}, tMs) -> smoothed point, or null when swallowed by the jitter trap.
  push(pt: unknown, t?: number): PencilPoint | null
  reset(): void
}

// Stabilizer for one stroke: eats jitter, smooths x/y/p; pressure-EMA on top of One-Euro.
export function createStabilizer(opts?: StabilizerOptions): Stabilizer {
  const o = opts || {}
  const minCutoff = o.minCutoff || 1.4
  const beta = o.beta != null ? o.beta : 0.03
  const dcutoff = o.dcutoff || 1.0
  const freq = o.freq || 120
  const fx = createOneEuro({ minCutoff, beta, dcutoff, freq })
  const fy = createOneEuro({ minCutoff, beta, dcutoff, freq })
  const fp = createOneEuro({ minCutoff: 0.9, beta: 0.01, dcutoff: 1.0, freq })
  const minDistance = (typeof o.minDistance === 'number' && o.minDistance >= 0) ? o.minDistance : 0.9
  const pressureAlpha = (typeof o.pressureAlpha === 'number' && o.pressureAlpha > 0 && o.pressureAlpha <= 1) ? o.pressureAlpha : 0.4
  let lastOut: PencilPoint | null = null
  let lastP = 0.5 // pressure-EMA state
  let hasAny = false
  return {
    push(pt: unknown, t?: number): PencilPoint | null {
      const p = normalizePoint(pt)
      const tMs = (typeof t === 'number' && isFinite(t)) ? t : Date.now()
      const sx = fx.filter(p.x, tMs)
      const sy = fy.filter(p.y, tMs)
      const spRaw = fp.filter(p.p, tMs)
      // Pressure-EMA: smooth width transitions instead of jumps.
      const sp = lastP + pressureAlpha * (spRaw - lastP)
      lastP = sp
      if (!hasAny) {
        hasAny = true
        lastOut = { x: sx, y: sy, p: normalizePressure(sp) }
        return lastOut
      }
      const dx = sx - (lastOut as PencilPoint).x
      const dy = sy - (lastOut as PencilPoint).y
      if (dx * dx + dy * dy < minDistance * minDistance) return null
      lastOut = { x: sx, y: sy, p: normalizePressure(sp) }
      return lastOut
    },
    reset(): void { fx.reset(); fy.reset(); fp.reset(); lastOut = null; lastP = 0.5; hasAny = false }
  }
}

/* ---------- Curve smoothing (pure, testable) ---------- */

// Chaikin corner-cutting (1 iteration ~ visibly cleaner, endpoints stay).
// p is interpolated too -> no width steps. iterations clamped to 1..3 (default 1).
export function chaikinSmooth(points: readonly unknown[] | null | undefined, iterations?: number): PencilPoint[] {
  let pts = normalizePoints(points || [])
  const n = (typeof iterations === 'number' && iterations > 0) ? Math.min(3, Math.floor(iterations)) : 1
  if (pts.length < 3) return pts
  for (let k = 0; k < n; k++) {
    const out: PencilPoint[] = [pts[0]]
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i]
      const b = pts[i + 1]
      out.push({
        x: a.x * 0.75 + b.x * 0.25,
        y: a.y * 0.75 + b.y * 0.25,
        p: normalizePressure(a.p * 0.75 + b.p * 0.25)
      })
      out.push({
        x: a.x * 0.25 + b.x * 0.75,
        y: a.y * 0.25 + b.y * 0.75,
        p: normalizePressure(a.p * 0.25 + b.p * 0.75)
      })
    }
    out.push(pts[pts.length - 1])
    pts = out
  }
  return pts
}

export interface MidpointCurve {
  cpx: number
  cpy: number
  x: number
  y: number
  p: number
}

export interface MidpointSegments {
  move: PencilPoint | null
  curves: MidpointCurve[]
}

// Midpoint-quadratic segments for buttery-smooth rendering (pure, testable).
// Returns { move, curves: [{cpx,cpy,x,y,p}] }; <2 points -> only move/dot.
export function midpointSegments(points: readonly unknown[] | null | undefined): MidpointSegments {
  const pts = normalizePoints(points || [])
  if (!pts.length) return { move: null, curves: [] }
  if (pts.length === 1) return { move: pts[0], curves: [] }
  if (pts.length === 2) {
    return {
      move: pts[0],
      curves: [{
        cpx: (pts[0].x + pts[1].x) / 2,
        cpy: (pts[0].y + pts[1].y) / 2,
        x: pts[1].x,
        y: pts[1].y,
        p: pts[1].p
      }]
    }
  }
  const curves: MidpointCurve[] = []
  const move = pts[0]
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i].x + pts[i + 1].x) / 2
    const my = (pts[i].y + pts[i + 1].y) / 2
    curves.push({
      cpx: pts[i].x,
      cpy: pts[i].y,
      x: mx,
      y: my,
      p: normalizePressure((pts[i].p + pts[i + 1].p) / 2)
    })
  }
  const last = pts[pts.length - 1]
  curves.push({ cpx: last.x, cpy: last.y, x: last.x, y: last.y, p: last.p })
  return { move, curves }
}

/* ---------- Coalesced events (plain-data; no DOM required) ---------- */

export interface PointerEventLike {
  pointerType?: string
  type?: string
  pressure?: number
  tiltX?: number
  tiltY?: number
  buttons?: number
  button?: number
  [key: string]: unknown
}

export interface CoalescedCapable {
  getCoalescedEvents?: () => PointerEventLike[] | null | undefined
}

// Collect coalesced events (high-freq OS points), else [ev].
export function collectCoalesced(ev: (PointerEventLike & CoalescedCapable) | null | undefined): PointerEventLike[] {
  if (!ev) return []
  try {
    const fn = ev.getCoalescedEvents
    if (typeof fn === 'function') {
      const list = fn.call(ev)
      if (list && list.length) return list
    }
  } catch { /* fallback below */ }
  return [ev]
}

/* ---------- Pencil-vs-finger (write vs scroll) ----------
 * Rule (default, penOnly=true):
 *  - Apple Pencil / Pen (pointerType 'pen') -> ALWAYS write (ink),
 *  - mouse ('mouse', left button)           -> write,
 *  - finger ('touch')                       -> SCROLL (no ink),
 *    unless user enables "finger draw" (fingerDraw=true).
 * Palm rejection: touch shortly after pen contact is ignored (see createPalmGuard). */

export type PointerType = 'pen' | 'touch' | 'mouse'

export interface PointerProfile {
  type: PointerType
  isPen: boolean
  isTouch: boolean
  isMouse: boolean
  pressure: number
  tiltX: number
  tiltY: number
  buttons: number
  button: number
}

export function getPointerProfile(ev?: PointerEventLike | null): PointerProfile {
  const e = ev || {}
  let t = String(
    e.pointerType || (typeof e.type === 'string' && e.type.indexOf('touch') === 0 ? 'touch' : 'mouse')
  ).toLowerCase()
  if (t !== 'pen' && t !== 'touch' && t !== 'mouse') t = 'mouse'
  return {
    type: t as PointerType,
    isPen: t === 'pen',
    isTouch: t === 'touch',
    isMouse: t === 'mouse',
    pressure: normalizePressure(e.pressure),
    tiltX: (typeof e.tiltX === 'number') ? e.tiltX : 0,
    tiltY: (typeof e.tiltY === 'number') ? e.tiltY : 0,
    buttons: (typeof e.buttons === 'number') ? e.buttons : 1,
    button: (typeof e.button === 'number') ? e.button : 0
  }
}

export function shouldInkForPointer(
  evOrProfile: PointerEventLike | PointerProfile | null | undefined,
  prefs?: unknown
): boolean {
  const e = evOrProfile || null
  const prof: PointerProfile =
    (e != null && (e as PointerProfile).isPen != null && (e as PointerProfile).type)
      ? (e as PointerProfile)
      : getPointerProfile(e as PointerEventLike | null)
  const p = sanitizeInputPrefs(prefs)
  if (prof.isPen) return true
  if (prof.isTouch) return !!p.fingerDraw
  // mouse: only left / primary button (right click = context, no ink).
  if (prof.button === 2) return false
  if (prof.buttons != null && prof.buttons !== 0 && !(prof.buttons & 1)) return false
  return true
}

/* ---------- Palm guard ---------- */

export interface PalmGuard {
  markPen(now?: number): void
  isPalmTouch(now?: number): boolean
  lastPen(): number
}

// Palm-Guard: remembers last pen contact; touch within the blocked window = palm.
export function createPalmGuard(timeoutMs?: number): PalmGuard {
  const timeout = (typeof timeoutMs === 'number' && timeoutMs > 0) ? timeoutMs : 1200
  let lastPen = 0
  return {
    markPen(now?: number): void { lastPen = (typeof now === 'number' && isFinite(now)) ? now : Date.now() },
    isPalmTouch(now?: number): boolean {
      const t = (typeof now === 'number' && isFinite(now)) ? now : Date.now()
      return (t - lastPen) < timeout
    },
    lastPen(): number { return lastPen }
  }
}
