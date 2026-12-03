// Federwerk – Sanitizer (DOM-frei, TypeScript-ESM, keine Abhängigkeiten).
//
// Port von js/sanitize.js (GrimoireSanitize) OHNE DOMParser/DOM:
// Sandboxed Exact-Apps laufen in einer TS-Umgebung mit WebWorker-Typen und
// haben KEIN `document`, KEIN `DOMParser`, KEINE DOM-`Node`s. Dieses Modul
// implementiert Sanitizing selbst:
//   1. ein kleiner HTML-Tokenizer (`parseHtml`) baut einen eigenen Baum,
//   2. ein Allowlist-Filter (`sanitizeChildren`/`sanitizeElement`) spiegelt
//      die Original-Logik (DROP_TAGS entfernen, unbekannte Tags unwrap,
//      exakt dieselbe Attribut-/URL-/Style-/Class-Regeln),
//   3. ein Serializer (`serializeNodes`) escaped Text + Attributwerte neu,
//      sodass die Ausgabe sicher ist und ein erneutes Parsen nicht aus
//      Attributen/Text ausbrechen kann.
//
// Öffentliche API (wie Original, plus `sanitize`):
//   sanitizeHtml, sanitize, safeUrl, cleanStyle, cleanClass, sanitizeText,
//   TAGS, DROP_TAGS, clearSanitizeCache, isAllowedTag, isDropTag, isAllowedAttr
//
// Keine DOM-Referenzen (kein document/DOMParser/HTMLElement/Node/...).

// ---------------------------------------------------------------------------
// Allowlisten (EXAKT wie js/sanitize.js)
// ---------------------------------------------------------------------------

/** Erlaubte Elemente (1 = erlaubt). Exakt wie Original `TAGS`. */
export const TAGS: Readonly<Record<string, 1>> = Object.freeze({
  a: 1, b: 1, big: 1, blockquote: 1, br: 1, code: 1, del: 1, details: 1, div: 1,
  em: 1, font: 1, h1: 1, h2: 1, h3: 1, h4: 1, h5: 1, h6: 1, hr: 1, i: 1,
  img: 1, input: 1, ins: 1, li: 1, mark: 1, ol: 1, p: 1, pre: 1, s: 1,
  small: 1, span: 1, strike: 1, strong: 1, sub: 1, summary: 1, sup: 1,
  table: 1, tbody: 1, td: 1, tfoot: 1, th: 1, thead: 1, tr: 1, u: 1, ul: 1
})

/** Elemente, die KOMPLETT inkl. Inhalt entfernt werden. Exakt wie Original `DROP_TAGS`. */
export const DROP_TAGS: Readonly<Record<string, 1>> = Object.freeze({
  script: 1, style: 1, iframe: 1, frame: 1, frameset: 1, object: 1, embed: 1,
  applet: 1, link: 1, meta: 1, base: 1, form: 1, svg: 1, math: 1, template: 1,
  noscript: 1, title: 1, head: 1, html: 1, body: 1, portal: 1, audio: 1,
  video: 1, source: 1, track: 1, canvas: 1, marquee: 1, dialog: 1, slot: 1
})

/** Attribute auf jedem erlaubten Element. */
const GLOBAL_ATTRS: Readonly<Record<string, 1>> = Object.freeze({
  class: 1, title: 1, style: 1, dir: 1, lang: 1,
  'data-fold': 1, 'data-marker': 1, 'data-lang': 1
})

/** Zusätzliche Attribute pro Element. */
const TAG_ATTRS: Readonly<Record<string, Readonly<Record<string, 1>>>> = Object.freeze({
  a: Object.freeze({ href: 1, target: 1, rel: 1 }),
  img: Object.freeze({ src: 1, alt: 1, width: 1, height: 1, loading: 1 }),
  input: Object.freeze({ type: 1, checked: 1, disabled: 1 }),
  font: Object.freeze({ color: 1, face: 1, size: 1 }),
  td: Object.freeze({ colspan: 1, rowspan: 1 }),
  th: Object.freeze({ colspan: 1, rowspan: 1 }),
  ol: Object.freeze({ start: 1, type: 1 }),
  li: Object.freeze({ value: 1 })
})

