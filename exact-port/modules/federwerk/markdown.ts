// Federwerk Markdown light – OFM-Subset ohne Dependencies, ohne Build.
//
// Port von js/markdown.js (GrimoireMarkdown 'Federwerk Markdown light')
// nach TypeScript-ESM. Reine Funktionen, bewusst ohne Browser-APIs /
// DOM / Node-APIs: arbeitet auf Strings, kein Eval, kein Crash bei
// kaputter Syntax (Plain-Text-Fallback).
//
// mdToHtml: Markdown-Quelle -> HTML (h1-h3, bold, italic, strike,
//   ul/ol, Links/Autolinks, Code, ==highlight==, %%Kommentar%% (unsichtbar),
//   [[Wikilinks]] (als Text erhalten), Tasks "- [ ]", Callouts "> [!note]").
//   Ausgabe ist Sanitizer-sicher: besteht `sanitize` aus
//   modules/federwerk/sanitize.ts (Allowlist-Tags/Attribute, safeUrl,
//   escapeText/escapeAttr); URLs sind bereits mit `safeUrl` gefiltert.
// htmlToMd: Editor-HTML (contenteditable) -> Markdown-Quelle.
// isMarkdown: Heuristik, ob ein String Markdown-Quelle ist (HTML -> false,
//   damit alte HTML-Textboxen unveraendert laden und nur beim Toggle
//   konvertiert wird).
//
// Oeffentliche API: mdToHtml, htmlToMd, isMarkdown, safeUrl, escapeHtml
// (+ Aliase markdownToHtml / htmlToMarkdown wie im Original).

const CALLOUT_TYPES: readonly string[] = [
  'note', 'tip', 'warning', 'caution', 'danger', 'info', 'example', 'quote'
]
const PH = '\uE000' // Platzhalter (Private Use U+E000), ueberlebt HTML-Escaping

/** HTML-Escaping fuer Text und Attributwerte (`& < > "`). */
export function escapeHtml(s: unknown): string {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** Kleines, bewusst konservatives Entity-Decoding (ein Pass, `&amp;` zuletzt). */
function decodeEntities(s: string): string {
  return String(s)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&amp;/g, '&') // absichtlich zuletzt (kein Doppel-Dekodieren)
}

function stripTags(s: string): string {
  return String(s).replace(/<[^>]*>/g, '')
}

/**
 * `safeUrl(value, allowDataImage)`.
 * - `raw` unveraendert zurueck, wenn sicher; sonst `''`.
 * - Steuerzeichen/Leerraum werden fuer die Schema-Pruefung entfernt (nur Probe).
 * - `#...`-Fragmente erlaubt; sonst Schema `https|http|mailto|tel|blob|ftp`
 *   oder (bei `allowDataImage`, nur fuer `img src`) `data:image/{png,jpeg,jpg,
 *   gif,webp,avif,bmp,x-icon}`; relativer/absoluter Pfad ohne Schema erlaubt.
 */
export function safeUrl(value: string | null | undefined, allowDataImage?: boolean): string {
  const raw = String(value == null ? '' : value)
  if (!raw) return ''
  const probe = raw.replace(/[\u0000-\u0020\u007f\u00a0]/g, '')
  if (probe.charAt(0) === '#') return raw
  const m = /^([a-z][a-z0-9+.-]*):/i.exec(probe)
  if (!m) return raw
  const scheme = m[1].toLowerCase()
  if (/^(?:https?|mailto|tel|blob|ftp)$/.test(scheme)) return raw
  if (allowDataImage && /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp|x-icon)[;,]/i.test(probe)) return raw
  return ''
}

