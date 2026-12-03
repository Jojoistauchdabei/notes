/* Federwerk – GoodNotes .goodnotes Import/Export (rein, DOM-frei).
 *
 * Faithful TypeScript-ESM-Port von js/goodnotes.js (GoodNotes). Enthalten ist
 * die komplette reine Import-/Export-Logik:
 * - ZIP via ./gnzip.ts (stored + inflate, ohne Abhängigkeiten)
 * - Protobuf-Wire, Apple-LZ4 (bv41), Troy-Hanson-TPL
 * - Stroke-Punkte inkl. Pressure/Dots, Farben, Highlighter (Alpha < 0.95),
 *   Lasso-Offsets, Seiten, Shapes (Typ 31/35 + F9-Rechtecke, Export als
 *   Typ-35-Polygon mit Farbe/Füllung/Dash), getippte Textboxen (Runs mit
 *   Stil, inkl. Zeilenumbrüchen) mit Canvas-Roundtrip (normiert ↔ pt),
 *   Sticky Notes, Bild-Elemente inkl. Crop/Rotation, Titel, PDF-MediaBox.
 * - Export: UUID-Record-IDs, flache Pfade notes/<uuid> + attachments/<uuid>,
 *   Marker mit Alpha 0.35, Textstile, Bildmaße (PNG/JPEG), Seiten-Hintergrund
 *   als Contain-Bild, Canvas→pt-Sync (Kehrwert von mapPage).
 *
 * Bewusst NICHT enthalten (DOM/UI, siehe js/app.js):
 * - Canvas-Rendering des Thumbnails (makeThumbnail nutzt hier immer das
 *   statische 1×1-JPEG; im Browser rendert das Original ein echtes Thumbnail)
 * - Datei-Download/-Upload, Drag & Drop, Blob-/URL-Auflösung, Vorschau-UI.
 *
 * `stripHtml` nutzt ausschließlich den DOM-freien Regex-Fallback des
 * Originals (kein DOMParser). Alles arbeitet auf Uint8Array/ArrayBuffer.
 */

import type { BinaryInput, ZipMembers } from './gnzip.ts'

/* ---------- Typen ---------- */

export interface GnField { n: number; wt: number; v: number | Uint8Array; start: number }
export interface GnMessage { fields: GnField[] }
export interface GnPoint { x: number; y: number; p?: number }

export interface GnStroke {
  uuid: string
  points: GnPoint[]
  color: string
  alpha: number
  width: number
  highlighter: boolean
  dot: boolean
  format: string
}

export interface GnImageElement {
  uuid: string
  attachment: string
  x: number
  y: number
  w: number
  h: number
  rot: number
}

export interface GnImage {
  ie: GnImageElement
  bytes: Uint8Array
  mime: string
}

export interface GnShape {
  uuid: string | null
  points: Array<[number, number]>
  width: number
  color: string
  alpha: number
  fill: string | null
  fillAlpha: number
  type: string
  dash: number[] | null
  closed: boolean
  cx?: number | null
  cy?: number | null
  rx?: number | null
  ry?: number | null
  rot?: number
}

export interface GnTextRun {
  text: string
  bold: boolean
  italic: boolean
  underline: boolean
  strike: boolean
  list: string | null
  align: string
  font: string
  size: number
  color: string
}

export interface GnTextBg { color: string; alpha: number }

export interface GnTextBox {
  uuid: string
  x: number
  y: number
  w: number
  h: number
  runs: GnTextRun[]
  bg: GnTextBg | null
  sticky: boolean
}

export interface GnDim { w: number; h: number }

export interface GnPage {
  uuid: string
  strokes: GnStroke[]
  shapes: GnShape[]
  textBoxes: GnTextBox[]
  images: GnImage[]
  dim: GnDim
}

export interface GnStats { shapes: number; texts: number; pdfBg: boolean; imgCount: number }

export interface GnDocument {
  title: string
  pages: GnPage[]
  stats: GnStats
}

export interface MappedStroke {
  tool: string
  color: string
  size: number
  points: Array<{ x: number; y: number }>
  alpha?: number
  dash?: number[] | null
  closed?: boolean
  fill?: string | null
  fillAlpha?: number
}

export interface MappedPage {
  strokes: MappedStroke[]
  texts: Array<{ x: number; y: number; html: string }>
  dim: GnDim
  scale: number
  offY: number
}

export interface ExportStroke {
  points?: Array<{ x?: number | null; y?: number | null }>
  tool?: string
  color?: string
  size?: number
  alpha?: number
  highlighter?: boolean
  closed?: boolean
  fill?: string | null
  fillAlpha?: number
  dash?: number[] | null
}

export interface ExportText { x?: number; y?: number; html?: string }

export interface ExportImage {
  x?: number
  y?: number
  w?: number
  src?: string | null
}

export interface ExportPage {
  strokes?: ExportStroke[]
  texts?: ExportText[]
  images?: ExportImage[]
  bg?: string | null
  size?: { w?: number; h?: number } | null
}

export interface ExportBook { title?: string; pages?: ExportPage[] }

export interface TextItemOptions {
  font?: string
  size?: number
  color?: string
  align?: string
  bold?: boolean
  italic?: boolean
  underline?: boolean
  strike?: boolean
}

export interface ShapeRecordOptions {
  fill?: string | null
  fillAlpha?: number
  alpha?: number
  dash?: number[] | null
}

export interface ParsedRun {
  text: string
  bold: boolean
  italic: boolean
  underline: boolean
  strike: boolean
  color: string
  size: number
  align: string
  list: string | null
  font: string
}

export interface RunsBox { runs: GnTextRun[]; bg?: GnTextBg | null }

export type TplValue = number | string | Uint8Array | TplValue[]
export type TplNode = string | [string, TplNode[]]
export interface Tpl { format: string; values: TplValue[] }

export type MemberInput = Record<string, BinaryInput | null | undefined>

/* ---------- Helpers ---------- */

const textDecoder = new TextDecoder('utf-8')

export function bytesToStr(b: Uint8Array): string {
  try { return textDecoder.decode(b) } catch { return '' }
}

export function toUint8Array(input: BinaryInput | null | undefined): Uint8Array {
  if (input instanceof Uint8Array) return input
  if (input instanceof ArrayBuffer) return new Uint8Array(input)
  if (input != null && ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
  }
  throw new Error('GoodNotes: ungültiger Byte-Input')
}

function normalizeMembers(members: MemberInput): ZipMembers {
  const out: ZipMembers = Object.create(null)
  for (const key of Object.keys(members)) {
    const value = members[key]
    if (value == null) continue
    try { out[key] = toUint8Array(value) } catch { /* skip invalid entry */ }
  }
  return out
}

export function looksLikeUuid(s: unknown): boolean {
  return typeof s === 'string' && s.length === 36 &&
    s[8] === '-' && s[13] === '-' && s[18] === '-' && s[23] === '-'
}

/** UUIDv4 für Export-Records/Attachments. */
export function uuid4(): string {
  const b = new Uint8Array(16)
  try {
    const g = globalThis as unknown as {
      crypto?: { getRandomValues?: (arr: Uint8Array) => Uint8Array }
    }
    if (g.crypto && typeof g.crypto.getRandomValues === 'function') g.crypto.getRandomValues(b)
    else throw new Error('no crypto')
  } catch {
    for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256)
  }
  b[6] = (b[6] & 0x0f) | 0x40
  b[8] = (b[8] & 0x3f) | 0x80
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
  return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20)
}

export function u32ToF32(u: number): number {
  const b = new ArrayBuffer(4)
  new DataView(b).setUint32(0, u >>> 0, true)
  return new DataView(b).getFloat32(0, true)
}

export function findBytes(hay: Uint8Array, needle: Uint8Array, from?: number): number {
  const n = needle.length
  const start = from || 0
  outer: for (let i = start; i + n <= hay.length; i++) {
    for (let j = 0; j < n; j++) if (hay[i + j] !== needle[j]) continue outer
    return i
  }
  return -1
}

export const BV41 = new Uint8Array([0x62, 0x76, 0x34, 0x31]) // 'bv41'

/* ---------- CRC-32 (IEEE, init 0xffffffff, xor-out) ---------- */