const URL_ATTRS: ReadonlySet<string> = new Set(['href', 'src'])
const NUM_ATTRS: ReadonlySet<string> = new Set([
  'width', 'height', 'colspan', 'rowspan', 'start', 'value', 'size'
])

/** Erlaubte CSS-Properties in `style`. */
const STYLE_PROPS: Readonly<Record<string, 1>> = Object.freeze({
  color: 1, 'background-color': 1, 'font-size': 1, 'font-family': 1,
  'font-style': 1, 'font-weight': 1, 'text-align': 1, 'text-decoration': 1,
  'text-decoration-line': 1, 'line-height': 1, 'margin-left': 1,
  'margin-right': 1, 'text-indent': 1, 'letter-spacing': 1
})

// ---------------------------------------------------------------------------
// Regexes (EXAKT wie Original)
// ---------------------------------------------------------------------------

const SCHEMES = /^(?:https?|mailto|tel|blob|ftp)$/i
const DATA_IMAGE = /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp|x-icon)[;,]/i
const CONTROL = /[\u0000-\u0020\u007f\u00a0\u2028\u2029\ufeff]/g
const UNSAFE_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g
const CLASS_OK = /^[A-Za-z0-9_ -]+$/
const STYLE_VALUE_OK = /^[A-Za-z0-9#%.,()'" -]+$/
const STYLE_VALUE_BAD = /(?:url\(|expression\(|javascript:|@import|\\)/i
const SCHEME_RE = /^([a-z][a-z0-9+.-]*):/i
const NUM_RE = /^\d{1,5}$/

// ---------------------------------------------------------------------------
// Kleine Prädikate
// ---------------------------------------------------------------------------

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key)
}

/** `isAllowedTag`. */
export function isAllowedTag(name: string): boolean {
  const n = String(name || '').toLowerCase()
  return hasOwn(TAGS, n) && TAGS[n] === 1
}

/** `isDropTag`. */
export function isDropTag(name: string): boolean {
  const n = String(name || '').toLowerCase()
  return hasOwn(DROP_TAGS, n) && DROP_TAGS[n] === 1
}

/** `isAllowedAttr` – exakt wie Original. */
export function isAllowedAttr(tag: string, name: string): boolean {
  const n = String(name || '').toLowerCase()
  if (n.slice(0, 2) === 'on') return false
  if (n.slice(0, 5) === 'data-') return hasOwn(GLOBAL_ATTRS, n) && GLOBAL_ATTRS[n] === 1
  if (hasOwn(GLOBAL_ATTRS, n) && GLOBAL_ATTRS[n] === 1) return true
  const perTag = hasOwn(TAG_ATTRS, tag) ? TAG_ATTRS[tag] : undefined
  return !!perTag && hasOwn(perTag, n) && perTag[n] === 1
}

// ---------------------------------------------------------------------------
// URL-Regeln (EXAKT wie Original `safeUrl`)
// ---------------------------------------------------------------------------

/**
 * `safeUrl(value, allowDataImage)`.
 * - `raw` unverändert zurück, wenn sicher; sonst `''`.
 * - Steuerzeichen/Leerraum werden für die Schema-Prüfung entfernt (nur Probe).
 * - `#...`-Fragmente erlaubt; sonst Schema `https|http|mailto|tel|blob|ftp`
 *   oder (bei `allowDataImage`, nur für `img src`) `data:image/{png,jpeg,jpg,
 *   gif,webp,avif,bmp,x-icon}`; relativer/absoluter Pfad ohne Schema erlaubt.
 */
export function safeUrl(value: string | null | undefined, allowDataImage?: boolean): string {
  const raw = String(value == null ? '' : value)
  if (!raw) return ''
  const probe = raw.replace(CONTROL, '')
  if (probe.charAt(0) === '#') return raw
  const m = SCHEME_RE.exec(probe)
  if (!m) return raw
  const scheme = (m[1] ?? '').toLowerCase()
  if (SCHEMES.test(scheme)) return raw
  if (allowDataImage && DATA_IMAGE.test(probe)) return raw
  return ''
}

// ---------------------------------------------------------------------------
// Style-Regeln (EXAKT wie Original `cleanStyle`)
// ---------------------------------------------------------------------------

/** `cleanStyle` – max. 12 `prop:val`, nur STYLE_PROPS, sichere Werte. */
export function cleanStyle(value: string | null | undefined): string {
  const parts = String(value == null ? '' : value).split(';')
  const out: string[] = []
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i] ?? ''
    const ix = part.indexOf(':')
    if (ix < 0) continue
    const prop = part.slice(0, ix).trim().toLowerCase()
    const val = part.slice(ix + 1).trim()
    if (!hasOwn(STYLE_PROPS, prop) || STYLE_PROPS[prop] !== 1) continue
    if (!val) continue
    if (STYLE_VALUE_BAD.test(val)) continue
    if (!STYLE_VALUE_OK.test(val)) continue
    out.push(prop + ':' + val)
    if (out.length >= 12) break
  }
  return out.join(';')
}

