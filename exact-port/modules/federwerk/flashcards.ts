// Federwerk – Karteikarten (Dokumenttyp) + intelligentes Lernsystem (SM-2/Anki-Hybrid).
//
// Faithful TypeScript ESM port of js/flashcards.js (FederwerkFlashcards), no DOM.
//
// Datenmodell (abwärtskompatibel, federwerk-1):
// - book.kind: 'notebook' (Default, Feld fehlt = Notizbuch) | 'flashcards' (Deck).
// - Decks behalten `pages[]` (min. 1, Notiz-/Skizzen-Seiten, GoodNotes-kompatibel)
//   und tragen zusätzlich `cards[]` + optional `deckOptions{}`.
// - card: { id, front, back, frontImg, backImg, createdAt, updatedAt,
//           ease, interval, reps, lapses, due, lastReview,
//           suspended, totalReviews, correctReviews }
// - book.reviewLog: [{t, g, id}] – Verlauf der Bewertungen (t = ms-Epoch,
//   g = again|hard|good|easy, id = Karten-ID), auf REVIEW_LOG_MAX (1000)
//   Einträge gedeckelt. Basis für Aktivität, Streak und Tages-Trefferquote.
//   Fehlt bei Alt-Decks (wird geheilt), Auswertungen dann ggf. sparsamer.
//   - front/back: Plain-Text (Rich-Text light: HTML erlaubt, wird beim Suchen gestrippt).
//   - frontImg/backImg: optionales Bild als dataURL oder App-interne `blob:`-Ref
//     (gleicher Blob-Store wie Seitenbilder; Export löst zu dataURL auf).
//   - ease: SM-2-Ease-Faktor (Start 2.5, clamp 1.3..2.8).
//   - interval: Intervall in Tagen (0 = Relearning/intraday, fällig in ~10 Min).
//   - reps: aufeinanderfolgende korrekte Wiederholungen (SM-2 repetition number).
//   - lapses: Anzahl "Nochmal"-Fehler. due/lastReview: ms seit Epoch.
//
// Lernalgorithmus (SM-2 nach SuperMemo, mit Anki-Buttons):
// - Buttons: 'again' (q=0, Nochmal) | 'hard' (q=3, Hart) |
//            'good' (q=4, Gut) | 'easy' (q=5, Leicht).
// - Ease-Update nur bei q>=3 (SM-2-Formel), geclampt.
// - Intervalle: Neu (reps==0): again->10min, hard/good->1 Tag, easy->4 Tage.
//   Wiederholung: again->Reset (10min), hard->prev*1.2,
//   good->SM-2 (reps==1 -> 6 Tage, sonst prev*ease), easy->prev*ease*1.3.
// - due = grade-Zeitpunkt + Intervall (again = +10 Minuten, sonst +Tage).
//
// - Rein DOM-frei (kein Zugriff auf Browser-APIs).
// - Alle Funktionen werfen nie bei kaputten Eingaben (tolerant: Defaults),
//   Zeitstempel via Date.now(), per Param `now` überschreibbar (testbar).

export const EASE_START = 2.5
export const EASE_MIN = 1.3
export const EASE_MAX = 2.8
export const AGAIN_DELAY_MS = 10 * 60 * 1000
export const DAY_MS = 24 * 60 * 60 * 1000

// SM-2-Qualität pro Button (Anki-Mapping).
export const GRADES = ['again', 'hard', 'good', 'easy'] as const
export type Grade = (typeof GRADES)[number]

export const GRADE_Q: Record<Grade, number> = { again: 0, hard: 3, good: 4, easy: 5 }

// Reife-Schwelle wie in Anki: Intervalle >= 21 Tage gelten als gefestigt.
export const MATURE_DAYS = 21
// Max. Einträge im Bewertungs-Verlauf (Speicherdeckel pro Deck).
export const REVIEW_LOG_MAX = 1000
// Ab so vielen "Nochmal"-Fehlern gilt eine Karte als schwierig (Leech).
export const LEECH_LAPSES = 3

/** Karten-Modell (SM-2-Felder; fremde Keys bleiben beim Heilen erhalten). */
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
  [key: string]: unknown
}