const CRC32_TBL = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) c = CRC32_TBL[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/* Lokaler stripHtml-Fallback (app.js definiert global eins mit DOM; hier
   werden Tags per Regex entfernt – DOM-frei und für Node-Tests geeignet). */
export function stripHtml(h: unknown): string {
  const s = String(h == null ? '' : h)
  return s.replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?(p|div|h[1-6]|li|ul|ol|tr)[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
}

/* ---------- Protobuf Wire ---------- */

export function readVarint(d: Uint8Array, pos: number): [number, number] {
  let v = 0
  let s = 0
  for (let k = 0; k < 10; k++) {
    if (pos >= d.length) throw new Error('varint abgeschnitten')
    const b = d[pos++]
    v += (b & 0x7f) * Math.pow(2, s)
    s += 7
    if (!(b & 0x80)) return [v, pos]
  }
  throw new Error('varint zu lang')
}

/** Field: {n, wt, v} – v: number (varint/fixed als uint) oder Uint8Array. */
export function decodeMessage(d: Uint8Array): GnMessage {
  const fields: GnField[] = []
  let pos = 0
  while (pos < d.length) {
    const start = pos
    let key: number
    ;[key, pos] = readVarint(d, pos)
    const n = Math.floor(key / 8)
    const wt = key % 8
    if (n === 0) throw new Error('field 0 ungültig')
    let v: number | Uint8Array
    if (wt === 0) {
      ;[v, pos] = readVarint(d, pos)
    } else if (wt === 1) {
      if (pos + 8 > d.length) throw new Error('fixed64 abgeschnitten')
      v = 0
      for (let i = 0; i < 8; i++) v += d[pos + i] * Math.pow(2, 8 * i)
      pos += 8
    } else if (wt === 5) {
      if (pos + 4 > d.length) throw new Error('fixed32 abgeschnitten')
      v = (d[pos] + d[pos + 1] * 256 + d[pos + 2] * 65536 + d[pos + 3] * 16777216) >>> 0
      pos += 4
    } else if (wt === 2) {
      let len: number
      ;[len, pos] = readVarint(d, pos)
      if (pos + len > d.length) throw new Error('len-delim abgeschnitten')
      v = d.subarray(pos, pos + len)
      pos += len
    } else throw new Error('wire-type ' + wt)
    fields.push({ n, wt, v, start })
  }
  return { fields }
}

export function tryDecode(d: Uint8Array | null | undefined): GnMessage | null {
  if (!d || !d.length) return null
  try { return decodeMessage(d) } catch { return null }
}

export function decodeDelimited(d: Uint8Array): GnMessage[] {
  const out: GnMessage[] = []
  let pos = 0
  while (pos < d.length) {
    let len: number
    ;[len, pos] = readVarint(d, pos)
    if (pos + len > d.length) throw new Error('delimited record abgeschnitten')
    out.push(decodeMessage(d.subarray(pos, pos + len)))
    pos += len
  }
  return out
}

export function byNumber(msg: GnMessage, n: number): GnField[] {
  return msg.fields.filter((f) => f.n === n)
}

export function fixedFloat(f: GnField | null | undefined): number | null {
  if (!f) return null
  if (f.wt === 5) return u32ToF32(f.v as number)
  return null
}

/* ---------- Apple LZ4 (bv41 / bv4- / bv4$) ---------- */

export function lz4Block(src: Uint8Array, expected: number, dict: Uint8Array): Uint8Array {
  const out: number[] = []
  let pos = 0
  const get = (i: number): number => i < 0 ? dict[dict.length + i] : out[i]
  const histLen = (): number => dict.length + out.length
  while (pos < src.length) {
    const token = src[pos++]
    let lit = token >> 4
    if (lit === 15) {
      for (;;) {
        if (pos >= src.length) throw new Error('lz4 lit')
        const e = src[pos++]
        lit += e
        if (e !== 255) break
      }
    }
    if (pos + lit > src.length) throw new Error('lz4 lit bytes')
    for (let i = 0; i < lit; i++) out.push(src[pos++])
    if (pos === src.length) break
    if (pos + 2 > src.length) throw new Error('lz4 offset')
    const off = src[pos] + src[pos + 1] * 256
    pos += 2
    if (off === 0 || off > histLen()) throw new Error('lz4 offset range')
    let ml = token & 15
    if (ml === 15) {
      for (;;) {
        if (pos >= src.length) throw new Error('lz4 ml')
        const e = src[pos++]
        ml += e
        if (e !== 255) break
      }
    }
    ml += 4
    for (let i = 0; i < ml; i++) out.push(get(out.length - off))
  }
  if (out.length !== expected) throw new Error('lz4 size')
  return Uint8Array.from(out)
}

export function decodeAppleLz4(data: Uint8Array): { bytes: Uint8Array; consumed: number } {
  const out: number[] = []
  let pos = 0
  const dv = new DataView(data.buffer, data.byteOffset, data.length)
  for (;;) {
    if (pos + 4 > data.length) throw new Error('lz4 endmarker')
    const magic = String.fromCharCode(data[pos], data[pos + 1], data[pos + 2], data[pos + 3])
    pos += 4
    if (magic === 'bv4$') return { bytes: Uint8Array.from(out), consumed: pos }
    if (magic !== 'bv41' && magic !== 'bv4-') throw new Error('lz4 magic ' + magic)
    if (pos + 8 > data.length) throw new Error('lz4 header')
    const usize = dv.getUint32(pos, true)
    const ssize = dv.getUint32(pos + 4, true)
    pos += 8
    if (pos + ssize > data.length) throw new Error('lz4 block')
    const block = data.subarray(pos, pos + ssize)
    pos += ssize
    if (magic === 'bv4-') {
      if (block.length !== usize) throw new Error('lz4 stored size')
      for (const b of block) out.push(b)
    } else {
      const dec = lz4Block(block, usize, Uint8Array.from(out))
      for (const b of dec) out.push(b)
    }
  }
}

/* ---------- TPL ---------- */

export function parseTplFormat(fmt: string): TplNode[] {
  let pos = 0
  function group(term: string | null): TplNode[] {
    const nodes: TplNode[] = []
    while (pos < fmt.length) {
      const t = fmt[pos++]
      if (t === ')') {
        if (!term) throw new Error('tpl ) unerwartet')
        return nodes
      }
      if (t === 'A' || t === 'S') {
        if (fmt[pos] !== '(') throw new Error('tpl gruppe')
        pos++
        nodes.push([t, group(')')])
      } else if ('jviuIUcsfB'.includes(t)) nodes.push(t)
      else throw new Error('tpl token ' + t)
    }
    if (term) throw new Error('tpl gruppe offen')
    return nodes
  }
  return group(null)
}

export function decodeTpl(data: Uint8Array): Tpl {
  if (data.length < 9 || data[0] !== 0x74 || data[1] !== 0x70 || data[2] !== 0x6c) throw new Error('kein tpl')
  const dv = new DataView(data.buffer, data.byteOffset, data.length)
  const flags = data[3]
  if (flags & 1) throw new Error('tpl big-endian')
  const size = dv.getUint32(4, true)
  if (size !== data.length) throw new Error('tpl size')
  let end = 8
  while (end < data.length && data[end] !== 0) end++
  if (end >= data.length) throw new Error('tpl format offen')
  const fmt = String.fromCharCode(...Array.from(data.subarray(8, end)))
  const nodes = parseTplFormat(fmt)
  let pos = end + 1
  const take = (n: number): number => {
    if (pos + n > data.length) throw new Error('tpl kurz')
    const s = pos
    pos += n
    return s
  }
  const U32 = (): number => dv.getUint32(take(4), true)

  function val(node: TplNode): TplValue {
    if (Array.isArray(node)) {
      const [kind, kids] = node
      if (kind === 'S') return kids.map(val)
      const count = U32()
      if (kids.length === 1) {
        const a: TplValue[] = []
        for (let i = 0; i < count; i++) a.push(val(kids[0]))
        return a
      }
      const a: TplValue[] = []
      for (let i = 0; i < count; i++) a.push(kids.map(val))
      return a
    }
    if (node === 's') {
      const n = U32()
      const b = data.subarray(take(Math.max(n - 1, 0)), pos)
      return bytesToStr(b)
    }
    if (node === 'B') {
      const n = U32()
      const b = data.subarray(take(n), pos)
      return b
    }
    const sizes: Record<string, number> = { c: 1, j: 2, v: 2, i: 4, u: 4, I: 8, U: 8, f: 8 }
    const o = take(sizes[node])
    if (node === 'c') return dv.getInt8(o)
    if (node === 'j') return dv.getInt16(o, true)
    if (node === 'v') return dv.getUint16(o, true)
    if (node === 'i') return dv.getInt32(o, true)
    if (node === 'u') return dv.getUint32(o, true)
    if (node === 'I') {
      const lo = dv.getUint32(o, true)
      const hi = dv.getInt32(o + 4, true)
      return hi * 4294967296 + lo
    }
    if (node === 'U') {
      const lo = dv.getUint32(o, true)
      const hi = dv.getUint32(o + 4, true)
      return hi * 4294967296 + lo
    }
    return dv.getFloat64(o, true) // f
  }

  const values = nodes.map(val)
  if (pos !== data.length) throw new Error('tpl restbytes')
  return { format: fmt, values }
}

/* ---------- Stroke-Punkte (Port von extract_points_from_tpl) ---------- */

export function validCoord(v: number): boolean {
  return v >= -5000 && v <= 5000 && !(Math.abs(v) > 0 && Math.abs(v) < 1e-6)
}

export function validPress(p: number): boolean {
  return p >= 0.001 && p <= 100
}

export function jitterRatio(pts: GnPoint[]): number {
  if (pts.length < 3) return 0
  let rev = 0
  let seg = 0
  let pdx = pts[1].x - pts[0].x
  let pdy = pts[1].y - pts[0].y
  for (let i = 1; i < pts.length - 1; i++) {
    const dx = pts[i + 1].x - pts[i].x
    const dy = pts[i + 1].y - pts[i].y
    const pl = Math.hypot(pdx, pdy)
    const cl = Math.hypot(dx, dy)
    if (pl > 1e-6 && cl > 1e-6) {
      seg++
      if ((pdx * dx + pdy * dy) / (pl * cl) < -0.3) rev++
    }
    pdx = dx
    pdy = dy
  }
  return seg ? rev / seg : 0
}

export function floatBits(u: number): number {
  return u32ToF32(u)
}

export function extractPoints(tpl: Tpl): { groups: GnPoint[][]; width: number } {
  const fmt = tpl.format
  const V = tpl.values
  const groups: GnPoint[][] = []
  let defaultWidth = 1.0
  const widthFromList = fmt.includes('A(S(')
  for (const v of V) {
    if (typeof v === 'number') {
      const w = u32ToF32(v)
      if (w >= 0.05 && w <= 100) { defaultWidth = w; break }
    } else if (widthFromList && Array.isArray(v) && v.length > 1 && typeof v[1] === 'number') {
      const w = u32ToF32(v[1])
      if (w >= 0.05 && w <= 100) { defaultWidth = w; break }
    }
  }
  const R = defaultWidth / 2

  // 0. radierte/segmentierte Strokes: values[4] flache 6-Tupel
  const isErased = V.length > 9 && Array.isArray(V[9]) && V[9].length > 0
  if (isErased && V.length > 4 && Array.isArray(V[4]) && V[4].length >= 6) {
    const v4 = V[4] as TplValue[]
    if (typeof v4[0] === 'number' && v4.length % 6 === 0 && !fmt.includes('A(S(')) {
      const fl = (v4 as number[]).map(floatBits)
      if (fl.length >= 4 && fl.slice(0, 4).every((x) => validCoord(x) && Math.abs(x) >= 10)) {
        const segs: number[][] = []
        for (let i = 0; i + 6 <= fl.length; i += 6) segs.push(fl.slice(i, i + 6))
        const rs = segs.map((s) => s[4]).filter((r) => r > 1).sort((a, b) => a - b)
        const nom = rs.length ? rs[Math.floor(rs.length / 2)] : 8.87
        const mx = nom * 1.1
        const cs = segs.map((s) => [s[0], s[1], s[2], s[3], Math.min(mx, s[4]), Math.min(mx, s[5])])
        const subs: number[][][] = []
        let cur = [cs[0]]
        for (let i = 0; i < cs.length - 1; i++) {
          const a = cs[i]
          const b = cs[i + 1]
          const sl = Math.hypot(a[2] - a[0], a[3] - a[1])
          const gap = Math.hypot(b[0] - a[2], b[1] - a[3])
          const ratio = gap / Math.max(1e-3, sl)
          if (gap > 30 || (gap > 18 && ratio > 2.2) || (gap > 12 && ratio > 3.5)) { subs.push(cur); cur = [b] }
          else cur.push(b)
        }
        subs.push(cur)
        const out: GnPoint[][] = []
        for (const s of subs) {
          const raw: number[][] = [[s[0][0], s[0][1], s[0][4]]]
          for (const q of s) raw.push([q[2], q[3], q[5]])
          const clean = [raw[0]]
          for (let i = 1; i < raw.length; i++) {
            if (Math.hypot(raw[i][0] - clean[clean.length - 1][0], raw[i][1] - clean[clean.length - 1][1]) >= 1.2) clean.push(raw[i])
          }
          if (clean.length >= 2) out.push(clean.map((p) => ({ x: p[0], y: p[1], p: p[2] })))
        }
        if (out.length) return { groups: out, width: defaultWidth }
      }
    }
  }

  // 1. Schema 1: ...A(S(uuuu))... (4-Tupel)
  if (fmt.includes('A(S(uuuu))') && !fmt.includes('A(S(uuuuuuuuuuu')) {
    if (V.length > 4 && Array.isArray(V[4]) && V[4].length > 0) {
      const vis = (V.length > 2 && Array.isArray(V[2])) ? V[2] as TplValue[] : []
      const visOk = Array.isArray(vis) && vis.every((x) => x === 0 || x === 1)
      let g: GnPoint[] = []
      let seg = 0
      if (V.length > 3 && Array.isArray(V[3])) {
        for (const pr of V[3] as TplValue[]) {
          if (Array.isArray(pr) && pr.length >= 2) {
            const x0 = floatBits(pr[0] as number)
            const y0 = floatBits(pr[1] as number)
            if (validCoord(x0) && validCoord(y0) && (!g.length || Math.hypot(x0 - g[g.length - 1].x, y0 - g[g.length - 1].y) >= 1e-3)) {
              g.push({ x: x0, y: y0, p: R })
            }
          }
        }
      }
      for (const q of V[4] as TplValue[]) {
        seg++
        if (!(Array.isArray(q) && q.length >= 4)) continue
        if (visOk && seg < vis.length && vis[seg] === 0 && g.length) { groups.push(g); g = [] }
        const x1 = floatBits(q[0] as number)
        const y1 = floatBits(q[1] as number)
        const x2 = floatBits(q[2] as number)
        const y2 = floatBits(q[3] as number)
        if (validCoord(x1) && validCoord(y1) && (!g.length || Math.hypot(x1 - g[g.length - 1].x, y1 - g[g.length - 1].y) >= 1e-3)) {
          g.push({ x: x1, y: y1, p: R })
        }
        if (validCoord(x2) && validCoord(y2) && (!g.length || Math.hypot(x2 - g[g.length - 1].x, y2 - g[g.length - 1].y) >= 1e-3)) {
          g.push({ x: x2, y: y2, p: R })
        }
      }
      if (g.length) groups.push(g)
      const vg = groups.filter((x) => x.length >= 2)
      if (vg.length) return { groups: vg, width: defaultWidth }
    }
    if (V.length > 3 && Array.isArray(V[3]) && V[3].length > 0) {
      const g: GnPoint[] = []
      for (const pr of V[3] as TplValue[]) {
        if (Array.isArray(pr) && pr.length >= 2) {
          const x = floatBits(pr[0] as number)
          const y = floatBits(pr[1] as number)
          if (validCoord(x) && validCoord(y) && (!g.length || Math.hypot(x - g[g.length - 1].x, y - g[g.length - 1].y) >= 1e-3)) {
            g.push({ x, y, p: R })
          }
        }
      }
      // >=1: Einzelpunkt-Strokes (Dots) überleben.
      if (g.length >= 1) return { groups: [g], width: defaultWidth }
    }
  }

  // 2. Schema 2: ...A(S(uuuuuuuuuuu... (11-Tupel)
  if (fmt.includes('A(S(uuuuuuuuuuu')) {
    if (V.length > 4 && Array.isArray(V[4]) && V[4].length > 0) {
      const g: GnPoint[] = []
      if (V.length > 3 && Array.isArray(V[3]) && V[3].length > 0) {
        for (const p5 of V[3] as TplValue[]) {
          if (Array.isArray(p5) && p5.length >= 5) {
            const x0 = floatBits(p5[0] as number)
            const y0 = floatBits(p5[1] as number)
            let p0 = floatBits(p5[4] as number)
            if (!validPress(p0)) p0 = R
            if (validCoord(x0) && validCoord(y0) && (!g.length || Math.hypot(x0 - g[g.length - 1].x, y0 - g[g.length - 1].y) >= 1e-3)) {
              g.push({ x: x0, y: y0, p: p0 })
            }
          }
        }
      }
      for (const p11 of V[4] as TplValue[]) {
        if (Array.isArray(p11) && p11.length >= 11) {
          const x1 = floatBits(p11[1] as number)
          const y1 = floatBits(p11[2] as number)
          const x2 = floatBits(p11[6] as number)
          const y2 = floatBits(p11[7] as number)
          let p1 = floatBits(p11[5] as number)
          if (!validPress(p1)) p1 = R
          let p2 = floatBits(p11[10] as number)
          if (!validPress(p2)) p2 = R
          if (validCoord(x1) && validCoord(y1) && (!g.length || Math.hypot(x1 - g[g.length - 1].x, y1 - g[g.length - 1].y) >= 1e-3)) {
            g.push({ x: x1, y: y1, p: p1 })
          }
          if (validCoord(x2) && validCoord(y2) && (!g.length || Math.hypot(x2 - g[g.length - 1].x, y2 - g[g.length - 1].y) >= 1e-3)) {
            g.push({ x: x2, y: y2, p: p2 })
          }
        }
      }
      if (g.length >= 2) return { groups: [g], width: defaultWidth }
    }
  }

  // 3. Kandidaten: flache Arrays (3er / 5er / 2er)
  const cands: Array<{ hp: number; n: number; idx: number; ps: GnPoint[] }> = []
  const flat = (v: TplValue): v is number[] => Array.isArray(v) && v.length > 0 && typeof v[0] === 'number'
  V.forEach((v, idx) => {
    if (idx > 5 || !flat(v)) return
    if (v.length >= 3 && v.length % 3 === 0) {
      const ps: GnPoint[] = []
      let ok = true
      for (let k = 0; k < v.length; k += 3) {
        const x = floatBits(v[k])
        const y = floatBits(v[k + 1])
        const p = floatBits(v[k + 2])
        if (!(validCoord(x) && validCoord(y) && validPress(p))) { ok = false; break }
        if (!ps.length || Math.hypot(x - ps[ps.length - 1].x, y - ps[ps.length - 1].y) >= 1e-3) ps.push({ x, y, p })
      }
      if (ok && ps.length) cands.push({ hp: 1, n: ps.length, idx, ps })
    }
    if (v.length >= 5 && v.length % 5 === 0) {
      const ps: GnPoint[] = []
      let ok = true
      for (let k = 0; k < v.length; k += 5) {
        const x = floatBits(v[k])
        const y = floatBits(v[k + 1])
        const p = floatBits(v[k + 2])
        if (!(validCoord(x) && validCoord(y) && validPress(p))) { ok = false; break }
        if (!ps.length || Math.hypot(x - ps[ps.length - 1].x, y - ps[ps.length - 1].y) >= 1e-3) ps.push({ x, y, p })
      }
      if (ok && ps.length) cands.push({ hp: 1, n: ps.length, idx, ps })
    }
    if (v.length >= 2 && v.length % 2 === 0) {
      const ps: GnPoint[] = []
      let ok = true
      for (let k = 0; k < v.length; k += 2) {
        const x = floatBits(v[k])
        const y = floatBits(v[k + 1])
        if (!(validCoord(x) && validCoord(y))) { ok = false; break }
        if (!ps.length || Math.hypot(x - ps[ps.length - 1].x, y - ps[ps.length - 1].y) >= 1e-3) ps.push({ x, y, p: R })
      }
      if (ok && ps.length) cands.push({ hp: 0, n: ps.length, idx, ps })
    }
  })
  if (cands.length) {
    const multi = cands.filter((c) => c.n >= 2)
    const pool = multi.length ? multi : cands
    const plaus = pool.filter((c) => jitterRatio(c.ps) <= 0.35)
    const tgt = plaus.length ? plaus : pool
    tgt.sort((a, b) => (b.hp - a.hp) || (b.n - a.n) || (jitterRatio(a.ps) - jitterRatio(b.ps)) || (a.idx - b.idx))
    let best = tgt[0].ps
    const normal = best.filter((p) => !(p.x < 10 && p.y < 10))
    if (normal.length >= 1) best = normal
    groups.push(best)
    return { groups, width: defaultWidth }
  }
  return { groups, width: defaultWidth }
}

export function splitChains(pts: GnPoint[], th?: number | null): GnPoint[][] {
  if (!pts.length) return []
  if (pts.length < 2) return [pts]
  const threshold = th == null ? 300 : th
  const out: GnPoint[][] = []
  let cur = [pts[0]]
  for (let i = 1; i < pts.length; i++) {
    if (Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y) > threshold) { out.push(cur); cur = [pts[i]] }
    else cur.push(pts[i])
  }
  out.push(cur)
  return out
}

/* ---------- Trailer: Farbe + Lasso-Offset ---------- */

export function trailerColor(t?: Uint8Array): [string, number] {
  if (!t || !t.length) return ['#000000', 1]
  try {
    const msg = decodeMessage(t)
    for (const f of msg.fields) {
      if (f.n === 4 && f.v instanceof Uint8Array) {
        const cm = decodeMessage(f.v)
        const g = (n: number): number | null => {
          const a = byNumber(cm, n)
          return a.length ? fixedFloat(a[0]) : null
        }
        const r = g(1) || 0
        const gg = g(2) || 0
        const b = g(3) || 0
        const al = byNumber(cm, 4)
        const alpha = al.length && fixedFloat(al[0]) != null ? fixedFloat(al[0]) as number : 1
        const hx = (v: number): string => Math.min(255, Math.max(0, Math.round(v * 255))).toString(16).padStart(2, '0')
        return ['#' + hx(r) + hx(gg) + hx(b), alpha]
      }
    }
  } catch { /* ignore */ }
  return ['#000000', 1]
}

export function trailerOffset(t?: Uint8Array): [number, number] {
  if (!t || !t.length) return [0, 0]
  try {
    const msg = decodeMessage(t)
    for (const f of msg.fields) {
      if (f.n === 6 && f.v instanceof Uint8Array && f.v.length) {
        const om = decodeMessage(f.v)
        const dx = byNumber(om, 1)
        const dy = byNumber(om, 2)
        return [
          (dx.length ? fixedFloat(dx[0]) : 0) || 0,
          (dy.length ? fixedFloat(dy[0]) : 0) || 0,
        ]
      }
    }
  } catch { /* ignore */ }
  return [0, 0]
}

export function parseStrokeField(uuid: string, fieldData: Uint8Array): GnStroke[] {
  const pos = findBytes(fieldData, BV41, 0)
  if (pos < 0) return []
  let lz: { bytes: Uint8Array; consumed: number }
  try { lz = decodeAppleLz4(fieldData.subarray(pos)) } catch { return [] }
  if (lz.bytes[0] !== 0x74 || lz.bytes[1] !== 0x70 || lz.bytes[2] !== 0x6c) return []
  let tpl: Tpl
  try { tpl = decodeTpl(lz.bytes) } catch { return [] }
  const { groups, width } = extractPoints(tpl)
  if (!groups.length) return []
  const trailer = fieldData.subarray(pos + lz.consumed)
  const [color, alpha] = trailerColor(trailer)
  const [dx, dy] = trailerOffset(trailer)
  if (dx || dy) groups.forEach((g) => g.forEach((p) => { p.x += dx; p.y += dy }))
  const hl = alpha < 0.95
  const out: GnStroke[] = []
  for (const g of groups) {
    for (const ch of splitChains(g, 300)) {
      if (ch.length) {
        out.push({ uuid, points: ch, color, alpha, width, highlighter: hl, dot: ch.length === 1, format: tpl.format })
      }
    }
  }
  return out
}

/* ---------- Bild-Elemente (Port von parse_image_elements) ---------- */

export function parseImageElements(records: GnMessage[]): GnImageElement[] {
  const imgs: GnImageElement[] = []
  records.forEach((rec, i) => {
    let att: string | null = null
    for (const fn of [7, 4]) {
      const fs = byNumber(rec, fn)
      if (fs.length && fs[0].v instanceof Uint8Array) {
        const s = bytesToStr(fs[0].v)
        if (looksLikeUuid(s)) { att = s; break }
      }
    }
    if (!att) return
    const f3 = byNumber(rec, 3)
    if (f3.length && !(f3[0].v instanceof Uint8Array) && f3[0].v === 1) return // Tombstone
    let recUuid = ''
    const f1 = byNumber(rec, 1)
    if (f1.length && f1[0].v instanceof Uint8Array) {
      const s = bytesToStr(f1[0].v)
      if (looksLikeUuid(s)) recUuid = s
    }
    let ox = 0
    let oy = 0
    let ow = 0
    let oh = 0
    let rot = 0
    let cx = 0
    let cy = 0
    let cw = 0
    let ch = 0
    let crop = false
    let found = false
    const candRecs = [rec].concat(i + 1 < records.length ? [records[i + 1]] : [])
    outer: for (const cand of candRecs) {
      for (const f of cand.fields) {
        if (!(f.v instanceof Uint8Array)) continue
        const msg = tryDecode(f.v)
        if (!msg) continue
        const m2 = byNumber(msg, 2)
        const m3 = byNumber(msg, 3)
        if (m2.length && m2[0].v instanceof Uint8Array) {
          const mm = tryDecode(m2[0].v)
          if (mm) {
            const a1 = byNumber(mm, 1)
            const a2 = byNumber(mm, 2)
            // orig box: m2.f1 = xy-Msg, m2.f2 = wh-Msg
            if (a1.length && a1[0].v instanceof Uint8Array) {
              const mx = tryDecode(a1[0].v)
              if (mx) {
                const X = byNumber(mx, 1)
                const Y = byNumber(mx, 2)
                if (X.length && Y.length) { ox = fixedFloat(X[0]) || 0; oy = fixedFloat(Y[0]) || 0 }
              }
            }
            if (a2.length && a2[0].v instanceof Uint8Array) {
              const mw = tryDecode(a2[0].v)
              if (mw) {
                const W = byNumber(mw, 1)
                const H = byNumber(mw, 2)
                if (W.length && H.length) { ow = fixedFloat(W[0]) || 0; oh = fixedFloat(H[0]) || 0; found = true }
              }
            }
          }
        }
        if (m3.length && m3[0].v instanceof Uint8Array) {
          const m = tryDecode(m3[0].v)
          if (m) {
            const c1 = byNumber(m, 1)
            const c2 = byNumber(m, 2)
            const c3 = byNumber(m, 3)
            if (c1.length && c1[0].v instanceof Uint8Array) {
              const mc = tryDecode(c1[0].v)
              if (mc) {
                const X = byNumber(mc, 1)
                const Y = byNumber(mc, 2)
                if (X.length && Y.length) { cx = fixedFloat(X[0]) || 0; cy = fixedFloat(Y[0]) || 0 }
              }
            }
            if (c2.length && c2[0].v instanceof Uint8Array) {
              const mc = tryDecode(c2[0].v)
              if (mc) {
                const W = byNumber(mc, 1)
                const H = byNumber(mc, 2)
                if (W.length && H.length) { cw = fixedFloat(W[0]) || 0; ch = fixedFloat(H[0]) || 0; crop = true }
              }
            }
            if (c3.length && fixedFloat(c3[0]) != null) rot = fixedFloat(c3[0]) as number
          }
        }
        if (found) break outer
      }
    }
    let fx: number
    let fy: number
    let fw: number
    let fh: number
    if (crop && cw > 0 && ch > 0) {
      fw = cw
      fh = ch
      fx = cx > 0 ? cx - cw / 2 : ox
      fy = cy > 0 ? cy - ch / 2 : oy
    } else {
      fx = ox
      fy = oy
      fw = ow
      fh = oh
    }
    if (fw > 0 && fh > 0) imgs.push({ uuid: recUuid || att, attachment: att, x: fx, y: fy, w: fw, h: fh, rot })
  })
  return imgs
}

/* ---------- Shapes (Port von shape.py) ---------- */

export function shapeFixedOf(msg: GnMessage, n: number): number | null {
  const a = byNumber(msg, n)
  return a.length ? fixedFloat(a[0]) : null
}

export function shapeExtractPoint(msg: GnMessage): [number, number] | null {
  const fs = msg.fields.slice().sort((a, b) => a.n - b.n)
  const vals: number[] = []
  for (const f of fs) {
    const v = fixedFloat(f)
    if (v != null) vals.push(v)
  }
  return vals.length >= 2 ? [vals[0], vals[1]] : null
}

export function shapeGetPoint(msg: GnMessage): [number, number] | null {
  let pt = shapeExtractPoint(msg)
  if (pt) return pt
  const fs = msg.fields.slice().sort((a, b) => a.n - b.n)
  for (const f of fs) {
    if (!(f.v instanceof Uint8Array)) continue
    const sub = tryDecode(f.v)
    if (sub) {
      pt = shapeExtractPoint(sub)
      if (pt) return pt
    }
  }
  return null
}

export function parseCurves(container: GnMessage): Array<[number, number]> {
  const dict: Record<number, [number, number]> = {}
  for (const f of container.fields) {
    if (!(f.v instanceof Uint8Array)) continue
    const sub = tryDecode(f.v)
    if (sub) {
      const pt = shapeGetPoint(sub)
      if (pt) dict[f.n] = pt
    }
  }
  const bez = (p0: [number, number], c1: [number, number], c2: [number, number] | null, pe: [number, number], cubic: boolean): Array<[number, number]> => {
    const r: Array<[number, number]> = []
    for (let j = 1; j < 30; j++) {
      const t = j / 30
      const u = 1 - t
      if (!cubic) {
        r.push([
          u * u * p0[0] + 2 * u * t * c1[0] + t * t * pe[0],
          u * u * p0[1] + 2 * u * t * c1[1] + t * t * pe[1],
        ])
      } else {
        r.push([
          u * u * u * p0[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2![0] + t * t * t * pe[0],
          u * u * u * p0[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2![1] + t * t * t * pe[1],
        ])
      }
    }
    return r
  }
  if (dict[1] && dict[2] && (dict[3] || dict[4])) {
    const pts: Array<[number, number]> = [dict[1]]
    const p0 = dict[1]
    if (dict[3] && !dict[4]) bez(p0, dict[2], null, dict[3], false).forEach((p) => pts.push(p))
    else if (dict[3] && dict[4]) bez(p0, dict[2], dict[3], dict[4], true).forEach((p) => pts.push(p))
    else pts.push(dict[2])
    return pts
  }
  const cmds: Array<[number, [number, number]]> = []
  for (const f of container.fields) {
    if (!(f.v instanceof Uint8Array)) continue
    const item = tryDecode(f.v)
    if (!item) continue
    let cmd = f.n
    if (item.fields.length && [1, 2, 3, 4, 5].includes(item.fields[0].n)) cmd = item.fields[0].n
    const pt = shapeGetPoint(item)
    if (pt) cmds.push([cmd, pt])
  }
  const pts: Array<[number, number]> = []
  let i = 0
  while (i < cmds.length) {
    const cmd = cmds[i][0]
    const pt = cmds[i][1]
    if (cmd === 3 && i + 1 < cmds.length) {
      const p0 = pts.length ? pts[pts.length - 1] : pt
      bez(p0, pt, null, cmds[i + 1][1], false).forEach((p) => pts.push(p))
      i += 2
      continue
    }
    if (cmd === 4 && i + 2 < cmds.length) {
      const p0 = pts.length ? pts[pts.length - 1] : pt
      bez(p0, pt, cmds[i + 1][1], cmds[i + 2][1], true).forEach((p) => pts.push(p))
      i += 3
      continue
    }
    pts.push(pt)
    i++
  }
  return pts
}

export function shapeUuid(msg: GnMessage): string | null {
  const a = byNumber(msg, 1)
  if (a.length && a[0].v instanceof Uint8Array) {
    const s = bytesToStr(a[0].v)
    if (looksLikeUuid(s)) return s
  }
  return null
}

export function shapeRgb(m: GnMessage): { color: string; alpha: number } {
  const g = (n: number): number | null => {
    const a = byNumber(m, n)
    return a.length ? fixedFloat(a[0]) : null
  }
  const hx = (v: number): string => Math.min(255, Math.max(0, Math.round((v || 0) * 255))).toString(16).padStart(2, '0')
  const r = g(1)
  const gg = g(2)
  const b = g(3)
  const a = g(4)
  return { color: '#' + hx(r as number) + hx(gg as number) + hx(b as number), alpha: a == null ? 1 : a }
}

export function shapeMoveOffset(msg: GnMessage): [number, number] {
  for (const fn of [14, 6]) {
    const f = byNumber(msg, fn)
    if (f.length && f[0].v instanceof Uint8Array && f[0].v.length) {
      try {
        const om = decodeMessage(f[0].v)
        const dx = shapeFixedOf(om, 1)
        const dy = shapeFixedOf(om, 2)
        if (dx != null || dy != null) return [dx || 0, dy || 0]
      } catch { /* ignore */ }
    }
  }
  return [0, 0]
}

export function type31Shape(msg: GnMessage): GnShape | null {
  const uuid = shapeUuid(msg)
  let pts: Array<[number, number]> = []
  const f21 = byNumber(msg, 21)
  if (f21.length && f21[0].v instanceof Uint8Array) {
    const m21 = tryDecode(f21[0].v)
    if (m21) pts = parseCurves(m21)
  }
  if (!pts.length) {
    const f20 = byNumber(msg, 20)
    if (f20.length && f20[0].v instanceof Uint8Array) {
      const m20 = tryDecode(f20[0].v)
      if (m20) {
        for (const sf of byNumber(m20, 2)) {
          if (!(sf.v instanceof Uint8Array)) continue
          const mp = tryDecode(sf.v)
          if (mp && byNumber(mp, 1).length && byNumber(mp, 2).length) {
            const fx = fixedFloat(byNumber(mp, 1)[0])
            const fy = fixedFloat(byNumber(mp, 2)[0])
            if (fx != null && fy != null) pts.push([fx, fy])
          }
        }
      }
    }
  }
  if (!pts.length) return null
  let width = 1
  let color = '#1e1b1b'
  let dash: number[] | null = null
  const f32 = byNumber(msg, 32)
  if (f32.length && f32[0].v instanceof Uint8Array) {
    const m32 = tryDecode(f32[0].v)
    if (m32) {
      if (byNumber(m32, 1).length) width = fixedFloat(byNumber(m32, 1)[0]) || 1
      const d2 = byNumber(m32, 2)
      if (d2.length && d2[0].v instanceof Uint8Array) {
        const m2 = tryDecode(d2[0].v)
        if (m2 && byNumber(m2, 2).length && byNumber(m2, 2)[0].v instanceof Uint8Array) {
          const md = tryDecode(byNumber(m2, 2)[0].v as Uint8Array)
          if (md) {
            const dv = md.fields.map((f) => fixedFloat(f)).filter((v): v is number => v != null)
            if (dv.length) dash = dv
          }
        }
      }
      const c3 = byNumber(m32, 3)
      if (c3.length && c3[0].v instanceof Uint8Array) {
        const mc = tryDecode(c3[0].v)
        if (mc && byNumber(mc, 1).length && byNumber(mc, 1)[0].v instanceof Uint8Array) {
          const mrgb = tryDecode(byNumber(mc, 1)[0].v as Uint8Array)
          if (mrgb) color = shapeRgb(mrgb).color
        }
      }
    }
  }
  const [dx, dy] = shapeMoveOffset(msg)
  if (dx || dy) pts = pts.map((p) => [p[0] + dx, p[1] + dy])
  return { uuid, points: pts, width, color, alpha: 1, fill: null, fillAlpha: 0, type: 'polyline', dash, closed: false }
}

export function type35Shape(msg: GnMessage): GnShape | null {
  const uuid = shapeUuid(msg)
  let px = 0
  let py = 0
  const f20 = byNumber(msg, 20)
  if (f20.length && f20[0].v instanceof Uint8Array) {
    const m20 = tryDecode(f20[0].v)
    if (m20 && byNumber(m20, 1).length && byNumber(m20, 1)[0].v instanceof Uint8Array) {
      const mp = tryDecode(byNumber(m20, 1)[0].v as Uint8Array)
      if (mp) { px = fixedFloat(byNumber(mp, 1)[0]) || 0; py = fixedFloat(byNumber(mp, 2)[0]) || 0 }
    }
  }
  let w = 0
  let h = 0
  const f21s = byNumber(msg, 21)
  if (f21s.length && f21s[0].v instanceof Uint8Array) {
    const m21 = tryDecode(f21s[0].v)
    if (m21 && byNumber(m21, 2).length && byNumber(m21, 2)[0].v instanceof Uint8Array) {
      const ms = tryDecode(byNumber(m21, 2)[0].v as Uint8Array)
      if (ms) { w = fixedFloat(byNumber(ms, 1)[0]) || 0; h = fixedFloat(byNumber(ms, 2)[0]) || 0 }
    }
  }
  if (!(w > 0 && h > 0)) return null
  let color = '#1e1b1b'
  let fillAlpha = 0
  const f30 = byNumber(msg, 30)
  if (f30.length && f30[0].v instanceof Uint8Array) {
    const m30 = tryDecode(f30[0].v)
    if (m30 && byNumber(m30, 1).length && byNumber(m30, 1)[0].v instanceof Uint8Array) {
      const mc = tryDecode(byNumber(m30, 1)[0].v as Uint8Array)
      if (mc && byNumber(mc, 1).length && byNumber(mc, 1)[0].v instanceof Uint8Array) {
        const mrgb = tryDecode(byNumber(mc, 1)[0].v as Uint8Array)
        if (mrgb) {
          const c = shapeRgb(mrgb)
          color = c.color
          fillAlpha = Math.max(0, Math.min(1, c.alpha))
        }
      }
    }
  }
  let width = 1
  let alpha = 1
  let dash: number[] | null = null
  const f31 = byNumber(msg, 31)
  if (f31.length && f31[0].v instanceof Uint8Array) {
    const m31 = tryDecode(f31[0].v)
    if (m31) {
      if (byNumber(m31, 1).length) width = fixedFloat(byNumber(m31, 1)[0]) || 1
      const d2 = byNumber(m31, 2)
      if (d2.length && d2[0].v instanceof Uint8Array) {
        const m2 = tryDecode(d2[0].v)
        if (m2 && byNumber(m2, 2).length && byNumber(m2, 2)[0].v instanceof Uint8Array) {
          const md = tryDecode(byNumber(m2, 2)[0].v as Uint8Array)
          if (md) {
            const dv = md.fields.map((f) => fixedFloat(f)).filter((v): v is number => v != null)
            if (dv.length) dash = dv
          }
        }
      }
      const c3 = byNumber(m31, 3)
      if (c3.length && c3[0].v instanceof Uint8Array) {
        const m3 = tryDecode(c3[0].v)
        if (m3 && byNumber(m3, 1).length && byNumber(m3, 1)[0].v instanceof Uint8Array) {
          const m1 = tryDecode(byNumber(m3, 1)[0].v as Uint8Array)
          if (m1 && byNumber(m1, 4).length) {
            const av = fixedFloat(byNumber(m1, 4)[0])
            if (av != null) alpha = Math.max(0, Math.min(1, av))
          }
        }
      }
    }
  }
  let type = 'rectangle'
  let norm: Array<[number, number]> = []
  const f22 = byNumber(msg, 22)
  if (f22.length && f22[0].v instanceof Uint8Array) {
    const m22 = tryDecode(f22[0].v)
    if (m22) {
      const g3 = byNumber(m22, 3)
      if (g3.length && g3[0].v instanceof Uint8Array) {
        const m3 = tryDecode(g3[0].v)
        if (m3 && byNumber(m3, 1).length && byNumber(m3, 1)[0].v instanceof Uint8Array) {
          const m1 = tryDecode(byNumber(m3, 1)[0].v as Uint8Array)
          if (m1) {
            for (const item of byNumber(m1, 1)) {
              if (!(item.v instanceof Uint8Array)) continue
              const mp = tryDecode(item.v)
              if (!mp) continue
              const fi = byNumber(mp, 1)
              if (fi.length && fi[0].v instanceof Uint8Array) {
                const mxy = tryDecode(fi[0].v)
                if (mxy && byNumber(mxy, 1).length && byNumber(mxy, 2).length) {
                  norm.push([fixedFloat(byNumber(mxy, 1)[0]) || 0, fixedFloat(byNumber(mxy, 2)[0]) || 0])
                }
              }
            }
          }
        }
        if (norm.length) type = 'polygon'
      } else if (byNumber(m22, 2).length) type = 'ellipse'
      else if (byNumber(m22, 1).length && byNumber(m22, 1)[0].v instanceof Uint8Array) {
        const m1 = tryDecode(byNumber(m22, 1)[0].v as Uint8Array)
        const rv = (m1 && byNumber(m1, 1).length) ? (fixedFloat(byNumber(m1, 1)[0]) || 0) : 0
        type = rv >= 50 ? 'capsule' : 'rectangle'
      }
    }
  }
  const cx = px + w / 2
  const cy = py + h / 2
  const rx = w / 2
  const ry = h / 2
  let pts: Array<[number, number]>
  if (type === 'ellipse') {
    pts = []
    for (let i = 0; i < 144; i++) {
      const t = 2 * Math.PI * i / 144
      pts.push([cx + rx * Math.cos(t), cy + ry * Math.sin(t)])
    }
    pts.push(pts[0].slice() as [number, number])
  } else if (type === 'polygon' && norm.length) {
    pts = norm.map((n) => [px + n[0] * w, py + n[1] * h])
    pts.push(pts[0].slice() as [number, number])
  } else {
    pts = [[px, py], [px + w, py], [px + w, py + h], [px, py + h], [px, py]]
    if (type !== 'capsule') type = 'rectangle'
  }
  const [dx, dy] = shapeMoveOffset(msg)
  if (dx || dy) pts = pts.map((p) => [p[0] + dx, p[1] + dy])
  const filled = fillAlpha > 0
  return { uuid, points: pts, width, color, alpha, fill: filled ? color : null, fillAlpha, type, dash, closed: true }
}

export function geometryFromField9(m: GnMessage): GnShape {
  const geom: GnShape = { uuid: null, points: [], type: 'polygon', cx: null, cy: null, rx: null, ry: null, rot: 0, width: 1, color: '#1e1b1b', alpha: 1, fill: null, fillAlpha: 0, dash: null, closed: false }
  const cont = byNumber(m, 1).concat(byNumber(m, 2))
  if (cont.length && cont[0].v instanceof Uint8Array) {
    const c = tryDecode(cont[0].v)
    if (c) {
      const pts = parseCurves(c)
      if (pts.length >= 2) { geom.points = pts; return geom }
    }
  }
  const f4 = byNumber(m, 4)
  if (f4.length && f4[0].v instanceof Uint8Array) {
    try {
      const sub = decodeMessage(f4[0].v)
      const c1 = byNumber(sub, 1)
      const c2 = byNumber(sub, 2)
      const c3 = byNumber(sub, 3)
      if (c1.length && c2.length && c1[0].v instanceof Uint8Array && c2[0].v instanceof Uint8Array) {
        const m1 = tryDecode(c1[0].v)
        const m2 = tryDecode(c2[0].v)
        const ce = m1 && shapeExtractPoint(m1)
        const ra = m2 && shapeExtractPoint(m2)
        if (ce && ra) {
          geom.cx = ce[0]
          geom.cy = ce[1]
          geom.rx = ra[0]
          geom.ry = ra[1]
          if (c3.length) geom.rot = fixedFloat(c3[0]) || 0
          geom.type = 'ellipse'
          const pts: Array<[number, number]> = []
          const N = 144
          const cr = Math.cos(geom.rot || 0)
          const sr = Math.sin(geom.rot || 0)
          for (let i = 0; i < N; i++) {
            const t = 2 * Math.PI * i / N
            const ct = Math.cos(t)
            const st = Math.sin(t)
            pts.push([
              (geom.cx || 0) + (geom.rx || 0) * ct * cr - (geom.ry || 0) * st * sr,
              (geom.cy || 0) + (geom.rx || 0) * ct * sr + (geom.ry || 0) * st * cr,
            ])
          }
          pts.push(pts[0].slice() as [number, number])
          geom.points = pts
          return geom
        }
      }
    } catch { /* ignore */ }
  }
  const f3 = byNumber(m, 3)
  if (f3.length && f3[0].v instanceof Uint8Array) {
    try {
      const sub = decodeMessage(f3[0].v)
      const c1 = byNumber(sub, 1)
      const c2 = byNumber(sub, 2)
      if (c1.length && c2.length && c1[0].v instanceof Uint8Array && c2[0].v instanceof Uint8Array) {
        const m1 = tryDecode(c1[0].v)
        const m2 = tryDecode(c2[0].v)
        const ce = m1 && shapeExtractPoint(m1)
        const sz = m2 && shapeExtractPoint(m2)
        if (ce && sz) {
          const cx = ce[0]
          const cy = ce[1]
          const w = sz[0]
          const h = sz[1]
          geom.type = 'rectangle'
          geom.cx = cx
          geom.cy = cy
          geom.rx = w / 2
          geom.ry = h / 2
          geom.points = [
            [cx - w / 2, cy - h / 2],
            [cx + w / 2, cy - h / 2],
            [cx + w / 2, cy + h / 2],
            [cx - w / 2, cy + h / 2],
            [cx - w / 2, cy - h / 2],
          ]
          return geom
        }
      }
    } catch { /* ignore */ }
  }
  return geom
}

export function parseShapeRecord(_ri: number, record: GnMessage, hasText: boolean): GnShape | null {
  const f22 = byNumber(record, 22)
  if (f22.length && f22[0].v instanceof Uint8Array) {
    const m22 = tryDecode(f22[0].v)
    if (m22 && byNumber(m22, 2).length && !(byNumber(m22, 2)[0].v instanceof Uint8Array) && byNumber(m22, 2)[0].v === 31) {
      const t = type31Shape(m22)
      if (t) return t
    }
  }
  const f21 = byNumber(record, 21)
  if (f21.length && f21[0].v instanceof Uint8Array && !hasText) {
    const m21 = tryDecode(f21[0].v)
    if (m21) {
      const t = type35Shape(m21)
      if (t) return t
    }
  }
  const f7 = byNumber(record, 7)
  if (!f7.length || !(f7[0].v instanceof Uint8Array)) return null
  const outer = tryDecode(f7[0].v)
  if (!outer) return null
  const o22 = byNumber(outer, 22)
  if (o22.length && o22[0].v instanceof Uint8Array) {
    const m22 = tryDecode(o22[0].v)
    if (m22 && byNumber(m22, 2).length && !(byNumber(m22, 2)[0].v instanceof Uint8Array) && byNumber(m22, 2)[0].v === 31) {
      const t = type31Shape(m22)
      if (t) return t
    }
  }
  const o21 = byNumber(outer, 21)
  if (o21.length && o21[0].v instanceof Uint8Array && !hasText) {
    const m21 = tryDecode(o21[0].v)
    if (m21) {
      const t = type35Shape(m21)
      if (t) return t
    }
  }
  const f9 = byNumber(outer, 9)
  if (!f9.length || !(f9[0].v instanceof Uint8Array)) return null
  const sm = tryDecode(f9[0].v)
  if (!sm) return null
  const geom = geometryFromField9(sm)
  if (geom.points.length < 2) return null
  let dx = 0
  let dy = 0
  const off = shapeMoveOffset(outer)
  if (off[0] || off[1]) { dx = off[0]; dy = off[1] }
  else { const off2 = shapeMoveOffset(record); dx = off2[0]; dy = off2[1] }
  let pts = geom.points
  if (dx || dy) pts = pts.map((p) => [p[0] + dx, p[1] + dy])
  let width = 1
  const wf = byNumber(sm, 15)
  if (wf.length) width = fixedFloat(wf[0]) || 1
  let color = '#1e1b1b'
  let alpha = 1
  const cf = byNumber(outer, 4)
  if (cf.length && cf[0].v instanceof Uint8Array) {
    try {
      const cm = decodeMessage(cf[0].v)
      const c = shapeRgb(cm)
      color = c.color
      alpha = c.alpha
    } catch { /* ignore */ }
  }
  let dash: number[] | null = null
  const d5 = byNumber(sm, 5)
  if (d5.length && d5[0].v instanceof Uint8Array) {
    const m5 = tryDecode(d5[0].v)
    const bvField = m5 ? byNumber(m5, 1)[0] : undefined
    if (bvField && bvField.v instanceof Uint8Array) {
      const bv: Uint8Array = bvField.v
      if (bv.length >= 8) {
        const dv = new DataView(bv.buffer, bv.byteOffset, bv.length)
        const vals: number[] = []
        for (let o = 0; o + 4 <= bv.length; o += 4) vals.push(dv.getFloat32(o, true))
        if (vals.some((v) => v > 0)) dash = vals
      }
    }
  }
  const closed = geom.type !== 'polygon' || Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) < 1e-6
  return { uuid: shapeUuid(outer), points: pts, width, color, alpha, fill: null, fillAlpha: 0, type: geom.type, dash, closed, cx: geom.cx, cy: geom.cy, rx: geom.rx, ry: geom.ry, rot: geom.rot }
}


/* ---------- Part 4: text runs, full document parse, mapping, GoodNotes export ---------- */

function parseTextRuns(decMsg: GnMessage, dflt: { font: string; size: number; color: string }): GnTextRun[] {
  const runs: GnTextRun[] = []
  for (const field of decMsg.fields) {
    if (!(field.v instanceof Uint8Array)) continue
    const item = tryDecode(field.v)
    if (!item) continue
    const t1 = byNumber(item, 1)
    if (!t1.length || !(t1[0]!.v instanceof Uint8Array)) continue
    const txt = bytesToStr(t1[0]!.v)
    if (!txt) continue
    const run: GnTextRun = { text: txt, bold: false, italic: false, underline: false, strike: false, list: null, align: 'left', font: dflt.font, size: dflt.size, color: dflt.color }
    const f2 = byNumber(item, 2)
    if (f2.length && f2[0]!.v instanceof Uint8Array) {
      const m2 = tryDecode(f2[0]!.v)
      if (m2) {
        const is1 = (n: number): boolean => { const a = byNumber(m2, n); return !!a.length && !(a[0]!.v instanceof Uint8Array) && a[0]!.v === 1 }
        if (is1(1)) run.strike = true
        if (is1(2)) run.underline = true
        if (is1(50)) run.italic = true
        const s30 = byNumber(m2, 30)
        if (s30.length && s30[0]!.v instanceof Uint8Array) run.font = bytesToStr(s30[0]!.v) || run.font
        const s40 = byNumber(m2, 40)
        if (s40.length && (fixedFloat(s40[0]!) ?? 0) > 0) run.size = fixedFloat(s40[0]!)!
        const s60 = byNumber(m2, 60)
        if ((s60.length && !(s60[0]!.v instanceof Uint8Array) && (s60[0]!.v as number) >= 18446744073709551000) || /bold/i.test(run.font)) run.bold = true
        const c3 = byNumber(m2, 3)
        if (c3.length && c3[0]!.v instanceof Uint8Array) {
          const cm = tryDecode(c3[0]!.v)
          if (cm) { const c = shapeRgb(cm); run.color = c.color }
        }
      }
    }
    const f3 = byNumber(item, 3)
    if (f3.length && f3[0]!.v instanceof Uint8Array) {
      const m3 = tryDecode(f3[0]!.v)
      if (m3) {
        const l3 = byNumber(m3, 3)
        if (l3.length && l3[0]!.v instanceof Uint8Array) {
          if ((l3[0]!.v as Uint8Array).length === 0) run.list = 'bullet'
          else {
            const mm = tryDecode(l3[0]!.v)
            if (mm && byNumber(mm, 1).length && !(byNumber(mm, 1)[0]!.v instanceof Uint8Array) && byNumber(mm, 1)[0]!.v === 1) run.list = 'numbered'
            else if (mm && !mm.fields.length) run.list = 'bullet'
          }
        }
        const al = byNumber(m3, 4)
        if (al.length && !(al[0]!.v instanceof Uint8Array)) {
          const c = Number(al[0]!.v)
          run.align = c === 2 ? 'center' : c === 3 ? 'right' : 'left'
        }
      }
    }
    runs.push(run)
  }
  return runs
}

function textBoxPos(msg: GnMessage): [number, number] {
  const f20 = byNumber(msg, 20)
  const f20v = f20[0]?.v
  if (f20v instanceof Uint8Array) {
    const m20 = tryDecode(f20v)
    const pf = m20 ? byNumber(m20, 1)[0]?.v : undefined
    if (m20 && byNumber(m20, 1).length && pf instanceof Uint8Array) {
      const mp = tryDecode(pf)
      if (mp && byNumber(mp, 1).length && byNumber(mp, 2).length) return [fixedFloat(byNumber(mp, 1)[0]) || 0, fixedFloat(byNumber(mp, 2)[0]) || 0]
    }
  }
  return [0, 0]
}

function textBoxBg(msg: GnMessage): GnTextBg | null {
  const f30v = byNumber(msg, 30)[0]?.v
  if (f30v instanceof Uint8Array) {
    const m30 = tryDecode(f30v)
    const a = m30 ? byNumber(m30, 1)[0]?.v : undefined
    if (m30 && a instanceof Uint8Array) {
      const mf = tryDecode(a)
      const b = mf ? byNumber(mf, 1)[0]?.v : undefined
      if (mf && b instanceof Uint8Array) { const bg = tryDecode(b); if (bg) { const c = shapeRgb(bg); if (c.alpha > 0) return { color: c.color, alpha: c.alpha } } }
    }
  }
  return null
}

export function parseTexts(records: GnMessage[]): { boxes: GnTextBox[]; byRecord: Set<number> } {
  const boxes: GnTextBox[] = []
  const byRecord = new Set<number>()
  const dflt = { font: 'Helvetica Neue', size: 24, color: '#000000' }
  records.forEach((record, ri) => {
    const f1 = byNumber(record, 1)
    let recUuid = ''
    if (f1.length && f1[0]!.v instanceof Uint8Array) { const s = bytesToStr(f1[0]!.v); if (looksLikeUuid(s)) recUuid = s }
    const f21 = byNumber(record, 21)
    if (!f21.length || !(f21[0]!.v instanceof Uint8Array)) return
    const msg = tryDecode(f21[0]!.v)
    if (!msg) return
    const [x, y] = textBoxPos(msg)
    const f32 = byNumber(msg, 32)
    if (!f32.length || !(f32[0]!.v instanceof Uint8Array)) return
    const msg32 = tryDecode(f32[0]!.v)
    if (!msg32) return
    let w = 0, h = 0
    const d2 = byNumber(msg32, 2)
    if (d2.length && d2[0]!.v instanceof Uint8Array) { const md = tryDecode(d2[0]!.v); if (md) { w = fixedFloat(byNumber(md, 1)[0]) || 0; h = fixedFloat(byNumber(md, 2)[0]) || 0 } }
    const f10 = byNumber(msg32, 10)
    if (f10.length && f10[0]!.v instanceof Uint8Array) { const m10 = tryDecode(f10[0]!.v); if (m10 && byNumber(m10, 1).length && byNumber(m10, 2).length) { w += 2 * (fixedFloat(byNumber(m10, 1)[0]) || 0); h += 2 * (fixedFloat(byNumber(m10, 2)[0]) || 0) } }
    const font = { ...dflt }
    const f5 = byNumber(msg32, 5)
    if (f5.length && f5[0]!.v instanceof Uint8Array) {
      const m5 = tryDecode(f5[0]!.v)
      const m5v = m5 ? byNumber(m5, 1)[0]?.v : undefined
      if (m5 && m5v instanceof Uint8Array) {
        const m51 = tryDecode(m5v)
        if (m51) { const s30 = byNumber(m51, 30); if (s30.length && s30[0]!.v instanceof Uint8Array) font.font = bytesToStr(s30[0]!.v) || font.font; const s40 = byNumber(m51, 40); if (s40.length && (fixedFloat(s40[0]!) ?? 0) > 0) font.size = fixedFloat(s40[0]!)! }
      }
    }
    const m1 = byNumber(msg32, 1)
    if (!m1.length || !(m1[0]!.v instanceof Uint8Array)) return
    const mm1 = tryDecode(m1[0]!.v)
    if (!mm1) return
    const b2 = byNumber(mm1, 2)
    if (!b2.length || !(b2[0]!.v instanceof Uint8Array)) return
    if (findBytes(b2[0]!.v, BV41, 0) < 0) return
    let dec: GnMessage | null = null
    try { const lz = decodeAppleLz4(b2[0]!.v.subarray(findBytes(b2[0]!.v, BV41, 0))); dec = tryDecode(lz.bytes) } catch { return }
    if (!dec) return
    const runs = parseTextRuns(dec, font)
    if (!runs.length) return
    boxes.push({ uuid: recUuid, x, y, w, h, runs, bg: textBoxBg(msg), sticky: false })
    byRecord.add(ri)
  })
  // Sticky Notes (Typ 35 in record.f20)
  records.forEach((record, ri) => {
    for (const f of byNumber(record, 20)) {
      if (!(f.v instanceof Uint8Array)) continue
      const msg = tryDecode(f.v)
      if (!msg) continue
      if (!byNumber(msg, 2).some((x) => !(x.v instanceof Uint8Array) && x.v === 35)) continue
      const f1 = byNumber(msg, 1)
      const ustr = (f1.length && f1[0]!.v instanceof Uint8Array) ? bytesToStr(f1[0]!.v) : ''
      const [nx, ny] = textBoxPos(msg)
      for (const f31 of byNumber(msg, 31)) {
        if (!(f31.v instanceof Uint8Array)) continue
        const m31 = tryDecode(f31.v)
        if (!m31) continue
        for (const it1 of byNumber(m31, 1)) {
          if (!(it1.v instanceof Uint8Array)) continue
          const m311 = tryDecode(it1.v)
          if (!m311) continue
          for (const it2 of byNumber(m311, 2)) {
            if (!(it2.v instanceof Uint8Array) || findBytes(it2.v, BV41, 0) < 0) continue
            try { const lz = decodeAppleLz4(it2.v.subarray(findBytes(it2.v, BV41, 0))); const dec2 = tryDecode(lz.bytes); if (!dec2) continue; const runs = parseTextRuns(dec2, { font: 'Helvetica Neue', size: 14, color: '#000000' }); if (!runs.length) continue; boxes.push({ uuid: ustr, x: nx, y: ny, w: 256, h: 256, runs, bg: { color: '#FAE778', alpha: 1 }, sticky: true }); byRecord.add(ri) } catch { /* ignore */ }
          }
        }
      }
    }
  })
  return { boxes, byRecord }
}

/* ---------- runsToHtml ---------- */
export function runsToHtml(box: { runs: GnTextRun[]; bg?: GnTextBg | null }): string {
  const escH = (s: unknown): string => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>)[c]!)
  let html = '', open: string | null = null
  const close = (): void => { if (open) { html += open === 'bullet' ? '</ul>' : '</ol>'; open = null } }
  for (const r of box.runs) {
    if (r.list !== open) { close(); if (r.list) { html += r.list === 'bullet' ? '<ul>' : '<ol>'; open = r.list } }
    let t = escH(r.text)
    if (r.bold) t = '<b>' + t + '</b>'
    if (r.italic) t = '<i>' + t + '</i>'
    if (r.underline) t = '<u>' + t + '</u>'
    if (r.strike) t = '<s>' + t + '</s>'
    if (r.size >= 40) t = '<h1>' + t + '</h1>'
    else if (r.size >= 32) t = '<h2>' + t + '</h2>'
    else if (r.size >= 28) t = '<h3>' + t + '</h3>'
    if (r.color && r.color.toLowerCase() !== '#000000') t = '<span style="color:' + r.color + '">' + t + '</span>'
    if (r.list) t = '<li>' + t + '</li>'
    else if (r.align && r.align !== 'left') t = '<p style="text-align:' + r.align + '">' + t + '</p>'
    html += t
  }
  close()
  html = html.replace(/\n/g, '<br>')
  if (box.bg && box.bg.alpha > 0) {
    const m = /^#([0-9a-f]{6})$/i.exec(box.bg.color || '')
    const bg = m ? 'rgba(' + parseInt(m[1]!.slice(0, 2), 16) + ',' + parseInt(m[1]!.slice(2, 4), 16) + ',' + parseInt(m[1]!.slice(4, 6), 16) + ',' + (Math.round(box.bg.alpha * 100) / 100) + ')' : box.bg.color
    html = '<div style="background:' + bg + ';padding:6px;border-radius:4px">' + html + '</div>'
  }
  return html || '(leerer Text)'
}

