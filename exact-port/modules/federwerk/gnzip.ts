/* Federwerk – minimaler ZIP-Reader (stored + deflate), ohne Abhängigkeiten.
 *
 * TypeScript-ESM-Port von js/gnzip.js (GNZip). Rein, DOM-frei und
 * runtime-unabhängig: Deflate wird hier mit einem eigenen, kleinen
 * INFLATE-Decoder (RFC 1951) entpackt. Kein `DecompressionStream`, kein
 * `node:zlib`, kein WASM und keine npm-Abhängigkeit.
 *
 * Reicht für .goodnotes-Container (kein ZIP64, kein Split, kein
 * Verschlüsselung). Import-Dateien sind untrusted: harte Limits gegen
 * Zip-Bombs/Out-of-Bounds, null-Prototype-Objekt gegen __proto__-Einträge
 * im Archiv. CRC-32 wird – wie im Original – nicht validiert.
 */

export const LIMITS = {
  entries: 4096,
  totalUncompressed: 256 * 1024 * 1024,
  singleEntry: 64 * 1024 * 1024,
  ratio: 200,
  nameBytes: 1024,
} as const

/** Bytes, die readZip akzeptiert (ArrayBuffer, Uint8Array oder View). */
export type BinaryInput = Uint8Array | ArrayBuffer | ArrayBufferView

/** Entpackte ZIP-Einträge, Name -> Bytes. Null-Prototype im Original. */
export type ZipMembers = Record<string, Uint8Array>

function toBytes(input: BinaryInput): Uint8Array {
  if (input instanceof Uint8Array) return input
  if (input instanceof ArrayBuffer) return new Uint8Array(input)
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
  }
  throw new Error('ZIP: ungültiger Byte-Input')
}

function dv(data: Uint8Array, o: number, n: number): DataView {
  return new DataView(data.buffer, data.byteOffset + o, n)
}

function u32(data: Uint8Array, o: number): number {
  if (o < 0 || o + 4 > data.length) throw new Error('ZIP: Offset außerhalb der Datei')
  return dv(data, o, 4).getUint32(0, true)
}

function u16(data: Uint8Array, o: number): number {
  if (o < 0 || o + 2 > data.length) throw new Error('ZIP: Offset außerhalb der Datei')
  return dv(data, o, 2).getUint16(0, true)
}

function findEOCD(data: Uint8Array): number {
  for (let i = data.length - 22; i >= 0; i--) {
    if (data[i] === 0x50 && data[i + 1] === 0x4b && data[i + 2] === 0x05 && data[i + 3] === 0x06) return i
  }
  throw new Error('ZIP: EOCD nicht gefunden')
}

/* ---------- INFLATE (RFC 1951), LSB-first ---------- */

class BitReader {
  data: Uint8Array
  pos = 0
  bit = 0

  constructor(data: Uint8Array) {
    this.data = data
  }

  readBit(): number {
    if (this.pos >= this.data.length) throw new Error('ZIP: Deflate-Daten abgeschnitten')
    const b = (this.data[this.pos] >> this.bit) & 1
    this.bit++
    if (this.bit === 8) {
      this.bit = 0
      this.pos++
    }
    return b
  }

  readBits(n: number): number {
    let v = 0
    for (let i = 0; i < n; i++) v |= this.readBit() << i
    return v
  }

  align(): void {
    if (this.bit !== 0) {
      this.bit = 0
      this.pos++
    }
  }
}

interface Huffman {
  maxLen: number
  table: Array<Map<number, number>>
}

function buildHuffman(lengths: number[]): Huffman {
  let maxLen = 0
  for (const len of lengths) if (len > maxLen) maxLen = len
  const blCount = new Array<number>(maxLen + 1).fill(0)
  for (const len of lengths) if (len > 0) blCount[len]++
  const nextCode = new Array<number>(maxLen + 1).fill(0)
  let code = 0
  for (let bits = 1; bits <= maxLen; bits++) {
    code = (code + blCount[bits - 1]) << 1
    nextCode[bits] = code
  }
  const table: Array<Map<number, number>> = []
  for (let i = 0; i <= maxLen; i++) table.push(new Map<number, number>())
  for (let sym = 0; sym < lengths.length; sym++) {
    const len = lengths[sym]
    if (!len) continue
    table[len].set(nextCode[len]++, sym)
  }
  return { maxLen, table }
}

function decodeSymbol(br: BitReader, h: Huffman): number {
  let code = 0
  for (let len = 1; len <= h.maxLen; len++) {
    code = (code << 1) | br.readBit()
    const sym = h.table[len].get(code)
    if (sym !== undefined) return sym
  }
  throw new Error('ZIP: ungültiger Deflate-Huffman-Code')
}

