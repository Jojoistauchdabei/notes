// Federwerk Office – reines Dokumentmodell + Bridge-Mapping (DOM-frei, kein WASM).
//
// Faithful TypeScript-ESM-Port von:
//   - js/office-doc.js    -> OfficeDoc (Modell, Normalisierung, Klartext, Statistik)
//   - js/office-bridge.js -> OfficeBridge (Mapping Federwerk <-> WordCraft-Doc-JSON)
//
// Ein Office-Dokument ist ein Buch mit `office`-Feld, kein eigener Bestand
// (SPEC-40): Ordner, Suche, Duplizieren, Sync laufen unveraendert mit.
//
//   { id, title, createdAt, updatedAt, pages: [], office: { kind, ... } }
//
// Office-KINDS: 'doc' | 'sheet' | 'slides'.
//
//   doc    { kind:'doc', blocks: OfficeBlock[] }
//          Block { id, type, html }   type in BLOCK_TYPES
//          Blocktypen: p, h1, h2, h3, ul, ol, quote, code, hr
//          html ist bereits sanitiztes Inline-HTML (Federwerk-Sicherheitsmodell)
//
//   sheet  { kind:'sheet', sheets: Sheet[] }
//          Sheet { id, name, rows, cols, cells }
//          rows 1..1000 (Default 40), cols 1..100 (Default 12)
//          cells: Record<CellRef, CellValue>; CellRef wie 'A1' (Spalte+Zeile)
//          CellValue = CellScalar (string|number|boolean|null)
//                    | CellData { v?: CellScalar; f?: string|null }
//          f = Formel (hat Vorrang vor v fuer Anzeige/Klartext, f != null),
//          v = zwischengespeicherter Wert. Leere Zellen erscheinen im Klartext
//          nicht. (SPEC-40 Stufe 2 haelt das Zellmodell; hier KEIN Rechnen.)
//
//   slides { kind:'slides', slides: Slide[] }
//          Slide { id, name, items: SlideItem[] }
//          SlideItem { text, x, y, w, h }  Prozent 0..100 (Standard-Position
//          x=8, y=12, w=84, h=16); x/y/w/h geklemmt: x,y 0..100, w 4..100,
//          h 3..100, Nicht-Zahlen auf Default; text sanitiztes HTML/Klartext
//
// `normalize` repariert beim Laden: alte oder von Hand bearbeitete Buecher
// duerfen nicht crashen; fehlende Felder werden ergaenzt, kaputte Absatztypen
// auf 'p' gesetzt, Groessen geklemmt. Mutiert das uebergebene Buch in place
// und liefert es zurueck; fremde (nicht-Office-)Buecher bleiben unangetastet.
//
// `toDocJson`/`fromDocJson` (Bridge): reines JSON-Mapping, KEIN WASM/DOCX hier.
//   toDocJson(book)   -> JSON-String fuer einen WordCraft-artigen DOCX-Schreiber
//   fromDocJson(json) -> { title, blocks, warnungen } fuer den Writer
//
// JSON-Vertrag (wordcraft-doc, serde default+camelCase):
//   Document { body: Block[], core?: CoreProps, ... }
//   Block = { kind:'para', text, runs:[{len, props}], props?:{style,...} }
//         | { kind:'table', ... }
//   CharProps { bold, italic, strike, ... } Option<bool>
//
// Bewusst NICHT abgebildet (siehe js/office-bridge.js Kopf):
//   - Unterstreichung (CharProps.underline-Enum nicht verifiziert): geht verloren
//   - Tabellen: kind 'table' wird flach als Text uebernommen + Warnung, keine
//     Zeilen erfunden
//   - Numbering fuer ol: kein vollstaendiges Numbering-Def; ul+ol -> ListParagraph
//     und kommen als 'ul' zurueck. ol/ul-Unterscheidung geht beim Round-Trip
//     verloren (dokumentiert + geprueft).
//   - 'hr': kein Trennblock im Ziel; Absatz mit genau '---' (HR_MARK), kommt
//     als 'hr' zurueck.
//
// Rein, DOM-frei, alle Funktionen werfen nie bei kaputten Eingaben
// (ausser fromDocJson bei kaputtem JSON / Nicht-Objekt -> Error, wie Original).