/* ---------- Document ---------- */
function pdfMediaBox(pdfBytes: Uint8Array): { w: number; h: number } | null {
  const s = Array.from(pdfBytes.subarray(0, Math.min(pdfBytes.length, 200000))).map(c => String.fromCharCode(c)).join('')
  const m = /\/MediaBox\s*\[\s*([+-]?\d+(?:\.\d+)?)\s+([+-]?\d+(?:\.\d+)?)\s+([+-]?\d+(?:\.\d+)?)\s+([+-]?\d+(?:\.\d+)?)\s*\]/.exec(s)
  if (m) { const w = Math.abs(+m[3]! - +m[1]!), h = Math.abs(+m[4]! - +m[2]!); if (w > 0 && h > 0) return { w, h } }
  return null
}
function guessTitle(members: Record<string, Uint8Array>): string | null {
  try {
    if (!members['index.events.pb']) return null
    const recs = decodeDelimited(members['index.events.pb'])
    const seenSingle: string[] = []
    const visit = (msg: GnMessage, depth: number): string | null => {
      const ones = byNumber(msg, 1).filter(x => x.v instanceof Uint8Array).map(x => bytesToStr(x.v as Uint8Array))
      if (ones.length >= 2 && ones.some(looksLikeUuid)) { const t = ones.find(s => !looksLikeUuid(s) && s.length >= 1 && s.length <= 120); if (t) return t }
      if (ones.length === 1 && !looksLikeUuid(ones[0]!) && ones[0]!.length >= 2 && ones[0]!.length <= 120 && /^[\x20-\x7e]+$/.test(ones[0]!) && /[A-Za-z0-9]/.test(ones[0]!)) seenSingle.push(ones[0]!)
      if (depth >= 3) return null
      for (const f of msg.fields) { if (!(f.v instanceof Uint8Array)) continue; const m = tryDecode(f.v); if (!m) continue; const t = visit(m, depth + 1); if (t) return t }
      return null
    }
    for (const rec of recs.slice(0, 3)) { const t = visit(rec, 0); if (t) return t }
    const best = seenSingle.find(s => s.length >= 4) || seenSingle[0]
    if (best) return best
  } catch { /* ignore */ }
  return null
}
function r3(v: number): number { return Math.round(v * 1000) / 1000 }