export interface DeckOptions {
  newPerDay: number
  maxReviewsPerDay: number
}

export const DECK_OPTIONS_DEFAULT: DeckOptions = { newPerDay: 20, maxReviewsPerDay: 100 }

export interface ReviewEntry {
  t: number
  g: Grade
  id: string
}

export interface Page {
  id: string
  strokes: unknown[]
  texts: unknown[]
  images: unknown[]
  bg: string | null
  [key: string]: unknown
}

/** Deck = Notizbuch mit `kind: 'flashcards'`, `cards[]`, `pages[]`, `deckOptions`, `reviewLog`. */
export interface Deck {
  kind: string
  cards: Card[]
  pages: Page[]
  deckOptions: DeckOptions
  reviewLog: ReviewEntry[]
  [key: string]: unknown
}

/** Lockerer Buch-Typ für tolerante Lese-Funktionen. */
export interface CardHolder {
  cards?: Card[] | null
  reviewLog?: ReviewEntry[] | null
  deckOptions?: Partial<DeckOptions> | null
  kind?: string
  [key: string]: unknown
}

export type Maturity = 'new' | 'learning' | 'young' | 'mature' | 'suspended'

export interface MaturityCounts {
  new: number
  learning: number
  young: number
  mature: number
}

export interface DeckStats {
  total: number
  active: number
  suspended: number
  fresh: number
  due: number
  learned: number
  retention: number | null
  totalReviews: number
  maturity: MaturityCounts
  leeches: number
  streak: number
  todayReviews: number
  todayAccuracy: number | null
  weekReviews: number
}

export interface PreviewIntervals {
  again: number
  hard: number
  good: number
  easy: number
}

export interface ActivityDay {
  day: number
  total: number
  correct: number
}

export interface CardCsvRow {
  front: string
  back: string
}

export interface BuildSessionOptions {
  now?: number
  newPerDay?: number
  maxReviewsPerDay?: number
}

/* ---------- Helpers ---------- */

export function uid(): string {
  try {
    const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto
    if (c && typeof c.randomUUID === 'function') {
      return 'c' + c.randomUUID().replace(/-/g, '').slice(0, 12)
    }
  } catch {
    /* Fallback unten */
  }
  return 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10)
}

function num(v: unknown, fb: number): number {
  const n = Number(v)
  return Number.isFinite(n) ? n : fb
}

function clampEase(e: unknown): number {
  const v = num(e, EASE_START)
  if (v < EASE_MIN) return EASE_MIN
  if (v > EASE_MAX) return EASE_MAX
  return Math.round(v * 100) / 100
}

export function isDeck(book: unknown): boolean {
  if (!book || typeof book !== 'object') return false
  const kind = (book as { kind?: unknown }).kind
  return kind === 'flashcards' || kind === 'deck'
}

export function isCardNew(card: Partial<Card> | null | undefined): boolean {
  return !card || !card.lastReview
}

export function normalizeGrade(g: unknown): Grade | null {
  if (g === 'again' || g === 'hard' || g === 'good' || g === 'easy') return g
  if (g === 0 || g === '0' || g === 'forgot') return 'again'
  if (g === 3 || g === '3') return 'hard'
  if (g === 4 || g === '4') return 'good'
  if (g === 5 || g === '5') return 'easy'
  return null
}

/* ---------- Karten anlegen / heilen ---------- */

export function newCard(front?: unknown, back?: unknown, now?: number): Card {
  const t = typeof now === 'number' && Number.isFinite(now) ? now : Date.now()
  return {
    id: uid(),
    front: String(front == null ? '' : front),
    back: String(back == null ? '' : back),
    frontImg: null,
    backImg: null,
    createdAt: t,
    updatedAt: t,
    ease: EASE_START,
    interval: 0,
    reps: 0,
    lapses: 0,
    due: t,
    lastReview: null,
    suspended: false,
    totalReviews: 0,
    correctReviews: 0,
  }
}

