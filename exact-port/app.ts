import type { Answer, Sources, Storage, Result } from './app.contract.d.ts';
import { attachFormatMeta } from './modules/federwerk/format.ts';
import type { Book as FwBook, Page as FwPage, Stroke as FwStroke, TextBox as FwText, ImageItem as FwImage } from './modules/federwerk/types.ts';
import { CANVAS_W, CANVAS_H, FORMAT_VERSION } from './modules/federwerk/types.ts';
import { effectiveDims, DEFAULT_ID as DEFAULT_PAPER, normalizeId as normalizePaper, bgFor, patternFor, resolve as resolvePaper } from './modules/federwerk/paper.ts';
import { ensureFolders, createFolder, type Folder } from './modules/federwerk/folders.ts';
import { mdToHtml, htmlToMd } from './modules/federwerk/markdown.ts';
import { rankBooks, dropCorpusCache, stripHtml } from './modules/federwerk/search.ts';
import { buildGraph, type GraphBookInput } from './modules/federwerk/graph.ts';
import {
  buildSession, deckStats, dueCards, newCards, ensureDeck, gradeAndLog, newCard,
  normalizeCard, normalizeGrade, formatDue, DECK_OPTIONS_DEFAULT,
  type Card as FwCard, type CardHolder,
} from './modules/federwerk/flashcards.ts';

export const grants = ['fs.read app:/data', 'fs.write app:/data'].join('\n');

const DIR = 'app:/data';
const FILE = 'app:/data/library.json';
const enc = new TextEncoder();
const dec = new TextDecoder();

interface LibraryData { books: FwBook[]; folders: Folder[] }

let state: LibraryData | null = null;
let loading: Promise<LibraryData> | null = null;