export interface GnImageOut { ie: unknown; bytes: Uint8Array; mime: string }
export interface GnPageOut { uuid: string; strokes: GnStroke[]; shapes: GnShape[]; textBoxes: GnTextBox[]; images: GnImageOut[]; dim: GnDim }

export function parseDocument(members: Record<string, Uint8Array>, fallbackName?: string): GnDocument {
  let entries: Array<{ uuid: string; path: string }> = []
  try {
    if (members['index.notes.pb']) {
      for (const rec of decodeDelimited(members['index.notes.pb'])) {
        let pu = '', pp = ''
        for (const f of rec.fields) { if (!(f.v instanceof Uint8Array)) continue; const s = bytesToStr(f.v); if (s.startsWith('notes/')) pp = s; else if (looksLikeUuid(s)) pu = s }
        if (pp && members[pp]) entries.push({ uuid: pu || pp.replace('notes/', ''), path: pp })
      }
    }
  } catch { /* ignore */ }
  if (!entries.length) entries = Object.keys(members).filter(k => k.startsWith('notes/')).sort().map(k => ({ uuid: k.replace('notes/', ''), path: k }))

  const title = guessTitle(members) || fallbackName || 'GoodNotes-Import'
  const pages: GnPageOut[] = []
  let pdfBg = false, imgCount = 0

  for (const e of entries) {
    let records: GnMessage[]
    try { records = decodeDelimited(members[e.path]!) } catch { continue }

    const erased: Record<string, boolean> = {}
    const allUuids = new Set<string>()
    for (const rec of records) {
      const f1 = byNumber(rec, 1)
      if (f1.length && f1[0]!.v instanceof Uint8Array) { const s = bytesToStr(f1[0]!.v); if (looksLikeUuid(s)) { allUuids.add(s); const f3 = byNumber(rec, 3); if (f3.length && !(f3[0]!.v instanceof Uint8Array)) erased[s] = (f3[0]!.v === 1) } }
    }

    const { boxes: textBoxes, byRecord: textRecords } = parseTexts(records)
    const textRects = new Set<string>()
    for (const t of textBoxes) if (t.w > 0 && t.h > 0) textRects.add([r3(t.x), r3(t.y), r3(t.w), r3(t.h)].join(','))
    const textShapeUuids = new Set<string>()
    const uuidRe = /[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}/g
    records.forEach((rec) => {
      if (!byNumber(rec, 21).length) return
      let recUuid: string | null = null
      const top1 = byNumber(rec, 1)
      if (top1.length && top1[0]!.v instanceof Uint8Array) { const s = bytesToStr(top1[0]!.v); if (looksLikeUuid(s)) recUuid = s }
      for (const f of byNumber(rec, 21)) {
        if (!(f.v instanceof Uint8Array)) continue
        const inner = tryDecode(f.v)
        let innerUuid: string | null = null
        if (inner) { const i1 = byNumber(inner, 1); if (i1.length && i1[0]!.v instanceof Uint8Array) { const s = bytesToStr(i1[0]!.v); if (looksLikeUuid(s)) innerUuid = s } }
        uuidRe.lastIndex = 0
        const s = bytesToStr(f.v)
        let m: RegExpExecArray | null
        while ((m = uuidRe.exec(s))) { const cand = m[0]; if (!allUuids.has(cand)) continue; if (cand === recUuid || cand === innerUuid) continue; textShapeUuids.add(cand) }
      }
    })

    const strokes: GnStroke[] = []
    const seen = new Set<string>()
    records.forEach((rec, ri) => {
      const f1 = byNumber(rec, 1)
      let recUuid = 'r' + ri
      if (f1.length && f1[0]!.v instanceof Uint8Array) { const s = bytesToStr(f1[0]!.v); if (looksLikeUuid(s)) recUuid = s }
      const handle = (val: Uint8Array, sub: string): void => {
        let su = recUuid + sub
        if (val.length >= 38 && val[0] === 10 && val[1] === 36) { const s = bytesToStr(val.subarray(2, 38)); if (looksLikeUuid(s)) su = s }
        if (seen.has(su)) return
        seen.add(su)
        if (erased[su]) return
        try { const ss = parseStrokeField(su, val); for (const s of ss) strokes.push(s) } catch { /* ignore */ }
      }
      rec.fields.forEach((f, fi) => { if (f.v instanceof Uint8Array && findBytes(f.v, BV41, 0) >= 0) handle(f.v, '_' + fi) })
      const f7 = byNumber(rec, 7)
      if (f7.length && f7[0]!.v instanceof Uint8Array && findBytes(f7[0]!.v, BV41, 0) < 0) { const sub = tryDecode(f7[0]!.v); if (sub) sub.fields.forEach((sf, sfi) => { if (sf.v instanceof Uint8Array && findBytes(sf.v, BV41, 0) >= 0) handle(sf.v, '_7_' + sfi) }) }
    })

    const shapes: GnShape[] = []
    records.forEach((rec, ri) => {
      let sh: GnShape | null = null
      try { sh = parseShapeRecord(ri, rec, textRecords.has(ri)) } catch { return }
      if (!sh || !sh.points.length) return
      if (sh.uuid && erased[sh.uuid]) return
      if (sh.type === 'rectangle' && sh.points.length >= 4) {
        const xs = sh.points.map(p => p[0]), ys = sh.points.map(p => p[1])
        const key = [r3(Math.min(...xs)), r3(Math.min(...ys)), r3(Math.max(...xs) - Math.min(...xs)), r3(Math.max(...ys) - Math.min(...ys))].join(',')
        if (!sh.fill && (textShapeUuids.has(sh.uuid ?? '') || textRects.has(key))) return
      }
      shapes.push(sh)
    })

    const imgEls = parseImageElements(records)
    const images: GnImageOut[] = []
    for (const ie of imgEls) {
      const attPath = 'attachments/' + (ie as { attachment?: string }).attachment
      const bytes = members[attPath]
      if (!bytes) continue
      let mime: string | null = null
      if (bytes.length > 4 && bytes[0] === 0x89 && bytes[1] === 0x50) mime = 'image/png'
      else if (bytes.length > 2 && bytes[0] === 0xff && bytes[1] === 0xd8) mime = 'image/jpeg'
      else if (bytes.length > 4 && bytes[0] === 0x25 && bytes[1] === 0x50) { pdfBg = true; continue }
      if (!mime) continue
      imgCount++
      images.push({ ie, bytes, mime })
    }
    if (!pdfBg) { for (const k of Object.keys(members)) if (k.startsWith('attachments/') && members[k]!.length > 5 && members[k]![0] === 0x25 && members[k]![1] === 0x50) { pdfBg = true; break } }

    let dim = { w: 612, h: 792 }
    for (const k of Object.keys(members)) { if (k.startsWith('attachments/') && members[k]!.length > 5 && members[k]![0] === 0x25 && members[k]![1] === 0x50) { const mb = pdfMediaBox(members[k]!); if (mb) { dim = mb; break } } }
    pages.push({ uuid: e.uuid, strokes, shapes, textBoxes, images, dim })
  }
  const nShapes = pages.reduce((n, p) => n + p.shapes.length, 0)
  const nTexts = pages.reduce((n, p) => n + p.textBoxes.length, 0)
  return { title, pages: pages as unknown as GnPage[], stats: { shapes: nShapes, texts: nTexts, pdfBg, imgCount } }
}