// Heilt eine Karte in place (tolerant, gibt card zurück). Fremde Keys bleiben.
export function normalizeCard(card: unknown, now?: number): Card {
  const t = typeof now === 'number' && Number.isFinite(now) ? now : Date.now()
  if (!card || typeof card !== 'object') return newCard('', '', t)
  const c = card as Record<string, unknown>
  if (typeof c.id !== 'string' || !c.id) c.id = uid()
  if (typeof c.front !== 'string') c.front = String(c.front == null ? '' : c.front)
  if (typeof c.back !== 'string') c.back = String(c.back == null ? '' : c.back)
  if (c.frontImg != null && typeof c.frontImg !== 'string') c.frontImg = null
  if (c.backImg != null && typeof c.backImg !== 'string') c.backImg = null
  if (!c.frontImg) c.frontImg = null
  if (!c.backImg) c.backImg = null
  if (!Number.isFinite(Number(c.createdAt))) c.createdAt = t
  if (!Number.isFinite(Number(c.updatedAt))) c.updatedAt = t
  c.ease = clampEase(c.ease)
  c.interval = Math.max(0, Math.round(num(c.interval, 0)))
  c.reps = Math.max(0, Math.round(num(c.reps, 0)))
  c.lapses = Math.max(0, Math.round(num(c.lapses, 0)))
  if (!Number.isFinite(Number(c.due))) c.due = t
  if (c.lastReview != null && !Number.isFinite(Number(c.lastReview))) c.lastReview = null
  c.suspended = !!c.suspended
  c.totalReviews = Math.max(0, Math.round(num(c.totalReviews, 0)))
  c.correctReviews = Math.max(0, Math.round(num(c.correctReviews, 0)))
  if ((c.correctReviews as number) > (c.totalReviews as number)) c.correctReviews = c.totalReviews
  return c as unknown as Card
}

// Normalisierte Deck-Optionen eines Buchs (Defaults 20/100, clamp 1..500 / 1..2000).
export function deckOptions(book?: unknown): DeckOptions {
  const b = (book && typeof book === 'object' ? book : {}) as { deckOptions?: unknown }
  const raw = b.deckOptions
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  return {
    newPerDay: Math.max(1, Math.min(500, Math.round(num(src.newPerDay, DECK_OPTIONS_DEFAULT.newPerDay)))),
    maxReviewsPerDay: Math.max(1, Math.min(2000, Math.round(num(src.maxReviewsPerDay, DECK_OPTIONS_DEFAULT.maxReviewsPerDay)))),
  }
}

export function ensureDeck(book: unknown, now?: number): Deck | null {
  if (!book || typeof book !== 'object') return null
  const b = book as Record<string, unknown>
  if (b.kind !== 'flashcards') b.kind = 'flashcards'
  if (!Array.isArray(b.cards)) b.cards = []
  if (!Array.isArray(b.pages) || (b.pages as unknown[]).length === 0) {
    b.pages = [{ id: uid(), strokes: [], texts: [], images: [], bg: null }]
  }
  const existing = b.deckOptions
  if (!existing || typeof existing !== 'object') {
    b.deckOptions = { newPerDay: DECK_OPTIONS_DEFAULT.newPerDay, maxReviewsPerDay: DECK_OPTIONS_DEFAULT.maxReviewsPerDay }
  } else {
    const d = existing as Record<string, unknown>
    d.newPerDay = Math.max(1, Math.min(500, Math.round(num(d.newPerDay, DECK_OPTIONS_DEFAULT.newPerDay))))
    d.maxReviewsPerDay = Math.max(1, Math.min(2000, Math.round(num(d.maxReviewsPerDay, DECK_OPTIONS_DEFAULT.maxReviewsPerDay))))
  }
  const t = typeof now === 'number' && Number.isFinite(now) ? now : Date.now()
  const cards = b.cards as unknown[]
  for (let i = 0; i < cards.length; i++) {
    try {
      cards[i] = normalizeCard(cards[i], t)
    } catch {
      cards[i] = newCard('', '', t)
    }
  }
  b.reviewLog = normalizeReviewLog(b.reviewLog)
  return b as unknown as Deck
}