function uid(prefix: string): string { return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}` }

function newPage(): FwPage { return { id: uid('p'), strokes: [], texts: [], images: [], bg: null } }

function newBook(title: string, kind: 'notebook' | 'flashcards', id?: string): FwBook {
  const b: FwBook = { id: id ?? uid('b'), title: title || 'Unbenannt', paper: DEFAULT_PAPER, updatedAt: Date.now(), folderId: null, lang: 'de', kind, pages: [newPage()] }
  if (kind === 'flashcards') {
    b.cards = []
    b.deckOptions = { ...DECK_OPTIONS_DEFAULT }
    b.reviewLog = []
  }
  return b
}

function normalizePage(p: unknown, i: number): FwPage {
  const o = (p && typeof p === 'object') ? p as Record<string, unknown> : {}
  return {
    id: typeof o.id === 'string' ? o.id : `p${i}`,
    strokes: Array.isArray(o.strokes) ? o.strokes as FwStroke[] : [],
    texts: Array.isArray(o.texts) ? o.texts as FwText[] : [],
    images: Array.isArray(o.images) ? o.images as FwImage[] : [],
    bg: typeof o.bg === 'string' ? o.bg : null,
    ...(o.size && typeof o.size === 'object' ? { size: o.size as { w: number; h: number } } : {}),
  }
}

function normalizeBook(o: unknown): FwBook | null {
  if (!o || typeof o !== 'object') return null
  const b = o as Record<string, unknown>
  const pages = Array.isArray(b.pages) ? b.pages.map(normalizePage) : []
  if (pages.length === 0) pages.push(newPage())
  const kind = b.kind === 'flashcards' ? 'flashcards' : 'notebook'
  return {
    ...(b as object),
    id: typeof b.id === 'string' ? b.id : uid('b'),
    title: typeof b.title === 'string' ? b.title : 'Unbenannt',
    paper: normalizePaper(typeof b.paper === 'string' ? b.paper : DEFAULT_PAPER),
    updatedAt: typeof b.updatedAt === 'number' ? b.updatedAt : Date.now(),
    folderId: typeof b.folderId === 'string' ? b.folderId : null,
    lang: typeof b.lang === 'string' ? b.lang : 'de',
    kind,
    pages,
    ...(kind === 'flashcards'
      ? {
          cards: Array.isArray(b.cards) ? (b.cards as unknown[]).map(c => normalizeCard(c)).filter((c): c is FwCard => !!c) : [],
          deckOptions: { ...DECK_OPTIONS_DEFAULT, ...(b.deckOptions && typeof b.deckOptions === 'object' ? b.deckOptions as object : {}) },
          reviewLog: Array.isArray(b.reviewLog) ? b.reviewLog : [],
        }
      : {}),
  } as FwBook
}

async function load(storage: Storage): Promise<LibraryData> {
  if (state) return state
  if (loading) return loading
  loading = (async () => {
    let data: LibraryData = { books: [], folders: [] }
    try {
      const buf = await storage.fs.readFile(FILE)
      const raw = dec.decode(new Uint8Array(buf))
      const parsed = JSON.parse(raw)
      const list: unknown[] = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.books) ? parsed.books : [])
      const books = list.map(normalizeBook).filter((b): b is FwBook => !!b)
      const folders = Array.isArray(parsed?.folders) ? parsed.folders as Folder[] : []
      data = { books, folders }
    } catch {
      data = { books: [], folders: [] }
    }
    if (data.books.length === 0) {
      const nb = newBook('Mein erstes Federwerk-Buch', 'notebook', 'seed')
      const dk = newBook('Startdeck', 'flashcards', 'seed-deck')
      dk.cards = [newCard('Hauptstadt von Frankreich', 'Paris', Date.now())] as unknown as typeof dk.cards
      data.books = [nb, dk]
    }
    ensureFolders({ books: data.books, folders: data.folders })
    state = data
    return data
  })()
  try { return await loading } finally { loading = null }
}

async function persist(storage: Storage): Promise<void> {
  const data = state ?? { books: [], folders: [] }
  const snapshot = attachFormatMeta({ formatVersion: FORMAT_VERSION, books: data.books, folders: data.folders, openBookId: null, openPageId: null })
  await storage.fs.mkdir(DIR).catch(() => {})
  await storage.fs.atomicWriteFile(FILE, enc.encode(JSON.stringify(snapshot)))
}

function touch(book: FwBook): void { book.updatedAt = Date.now(); dropCorpusCache(book) }

function pageSizeW(p: FwPage, paper: string): number { return effectiveDims(p, paper).w }
function pageSizeH(p: FwPage, paper: string): number { return effectiveDims(p, paper).h }

function pageMarkdown(p: FwPage): string {
  const t = p.texts[0]
  if (!t) return ''
  const raw = (t as FwText & { md?: unknown }).md
  if (typeof raw === 'string') return raw
  return htmlToMd(t.html)
}

function toContractPage(p: FwPage, paper: string) {
  return {
    id: p.id,
    strokes: p.strokes.map(s => ({ id: s.id ?? '', tool: s.tool, color: s.color, size: s.size, points: (s.points ?? []).map(pt => ({ x: pt.x, y: pt.y, p: pt.p ?? 0.5 })), updatedAt: s.updatedAt ?? 0 })),
    texts: p.texts.map(t => ({ id: t.id, x: t.x, y: t.y, html: t.html, updatedAt: t.updatedAt ?? 0, fontSize: t.fontSize ?? 17, color: t.color ?? '', align: t.align ?? 'left' })),
    images: p.images.map(im => ({ id: im.id, x: im.x, y: im.y, w: im.w, src: im.src })),
    bg: p.bg ?? '',
    sizeW: pageSizeW(p, paper),
    sizeH: pageSizeH(p, paper),
    hasSize: !!p.size,
    markdown: pageMarkdown(p),
    paper,
  }
}

function toContractBook(b: FwBook) {
  return {
    id: b.id, title: b.title, paper: b.paper, updatedAt: b.updatedAt, folderId: b.folderId ?? '', lang: b.lang, kind: b.kind,
    pages: b.pages.map(p => toContractPage(p, b.paper)),
  }
}

function deckOf(b: FwBook): FwCard[] {
  if (!Array.isArray(b.cards)) b.cards = []
  return b.cards as unknown as FwCard[]
}

function asHolder(b: FwBook): CardHolder { return b as unknown as CardHolder }

function orderedCards(b: FwBook): FwCard[] {
  const now = Date.now()
  const cards = deckOf(b)
  const due = dueCards(asHolder(b), now)
  const dueIds = new Set(due.map(c => c.id))
  const rest = cards.filter(c => !dueIds.has(c.id))
  return due.concat(rest)
}

function folderNameOf(data: LibraryData, id: string | null | undefined): string {
  if (!id) return ''
  return data.folders.find(f => f.id === id)?.name ?? ''
}

const sources: Sources = {
  library: async (_args, _store, storage): Promise<Result<'library'>> => {
    const data = await load(storage)
    const now = Date.now()
    return {
      ready: true,
      books: data.books.map((b: FwBook) => {
        const isDeck = b.kind === 'flashcards'
        const stats = isDeck ? deckStats(asHolder(b), now) : null
        return {
          id: b.id, title: b.title, paper: b.paper, updatedAt: b.updatedAt,
          folderId: b.folderId ?? '', folderName: folderNameOf(data, b.folderId),
          kind: b.kind, pageCount: b.pages.length,
          dueCount: stats ? stats.due : 0,
          cardCount: isDeck ? deckOf(b).length : 0,
        }
      }).sort((a, b) => b.updatedAt - a.updatedAt),
      folders: data.folders.map(f => ({ id: f.id, name: f.name, parentId: f.parentId ?? '', createdAt: f.createdAt, updatedAt: f.updatedAt })),
    }
  },

  search: async ([q], _store, storage): Promise<Result<'search'>> => {
    const data = await load(storage)
    const ranked = rankBooks(data.books, q)
    return { hits: ranked.filter(r => r.score > 0).map(r => ({ id: r.book.id, score: r.score })) }
  },

  graph: async (_args, _store, storage): Promise<Result<'graph'>> => {
    const data = await load(storage)
    const g = buildGraph(data.books.map(b => ({ id: b.id, title: b.title, pages: b.pages })) as unknown as GraphBookInput[])
    return {
      nodes: g.nodes.map(n => ({
        id: String(n.id ?? ''),
        title: n.title,
        pages: n.pages,
        degree: g.edges.filter(e => e.from === n.id || e.to === n.id).length,
      })),
    }
  },

  book: async ([id], _store, storage): Promise<Result<'book'>> => {
    const data = await load(storage)
    const b = data.books.find(x => x.id === id) ?? data.books[0]!
    return toContractBook(b)
  },

  deck: async ([id], _store, storage): Promise<Result<'deck'>> => {
    const data = await load(storage)
    const b = data.books.find(x => x.id === id) ?? data.books.find(x => x.kind === 'flashcards') ?? data.books[0]!
    ensureDeck(asHolder(b))
    const now = Date.now()
    const stats = deckStats(asHolder(b), now)
    const cards = orderedCards(b).map(c => ({
      id: c.id, front: c.front, back: c.back, due: c.due,
      interval: c.interval, reps: c.reps, suspended: !!c.suspended,
      dueLabel: formatDue(c.due, now),
    }))
    return {
      bookId: b.id, title: b.title, cards,
      dueCount: stats.due, newCount: newCards(asHolder(b)).length, total: stats.total,
      retention: stats.retention ?? 0, streak: stats.streak,
    }
  },

  addBook: async ([title, kind], _store, storage): Promise<Result<'addBook'>> => {
    const data = await load(storage)
    const b = newBook(title, kind === 'flashcards' ? 'flashcards' : 'notebook')
    data.books.unshift(b)
    await persist(storage)
    return { ok: true, error: '' }
  },

  renameBook: async ([bookId, title], _store, storage): Promise<Result<'renameBook'>> => {
    const data = await load(storage)
    const book = data.books.find(x => x.id === bookId)
    if (!book) return { ok: false, error: 'book not found' }
    const t = title.trim()
    if (t) book.title = t
    touch(book)
    await persist(storage)
    return { ok: true, error: '' }
  },

  deleteBook: async ([bookId], _store, storage): Promise<Result<'deleteBook'>> => {
    const data = await load(storage)
    const before = data.books.length
    data.books = data.books.filter(b => b.id !== bookId)
    if (data.books.length === 0) data.books.push(newBook('Mein erstes Federwerk-Buch', 'notebook'))
    await persist(storage)
    return { ok: data.books.length !== before || before === 1, error: '' }
  },

  moveBook: async ([bookId, folderId], _store, storage): Promise<Result<'moveBook'>> => {
    const data = await load(storage)
    const book = data.books.find(x => x.id === bookId)
    if (!book) return { ok: false, error: 'book not found' }
    const target = folderId && data.folders.some(f => f.id === folderId) ? folderId : null
    book.folderId = target
    touch(book)
    await persist(storage)
    return { ok: true, error: '' }
  },

  addFolder: async ([name, parentId], _store, storage): Promise<Result<'addFolder'>> => {
    const data = await load(storage)
    const parent = parentId && data.folders.some(f => f.id === parentId) ? parentId : null
    const f = createFolder(data.folders, name.trim() || 'Neuer Ordner', parent)
    if (f) data.folders.push(f)
    ensureFolders({ books: data.books, folders: data.folders })
    await persist(storage)
    return { ok: !!f, error: f ? '' : 'folder not created' }
  },

  setPaper: async ([bookId, paper], _store, storage): Promise<Result<'setPaper'>> => {
    const data = await load(storage)
    const book = data.books.find(x => x.id === bookId)
    if (!book) return { ok: false, error: 'book not found' }
    book.paper = normalizePaper(paper)
    touch(book)
    await persist(storage)
    return { ok: true, error: '' }
  },

  addStroke: async ([bookId, pageId, tool, color, size, points], _store, storage): Promise<Result<'addStroke'>> => {
    const data = await load(storage)
    const book = data.books.find(x => x.id === bookId)
    const page = book?.pages.find(p => p.id === pageId)
    if (book && page) {
      const pts = (points ?? []).map((pt: { x: number; y: number; p?: number }) => ({ x: pt.x, y: pt.y, p: typeof pt.p === 'number' && isFinite(pt.p) ? pt.p : 0.5 }))
      page.strokes.push({ id: uid('s'), tool, color, size, points: pts, updatedAt: Date.now() })
      touch(book)
      await persist(storage)
    }
    return { ok: !!page, error: page ? '' : 'page not found' }
  },

  eraseAt: async ([bookId, pageId, x, y, radius, mode], _store, storage): Promise<Result<'eraseAt'>> => {
    const data = await load(storage)
    const book = data.books.find(b => b.id === bookId)
    const page = book?.pages.find(p => p.id === pageId)
    if (book && page) {
      const { filterStrokesForErase } = await import('./modules/federwerk/erase.ts')
      const r = typeof radius === 'number' ? radius : 12
      const res = filterStrokesForErase(page.strokes, { x, y }, r + r / 2, { mode: mode === 'precision' ? 'precision' : mode === 'stroke' ? 'stroke' : 'standard' })
      page.strokes = res.kept as unknown as typeof page.strokes
      touch(book)
      await persist(storage)
    }
    return { ok: !!page, error: '' }
  },

  addPage: async ([bookId], _store, storage): Promise<Result<'addPage'>> => {
    const data = await load(storage)
    const book = data.books.find(b => b.id === bookId)
    if (book) { book.pages.push(newPage()); touch(book); await persist(storage) }
    return { ok: !!book, error: '' }
  },

  deletePage: async ([bookId, pageId], _store, storage): Promise<Result<'deletePage'>> => {
    const data = await load(storage)
    const book = data.books.find(b => b.id === bookId)
    if (!book) return { ok: false, error: 'book not found' }
    if (book.pages.length <= 1) return { ok: false, error: 'last page' }
    book.pages = book.pages.filter(p => p.id !== pageId)
    touch(book)
    await persist(storage)
    return { ok: true, error: '' }
  },

  clearPage: async ([bookId, pageId], _store, storage): Promise<Result<'clearPage'>> => {
    const data = await load(storage)
    const book = data.books.find(b => b.id === bookId)
    const page = book?.pages.find(p => p.id === pageId)
    if (book && page) { page.strokes = []; page.texts = []; page.images = []; touch(book); await persist(storage) }
    return { ok: !!page, error: '' }
  },

  setPageText: async ([bookId, pageId, markdown], _store, storage): Promise<Result<'setPageText'>> => {
    const data = await load(storage)
    const book = data.books.find(b => b.id === bookId)
    const page = book?.pages.find(p => p.id === pageId)
    if (!book || !page) return { ok: false, error: 'page not found' }
    const md = markdown ?? ''
    const html = mdToHtml(md)
    const existing = page.texts[0]
    if (existing) {
      existing.html = html
      ;(existing as FwText & { md?: string }).md = md
      existing.updatedAt = Date.now()
    } else {
      page.texts.push({ id: uid('t'), x: 0.06, y: 0.06, html, updatedAt: Date.now(), fontSize: 17, color: '', align: 'left', md } as FwText)
    }
    touch(book)
    await persist(storage)
    return { ok: true, error: '' }
  },

  addCard: async ([bookId, front, back], _store, storage): Promise<Result<'addCard'>> => {
    const data = await load(storage)
    const book = data.books.find(b => b.id === bookId)
    if (!book) return { ok: false, error: 'book not found' }
    book.kind = 'flashcards'
    ensureDeck(book)
    deckOf(book).push(newCard(front, back, Date.now()) as unknown as FwCard)
    touch(book)
    await persist(storage)
    return { ok: true, error: '' }
  },

  deleteCard: async ([bookId, cardId], _store, storage): Promise<Result<'deleteCard'>> => {
    const data = await load(storage)
    const book = data.books.find(b => b.id === bookId)
    if (!book) return { ok: false, error: 'book not found' }
    book.cards = deckOf(book).filter(c => c.id !== cardId) as unknown as typeof book.cards
    touch(book)
    await persist(storage)
    return { ok: true, error: '' }
  },

  reviewCard: async ([bookId, cardId, grade], _store, storage): Promise<Result<'reviewCard'>> => {
    const data = await load(storage)
    const book = data.books.find(b => b.id === bookId)
    if (!book) return { ok: false, error: 'book not found' }
    const g = normalizeGrade(grade)
    if (!g) return { ok: false, error: 'bad grade' }
    ensureDeck(book)
    const card = gradeAndLog(asHolder(book), cardId, g, Date.now())
    touch(book)
    await persist(storage)
    return { ok: !!card, error: card ? '' : 'card not found' }
  },
}

export const answer: Answer = (source, args, store, storage, native) =>
  (sources[source] as (a: unknown, s: unknown, st: Storage, n: unknown) => unknown)(args, store, storage, native) as Result<typeof source>

// canvas: render a page's ink natively via FederwerkInk
import { drawStroke } from './modules/federwerk/ink.ts'
import type { InkContext } from './modules/federwerk/ink.ts'
import type { Stroke } from './modules/federwerk/types.ts'

export const surfaces = { ink: 1 }

interface DrawCtx extends InkContext {
  clearRect(x: number, y: number, w: number, h: number): void
  fillRect?(x: number, y: number, w: number, h: number): void
  fillText?(text: string, x: number, y: number): void
  font?: string
  textBaseline?: string
  canvas?: { width: number; height: number }
}
interface Frame { width: number; height: number; dpr?: number }

function paintPaper(ctx: DrawCtx, paper: string, w: number, h: number): void {
  const pattern = patternFor(paper)
  const tmpl = resolvePaper(paper)
  const gap = tmpl.lineGap ?? 32
  const sx = w / CANVAS_W
  const sy = h / CANVAS_H
  const gx = gap * sx
  const gy = gap * sy
  if (ctx.fillRect) {
    ctx.save()
    ctx.fillStyle = bgFor(paper)
    ctx.fillRect(0, 0, w, h)
    ctx.restore()
  }
  if (pattern === 'blank') return
  ctx.save()
  ctx.strokeStyle = pattern === 'grid' ? 'rgba(70,110,160,0.18)' : 'rgba(70,110,160,0.28)'
  ctx.lineWidth = Math.max(0.6, 1 * sx)
  if (pattern === 'lined' || pattern === 'cornell' || pattern === 'todo') {
    for (let y = gy; y < h; y += gy) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke()
    }
    if (pattern === 'cornell') {
      ctx.beginPath(); ctx.moveTo(w * 0.28, 0); ctx.lineTo(w * 0.28, h * 0.72); ctx.stroke()
      ctx.beginPath(); ctx.moveTo(0, h * 0.72); ctx.lineTo(w, h * 0.72); ctx.stroke()
    }
    if (pattern === 'todo') {
      for (let y = gy; y < h; y += gy) {
        ctx.beginPath(); ctx.arc(gx * 0.8, y - gy / 2, Math.max(2, 5 * sx), 0, Math.PI * 2); ctx.stroke()
      }
    }
  } else if (pattern === 'grid') {
    for (let x = gx; x < w; x += gx) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke() }
    for (let y = gy; y < h; y += gy) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke() }
  } else if (pattern === 'dots') {
    ctx.fillStyle = 'rgba(70,110,160,0.35)'
    for (let x = gx; x < w; x += gx) {
      for (let y = gy; y < h; y += gy) {
        ctx.beginPath(); ctx.arc(x, y, Math.max(1, 1.6 * sx), 0, Math.PI * 2); ctx.fill()
      }
    }
  } else if (pattern === 'music') {
    for (let band = 0; band < h; band += gy * 6) {
      for (let i = 0; i < 5; i++) {
        const y = band + i * gy
        if (y >= h) break
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke()
      }
    }
  }
  ctx.restore()
}

function paintTexts(ctx: DrawCtx, page: { texts?: Array<{ x: number; y: number; html: string; fontSize?: number; color?: string }> }, w: number, h: number): void {
  if (!ctx.fillText) return
  for (const t of page.texts ?? []) {
    const plain = stripHtml(t.html).trim()
    if (!plain) continue
    const size = (t.fontSize ?? 17) * (w / CANVAS_W)
    ctx.save()
    ctx.fillStyle = t.color && t.color.trim() ? t.color : '#1c1a17'
    ctx.font = `${Math.max(8, size)}px sans-serif`
    ctx.textBaseline = 'top'
    const maxWidth = w * 0.88
    const words = plain.split(/\s+/)
    let line = ''
    let y = t.y * h
    for (const word of words) {
      const next = line ? `${line} ${word}` : word
      if (next.length * size * 0.55 > maxWidth && line) {
        ctx.fillText(line, t.x * w, y)
        y += size * 1.4
        line = word
      } else line = next
    }
    if (line) ctx.fillText(line, t.x * w, y)
    ctx.restore()
  }
}

export const draw = (surface: string, args: unknown[], ctx: DrawCtx, frame: Frame): boolean => {
  if (surface !== 'ink') return false
  const page = (args[0] ?? {}) as { strokes?: Stroke[]; texts?: Array<{ x: number; y: number; html: string; fontSize?: number; color?: string }>; sizeW?: number; sizeH?: number; paper?: string }
  const w = frame.width, h = frame.height
  ctx.clearRect(0, 0, w, h)
  paintPaper(ctx, page.paper ?? DEFAULT_PAPER, w, h)
  const pageW = page.sizeW ?? CANVAS_W, pageH = page.sizeH ?? CANVAS_H
  const sx = w / pageW, sy = h / pageH
  for (const s of page.strokes ?? []) {
    const scaled: Stroke = { ...s, size: s.size * sx, points: (s.points ?? []).map(p => ({ ...p, x: p.x * sx, y: p.y * sy })) }
    try { drawStroke(ctx, scaled) } catch { /* robust */ }
  }
  paintTexts(ctx, page, w, h)
  return false
}
