// Federwerk Sync-Logik – faithful TypeScript ESM port of js/appwrite-sync.js.
//
//   Gerät A -> lokaler Cache -> Server -> lokaler Cache -> Gerät B
//
// Nur die *reine* Sync-Logik (original "reine Helfer (testbar)" + die
// Last-Write-Wins-Auflösung + Konflikt-Kopien + Tombstones + SHA-256-Content-
// Hashing aus syncNow). Kein Netzwerk, kein DOM, kein localStorage, keine
// Zufallszahlen/Uhr intern: alles hineingereicht, alles testbar.
//
// - Notizen: lokales Buch <-> Dokument (id, title, folderId, content,
//   createdAt, updatedAt, deletedAt). content ist ein v1/v2-Envelope:
//   Notebooks `{v:1, pages}`, Decks `{v:2, pages, kind, cards, deckOptions,
//   reviewLog}` (bookEnvelope/parseEnvelope; der Hash (hashableBook) deckt
//   Titel, Ordner, Seiten UND Deckfelder ab). v2-Hashbasis.
// - Tombstones: gelöschte Bücher reisen mit deletedAt; remote gelöschte
//   werden lokal entfernt (planRows localDelete, pushDelete, metaDrop,
//   makeTombstoneRow, revive).
// - Konflikt (beide Seiten geändert): planRows meldet `conflict`;
//   LWW/newest-wins löst `applyLastWriteWins`/`planRowsLWW` auf (neueste
//   Seite gewinnt; Gleichstand -> remote); der alte Konflikt-Kopie-Modus
//   bleibt verfügbar (makeConflictTitle/makeConflictCopy/Registry).
// - Content-Hashing: SHA-256 (pure-JS, hex lowercase) über
//   UTF-8(JSON.stringify(hashableBook(...))) – contentHash()/sha256Hex().
//
// DOM-frei ladbar: Entscheidungslogik ist rein und in Node testbar.

/* ---------- Typen ---------- */

/** Minimal-Buchform; unbekannte Felder bleiben erhalten (Heilung tolerant). */
export interface SyncBook {
  id?: string
  title?: string
  folderId?: string | null
  pages?: unknown[]
  kind?: string
  cards?: unknown[]
  deckOptions?: unknown
  reviewLog?: unknown[]
  updatedAt?: number
  [key: string]: unknown
}

/** Karteikarte: id optional, front/back Strings, Fremdkeys bleiben. */
export interface DeckCard {
  id?: string
  front: string
  back: string
  [key: string]: unknown
}

export interface DeckOptions {
  newPerDay: number
  maxReviewsPerDay: number
}

export type Grade = 'again' | 'hard' | 'good' | 'easy'

export interface ReviewEntry {
  t: number
  g: Grade
  id: string
}

export interface BookEnvelopeV1 {
  v: 1
  pages: unknown[]
}

export interface BookEnvelopeV2 {
  v: 2
  pages: unknown[]
  kind: 'flashcards'
  cards: DeckCard[]
  deckOptions: DeckOptions
  reviewLog: ReviewEntry[]
}

export type BookEnvelope = BookEnvelopeV1 | BookEnvelopeV2

/** Tolerant geparster Envelope (v1/v2/Altbestand/Müll). */
export interface ParsedEnvelope {
  pages: unknown[] | null
  kind: 'notebook' | 'flashcards'
  cards: unknown[]
  deckOptions: Record<string, unknown> | null
  reviewLog: unknown[]
}

/** Hash-Basis für Änderungserkennung (Titel + Ordner + Seiten + Deckfelder). */
export interface HashableBook {
  v: 2
  title: string
  folderId: string | null
  pages: unknown[]
  kind: 'notebook' | 'flashcards'
  cards: DeckCard[]
  deckOptions: DeckOptions | null
  reviewLog: ReviewEntry[]
}

export interface FolderLike {
  name?: string
  parentId?: string | null
  deleted?: boolean
  [key: string]: unknown
}

/* ---------- Sync-Entscheidung (planRows) ---------- */

/** local keyed by BOOK-ID: {hash, updatedAtMs}. */
export interface PlanLocal {
  hash: string
  updatedAtMs: number
}

/** remote keyed by BOOK-ID: {updatedAtMs, deletedAtMs|null}. */
export interface PlanRemote {
  updatedAtMs: number
  deletedAtMs?: number | null
  [key: string]: unknown
}