/* ---------- Mapping auf Federwerk-Modell (A4-Canvas 1000×1414) ---------- */
const CW = 1000, CH = 1414, DPI = 132 / 72
export function mapPage(pg: GnPageOut | GnPage): MappedPage {
  const p = pg as GnPageOut
  const iw = p.dim.w * DPI, ih = p.dim.h * DPI
  const sc = CW / iw
  const offY = (CH - ih * sc) / 2
  const wsc = CW / p.dim.w
  const strokes: MappedStroke[] = []
  for (const s of p.strokes ?? []) {
    if (!s.points.length) continue
    const pts = s.points.map(pt => ({ x: Math.round((pt.x * sc) * 10) / 10, y: Math.round((pt.y * sc + offY) * 10) / 10 }))
    strokes.push({ tool: s.highlighter ? 'marker' : 'pen', color: s.color, size: Math.max(0.5, Math.round(s.width * wsc * 100) / 100), points: pts })
  }
  for (const sh of (p.shapes ?? [])) {
    if (!sh.points.length) continue
    const pts = sh.points.map(q => ({ x: Math.round((q[0] * sc) * 10) / 10, y: Math.round((q[1] * sc + offY) * 10) / 10 }))
    const closed = pts.length > 2 && Math.hypot(pts[0]!.x - pts[pts.length - 1]!.x, pts[0]!.y - pts[pts.length - 1]!.y) < 0.6
    strokes.push({ tool: 'pen', color: sh.color, size: Math.max(0.5, Math.round(sh.width * wsc * 100) / 100), points: pts, alpha: sh.alpha == null ? 1 : Math.max(0, Math.min(1, sh.alpha)), dash: sh.dash ? sh.dash.map(d => Math.round(d * wsc * 100) / 100) : null, closed: closed || !!sh.fill, fill: sh.fill || null, fillAlpha: sh.fillAlpha || 0 })
  }
  const texts = (p.textBoxes ?? []).map(t => ({ x: Math.round((t.x / iw) * 10000) / 10000, y: Math.round(((t.y * sc + offY)) / CH * 10000) / 10000, html: runsToHtml(t) }))
  return { strokes, texts, dim: p.dim, scale: sc, offY }
}

