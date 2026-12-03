/* Federwerk – Store/Modell (Bibliothek, Undo/Redo, Persistenz). TypeScript ESM.
 *
 * Port von js/store.js (Persistenz-/Blob-Schicht) plus dem Modell-Teil aus
 * js/app.js (state, newBook/newPage, Seiten-CRUD, History, Dirty-Tracking).
 * DOM-frei und ohne Laufzeit-Abhängigkeiten: Storage und Blob-Store werden
 * injiziert, es gibt keinen Zugriff auf localStorage/IndexedDB/window/document.
 *
 * Persistenz (wie js/store.js):
 * - `persistJson` entfernt Laufzeit-Keys (beginnend mit `_`) in EINEM
 *   stringify-Durchlauf; `stripRuntime` liefert die bereinigte Objektkopie.
 * - `parseLegacy` akzeptiert nur Objekte mit `books[]`.
 * - Zustand klein halten, Bilder als `blob:<id>` referenzieren; `extractBook`
 *   lagert dataURLs ein, `inlineBook` loest sie fuer Export/Cloud wieder auf.
 * - `init`-Semantik: primaerer Slot -> Legacy-Slot (+Migration) -> null.
 *
 * Modell (wie js/app.js):
 * - state = { books, folders, openBookId, openPageId } (Zusatzfelder bleiben).
 * - Undo/Redo speichert JSON-Snapshots der Seite bzw. aller Seiten (Budget:
 *   60 Eintraege / 48 MB, aeltester zuerst).
 * - Seiten-CRUD haelt die aktive Seite und `book.updatedAt` aktuell; die
 *   letzte Seite eines Buchs ist nicht loeschbar.
 */

import type { Book, BookKind, Card, Folder, Library, Page } from './types.ts'
import { ensureFolders } from './folders.ts'
import type { FoldersStateInput } from './folders.ts'
import { buildTemplatePage } from './pages-import.ts'

export const STATE_KEY = 'state'
export const LS_KEY = 'grimoire-dnd-v1'
export const PLACEHOLDER = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'

export const UNDO_MAX_ENTRIES = 60
export const UNDO_MAX_BYTES = 48 * 1024 * 1024
export const SAVE_DEBOUNCE_MS = 400

export type MaybePromise<T> = T | Promise<T>

/** Bibliotheks-State; unbekannte Felder (Sync, Split, …) bleiben erhalten. */
export type StoreState = Library & Record<string, unknown>

export interface StoreStateInput {
  books?: unknown
  folders?: unknown
  openBookId?: unknown
  openPageId?: unknown
  [key: string]: unknown
}

/* ---------- injizierte Persistenz ---------- */

/** Primaerer Zustands-Slot (z. B. IndexedDB `kv/state`) + optionales Legacy-Backup. */
export interface StoreStorage {
  read(): MaybePromise<string | null>
  write(json: string): MaybePromise<void>
  /** Legacy-Slot (z. B. localStorage) als Migrationsquelle. */
  readLegacy?(): MaybePromise<string | null>
  /** Backup nach erfolgreichem Primaer-Write (Quota-Fehler werden geschluckt). */
  writeBackup?(json: string): MaybePromise<void>
}

export interface BlobRecord { mime: string; bytes: Uint8Array }

/** Bild-Blob-Store (z. B. IndexedDB `blobs`); IDs sind kurz und opak. */
export interface BlobStorage {
  put(id: string, rec: BlobRecord): MaybePromise<void>
  get(id: string): MaybePromise<BlobRecord | null>
}

/** Einfacher In-Memory-Store fuer Tests und No-IDB-Laufzeiten (fluechtig). */
export class MemoryStoreStorage implements StoreStorage {
  primary: string | null = null
  legacy: string | null = null
  writes = 0
  backups = 0

  read(): string | null { return this.primary }
  write(json: string): void { this.primary = json; this.writes++ }
  readLegacy(): string | null { return this.legacy }
  writeBackup(json: string): void { this.legacy = json; this.backups++ }
}

export class MemoryBlobStorage implements BlobStorage {
  readonly map = new Map<string, BlobRecord>()

  put(id: string, rec: BlobRecord): void { this.map.set(id, rec) }
  get(id: string): BlobRecord | null { return this.map.get(id) ?? null }
  clear(): void { this.map.clear() }
  stats(): { count: number; bytes: number } {
    let bytes = 0
    for (const rec of this.map.values()) bytes += rec.bytes.length || 0
    return { count: this.map.size, bytes }
  }
}

export function createMemoryBlobStorage(): MemoryBlobStorage { return new MemoryBlobStorage() }

/* ---------- IDs ---------- */

export function uid(): string {
  try {
    const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto
    if (c && typeof c.randomUUID === 'function') {
      return c.randomUUID().replace(/-/g, '').slice(0, 12)
    }
  } catch { /* Fallback unten */ }
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4)
}

export function newBlobId(): string {
  return 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10)
}

/* ---------- reine Helfer (js/store.js) ---------- */

export function isBlobRef(s: unknown): s is string {
  return typeof s === 'string' && s.startsWith('blob:') && s.length > 5
}

