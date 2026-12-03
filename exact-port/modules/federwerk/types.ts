// Federwerk core data model, ported for Exact (native). Format `federwerk-1`.
// See FEDERWERK_FORMAT.md. Strokes are absolute page-canvas px; texts/images normalized 0..1.

export const CANVAS_W = 1000
export const CANVAS_H = 1414
export const PAGE_MIN_EDGE = 200
export const PAGE_MAX_EDGE = 2400
export const FORMAT_VERSION = 'federwerk-1'

export interface Point { x: number; y: number; p?: number }

export interface Stroke {
  id?: string
  tool: 'pen' | 'marker' | 'eraser' | string
  color: string
  size: number
  points: Point[]
  updatedAt?: number
  // optional shape extras (read by ink renderer, produced by GoodNotes import)
  closed?: boolean
  fill?: string | null
  fillAlpha?: number
  dash?: number[]
  alpha?: number
  highlighter?: boolean
  presmoothed?: boolean
}

export interface TextBox {
  id: string
  x: number // 0..1
  y: number // 0..1
  html: string
  updatedAt?: number
  fontSize?: number
  color?: string
  align?: 'left' | 'center' | 'right' | string
}

export interface ImageItem {
  id: string
  x: number // 0..1
  y: number // 0..1
  w: number // 0..1 (height from aspect)
  src: string // data URL, app:/data path, blob ref, or http(s)
}

export interface PageSize { w: number; h: number }

export interface Page {
  id: string
  strokes: Stroke[]
  texts: TextBox[]
  images: ImageItem[]
  bg: string | null
  size?: PageSize
  title?: string
}

export type BookKind = 'notebook' | 'flashcards'

export interface Book {
  id: string
  title: string
  paper: string
  updatedAt: number
  folderId: string | null
  lang: string
  kind: BookKind
  pages: Page[]
  // flashcards
  cards?: Card[]
  deckOptions?: DeckOptions
  reviewLog?: ReviewEntry[]
  // passthrough extras preserved on roundtrip
  [key: string]: unknown
}

export interface Card {
  id: string
  front: string
  back: string
  frontImg: string | null
  backImg: string | null
  createdAt: number
  updatedAt: number
  ease: number
  interval: number
  reps: number
  lapses: number
  due: number
  lastReview: number | null
  suspended: boolean
  totalReviews: number
  correctReviews: number
}

export interface DeckOptions { newPerDay: number; maxReviewsPerDay: number }

export type Grade = 'again' | 'hard' | 'good' | 'easy'
export interface ReviewEntry { t: number; g: Grade; id: string }

export interface Folder {
  id: string
  name: string
  parentId: string | null
  createdAt: number
  updatedAt: number
}

export interface Library {
  books: Book[]
  folders: Folder[]
  openBookId: string | null
  openPageId: string | null
}