/** meta keyed by BOOK-ID: {rowId, hash, remoteUpdatedAtMs, createdAtMs}. */
export interface PlanMeta {
  rowId?: string
  hash?: string
  remoteUpdatedAtMs?: number
  createdAtMs?: number
  [key: string]: unknown
}

export type PushReason = 'new' | 'revive' | 'changed' | 'last-write-local'

export interface PushItem { id: string; reason: PushReason }
export interface IdItem { id: string }

export interface SyncPlan {
  push: PushItem[]
  pull: IdItem[]
  conflict: IdItem[]
  pushDelete: IdItem[]
  localDelete: IdItem[]
  download: IdItem[]
  metaDrop: IdItem[]
  adopt: IdItem[]
}

/* ---------- Konflikt-Kopien ---------- */

export interface ConflictCopyEntry {
  id: string
  title: string
  at: number
  sourceId: string | null
}

/* ---------- Zeilen-Form (Server spricht ms; Sync rechnet intern mit ISO) ---------- */

/** Server-Dokument (id, title, folderId, content, createdAt/updatedAt/deletedAt in ms). */
export interface ServerDoc {
  id: string
  title?: string
  folderId?: string | null
  content?: string
  createdAt?: number | null
  updatedAt?: number | null
  deletedAt?: number | null
  [key: string]: unknown
}

/** Interne Zeilenform (Appwrite-artig `$id`, ISO-Zeitstempel). */
export interface SyncRow {
  $id: string
  title: string
  folderId: string | null
  content: string
  createdAt: string | null
  updatedAt: string | null
  deletedAt: string | null
  [key: string]: unknown
}

export interface NoteMeta {
  updatedAtMs: number
  deletedAtMs: number | null
  title: string
}

/** Push-Daten für upsertRow (Notizen). */
export interface RowData {
  userId?: string
  title: string
  content: string
  contentFileId: string | null
  folderId: string | null
  createdAt: string
  updatedAt: string
  deletedAt: string | null
}

/* ---------- Konstanten ---------- */

export const ROWMAP_KEY = 'federwerkRowMapV1' // bookId -> {rowId, hash, remoteUpdatedAtMs, createdAtMs}
export const LASTPULL_KEY = 'federwerkLastPullV1' // {notes: iso|null, folders: iso|null}
export const FOLDERS_KEY = 'federwerkFoldersV1' // id -> {name, parentId, updatedAtMs, deleted?}
export const FOLDERMETA_KEY = 'federwerkFolderMetaV1' // id -> {hash, remoteUpdatedAtMs}
export const CONFLICTS_KEY = 'federwerkConflictsV1' // [{id, title, at, sourceId}] – unbestätigte Konflikt-Kopien
export const CONFLICTS_MAX = 50
// Früher 40000 – die Grenze kam von Appwrites 64-KB-Zeilenlimit. Eigener Server
// hat sie nicht, Inhalte gehen immer inline. Konstante bleibt als Export.
export const OFFLOAD_BYTES = Infinity
export const AWFILE = 'awfile:'
export const REVIEW_LOG_MAX = 1000
export const TOMBSTONE_TITLE = '(gelöscht)'
export const CONFLICT_TITLE_RE = /\(Konflikt /
// Kein Query-Dialekt mehr: Server kennt nur ?since=/?limit=; Sync braucht den
// vollständigen Bestand. Original-Export Q.
export const Q = null

const GRADES: Record<string, 1> = { again: 1, hard: 1, good: 1, easy: 1 }
const ROW_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,35}$/

/* ---------- reine Helfer ---------- */

export function msToIso(ms: number): string {
  try { return new Date(ms).toISOString() } catch { return new Date(0).toISOString() }
}

export function isoToMs(iso: string | null | undefined): number {
  const t = Date.parse(iso || '')
  return Number.isFinite(t) ? t : 0
}

// Dokument-ID: ^[a-zA-Z0-9][a-zA-Z0-9._-]{0,35}$ – sonst mappen.
// Die Grenze hier ist historisch und bleibt, damit vorhandene IDs stabil sind.
export function rowIdForBook(id: unknown): string {
  const s = String(id || '')
  if (ROW_ID_RE.test(s)) return s
  const clean = s.toLowerCase().replace(/[^a-z0-9._-]/g, '').replace(/^[^a-z0-9]+/, '')
  return ('b' + (clean || 'book')).slice(0, 36)
}