const FIXED_LIT_TREE: Huffman = (() => {
  const lengths: number[] = []
  for (let i = 0; i < 144; i++) lengths.push(8)
  for (let i = 144; i < 256; i++) lengths.push(9)
  for (let i = 256; i < 280; i++) lengths.push(7)
  for (let i = 280; i < 288; i++) lengths.push(8)
  return buildHuffman(lengths)
})()

const FIXED_DIST_TREE: Huffman = buildHuffman(new Array<number>(32).fill(5))

const CODE_LENGTH_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]

const LENGTH_BASE = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31,
  35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258,
]
const LENGTH_EXTRA = [
  0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2,
  3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
]
const DIST_BASE = [
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193,
  257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
]
const DIST_EXTRA = [
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6,
  7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13,
]

class ByteSink {
  buf: Uint8Array
  len = 0
  limit: number

  constructor(limit: number) {
    this.limit = limit
    this.buf = new Uint8Array(Math.max(1, Math.min(limit, 4096)))
  }

  ensure(extra: number): void {
    const need = this.len + extra
    if (need > this.limit) throw new Error('ZIP: Entpackte Datei zu groß (Zip-Bomb?)')
    if (need <= this.buf.length) return
    let cap = this.buf.length
    while (cap < need) cap = Math.min(this.limit, cap * 2)
    if (cap < need) cap = need
    const next = new Uint8Array(cap)
    next.set(this.buf.subarray(0, this.len))
    this.buf = next
  }

  push(b: number): void {
    this.ensure(1)
    this.buf[this.len++] = b
  }

  copyBack(dist: number, length: number): void {
    if (dist <= 0 || dist > this.len) throw new Error('ZIP: Deflate-Distanz ungültig')
    this.ensure(length)
    for (let i = 0; i < length; i++) {
      this.buf[this.len] = this.buf[this.len - dist]
      this.len++
    }
  }

  finish(): Uint8Array {
    return this.buf.slice(0, this.len)
  }
}

function dynamicTrees(br: BitReader): { lit: Huffman; dist: Huffman } {
  const hlit = br.readBits(5) + 257
  const hdist = br.readBits(5) + 1
  const hclen = br.readBits(4) + 4

  const clLengths = new Array<number>(19).fill(0)
  for (let i = 0; i < hclen; i++) clLengths[CODE_LENGTH_ORDER[i]] = br.readBits(3)
  const clTree = buildHuffman(clLengths)

  const total = hlit + hdist
  const lengths: number[] = []
  while (lengths.length < total) {
    const sym = decodeSymbol(br, clTree)
    if (sym < 16) {
      lengths.push(sym)
    } else if (sym === 16) {
      if (!lengths.length) throw new Error('ZIP: Deflate-Code-Wiederholung ohne Vorgänger')
      const prev = lengths[lengths.length - 1]
      const rep = br.readBits(2) + 3
      for (let i = 0; i < rep; i++) lengths.push(prev)
    } else if (sym === 17) {
      const rep = br.readBits(3) + 3
      for (let i = 0; i < rep; i++) lengths.push(0)
    } else if (sym === 18) {
      const rep = br.readBits(7) + 11
      for (let i = 0; i < rep; i++) lengths.push(0)
    } else {
      throw new Error('ZIP: ungültiges Deflate-Code-Längen-Symbol')
    }
    if (lengths.length > total) throw new Error('ZIP: Deflate-Code-Längen zu lang')
  }

  return {
    lit: buildHuffman(lengths.slice(0, hlit)),
    dist: buildHuffman(lengths.slice(hlit)),
  }
}

/**
 * Entpackt einen rohen Deflate-Stream (RFC 1951). Synchron, rein.
 * `maxBytes` begrenzt die Ausgabe (Zip-Bomb-Schutz).
 */
export function inflateRaw(raw: Uint8Array, maxBytes?: number): Uint8Array {
  const limit = maxBytes || LIMITS.singleEntry
  const br = new BitReader(raw)
  const sink = new ByteSink(limit)
  let final = 0

  while (!final) {
    final = br.readBit()
    const type = br.readBits(2)

    if (type === 0) {
      br.align()
      if (br.pos + 4 > raw.length) throw new Error('ZIP: Deflate-Stored-Block abgeschnitten')
      const len = raw[br.pos] | (raw[br.pos + 1] << 8)
      const nlen = raw[br.pos + 2] | (raw[br.pos + 3] << 8)
      br.pos += 4
      if ((len ^ 0xffff) !== nlen) throw new Error('ZIP: Deflate-Stored-Länge ungültig')
      if (br.pos + len > raw.length) throw new Error('ZIP: Deflate-Stored-Daten abgeschnitten')
      sink.ensure(len)
      for (let i = 0; i < len; i++) sink.buf[sink.len++] = raw[br.pos + i]
      br.pos += len
    } else if (type === 1 || type === 2) {
      const trees = type === 1
        ? { lit: FIXED_LIT_TREE, dist: FIXED_DIST_TREE }
        : dynamicTrees(br)
      for (;;) {
        const sym = decodeSymbol(br, trees.lit)
        if (sym < 256) {
          sink.push(sym)
        } else if (sym === 256) {
          break
        } else if (sym >= 257 && sym <= 285) {
          const li = sym - 257
          const length = LENGTH_BASE[li] + br.readBits(LENGTH_EXTRA[li])
          const dsym = decodeSymbol(br, trees.dist)
          if (dsym < 0 || dsym >= DIST_BASE.length) throw new Error('ZIP: Deflate-Distanz-Symbol ungültig')
          const dist = DIST_BASE[dsym] + br.readBits(DIST_EXTRA[dsym])
          sink.copyBack(dist, length)
        } else {
          throw new Error('ZIP: Deflate-Längen-Symbol ungültig')
        }
      }
    } else {
      throw new Error('ZIP: Deflate-Blocktyp ungültig')
    }
  }

  return sink.finish()
}

