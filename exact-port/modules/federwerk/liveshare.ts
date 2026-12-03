/* Federwerk Liveshare – reiner Kern (FederwerkLiveCore).
 *
 * TypeScript-ESM-Port von js/liveshare.js (FederwerkLiveCore), ausschliesslich
 * die REINEN, DOM-freien, WebSocket-freien Funktionen und Konstanten:
 *
 *   - Share-Codes + Links (makeShareCode / CODE_RE / isValidShareCode /
 *     normalizeCode / encodeShareLink / parseShareCode(FromHash))
 *   - Ablauf & Rechte (expiryIso / isExpired / isRevoked / shareUsable /
 *     canWrite / normalizeMode / msToIso / isoToMs)
 *   - Absender-Rechte (KINDS / MUTATING_KINDS / OWNER_ONLY_KINDS /
 *     isMutatingKind / canSendKind / isEventAllowed)
 *   - Events (buildEvent / validateEvent / parsePayload, KINDS mit 11 Kinds)
 *   - Strokes LWW (genStrokeId / ensureStrokeIds / strokeById / mergeStroke /
 *     applyStrokeDeletes) und Texte LWW (mergeText / applyTextDeletes)
 *   - Snapshot (buildPageSnapshot / snapshotBytes / snapshotFits /
 *     applyPageSnapshot, alle Stil-Felder bleiben erhalten)
 *   - Chunking (chunkString / makeSyncChunks / collectSyncChunks)
 *   - Presence (presenceNew / presenceSee / presencePrune / presenceList /
 *     shouldSendCursor / pickColor / shortName)
 *   - Persistenz-Neutral (Appwrite-artig, rein): sharePerms / eventPerms /
 *     shareRowBody / eventRowBody / eventQueries / EQ
 *
 * Kein DOM, kein WebSocket, kein Appwrite, kein globaler State. Transport ist
 * INJIZIERT: wer live senden/empfangen will, implementiert `LiveTransport`
 * selbst; dieses Modul kennt keine Verbindung. Einziges externes Detail ist
 * kryptografischer Zufall fuer Codes/IDs: `crypto.getRandomValues`
 * (globalThis) ist Pflicht, es gibt KEIN Math.random-Fallback.
 *
 * Merge ist Last-Writer-Wins pro Stroke-/Text-ID (SPEC-35): mergeStroke
 * ersetzt nur bei remote.updatedAt > local.updatedAt (strikt), mergeText bei
 * >= (bei Gleichstand gewinnt remote); geloescht wird nur explizit
 * (applyStrokeDeletes/applyTextDeletes); nichts wird still ueberschrieben.
 *
 * `stripText` behaelt ein evtl. global injiziertes `GrimoireSanitize`
 * (globalThis.GrimoireSanitize.sanitizeHtml) wie das Original; in reiner
 * ESM-Umgebung ohne dieses Global bleibt HTML unveraendert (nur laengen-
 * begrenzt). DOM-frei bleibt es in beiden Faellen.
 */

/* ---------- Konstanten ---------- */

export const SHARE_TABLE = 'shares'
export const EVENT_TABLE = 'share_events'

/** Share-Code: 's' + 11 Zeichen aus [a-z0-9] (kryptografisch zufaellig). */
export const CODE_RE = /^s[a-z0-9]{11}$/

export type ShareMode = 'read' | 'edit'
export const MODES: readonly ShareMode[] = ['read', 'edit']

/** Event-Kinds (genau 11). */
export type LiveEventKind =
  | 'hello'
  | 'heartbeat'
  | 'bye'
  | 'stroke-add'
  | 'stroke-del'
  | 'text-upsert'
  | 'text-del'
  | 'cursor'
  | 'sync-request'
  | 'sync-state'
  | 'sync-chunk'

export const KINDS: readonly LiveEventKind[] = [
  'hello', 'heartbeat', 'bye',
  'stroke-add', 'stroke-del',
  'text-upsert', 'text-del',
  'cursor', 'sync-request', 'sync-state', 'sync-chunk',
]

/** Mutationen, die den Seiteninhalt aendern (Gast darf sie nur im edit-Modus senden). */
export const MUTATING_KINDS: readonly LiveEventKind[] = [
  'stroke-add', 'stroke-del',
  'text-upsert', 'text-del',
  'sync-state', 'sync-chunk',
]