export function isDataUrl(s: unknown): s is string {
  return typeof s === 'string' && s.startsWith('data:image/')
}

export function blobRefId(ref: string): string { return ref.slice(5) }

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const B64_LOOKUP = (() => {
  const t = new Int16Array(128).fill(-1)
  for (let i = 0; i < B64.length; i++) t[B64.charCodeAt(i)] = i
  return t
})()

function b64Value(code: number, input: string): number {
  const v = code < 128 ? B64_LOOKUP[code]! : -1
  if (v < 0) throw new Error('ungültiges base64')
  return v
}

function decodeBase64(input: string): Uint8Array {
  let s = input.replace(/\s+/g, '')
  if (s.length % 4 === 2) s += '=='
  else if (s.length % 4 === 3) s += '='
  if (s.length % 4 !== 0) throw new Error('ungültiges base64')
  const pad = s.endsWith('==') ? 2 : s.endsWith('=') ? 1 : 0
  const out = new Uint8Array((s.length / 4) * 3 - pad)
  let p = 0
  for (let i = 0; i < s.length; i += 4) {
    const c2 = s.charCodeAt(i + 2)
    const c3 = s.charCodeAt(i + 3)
    const a = b64Value(s.charCodeAt(i), s)
    const b = b64Value(s.charCodeAt(i + 1), s)
    const c = c2 === 61 ? 0 : b64Value(c2, s)
    const d = c3 === 61 ? 0 : b64Value(c3, s)
    const n = (a << 18) | (b << 12) | (c << 6) | d
    if (p < out.length) out[p++] = (n >> 16) & 255
    if (p < out.length) out[p++] = (n >> 8) & 255
    if (p < out.length) out[p++] = n & 255
  }
  return out
}

function encodeBase64(bytes: Uint8Array): string {
  let out = ''
  let i = 0
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!
    out += B64.charAt((n >> 18) & 63) + B64.charAt((n >> 12) & 63)
      + B64.charAt((n >> 6) & 63) + B64.charAt(n & 63)
  }
  const rest = bytes.length - i
  if (rest === 1) {
    const n = bytes[i]! << 16
    out += B64.charAt((n >> 18) & 63) + B64.charAt((n >> 12) & 63) + '=='
  } else if (rest === 2) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8)
    out += B64.charAt((n >> 18) & 63) + B64.charAt((n >> 12) & 63)
      + B64.charAt((n >> 6) & 63) + '='
  }
  return out
}

export function dataUrlToBytes(du: string | null | undefined): { mime: string; bytes: Uint8Array } {
  const m = /^data:([^;,]+)?(;base64)?,(.*)$/.exec(du || '')
  if (!m) throw new Error('kein dataURL')
  const mime = m[1] || 'image/jpeg'
  let bytes: Uint8Array
  if (m[2]) {
    bytes = decodeBase64(m[3] ?? '')
  } else {
    bytes = new TextEncoder().encode(decodeURIComponent(m[3] ?? ''))
  }
  return { mime, bytes }
}

export function bytesToDataUrl(bytes: Uint8Array, mime?: string | null): string {
  const type = mime || 'image/jpeg'
  return 'data:' + type + ';base64,' + encodeBase64(bytes)
}

/** Alle Bild-Referenzen eines Buchs (Seitenbilder, Hintergrund, Karteikarten). */
export function collectRefs(book: Book | null | undefined): string[] {
  const refs: string[] = []
  if (!book) return refs
  if (Array.isArray(book.pages)) {
    for (const p of book.pages) {
      if (Array.isArray(p.images)) {
        for (const im of p.images) if (im && im.src) refs.push(im.src)
      }
      if (p.bg) refs.push(p.bg)
    }
  }
  if (Array.isArray(book.cards)) {
    for (const c of book.cards) {
      if (c && c.frontImg) refs.push(c.frontImg)
      if (c && c.backImg) refs.push(c.backImg)
    }
  }
  return refs
}

/** Persistenz-JSON in einem Durchlauf; Laufzeit-Keys (`_…`) entfallen. */
export function persistJson(state: unknown): string {
  return JSON.stringify(state, runtimeReplacer)
}

export function runtimeReplacer(key: string, value: unknown): unknown {
  return key && key[0] === '_' ? undefined : value
}

/** Bereinigte Objektkopie ohne Laufzeit-Keys (Tests, Export). */
export function stripRuntime(state: unknown): unknown {
  const parsed: unknown = JSON.parse(persistJson(state))
  return parsed
}

export function parseLegacy(raw: string | null | undefined): StoreState | null {
  if (!raw) return null
  try {
    const p: unknown = JSON.parse(raw)
    if (p && typeof p === 'object' && Array.isArray((p as { books?: unknown }).books)) {
      return p as StoreState
    }
  } catch { /* ignorieren */ }
  return null
}

/* ---------- Blob-Transformation ---------- */

/** dataURL einlagern -> `blob:<id>` (ohne Blob-Store: re-encodiert inline). */
export async function putDataUrl(
  du: string,
  blobs?: BlobStorage | null,
  makeId: () => string = newBlobId,
): Promise<string> {
  if (!isDataUrl(du)) return du
  try {
    const { mime, bytes } = dataUrlToBytes(du)
    if (!blobs) return bytesToDataUrl(bytes, mime)
    const id = makeId()
    await blobs.put(id, { mime, bytes })
    return 'blob:' + id
  } catch {
    return du
  }
}