// Heilt den Bewertungs-Verlauf (tolerant, gibt Array zurück, gedeckelt).
export function normalizeReviewLog(log: unknown): ReviewEntry[] {
  if (!Array.isArray(log)) return []
  const out: ReviewEntry[] = []
  for (const e of log) {
    if (!e || typeof e !== 'object') continue
    const rec = e as Record<string, unknown>
    const t = Number(rec.t)
    const g = normalizeGrade(rec.g)
    if (!Number.isFinite(t) || !g) continue
    out.push({ t: Math.round(t), g, id: typeof rec.id === 'string' ? rec.id : '' })
  }
  if (out.length > REVIEW_LOG_MAX) return out.slice(out.length - REVIEW_LOG_MAX)
  return out
}

/* ---------- SM-2-Kern ---------- */

// SM-2: EF' = EF + (0.1 - (5-q) * (0.08 + (5-q) * 0.02)); nur q>=3.
export function easeAfter(ease: unknown, q: number): number {
  if (q < 3) return clampEase(ease)
  const next = num(ease, EASE_START) + (0.1 - (5 - q) * (0.08 + (5 - q) * 0.02))
  return clampEase(next)
}

export function intervalAfter(card: Partial<Card> | null | undefined, grade: Grade | string): number {
  const prev = Math.max(0, Math.round(num(card && card.interval, 0)))
  const reps = Math.max(0, Math.round(num(card && card.reps, 0)))
  const ease = clampEase(card && card.ease)
  if (grade === 'again') return 0
  if (reps <= 0) {
    if (grade === 'easy') return 4
    return 1 // hard + good starten mit 1 Tag
  }
  if (grade === 'hard') return Math.max(1, Math.round(prev * 1.2) || 1)
  if (grade === 'easy') {
    if (reps === 1) return Math.max(1, Math.round((6 * ease * 1.3) / ease) || 6)
    return Math.max(1, Math.round(prev * ease * 1.3))
  }
  // good
  if (reps === 1) return 6
  return Math.max(1, Math.round(prev * ease))
}

// Vorschau der nächsten Fälligkeiten pro Button (für UI-Labels "1d", "6d").
export function previewIntervals(card: Partial<Card> | null | undefined, now?: number): PreviewIntervals {
  const src = (card ? { ...(card as object) } : {}) as Record<string, unknown>
  const c = normalizeCard(src, now)
  return {
    again: 0,
    hard: intervalAfter(c, 'hard'),
    good: intervalAfter(c, 'good'),
    easy: intervalAfter(c, 'easy'),
  }
}

export function formatInterval(days: number): string {
  if (!days || days <= 0) return '<10m'
  if (days < 30) return days + 'd'
  if (days < 365) {
    const mo = Math.round(days / 30)
    return mo + 'mo'
  }
  const y = Math.round((days / 365) * 10) / 10
  return String(y).replace('.', ',') + 'y'
}

// Tages-Schlüssel (Mitternacht lokal) für Aktivitäts-Statistiken.
export function dayKey(t: unknown): number | null {
  try {
    const d = new Date(Number(t))
    if (!Number.isFinite(d.getTime())) return null
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  } catch {
    return null
  }
}

// Fälligkeit als lesbarer Text relativ zu `now`: "heute", "morgen",
// "in N Tagen", "überfällig seit N Tagen" oder Datum (de-DE, kurz).
export function formatDue(due: unknown, now?: number): string {
  const t = typeof now === 'number' && Number.isFinite(now) ? now : Date.now()
  const d = Number(due)
  if (!Number.isFinite(d)) return '–'
  const diffDays = Math.floor(((dayKey(d) ?? 0) - (dayKey(t) ?? 0)) / DAY_MS)
  if (diffDays <= 0) {
    if (diffDays === 0) return 'heute fällig'
    const late = -diffDays
    return late === 1 ? 'seit 1 Tag überfällig' : 'seit ' + late + ' Tagen überfällig'
  }
  if (diffDays === 1) return 'morgen fällig'
  if (diffDays < 14) return 'in ' + diffDays + ' Tagen fällig'
  try {
    return 'fällig ' + new Date(d).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: '2-digit' })
  } catch {
    return 'in ' + diffDays + ' Tagen fällig'
  }
}