/* ==================== EXPORT ==================== */
/* ---------- Protobuf Encoder ---------- */
export function wvarint(n: number): Uint8Array { const out: number[] = []; let v = Math.floor(n); do { let b = v % 128; v = Math.floor(v / 128); if (v) b |= 0x80; out.push(b) } while (v); return new Uint8Array(out) }
export function wfield(n: number, wt: number, v: number | Uint8Array): Uint8Array {
  const key = wvarint(n * 8 + wt); let body: Uint8Array
  if (wt === 0) body = wvarint(v as number)
  else if (wt === 5) { const b = new Uint8Array(4); new DataView(b.buffer).setFloat32(0, v as number, true); body = b }
  else if (wt === 2) { const vv = v as Uint8Array; body = concatU8([wvarint(vv.length), vv]) }
  else if (wt === 1) { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(v as number) << 32n >> 32n, true); body = b }
  else throw new Error('wt ' + wt)
  return concatU8([key, body])
}
export function wmsg(fields: Array<[number, number, number | Uint8Array]>): Uint8Array { return concatU8(fields.map(([n, wt, v]) => wfield(n, wt, v))) }
export function wdelimited(frames: Uint8Array[]): Uint8Array { return concatU8(frames.map(f => concatU8([wvarint(f.length), f]))) }
export function concatU8(arr: Uint8Array[]): Uint8Array { const total = arr.reduce((s, a) => s + a.length, 0); const out = new Uint8Array(total); let o = 0; for (const a of arr) { out.set(a, o); o += a.length } return out }
export function strToBytes(s: string): Uint8Array { return new TextEncoder().encode(s) }
function f32bytes(f: number): Uint8Array { const b = new Uint8Array(4); new DataView(b.buffer).setFloat32(0, f, true); return b }
function f64bytes(f: number): Uint8Array { const b = new Uint8Array(8); new DataView(b.buffer).setFloat64(0, f, true); return b }
function u32bytes(n: number): Uint8Array { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n >>> 0, true); return b }
function f32bits(f: number): number { return new DataView(f32bytes(f).buffer).getUint32(0, true) }

/* ---------- TPL Encoder ---------- */
export type TplVal = number | string | Uint8Array | TplVal[]
export function tplEncode(fmt: string, vals: TplVal[]): Uint8Array {
  const nodes: Array<string | [string, string[]]> = []; let pos = 0
  function grp(term: string | null): Array<string | [string, string[]]> {
    const nodes: Array<string | [string, string[]]> = []
    while (pos < fmt.length) {
      const t = fmt[pos++]!
      if (t === ')') { if (!term) throw new Error('tpl )'); return nodes }
      if (t === 'A' || t === 'S') { if (fmt[pos] !== '(') throw new Error('tpl grp'); pos++; nodes.push([t, grp(')')] as [string, string[]]) }
      else if ('jviuIUcsfB'.includes(t)) nodes.push(t)
      else throw new Error('tpl tok ' + t)
    }
    if (term) throw new Error('tpl offen')
    return nodes
  }
  const top = grp(null)
  function tplVal(node: string | [string, string[]], val: TplVal): Uint8Array {
    if (Array.isArray(node)) {
      const [kind, kids] = node
      if (kind === 'S') return concatU8(kids.map((k, i) => tplVal(k, (val as TplVal[])[i]!)))
      const items = (val as TplVal[]).map(it => kids.length === 1 ? tplVal(kids[0]!, it) : concatU8(kids.map((k, i) => tplVal(k, (it as TplVal[])[i]!))))
      return concatU8([u32bytes((val as TplVal[]).length), ...items])
    }
    if (node === 'u') return u32bytes(val as number)
    if (node === 'v') { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, val as number, true); return b }
    if (node === 'i') { const b = new Uint8Array(4); new DataView(b.buffer).setInt32(0, val as number, true); return b }
    if (node === 'f') return f64bytes(val as number)
    if (node === 'c') return new Uint8Array([(val as number) & 0xff])
    if (node === 'j') { const b = new Uint8Array(2); new DataView(b.buffer).setInt16(0, val as number, true); return b }
    if (node === 'U') return u32bytes(val as number)
    throw new Error('tpl node ' + node)
  }
  const payload = concatU8(top.map((n, i) => tplVal(n, vals[i]!)))
  const fmtBytes = strToBytes(fmt)
  const head = concatU8([new Uint8Array([0x74, 0x70, 0x6c, 0x00]), u32bytes(0), fmtBytes, new Uint8Array([0])])
  const total = concatU8([head, payload])
  total.set(u32bytes(total.length), 4)
  return total
}

/* ---------- LZ4 / Apple LZ4 (bv4) Encoder ---------- */
export function lz4Literals(raw: Uint8Array): Uint8Array {
  const out: number[] = []; let rest = raw.length
  if (rest < 15) out.push(rest << 4)
  else { out.push(0xf0); rest -= 15; while (rest >= 255) { out.push(255); rest -= 255 } out.push(rest) }
  return concatU8([new Uint8Array(out), raw])
}
export function bv4n(tplBytes: Uint8Array): Uint8Array {
  const lz = lz4Literals(tplBytes)
  const h = new Uint8Array(12)
  h.set([0x62, 0x76, 0x34, 0x31], 0)
  h.set(u32bytes(tplBytes.length), 4)
  h.set(u32bytes(lz.length), 8)
  return concatU8([h, lz, new Uint8Array([0x62, 0x76, 0x34, 0x24])])
}