/** `blob:<id>` -> dataURL; leerer String, wenn der Blob fehlt. */
export async function dataUrl(ref: string | null | undefined, blobs?: BlobStorage | null): Promise<string> {
  if (!ref) return ''
  if (!isBlobRef(ref)) return ref
  if (!blobs) return ''
  const rec = await blobs.get(blobRefId(ref))
  if (!rec || !rec.bytes) return ''
  return bytesToDataUrl(rec.bytes, rec.mime)
}

/** Export-Format: alle blob:-Refs -> dataURL (portabel fuer JSON/Cloud). */
export async function inlineBook(
  book: Book | null | undefined,
  blobs?: BlobStorage | null,
): Promise<Book | null | undefined> {
  if (!book) return book
  const copy = JSON.parse(JSON.stringify(book)) as Book
  if (Array.isArray(copy.pages)) {
    for (const p of copy.pages) {
      if (Array.isArray(p.images)) {
        for (const im of p.images) {
          if (im && isBlobRef(im.src)) im.src = await dataUrl(im.src, blobs)
        }
      }
      if (isBlobRef(p.bg)) p.bg = await dataUrl(p.bg, blobs)
    }
  }
  if (Array.isArray(copy.cards)) {
    for (const c of copy.cards) {
      if (c && isBlobRef(c.frontImg)) c.frontImg = await dataUrl(c.frontImg, blobs)
      if (c && isBlobRef(c.backImg)) c.backImg = await dataUrl(c.backImg, blobs)
    }
  }
  return copy
}

/** Import-Format: alle dataURLs -> blob:-Refs (in place, gibt book zurueck). */
export async function extractBook(
  book: Book | null | undefined,
  blobs?: BlobStorage | null,
  makeId: () => string = newBlobId,
): Promise<Book | null | undefined> {
  if (!book) return book
  if (Array.isArray(book.pages)) {
    for (const p of book.pages) {
      if (Array.isArray(p.images)) {
        for (const im of p.images) {
          if (im && isDataUrl(im.src)) im.src = await putDataUrl(im.src, blobs, makeId)
        }
      }
      if (isDataUrl(p.bg)) p.bg = await putDataUrl(p.bg, blobs, makeId)
    }
  }
  if (Array.isArray(book.cards)) {
    for (const c of book.cards) {
      if (c && isDataUrl(c.frontImg)) c.frontImg = await putDataUrl(c.frontImg, blobs, makeId)
      if (c && isDataUrl(c.backImg)) c.backImg = await putDataUrl(c.backImg, blobs, makeId)
    }
  }
  return book
}

/** Anzahl der dataURL-Bilder eines Buchs (vor der Migration). */
export function countInlineImages(book: Book | null | undefined): number {
  return collectRefs(book).filter(isDataUrl).length
}

/* ---------- State-Normalisierung / Migration ---------- */

export function emptyState(): StoreState {
  return { books: [], folders: [], openBookId: null, openPageId: null }
}

/** 1:1-Port von js/store.js `withDefaults` (mutiert und gibt dasselbe Objekt zurueck). */
export function withDefaults(input: unknown): StoreState {
  const s = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  s.openBookId = s.openBookId || null
  s.openPageId = s.openPageId || null
  if (!Array.isArray(s.books)) s.books = []
  if (!Array.isArray(s.folders)) s.folders = []
  try {
    const folders = s.folders as Array<{ id?: unknown } | null>
    const valid = new Set<unknown>(folders.map(f => f && f.id))
    for (const b of s.books as Array<Record<string, unknown> | null>) {
      if (b && b.folderId != null && !valid.has(b.folderId)) b.folderId = null
    }
  } catch { /* tolerieren */ }
  return s as unknown as StoreState
}

/** Ladenormalisierung: Defaults + Ordner-Heilung/Sortierung (wie app.js load). */
export function normalizeState(input: unknown): StoreState {
  const state = withDefaults(input)
  try {
    ensureFolders(state as unknown as FoldersStateInput)
  } catch { /* kaputte Ordner tolerieren */ }
  return state
}

/** Legacy-Migration: dataURLs in Blobs auslagern; Anzahl in `_migratedImages`. */
export async function migrateBlobs(
  state: StoreState,
  blobs?: BlobStorage | null,
  makeId: () => string = newBlobId,
): Promise<number> {
  let migrated = 0
  for (const b of state.books) {
    const before = countInlineImages(b)
    await extractBook(b, blobs, makeId)
    migrated += before
  }
  return migrated
}

export interface LoadStateOptions {
  blobs?: BlobStorage | null
  /** Default true: `normalizeState` (Defaults + Ordner-Heilung). */
  normalize?: boolean
  /** Blob-ID-Generator fuer die Legacy-Migration (testbar). */
  makeId?: () => string
}