export function isAwFileRef(s: unknown): boolean {
  return typeof s === 'string' && s.startsWith(AWFILE) && s.length > AWFILE.length + 31
}

export function hashFromAwRef(s: unknown): string | null {
  return isAwFileRef(s) ? (s as string).slice(AWFILE.length).toLowerCase() : null
}

export type RewriteDir = 'push' | 'pull'
export interface RewriteResult { pages: unknown[]; missing: string[] }

// Klont Seiten und ersetzt Bild-Refs: push (ref->hash) bzw. pull (hash->ref).
// pull: nicht materialisierbare awfile-Refs -> src=null -> Eintrag entfernt.
export function rewriteRefs(
  pages: unknown[] | null | undefined,
  map: Record<string, string>,
  dir: RewriteDir,
): RewriteResult {
  const out = deepClone(pages || []) as unknown[]
  const missing: string[] = []
  const rep = (val: unknown): unknown => {
    if (typeof val !== 'string') return val
    if (dir === 'push') {
      if (map[val]) return AWFILE + map[val]
      return val
    }
    const h = hashFromAwRef(val)
    if (!h) return val
    if (map[h]) return map[h]
    missing.push(h)
    return null // nicht materialisierbar -> Aufrufer entfernt Eintrag
  }
  for (const page of out) {
    const p = page as { images?: Array<{ src?: unknown } | null>; bg?: unknown } | null
    if (!p || typeof p !== 'object') continue
    if (Array.isArray(p.images)) {
      for (const im of p.images) if (im) im.src = rep(im.src)
      p.images = p.images.filter((im) => im && im.src)
    }
    if (typeof p.bg === 'string') {
      const nb = rep(p.bg)
      p.bg = nb || null
    }
  }
  return { pages: out, missing: [...new Set(missing)] }
}

export function bookContentJson(book: SyncBook | null | undefined): string {
  return JSON.stringify(bookEnvelope(book))
}

export function parseContentJson(json: string | null | undefined): unknown[] | null {
  try {
    const p = JSON.parse(json || '')
    if (p && Array.isArray(p.pages)) return p.pages
  } catch { /* ignore */ }
  return null
}

/* ---------- Deck-Normalisierung ---------- */

export function isDeckBook(b: unknown): boolean {
  const kind = b && typeof b === 'object' ? (b as { kind?: unknown }).kind : undefined
  return kind === 'flashcards' || kind === 'deck'
}

export function normDeckCards(cards: unknown): DeckCard[] {
  if (!Array.isArray(cards)) return []
  const out: DeckCard[] = []
  for (const c of cards) {
    if (!c || typeof c !== 'object') continue
    const src = c as Record<string, unknown>
    out.push(Object.assign({}, src, {
      id: typeof src.id === 'string' && src.id ? src.id : undefined,
      front: typeof src.front === 'string' ? src.front : String(src.front == null ? '' : src.front),
      back: typeof src.back === 'string' ? src.back : String(src.back == null ? '' : src.back),
    }) as DeckCard)
  }
  return out
}

export function normDeckOptions(o: unknown): DeckOptions {
  const src = (o && typeof o === 'object') ? o as Record<string, unknown> : {}
  return {
    newPerDay: Math.max(1, Math.min(500, Math.round(num(src.newPerDay, 20)))),
    maxReviewsPerDay: Math.max(1, Math.min(2000, Math.round(num(src.maxReviewsPerDay, 100)))),
  }
}

export function normReviewLog(log: unknown): ReviewEntry[] {
  if (!Array.isArray(log)) return []
  const out: ReviewEntry[] = []
  for (const e of log) {
    if (!e || typeof e !== 'object') continue
    const rec = e as Record<string, unknown>
    const t = Number(rec.t)
    if (!isFinite(t) || typeof rec.g !== 'string' || !GRADES[rec.g]) continue
    out.push({ t: Math.round(t), g: rec.g as Grade, id: typeof rec.id === 'string' ? rec.id : '' })
  }
  return out.length > REVIEW_LOG_MAX ? out.slice(out.length - REVIEW_LOG_MAX) : out
}

/* ---------- Envelope v1/v2 ---------- */