/** Nur der Owner verschickt Snapshots (Gaeste fragen per sync-request an). */
export const OWNER_ONLY_KINDS: readonly LiveEventKind[] = ['sync-state', 'sync-chunk']

export const PRESENCE_TIMEOUT_MS = 25000
export const HEARTBEAT_MS = 10000
export const CURSOR_MIN_MS = 120
export const SNAPSHOT_MAX_BYTES = 48000
export const CHUNK_SIZE = 30000
export const CHUNK_MAX = 8
export const POLL_MS = 4000

/** Farb-Palette fuer pickColor. */
export const PALETTE: readonly string[] = [
  '#c0392b', '#8e44ad', '#2471a3', '#16a085',
  '#af601a', '#2e86c1', '#ca6f1e', '#7d3c98',
]

/* ---------- Datentypen ---------- */

/** Stroke, LWW per `id` + `updatedAt`. Alle Stil-Felder bleiben erhalten. */
export interface LiveStroke {
  id?: string
  updatedAt?: number
  [key: string]: unknown
}

/** Textbox, LWW per `id` + `updatedAt`. */
export interface LiveText {
  id?: string
  updatedAt?: number
  html?: string
  [key: string]: unknown
}

/** Snapshot einer Seite (buildPageSnapshot / sync-state / sync-chunk-Payload). */
export interface PageSnapshot {
  pageId?: string | null
  strokes?: LiveStroke[] | null
  texts?: LiveText[] | null
  at?: string
  truncated?: boolean
  [key: string]: unknown
}

/** Ergebnis von buildPageSnapshot. */
export interface BuiltSnapshot {
  pageId: string | null
  strokes: LiveStroke[]
  texts: LiveText[]
  at: string
}

/** Seite (Teilmenge; extra Felder bleiben erhalten). */
export interface SnapshotPage {
  id?: string | null
  strokes?: LiveStroke[] | null
  texts?: LiveText[] | null
  [key: string]: unknown
}

/** Event (Append-only; payload ist JSON-STRING, createdAt ISO). */
export interface LiveEvent {
  shareId: string
  userId: string
  userName: string
  userColor: string
  kind: LiveEventKind
  payload: string
  createdAt: string
  [key: string]: unknown
}

/** Eingabe fuer buildEvent. */
export interface BuildEventInput {
  shareId: string
  kind: LiveEventKind | string
  userId: string
  userName?: string | undefined
  userColor?: string | undefined
  payload?: unknown
  createdAt?: string | undefined
}

/** Minimaler Absender (userId + Anzeige). */
export interface LiveUser {
  userId: string
  userName?: string | undefined
  userColor?: string | undefined
}

/** Share-Row (Teilmenge; extra Felder bleiben erhalten). */
export interface ShareRow {
  shareId?: string
  $id?: string
  revoked?: boolean
  expiresAt?: string | null
  mode?: string | null
  bookId?: string
  ownerId?: string
  ownerName?: string
  title?: string
  pageId?: string | null
  snapshot?: unknown
  createdAt?: string
  updatedAt?: string
  [key: string]: unknown
}

export interface ShareUsable { ok: boolean; reason: string }

export type StrokeMergeApplied = 'ignored' | 'added' | 'replaced' | 'stale'
export interface MergeStrokeResult { strokes: LiveStroke[]; changed: boolean; applied: StrokeMergeApplied }
export interface ApplyStrokeDeletesResult { strokes: LiveStroke[]; removed: number }
export interface MergeTextResult { texts: LiveText[]; changed: boolean; applied: StrokeMergeApplied }
export interface ApplyTextDeletesResult { texts: LiveText[]; removed: number }
export interface ApplySnapshotResult { added: number; replaced: number; tAdded: number; tReplaced: number }

/** Gesammelte sync-chunk-Events pro transferId. */
export interface SyncChunkEntry { total: number; parts: string[] }
export type SyncChunkStore = Record<string, SyncChunkEntry>
export interface CollectSyncChunksResult { complete: boolean; json: string | null }

/** Cursor-Position in Presence (nx/ny 0..1 + pageId); extra Felder erlaubt. */
export interface PresenceCursor { [key: string]: unknown }

