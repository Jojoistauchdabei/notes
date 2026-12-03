import { test, expect } from 'bun:test'
import {
  FederwerkStore,
  MemoryBlobStorage,
  MemoryStoreStorage,
  addPage,
  bytesToDataUrl,
  clearPage,
  collectRefs,
  createHistory,
  createSelection,
  createStarterState,
  currentPage,
  dataUrl,
  dataUrlToBytes,
  deleteBook,
  deletePage,
  deserializeState,
  duplicateBook,
  duplicatePage,
  duplicatePageAsTemplate,
  extractBook,
  getOpenBook,
  getPage,
  historyBytes,
  inlineBook,
  isBlobRef,
  isDataUrl,
  loadState,
  moveBookToFolder,
  newBook,
  newPage,
  normalizeState,
  parseLegacy,
  persistJson,
  redo,
  renameBook,
  restoreSnapshot,
  saveNow,
  selectImage,
  selectText,
  serializeState,
  setOpenBook,
  setOpenPage,
  snapshot,
  stripRuntime,
  trimHistory,
  undo,
  withDefaults,
} from './store.ts'
import type { Book, Card } from './types.ts'
import type { StoreState } from './store.ts'

function seq(prefix = 'x'): () => string {
  let n = 0
  return () => prefix + (++n)
}

function testState(): StoreState {
  const book = newBook('Buch', false, 'notebook', { id: 'b1', now: 1000, makeId: seq('p') })
  book.pages.push(newPage('p2'))
  return { books: [book], folders: [], openBookId: 'b1', openPageId: 'p1' }
}

function testCard(overrides: Partial<Card> = {}): Card {
  return {
    id: 'c1',
    front: 'Frage',
    back: 'Antwort',
    frontImg: null,
    backImg: null,
    createdAt: 1,
    updatedAt: 1,
    ease: 2.5,
    interval: 0,
    reps: 0,
    lapses: 0,
    due: 1,
    lastReview: null,
    suspended: false,
    totalReviews: 0,
    correctReviews: 0,
    ...overrides,
  }
}

/* ---------- Undo / Redo ---------- */

test('undo/redo restores a page snapshot and keeps the active page', () => {
  const state = testState()
  const history = createHistory()
  const book = state.books[0]!
  const page = getPage(book, 'p1')!

  expect(snapshot(state, history)).toBe(true)
  page.strokes.push({ tool: 'pen', color: '#000', size: 2, points: [{ x: 1, y: 2 }] })
  expect(getPage(book, 'p1')!.strokes.length).toBe(1)

  expect(undo(state, history)).toBe(true)
  expect(getPage(book, 'p1')!.strokes.length).toBe(0)
  expect(state.openPageId).toBe('p1')
  expect(history.undo.length).toBe(0)
  expect(history.redo.length).toBe(1)

  expect(redo(state, history)).toBe(true)
  expect(getPage(book, 'p1')!.strokes.length).toBe(1)
  expect(state.openPageId).toBe('p1')
  expect(history.undo.length).toBe(1)
  expect(history.redo.length).toBe(0)

  expect(undo(state, createHistory())).toBe(false)
  expect(redo(state, createHistory())).toBe(false)
})

test('all-pages undo/redo carries page switches with the snapshot', () => {
  const state = testState()
  const history = createHistory()
  const book = state.books[0]!

  expect(snapshot(state, history, true)).toBe(true)
  const added = addPage(state, { afterPageId: 'p1', now: 2000, makeId: () => 'p3' })
  expect(added?.id).toBe('p3')
  expect(book.pages.map(p => p.id)).toEqual(['p1', 'p3', 'p2'])
  expect(state.openPageId).toBe('p3')

  expect(undo(state, history)).toBe(true)
  expect(book.pages.map(p => p.id)).toEqual(['p1', 'p2'])
  expect(state.openPageId).toBe('p1')

  expect(redo(state, history)).toBe(true)
  expect(book.pages.map(p => p.id)).toEqual(['p1', 'p3', 'p2'])
  expect(state.openPageId).toBe('p3')
})