/** `cleanClass`. */
export function cleanClass(value: string | null | undefined): string {
  const v = String(value || '')
  return CLASS_OK.test(v) ? v : ''
}

/** `sanitizeText` – Steuerzeichen raus, max. 20000 Zeichen. */
export function sanitizeText(value: string | null | undefined): string {
  return String(value == null ? '' : value).replace(UNSAFE_CHARS, '').slice(0, 20000)
}

// ---------------------------------------------------------------------------
// Entity-Decoding (HTML-Named + numerische Referenzen, EIN Pass)
// ---------------------------------------------------------------------------
// Original verlässt sich auf DOMParser, der `&...;` in Text/Attributwerten
// dekodiert, BEVOR URL/Style/Class-Regeln laufen. Ohne DOM dekodieren wir
// selbst – genau einmal – damit z.B. `jav&#x61;script:` korrekt abgelehnt
// wird. Erneutes Scannen erfolgt nicht; die Serialisierung escaped `&`.
// `&` im Output wird immer als `&amp;` ausgegeben → Re-Parsing ist sicher.

const NAMED_ENTITIES: Readonly<Record<string, string>> = Object.freeze({
  amp: '&', AMP: '&', Amp: '&',
  lt: '<', LT: '<', Lt: '<',
  gt: '>', GT: '>', Gt: '>',
  quot: '"', QUOT: '"', Quot: '"',
  apos: "'",
  nbsp: '\u00a0', NBSP: '\u00a0',
  Tab: '\t', NewLine: '\n',
  colon: ':', semi: ';', sol: '/', bsol: '\\',
  num: '#', dollar: '$', percnt: '%', ast: '*', midast: '*',
  plus: '+', equals: '=', comma: ',', period: '.', excl: '!', quest: '?',
  lpar: '(', rpar: ')', lbrack: '[', rbrack: ']', lsqb: '[', rsqb: ']',
  lbrace: '{', rbrace: '}', lcub: '{', rcub: '}',
  verbar: '|', vert: '|', VerticalLine: '|',
  grave: '`', tilde: '~',
  copy: '©', COPY: '©', reg: '®', REG: '®', trade: '™', TRADE: '™',
  hellip: '…', mdash: '—', ndash: '–', horbar: '―',
  lsquo: '‘', rsquo: '’', sbquo: '‚', ldquo: '“', rdquo: '”', bdquo: '„',
  laquo: '«', raquo: '»', lsaquo: '‹', rsaquo: '›',
  times: '×', divide: '÷', plusmn: '±', deg: '°', micro: 'µ', para: '¶',
  sect: '§', middot: '·', bull: '•', dagger: '†', Dagger: '‡',
  prime: '′', Prime: '″', oline: '‾', frasl: '⁄', euro: '€',
  pound: '£', yen: '¥', cent: '¢', curren: '¤', brvbar: '¦', uml: '¨',
  ordf: 'ª', ordm: 'º', iexcl: '¡', iquest: '¿', szlig: 'ß', shy: '­',
  macr: '¯', acute: '´', cedil: '¸',
  not: '¬', NOT: '¬',
  agrave: 'à', aacute: 'á', acirc: 'â', atilde: 'ã', auml: 'ä', aring: 'å',
  aelig: 'æ', ccedil: 'ç', egrave: 'è', eacute: 'é', ecirc: 'ê', euml: 'ë',
  igrave: 'ì', iacute: 'í', icirc: 'î', iuml: 'ï', eth: 'ð', ntilde: 'ñ',
  ograve: 'ò', oacute: 'ó', ocirc: 'ô', otilde: 'õ', ouml: 'ö', oslash: 'ø',
  ugrave: 'ù', uacute: 'ú', ucirc: 'û', uuml: 'ü', yacute: 'ý', thorn: 'þ',
  yuml: 'ÿ',
  Agrave: 'À', Aacute: 'Á', Acirc: 'Â', Atilde: 'Ã', Auml: 'Ä', Aring: 'Å',
  AElig: 'Æ', Ccedil: 'Ç', Egrave: 'È', Eacute: 'É', Ecirc: 'Ê', Euml: 'Ë',
  Igrave: 'Ì', Iacute: 'Í', Icirc: 'Î', Iuml: 'Ï', ETH: 'Ð', Ntilde: 'Ñ',
  Ograve: 'Ò', Oacute: 'Ó', Ocirc: 'Ô', Otilde: 'Õ', Ouml: 'Ö', Oslash: 'Ø',
  Ugrave: 'Ù', Uacute: 'Ú', Ucirc: 'Û', Uuml: 'Ü', Yacute: 'Ý', THORN: 'Þ',
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', theta: 'θ',
  lambda: 'λ', mu: 'μ', pi: 'π', sigma: 'σ', phi: 'φ', omega: 'ω',
  Omega: 'Ω', Delta: 'Δ', Sigma: 'Σ', Pi: 'Π', Phi: 'Φ',
  infin: '∞', ne: '≠', le: '≤', ge: '≥', minus: '−', lowbar: '_',
  commat: '@', ldots: '…'
})