/**
 * Boot wie js/store.js `init`: primaerer Slot -> Legacy-Slot (+Migration) ->
 * null. Der Aufrufer legt bei null ein Starter-Buch an.
 */
export async function loadState(
  storage: StoreStorage,
  opts: LoadStateOptions = {},
): Promise<StoreState | null> {
  let primaryRaw: string | null = null
  try { primaryRaw = await storage.read() } catch { primaryRaw = null }
  const fromPrimary = parseLegacy(primaryRaw)
  if (fromPrimary) return opts.normalize === false ? withDefaults(fromPrimary) : normalizeState(fromPrimary)

  let legacyRaw: string | null = null
  if (storage.readLegacy) {
    try { legacyRaw = await storage.readLegacy() } catch { legacyRaw = null }
  }
  const legacy = parseLegacy(legacyRaw)
  if (legacy) {
    const state = opts.normalize === false ? withDefaults(legacy) : normalizeState(legacy)
    const migrated = opts.blobs
      ? await migrateBlobs(state, opts.blobs, opts.makeId ?? newBlobId)
      : 0
    await saveNow(state, storage)
    state._migratedImages = migrated
    return state
  }
  return null
}

/** Starter-Bibliothek wie app.js `load()` bei leerem State. */
export function createStarterState(opts: NewBookOptions = {}): StoreState {
  const state = emptyState()
  const book = newBook('Mein erstes Federwerk-Buch', true, 'notebook', opts)
  state.books.push(book)
  state.openBookId = book.id
  state.openPageId = book.pages[0]?.id ?? null
  return state
}

/* ---------- Persistenz serialisieren ---------- */

export function serializeState(state: StoreState): string { return persistJson(state) }

export function deserializeState(raw: string | null | undefined): StoreState | null {
  return parseLegacy(raw)
}

export async function saveNow(state: StoreState, storage: StoreStorage): Promise<string> {
  const json = persistJson(state)
  await storage.write(json)
  if (storage.writeBackup) {
    try { await storage.writeBackup(json) } catch { /* Quota: Primaer-Slot traegt */ }
  }
  return json
}

let saveTimer: ReturnType<typeof setTimeout> | null = null

export function saveSoon(state: StoreState, storage: StoreStorage, delay = SAVE_DEBOUNCE_MS): void {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    saveTimer = null
    void saveNow(state, storage).catch(() => { /* Fehler meldet der Aufrufer */ })
  }, delay)
}

export function cancelSaveSoon(): void {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = null
}

/* ---------- Modell-Helfer ---------- */

export function getBook(state: StoreState, id: string | null | undefined): Book | null {
  if (!id) return null
  return state.books.find(b => b && b.id === id) ?? null
}

export function getOpenBook(state: StoreState): Book | null {
  return getBook(state, state.openBookId)
}

export function getPage(book: Book | null | undefined, pageId: string | null | undefined): Page | null {
  if (!book || !pageId || !Array.isArray(book.pages)) return null
  return book.pages.find(p => p && p.id === pageId) ?? null
}

/** Aktive Seite mit Fallback auf die erste Seite (wie app.js currentPage). */
export function currentPage(state: StoreState): Page | null {
  const book = getOpenBook(state)
  if (!book) return null
  return getPage(book, state.openPageId) ?? book.pages[0] ?? null
}

export function touchBook(state: StoreState, now = Date.now()): Book | null {
  const book = getOpenBook(state)
  if (book) book.updatedAt = now
  return book
}

/* ---------- Auswahl / offene Ansicht ---------- */

export interface Selection { selBox: string | null; selImg: string | null }

export function createSelection(): Selection { return { selBox: null, selImg: null } }

export function clearSelection(selection: Selection): void {
  selection.selBox = null
  selection.selImg = null
}

export function selectText(selection: Selection, id: string): void {
  selection.selBox = id
  selection.selImg = null
}

export function selectImage(selection: Selection, id: string): void {
  selection.selImg = id
  selection.selBox = null
}

/** Buch oeffnen; ohne pageId die erste Seite (wie app.js openBookView). */
export function setOpenBook(state: StoreState, bookId: string, pageId?: string | null): boolean {
  const book = getBook(state, bookId)
  if (!book) return false
  state.openBookId = book.id
  state.openPageId = pageId || book.pages[0]?.id || null
  return true
}

export function setOpenPage(state: StoreState, pageId: string | null): boolean {
  const book = getOpenBook(state)
  if (!book) return false
  if (pageId && !getPage(book, pageId)) return false
  state.openPageId = pageId
  return true
}

/* ---------- Undo / Redo (js/app.js History) ---------- */

export interface HistoryEntry {
  bookId: string
  pageId: string | null
  page?: Page
  pages?: Page[]
  [key: string]: unknown
}

export interface HistoryState { undo: string[]; redo: string[] }

export interface HistoryOptions { maxEntries?: number; maxBytes?: number }
export interface RestoreOptions { selection?: Selection; now?: number }

export function createHistory(): HistoryState { return { undo: [], redo: [] } }