// Envelope eines Buchs (pages optional überschrieben, z. B. nach Ref-Rewrite).
// Notebooks reisen schlank als {v:1, pages}; Decks als
// {v:2, pages, kind:'flashcards', cards, deckOptions, reviewLog}.
// hasDeckData zwingt v2; Fremdkeys bleiben unberührt (Heilung tolerant).
export function bookEnvelope(b: SyncBook | null | undefined, pages?: unknown[]): BookEnvelope {
  const pg = pages !== undefined ? pages : ((b && b.pages) || [])
  const bb = (b || {}) as SyncBook
  const hasDeckData = (Array.isArray(bb.cards) && bb.cards.length > 0)
    || (bb.deckOptions !== undefined && bb.deckOptions !== null && typeof bb.deckOptions === 'object')
    || (Array.isArray(bb.reviewLog) && bb.reviewLog.length > 0)
  if (!isDeckBook(bb) && !hasDeckData) return { v: 1, pages: pg }
  return {
    v: 2,
    pages: pg,
    kind: 'flashcards',
    cards: normDeckCards(bb.cards),
    deckOptions: normDeckOptions(bb.deckOptions),
    reviewLog: normReviewLog(bb.reviewLog),
  }
}

// Tolerant: v1/v2/Altbestand/Müll -> {pages|null, kind, cards, deckOptions, reviewLog}.
export function parseEnvelope(json: string | null | undefined): ParsedEnvelope {
  const out: ParsedEnvelope = { pages: null, kind: 'notebook', cards: [], deckOptions: null, reviewLog: [] }
  let p: unknown = null
  try { p = JSON.parse(json || '') } catch { return out }
  if (!p || typeof p !== 'object') return out
  const rec = p as Record<string, unknown>
  if (Array.isArray(rec.pages)) out.pages = rec.pages
  else return out
  if (rec.kind === 'flashcards' || rec.kind === 'deck') out.kind = 'flashcards'
  if (Array.isArray(rec.cards)) out.cards = rec.cards
  if (rec.deckOptions && typeof rec.deckOptions === 'object') out.deckOptions = rec.deckOptions as Record<string, unknown>
  if (Array.isArray(rec.reviewLog)) out.reviewLog = rec.reviewLog
  return out
}

// Übernimmt Remote-Envelope ins lokale Buch (kind immer, Deckfelder nur bei
// Decks – ein Notebook-Envelope löscht lokale Karten nie stillschweigend).
export function applyEnvelopeToBook<T extends SyncBook>(b: T, env: ParsedEnvelope | null | undefined): T {
  const isDeck = !!(env && env.kind === 'flashcards')
  b.kind = isDeck ? 'flashcards' : 'notebook'
  if (isDeck && env) {
    b.cards = normDeckCards(env.cards)
    b.deckOptions = normDeckOptions(env.deckOptions)
    b.reviewLog = normReviewLog(env.reviewLog)
  }
  return b
}

/* ---------- Hash-Basis + SHA-256-Content-Hashing ---------- */

export function hashableBook(b: SyncBook | null | undefined): HashableBook {
  const book = (b || {}) as SyncBook
  const deck = isDeckBook(book)
  return {
    v: 2,
    title: book.title || '',
    folderId: book.folderId || null,
    pages: book.pages || [],
    kind: deck ? 'flashcards' : 'notebook',
    cards: deck ? normDeckCards(book.cards) : [],
    deckOptions: deck ? normDeckOptions(book.deckOptions) : null,
    reviewLog: deck ? normReviewLog(book.reviewLog) : [],
  }
}

// JSON-Form der Hash-Basis (Key-Reihenfolge stabil wie im Original).
export function hashableBookJson(b: SyncBook | null | undefined): string {
  return JSON.stringify(hashableBook(b))
}

// SHA-256-Content-Hash eines Buchs: sha256Hex(UTF-8(JSON.stringify(hashableBook))).
// optional refMap {ref->hash} rewritet Bild-Refs push-artig vor dem Hashen
// (Original contentHashOf; ohne Store/Netz bleiben Refs sonst wie sie sind).
export function contentHash(b: SyncBook | null | undefined, refMap?: Record<string, string>): string {
  const book = (b || {}) as SyncBook
  let pages = book.pages || []
  if (refMap && Object.keys(refMap).length > 0) pages = rewriteRefs(pages, refMap, 'push').pages
  return sha256Hex(utf8(hashableBookJson(Object.assign({}, book, { pages }))))
}

// Aliasse (original intern contentHashOf; "sha256 content hashing").
export { contentHash as contentHashOf, contentHash as bookContentHash }

