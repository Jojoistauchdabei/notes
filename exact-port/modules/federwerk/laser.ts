// GrimoireLaser port: transient laser trail, never persisted. COLOR/DOT_R/FADE_MS/TRAIL_MAX.
export const COLOR = '#ff2211'
export const COLOR_SOFT = 'rgba(255,34,17,0.45)'
export const DOT_R = 9
export const FADE_MS = 700
export const TRAIL_MAX = 24

export interface TrailPoint { x: number; y: number; t: number }

export function alphaFor(age: number, fadeMs = FADE_MS): number {
  if (!isFinite(age)) return 0
  if (age <= 0) return 1
  if (age >= fadeMs) return 0
  return 1 - age / fadeMs
}

export function prune(trail: TrailPoint[], now: number, fadeMs = FADE_MS): TrailPoint[] {
  const out = trail.filter(p => now - p.t < fadeMs)
  return out.length > TRAIL_MAX ? out.slice(out.length - TRAIL_MAX) : out
}

export function push(trail: TrailPoint[], pt: TrailPoint, max = TRAIL_MAX): TrailPoint[] {
  const out = trail.concat([pt])
  return out.length > max ? out.slice(out.length - max) : out
}