// ---------------------------------------------------------------------------
// Typen
// ---------------------------------------------------------------------------

export type OfficeKind = 'doc' | 'sheet' | 'slides'

export type BlockType =
  | 'p' | 'h1' | 'h2' | 'h3'
  | 'ul' | 'ol'
  | 'quote' | 'code' | 'hr'

/** Office-Arten mit Anzeigenamen (wie Original `KINDS`). */
export const KINDS: Readonly<Record<OfficeKind, string>> = Object.freeze({
  doc: 'Dokument',
  sheet: 'Tabelle',
  slides: 'Präsentation',
})

/** Writer-Absatztypen (wie Original `BLOCK_TYPES`, identisch in beiden Modulen). */
export const BLOCK_TYPES: readonly BlockType[] = Object.freeze([
  'p', 'h1', 'h2', 'h3', 'ul', 'ol', 'quote', 'code', 'hr',
])

/** Absatztypen, die in der Outline zaehlen (wie Original `HEADING_TYPES`). */
export const HEADING_TYPES: readonly ('h1' | 'h2' | 'h3')[] = Object.freeze(['h1', 'h2', 'h3'])

/** Writer-Block { id, type, html }; html bereits sanitizt. */
export interface OfficeBlock {
  id: string
  type: BlockType
  html: string
}

// --- Tabellen-Zellmodell ---------------------------------------------------

/** Zellreferenz wie 'A1': Spalte (A..Z, AA..) + Zeile ab 1. */
export type CellRef = string

/** Rohwert einer Zelle. */
export type CellScalar = string | number | boolean | null

/** Zelle als Objekt: v = zwischengespeicherter Wert, f = Formel (f != null hat Vorrang). */
export interface CellData {
  v?: CellScalar
  f?: string | null
  [key: string]: unknown
}

export type CellValue = CellScalar | CellData

export interface Sheet {
  id: string
  name: string
  rows: number
  cols: number
  cells: Record<CellRef, CellValue>
  [key: string]: unknown
}

// --- Folien-Modell ---------------------------------------------------------

export interface SlideItem {
  text: string
  x: number // Prozent 0..100
  y: number // Prozent 0..100
  w: number // Prozent 4..100
  h: number // Prozent 3..100
  [key: string]: unknown
}

export interface Slide {
  id: string
  name: string
  items: SlideItem[]
  [key: string]: unknown
}

// --- Buch ------------------------------------------------------------------

export interface Office {
  kind: OfficeKind
  blocks?: OfficeBlock[]
  sheets?: Sheet[]
  slides?: Slide[]
  [key: string]: unknown
}

/** Office-Buch = Federwerk-Buch mit `office`-Feld; pages bleibt leer. */
export interface OfficeBook {
  id: string
  title: string
  createdAt?: number
  updatedAt?: number
  pages: unknown[]
  office: Office
  [key: string]: unknown
}

export interface OfficeStats {
  words: number
  chars: number
  unit: string
}

export interface OutlineEntry {
  id: string
  level: number
  text: string
}

// ---------------------------------------------------------------------------
// Hilfen
// ---------------------------------------------------------------------------