test('history is book-scoped: undo does nothing after opening another book', () => {
  const state = testState()
  const history = createHistory()
  const other = newBook('Anderes', false, 'notebook', { id: 'b2', now: 1, makeId: seq('q') })
  state.books.push(other)

  snapshot(state, history)
  state.openBookId = 'b2'
  state.openPageId = other.pages[0]!.id

  expect(undo(state, history)).toBe(false)
  expect(history.undo.length).toBe(1)
  expect(history.redo.length).toBe(0)
})

test('undo refuses when the snapshotted page disappeared', () => {
  const state = testState()
  const history = createHistory()
  const book = state.books[0]!
  snapshot(state, history)
  book.pages = book.pages.filter(p => p.id !== 'p1')
  state.openPageId = 'p2'

  // historyState() for the inverse needs a current page; p2 exists, but the
  // entry is for the deleted page. The inverse exists, so restore runs and
  // simply cannot find the page.
  expect(undo(state, history)).toBe(false)
})

test('trimHistory enforces entry and byte budgets but keeps one entry', () => {
  expect(trimHistory(['a', 'b', 'c'], 2, 1000)).toEqual(['b', 'c'])
  expect(trimHistory(['aaaa', 'bbbb'], 60, 5)).toEqual(['bbbb'])
  expect(trimHistory(['x'.repeat(100)], 60, 10)).toEqual(['x'.repeat(100)])
  expect(historyBytes(['ab', 'cde'])).toBe(5)
})

test('restoreSnapshot ignores foreign books and malformed JSON', () => {
  const state = testState()
  const entry = JSON.stringify({ bookId: 'other', pageId: 'p1', page: newPage('p1') })
  expect(restoreSnapshot(state, entry)).toBe(false)
  expect(restoreSnapshot(state, '{')).toBe(false)
})

/* ---------- Normalisierung / Migration ---------- */

test('parseLegacy only accepts objects with a books array', () => {
  expect(parseLegacy(null)).toBeNull()
  expect(parseLegacy('')).toBeNull()
  expect(parseLegacy('kein json')).toBeNull()
  expect(parseLegacy('{}')).toBeNull()
  expect(parseLegacy('{"books":{}}')).toBeNull()
  expect(parseLegacy('{"books":[]}')).toEqual({ books: [] })
})

test('withDefaults repairs malformed arrays, open ids and dangling folder ids', () => {
  const raw: Record<string, unknown> = {
    books: [
      { id: 'b1', folderId: 'ghost' },
      { id: 'b2', folderId: 'f1' },
      null,
    ],
    folders: [{ id: 'f1' }],
    openBookId: '',
    openPageId: 0,
  }
  const state = withDefaults(raw)
  expect(state).toBe(raw as unknown as StoreState)
  expect(state.books.length).toBe(3)
  expect((state.books[0] as unknown as { folderId: string | null }).folderId).toBeNull()
  expect((state.books[1] as unknown as { folderId: string | null }).folderId).toBe('f1')
  expect(state.openBookId).toBeNull()
  expect(state.openPageId).toBeNull()

  const empty = withDefaults({ books: 'nope', folders: 42 })
  expect(empty.books).toEqual([])
  expect(empty.folders).toEqual([])
})

test('normalizeState heals folders, drops nameless folders and sorts', () => {
  const state = normalizeState({
    books: [
      { id: 'b1', pages: [], folderId: 'ghost' },
      { id: 'b2', pages: [], folderId: 'f1' },
    ],
    folders: [
      { id: 'f2', name: '  Zwei  ', parentId: null, createdAt: 1, updatedAt: 2 },
      { id: 'f1', name: 'Arbeit', parentId: null, createdAt: 1, updatedAt: 2 },
      { id: 'f3', name: '   ', parentId: null, createdAt: 1, updatedAt: 2 },
    ],
  })
  expect(state.folders.map(f => f.name)).toEqual(['Arbeit', 'Zwei'])
  expect((state.books[0] as unknown as { folderId: string | null }).folderId).toBeNull()
  expect((state.books[1] as unknown as { folderId: string | null }).folderId).toBe('f1')
})

test('loadState prefers the primary slot and does not rewrite it', async () => {
  const storage = new MemoryStoreStorage()
  const state = testState()
  storage.primary = JSON.stringify(state)
  const loaded = await loadState(storage)
  expect(loaded?.books.length).toBe(1)
  expect(storage.writes).toBe(0)
  expect((loaded as unknown as { _migratedImages?: number })._migratedImages).toBeUndefined()
})