// Legacy-Namen, die auch OHNE `;` dekodiert werden (HTML5-Legacy-Subset).
const LEGACY_NO_SEMICOLON: ReadonlySet<string> = new Set([
  'amp', 'AMP', 'lt', 'LT', 'gt', 'GT', 'quot', 'QUOT', 'nbsp', 'NBSP',
  'copy', 'COPY', 'reg', 'REG', 'not', 'NOT', 'macr', 'shy', 'deg', 'middot'
])

const ENTITY_PATTERN =
  /&(#[xX][0-9a-fA-F]+;?|#[0-9]+;?|[a-zA-Z][a-zA-Z0-9]*;?)/g

function codePointFromNumeric(cp: number): string {
  if (!isFinite(cp) || cp === 0) return '\uFFFD'
  if (cp > 0x10ffff) return '\uFFFD'
  if (cp >= 0xd800 && cp <= 0xdfff) return '\uFFFD'
  try {
    return String.fromCodePoint(cp)
  } catch {
    return '\uFFFD'
  }
}

/** Einmaliges Entity-Decoding. */
export function decodeEntities(s: string): string {
  if (s.indexOf('&') === -1) return s
  return s.replace(ENTITY_PATTERN, (match: string, body: string): string => {
    if (body.charCodeAt(0) === 35 /* # */) {
      let hex = false
      let num = body.slice(1)
      if (num.charAt(0) === 'x' || num.charAt(0) === 'X') {
        hex = true
        num = num.slice(1)
      }
      if (num.endsWith(';')) num = num.slice(0, -1)
      if (num === '') return match
      const cp = parseInt(num, hex ? 16 : 10)
      if (isNaN(cp)) return match
      return codePointFromNumeric(cp)
    }
    const hasSemi = body.endsWith(';')
    const name = hasSemi ? body.slice(0, -1) : body
    if (hasOwn(NAMED_ENTITIES, name)) {
      if (!hasSemi && !LEGACY_NO_SEMICOLON.has(name)) return match
      const val = NAMED_ENTITIES[name]
      return val === undefined ? match : val
    }
    return match
  })
}

// ---------------------------------------------------------------------------
// Eigener Baum (KEINE DOM-Knoten)
// ---------------------------------------------------------------------------

interface SanAttr { name: string; value: string }
interface SanText { kind: 'text'; text: string }
interface SanElement { kind: 'element'; tag: string; attrs: SanAttr[]; children: SanNode[] }
type SanNode = SanText | SanElement

// HTML-Void-Elemente (werden nie auf den Stack gelegt, kein End-Tag).
const VOID_ELEMENTS: ReadonlySet<string> = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr'
])