/* Export-Koordinaten: Umkehrung von mapPage (CW=1000, CH=1414). */
const PAGE_W = 612, PAGE_H = 792
const EX_DPI = 132 / 72, EX_CW = 1000, EX_CH = 1414
const EX_IW = PAGE_W * EX_DPI, EX_IH = PAGE_H * EX_DPI
const EX_SC = EX_CW / EX_IW
const EX_OFFY = (EX_CH - EX_IH * EX_SC) / 2
const EX_WSC = EX_CW / PAGE_W
export function canvasToPt(x: number, y: number): [number, number] { return [x / EX_SC, (y - EX_OFFY) / EX_SC] }
export function normToPt(nx: number, ny: number): [number, number] { return canvasToPt((nx || 0) * EX_CW, (ny || 0) * EX_CH) }
export function canvasSizeToPt(s: number): number { return (s || 0) / EX_WSC }
export function pageExportScale(page: unknown): { sx: number; sy: number } {
  const s = (page as { size?: { w?: unknown; h?: unknown } } | null)?.size
  const w = Math.round(Number(s && s.w)), h = Math.round(Number(s && s.h))
  if (!isFinite(w) || !isFinite(h) || w < 200 || w > 2400 || h < 200 || h > 2400) return { sx: 1, sy: 1 }
  if (w === EX_CW && h === EX_CH) return { sx: 1, sy: 1 }
  return { sx: EX_CW / w, sy: EX_CH / h }
}

/* Bildmaße aus Bytes (PNG-IHDR / JPEG-SOF). */
export function imageFileDims(bytes: Uint8Array): { w: number; h: number } | null {
  if (!bytes || bytes.length < 26) return null
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) { const w = ((bytes[16]! * 256 + bytes[17]!) * 256 + bytes[18]!) * 256 + bytes[19]!; const h = ((bytes[20]! * 256 + bytes[21]!) * 256 + bytes[22]!) * 256 + bytes[23]!; if (w > 0 && h > 0 && w < 20000 && h < 20000) return { w, h }; return null }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let p = 2
    while (p + 4 <= bytes.length) {
      if (bytes[p] !== 0xff) { p++; continue }
      let m = bytes[p + 1]!
      while (m === 0xff && p + 2 < bytes.length) { p++; m = bytes[p + 1]! }
      if (m === 0xd9) break
      if (m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { p += 2; continue }
      if (p + 4 > bytes.length) break
      const len = bytes[p + 2]! * 256 + bytes[p + 3]!
      if (len < 2) break
      if ((m >= 0xc0 && m <= 0xc3) || (m >= 0xc5 && m <= 0xc7) || (m >= 0xc9 && m <= 0xcb) || (m >= 0xcd && m <= 0xcf)) { if (p + 9 >= bytes.length) break; const h = bytes[p + 5]! * 256 + bytes[p + 6]!, w = bytes[p + 7]! * 256 + bytes[p + 8]!; if (w > 0 && h > 0 && w < 20000 && h < 20000) return { w, h }; break }
      if (m === 0xda) break
      p += 2 + len
    }
    return null
  }
  return null
}