const hasOwn = (obj: object, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(obj, key)

let seq = 0
function uid(prefix: string): string {
  seq += 1
  return prefix + '-' + Date.now().toString(36) + '-' + seq.toString(36)
}

function isOfficeKind(kind: unknown): kind is OfficeKind {
  return typeof kind === 'string' && hasOwn(KINDS, kind)
}

export function isBlockType(type: unknown): type is BlockType {
  return (BLOCK_TYPES as readonly string[]).includes(type as string)
}

function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  const n = Number(v)
  if (!isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

function clampInt(v: unknown, min: number, max: number, fallback: number): number {
  return Math.round(clampNum(v, min, max, fallback))
}

/* Text ohne HTML. Lokal, damit das Modul allein testbar bleibt (Original hat
 * hier eine eigene Kopie, Federwerks stripHtml haengt am Fenster). */
export function stripHtml(html: unknown): string {
  return String(html == null ? '' : html)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|blockquote|pre|tr)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<hr\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/* Office-Doc-Maskierung: & < > " ' (fuenf Zeichen). */
export function escapeHtml(s: unknown): string {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

/** Neuer leerer Writer-Block; unbekannter Typ faellt auf 'p', html || ''. */
export function block(type: string, html?: string): OfficeBlock {
  return { id: uid('b'), type: isBlockType(type) ? type : 'p', html: html || '' }
}

// ---------------------------------------------------------------------------
// OfficeDoc (js/office-doc.js)
// ---------------------------------------------------------------------------

export function isOfficeBook(b: unknown): b is OfficeBook {
  if (!b || typeof b !== 'object') return false
  const office = (b as OfficeBook).office
  return !!office && typeof office === 'object' && isOfficeKind((office as Office).kind)
}

export function kindOf(b: unknown): OfficeKind | null {
  return isOfficeBook(b) ? b.office.kind : null
}

/* Ein neues Office-Buch anlegen. `pages` bleibt bewusst leer: der
 * Handschrift-Pfad erwartet Seiten, Office-Buecher haben keine. */
export function create(kind: string, title?: unknown): OfficeBook {
  const k: OfficeKind = isOfficeKind(kind) ? kind : 'doc'
  const t = String(title == null ? '' : title).trim() || (KINDS[k] + ' 1')
  const now = Date.now()
  const book: OfficeBook = {
    id: uid('o'),
    title: t,
    createdAt: now,
    updatedAt: now,
    pages: [],
    office: { kind: k },
  }
  if (k === 'doc') book.office.blocks = [block('p', '')]
  if (k === 'sheet') {
    book.office.sheets = [{ id: uid('s'), name: 'Tabelle1', rows: 40, cols: 12, cells: {} }]
  }
  if (k === 'slides') {
    book.office.slides = [{ id: uid('d'), name: 'Folie 1', items: [{ text: '', x: 8, y: 12, w: 84, h: 16 }] }]
  }
  return book
}

function newSheet(): Sheet {
  return { id: uid('s'), name: 'Tabelle1', rows: 40, cols: 12, cells: {} }
}

function newSlide(): Slide {
  return { id: uid('d'), name: 'Folie 1', items: [{ text: '', x: 8, y: 12, w: 84, h: 16 }] }
}

/* Reparatur beim Laden (in place, Rueckgabe = dasselbe Buch).
 * Fremde Buecher werden nicht angefasst. */
export function normalize(book: OfficeBook): OfficeBook {
  if (!isOfficeBook(book)) return book
  const o = book.office
  if (o.kind === 'doc') {
    const rawBlocks: unknown = o.blocks
    let blocks: unknown[] = Array.isArray(rawBlocks) ? rawBlocks : []
    if (!blocks.length) blocks = [block('p', '')]
    o.blocks = blocks.map((b) => {
      const src = (b && typeof b === 'object') ? (b as Partial<OfficeBlock>) : null
      const t: BlockType = src && isBlockType(src.type) ? src.type : 'p'
      return {
        id: (src && src.id) || uid('b'),
        type: t,
        html: String((src && src.html) || ''),
      }
    })
    if (!o.blocks.some((b) => String(b.html || '').trim())) {
      // Eine komplett leere Liste laesst die Toolbar nicht greifen.
      o.blocks = [block('p', '')]
    }
  } else if (o.kind === 'sheet') {
    const rawSheets: unknown = o.sheets
    let sheets: unknown[] = Array.isArray(rawSheets) ? rawSheets : []
    if (!sheets.length) sheets = [newSheet()]
    o.sheets = sheets.map((s) => {
      const src = (s && typeof s === 'object') ? (s as Partial<Sheet>) : null
      const cells = (src && src.cells && typeof src.cells === 'object')
        ? (src.cells as Record<CellRef, CellValue>)
        : {}
      return {
        id: (src && src.id) || uid('s'),
        name: String((src && src.name) || 'Tabelle1'),
        rows: clampInt((src && src.rows) || 40, 1, 1000, 40),
        cols: clampInt((src && src.cols) || 12, 1, 100, 12),
        cells,
      }
    })
  } else if (o.kind === 'slides') {
    const rawSlides: unknown = o.slides
    let slides: unknown[] = Array.isArray(rawSlides) ? rawSlides : []
    if (!slides.length) slides = [newSlide()]
    o.slides = slides.map((sl) => {
      const src = (sl && typeof sl === 'object') ? (sl as Partial<Slide>) : null
      const rawItems: unknown = src && src.items
      const items: unknown[] = Array.isArray(rawItems) ? rawItems : []
      return {
        id: (src && src.id) || uid('d'),
        name: String((src && src.name) || 'Folie'),
        items: items.map((it) => {
          const item = (it && typeof it === 'object') ? (it as Partial<SlideItem>) : null
          return {
            text: String((item && item.text) || ''),
            x: clampNum(item && item.x, 0, 100, 8),
            y: clampNum(item && item.y, 0, 100, 12),
            w: clampNum(item && item.w, 4, 100, 84),
            h: clampNum(item && item.h, 3, 100, 16),
          }
        }),
      }
    })
  }
  if (!Array.isArray(book.pages)) book.pages = []
  return book
}

/* Klartext des ganzen Dokuments -- speist Bibliotheksvorschau UND Suche. */
export function plainText(book: unknown): string {
  if (!isOfficeBook(book)) return ''
  const o = book.office
  if (o.kind === 'doc') {
    return (o.blocks || []).map((b) => stripHtml(b.html)).join('\n').trim()
  }
  if (o.kind === 'sheet') {
    const out: string[] = []
    for (const s of o.sheets || []) {
      out.push('[' + s.name + ']')
      const cells = s.cells || {}
      for (const key of Object.keys(cells)) {
        const raw: CellValue = cells[key]
        const v = raw && typeof raw === 'object'
          ? ((raw as CellData).f != null ? (raw as CellData).f : (raw as CellData).v)
          : raw
        const text = String(v == null ? '' : v)
        if (text.trim()) out.push(key + ' ' + text)
      }
    }
    return out.join('\n').trim()
  }
  if (o.kind === 'slides') {
    return (o.slides || [])
      .map((sl) => '[' + sl.name + '] ' + (sl.items || []).map((it) => stripHtml(it.text)).join(' '))
      .join('\n').trim()
  }
  return ''
}

export function wordCount(text: unknown): number {
  const t = String(text == null ? '' : text).trim()
  if (!t) return 0
  return t.split(/\s+/).length
}

/* Kurzanzeige fuer die Bibliothekskarte. */
export function stats(book: unknown): OfficeStats {
  const text = plainText(book)
  const o: Partial<Office> =
    (book && typeof book === 'object' && (book as OfficeBook).office) || {}
  let unit = ''
  if (o.kind === 'doc') unit = (o.blocks || []).length + ' Absatz/Absätze'
  else if (o.kind === 'sheet') {
    const s = (o.sheets || [])[0] || ({} as Partial<Sheet>)
    unit = (o.sheets || []).length + ' Blatt/Blätter · ' + (s.rows || 0) + '×' + (s.cols || 0)
  } else if (o.kind === 'slides') unit = (o.slides || []).length + ' Folie(n)'
  return { words: wordCount(text), chars: text.length, unit }
}

export function kindLabel(kind: unknown): string {
  return (isOfficeKind(kind) ? KINDS[kind] : undefined) || 'Office'
}

/* Outline fuer eine Seitenleiste: nur Ueberschriften, mit Ebene. */
export function outline(book: unknown): OutlineEntry[] {
  if (!isOfficeBook(book) || book.office.kind !== 'doc') return []
  return (book.office.blocks || [])
    .filter((b) => (HEADING_TYPES as readonly string[]).includes(b.type))
    .map((b) => ({ id: b.id, level: Number(b.type.slice(1)), text: stripHtml(b.html) }))
}

/** OfficeDoc-Namespace (wie Original `module.exports` / `window.FederwerkOfficeDoc`). */
export const OfficeDoc = {
  KINDS, BLOCK_TYPES, HEADING_TYPES,
  isOfficeBook, kindOf, create, normalize, plainText, stripHtml, escapeHtml,
  wordCount, stats, kindLabel, outline, block,
} as const

// ---------------------------------------------------------------------------
// OfficeBridge (js/office-bridge.js) – Federwerk <-> WordCraft-Doc-JSON
// ---------------------------------------------------------------------------

/* WordCraft-Style-IDs des eingebauten Stylesheets. */
export const HEADING_STYLE: Readonly<Partial<Record<BlockType, string>>> = Object.freeze({
  h1: 'Heading1', h2: 'Heading2', h3: 'Heading3',
})
export const STYLE_TYPE: Readonly<Record<string, BlockType>> = Object.freeze({
  Heading1: 'h1', Heading2: 'h2', Heading3: 'h3', ListParagraph: 'ul',
})
export const LIST_STYLE = 'ListParagraph'

/* WordCraft kennt keinen Trennblock. 'hr' wird als Absatz mit genau diesem
 * Text abgebildet; der Round-Trip macht daraus wieder 'hr'. */
export const HR_MARK = '---'

// Bridge-BLOCK_TYPES ist identisch zu OfficeDoc.BLOCK_TYPES (siehe Original).
export const BRIDGE_BLOCK_TYPES: readonly BlockType[] = BLOCK_TYPES

/** Zeichen-Auszeichnung eines Runs. */
export interface CharProps {
  bold?: boolean
  italic?: boolean
  strike?: boolean
  [key: string]: unknown
}

export interface Run {
  len: number
  props?: CharProps
  [key: string]: unknown
}

export interface ParaProps {
  style?: string
  [key: string]: unknown
}

export interface ParagraphBlockOut {
  kind: 'para'
  text: string
  runs: Run[]
  props?: ParaProps
}

export interface WordCraftDocument {
  body?: unknown[]
  core?: { title?: unknown; [key: string]: unknown }
  [key: string]: unknown
}

export interface FromDocJsonResult {
  title: string
  blocks: OfficeBlock[]
  warnungen: string[]
}

export interface InlineToken {
  text: string
  bold: boolean
  italic: boolean
  strike: boolean
}

let zaehler = 0
function bridgeUid(prefix: string): string {
  zaehler += 1
  return prefix + '_b' + zaehler
}

/* Bridge-Maskierung: nur & < > (drei Zeichen; Original `Bridge.escapeHtml`). */
export function escapeHtmlBridge(s: unknown): string {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/* Nur die Entities, die WordCraft bzw. der Writer erzeugen. */
export function decodeEntities(s: unknown): string {
  return String(s == null ? '' : s)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, '\u00a0')
    .replace(/&amp;/g, '&')
}

/* Zerlegt Inline-HTML in Textstuecke mit Auszeichnung. Unbekannte Tags
 * (a, span, ...) zaehlen als transparent – ihr Text bleibt erhalten. */
export function tokensFromHtml(html: unknown): InlineToken[] {
  const out: InlineToken[] = []
  const st = { bold: 0, italic: 0, strike: 0 }
  const re = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b[^>]*>|([^<]+)/g
  const s = String(html == null ? '' : html)
  let m: RegExpExecArray | null
  while ((m = re.exec(s)) !== null) {
    if (m[3] !== undefined) {
      const t = decodeEntities(m[3])
      if (t) out.push({ text: t, bold: st.bold > 0, italic: st.italic > 0, strike: st.strike > 0 })
      continue
    }
    const schliessend = m[1] === '/'
    const tag = (m[2] || '').toLowerCase()
    if (tag === 'strong' || tag === 'b') st.bold = Math.max(0, st.bold + (schliessend ? -1 : 1))
    else if (tag === 'em' || tag === 'i') st.italic = Math.max(0, st.italic + (schliessend ? -1 : 1))
    else if (tag === 's' || tag === 'strike' || tag === 'del') st.strike = Math.max(0, st.strike + (schliessend ? -1 : 1))
  }
  return out
}

/* Vereinheitlicht die Auszeichnung direkt benachbarter Stuecke, damit die
 * Runs nicht ueber jedes Wort zerreissen. Ohne jede Auszeichnung: []. */
export function runsFromTokens(tokens: InlineToken[]): Run[] {
  const runs: Run[] = []
  const sigs: string[] = []
  for (const t of tokens || []) {
    const props: CharProps = {}
    if (t.bold) props.bold = true
    if (t.italic) props.italic = true
    if (t.strike) props.strike = true
    // Signatur statt Objektvergleich: die Runs bleiben schlichte Daten.
    const sig = (props.bold ? 'b' : '') + (props.italic ? 'i' : '') + (props.strike ? 's' : '')
    const last = runs[runs.length - 1]
    if (last && sigs[sigs.length - 1] === sig) last.len += t.text.length
    else { runs.push({ len: t.text.length, props }); sigs.push(sig) }
  }
  return sigs.some((s) => s) ? runs : []
}

function verpacken(text: string, props: CharProps | undefined): string {
  let h = escapeHtmlBridge(text)
  if (!props) return h
  if (props.strike) h = '<s>' + h + '</s>'
  if (props.italic) h = '<em>' + h + '</em>'
  if (props.bold) h = '<strong>' + h + '</strong>'
  return h
}

/* Runs + Text -> Inline-HTML; Text hinter der Run-Laenge bleibt escaped erhalten. */
export function runsToHtml(text: unknown, runs: unknown): string {
  if (!Array.isArray(runs) || !runs.length) return escapeHtmlBridge(text)
  const str = String(text)
  let out = ''
  let pos = 0
  for (const r of runs as unknown[]) {
    const len = Math.max(0, Number(r && (r as Run).len) || 0)
    if (!len) continue
    const stueck = str.slice(pos, pos + len)
    pos += len
    if (stueck) out += verpacken(stueck, (r as Run).props)
  }
  if (pos < str.length) out += escapeHtmlBridge(str.slice(pos))
  return out
}

function textAusNode(node: unknown, acc: string[]): string[] {
  if (node == null) return acc
  if (typeof node === 'string') { acc.push(node); return acc }
  if (Array.isArray(node)) { for (const n of node) textAusNode(n, acc); return acc }
  if (typeof node !== 'object') return acc
  const obj = node as Record<string, unknown>
  if (typeof obj.text === 'string') acc.push(obj.text)
  else if (typeof obj.html === 'string') acc.push(obj.html.replace(/<[^>]*>/g, ''))
  for (const k of Object.keys(obj)) {
    if (k === 'text' || k === 'html' || k === 'props') continue
    const v = obj[k]
    if (v && typeof v === 'object') textAusNode(v, acc)
  }
  return acc
}

/* Federwerk-Buch -> Document.body (nur 'doc'-Bloecke; andere Arten -> leerer Absatz). */
export function toBody(blocks: unknown): ParagraphBlockOut[] {
  const body: ParagraphBlockOut[] = []
  const list: unknown[] = Array.isArray(blocks) ? blocks : []
  for (const b of list) {
    const src = (b && typeof b === 'object') ? (b as Partial<OfficeBlock>) : null
    const type: BlockType = src && isBlockType(src.type) ? src.type : 'p'
    if (type === 'hr') {
      body.push({ kind: 'para', text: HR_MARK, runs: [] })
      continue
    }
    const tokens = tokensFromHtml(src && src.html)
    const para: ParagraphBlockOut = {
      kind: 'para',
      text: tokens.map((t) => t.text).join(''),
      runs: runsFromTokens(tokens),
    }
    const props: ParaProps = {}
    const style = HEADING_STYLE[type]
    if (style) props.style = style
    else if (type === 'ul' || type === 'ol') props.style = LIST_STYLE
    if (Object.keys(props).length) para.props = props
    body.push(para)
  }
  if (!body.length) body.push({ kind: 'para', text: '', runs: [] })
  return body
}

/* Federwerk-Buch -> JSON-String (WordCraft Document; core.title aus Buchname). */
export function toDocJson(book: unknown): string {
  const o: Partial<Office> =
    (book && typeof book === 'object' && (book as OfficeBook).office) || {}
  const doc: WordCraftDocument = { body: toBody(o.blocks) }
  const titel = String((book && typeof book === 'object' && (book as OfficeBook).title) || '').trim()
  if (titel) doc.core = { title: titel }
  return JSON.stringify(doc)
}

/* Document.body -> Federwerk-Bloecke (+Warnungen). */
export function toBlocks(body: unknown): { blocks: OfficeBlock[]; warnungen: string[] } {
  const blocks: OfficeBlock[] = []
  let tabellen = 0
  const list: unknown[] = Array.isArray(body) ? body : []
  for (const b of list) {
    if (!b || typeof b !== 'object') continue
    const obj = b as Record<string, unknown>
    if (obj.kind === 'table') {
      tabellen += 1
      const text = textAusNode(obj, []).join(' ').replace(/[ \t]+/g, ' ').trim()
      if (text) blocks.push({ id: bridgeUid('b'), type: 'p', html: escapeHtmlBridge(text) })
      continue
    }
    if (obj.kind !== 'para') continue
    const text = String(obj.text == null ? '' : obj.text)
    if (text.trim() === HR_MARK) {
      blocks.push({ id: bridgeUid('b'), type: 'hr', html: '' })
      continue
    }
    const props = (obj.props && typeof obj.props === 'object') ? (obj.props as ParaProps) : undefined
    const style = props && props.style ? String(props.style) : ''
    blocks.push({
      id: bridgeUid('b'),
      type: (hasOwn(STYLE_TYPE, style) ? STYLE_TYPE[style] : undefined) || 'p',
      html: runsToHtml(text, Array.isArray(obj.runs) ? obj.runs : []),
    })
  }
  if (!blocks.length) blocks.push({ id: bridgeUid('b'), type: 'p', html: '' })
  const warnungen: string[] = []
  if (tabellen) {
    warnungen.push(tabellen + ' Tabelle(n) als Text uebernommen - WordCraft liefert sie zurueck, der Writer zeigt sie flach.')
  }
  return { blocks, warnungen }
}

/* WordCraft-JSON (String oder Objekt) -> { title, blocks, warnungen }.
 * Wirft bei kaputtem JSON / Nicht-Objekt (Original-Vertrag). */
export function fromDocJson(json: unknown): FromDocJsonResult {
  const doc: unknown = typeof json === 'string' ? JSON.parse(json) : json
  if (!doc || typeof doc !== 'object') throw new Error('Kein WordCraft-Dokument.')
  const d = doc as WordCraftDocument
  const ergebnis = toBlocks(Array.isArray(d.body) ? d.body : [])
  const titel = d.core && d.core.title ? String(d.core.title) : ''
  return { title: titel, blocks: ergebnis.blocks, warnungen: ergebnis.warnungen }
}

/* Dateiname fuer den Download. */
export function fileName(book: unknown, ext: string): string {
  const title = (book && typeof book === 'object' && (book as OfficeBook).title) || 'dokument'
  const roh = String(title)
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60)
  return (roh || 'dokument') + '.' + ext
}

/** OfficeBridge-Namespace (wie Original `module.exports` / `window.FederwerkOfficeBridge`). */
export const OfficeBridge = {
  toDocJson, fromDocJson, fileName,
  toBody, toBlocks, tokensFromHtml, runsFromTokens, runsToHtml,
  escapeHtml: escapeHtmlBridge, decodeEntities,
  HEADING_STYLE, STYLE_TYPE, LIST_STYLE, HR_MARK, BLOCK_TYPES,
} as const

/** Alias wie Original-Modulname `Bridge`. */
export { OfficeBridge as Bridge }