// Elemente mit Raw-Text/RCDATA-Inhalt (Schutz vor Markup-Breakout).
const RAW_TEXT_ELEMENTS: ReadonlySet<string> = new Set([
  'script', 'style', 'iframe', 'noembed', 'noframes', 'noscript',
  'xmp', 'title', 'textarea'
])
// RCDATA: Entities werden dekodiert (Raw-Text-Elemente sonst nicht).
const RCDATA_ELEMENTS: ReadonlySet<string> = new Set(['title', 'textarea'])

// `plaintext`: Rest der Eingabe ist reiner Text.
const PLAINTEXT_ELEMENT = 'plaintext'

const SPACE_RE = /[ \t\n\f\r]/
function isSpace(c: string): boolean { return c !== '' && SPACE_RE.test(c) }
function isAsciiLetter(c: string): boolean {
  return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')
}
function escapeRegExp(s: string): string { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') }

// ---------------------------------------------------------------------------
// HTML-Tokenizer
// ---------------------------------------------------------------------------

function normalizeInput(src: string): string {
  // HTML5: CRLF/CR → LF; NUL → U+FFFD.
  return src.replace(/\r\n?/g, '\n').replace(/\u0000/g, '\uFFFD')
}

/** Index nach dem nächsten `>` (quotes in Attributwerten werden respektiert). */
function scanToTagEnd(s: string, from: number): number {
  const len = s.length
  let i = from
  let quote = ''
  while (i < len) {
    const c = s.charAt(i)
    if (quote !== '') {
      if (c === quote) quote = ''
    } else if (c === '"' || c === "'") {
      quote = c
    } else if (c === '>') {
      return i + 1
    }
    i++
  }
  return len
}

/** Kommentare/`<!...`/`<![CDATA[...` überspringen (nichts wird ausgegeben). */
function skipBang(s: string, start: number): number {
  const len = s.length
  if (s.startsWith('<!--', start)) {
    const end = s.indexOf('-->', start + 4)
    if (end !== -1) return end + 3
    // Konservativ: `--!>` als Ende akzeptieren; sonst bis Ende.
    const bangEnd = s.indexOf('--!>', start + 4)
    if (bangEnd !== -1) return bangEnd + 4
    return len
  }
  return scanToTagEnd(s, start + 2)
}

interface ParsedTag { name: string; attrs: SanAttr[]; selfClosing: boolean; end: number; complete: boolean }

function parseTag(s: string, start: number): ParsedTag {
  const len = s.length
  let i = start + 1
  const nameStart = i
  while (i < len && !isSpace(s.charAt(i)) && s.charAt(i) !== '/' && s.charAt(i) !== '>') i++
  const name = s.slice(nameStart, i).toLowerCase()
  const attrs: SanAttr[] = []
  const seen = new Set<string>()
  let selfClosing = false
  // HTML5: EOF in einem Tag OHNE `>` → kein Token (unvollständiges Tag fällt weg).
  let complete = false

  while (i < len) {
    while (i < len && isSpace(s.charAt(i))) i++
    if (i >= len) break
    let c = s.charAt(i)
    if (c === '>') { i++; complete = true; break }
    if (c === '/') {
      if (s.charAt(i + 1) === '>') { selfClosing = true; complete = true; i += 2; break }
      i++
      continue
    }
    const anStart = i
    while (i < len) {
      c = s.charAt(i)
      if (isSpace(c) || c === '=' || c === '/' || c === '>') break
      i++
    }
    const attrName = s.slice(anStart, i).toLowerCase()
    let j = i
    while (j < len && isSpace(s.charAt(j))) j++
    let value = ''
    if (s.charAt(j) === '=') {
      j++
      while (j < len && isSpace(s.charAt(j))) j++
      const q = s.charAt(j)
      if (q === '"' || q === "'") {
        const end = s.indexOf(q, j + 1)
        if (end === -1) { value = s.slice(j + 1); j = len } else { value = s.slice(j + 1, end); j = end + 1 }
      } else {
        let k = j
        while (k < len && !isSpace(s.charAt(k)) && s.charAt(k) !== '>') k++
        value = s.slice(j, k)
        j = k
      }
    }
    i = j
    if (attrName !== '' && !seen.has(attrName)) {
      seen.add(attrName)
      attrs.push({ name: attrName, value: decodeEntities(value) })
    }
  }
  return { name, attrs, selfClosing, end: i, complete }
}

function findRawClose(s: string, name: string, from: number): number {
  const re = new RegExp('</' + escapeRegExp(name) + '(?=[\\s/>])', 'i')
  const rest = s.slice(from)
  const m = re.exec(rest)
  if (!m) return -1
  return from + m.index
}

function closeElement(stack: SanElement[], name: string): void {
  if (VOID_ELEMENTS.has(name)) return
  for (let k = stack.length - 1; k >= 1; k--) {
    if (stack[k]?.tag === name) { stack.length = k; return }
  }
}

// Modus-Auto-Closing (kleiner, sicherer Subset von HTML5-Implied-End-Tags).
function autoClose(stack: SanElement[], name: string): void {
  switch (name) {
    case 'a': closeElement(stack, 'a'); break
    case 'li': closeElement(stack, 'li'); break
    case 'td': case 'th':
      closeElement(stack, 'td'); closeElement(stack, 'th'); break
    case 'tr':
      closeElement(stack, 'td'); closeElement(stack, 'th'); closeElement(stack, 'tr'); break
    case 'thead': case 'tbody': case 'tfoot':
      closeElement(stack, 'td'); closeElement(stack, 'th'); closeElement(stack, 'tr')
      closeElement(stack, 'thead'); closeElement(stack, 'tbody'); closeElement(stack, 'tfoot')
      break
    case 'p': closeElement(stack, 'p'); break
    default: break
  }
}

/** Baut einen eigenen Baum. Keine DOM-Referenzen. */
function parseHtml(src: string): SanElement {
  const s = normalizeInput(src)
  const len = s.length
  const root: SanElement = { kind: 'element', tag: '#root', attrs: [], children: [] }
  const stack: SanElement[] = [root]
  let buf = ''
  let i = 0

  const push = (n: SanNode): void => { stack[stack.length - 1]!.children.push(n) }
  const flush = (): void => {
    if (buf !== '') { push({ kind: 'text', text: decodeEntities(buf) }); buf = '' }
  }

  while (i < len) {
    const ch = s.charAt(i)
    if (ch !== '<') { buf += ch; i++; continue }

    const next = s.charAt(i + 1)

    if (next === '!') { flush(); i = skipBang(s, i); continue }
    if (next === '?') { flush(); i = scanToTagEnd(s, i + 2); continue }

    if (next === '/') {
      flush()
      const after = i + 2
      const c = s.charAt(after)
      if (isAsciiLetter(c)) {
        let j = after + 1
        while (j < len && !isSpace(s.charAt(j)) && s.charAt(j) !== '>' && s.charAt(j) !== '/') j++
        const name = s.slice(after, j).toLowerCase()
        j = scanToTagEnd(s, j)
        closeElement(stack, name)
        i = j
      } else {
        i = scanToTagEnd(s, after)
      }
      continue
    }

    if (isAsciiLetter(next)) {
      flush()
      const tag = parseTag(s, i)
      const name = tag.name
      i = tag.end
      if (!tag.complete) { i = len; break }   // unvollständiges Tag: verwerfen
      autoClose(stack, name)
      const el: SanElement = { kind: 'element', tag: name, attrs: tag.attrs, children: [] }
      push(el)

      if (name === PLAINTEXT_ELEMENT) {
        const rest = s.slice(i)
        if (rest !== '') el.children.push({ kind: 'text', text: rest })
        i = len
        continue
      }

      if (RAW_TEXT_ELEMENTS.has(name)) {
        // Raw-Text/RCDATA: self-closing wird in HTML für diese Elemente
        // ignoriert; Inhalt wird NICHT als Markup geparst.
        const close = findRawClose(s, name, i)
        const rawEnd = close === -1 ? len : close
        const rawText = s.slice(i, rawEnd)
        if (rawText !== '') {
          el.children.push({
            kind: 'text',
            text: RCDATA_ELEMENTS.has(name) ? decodeEntities(rawText) : rawText
          })
        }
        if (close === -1) { i = len } else { i = scanToTagEnd(s, close + 2 + name.length) }
        continue
      }

      // HTML: Self-Closing wird für Nicht-Void-Elemente ignoriert (nur
      // Void-Elemente sind implizit geschlossen); in Foreign Content
      // (svg/math, beide ohnehin DROP_TAGS) ist `/>` hingegen wirksam.
      // Raw-Text-Elemente wurden oben behandelt; `plaintext` ist EOF-terminiert.
      if (VOID_ELEMENTS.has(name)) continue
      if (tag.selfClosing && (name === 'svg' || name === 'math')) continue
      stack.push(el)
      continue
    }

    // `<` gefolgt von sonstwas → literal `<` (Text).
    buf += '<'
    i++
  }

  flush()
  return root
}

// ---------------------------------------------------------------------------
// Allowlist-Filter (EXAKT wie Original `sanitizeTree`/`sanitizeElement`)
// ---------------------------------------------------------------------------

function getRawAttr(el: SanElement, name: string): string | undefined {
  for (const a of el.attrs) if (a.name === name) return a.value
  return undefined
}

function getOutAttr(list: SanAttr[], name: string): string | undefined {
  for (const a of list) if (a.name === name) return a.value
  return undefined
}

function setAttr(list: SanAttr[], name: string, value: string): void {
  for (const a of list) { if (a.name === name) { a.value = value; return } }
  list.push({ name, value })
}

function sanitizeElement(el: SanElement, kids: SanNode[]): SanElement | null {
  const tag = el.tag

  // Original: `<input>` ohne type=checkbox wird komplett entfernt (RAW-Wert,
  // VOR Attributfilterung; in DOM bereits Entity-dekodiert).
  if (tag === 'input') {
    const t = getRawAttr(el, 'type')
    if ((t === undefined ? '' : t).toLowerCase() !== 'checkbox') return null
  }

  const out: SanAttr[] = []
  for (const a of el.attrs) {
    const name = a.name.toLowerCase()
    let val = a.value
    if (!isAllowedAttr(tag, name)) continue

    if (name === 'style') {
      val = cleanStyle(val)
      if (val === '') continue
      setAttr(out, name, val)
      continue
    }
    if (name === 'class') {
      val = cleanClass(val)
      if (val === '') continue
      setAttr(out, name, val)
      continue
    }
    if (URL_ATTRS.has(name)) {
      val = safeUrl(val, name === 'src' && tag === 'img')
      if (val === '') continue
      setAttr(out, name, val)
      continue
    }
    if (NUM_ATTRS.has(name)) {
      val = val.trim()
      if (!NUM_RE.test(val)) continue
      setAttr(out, name, val)
      continue
    }
    if (name === 'target') {
      setAttr(out, name, val === '_blank' ? '_blank' : '_self')
      continue
    }
    if (name === 'rel') {
      setAttr(out, name, 'noopener noreferrer nofollow')
      continue
    }
    if (name === 'type') {
      setAttr(out, name, val.toLowerCase() === 'checkbox' ? 'checkbox' : 'text')
      continue
    }
    setAttr(out, name, val)
  }

  if (tag === 'input') setAttr(out, 'disabled', 'disabled')
  if (tag === 'a' && getOutAttr(out, 'target') === '_blank') {
    setAttr(out, 'rel', 'noopener noreferrer nofollow')
  }

  return { kind: 'element', tag, attrs: out, children: kids }
}

function sanitizeChildren(children: SanNode[]): SanNode[] {
  const out: SanNode[] = []
  for (const child of children) {
    if (child.kind === 'text') { out.push(child); continue }
    const tag = child.tag
    if (isDropTag(tag)) continue                    // `el.remove()`
    const kids = sanitizeChildren(child.children)
    if (!isAllowedTag(tag)) { out.push(...kids); continue } // `unwrap`
    const safe = sanitizeElement(child, kids)
    if (safe !== null) out.push(safe)
  }
  return out
}

// ---------------------------------------------------------------------------
// Serializer (escaped, sicher; keine DOM-`innerHTML`)
// ---------------------------------------------------------------------------

function escapeText(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\u00a0/g, '&nbsp;')
}