/* dataURL -> { bytes, mime } (nur PNG/JPEG; blob:-Refs und URLs → null). */
function base64ToBinary(payload: string): string { const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'; let out = ''; let i = 0; const clean = payload.replace(/[^A-Za-z0-9+/=]/g, ''); while (i < clean.length) { const c1 = chars.indexOf(clean[i++]!); const c2 = chars.indexOf(clean[i++]!); const c3 = chars.indexOf(clean[i++]!); const c4 = chars.indexOf(clean[i++]!); const n = (c1 << 18) | (c2 << 12) | ((c3 & 63) << 6) | (c4 & 63); out += String.fromCharCode((n >> 16) & 255); if (c3 !== 64 && c3 !== -1) out += String.fromCharCode((n >> 8) & 255); if (c4 !== 64 && c4 !== -1) out += String.fromCharCode(n & 255) } return out }
export function dataUrlBytes(src: string | null | undefined): { bytes: Uint8Array; mime: string } | null {
  if (typeof src !== 'string' || !src.startsWith('data:')) return null
  const comma = src.indexOf(',')
  if (comma < 0) return null
  const head = src.slice(5, comma).toLowerCase()
  const mime = head.includes('png') ? 'image/png' : head.includes('jpeg') || head.includes('jpg') ? 'image/jpeg' : null
  if (!mime) return null
  try {
    const payload = src.slice(comma + 1)
    let bin: string
    if (head.includes(';base64')) { bin = typeof atob !== 'undefined' ? atob(payload) : base64ToBinary(payload) }
    else { bin = decodeURIComponent(payload).replace(/[^\x00-\xff]/g, ch => String.fromCharCode(ch.charCodeAt(0) & 0xff)) }
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    if (!bytes.length) return null
    return { bytes, mime }
  } catch { return null }
}

/* ---------- Stroke TPL from points ---------- */
function pointsToTpl(points: Array<{ x?: number | null; y?: number | null }>, width: number): Uint8Array {
  const fpts = points.map(p => [p.x != null ? p.x : 0, p.y != null ? p.y : 0])
  const pairs = [fpts[0]!]
  const quads: number[][] = []
  for (let i = 1; i < fpts.length; i++) quads.push([fpts[i - 1]![0]!, fpts[i - 1]![1]!, fpts[i]![0]!, fpts[i]![1]!])
  const w = width || 2.5
  return tplEncode('vuA(v)A(S(uu))A(S(uuuu))vA(f)', [0, f32bits(w), pairs.length ? [1] : [], pairs.map(P => [f32bits(P[0]!), f32bits(P[1]!)]), quads.map(Q => [f32bits(Q[0]!), f32bits(Q[1]!), f32bits(Q[2]!), f32bits(Q[3]!)]), 0, [1.0]])
}

/* ---------- Color & Offset ---------- */
function parseColor(c: string | null | undefined): [number, number, number, number] {
  if (!c || c[0] !== '#' || c.length < 7) return [0, 0, 0, 1]
  const r = parseInt(c.slice(1, 3), 16) / 255, g = parseInt(c.slice(3, 5), 16) / 255, b = parseInt(c.slice(5, 7), 16) / 255
  return [r, g, b, c.length > 7 ? parseInt(c.slice(7, 9), 16) / 255 : 1]
}
function colorMsg(r: number, g: number, b: number, a: number): Uint8Array { return wmsg([[1, 5, r], [2, 5, g], [3, 5, b], [4, 5, a]]) }

/* ---------- Build records ---------- */
export function strokeRecord(uuid: string, points: Array<{ x?: number | null; y?: number | null }>, color: string, width: number, alpha?: number): Uint8Array {
  const crgb = parseColor(color || '#000000')
  if (typeof alpha === 'number' && alpha < 1) crgb[3] = Math.max(0, Math.min(1, alpha))
  const tpl = pointsToTpl(points, width || 2.5)
  const parts: Array<[number, number, number | Uint8Array]> = [[1, 2, strToBytes(uuid)], [2, 2, bv4n(tpl)], [4, 2, colorMsg(crgb[0], crgb[1], crgb[2], crgb[3])]]
  const f7 = wmsg(parts)
  return wmsg([[1, 2, strToBytes(uuid)], [7, 2, f7]])
}
function textItemPayload(text: string, opts: { font?: string; size?: number; color?: string; align?: string; bold?: boolean; italic?: boolean; underline?: boolean; strike?: boolean } = {}): Uint8Array {
  const { font = 'Helvetica Neue', size = 24, color = '#000000', align = 'left', bold = false, italic = false, underline = false, strike = false } = opts
  const crgb = parseColor(color)
  const ff = (bold && !/bold/i.test(font)) ? font + ' Bold' : font
  const m2: Array<[number, number, number | Uint8Array]> = [[30, 2, strToBytes(ff)], [40, 5, size], [3, 2, colorMsg(crgb[0], crgb[1], crgb[2], crgb[3])]]
  if (strike) m2.push([1, 0, 1])
  if (underline) m2.push([2, 0, 1])
  if (italic) m2.push([50, 0, 1])
  const al = align === 'center' ? 2 : align === 'right' ? 3 : 1
  const m3: Array<[number, number, number | Uint8Array]> = [[4, 0, al]]
  const item: Array<[number, number, number | Uint8Array]> = [[1, 2, strToBytes(text)], [2, 2, wmsg(m2)], [3, 2, wmsg(m3)]]
  return wmsg(item)
}
export function textRecord(uuid: string, x: number, y: number, w: number, h: number, html: string, runs: Array<GnTextRun & { font?: string }>): Uint8Array {
  const items = runs.map(r => textItemPayload(r.text, r))
  const decPayload = concatU8(items.map(it => concatU8([wvarint(1 * 8 + 2), wvarint(it.length), it])))
  const inner = wmsg([[2, 2, bv4n(decPayload)]])
  const dims = wmsg([[1, 5, w], [2, 5, h]])
  const f32 = wmsg([[1, 2, inner], [2, 2, dims]])
  const f20 = wmsg([[1, 2, wmsg([[1, 5, x], [2, 5, y]])]])
  const f21 = wmsg([[20, 2, f20], [32, 2, f32]])
  return wmsg([[1, 2, strToBytes(uuid)], [21, 2, f21]])
}
export function shapeRecord(uuid: string, points: Array<[number, number] | { x: number; y: number }>, color: string, width: number, opts: { fill?: string | null; fillAlpha?: number | null; alpha?: number; dash?: number[] | null } = {}): Uint8Array | null {
  const crgb = parseColor(color || '#1e1b1b')
  const pts = (points || []).map(p => Array.isArray(p) ? [p[0], p[1]] : [p.x, p.y])
  if (pts.length < 2) return null
  const xs = pts.map(p => p[0]!), ys = pts.map(p => p[1]!)
  const px = Math.min(...xs), py = Math.min(...ys)
  let w = Math.max(...xs) - px, h = Math.max(...ys) - py
  if (!(w > 0)) w = 1
  if (!(h > 0)) h = 1
  const norm = pts.map(p => [(p[0]! - px) / w, (p[1]! - py) / h])
  const items: Array<[number, number, number | Uint8Array]> = norm.map(n => [1, 2, wmsg([[1, 5, n[0]!], [2, 5, n[1]!]])])
  const m22 = wmsg([[3, 2, wmsg([[1, 2, wmsg(items)]])]])
  const fillA = opts.fill ? Math.max(0, Math.min(1, opts.fillAlpha == null ? 0.3 : opts.fillAlpha)) : 0
  const fillC = opts.fill || color || '#1e1b1b'
  const frgb = parseColor(fillC); frgb[3] = fillA
  const m30 = wmsg([[1, 2, wmsg([[1, 2, colorMsg(frgb[0], frgb[1], frgb[2], frgb[3])]])]])
  const m31parts: Array<[number, number, number | Uint8Array]> = [[1, 5, width || 1]]
  if (opts.dash && opts.dash.length) { const md = wmsg(opts.dash.map((d, i) => [i + 1, 5, d] as [number, number, number])); m31parts.push([2, 2, wmsg([[2, 2, md]])]) }
  const alpha = Math.max(0, Math.min(1, typeof opts.alpha === 'number' ? opts.alpha : 1))
  m31parts.push([3, 2, wmsg([[1, 2, wmsg([[4, 5, alpha]])]])])
  const m21 = wmsg([[20, 2, wmsg([[1, 2, wmsg([[1, 5, px], [2, 5, py]])]])], [21, 2, wmsg([[2, 2, wmsg([[1, 5, w], [2, 5, h]])]])], [22, 2, m22], [30, 2, m30], [31, 2, wmsg(m31parts)]])
  return wmsg([[1, 2, strToBytes(uuid)], [21, 2, m21]])
}
export function imageRecord(recUuid: string, attUuid: string, x: number, y: number, w: number, h: number): Uint8Array {
  const pt = (px: number, py: number): Uint8Array => wmsg([[1, 5, px], [2, 5, py]])
  const wh = wmsg([[1, 2, pt(x, y)], [2, 2, pt(w, h)]])
  return wmsg([[1, 2, strToBytes(recUuid)], [7, 2, strToBytes(attUuid)], [8, 2, wmsg([[2, 2, wh]])]])
}
export function metaRecord(uuid: string, erased: boolean): Uint8Array { const parts: Array<[number, number, number | Uint8Array]> = [[1, 2, strToBytes(uuid)]]; if (erased) parts.push([3, 0, 1]); return wmsg(parts) }

/* ---------- ZIP Writer ---------- */
export function writeZip(files: Array<[string, Uint8Array]>): Uint8Array {
  const enc = new TextEncoder()
  const chunks: Uint8Array[] = [], central: Array<{ name: Uint8Array; len: number; crc: number; offset: number }> = []
  let offset = 0
  for (const [name, dataIn] of files) {
    const nb = enc.encode(name)
    const data = dataIn instanceof Uint8Array ? dataIn : new Uint8Array(dataIn)
    const lh = new Uint8Array(30)
    const dv = new DataView(lh.buffer)
    dv.setUint32(0, 0x04034b50, true); dv.setUint16(4, 20, true); dv.setUint16(6, 0, true); dv.setUint16(8, 0, true)
    dv.setUint32(14, crc32(data), true); dv.setUint32(18, data.length, true); dv.setUint32(22, data.length, true)
    dv.setUint16(26, nb.length, true); dv.setUint16(28, 0, true)
    chunks.push(lh, nb, data)
    central.push({ name: nb, len: data.length, crc: crc32(data), offset })
    offset += 30 + nb.length + data.length
  }
  const cdStart = offset; let cdSize = 0
  for (const c of central) {
    const h = new Uint8Array(46)
    const dv = new DataView(h.buffer)
    dv.setUint32(0, 0x02014b50, true); dv.setUint16(4, 20, true); dv.setUint16(6, 20, true); dv.setUint16(8, 0, true); dv.setUint16(10, 0, true)
    dv.setUint32(16, c.crc >>> 0, true); dv.setUint32(20, c.len, true); dv.setUint32(24, c.len, true)
    dv.setUint16(28, c.name.length, true); dv.setUint16(30, 0, true); dv.setUint16(32, 0, true); dv.setUint32(38, 0, true); dv.setUint32(42, c.offset, true)
    chunks.push(h, c.name); cdSize += 46 + c.name.length
  }
  const end = new Uint8Array(22)
  const edv = new DataView(end.buffer)
  edv.setUint32(0, 0x06054b50, true); edv.setUint16(8, central.length, true); edv.setUint16(10, central.length, true); edv.setUint32(12, cdSize, true); edv.setUint32(16, cdStart, true)
  chunks.push(end)
  return concatU8(chunks)
}

/* ---------- Document protobuf ---------- */
export function documentPb(title: string, pageCount: number): Uint8Array { const inner = wmsg([[1, 2, strToBytes(title)], [2, 2, u32bytes(pageCount)]]); return wdelimited([inner]) }
export function documentInfoPb(title: string): Uint8Array { const inner = wmsg([[1, 2, strToBytes(title)]]); return wdelimited([inner]) }
export function indexNotesPb(pages: Array<{ uuid?: string; path?: string }>): Uint8Array { const entries = pages.map((p, i) => { const uuid = p.uuid || ('page' + i); const path = p.path || ('notes/' + uuid); return wmsg([[1, 2, strToBytes(uuid)], [2, 2, strToBytes(path)]]) }); return wdelimited(entries) }
export function schemaPb(): Uint8Array { return new Uint8Array([0x08, 0x18]) }
export function indexAttachmentsPb(attUuids: string[]): Uint8Array { return wdelimited(attUuids.map(u => wmsg([[1, 2, strToBytes(u)], [2, 2, strToBytes('attachments/' + u)]]))) }
export function indexSearchPb(pageUuids: string[]): Uint8Array { return wdelimited(pageUuids.map((u, i) => { const parts: Array<[number, number, number | Uint8Array]> = [[1, 2, strToBytes(u)], [2, 2, strToBytes('search/' + u)]]; if (i > 0) parts.push([3, 0, 1]); return wmsg(parts) })) }
export function emptySearchPb(): Uint8Array { return new Uint8Array([0x04, 0x10, 0x01, 0x1a, 0x00]) }
export function indexEventsPb(title: string): Uint8Array { const inner = wmsg([[1, 2, strToBytes(title)], [1, 2, strToBytes('aaaaaaaa-0000-4000-8000-aaaaaaaa0001')]]); return wdelimited([wmsg([[30, 2, wmsg([[1, 2, inner]])]])]) }

/* ---------- Federwerk-Format-Metadaten ---------- */
export interface FederwerkMeta { format: string; formatVersion: string; schema: string; doc: string; title: string; pages: number; exportedAt: string }
export function federwerkMeta(title: string, pageCount: number): FederwerkMeta { return { format: 'federwerk-notebook', formatVersion: 'federwerk-1', schema: './federwerk.schema.json', doc: './FEDERWERK_FORMAT.md', title: title || 'Federwerk', pages: pageCount || 0, exportedAt: new Date().toISOString() } }

/* ---------- Main export function ---------- */
export function exportGoodNotes(book: { title?: string; pages?: ExportPage[] }): Uint8Array {
  const title = book.title || 'Federwerk'
  const pages = book.pages || []
  const uuids = pages.map(() => uuid4())
  const files: Array<[string, Uint8Array]> = []
  const pagePaths = pages.map((_, i) => 'notes/' + uuids[i])
  const attUuids: string[] = []

  files.push(['index.notes.pb', indexNotesPb(pages.map((p, i) => ({ uuid: uuids[i], path: pagePaths[i] })))])

  for (let pi = 0; pi < pages.length; pi++) {
    const page = pages[pi]!
    const recs: Uint8Array[] = []
    recs.push(metaRecord(uuids[pi]!, false))
    const psc = pageExportScale(page)

    for (const s of (page.strokes ?? [])) {
      if (!s.points || !s.points.length) continue
      const alpha = (s.highlighter || s.tool === 'marker') ? 0.35 : (typeof s.alpha === 'number' ? s.alpha : 1)
      const ptsPt = s.points.map(p => { const q = canvasToPt((p.x != null ? p.x : 0) * psc.sx, (p.y != null ? p.y : 0) * psc.sy); return { x: q[0], y: q[1] } })
      const wPt = Math.max(0.1, canvasSizeToPt((s.size || 2.5) * (psc.sx + psc.sy) / 2))
      const isShape = !!((s as { closed?: boolean }).closed || (s as { fill?: string | null }).fill || (Array.isArray(s.dash) && s.dash.length))
      if (isShape && ptsPt.length >= 2) {
        const dashPt = Array.isArray(s.dash) ? s.dash.map(d => Math.max(0, canvasSizeToPt(d * (psc.sx + psc.sy) / 2))).filter(d => d > 0) : null
        const rec = shapeRecord(uuid4(), ptsPt, s.color || '#000000', wPt, { dash: dashPt && dashPt.length ? dashPt : null, fill: (s as { fill?: string | null }).fill || null, fillAlpha: (s as { fillAlpha?: number }).fillAlpha || 0, alpha })
        if (rec) { recs.push(rec); continue }
      }
      recs.push(strokeRecord(uuid4(), ptsPt, s.color || '#000000', wPt, alpha))
    }

    for (const t of (page.texts ?? [])) {
      const runs = parseHtmlToRuns(t.html ?? '')
      if (!runs.length) continue
      const q = normToPt(t.x || 0, t.y || 0)
      recs.push(textRecord(uuid4(), Math.round(q[0] * 1000) / 1000, Math.round(q[1] * 1000) / 1000, 200, 100, t.html ?? '', runs))
    }

    for (const im of (page.images ?? [])) {
      const data = dataUrlBytes(im.src ?? '')
      if (!data) continue
      const attUuid = uuid4()
      const iw = (im.w || 0.5) * EX_IW
      let ih = iw * 0.75
      const dd = imageFileDims(data.bytes)
      if (dd) ih = iw * dd.h / dd.w
      const q = normToPt(im.x || 0, im.y || 0)
      recs.push(imageRecord(uuid4(), attUuid, q[0], q[1], iw, ih))
      files.push(['attachments/' + attUuid, data.bytes])
      attUuids.push(attUuid)
    }

    const bg = dataUrlBytes(page.bg ?? '')
    if (bg) {
      const attUuid = uuid4()
      let bw = PAGE_W, bh = PAGE_H, bx = 0, by = 0
      const dd = imageFileDims(bg.bytes)
      if (dd) { const sc2 = Math.min(PAGE_W / dd.w, PAGE_H / dd.h); bw = dd.w * sc2; bh = dd.h * sc2; bx = (PAGE_W - bw) / 2; by = (PAGE_H - bh) / 2 }
      recs.push(imageRecord(uuid4(), attUuid, bx, by, bw, bh))
      files.push(['attachments/' + attUuid, bg.bytes])
      attUuids.push(attUuid)
    }

    if (recs.length) files.push([pagePaths[pi]!, wdelimited(recs)])
    files.push(['search/' + uuids[pi], emptySearchPb()])
  }

  files.push(['index.events.pb', indexEventsPb(title)])
  files.push(['document.info.pb', new Uint8Array(0)])
  files.push(['schema.pb', schemaPb()])
  if (attUuids.length) files.push(['index.attachments.pb', indexAttachmentsPb(attUuids)])
  files.push(['index.search.pb', indexSearchPb(uuids)])
  files.push(['thumbnail.jpg', makeThumbnail()])
  try { files.push(['federwerk.json', strToBytes(JSON.stringify(federwerkMeta(title, pages.length)))]) } catch { /* optional */ }

  return writeZip(files)
}

/* ---------- Minimal 1x1 JPEG (DOM-free) ---------- */
const THUMB_JPEG = new Uint8Array([255,216,255,224,0,16,74,70,73,70,0,1,1,0,0,1,0,1,0,0,255,219,0,67,0,8,6,6,7,6,5,8,7,7,7,9,9,8,10,12,20,13,12,11,11,12,25,18,19,15,20,29,26,31,30,29,26,28,28,32,36,46,39,32,34,44,35,28,28,40,55,41,44,48,49,52,52,52,31,39,57,61,56,50,60,46,51,52,50,255,219,0,67,1,9,9,9,12,11,12,24,13,13,24,50,33,28,33,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,255,192,0,17,8,0,1,0,1,3,1,34,0,2,17,1,3,17,1,255,196,0,31,0,0,1,5,1,1,1,1,1,1,0,0,0,0,0,0,0,0,1,2,3,4,5,6,7,8,9,10,11,255,196,0,181,16,0,2,1,3,3,2,4,3,5,5,4,4,0,0,1,125,1,2,3,0,4,17,5,18,33,49,65,6,19,81,97,7,34,113,20,50,129,145,161,8,35,66,177,193,21,82,209,240,36,51,98,114,130,9,10,22,23,24,25,26,37,38,39,40,41,42,52,53,54,55,56,57,58,67,68,69,70,71,72,73,74,83,84,85,86,87,88,89,90,99,100,101,102,103,104,105,106,115,116,117,118,119,120,121,122,131,132,133,134,135,136,137,138,146,147,148,149,150,151,152,153,154,162,163,164,165,166,167,168,169,170,178,179,180,181,182,183,184,185,186,194,195,196,197,198,199,200,201,202,210,211,212,213,214,215,216,217,218,225,226,227,228,229,230,231,232,233,234,241,242,243,244,245,246,247,248,249,250,255,196,0,31,1,0,3,1,1,1,1,1,1,1,1,1,0,0,0,0,0,1,2,3,4,5,6,7,8,9,10,255,196,0,181,17,0,2,1,2,4,4,3,4,7,5,4,4,0,1,2,119,0,1,2,3,17,4,5,33,49,6,18,65,81,7,97,113,19,34,50,129,8,20,66,145,161,177,193,9,35,51,82,240,21,98,114,209,10,22,36,52,225,37,241,23,24,25,26,38,39,40,41,42,53,54,55,56,57,58,67,68,69,70,71,72,73,74,83,84,85,86,87,88,89,90,99,100,101,102,103,104,105,106,115,116,117,118,119,120,121,122,130,131,132,133,134,135,136,137,138,146,147,148,149,150,151,152,153,154,162,163,164,165,166,167,168,169,170,178,179,180,181,182,183,184,185,186,194,195,196,197,198,199,200,201,202,210,211,212,213,214,215,216,217,218,226,227,228,229,230,231,232,233,234,242,243,244,245,246,247,248,249,250,255,218,0,12,3,1,0,2,17,3,17,0,63,0,247,122,40,162,179,52,63,255,217])
export function makeThumbnail(): Uint8Array { return THUMB_JPEG.slice() }

/* ---------- Parse HTML to runs ---------- */
export function parseHtmlToRuns(html: string | null | undefined): GnTextRun[] {
  if (!html) return []
  const runs: GnTextRun[] = []
  const decodeEnt = (s: string): string => String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
  const base: { bold: boolean; italic: boolean; underline: boolean; strike: boolean; color: string; size: number; align: string; list: string | null } = { bold: false, italic: false, underline: false, strike: false, color: '#000000', size: 24, align: 'left', list: null }
  let st: typeof base = { ...base }
  const stack: Array<typeof base> = []
  let cur = { text: '' }
  const snap = (): typeof base => ({ ...st })
  const flush = (): void => { const t = cur.text; if (t.trim()) runs.push({ text: t, bold: st.bold, italic: st.italic, underline: st.underline, strike: st.strike, color: st.color, size: st.size, align: st.align, list: st.list, font: 'Helvetica Neue' }); cur = { text: '' } }
  const styleOf = (tok: string): string => { const m = /style\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/.exec(tok); return ((m && (m[2] || m[3] || m[4] || '')) || '').toLowerCase() }
  const normColor = (s: string): string | null => { let m = /color\s*:\s*#([0-9a-f]{6})/.exec(s); if (m) return '#' + m[1]; m = /color\s*:\s*rgb\s*\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)/.exec(s); if (m) { const hx = (v: string): string => Math.min(255, Math.max(0, +v)).toString(16).padStart(2, '0'); return '#' + hx(m[1]!) + hx(m[2]!) + hx(m[3]!) } return null }
  for (const tok of String(html).split(/(<[^>]+>)/g)) {
    if (!tok) continue
    if (tok[0] !== '<') { cur.text += decodeEnt(tok); continue }
    const closing = tok[1] === '/'
    const name = (tok.replace(/[<>/]/g, '').split(/\s+/)[0] || '').toLowerCase()
    if (name === 'br') { cur.text += '\n'; continue }
    if (name === 'ul' || name === 'ol') { if (cur.text && !cur.text.endsWith('\n')) cur.text += '\n'; flush(); if (!closing) { stack.push(snap()); st.list = name === 'ol' ? 'numbered' : 'bullet' } else if (stack.length) { st = stack.pop()!; cur.text += '\n' } continue }
    if (name === 'p' || name === 'div' || name === 'li' || name === 'tr' || /^h[1-6]$/.test(name)) {
      if (!closing && cur.text && !cur.text.endsWith('\n')) cur.text += '\n'
      flush()
      if (!closing) { stack.push(snap()); const css = styleOf(tok); if (css) { const c = normColor(css); if (c) st.color = c; const ta = /text-align\s*:\s*(left|center|right)/.exec(css); if (ta) st.align = ta[1]!; const fs = /font-size\s*:\s*(\d+)\s*px/.exec(css); if (fs) st.size = Math.min(96, Math.max(8, +fs[1]!)) } if (name === 'h1') st.size = 40; else if (name === 'h2') st.size = 32; else if (name === 'h3') st.size = 28; if (name === 'li' && !st.list) st.list = 'bullet' }
      else if (stack.length) { st = stack.pop()!; cur.text += '\n' }
      continue
    }
    if (name === 'b' || name === 'strong' || name === 'i' || name === 'em' || name === 'u' || name === 's' || name === 'strike' || name === 'del' || name === 'span' || name === 'font') {
      if (!closing) {
        flush(); stack.push(snap())
        if (name === 'b' || name === 'strong') st.bold = true
        if (name === 'i' || name === 'em') st.italic = true
        if (name === 'u') st.underline = true
        if (name === 's' || name === 'strike' || name === 'del') st.strike = true
        const css = styleOf(tok)
        if (css) { const c = normColor(css); if (c) st.color = c; if (/font-weight\s*:\s*bold/.test(css)) st.bold = true; if (/font-style\s*:\s*italic/.test(css)) st.italic = true; if (/text-decoration\s*:[^;]*underline/.test(css)) st.underline = true; if (/text-decoration\s*:[^;]*line-through/.test(css)) st.strike = true; const fs = /font-size\s*:\s*(\d+)\s*px/.exec(css); if (fs) st.size = Math.min(96, Math.max(8, +fs[1]!)) }
      } else { flush(); if (stack.length) st = stack.pop()! }
      continue
    }
    // unbekannte Tags: Text behalten, Markup verwerfen
  }
  flush()
  return runs
}