test('loadState migrates legacy dataURLs to blob refs and persists', async () => {
  const legacyBook = newBook('Alt', false, 'notebook', { id: 'b1', now: 1, makeId: seq('p') })
  const page = legacyBook.pages[0]!
  page.images.push({ id: 'i1', x: 0, y: 0, w: 0.2, src: 'data:image/png;base64,AAEC' })
  page.bg = 'data:image/png;base64,AAEC'
  legacyBook.cards = [testCard({ frontImg: 'data:image/png;base64,AAEC' })]
  const legacy = { books: [legacyBook], folders: [], openBookId: 'b1', openPageId: page.id }

  const storage = new MemoryStoreStorage()
  storage.legacy = JSON.stringify(legacy)
  const blobs = new MemoryBlobStorage()
  const ids = seq('blob')
  const state = await loadState(storage, { blobs, makeId: ids })

  expect(state).not.toBeNull()
  const book = state!.books[0]!
  expect(book.pages[0]!.images[0]!.src).toBe('blob:blob1')
  expect(book.pages[0]!.bg).toBe('blob:blob2')
  expect(book.cards![0]!.frontImg).toBe('blob:blob3')
  expect(blobs.map.size).toBe(3)
  expect(storage.writes).toBe(1)
  expect(storage.backups).toBe(1)
  expect((state as unknown as { _migratedImages?: number })._migratedImages).toBe(3)
  expect(JSON.parse(storage.primary!)._migratedImages).toBeUndefined()
})

test('loadState returns null without primary or legacy state', async () => {
  expect(await loadState(new MemoryStoreStorage())).toBeNull()
  const storage = new MemoryStoreStorage()
  storage.primary = '{"books":{}}'
  storage.legacy = 'kein json'
  expect(await loadState(storage)).toBeNull()
})

test('dataURL and blob helpers roundtrip without DOM globals', async () => {
  const bytes = new Uint8Array([0, 1, 2, 250, 255])
  const du = bytesToDataUrl(bytes, 'image/png')
  const decoded = dataUrlToBytes(du)
  expect(decoded.mime).toBe('image/png')
  expect(Array.from(decoded.bytes)).toEqual(Array.from(bytes))
  expect(bytesToDataUrl(decoded.bytes, decoded.mime)).toBe(du)

  const svg = dataUrlToBytes('data:image/svg+xml,%3Csvg%3E')
  expect(new TextDecoder().decode(svg.bytes)).toBe('<svg>')
  expect(isDataUrl('data:image/png;base64,AA==')).toBe(true)
  expect(isDataUrl('data:text/plain,hi')).toBe(false)
  expect(isBlobRef('blob:abc')).toBe(true)
  expect(isBlobRef('blob:')).toBe(false)
})

test('inlineBook resolves blob refs while extractBook re-stores them', async () => {
  const blobs = new MemoryBlobStorage()
  blobs.put('b1', { mime: 'image/png', bytes: new Uint8Array([1, 2, 3]) })
  const book = newBook('Bild', false, 'notebook', { id: 'b1', now: 1, makeId: seq('p') })
  const page = book.pages[0]!
  page.images.push({ id: 'i1', x: 0.1, y: 0.1, w: 0.2, src: 'blob:b1' })
  page.bg = 'blob:b1'
  book.cards = [testCard({ frontImg: 'blob:b1' })]
  expect(collectRefs(book)).toEqual(['blob:b1', 'blob:b1', 'blob:b1'])

  const inlined = await inlineBook(book, blobs)
  const inlinedPage = inlined!.pages[0]!
  expect(inlinedPage.images[0]!.src.startsWith('data:image/png;base64,')).toBe(true)
  expect(inlinedPage.bg!.startsWith('data:image/png;base64,')).toBe(true)
  expect(book.pages[0]!.images[0]!.src).toBe('blob:b1')

  const ids = seq('x')
  const extracted = await extractBook(inlined, blobs, ids)
  expect(extracted!.pages[0]!.images[0]!.src).toBe('blob:x1')
  expect(await dataUrl('blob:b1', blobs)).toBe(bytesToDataUrl(new Uint8Array([1, 2, 3]), 'image/png'))
  expect(await dataUrl('blob:missing', blobs)).toBe('')
  expect(await dataUrl('data:image/png;base64,AA==', blobs)).toBe('data:image/png;base64,AA==')
})