// Bewertet eine Karte, mutiert sie (in place) + gibt sie zurück.
// Unbekanntes grade -> null (keine Mutation).
export function gradeCard(card: Card | null | undefined, grade: unknown, now?: number): Card | null {
  const g = normalizeGrade(grade)
  if (!g || !card || typeof card !== 'object') return null
  const t = typeof now === 'number' && Number.isFinite(now) ? now : Date.now()
  normalizeCard(card, t)
  const q = GRADE_Q[g]
  if (g === 'again') {
    card.reps = 0
    card.lapses += 1
    card.interval = 0
    card.due = t + AGAIN_DELAY_MS
  } else {
    const nextInterval = intervalAfter(card, g)
    card.ease = easeAfter(card.ease, q)
    card.reps += 1
    card.interval = nextInterval
    card.due = t + nextInterval * DAY_MS
  }
  card.lastReview = t
  card.updatedAt = t
  card.totalReviews += 1
  if (g !== 'again') card.correctReviews += 1
  return card
}

/* ---------- Queue + Statistik (intelligentes Lernen) ---------- */

export function isDue(card: Partial<Card> | null | undefined, now?: number): boolean {
  if (!card || card.suspended) return false
  const t = typeof now === 'number' && Number.isFinite(now) ? now : Date.now()
  return num(card.due, 0) <= t
}

export function dueCards(book: CardHolder | null | undefined, now?: number): Card[] {
  const t = typeof now === 'number' && Number.isFinite(now) ? now : Date.now()
  if (!book || !Array.isArray(book.cards)) return []
  return book.cards
    .filter((c): c is Card => !!c && !c.suspended && num(c.due, 0) <= t)
    .sort((a, b) => num(a.due, 0) - num(b.due, 0) || num(a.createdAt, 0) - num(b.createdAt, 0))
}

export function newCards(book: CardHolder | null | undefined): Card[] {
  if (!book || !Array.isArray(book.cards)) return []
  return book.cards
    .filter((c): c is Card => !!c && !c.suspended && !c.lastReview)
    .sort((a, b) => num(a.createdAt, 0) - num(b.createdAt, 0))
}

// Baut eine Lerneinheit: erst Fällige (älteste zuerst), dann Neue bis newPerDay.
// Respektiert deckOptions (newPerDay/maxReviewsPerDay), Default 20/100.
export function buildSession(book: CardHolder | null | undefined, opts?: BuildSessionOptions): Card[] {
  const o = opts || {}
  const t = typeof o.now === 'number' && Number.isFinite(o.now) ? o.now : Date.now()
  const dOpts = book && (book as { deckOptions?: Partial<DeckOptions> | null }).deckOptions
  const newPerDay = Math.max(0, Math.round(num(o.newPerDay, (book && dOpts && (dOpts as DeckOptions).newPerDay) as number)))
  const maxReviews = Math.max(0, Math.round(num(o.maxReviewsPerDay, (book && dOpts && (dOpts as DeckOptions).maxReviewsPerDay) as number)))
  if (!book || !Array.isArray(book.cards)) return []
  const due = dueCards(book, t).filter((c) => c.lastReview)
  const dueNew = dueCards(book, t).filter((c) => !c.lastReview)
  // Fällige Wiederholungen zuerst (gecappt), dann neue Karten.
  const session = due.slice(0, maxReviews)
  const fresh: Card[] = []
  const seen: Record<string, boolean> = {}
  session.forEach((c) => { seen[c.id] = true })
  // Überfällige neue Karten zählen gegen das Neu-Limit.
  const pool = dueNew.concat(newCards(book).filter((c) => !seen[c.id]))
  for (let i = 0; i < pool.length && fresh.length < newPerDay && session.length + fresh.length < maxReviews + newPerDay; i++) {
    const c = pool[i]
    if (c && !seen[c.id]) { seen[c.id] = true; fresh.push(c) }
  }
  return session.concat(fresh)
}