/* ---------- ZIP-Reader ---------- */

const CTRL_NAME = /[\u0000-\u001f\u007f]/

function safeName(name: unknown): string | null {
  const n = String(name || '').replace(/\\/g, '/')
  if (!n || n.length > LIMITS.nameBytes) return null
  if (n.charAt(0) === '/' || /^[a-z]:/i.test(n)) return null
  if (n.split('/').some((seg) => seg === '..')) return null
  if (CTRL_NAME.test(n)) return null
  return n
}

/**
 * Liest ein ZIP-Archiv (stored oder deflate) in eine Namens->Bytes-Map.
 * Wie im Original asynchron (Aufrufer awaiten), damit sich die Signatur
 * nicht ändert; die Arbeit selbst ist synchron und rein.
 */
export async function readZip(bytes: BinaryInput): Promise<ZipMembers> {
  const data = toBytes(bytes)
  if (data.length < 22) throw new Error('ZIP: Datei zu klein')
  const eocd = findEOCD(data)
  const count = u16(data, eocd + 10)
  const cdOff = u32(data, eocd + 16)
  if (count > LIMITS.entries) throw new Error('ZIP: Zu viele Einträge (' + count + ')')
  if (cdOff >= data.length) throw new Error('ZIP: Central Directory außerhalb der Datei')
  const out: ZipMembers = Object.create(null)
  let total = 0
  let p = cdOff
  for (let i = 0; i < count; i++) {
    if (u32(data, p) !== 0x02014b50) throw new Error('ZIP: Central Directory korrupt')
    const method = u16(data, p + 10)
    const cSize = u32(data, p + 20)
    const uSize = u32(data, p + 24)
    const nameLen = u16(data, p + 28)
    const extraLen = u16(data, p + 30)
    const comLen = u16(data, p + 32)
    const entryBytes = 46 + nameLen + extraLen + comLen
    if (p + entryBytes > data.length) throw new Error('ZIP: Central Directory abgeschnitten')
    const nameBytes = data.subarray(p + 46, p + 46 + nameLen)
    const rawName = new TextDecoder().decode(nameBytes)
    const name = safeName(rawName)
    if (name === null) {
      p += entryBytes
      continue
    }
    const lho = u32(data, p + 42)
    if (u32(data, lho) !== 0x04034b50) throw new Error('ZIP: Local Header korrupt (' + name + ')')
    const lhNameLen = u16(data, lho + 26)
    const lhExtraLen = u16(data, lho + 28)
    const start = lho + 30 + lhNameLen + lhExtraLen
    if (start + cSize > data.length) throw new Error('ZIP: Datenbereich abgeschnitten (' + name + ')')
    if (name.endsWith('/')) {
      p += entryBytes
      continue
    }
    if (method !== 0 && method !== 8) throw new Error('ZIP: Kompressionsmethode ' + method + ' nicht unterstützt')
    if (uSize > LIMITS.singleEntry) throw new Error('ZIP: Eintrag zu groß (' + name + ')')
    if (cSize > 0 && uSize / cSize > LIMITS.ratio && uSize > 4 * 1024 * 1024) {
      throw new Error('ZIP: Verdächtiges Kompressionsverhältnis (' + name + ')')
    }
    total += uSize
    if (total > LIMITS.totalUncompressed) throw new Error('ZIP: Entpackte Gesamtgröße zu groß')
    const raw = data.subarray(start, start + cSize)
    out[name] = method === 0 ? raw.slice() : inflateRaw(raw, LIMITS.singleEntry - (total - uSize))
    if (out[name].length > LIMITS.singleEntry) throw new Error('ZIP: Entpackter Eintrag zu groß (' + name + ')')
    p += entryBytes
  }
  return out
}

/** Vollständige API (Parität zu `window.GNZip` / CommonJS-Export). */
export const GNZip = {
  readZip,
  inflateRaw,
  LIMITS,
}

export default GNZip