// Ordner-Hash: JSON [name, parentId, deleted?1:0].
export function folderHash(f: FolderLike | null | undefined): string {
  const folder = (f || {}) as FolderLike
  return JSON.stringify([folder.name || '', folder.parentId || null, folder.deleted ? 1 : 0])
}

/* ---------- planRows: LWW / newest-wins ---------- */

// Entscheidungslogik. local/remote keyed by BOOK-ID (Mapping macht Aufrufer).
// local: {id:{hash, updatedAtMs}}, remote: {id:{updatedAtMs, deletedAtMs|null}},
// meta: {id:{rowId, hash, remoteUpdatedAtMs}}.
//
// Faithful port: emitted `conflict` list; auflösen mit applyLastWriteWins
// (LWW/newest-wins, wie syncNow) oder planRowsLWW. Tombstones:
// r.deletedAtMs -> localDelete bzw. 'revive'-push; lokal fehlend + remote
// nicht gelöscht + meta -> pushDelete (Tombstone); metaDrop räumt auf.
export function planRows(
  local: Record<string, PlanLocal> | null | undefined,
  remote: Record<string, PlanRemote> | null | undefined,
  meta: Record<string, PlanMeta> | null | undefined,
): SyncPlan {
  const L = local || {}
  const R = remote || {}
  const M = meta || {}
  const push: PushItem[] = []
  const pull: IdItem[] = []
  const conflict: IdItem[] = []
  const pushDelete: IdItem[] = []
  const localDelete: IdItem[] = []
  const download: IdItem[] = []
  const metaDrop: IdItem[] = []
  const adopt: IdItem[] = []
  const ids = new Set([...Object.keys(L), ...Object.keys(R), ...Object.keys(M)])
  for (const id of ids) {
    const l = L[id] || null
    const r = R[id] || null
    const m = M[id] || null
    if (l && !r && !m) { push.push({ id, reason: 'new' }); continue }
    if (l && !r && m) {
      if (m.hash !== undefined && m.hash !== l.hash) push.push({ id, reason: 'revive' })
      else localDelete.push({ id })
      continue
    }
    if (!l && r && !r.deletedAtMs && !m) { download.push({ id }); continue }
    if (!l && r && !r.deletedAtMs && m) { pushDelete.push({ id }); continue }
    if (!l && (!r || r.deletedAtMs) && m) { metaDrop.push({ id }); continue }
    if (!l && !r && m) { metaDrop.push({ id }); continue }
    if (!l && !r) continue
    // beide Seiten vorhanden (r ist immer gesetzt; l&&!r laeuft oben weiter)
    const rr = r as PlanRemote
    const ll = l as PlanLocal | null
    if (rr.deletedAtMs) {
      if (m && m.hash !== undefined && m.hash !== (ll as PlanLocal).hash) push.push({ id, reason: 'revive' })
      else localDelete.push({ id })
      continue
    }
    if (!m) { adopt.push({ id }); continue } // Inhaltvergleich macht Aufrufer
    const lc = m.hash !== (ll as PlanLocal).hash
    const rc = rr.updatedAtMs > (m.remoteUpdatedAtMs || 0)
    if (!lc && !rc) continue
    if (!lc && rc) { pull.push({ id }); continue }
    if (lc && !rc) { push.push({ id, reason: 'changed' }); continue }
    conflict.push({ id })
  }
  return { push, pull, conflict, pushDelete, localDelete, download, metaDrop, adopt }
}

// LWW / newest-wins (original syncNow "Collaboration mode"): conflict-Einträge
// werden aufgelöst – lokale Seite neuer (local.updatedAtMs > remote.updatedAtMs)
// -> push 'last-write-local', sonst pull (Gleichstand -> remote gewinnt);
// conflict-Liste wird geleert. Nicht-mutierend.
export function applyLastWriteWins(
  plan: SyncPlan,
  local: Record<string, PlanLocal> | null | undefined,
  remote: Record<string, PlanRemote> | null | undefined,
): SyncPlan {
  const L = local || {}
  const R = remote || {}
  const lastWritePush: PushItem[] = []
  const lastWritePull: IdItem[] = []
  for (const item of plan.conflict) {
    const localTime = L[item.id] ? L[item.id]!.updatedAtMs : 0
    const remoteTime = R[item.id] ? R[item.id]!.updatedAtMs : 0
    if (localTime > remoteTime) lastWritePush.push({ id: item.id, reason: 'last-write-local' })
    else lastWritePull.push(item)
  }
  return {
    push: [...plan.push, ...lastWritePush],
    pull: [...plan.pull, ...lastWritePull],
    conflict: [],
    pushDelete: [...plan.pushDelete],
    localDelete: [...plan.localDelete],
    download: [...plan.download],
    metaDrop: [...plan.metaDrop],
    adopt: [...plan.adopt],
  }
}