export function historyState(
  state: StoreState,
  allPages = false,
  pageId?: string | null,
): string | null {
  const book = getOpenBook(state)
  if (!book) return null
  const pid = pageId || state.openPageId
  if (allPages) return JSON.stringify({ bookId: book.id, pageId: pid, pages: book.pages })
  const page = getPage(book, pid)
  if (!page) return null
  return JSON.stringify({ bookId: book.id, pageId: page.id, page })
}

export function historyBytes(stack: string[]): number {
  let bytes = 0
  for (const entry of stack) bytes += entry ? entry.length : 0
  return bytes
}

/** Budget: max. 60 Eintraege / 48 MB; mindestens ein Eintrag bleibt. */
export function trimHistory(
  stack: string[],
  maxEntries = UNDO_MAX_ENTRIES,
  maxBytes = UNDO_MAX_BYTES,
): string[] {
  if (!Array.isArray(stack)) return stack
  while (stack.length > maxEntries) stack.shift()
  let bytes = historyBytes(stack)
  while (stack.length > 1 && bytes > maxBytes) {
    const first = stack.shift()
    bytes -= first ? first.length : 0
  }
  return stack
}

export function snapshot(
  state: StoreState,
  history: HistoryState,
  allPages = false,
  pageId?: string | null,
): boolean {
  const entry = historyState(state, allPages, pageId)
  if (!entry) return false
  history.undo.push(entry)
  trimHistory(history.undo)
  history.redo = []
  return true
}

export function restoreSnapshot(
  state: StoreState,
  json: string,
  opts: RestoreOptions = {},
): boolean {
  const book = getOpenBook(state)
  if (!book) return false
  let s: HistoryEntry
  try { s = JSON.parse(json) as HistoryEntry } catch { return false }
  if (!s || s.bookId !== book.id) return false
  if (s.pages) {
    book.pages = s.pages
    if (!book.pages.some(p => p && p.id === s.pageId)) {
      s.pageId = book.pages[0]?.id ?? null
    }
  } else {
    const idx = book.pages.findIndex(p => p && p.id === s.pageId)
    if (idx === -1 || !s.page) return false
    book.pages[idx] = s.page
  }
  if (s.pageId) state.openPageId = s.pageId
  if (opts.selection) clearSelection(opts.selection)
  book.updatedAt = opts.now ?? Date.now()
  return true
}

/**
 * Einen Schritt zwischen den Stapeln bewegen: Gegen-Snapshot wird vor dem
 * Zuruecknehmen aufgezeichnet (Seitenwechsel ist Teil des Zustands).
 */
export function moveHistory(
  state: StoreState,
  history: HistoryState,
  from: string[],
  to: string[],
  opts: RestoreOptions = {},
): boolean {
  if (!from.length) return false
  const entry = from[from.length - 1]!
  let s: HistoryEntry
  try { s = JSON.parse(entry) as HistoryEntry } catch { return false }
  const book = getOpenBook(state)
  if (!book || book.id !== s.bookId) return false
  const inverse = historyState(state, !!s.pages)
  if (!inverse) return false
  to.push(inverse)
  trimHistory(to)
  from.pop()
  return restoreSnapshot(state, entry, opts)
}

export function undo(state: StoreState, history: HistoryState, opts: RestoreOptions = {}): boolean {
  return moveHistory(state, history, history.undo, history.redo, opts)
}

export function redo(state: StoreState, history: HistoryState, opts: RestoreOptions = {}): boolean {
  return moveHistory(state, history, history.redo, history.undo, opts)
}

/* ---------- Bücher / Seiten anlegen ---------- */

export interface IdOptions { now?: number; makeId?: () => string }

export interface NewBookOptions extends IdOptions {
  id?: string
  folderId?: string | null
  lang?: string
  paper?: string
}

export function newPage(id?: string): Page {
  return { id: id || uid(), strokes: [], texts: [], images: [], bg: null }
}

export function defaultDeckOptions(): { newPerDay: number; maxReviewsPerDay: number } {
  return { newPerDay: 20, maxReviewsPerDay: 100 }
}

function starterCard(front: string, back: string, id: string, now: number): Card {
  return {
    id,
    front,
    back,
    frontImg: null,
    backImg: null,
    createdAt: now,
    updatedAt: now,
    ease: 2.5,
    interval: 0,
    reps: 0,
    lapses: 0,
    due: now,
    lastReview: null,
    suspended: false,
    totalReviews: 0,
    correctReviews: 0,
  }
}