function emptyStats(): DeckStats {
  return {
    total: 0, active: 0, suspended: 0, fresh: 0, due: 0, learned: 0, retention: null, totalReviews: 0,
    maturity: { new: 0, learning: 0, young: 0, mature: 0 }, leeches: 0, streak: 0, todayReviews: 0, todayAccuracy: null, weekReviews: 0,
  }
}

export function deckStats(book: CardHolder | null | undefined, now?: number): DeckStats {
  const t = typeof now === 'number' && Number.isFinite(now) ? now : Date.now()
  const empty = emptyStats()
  if (!book || !Array.isArray(book.cards)) return empty
  const s = emptyStats()
  s.total = book.cards.length
  let correct = 0
  let total = 0
  for (const c of book.cards) {
    if (!c) continue
    if (c.suspended) { s.suspended++; continue }
    s.active++
    if (!c.lastReview) s.fresh++
    else s.learned++
    if (num(c.due, 0) <= t) s.due++
    s.totalReviews += Math.max(0, Math.round(num(c.totalReviews, 0)))
    correct += Math.max(0, Math.round(num(c.correctReviews, 0)))
    total += Math.max(0, Math.round(num(c.totalReviews, 0)))
    try {
      const m = maturity(c)
      ;(s.maturity as unknown as Record<string, number>)[m]++
    } catch {
      /* Zähler optional */
    }
  }
  if (total > 0) s.retention = Math.round((correct / total) * 1000) / 10 // % mit 1 Nachkomma
  try { s.leeches = leeches(book).length } catch { s.leeches = 0 }
  try {
    const log = normalizeReviewLog(book.reviewLog)
    s.streak = currentStreak(log, t)
    const act = activityByDay(log, 7, t)
    const today = act.length ? act[act.length - 1] : null
    if (today) {
      s.todayReviews = today.total
      s.todayAccuracy = today.total > 0 ? Math.round((today.correct / today.total) * 1000) / 10 : null
    }
    s.weekReviews = act.reduce((n, d) => n + d.total, 0)
  } catch {
    /* Verlauf optional */
  }
  return s
}

// Fälligkeits-Vorschau für die nächsten `days` Tage (für Deck-Header/Stats).
export function forecastDue(book: CardHolder | null | undefined, days?: number, now?: number): number[] {
  const n = Math.max(1, Math.min(30, Math.round(num(days, 7))))
  const t = typeof now === 'number' && Number.isFinite(now) ? now : Date.now()
  const out: number[] = []
  for (let d = 0; d < n; d++) out.push(0)
  if (!book || !Array.isArray(book.cards)) return out
  for (const c of book.cards) {
    if (!c || c.suspended) continue
    const diff = num(c.due, 0) - t
    const day = diff <= 0 ? 0 : Math.ceil(diff / DAY_MS)
    if (day >= 0 && day < n) out[day] = (out[day] ?? 0) + 1
  }
  return out
}

/* ---------- Auswertungen: Reife, Verlauf, Streak ---------- */

// Lernstand einer Karte (Anki-Logik): new = ungesehen, learning = erste
// Wiederholungen, young = Intervall < 21 Tage, mature = gefestigt (>= 21).
export function maturity(card: Partial<Card> | null | undefined): Maturity {
  if (!card || card.suspended) return card && card.suspended ? 'suspended' : 'new'
  if (!card.lastReview) return 'new'
  const reps = Math.max(0, Math.round(num(card.reps, 0)))
  const iv = Math.max(0, Math.round(num(card.interval, 0)))
  if (reps <= 1 || iv < 1) return 'learning'
  if (iv < MATURE_DAYS) return 'young'
  return 'mature'
}

export function maturityLabel(m: Maturity | string | null | undefined): string {
  if (m === 'new') return 'Neu'
  if (m === 'learning') return 'Lernend'
  if (m === 'young') return 'Jung'
  if (m === 'mature') return 'Reif'
  if (m === 'suspended') return 'Pausiert'
  return String(m || '')
}

// Beherrschung 0..100 (für Sortierung/Fortschrittsbalken): wächst mit dem
// Intervall (30+ Tage = 100). Neu = 0, gelernt mind. 5.
export function masteryScore(card: Partial<Card> | null | undefined): number {
  if (!card || !card.lastReview) return 0
  const iv = Math.max(0, Math.round(num(card.interval, 0)))
  return Math.min(100, Math.max(5, Math.round((iv / 30) * 100)))
}