// planRows + LWW/newest-wins in einem Schritt. Alias planRowsNewestWins.
export function planRowsLWW(
  local: Record<string, PlanLocal> | null | undefined,
  remote: Record<string, PlanRemote> | null | undefined,
  meta: Record<string, PlanMeta> | null | undefined,
): SyncPlan {
  return applyLastWriteWins(planRows(local, remote, meta), local, remote)
}

export { planRowsLWW as planRowsNewestWins }

/* ---------- Konflikt-Kopien ---------- */

// `${title || 'Notizen'} (Konflikt ${d})`, d = new Date(at).toLocaleString('de-DE').
export function makeConflictTitle(title: unknown, at: number): string {
  let d = ''
  try { d = new Date(at).toLocaleString('de-DE') } catch { /* ignore */ }
  return `${title || 'Notizen'} (Konflikt ${d})`
}

export function isConflictTitle(title: unknown): boolean {
  return CONFLICT_TITLE_RE.test(String(title || ''))
}

// Reine Konflikt-Kopie: Buch klonen, neue id + Konflikt-Titel; Original bleibt
// für remote-wins. id/at hineingereicht (kein Date.now/Random im Kern).
export function makeConflictCopy<T extends SyncBook>(b: T, id: string, at: number): T {
  const copy = deepClone(b)
  copy.id = id
  copy.title = makeConflictTitle(b.title, at)
  return copy
}

// Registry unbestätigter Konflikt-Kopien (rein + testbar; Persistenz macht Aufrufer).
export function parseConflictRegistry(v: unknown): ConflictCopyEntry[] {
  return Array.isArray(v)
    ? (v.filter((e) => e && (e as { id?: unknown }).id) as ConflictCopyEntry[])
    : []
}

export function recordConflictCopies(
  list: ConflictCopyEntry[] | null | undefined,
  entries: Array<Partial<ConflictCopyEntry>> | null | undefined,
  now: number,
): ConflictCopyEntry[] {
  const cur = parseConflictRegistry(list)
  const seen = new Set(cur.map((e) => e.id))
  const out = [...cur]
  for (const e of entries || []) {
    if (!e || !e.id || seen.has(e.id)) continue
    seen.add(e.id)
    out.unshift({ id: e.id, title: e.title || '', at: e.at || now, sourceId: e.sourceId || null })
  }
  return out.slice(0, CONFLICTS_MAX)
}

export function resolveConflictCopy(list: ConflictCopyEntry[] | null | undefined, id: string): ConflictCopyEntry[] {
  return parseConflictRegistry(list).filter((e) => e.id !== id)
}

export function clearConflictCopies(): ConflictCopyEntry[] { return [] }

// Lebende Konflikt-Kopien: Registry-Einträge, deren Buch noch existiert,
// plus Fallback über den Titel (z. B. andere Geräte ohne Registry).
export function listLiveConflictCopies<T extends SyncBook>(
  registry: ConflictCopyEntry[] | null | undefined,
  books: T[] | null | undefined,
): T[] {
  const ids = new Set(parseConflictRegistry(registry).map((e) => e.id))
  const out: T[] = []
  for (const b of books || []) {
    if (!b || !b.id) continue
    if (ids.has(String(b.id)) || isConflictTitle(b.title)) out.push(b)
  }
  return out
}

/* ---------- Tombstones ---------- */

// Tombstone-Zeile für Push-Delete (lokal gelöscht -> remote deletedAt=now):
// original syncNow upsertRow {title:'(gelöscht)', content:'', folderId:null,
// updatedAt=now, deletedAt=now, createdAt bleibt}. Content leer.
export function makeTombstoneRow(opts: {
  rowId: string
  userId?: string
  createdAtMs?: number | null
  atMs: number
}): RowData & { rowId: string } {
  const nowIso = msToIso(opts.atMs)
  return {
    rowId: opts.rowId,
    userId: opts.userId,
    title: TOMBSTONE_TITLE,
    content: '',
    contentFileId: null,
    folderId: null,
    createdAt: opts.createdAtMs ? msToIso(opts.createdAtMs) : nowIso,
    updatedAt: nowIso,
    deletedAt: nowIso,
  }
}