/* ---------- CRUD ---------- */

test('newBook/newPage create the Federwerk defaults and starter content', () => {
  const plain = newBook(undefined, false, 'notebook', { id: 'b1', now: 123, makeId: () => 'p1' })
  expect(plain.id).toBe('b1')
  expect(plain.title).toBe('Neues Buch')
  expect(plain.kind).toBe('notebook')
  expect(plain.paper).toBe('grid-a4')
  expect(plain.folderId).toBeNull()
  expect(plain.lang).toBe('de')
  expect(plain.updatedAt).toBe(123)
  expect(plain.pages.length).toBe(1)
  expect(plain.pages[0]!.id).toBe('p1')

  const starter = newBook('Start', true, 'notebook', { id: 'b2', now: 1, makeId: seq('s') })
  expect(starter.pages[0]!.texts.length).toBe(1)
  expect(starter.pages[0]!.texts[0]!.html).toContain('Willkommen im Federwerk')

  const deck = newBook('Deck', true, 'flashcards', { id: 'b3', now: 5, makeId: seq('d') })
  expect(deck.kind).toBe('flashcards')
  expect(deck.cards?.length).toBe(2)
  expect(deck.deckOptions).toEqual({ newPerDay: 20, maxReviewsPerDay: 100 })
  expect(deck.cards?.[0]?.front).toContain('Hauptstadt')
})

test('setOpenBook/setOpenPage follow app fallbacks', () => {
  const state = testState()
  state.openBookId = null
  state.openPageId = null
  expect(getOpenBook(state)).toBeNull()
  expect(setOpenBook(state, 'nope')).toBe(false)
  expect(setOpenBook(state, 'b1')).toBe(true)
  expect(state.openPageId).toBe('p1')
  expect(setOpenPage(state, 'p2')).toBe(true)
  expect(state.openPageId).toBe('p2')
  expect(setOpenPage(state, 'ghost')).toBe(false)
  expect(currentPage(state)?.id).toBe('p2')
})

test('addPage inserts after the active page and opens the new page', () => {
  const state = testState()
  state.openPageId = 'p1'
  const page = addPage(state, { afterPageId: 'p1', now: 3000, makeId: () => 'p3' })
  expect(page?.id).toBe('p3')
  expect(state.books[0]!.pages.map(p => p.id)).toEqual(['p1', 'p3', 'p2'])
  expect(state.openPageId).toBe('p3')
  expect(state.books[0]!.updatedAt).toBe(3000)
})

test('duplicatePage clones content with a fresh id and inserts after source', () => {
  const state = testState()
  const source = getPage(state.books[0]!, 'p1')!
  source.strokes.push({ tool: 'pen', color: '#000', size: 2, points: [{ x: 1, y: 1 }] })
  const copy = duplicatePage(state, 'p1', { now: 4000, makeId: () => 'copy' })
  expect(copy?.id).toBe('copy')
  expect(copy?.strokes.length).toBe(1)
  expect(copy?.strokes).not.toBe(source.strokes)
  expect(state.books[0]!.pages.map(p => p.id)).toEqual(['p1', 'copy', 'p2'])
  expect(state.openPageId).toBe('copy')
})

test('duplicatePageAsTemplate keeps background/format but clears content', () => {
  const state = testState()
  const source = getPage(state.books[0]!, 'p1')!
  source.bg = 'blob:bg'
  source.size = { w: 800, h: 600 }
  source.strokes.push({ tool: 'pen', color: '#000', size: 2, points: [{ x: 1, y: 1 }] })
  source.texts.push({ id: 't', x: 0, y: 0, html: 'Text' })
  source.images.push({ id: 'i', x: 0, y: 0, w: 0.1, src: 'blob:i' })

  const tpl = duplicatePageAsTemplate(state, 'p1', { now: 5000, makeId: () => 'tpl' })
  expect(tpl?.id).toBe('tpl')
  expect(tpl?.bg).toBe('blob:bg')
  expect(tpl?.size).toEqual({ w: 800, h: 600 })
  expect(tpl?.strokes).toEqual([])
  expect(tpl?.texts).toEqual([])
  expect(tpl?.images).toEqual([])
  expect(state.openPageId).toBe('tpl')
})