export function newBook(
  title?: string,
  withStarter = false,
  kind: BookKind = 'notebook',
  opts: NewBookOptions = {},
): Book {
  const now = opts.now ?? Date.now()
  const genId = opts.makeId ?? uid
  const bookKind: BookKind = kind === 'flashcards' ? 'flashcards' : 'notebook'
  const book: Book = {
    id: opts.id || genId(),
    title: title || 'Neues Buch',
    kind: bookKind,
    paper: opts.paper || 'grid-a4',
    updatedAt: now,
    folderId: opts.folderId ?? null,
    lang: opts.lang || 'de',
    pages: [newPage(genId())],
  }
  if (bookKind === 'flashcards') {
    book.cards = []
    book.deckOptions = defaultDeckOptions()
    if (withStarter) {
      const cards = book.cards
      cards.push(starterCard('Was ist die Hauptstadt von Frankreich?', 'Paris', genId(), now))
      cards.push(starterCard(
        'Vorderseite antippen → umdrehen, dann ehrlich bewerten: Nochmal / Hart / Gut / Leicht.',
        'So plant das SM-2-System deine nächste Wiederholung.',
        genId(),
        now,
      ))
    }
  } else if (withStarter) {
    const page = book.pages[0]
    if (page) {
      page.texts.push({
        id: genId(),
        x: 0.08,
        y: 0.05,
        html: '<h2>Willkommen im Federwerk</h2><p>• <b>Stift/Marker:</b> auf der Seite malen (Maus, Touch, Stylus)<br>• <b>Text:</b> Tool „T Text“ → auf Seite klicken → Doppelklick öffnet den großen Texteditor<br>• <b>Bild:</b> über 🖼 einfügen, in Auswahl-Modus ✥ verschieben &amp; skalieren<br>• <b>Radierer:</b> Striche antippen zum Löschen</p>',
      })
    }
  }
  return book
}

export function addBook(state: StoreState, book: Book, at: 'start' | 'end' = 'start'): Book {
  if (at === 'end') state.books.push(book)
  else state.books.unshift(book)
  return book
}

export function createNotebook(
  state: StoreState,
  title?: string,
  opts: NewBookOptions = {},
): Book {
  const book = newBook(title || 'Neues Buch ' + (state.books.length + 1), false, 'notebook', opts)
  addBook(state, book, 'start')
  return book
}

export function createFlashDeck(
  state: StoreState,
  title?: string,
  opts: NewBookOptions = {},
): Book {
  const n = state.books.filter(b => b && b.kind === 'flashcards').length + 1
  const book = newBook(title || 'Neues Deck ' + n, true, 'flashcards', opts)
  addBook(state, book, 'start')
  return book
}

/** Buch loeschen; offene Ansicht faellt auf das erste Buch zurueck. */
export function deleteBook(state: StoreState, id: string): Book | null {
  const idx = state.books.findIndex(b => b && b.id === id)
  if (idx < 0) return null
  const removed = state.books.splice(idx, 1)[0] ?? null
  if (!removed) return null
  if (state.openBookId === id) {
    const fallback = state.books[0] ?? null
    state.openBookId = fallback ? fallback.id : null
    state.openPageId = fallback ? (fallback.pages[0]?.id ?? null) : null
  }
  return removed
}

/** Buch kopieren: neue Buch-/Seiten-/Karten-IDs, Lernstand bleibt erhalten. */
export function duplicateBook(
  state: StoreState,
  id: string,
  opts: IdOptions = {},
): Book | null {
  const src = getBook(state, id)
  if (!src) return null
  const now = opts.now ?? Date.now()
  const genId = opts.makeId ?? uid
  const copy = JSON.parse(JSON.stringify(src)) as Book
  copy.id = genId()
  copy.title = src.title + ' (Kopie)'
  if (Array.isArray(copy.pages)) {
    for (const p of copy.pages) p.id = genId()
  }
  if (Array.isArray(copy.cards)) {
    for (const c of copy.cards) c.id = genId()
  }
  copy.updatedAt = now
  if (typeof copy.folderId !== 'string') copy.folderId = src.folderId || null
  state.books.unshift(copy)
  return copy
}

export function renameBook(
  state: StoreState,
  id: string,
  title: string | null | undefined,
  now = Date.now(),
): boolean {
  const book = getBook(state, id)
  if (!book) return false
  book.title = title || 'Unbenannt'
  book.updatedAt = now
  return true
}

export function moveBookToFolder(
  state: StoreState,
  bookId: string,
  folderId: string | null | undefined,
  folders: Folder[] | null = state.folders,
): boolean {
  const book = getBook(state, bookId)
  if (!book) return false
  if (folderId == null || folderId === '' || folderId === 'unsorted') {
    book.folderId = null
    book.updatedAt = Date.now()
    return true
  }
  if (Array.isArray(folders) && !folders.some(f => f && f.id === folderId)) return false
  book.folderId = folderId
  book.updatedAt = Date.now()
  return true
}

/* ---------- Seiten-CRUD ---------- */

export interface AddPageOptions extends IdOptions { afterPageId?: string | null }

export function addPage(state: StoreState, opts: AddPageOptions = {}): Page | null {
  const book = getOpenBook(state)
  if (!book) return null
  const now = opts.now ?? Date.now()
  const genId = opts.makeId ?? uid
  const page = newPage(genId())
  const after = opts.afterPageId ?? state.openPageId ?? null
  const idx = after ? book.pages.findIndex(p => p && p.id === after) : -1
  book.pages.splice(idx + 1, 0, page)
  state.openPageId = page.id
  book.updatedAt = now
  return page
}

export function duplicatePage(
  state: StoreState,
  pageId?: string | null,
  opts: IdOptions = {},
): Page | null {
  const book = getOpenBook(state)
  if (!book) return null
  const src = getPage(book, pageId || state.openPageId)
  if (!src) return null
  const now = opts.now ?? Date.now()
  const genId = opts.makeId ?? uid
  const copy = JSON.parse(JSON.stringify(src)) as Page
  copy.id = genId()
  const idx = book.pages.findIndex(p => p && p.id === src.id)
  book.pages.splice(idx + 1, 0, copy)
  state.openPageId = copy.id
  book.updatedAt = now
  return copy
}