/* ---------- inline: Markdown -> HTML (Eingabe bereits escaped) ---------- */
function inlineMd(s: string): string {
  let t = String(s)
  // Bilder vor Links (Bild-Syntax enthaelt Link-ahnlichen Teil)
  t = t.replace(/!\[([^\]\n]*?)\]\(([^)\s]+?)(?:\s+&quot;.*?&quot;)?\)/g, (_m: string, alt: string, url: string): string => {
    return safeUrl(url, true) ? '<img src="' + url + '" alt="' + alt + '">' : alt
  })
  t = t.replace(/\[([^\]\n]+?)\]\(([^)\s]+?)(?:\s+&quot;.*?&quot;)?\)/g, (_m: string, label: string, url: string): string => {
    return safeUrl(url, false) ? '<a href="' + url + '">' + label + '</a>' : label
  })
  t = t.replace(/==([^=\n]+?)==/g, '<mark>$1</mark>')
  t = t.replace(/~~([^~\n]+?)~~/g, '<del>$1</del>')
  t = t.replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>')
  t = t.replace(/__([^_\n]+?)__/g, '<strong>$1</strong>')
  t = t.replace(/(^|[^*\w])\*([^*\n]+?)\*(?![*\w])/g, '$1<em>$2</em>')
  t = t.replace(/(^|[^\w])_([^_\n]+?)_(?!\w)/g, '$1<em>$2</em>')
  // Wikilinks bleiben als Text erhalten (nur lesbar markiert)
  t = t.replace(/\[\[([^\[\]\n]+?)\]\]/g, '<span class="wikilink">[[$1]]</span>')
  // Autolinks (GFM light); Satzzeichen am Ende gehoert nicht zur URL
  t = t.replace(/(^|\s)(https?:\/\/[^\s<]+)/g, (m: string, pre: string, url: string): string => {
    let trail = ''
    const mm = url.match(/[.,;:!?)]+$/)
    if (mm) { trail = mm[0]; url = url.slice(0, -trail.length) }
    if (!url) return m
    return pre + '<a href="' + url + '">' + url + '</a>' + trail
  })
  return t
}

function renderQuote(lines: string[]): string {
  const first = /^\[!([\w-]+)\]([-+]?)\s?(.*)$/.exec(lines[0])
  if (!first) {
    return '<blockquote>' + lines.map((l) => inlineMd(l.trim())).join('<br>') + '</blockquote>'
  }
  let type = first[1].toLowerCase()
  if (CALLOUT_TYPES.indexOf(type) === -1) type = 'note' // unbekannt -> note
  const fold = first[2] === '-' ? ' data-fold="closed"' : (first[2] === '+' ? ' data-fold="open"' : '')
  const title = first[3] ? inlineMd(first[3].trim()) : escapeHtml(type)
  let out = '<div class="callout callout-' + type + '"' + fold + '>' +
    '<div class="callout-title">' + title + '</div>'
  const body = lines.slice(1)
  if (body.length) {
    out += '<div class="callout-body">' +
      body.map((l) => inlineMd(l.trim())).join('<br>') + '</div>'
  }
  return out + '</div>'
}

const CB_MARKER_RE = new RegExp('^\\s*' + PH + 'CB\\d+' + PH + '\\s*$')
const CB_LINE_RE = new RegExp('^\\s*' + PH + 'CB(\\d+)' + PH + '\\s*$')
const CS_RE = new RegExp(PH + 'CS(\\d+)' + PH, 'g')

function isBlockStart(line: string): boolean {
  return /^\s*&gt;/.test(line) ||
    /^#{1,3}\s+\S/.test(line) ||
    /^\s*(---|\*\*\*|___)\s*$/.test(line) ||
    /^\s*[*+-]\s+/.test(line) ||
    /^\s*\d+[.)]\s+/.test(line) ||
    CB_MARKER_RE.test(line)
}

interface CodeBlock { lang: string; code: string }
interface TaskItem { task: boolean; marker: string; text: string }