test('deletePage protects the last page and selects the previous one', () => {
  const state = testState()
  state.openPageId = 'p2'
  const removed = deletePage(state, 'p2', 6000)
  expect(removed?.id).toBe('p2')
  expect(state.books[0]!.pages.map(p => p.id)).toEqual(['p1'])
  expect(state.openPageId).toBe('p1')
  expect(state.books[0]!.updatedAt).toBe(6000)
  expect(deletePage(state, 'p1')).toBeNull()
})

test('clearPage empties strokes/texts/images only', () => {
  const state = testState()
  const page = getPage(state.books[0]!, 'p1')!
  page.bg = 'blob:bg'
  page.strokes.push({ tool: 'pen', color: '#000', size: 2, points: [{ x: 1, y: 1 }] })
  page.texts.push({ id: 't', x: 0, y: 0, html: 'Text' })
  page.images.push({ id: 'i', x: 0, y: 0, w: 0.1, src: 'blob:i' })
  expect(clearPage(state, 'p1', 7000)).toBe(true)
  expect(page.strokes).toEqual([])
  expect(page.texts).toEqual([])
  expect(page.images).toEqual([])
  expect(page.bg).toBe('blob:bg')
  expect(state.books[0]!.updatedAt).toBe(7000)
})

test('deleteBook falls back to the first remaining book/page', () => {
  const state = testState()
  const second = newBook('Zweites', false, 'notebook', { id: 'b2', now: 1, makeId: () => 'q1' })
  state.books.push(second)
  state.openBookId = 'b1'
  state.openPageId = 'p1'

  const removed = deleteBook(state, 'b1')
  expect(removed?.id).toBe('b1')
  expect(state.books.map(b => b.id)).toEqual(['b2'])
  expect(state.openBookId).toBe('b2')
  expect(state.openPageId).toBe('q1')

  deleteBook(state, 'b2')
  expect(state.openBookId).toBeNull()
  expect(state.openPageId).toBeNull()
  expect(deleteBook(state, 'missing')).toBeNull()
})

test('duplicateBook refreshes book/page/card ids and preserves folder/learning', () => {
  const state = testState()
  const src = state.books[0]!
  src.folderId = 'f1'
  src.cards = [testCard()]
  const ids = seq('n')
  const copy = duplicateBook(state, 'b1', { now: 9000, makeId: ids })
  expect(copy).not.toBeNull()
  expect(copy!.id).toBe('n1')
  expect(copy!.title).toBe('Buch (Kopie)')
  expect(copy!.folderId).toBe('f1')
  expect(copy!.pages[0]!.id).toBe('n2')
  expect(copy!.pages[1]!.id).toBe('n3')
  expect(copy!.cards![0]!.id).toBe('n4')
  expect(copy!.updatedAt).toBe(9000)
  expect(src.pages[0]!.id).toBe('p1')
  expect(src.cards![0]!.id).toBe('c1')
  expect(state.books[0]).toBe(copy)
})

test('renameBook/moveBookToFolder update metadata and validate targets', () => {
  const state = testState()
  state.folders = [{ id: 'f1', name: 'Arbeit', parentId: null, createdAt: 1, updatedAt: 1 }]
  expect(renameBook(state, 'b1', 'Neu', 50)).toBe(true)
  expect(state.books[0]!.title).toBe('Neu')
  expect(state.books[0]!.updatedAt).toBe(50)
  expect(renameBook(state, 'b1', '')).toBe(true)
  expect(state.books[0]!.title).toBe('Unbenannt')
  expect(renameBook(state, 'missing', 'X')).toBe(false)

  expect(moveBookToFolder(state, 'b1', 'f1')).toBe(true)
  expect(state.books[0]!.folderId).toBe('f1')
  expect(moveBookToFolder(state, 'b1', 'ghost')).toBe(false)
  expect(moveBookToFolder(state, 'b1', 'unsorted')).toBe(true)
  expect(state.books[0]!.folderId).toBeNull()
})