/** Vorlage: Struktur/Hintergrund/Format, aber ohne Inhalt und mit neuer ID. */
export function duplicatePageAsTemplate(
  state: StoreState,
  pageId?: string | null,
  opts: IdOptions = {},
): Page | null {
  const book = getOpenBook(state)
  if (!book) return null
  const src = getPage(book, pageId || state.openPageId)
  if (!src) return null
  const now = opts.now ?? Date.now()
  const genId = opts.makeId ?? uid
  const tpl = buildTemplatePage(src) as unknown as Page
  tpl.id = genId()
  const idx = book.pages.findIndex(p => p && p.id === src.id)
  book.pages.splice(idx + 1, 0, tpl)
  state.openPageId = tpl.id
  book.updatedAt = now
  return tpl
}

/** Letzte Seite ist geschuetzt (wie app.js deletePage). */
export function deletePage(
  state: StoreState,
  pageId?: string | null,
  now = Date.now(),
): Page | null {
  const book = getOpenBook(state)
  if (!book || book.pages.length <= 1) return null
  const idx = book.pages.findIndex(p => p && p.id === (pageId || state.openPageId))
  if (idx < 0) return null
  const removed = book.pages.splice(idx, 1)[0] ?? null
  if (!removed) return null
  state.openPageId = book.pages[Math.max(0, idx - 1)]?.id ?? null
  book.updatedAt = now
  return removed
}

export function clearPage(
  state: StoreState,
  pageId?: string | null,
  now = Date.now(),
): boolean {
  const book = getOpenBook(state)
  if (!book) return false
  const page = getPage(book, pageId || state.openPageId) ?? book.pages[0] ?? null
  if (!page) return false
  page.strokes = []
  page.texts = []
  page.images = []
  book.updatedAt = now
  return true
}

/* ---------- Dirty-Tracking ---------- */

export interface DirtyFlag { dirty: boolean; savedAt: number | null }

export function createDirtyFlag(): DirtyFlag { return { dirty: false, savedAt: null } }

export function markDirty(flag: DirtyFlag): void { flag.dirty = true }

export function markSaved(flag: DirtyFlag, at = Date.now()): void {
  flag.dirty = false
  flag.savedAt = at
}

/* ---------- Store-Session (Storage/Blobs injiziert) ---------- */

export interface FederwerkStoreOptions {
  storage?: StoreStorage
  blobs?: BlobStorage | null
  now?: () => number
  makeId?: () => string
  saveDelay?: number
  /** Default true beim Laden; false = nur withDefaults. */
  normalizeFolders?: boolean
  onChange?: (state: StoreState) => void
}

/**
 * Duenne Session um State + History + Storage. Alle Modell-Helfer oben sind
 * auch ohne Session nutzbar; die Session ergaenzt die App-Semantik
 * (Snapshot vor Seiten-CRUD, Dirty-Flag, Debounce, Auswahl/History leeren).
 */
export class FederwerkStore {
  state: StoreState
  history: HistoryState
  selection: Selection
  dirtyFlag: DirtyFlag
  readonly options: FederwerkStoreOptions
  private readonly listeners: Array<(state: StoreState) => void> = []
  private saveTimer: ReturnType<typeof setTimeout> | null = null

  constructor(state?: unknown, options: FederwerkStoreOptions = {}) {
    this.options = options
    this.state = state === undefined
      ? emptyState()
      : (options.normalizeFolders === false ? withDefaults(state) : normalizeState(state))
    this.history = createHistory()
    this.selection = createSelection()
    this.dirtyFlag = createDirtyFlag()
  }

  static async load(options: FederwerkStoreOptions & { storage: StoreStorage }): Promise<FederwerkStore | null> {
    const state = await loadState(options.storage, {
      blobs: options.blobs,
      normalize: options.normalizeFolders,
      makeId: options.makeId,
    })
    if (!state) return null
    return new FederwerkStore(state, { ...options, normalizeFolders: false })
  }

  static async loadOrCreate(options: FederwerkStoreOptions & { storage: StoreStorage }): Promise<FederwerkStore> {
    const loaded = await FederwerkStore.load(options)
    if (loaded) return loaded
    const store = new FederwerkStore(createStarterState({
      now: options.now ? options.now() : undefined,
      makeId: options.makeId,
    }), { ...options, normalizeFolders: false })
    await store.saveNow()
    return store
  }

  get dirty(): boolean { return this.dirtyFlag.dirty }

  subscribe(fn: (state: StoreState) => void): () => void {
    if (typeof fn !== 'function') return () => {}
    this.listeners.push(fn)
    return () => {
      const idx = this.listeners.indexOf(fn)
      if (idx >= 0) this.listeners.splice(idx, 1)
    }
  }

  private now(): number { return this.options.now ? this.options.now() : Date.now() }

  private genId(): string { return this.options.makeId ? this.options.makeId() : uid() }