// Trefferquote einer Karte in % (1 Nachkomma) oder null ohne Daten.
export function accuracyOf(card: Partial<Card> | null | undefined): number | null {
  if (!card) return null
  const total = Math.max(0, Math.round(num(card.totalReviews, 0)))
  if (total <= 0) return null
  const correct = Math.max(0, Math.round(num(card.correctReviews, 0)))
  return Math.round((Math.min(correct, total) / total) * 1000) / 10
}

// Schwierige Karten (Leeches): viele Nochmal-Fehler oder Ease am Minimum.
// Sortiert: meiste lapses zuerst. minLapses Default LEECH_LAPSES.
export function leeches(book: CardHolder | null | undefined, minLapses?: number): Card[] {
  if (!book || !Array.isArray(book.cards)) return []
  const ml = Math.max(1, Math.round(num(minLapses, LEECH_LAPSES)))
  return book.cards
    .filter((c): c is Card => {
      if (!c || c.suspended) return false
      return Math.max(0, Math.round(num(c.lapses, 0))) >= ml || clampEase(c.ease) <= EASE_MIN + 0.05
    })
    .sort((a, b) =>
      (num(b.lapses, 0) - num(a.lapses, 0)) ||
      (num(a.ease, EASE_START) - num(b.ease, EASE_START)))
}

// Hängt eine Bewertung an den Verlauf (mutiert book.reviewLog, gedeckelt).
// Gibt true zurück, false bei ungültiger Bewertung (keine Mutation).
export function logReview(book: { reviewLog?: ReviewEntry[] | null } | null | undefined, cardId: unknown, grade: unknown, now?: number): boolean {
  const g = normalizeGrade(grade)
  if (!book || !g) return false
  const t = typeof now === 'number' && Number.isFinite(now) ? now : Date.now()
  if (!Array.isArray(book.reviewLog)) book.reviewLog = []
  book.reviewLog.push({ t: Math.round(t), g, id: typeof cardId === 'string' ? cardId : '' })
  if (book.reviewLog.length > REVIEW_LOG_MAX) {
    book.reviewLog = book.reviewLog.slice(book.reviewLog.length - REVIEW_LOG_MAX)
  }
  return true
}

// Komfort: Karte bewerten + Verlauf schreiben. Gibt Karte oder null zurück.
export function gradeAndLog(book: CardHolder | null | undefined, cardId: unknown, grade: unknown, now?: number): Card | null {
  if (!book || !Array.isArray(book.cards)) return null
  let c: Card | null = null
  for (const card of book.cards) {
    if (card && card.id === cardId) { c = card; break }
  }
  if (!c) return null
  const out = gradeCard(c, grade, now)
  if (out) logReview(book as { reviewLog?: ReviewEntry[] | null }, cardId, grade, now)
  return out
}

// Bewertungen pro Tag (ältester -> neuster, Default 7, max 30):
// [{ day, total, correct }]. Akzeptiert Deck oder rohen Verlauf.
export function activityByDay(bookOrLog: CardHolder | unknown[] | null | undefined, days?: number, now?: number): ActivityDay[] {
  const n = Math.max(1, Math.min(30, Math.round(num(days, 7))))
  const t = typeof now === 'number' && Number.isFinite(now) ? now : Date.now()
  const log: unknown[] = Array.isArray(bookOrLog)
    ? bookOrLog
    : normalizeReviewLog(bookOrLog && (bookOrLog as { reviewLog?: unknown }).reviewLog)
  const todayKey = dayKey(t)
  if (todayKey == null) return []
  const out: ActivityDay[] = []
  for (let d = n - 1; d >= 0; d--) {
    out.push({ day: todayKey - d * DAY_MS, total: 0, correct: 0 })
  }
  const idx: Record<number, number> = {}
  out.forEach((r, i) => { idx[r.day] = i })
  for (const e of log) {
    const k = dayKey(e && (e as { t?: unknown }).t)
    if (k == null || !(k in idx)) continue
    const row = out[idx[k]]
    if (!row) continue
    row.total++
    if ((e as { g?: unknown }).g !== 'again') row.correct++
  }
  return out
}