function escapeAttr(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/\u00a0/g, '&nbsp;')
}

function serializeElement(el: SanElement): string {
  const tag = el.tag
  let s = '<' + tag
  for (const a of el.attrs) s += ' ' + a.name + '="' + escapeAttr(a.value) + '"'
  s += '>'
  if (VOID_ELEMENTS.has(tag)) return s
  s += serializeNodes(el.children)
  s += '</' + tag + '>'
  return s
}

function serializeNodes(nodes: SanNode[]): string {
  let out = ''
  for (const n of nodes) out += n.kind === 'text' ? escapeText(n.text) : serializeElement(n)
  return out
}

// ---------------------------------------------------------------------------
// sanitizeHtml + Memo (EXAKT wie Original, DOM-frei) + sanitize
// ---------------------------------------------------------------------------

function sanitizeUncached(src: string): string {
  const root = parseHtml(src)
  return serializeNodes(sanitizeChildren(root.children))
}

// Memo fuer sanitizeHtml(); LRU mit harter Obergrenze, `clearSanitizeCache`.
const memo = new Map<string, string>()
const MEMO_MAX = 400

/** Cache leeren. */
export function clearSanitizeCache(): void { memo.clear() }

/** `sanitizeHtml(html)`. */
export function sanitizeHtml(html: string | null | undefined): string {
  if (html == null) return ''
  const src = String(html)
  if (src === '') return ''
  // Fast path wie Original: kein `<`/`>` → unverändert.
  if (src.indexOf('<') === -1 && src.indexOf('>') === -1) return src
  if (memo.has(src)) {
    const hit = memo.get(src) as string
    memo.delete(src)        // LRU: Treffer ans Ende schieben
    memo.set(src, hit)
    return hit
  }
  const out = sanitizeUncached(src)
  if (memo.size >= MEMO_MAX) memo.clear()
  memo.set(src, out)
  return out
}

/** Alias-Export: `sanitize(html)` = `sanitizeHtml(html)`. */
export function sanitize(html: string | null | undefined): string {
  return sanitizeHtml(html)
}