/** Presence-Eingabe (nur userId Pflicht). */
export interface PresenceInfo {
  userId?: string | undefined
  userName?: string | undefined
  userColor?: string | undefined
  pageId?: string | null | undefined
  cursor?: PresenceCursor | null | undefined
  isOwner?: boolean | undefined
}

/** Presence-Peer. */
export interface PresencePeer {
  userId: string
  userName: string
  userColor: string
  pageId?: string | null | undefined
  cursor?: PresenceCursor | null | undefined
  isOwner: boolean
  lastSeenMs: number
}

export type PresenceMap = Record<string, PresencePeer>

/**
 * Injizierter Transport (kein DOM/WebSocket im Kern). Wer live will,
 * implementiert dieses Interface (Appwrite Realtime, WebSocket, SSE, ...)
 * und reicht es dem Aufrufer weiter; dieses Modul erzeugt KEINE Verbindung.
 */
export interface LiveTransport {
  /** Ein Event veroeffentlichen (Append-only-Event-Store / WS-Send / POST). */
  postEvent(ev: LiveEvent): void | Promise<void>
  /** Eingehende Events abonnieren; liefert Unsubscribe. */
  subscribe(onEvent: (ev: LiveEvent) => void): () => void
}

/* ---------- intern ---------- */

/** UTF-8-Encoder (global in Node/WebWorker/DOM); fehlt er, faengt der catch. Kein DOM-Bedarf. */
declare const TextEncoder: { new (): { encode(input: string): Uint8Array } }

function nowMs(): number { return Date.now() }

const ABC = 'abcdefghijklmnopqrstuvwxyz0123456789'

// Kryptografisch sicherer Zufall ist Pflicht fuer Share-Codes: ohne
// crypto.getRandomValues lieber hart abbrechen als vorhersagbare
// Math.random()-Codes zu erzeugen (stiller Fallback = erratbar).
function secureRandom(n: number): Uint8Array {
  const g = globalThis as { crypto?: { getRandomValues?: (buf: Uint8Array) => Uint8Array } }
  const cryptoObj = g.crypto
  const c = (typeof cryptoObj !== 'undefined' && cryptoObj && cryptoObj.getRandomValues) ? cryptoObj : null
  if (!c) throw new Error('Kein sicherer Zufallsgenerator verfügbar (crypto.getRandomValues fehlt)')
  const buf = new Uint8Array(n)
  c.getRandomValues!.call(c, buf)
  return buf
}

/** Zufaellige [a-z0-9]-ID der Laenge n (Default 11); crypto Pflicht. */
export function uid(n?: number): string {
  const buf = secureRandom(n || 11)
  let out = ''
  for (let i = 0; i < buf.length; i++) out += ABC.charAt(buf[i]! % 36)
  return out
}

function isKind(kind: unknown): kind is LiveEventKind {
  return typeof kind === 'string' && (KINDS as readonly string[]).indexOf(kind) >= 0
}

/** Original: typeof GrimoireSanitize !== 'undefined' ? sanitizeHtml : identity. */
function sanitizeHtmlIfAvailable(html: string): string {
  const g = (globalThis as { GrimoireSanitize?: { sanitizeHtml: (s: string) => string } }).GrimoireSanitize
  return typeof g !== 'undefined' ? g.sanitizeHtml(html) : html
}

/* ---------- Share-Code & Link (rein) ---------- */

export function makeShareCode(): string { return 's' + uid(11) }

export function isValidShareCode(code: unknown): code is string {
  return typeof code === 'string' && CODE_RE.test(code.trim())
}

export function normalizeCode(code: unknown): string | null {
  const s = String(code == null ? '' : code).trim()
  return isValidShareCode(s) ? s : null
}

export function encodeShareLink(origin: string, pathname: string, code: string): string {
  const c = normalizeCode(code)
  if (!c) throw new Error('ungültiger Share-Code')
  const o = String(origin || '').replace(/\/$/, '')
  const p = String(pathname || '/')
  return o + p + '#share=' + c
}

