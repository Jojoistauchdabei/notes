// GrimoireSplit port: two-pane split view state (no ink persisted).
export const MIN_RATIO = 0.2
export const MAX_RATIO = 0.8

export interface Pane { bookId: string | null; pageId: string | null }
export interface SplitState { enabled: boolean; active: number; ratio: number; panes: [Pane, Pane] }

export function clampRatio(r: number): number {
  if (typeof r !== 'number' || !isFinite(r)) return 0.5
  return Math.max(MIN_RATIO, Math.min(MAX_RATIO, r))
}
function normIdx(i: number): number { return i === 1 ? 1 : 0 }
export function blankPane(): Pane { return { bookId: null, pageId: null } }
export function createSplitState(bookId: string | null = null, pageId: string | null = null): SplitState {
  return { enabled: false, active: 0, ratio: 0.5, panes: [{ bookId, pageId }, blankPane()] }
}
export function isEnabled(s: SplitState): boolean { return !!s.enabled }
export function activeIndex(s: SplitState): number { return normIdx(s.active) }
export function getPane(s: SplitState, i: number): Pane { return s.panes[normIdx(i)] ?? blankPane() }
export function setActive(s: SplitState, i: number): SplitState { return { ...s, active: normIdx(i) } }
export function setRatio(s: SplitState, r: number): SplitState { return { ...s, ratio: clampRatio(r) } }
export function setPaneDoc(s: SplitState, i: number, bookId: string | null, pageId: string | null): SplitState {
  const panes: [Pane, Pane] = [{ ...s.panes[0] }, { ...s.panes[1] }]
  panes[normIdx(i)] = { bookId, pageId }
  return { ...s, panes }
}
export function enableSplit(s: SplitState, bookId: string | null, pageId: string | null): SplitState {
  const pane1 = s.panes[1] && s.panes[1].bookId ? { ...s.panes[1] } : (bookId ? { bookId, pageId } : { ...s.panes[0] })
  return { enabled: true, active: 1, ratio: clampRatio(s.ratio), panes: [{ bookId: s.panes[0].bookId, pageId: s.panes[0].pageId }, pane1] }
}
export function disableSplit(s: SplitState, keepIdx = activeIndex(s)): SplitState {
  const keep = getPane(s, keepIdx)
  return { enabled: false, active: 0, ratio: clampRatio(s.ratio), panes: [{ ...keep }, blankPane()] }
}
export function swapPanes(s: SplitState): SplitState {
  return { ...s, active: normIdx(1 - activeIndex(s)), panes: [{ ...s.panes[1] }, { ...s.panes[0] }] }
}
export function handleBookDeleted(s: SplitState, id: string, fallback: string | null): SplitState {
  const panes: [Pane, Pane] = [{ ...s.panes[0] }, { ...s.panes[1] }]
  for (const p of panes) if (p.bookId === id) { p.bookId = fallback; p.pageId = null }
  return { ...s, panes }
}
export interface SerializedSplit { enabled: boolean; active: number; ratio: number; panes: Pane[] }
export function serialize(s: SplitState): SerializedSplit {
  return { enabled: !!s.enabled, active: activeIndex(s), ratio: clampRatio(s.ratio), panes: s.panes.map(p => ({ bookId: p.bookId ?? null, pageId: p.pageId ?? null })) }
}
export function restore(o: unknown): SplitState {
  const obj = (o && typeof o === 'object') ? o as Record<string, unknown> : {}
  const rawPanes = Array.isArray(obj.panes) ? obj.panes as unknown[] : []
  const panes: [Pane, Pane] = [blankPane(), blankPane()]
  for (let i = 0; i < 2; i++) {
    const p = rawPanes[i] as Record<string, unknown> | undefined
    if (p && typeof p === 'object') panes[i] = { bookId: (p.bookId as string) ?? null, pageId: (p.pageId as string) ?? null }
  }
  const enabled = !!obj.enabled
  return { enabled, active: enabled ? normIdx(Number(obj.active) || 0) : 0, ratio: clampRatio(Number(obj.ratio)), panes }
}