/* ---------- Serialisierung / Dirty ---------- */

test('persistJson strips runtime keys in one pass and keeps unknown fields', () => {
  const state = testState() as StoreState & { _runtime?: string; custom?: unknown }
  state._runtime = 'nicht persistieren'
  state.custom = { keep: true }
  const book = state.books[0]! as Book & { _draft?: string }
  book._draft = 'x'
  ;(book.pages[0] as unknown as Record<string, unknown>)._pageRuntime = 'y'

  const json = persistJson(state)
  expect(json.includes('_runtime')).toBe(false)
  expect(json.includes('_draft')).toBe(false)
  expect(json.includes('_pageRuntime')).toBe(false)
  expect(JSON.parse(json).custom).toEqual({ keep: true })

  const clean = stripRuntime(state) as StoreState & { _runtime?: string; custom?: unknown }
  expect(clean._runtime).toBeUndefined()
  expect(clean.custom).toEqual({ keep: true })

  const round = deserializeState(serializeState(state))!
  expect(round).toEqual(clean)
})

test('saveNow writes primary and backup; debounced save clears the dirty flag', async () => {
  const storage = new MemoryStoreStorage()
  const store = new FederwerkStore(testState(), {
    storage,
    now: () => 5000,
    makeId: seq('n'),
  })
  expect(store.dirty).toBe(false)

  const page = store.addPage()
  expect(page).not.toBeNull()
  expect(store.dirty).toBe(true)
  expect(store.history.undo.length).toBe(1)

  const json = await store.saveNow()
  expect(JSON.parse(json).books[0].pages.length).toBe(3)
  expect(storage.writes).toBe(1)
  expect(storage.backups).toBe(1)
  expect(store.dirty).toBe(false)
  expect(store.dirtyFlag.savedAt).toBe(5000)

  store.renameBook('b1', 'Neu')
  expect(store.dirty).toBe(true)
  store.saveSoon(5)
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(storage.writes).toBe(2)
  expect(store.dirty).toBe(false)
  expect(JSON.parse(storage.primary!).books[0].title).toBe('Neu')
})

test('FederwerkStore.load roundtrips and loadOrCreate seeds a starter book', async () => {
  const storage = new MemoryStoreStorage()
  storage.primary = serializeState(testState())
  const loaded = await FederwerkStore.load({ storage })
  expect(loaded).not.toBeNull()
  expect(loaded!.state.books.length).toBe(1)
  await loaded!.saveNow()
  expect(JSON.parse(storage.primary!).books[0].title).toBe('Buch')

  const empty = new MemoryStoreStorage()
  const created = await FederwerkStore.loadOrCreate({ storage: empty, makeId: seq('z') })
  expect(created.state.books.length).toBe(1)
  expect(created.state.books[0]!.title).toBe('Mein erstes Federwerk-Buch')
  expect(created.state.openBookId).toBe(created.state.books[0]!.id)
  expect(empty.writes).toBe(1)
  expect(created.dirty).toBe(false)
})

test('selection state is mutually exclusive and cleared like app.js', () => {
  const selection = createSelection()
  selectText(selection, 't1')
  expect(selection).toEqual({ selBox: 't1', selImg: null })
  selectImage(selection, 'i1')
  expect(selection).toEqual({ selBox: null, selImg: 'i1' })
  const state = testState()
  const history = createHistory()
  snapshot(state, history)
  const page = getPage(state.books[0]!, 'p1')!
  page.strokes.push({ tool: 'pen', color: '#000', size: 2, points: [{ x: 1, y: 1 }] })
  expect(undo(state, history, { selection })).toBe(true)
  expect(selection).toEqual({ selBox: null, selImg: null })
})

test('createStarterState mirrors app.js load()', () => {
  const state = createStarterState({ now: 777, makeId: seq('s') })
  expect(state.books.length).toBe(1)
  expect(state.books[0]!.title).toBe('Mein erstes Federwerk-Buch')
  expect(state.books[0]!.updatedAt).toBe(777)
  expect(state.openBookId).toBe(state.books[0]!.id)
  expect(state.openPageId).toBe(state.books[0]!.pages[0]!.id)
})