/** Findet den Code in Location-Hash, Query (?share=) oder rohem Text. */
export function parseShareCode(input: unknown): string | null {
  if (input == null) return null
  const s = String(input)
  const m = s.match(/s[a-z0-9]{11}/)
  const found = m && m[0]
  return found && isValidShareCode(found) ? found : null
}

export function parseShareCodeFromHash(hash: string | null | undefined): string | null {
  if (!hash) return null
  const s = String(hash).replace(/^#/, '')
  const q = s.match(/(?:^|[&#?])share=([^&#]*)/)
  if (q) {
    const c = normalizeCode(decodeURIComponent(q[1] || ''))
    if (c) return c
  }
  return parseShareCode(s)
}

/* ---------- Ablauf & Rechte (rein) ---------- */

export function msToIso(ms: number): string {
  try { return new Date(ms).toISOString() } catch { return new Date(0).toISOString() }
}

export function isoToMs(iso: string | null | undefined): number {
  const t = Date.parse(iso || '')
  return Number.isFinite(t) ? t : 0
}

/** expiresAt-ISO aus TTL-Stunden; null = nie; ttlHours <= 0 -> null. */
export function expiryIso(ttlHours: number | null | undefined, baseMs?: number | null): string | null {
  if (ttlHours == null || !(ttlHours > 0)) return null // nie
  return msToIso((baseMs == null ? nowMs() : +baseMs) + ttlHours * 3600 * 1000)
}

export function isExpired(expiresAtIso: string | null | undefined, atMs?: number | null): boolean {
  if (!expiresAtIso) return false
  const t = isoToMs(expiresAtIso)
  if (!t) return false
  return (atMs == null ? nowMs() : +atMs) >= t
}

export function isRevoked(shareRow: ShareRow | null | undefined): boolean {
  return !!(shareRow && shareRow.revoked)
}

/** Share nutzbar? nicht unbekannt / nicht zurueckgezogen / nicht abgelaufen. */
export function shareUsable(shareRow: ShareRow | null | undefined, atMs?: number | null): ShareUsable {
  const r = (shareRow || {}) as ShareRow
  if (!r.shareId && !r.$id) return { ok: false, reason: 'unbekannt' }
  if (isRevoked(r)) return { ok: false, reason: 'zurückgezogen' }
  if (isExpired(r.expiresAt, atMs)) return { ok: false, reason: 'abgelaufen' }
  return { ok: true, reason: '' }
}

/** Owner darf immer schreiben; Gast nur im edit-Modus. */
export function canWrite(mode: string | null | undefined, isOwner: boolean): boolean {
  if (isOwner) return true
  return mode === 'edit'
}

export function normalizeMode(m: unknown): ShareMode { return m === 'edit' ? 'edit' : 'read' }

/* ---------- Absender-Rechte (rein, Client-Enforcement) ---------- */

export function isMutatingKind(kind: string): boolean {
  return (MUTATING_KINDS as readonly string[]).indexOf(kind) >= 0
}

/**
 * Darf DIESER Absender (senderIsOwner) diese Kind bei diesem Modus senden?
 * Rein clientseitig – ersetzt keine serverseitige Pruefung.
 */
export function canSendKind(kind: string, senderIsOwner: boolean, mode?: string | null): boolean {
  if (!isKind(kind)) return false
  if (!isMutatingKind(kind)) return true // Presence/Cursor/Sync-Request: jeder Teilnehmer
  if ((OWNER_ONLY_KINDS as readonly string[]).indexOf(kind) >= 0) return !!senderIsOwner
  return canWrite(normalizeMode(mode), !!senderIsOwner)
}

/**
 * Vollpruefung eines eingehenden/ausgehenden Events gegen die Share-Row:
 * Share nutzbar (nicht revoked/abgelaufen) + Absender darf diese Kind senden.
 */
export function isEventAllowed(
  shareRow: ShareRow | null | undefined,
  senderIsOwner: boolean,
  kind: string,
  atMs?: number | null,
): boolean {
  const use = shareUsable(shareRow, atMs)
  if (!use.ok) return false
  return canSendKind(kind, senderIsOwner, ((shareRow || {}) as ShareRow).mode)
}

/* ---------- Presence-Farbe / Name (rein) ---------- */

export function pickColor(userId: string): string {
  const s = String(userId || '?')
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0
  return PALETTE[h % PALETTE.length]!
}

export function shortName(name: string | null | undefined, userId: string | null | undefined): string {
  const n = String(name || '').trim()
  if (n) return n.slice(0, 24)
  return 'Gast-' + String(userId || '?').slice(-4)
}

/* ---------- Events (rein) ---------- */

export function buildEvent(input: BuildEventInput): LiveEvent {
  const i = input || ({} as BuildEventInput)
  const shareId = normalizeCode(i.shareId)
  if (!shareId) throw new Error('shareId ungültig')
  if (!isKind(i.kind)) throw new Error('kind ungültig: ' + i.kind)
  const kind = i.kind
  const payload: string = typeof i.payload === 'string'
    ? i.payload
    : JSON.stringify(i.payload == null ? {} : i.payload) as string
  const ev: LiveEvent = {
    shareId,
    userId: String(i.userId || ''),
    userName: String(i.userName || '').slice(0, 64),
    userColor: String(i.userColor || '').slice(0, 16),
    kind,
    payload,
    createdAt: i.createdAt || msToIso(nowMs()),
  }
  if (!ev.userId) throw new Error('userId fehlt')
  if (ev.payload.length > CHUNK_SIZE + 2000 && kind !== 'sync-state') {
    throw new Error('Payload zu groß (' + ev.payload.length + ' Bytes)')
  }
  return ev
}

export function validateEvent(ev: unknown): ev is LiveEvent {
  if (!ev || typeof ev !== 'object') return false
  const e = ev as Record<string, unknown>
  if (!normalizeCode(e.shareId)) return false
  if (!isKind(e.kind)) return false
  if (!e.userId || typeof e.payload !== 'string') return false
  return true
}

export function parsePayload(ev: { payload?: string } | null | undefined): any {
  // ev.payload liegt INNERHALB try: parsePayload(null/undefined) -> null (gefangen).
  try { return JSON.parse((ev as { payload?: string }).payload || '{}') } catch { return null }
}

/* ---------- Strokes: IDs + LWW-Merge (rein) ---------- */

export function genStrokeId(): string {
  return 'st' + nowMs().toString(36) + uid(6)
}

/** Vergibt fehlende IDs/in-place-Timestamps (aendert uebergebene Strokes). */
export function ensureStrokeIds(strokes: Array<LiveStroke | null | undefined> | null | undefined, gen?: () => string): number {
  const g = typeof gen === 'function' ? gen : genStrokeId
  let fixed = 0
  for (const s of strokes || []) {
    if (!s || typeof s !== 'object') continue
    if (typeof s.id !== 'string' || !s.id) { s.id = g(); fixed++ }
    if (!((s.updatedAt ?? 0) > 0)) s.updatedAt = nowMs()
  }
  return fixed
}

export function strokeById(strokes: Array<LiveStroke | null | undefined> | null | undefined, id: string): LiveStroke | null {
  for (const s of strokes || []) if (s && s.id === id) return s
  return null
}

/**
 * Ein Remote-Stroke: addieren oder per updatedAt ersetzen. Nie loeschen.
 * LWW: ersetzt nur bei remote.updatedAt > local.updatedAt (strikt); 'stale' sonst.
 */
export function mergeStroke(strokes: LiveStroke[] | null | undefined, remote: LiveStroke | null | undefined): MergeStrokeResult {
  const list: LiveStroke[] = Array.isArray(strokes) ? strokes : []
  if (!remote || !remote.id) return { strokes: list, changed: false, applied: 'ignored' }
  const ix = list.findIndex(s => s && s.id === remote.id)
  if (ix < 0) {
    list.push(remote)
    return { strokes: list, changed: true, applied: 'added' }
  }
  const cur = list[ix]!
  const rc = Number(remote.updatedAt) || 0
  const lc = Number(cur.updatedAt) || 0
  if (rc > lc) {
    list[ix] = remote
    return { strokes: list, changed: true, applied: 'replaced' }
  }
  return { strokes: list, changed: false, applied: 'stale' }
}

export function applyStrokeDeletes(strokes: LiveStroke[] | null | undefined, ids: readonly unknown[] | null | undefined): ApplyStrokeDeletesResult {
  const list: LiveStroke[] = Array.isArray(strokes) ? strokes : []
  const gone = new Set<unknown>(Array.isArray(ids) ? ids : [])
  if (!gone.size) return { strokes: list, removed: 0 }
  const before = list.length
  const kept = list.filter(s => !(s && gone.has(s.id)))
  return { strokes: kept, removed: before - kept.length }
}

/* ---------- Texte: LWW (rein) ---------- */

/**
 * Text-LWW: addieren oder ersetzen. Bei Gleichstand gewinnt remote (rc >= lc),
 * unterschied zu mergeStroke (dort strikt rc > lc).
 */
export function mergeText(texts: LiveText[] | null | undefined, remote: LiveText | null | undefined): MergeTextResult {
  const list: LiveText[] = Array.isArray(texts) ? texts : []
  if (!remote || !remote.id) return { texts: list, changed: false, applied: 'ignored' }
  const ix = list.findIndex(t => t && t.id === remote.id)
  if (ix < 0) {
    list.push(remote)
    return { texts: list, changed: true, applied: 'added' }
  }
  const cur = list[ix]!
  const rc = Number(remote.updatedAt) || 0
  const lc = Number(cur.updatedAt) || 0
  if (rc >= lc) {
    list[ix] = remote
    return { texts: list, changed: true, applied: 'replaced' }
  }
  return { texts: list, changed: false, applied: 'stale' }
}

export function applyTextDeletes(texts: LiveText[] | null | undefined, ids: readonly unknown[] | null | undefined): ApplyTextDeletesResult {
  const list: LiveText[] = Array.isArray(texts) ? texts : []
  const gone = new Set<unknown>(Array.isArray(ids) ? ids : [])
  if (!gone.size) return { texts: list, removed: 0 }
  const kept = list.filter(t => !(t && gone.has(t.id)))
  return { texts: kept, removed: list.length - kept.length }
}

/* ---------- Snapshot (rein) ---------- */

// Snapshot behaelt alle Stil-Felder (fill/dash/alpha, fontSize/color/align),
// damit Remote-Seiten identisch rendern – nur HTML wird laengenbegrenzt.
function stripStroke(s: LiveStroke): LiveStroke {
  const c: LiveStroke = Object.assign({}, s)
  if (!c.id) c.id = genStrokeId()
  if (!((c.updatedAt ?? 0) > 0)) c.updatedAt = nowMs()
  return c
}

function stripText(t: LiveText): LiveText {
  const c: LiveText = Object.assign({}, t)
  if (typeof c.html === 'string') c.html = sanitizeHtmlIfAvailable(c.html).slice(0, 20000)
  if (!((c.updatedAt ?? 0) > 0)) c.updatedAt = nowMs()
  return c
}

export function buildPageSnapshot(page: SnapshotPage | null | undefined): BuiltSnapshot {
  const p = page || {}
  const strokes = (Array.isArray(p.strokes) ? p.strokes : []).map(stripStroke)
  const texts = (Array.isArray(p.texts) ? p.texts : []).map(stripText)
  return { pageId: p.id || null, strokes, texts, at: msToIso(nowMs()) }
}

/** UTF-8-Byte-Laenge des JSON. */
export function snapshotBytes(snap: unknown): number {
  try { return new TextEncoder().encode(JSON.stringify(snap)).length } catch { return JSON.stringify(snap).length }
}

export function snapshotFits(snap: unknown, maxBytes?: number | null): boolean {
  return snapshotBytes(snap) <= (maxBytes == null ? SNAPSHOT_MAX_BYTES : maxBytes)
}

/** Vereinigt Snapshot in die Seite (LWW pro ID, loescht nichts). */
export function applyPageSnapshot(page: SnapshotPage | null | undefined, snap: PageSnapshot | null | undefined): ApplySnapshotResult {
  const p = page || {}
  if (!Array.isArray(p.strokes)) p.strokes = []
  if (!Array.isArray(p.texts)) p.texts = []
  const strokes = p.strokes as LiveStroke[]
  const texts = p.texts as LiveText[]
  const s = snap || {}
  let added = 0
  let replaced = 0
  for (const rs of s.strokes || []) {
    const r = mergeStroke(strokes, rs)
    if (r.changed) { if (r.applied === 'added') added++; else replaced++ }
  }
  let tAdded = 0
  let tReplaced = 0
  for (const rt of s.texts || []) {
    const r = mergeText(texts, rt)
    if (r.changed) { if (r.applied === 'added') tAdded++; else tReplaced++ }
  }
  return { added, replaced, tAdded, tReplaced }
}

/* ---------- Chunking fuer grosse Sync-States (rein) ---------- */

/** Schneidet in Stuecke der Laenge size (UTF-16-Codeunits, wie JS-Strings). */
export function chunkString(str: string | null | undefined, size?: number | null): string[] {
  const s = String(str == null ? '' : str)
  const n = Math.max(1, size || CHUNK_SIZE)
  const out: string[] = []
  for (let i = 0; i < s.length; i += n) out.push(s.slice(i, i + n))
  return out
}

/** Snapshot-JSON in sync-chunk-Events (max CHUNK_MAX Stuecke a CHUNK_SIZE). */
export function makeSyncChunks(shareId: string, user: LiveUser, snapshotJson: string, transferId?: string | null): LiveEvent[] {
  const parts = chunkString(snapshotJson, CHUNK_SIZE)
  if (parts.length > CHUNK_MAX) throw new Error('Snapshot zu groß für Live-Sync (Bilder bitte entfernen)')
  const tid = transferId || ('tr' + nowMs().toString(36) + uid(4))
  return parts.map((chunk, i) => buildEvent({
    shareId,
    userId: user.userId,
    userName: user.userName,
    userColor: user.userColor,
    kind: 'sync-chunk',
    payload: { transferId: tid, index: i, total: parts.length, chunk },
  }))
}

/** Sammelt sync-chunk-Events; gibt {complete, json} zurueck. */
export function collectSyncChunks(store: SyncChunkStore, ev: { payload?: string }): CollectSyncChunksResult {
  const p = parsePayload(ev)
  if (!p || !p.transferId || !(p.chunk != null)) return { complete: false, json: null }
  const key = String(p.transferId)
  const cur: SyncChunkEntry = store[key] || { total: p.total, parts: [] }
  cur.total = p.total
  cur.parts[Number(p.index)] = String(p.chunk)
  store[key] = cur
  const filled = cur.parts.filter(x => typeof x === 'string').length
  if (filled >= cur.total && cur.total > 0) {
    const json = cur.parts.slice(0, cur.total).join('')
    delete store[key]
    return { complete: true, json }
  }
  return { complete: false, json: null }
}

/* ---------- Presence (rein) ---------- */

export function presenceNew(): PresenceMap { return {} }

/** peers: {userId: {userId, userName, userColor, pageId, cursor, lastSeenMs, isOwner}} */
export function presenceSee(peers: PresenceMap | null | undefined, info: PresenceInfo | null | undefined, atMs?: number | null): PresenceMap {
  const now = atMs == null ? nowMs() : +atMs
  const p = peers || {}
  if (!info || !info.userId) return p
  const prev: Partial<PresencePeer> = p[info.userId] || {}
  p[info.userId] = {
    userId: info.userId,
    userName: info.userName || prev.userName || 'Gast',
    userColor: info.userColor || prev.userColor || pickColor(info.userId),
    pageId: info.pageId !== undefined ? info.pageId : prev.pageId,
    cursor: info.cursor !== undefined ? info.cursor : prev.cursor,
    isOwner: !!info.isOwner || !!prev.isOwner,
    lastSeenMs: now,
  }
  return p
}

export function presencePrune(peers: PresenceMap | null | undefined, atMs?: number | null, timeoutMs?: number | null): PresenceMap {
  const now = atMs == null ? nowMs() : +atMs
  const t = timeoutMs == null ? PRESENCE_TIMEOUT_MS : timeoutMs
  const out: PresenceMap = {}
  for (const k of Object.keys(peers || {})) {
    const p = (peers || {})[k]
    if (p && (now - (p.lastSeenMs || 0)) <= t) out[k] = p
  }
  return out
}

export function presenceList(peers: PresenceMap | null | undefined): PresencePeer[] {
  return Object.keys(peers || {}).map(k => (peers || {})[k]!)
    .sort((a, b) => String(a.userName).localeCompare(String(b.userName)))
}

/** Cursor-Throttling (CURSOR_MIN_MS). */
export function shouldSendCursor(lastSentMs: number | null | undefined, atMs?: number | null, minMs?: number | null): boolean {
  const m = minMs == null ? CURSOR_MIN_MS : minMs
  return ((atMs == null ? nowMs() : +atMs) - (lastSentMs || 0)) >= m
}

/* ---------- Appwrite-artige Zeilen (rein: Body/Perms/Queries; transport-frei) ---------- */

export function sharePerms(ownerId: string): string[] {
  const o = String(ownerId || '')
  return [
    'read("users")',
    'update("user:' + o + '")',
    'delete("user:' + o + '")',
  ]
}

// Append-only: Events werden nie aktualisiert (kein update-Perm) –
// eigene Rows darf der Autor loeschen (Aufraeumen), fremde nie.
export function eventPerms(userId: string): string[] {
  const u = String(userId || '')
  return [
    'read("users")',
    'delete("user:' + u + '")',
  ]
}

export interface ShareRowInput {
  shareId?: string | null
  bookId?: string
  ownerId?: string
  ownerName?: string
  title?: string
  mode?: string | null
  pageId?: string | null
  expiresAt?: string | null
  revoked?: boolean
  snapshot?: unknown
  createdAt?: string
  updatedAt?: string
}

export interface ShareRowBody {
  shareId: string | null
  bookId: string
  ownerId: string
  ownerName: string
  title: string
  mode: ShareMode
  pageId: string | null
  expiresAt: string | null
  revoked: boolean
  snapshot: string
  createdAt: string
  updatedAt: string
}

export function shareRowBody(input: ShareRowInput | null | undefined): ShareRowBody {
  const i = input || {}
  return {
    shareId: normalizeCode(i.shareId),
    bookId: String(i.bookId || ''),
    ownerId: String(i.ownerId || ''),
    ownerName: String(i.ownerName || '').slice(0, 64),
    title: String(i.title || 'Geteilte Seite').slice(0, 160),
    mode: normalizeMode(i.mode),
    pageId: i.pageId == null ? null : String(i.pageId),
    expiresAt: i.expiresAt || null,
    revoked: !!i.revoked,
    snapshot: typeof i.snapshot === 'string' ? i.snapshot : JSON.stringify(i.snapshot == null ? {} : i.snapshot),
    createdAt: i.createdAt || msToIso(nowMs()),
    updatedAt: i.updatedAt || msToIso(nowMs()),
  }
}

export interface EventRowBody { row: Omit<LiveEvent, 'kind'> & { kind: LiveEventKind }; permissions: string[] }

export function eventRowBody(ev: LiveEvent, permsFor?: string[] | null): EventRowBody {
  if (!validateEvent(ev)) throw new Error('Event ungültig')
  return {
    row: {
      shareId: ev.shareId,
      userId: ev.userId,
      userName: ev.userName,
      userColor: ev.userColor,
      kind: ev.kind,
      payload: ev.payload,
      createdAt: ev.createdAt,
    },
    permissions: permsFor || eventPerms(ev.userId),
  }
}

/** Query-Bauer (Appwrite-2.x-JSON-Queries). */
export const EQ = {
  limit: (n: number): string => JSON.stringify({ method: 'limit', values: [n] }),
  orderAsc: (a: string): string => JSON.stringify({ method: 'orderAsc', attribute: a }),
  orderDesc: (a: string): string => JSON.stringify({ method: 'orderDesc', attribute: a }),
  equal: (a: string, v: unknown): string => JSON.stringify({ method: 'equal', attribute: a, values: [v] }),
  greaterThan: (a: string, v: unknown): string => JSON.stringify({ method: 'greaterThan', attribute: a, values: [v] }),
  cursorAfter: (id: string): string => JSON.stringify({ method: 'cursorAfter', values: [id] }),
}

export function eventQueries(shareId: string, sinceIso?: string | null): string[] {
  const qs = [EQ.equal('shareId', shareId), EQ.orderAsc('$createdAt'), EQ.limit(100)]
  if (sinceIso) qs.push(EQ.greaterThan('$createdAt', sinceIso))
  return qs
}