  private changed(): void {
    markDirty(this.dirtyFlag)
    try { this.options.onChange?.(this.state) } catch { /* Zuhörer tolerieren */ }
    for (const fn of this.listeners) {
      try { fn(this.state) } catch { /* Zuhörer tolerieren */ }
    }
  }

  touch(): Book | null {
    const book = touchBook(this.state, this.now())
    return book
  }

  async saveNow(): Promise<string> {
    const storage = this.options.storage
    if (!storage) throw new Error('kein Storage injiziert')
    const json = await saveNow(this.state, storage)
    markSaved(this.dirtyFlag, this.now())
    return json
  }

  saveSoon(delay = this.options.saveDelay ?? SAVE_DEBOUNCE_MS): void {
    markDirty(this.dirtyFlag)
    if (!this.options.storage) return
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      void this.saveNow().catch(() => { /* Fehler meldet der Aufrufer */ })
    }, delay)
  }

  cancelSave(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = null
  }

  async flush(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer)
      this.saveTimer = null
      await this.saveNow()
    }
  }

  snapshot(allPages = false, pageId?: string | null): boolean {
    return snapshot(this.state, this.history, allPages, pageId)
  }

  restore(json: string): boolean {
    const ok = restoreSnapshot(this.state, json, {
      selection: this.selection,
      now: this.now(),
    })
    if (ok) this.changed()
    return ok
  }

  undo(): boolean {
    const ok = undo(this.state, this.history, { selection: this.selection, now: this.now() })
    if (ok) this.changed()
    return ok
  }

  redo(): boolean {
    const ok = redo(this.state, this.history, { selection: this.selection, now: this.now() })
    if (ok) this.changed()
    return ok
  }

  openBook(id: string, pageId?: string | null): boolean {
    if (!setOpenBook(this.state, id, pageId)) return false
    this.history.undo = []
    this.history.redo = []
    clearSelection(this.selection)
    this.changed()
    return true
  }

  setPage(pageId: string | null): boolean {
    if (!setOpenPage(this.state, pageId)) return false
    this.changed()
    return true
  }

  selectText(id: string): void { selectText(this.selection, id) }

  selectImage(id: string): void { selectImage(this.selection, id) }

  clearSelection(): void { clearSelection(this.selection) }

  addPage(opts: AddPageOptions = {}): Page | null {
    if (!getOpenBook(this.state)) return null
    snapshot(this.state, this.history, true)
    const page = addPage(this.state, { ...opts, now: opts.now ?? this.now(), makeId: opts.makeId ?? (() => this.genId()) })
    if (page) this.changed()
    return page
  }

  duplicatePage(pageId?: string | null, opts: IdOptions = {}): Page | null {
    if (!getOpenBook(this.state)) return null
    snapshot(this.state, this.history, true)
    const page = duplicatePage(this.state, pageId, { now: opts.now ?? this.now(), makeId: opts.makeId ?? (() => this.genId()) })
    if (page) this.changed()
    return page
  }

  duplicatePageAsTemplate(pageId?: string | null, opts: IdOptions = {}): Page | null {
    if (!getOpenBook(this.state)) return null
    snapshot(this.state, this.history, true)
    const page = duplicatePageAsTemplate(this.state, pageId, { now: opts.now ?? this.now(), makeId: opts.makeId ?? (() => this.genId()) })
    if (page) this.changed()
    return page
  }

  deletePage(pageId?: string | null): Page | null {
    const book = getOpenBook(this.state)
    if (!book || book.pages.length <= 1) return null
    snapshot(this.state, this.history, true)
    const page = deletePage(this.state, pageId, this.now())
    if (page) this.changed()
    return page
  }

  clearPage(pageId?: string | null): boolean {
    if (!getOpenBook(this.state)) return false
    snapshot(this.state, this.history, false, pageId)
    const ok = clearPage(this.state, pageId, this.now())
    if (ok) this.changed()
    return ok
  }

  createNotebook(title?: string, opts: NewBookOptions = {}): Book {
    const book = createNotebook(this.state, title, { now: this.now(), makeId: () => this.genId(), ...opts })
    this.openBook(book.id)
    return book
  }

  createFlashDeck(title?: string, opts: NewBookOptions = {}): Book {
    const book = createFlashDeck(this.state, title, { now: this.now(), makeId: () => this.genId(), ...opts })
    this.openBook(book.id)
    return book
  }

  deleteBook(id: string): Book | null {
    const book = deleteBook(this.state, id)
    if (book) this.changed()
    return book
  }

  duplicateBook(id: string, opts: IdOptions = {}): Book | null {
    const book = duplicateBook(this.state, id, { now: opts.now ?? this.now(), makeId: opts.makeId ?? (() => this.genId()) })
    if (book) this.changed()
    return book
  }

  renameBook(id: string, title: string | null | undefined): boolean {
    const ok = renameBook(this.state, id, title, this.now())
    if (ok) this.changed()
    return ok
  }

  moveBookToFolder(id: string, folderId: string | null | undefined): boolean {
    const ok = moveBookToFolder(this.state, id, folderId)
    if (ok) this.changed()
    return ok
  }
}