/* ---------- mdToHtml ---------- */
export function mdToHtml(src: string | null | undefined): string {
  if (src == null) return ''
  let text = String(src).replace(/\r\n?/g, '\n')
  // 1. Codebloecke sichern (Inhalt wird spaeter escaped zurueckgelegt)
  const codeBlocks: CodeBlock[] = []
  text = text.replace(/```(\w*)\n?([\s\S]*?)(?:```|$)/g, (_m: string, lang: string, code: string): string => {
    codeBlocks.push({ lang: lang || '', code: code.replace(/\n$/, '') })
    return PH + 'CB' + (codeBlocks.length - 1) + PH
  })
  // 2. Inline-Code sichern
  const codeSpans: string[] = []
  text = text.replace(/`([^`\n]+?)`/g, (_m: string, code: string): string => {
    codeSpans.push(code)
    return PH + 'CS' + (codeSpans.length - 1) + PH
  })
  // 3. Kommentare werden nicht gerendert (ungeoeffnete bleiben Text)
  text = text.replace(/%%[\s\S]*?%%/g, '')
  // 4. Rest escapen (Platzhalter ueberleben das Escaping)
  text = escapeHtml(text)
  // 5. Bloecke
  const lines = text.split('\n')
  const html: string[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (/^\s*$/.test(line)) { i++; continue }
    const cbm = CB_LINE_RE.exec(line)
    if (cbm) {
      const cb = codeBlocks[parseInt(cbm[1], 10)] || { lang: '', code: '' }
      html.push('<pre><code' + (cb.lang ? ' data-lang="' + cb.lang + '"' : '') + '>' +
        escapeHtml(cb.code) + '</code></pre>')
      i++
      continue
    }
    if (/^\s*&gt;/.test(line)) {
      const q: string[] = []
      while (i < lines.length && /^\s*&gt;/.test(lines[i])) {
        q.push(lines[i].replace(/^\s*&gt; ?/, ''))
        i++
      }
      html.push(renderQuote(q))
      continue
    }
    const hm = /^(#{1,3})\s+(.*)$/.exec(line)
    if (hm) {
      const lvl = hm[1].length
      html.push('<h' + lvl + '>' + inlineMd(hm[2].trim()) + '</h' + lvl + '>')
      i++
      continue
    }
    if (/^\s*(---|\*\*\*|___)\s*$/.test(line)) { html.push('<hr>'); i++; continue }
    if (/^\s*[*+-]\s+/.test(line)) {
      const items: TaskItem[] = []
      let hasTask = false
      while (i < lines.length && /^\s*[*+-]\s+/.test(lines[i])) {
        const um = /^\s*[*+-]\s+(.*)$/.exec(lines[i])
        const content = um ? um[1] : ''
        const tm = /^\[([ xX\/])\]\s*(.*)$/.exec(content)
        if (tm) { hasTask = true; items.push({ task: true, marker: tm[1], text: tm[2] }) }
        else items.push({ task: false, marker: '', text: content })
        i++
      }
      let uo = hasTask ? '<ul class="task-list">' : '<ul>'
      items.forEach((it) => {
        if (it.task) {
          const mk = it.marker === '/' ? '/' : (it.marker.toLowerCase() === 'x' ? 'x' : ' ')
          uo += '<li class="task-list-item"><input type="checkbox" disabled data-marker="' + mk + '"' +
            (mk === 'x' ? ' checked' : '') + '> ' + inlineMd(it.text) + '</li>'
        } else {
          uo += '<li>' + inlineMd(it.text) + '</li>'
        }
      })
      html.push(uo + '</ul>')
      continue
    }
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const ol: string[] = []
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
        ol.push(lines[i].replace(/^\s*\d+[.)]\s+/, ''))
        i++
      }
      html.push('<ol>' + ol.map((t) => '<li>' + inlineMd(t) + '</li>').join('') + '</ol>')
      continue
    }
    const para = [line]
    i++
    while (i < lines.length && !/^\s*$/.test(lines[i]) && !isBlockStart(lines[i])) {
      para.push(lines[i])
      i++
    }
    html.push('<p>' + para.map((l) => inlineMd(l.trim())).join('<br>') + '</p>')
  }
  let out = html.join('\n')
  // 6. Code zuruecklegen (escaped)
  out = out.replace(CS_RE, (_m: string, n: string): string => {
    return '<code>' + escapeHtml(codeSpans[parseInt(n, 10)] || '') + '</code>'
  })
  return out
}

/* ---------- inline: HTML -> Markdown ---------- */
function inlineHtmlToMd(s: string, keepEntities: boolean): string {
  let t = String(s)
  t = t.replace(/<br\s*\/?>/gi, '\n')
  t = t.replace(/<img[^>]*>/gi, (im: string): string => {
    const src = (/src="([^"]*)"/i.exec(im) || [])[1] || ''
    const alt = (/alt="([^"]*)"/i.exec(im) || [])[1] || ''
    if (!src) return alt
    return '![' + alt + '](' + src + ')'
  })
  t = t.replace(/<a[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_m: string, href: string, inner: string): string => {
    const txt = stripTags(inner).trim()
    if (!txt || txt === href) return href // Autolink bleibt nackte URL
    return '[' + txt + '](' + href + ')'
  })
  t = t.replace(/<(strong|b)[^>]*>([\s\S]*?)<\/\1>/gi, '**$2**')
  t = t.replace(/<(em|i)[^>]*>([\s\S]*?)<\/\1>/gi, '*$2*')
  t = t.replace(/<(del|s|strike)[^>]*>([\s\S]*?)<\/\1>/gi, '~~$2~~')
  t = t.replace(/<mark[^>]*>([\s\S]*?)<\/mark>/gi, '==$1==')
  t = t.replace(/<(code|tt)[^>]*>([\s\S]*?)<\/(code|tt)>/gi, (_m: string, _o: string, inner: string): string => {
    return '`' + stripTags(inner) + '`'
  })
  t = t.replace(/<input[^>]*type="checkbox"[^>]*>/gi, (im: string): string => {
    const dmm = /data-marker="([ xX\/])"/.exec(im)
    let mk = dmm ? dmm[1].toLowerCase() : (/checked/i.test(im) ? 'x' : ' ')
    if (mk === 'X') mk = 'x'
    return '[' + mk + '] '
  })
  // Wikilink-Spans -> reiner [[...]]-Text; sonstige Spans/Fonts/Unterstrichen -> Inhalt
  t = t.replace(/<span[^>]*class="[^"]*wikilink[^"]*"[^>]*>([\s\S]*?)<\/span>/gi, '$1')
  t = t.replace(/<(span|font|u)[^>]*>([\s\S]*?)<\/\1>/gi, '$2')
  t = stripTags(t)
  if (!keepEntities) t = decodeEntities(t)
  return t
}

function checkboxMarker(inputHtml: string): string {
  const dmm = /data-marker="([ xX\/])"/.exec(String(inputHtml))
  const mk = dmm ? dmm[1].toLowerCase() : (/checked/i.test(String(inputHtml)) ? 'x' : ' ')
  return mk === 'X' ? 'x' : mk
}

const PRE_PLACEHOLDER_RE = new RegExp('^\\s*' + PH + 'PRE(\\d+)' + PH + '\\s*$', 'gm')

/* ---------- htmlToMd ---------- */
export function htmlToMd(html: string | null | undefined): string {
  if (html == null) return ''
  let text = String(html).replace(/\r\n?/g, '\n')
  // 1. <pre>-Bloecke sichern
  const pres: string[] = []
  text = text.replace(/<pre[^>]*>([\s\S]*?)<\/pre>/gi, (_m: string, inner: string): string => {
    pres.push(decodeEntities(stripTags(inner)).replace(/^\n+|\n+$/g, ''))
    return '\n\n' + PH + 'PRE' + (pres.length - 1) + PH + '\n\n'
  })
  // 2. Callouts -> "> [!typ]- Titel" + "> Body" (Faltung aus data-fold)
  text = text.replace(/<div[^>]*callout-([\w-]+)[^>]*>\s*<div[^>]*callout-title[^>]*>([\s\S]*?)<\/div>\s*(?:<div[^>]*callout-body[^>]*>([\s\S]*?)<\/div>)?\s*<\/div>/gi,
    (m: string, type: string, title: string, body?: string): string => {
      let t = String(type).toLowerCase()
      if (CALLOUT_TYPES.indexOf(t) === -1) t = 'note'
      const foldTag = /data-fold="([^"]*)"/.exec(m)
      const fold = foldTag && foldTag[1] === 'closed' ? '-' : (foldTag && foldTag[1] === 'open' ? '+' : '')
      const tt = inlineHtmlToMd(title, true).trim()
      let out = '> [!' + t + ']' + fold + (tt ? ' ' + tt : '')
      if (body != null) {
        inlineHtmlToMd(body, true).split('\n').forEach((l) => {
          out += '\n> ' + l.trim()
        })
      }
      return '\n\n' + out + '\n\n'
    })
  // 3. Ueberschriften (h4-h6 fallen auf h3 zurueck: light-Subset)
  text = text.replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_m: string, lvl: string, inner: string): string => {
    const n = Math.min(parseInt(lvl, 10), 3)
    const hashes = n === 1 ? '#' : (n === 2 ? '##' : '###')
    return '\n\n' + hashes + ' ' + inlineHtmlToMd(inner, true).trim() + '\n\n'
  })
  text = text.replace(/<hr[^>]*>/gi, '\n\n---\n\n')
  // 4. Listen (innerste zuerst, damit Einrueckungen nicht crashen, sondern flach fallen)
  let prev: string
  do {
    prev = text
    text = text.replace(/<(ul|ol)[^>]*>((?:(?!<(?:ul|ol)[\s>])[\s\S])*?)<\/\1>/gi, (_m: string, tag: string, inner: string): string => {
      let n = 0
      const items: string[] = []
      inner.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_lm: string, lic0: string): string => {
        n++
        let marker: string | null = null
        const lic = lic0.replace(/<input[^>]*type="checkbox"[^>]*>/gi, (im: string): string => {
          marker = checkboxMarker(im)
          return ''
        })
        const t = inlineHtmlToMd(lic, true).trim()
        if (String(tag).toLowerCase() === 'ol') items.push(n + '. ' + t)
        else if (marker !== null) items.push('- [' + marker + '] ' + t)
        else items.push('- ' + t)
        return ''
      })
      return '\n\n' + items.join('\n') + '\n\n'
    })
  } while (text !== prev)
  text = text.replace(/<\/?(li|ul|ol)[^>]*>/gi, '\n')
  // 5. Block-Tags -> Absatzbruch, Tabellen minimal (Zeile/Spalte)
  text = text.replace(/<\/?(p|div|blockquote|section|article|header|footer|tr|table|tbody|thead)[^>]*>/gi, '\n\n')
  text = text.replace(/<\/?(td|th)[^>]*>/gi, ' ')
  // 6. Inline-Rest
  text = inlineHtmlToMd(text, false)
  // 7. <pre>-Platzhalter als Fences zuruecklegen
  text = text.replace(PRE_PLACEHOLDER_RE, (_m: string, n: string): string => {
    return '```\n' + (pres[parseInt(n, 10)] || '') + '\n```'
  })
  // 8. Aufraeumen
  const cleaned = text.split('\n').map((l) => l.replace(/[ \t]+$/g, ''))
  return cleaned.join('\n').replace(/\n{3,}/g, '\n\n').replace(/^\n+|\n+$/g, '')
}

/* ---------- isMarkdown ---------- */
const MD_PATTERNS: readonly RegExp[] = [
  /^#{1,3}\s+\S/m,
  /\*\*[^*\n]+\*\*/,
  /(^|[^\w*])\*[^*\n]+\*([^\w*]|$)/,
  /__[^_\n]+__/,
  /(^|[^\w])_[^_\n]+_([^\w]|$)/,
  /~~[^~\n]+~~/,
  /==[^=\n]+==/,
  /`[^`\n]+`/,
  /```/,
  /^\s*[-*+]\s+\[[ xX\/]\]/m,
  /^\s*([-*+]\s+|\d+[.)]\s+)\S/m,
  /\[[^\]\n]+\]\([^)\s]+\)/,
  /\[\[[^\[\]\n]+\]\]/,
  /^>\s*\[!/m,
  /^>/m,
  /%%[^%]+%%/,
  /^\s*---\s*$/m
]

export function isMarkdown(src: string | null | undefined): boolean {
  if (src == null) return false
  const t = String(src)
  if (!t.trim()) return false
  // Gerendertes/gespeichertes Editor-HTML ist kein Markdown (alte Boxen laden unveraendert).
  if (/<\/(p|div|h[1-6]|ul|ol|li|table|blockquote)>/i.test(t)) return false
  for (let k = 0; k < MD_PATTERNS.length; k++) {
    if (MD_PATTERNS[k].test(t)) return true
  }
  return false
}

/* ---------- Aliase (wie Original) ---------- */
export const markdownToHtml = mdToHtml
export const htmlToMarkdown = htmlToMd