// Lern-Streak: aufeinanderfolgende Tage mit >= 1 Bewertung (heute oder
// gestern endend – gestern zählt, damit der Streak morgens nicht reißt).
export function currentStreak(bookOrLog: CardHolder | unknown[] | null | undefined, now?: number): number {
  const t = typeof now === 'number' && Number.isFinite(now) ? now : Date.now()
  const log: unknown[] = Array.isArray(bookOrLog)
    ? bookOrLog
    : normalizeReviewLog(bookOrLog && (bookOrLog as { reviewLog?: unknown }).reviewLog)
  const days: Record<string, true> = {}
  for (const e of log) {
    const k = dayKey(e && (e as { t?: unknown }).t)
    if (k != null) days[k] = true
  }
  let cursor = dayKey(t)
  if (cursor == null) return 0
  if (!days[cursor]) cursor -= DAY_MS // heute noch nichts -> gestern prüfen
  let streak = 0
  while (days[cursor]) { streak++; cursor -= DAY_MS }
  return streak
}

/* ---------- Text / Suche / CSV ---------- */

export function stripTags(s: unknown): string {
  return String(s == null ? '' : s)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'").replace(/&#x27;/gi, "'").replace(/&amp;/g, '&')
    .replace(/[ \t\u00a0]+/g, ' ')
    .trim()
}

export function cardText(card: Partial<Card> | null | undefined): string {
  if (!card) return ''
  return (stripTags(card.front) + '\n' + stripTags(card.back)).trim()
}

export function deckText(book: CardHolder | null | undefined): string {
  if (!book || !Array.isArray(book.cards)) return ''
  return book.cards.map((c) => cardText(c)).filter(Boolean).join('\n')
}

// CSV: "Vorderseite;Rückseite" pro Zeile (Trennzeichen wählbar, Standard ';').
// Anführungszeichen nach RFC 4180 ("..." + ""-Escape). Wirft nie (kaputt -> []).
export function parseCardCsv(text: unknown, sep?: string): CardCsvRow[] {
  const out: CardCsvRow[] = []
  try {
    const d = typeof sep === 'string' && sep ? sep[0] : ';'
    const rows = parseCsvRows(String(text == null ? '' : text))
    for (const r of rows) {
      if (!r || !r.length) continue
      const cells = r.length === 1 && d !== ',' ? splitSingle(r[0] ?? '', d) : r
      const front = (cells[0] || '').trim()
      const back = cells.slice(1).join(d).trim()
      if (!front && !back) continue
      out.push({ front, back })
    }
  } catch {
    /* tolerant */
  }
  return out
}

function splitSingle(cell: string, d: string): string[] {
  // Eine Zelle ohne erkannte Trennung: am gewählten Separator teilen.
  if (cell.indexOf(d) === -1) return [cell]
  return cell.split(d)
}

function parseCsvRows(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let inQ = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inQ) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++ }
        else inQ = false
      } else { cell += ch }
    } else {
      if (ch === '"') inQ = true
      else if (ch === ';' || ch === ',' || ch === '\t') { row.push(cell); cell = '' }
      else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = '' }
      else if (ch === '\r') { /* \r\n -> \n handhabt */ }
      else { cell += ch }
    }
  }
  row.push(cell)
  rows.push(row)
  return rows.filter((r) => r.some((c) => String(c).trim() !== ''))
}

export function cardToCsvRow(card: Partial<Card> | null | undefined, sep?: string): string {
  const d = typeof sep === 'string' && sep ? sep[0] : ';'
  return [csvCell(card && card.front, d), csvCell(card && card.back, d)].join(d)
}

function csvCell(v: unknown, d: string): string {
  const s = stripTags(v)
  if (s.indexOf('"') !== -1 || s.indexOf(d) !== -1 || s.indexOf('\n') !== -1) {
    return '"' + s.replace(/"/g, '""') + '"'
  }
  return s
}