export function isTombstone(r: { deletedAtMs?: number | null; deletedAt?: unknown } | null | undefined): boolean {
  if (!r) return false
  if (r.deletedAtMs !== undefined) return r.deletedAtMs != null
  const d = r.deletedAt
  if (d === null || d === undefined) return false
  if (typeof d === 'number') return d !== 0
  if (typeof d === 'string') return d.length > 0
  return !!d
}

/* ---------- Zeilen-Normalisierung ---------- */

export function msToIsoLocal(ms: unknown): string | null {
  const n = Number(ms)
  if (!n) return null
  return new Date(n).toISOString()
}

export function toRow(d: ServerDoc): SyncRow {
  return {
    $id: d.id,
    title: d.title || '',
    folderId: d.folderId || null,
    content: d.content || '',
    createdAt: msToIsoLocal(d.createdAt),
    updatedAt: msToIsoLocal(d.updatedAt),
    deletedAt: d.deletedAt ? msToIsoLocal(d.deletedAt) : null,
  }
}

export function rowToNoteMeta(row: SyncRow): NoteMeta {
  return {
    updatedAtMs: isoToMs(row.updatedAt),
    deletedAtMs: row.deletedAt ? isoToMs(row.deletedAt) : null,
    title: row.title || '',
  }
}

// Push-Daten (upsertRow notes) aus lokalem Buch. createdAt aus meta, sonst now.
export function bookToRowData(
  b: SyncBook,
  opts: { userId?: string; createdAtMs?: number | null; atMs: number; content: string; contentFileId?: string | null },
): RowData {
  const nowIso = msToIso(opts.atMs)
  return {
    userId: opts.userId,
    title: b.title || '',
    content: opts.content,
    contentFileId: opts.contentFileId ?? null,
    folderId: b.folderId || null,
    createdAt: opts.createdAtMs ? msToIso(opts.createdAtMs) : nowIso,
    updatedAt: nowIso,
    deletedAt: null,
  }
}

/* ---------- SHA-256 (pure-JS, hex lowercase) ---------- */

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

const rotr = (x: number, n: number): number => (x >>> n) | (x << (32 - n))
const hex32 = (x: number): string => (x >>> 0).toString(16).padStart(8, '0')

export function sha256(bytes: Uint8Array | ArrayBuffer): string {
  const input = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  const len = input.length
  const bitLen = len * 8
  const withPad = ((len + 8) >> 6) + 1
  const total = withPad << 6
  const buf = new Uint8Array(total)
  buf.set(input); buf[len] = 0x80
  const view = new DataView(buf.buffer)
  view.setUint32(total - 8, Math.floor(bitLen / 4294967296), false)
  view.setUint32(total - 4, bitLen >>> 0, false)
  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19
  const W = new Uint32Array(64)
  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) W[i] = view.getUint32(off + i * 4, false)
    for (let i = 16; i < 64; i++) {
      const w15 = W[i - 15]!
      const w2 = W[i - 2]!
      const s0 = rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3)
      const s1 = rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10)
      W[i] = (W[i - 16]! + s0 + W[i - 7]! + s1) >>> 0
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const t1 = (h + S1 + ch + K[i]! + W[i]!) >>> 0
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const t2 = (S0 + maj) >>> 0
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0
  }
  return hex32(h0) + hex32(h1) + hex32(h2) + hex32(h3) + hex32(h4) + hex32(h5) + hex32(h6) + hex32(h7)
}

// SHA-256-Hex (lowercase) eines Byte-Arrays (original FederwerkFiles.sha256Hex, pure).
export function sha256Hex(bytes: Uint8Array | ArrayBuffer): string { return sha256(bytes) }

// SHA-256-Hex eines UTF-8-Strings.
export function sha256HexText(s: string): string { return sha256(utf8(s)) }

export function utf8(s: string): Uint8Array { return new TextEncoder().encode(s) }

/* ---------- intern ---------- */

function num(v: unknown, fb: number): number {
  const n = Number(v)
  return isFinite(n) ? n : fb
}

function deepClone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T
}
