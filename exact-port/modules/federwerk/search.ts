// Federwerk SPEC-07 light – Query-Sprache für die Bibliothekssuche (Vault light).
//
// TypeScript-ESM-Port von js/search.js (GrimoireSearch), DOM-frei.
//
// - Reine Funktionen, bewusst ohne Browser-Zugriff.
// - parseQuery(q): Tokenizer für OR (nur Großschreibung, Default AND via
//   Leerzeichen), -Negation, ""-Phrasen, Operatoren file: path: tag:
//   task-todo: task-done: (Präfix-Match, case-insensitiv). Unbekannte
//   Operatoren (z. B. line:, section:) werden tolerant als Text behandelt.
//   task: ist ein Alias für (task-todo ODER task-done).
// - matchBook(book, parsed|query): Titel-, Text-, Tag- und Task-Matcher.
//   file:/path: wirken auf Buchtitel + Seitenindex ("Seite N"), nicht auf
//   Volltext. Tags via /(^|\s)#([\w\/-]+)/, Tasks via "- [ ]"/"- [x]"-Mustern
//   (Markdown-Quelle) plus gerenderten Checkboxen (data-marker/checked).
// - rankBooks(books, parsed|query): Treffer mit Score
//   (Titel 10 > Tag 5 > Task 3 > Text 1), stabile Sortierung
//   (Score absteigend, dann Originalindex).
// - Fehlertolerant: parseQuery/matchBook/rankBooks werfen nie (kaputte
//   Syntax -> leere Query bzw. "alles zeigen"), Umlaute via toLowerCase.

const SCORE_TITLE = 10
const SCORE_TAG = 5
const SCORE_TASK = 3
const SCORE_TEXT = 1
// Anzeige-Limit für ```query-Blöcke (gilt in js/app.js, nur Anzeige, max 5).
export const QUERY_MAX_RESULTS = 5

/* ---------- Typen ---------- */

export type QueryField = 'text' | 'file' | 'path' | 'tag' | 'task-todo' | 'task-done' | 'task'

/** Term: { field, value, phrase, negated }. */
export interface QueryTerm {
  field: QueryField
  value: string
  phrase: boolean
  negated: boolean
}

/** Query -> { raw, groups, terms, isEmpty }. groups: OR-Alternativen, je eine Liste AND-verknüpfter Terme. */
export interface ParsedQuery {
  raw: string
  groups: QueryTerm[][]
  terms: QueryTerm[]
  isEmpty: boolean
}

export type ParsedQueryInput = ParsedQuery | string | null

/** Rohtoken { text, negated, phrase, quoted }. */
interface RawToken {
  text: string
  negated: boolean
  phrase: boolean
  quoted: boolean
}

export interface ExtractedTasks { todo: string[]; done: string[] }

export interface RankedBook<T = unknown> { book: T; score: number; index: number }

/** Abgeleiteter, kleingeschriebener Korpus eines Buchs. */
interface Corpus {
  titleLower: string
  fileHayLower: string
  textLower: string
  tags: string[]
  todo: string[]
  done: string[]
}

/* ---------- kleine Helfer (rein, ohne Browser-APIs) ---------- */

function normLower(s: unknown): string {
  return String(s == null ? '' : s).toLowerCase()
}

/** JS-Property-Zugriff auf unbekannten Werten (Primitive -> undefined, nur null/undefined werfen). */
function prop(v: unknown, k: string): unknown {
  if (v == null) return undefined
  return (v as Record<string, unknown>)[k]
}

// stripHtml-Kopie ohne DOM (vgl. stripHtml in js/app.js, dort per div).
export function stripHtml(h: unknown): string {
  return String(h == null ? '' : h)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&amp;/g, '&') // absichtlich zuletzt (kein Doppel-Dekodieren)
    .replace(/[ \t\u00a0]+/g, ' ')
}

function splitWords(s: unknown): string[] {
  return normLower(s).split(/[^a-z0-9äöüß]+/).filter((w) => !!w)
}

// Tags via /(^|\s)#([\w\/-]+)/ (SPEC-07 light); Rückgabe klein, ohne '#'.
export function extractTags(s: unknown): string[] {
  const out: string[] = []
  String(s == null ? '' : s).replace(/(^|\s)#([\w\/-]+)/g, (m: string, _pre: string, tag: string) => {
    out.push(String(tag).toLowerCase())
    return m
  })
  return out
}

// Tasks aus Box-HTML: gerenderte Checkboxen (data-marker, ersatzweise
// checked-Attribut) plus Markdown-Marker "- [ ]"/"- [x]" im reinen Text.
// "[/]" (halb) zählt weder als todo noch als done.
export function extractTasks(htmls: unknown, plain: unknown): ExtractedTasks {
  const todo: string[] = []
  const done: string[] = []
  const list: unknown[] = Array.isArray(htmls) ? htmls : []
  list.forEach((h) => {
    const html = String(h == null ? '' : h)
    const re = /<input[^>]*type="checkbox"[^>]*>\s*([^<]*)/gi
    let m: RegExpExecArray | null
    while ((m = re.exec(html)) !== null) {
      const tag = m[0].match(/data-marker="([ xX\/])"/)
      const txt = stripHtml(m[1] || '').trim()
      if (tag) {
        const mk = String(tag[1]!).toLowerCase()
        if (mk === 'x') done.push(txt)
        else if (mk !== '/') todo.push(txt)
      } else if (/checked/i.test(m[0])) {
        done.push(txt)
      } else {
        todo.push(txt)
      }
    }
  })
  String(plain == null ? '' : plain).split('\n').forEach((ln) => {
    const t = ln.match(/-\s*\[\s\]\s*(.*)$/)
    if (t) { todo.push((t[1] || '').trim()); return }
    const d = ln.match(/-\s*\[[xX]\]\s*(.*)$/)
    if (d) { done.push((d[1] || '').trim()) }
  })
  return { todo, done }
}

/* ---------- parseQuery ---------- */

// Zerlegt in Rohtokens { text, negated, phrase, quoted }.
// ""-Phrasen (fehlendes Schluss-" gilt tolerant als Phrase bis Ende),
// -Negation (nur direkt vor nicht-Leerzeichen), eingebettete Quotes für
// Operatorwerte (tag:"a b") bleiben EIN Token.
function tokenize(src: unknown): RawToken[] {
  const tokens: RawToken[] = []
  const s = String(src == null ? '' : src)
  let i = 0
  const n = s.length
  while (i < n) {
    while (i < n && /\s/.test(s.charAt(i))) i++
    if (i >= n) break
    let negated = false
    if (s.charAt(i) === '-' && i + 1 < n && !/\s/.test(s.charAt(i + 1))) { negated = true; i++ }
    if (i < n && s.charAt(i) === '"') {
      i++
      let buf = ''
      while (i < n && s.charAt(i) !== '"') { buf += s.charAt(i); i++ }
      if (i < n) i++ // schliessendes " verzehren
      tokens.push({ text: buf, negated, phrase: true, quoted: false })
    } else {
      let out = ''
      let q = false
      while (i < n && !/\s/.test(s.charAt(i))) {
        if (s.charAt(i) === '"') {
          q = true; i++
          while (i < n && s.charAt(i) !== '"') { out += s.charAt(i); i++ }
          if (i < n) i++
        } else { out += s.charAt(i); i++ }
      }
      tokens.push({ text: out, negated, phrase: false, quoted: q })
    }
  }
  return tokens
}

const OP_RE = /^(file|path|tag|task-todo|task-done|task):([\s\S]*)$/i

type Classified = { sep: true } | QueryTerm

function classify(tok: RawToken): Classified {
  // OR nur in Großschreibung, nicht negiert, keine Phrase/Quote.
  if (!tok.negated && !tok.phrase && !tok.quoted && tok.text === 'OR') return { sep: true }
  if (!tok.phrase) {
    const m = tok.text.match(OP_RE)
    if (m) {
      return {
        field: m[1]!.toLowerCase() as QueryField,
        value: (m[2] || '').trim(),
        phrase: !!tok.quoted,
        negated: tok.negated,
      }
    }
  }
  return { field: 'text', value: String(tok.text).trim(), phrase: !!tok.phrase || !!tok.quoted, negated: tok.negated }
}

// Query -> { raw, groups, terms, isEmpty }. Wirft nie.
// groups: OR-Alternativen, je eine Liste AND-verknüpfter Terme.
// Term: { field, value, phrase, negated }.
export function parseQuery(q: unknown): ParsedQuery {
  const raw = q == null ? '' : String(q)
  let groups: QueryTerm[][] = []
  let terms: QueryTerm[] = []
  try {
    let cur: QueryTerm[] = []
    tokenize(raw).forEach((rt) => {
      const t = classify(rt)
      if ('sep' in t) { if (cur.length) { groups.push(cur); cur = [] } return }
      if (t.value === '' || (t.field === 'text' && t.value === '-')) {
        // Leere Werte: file:/path:/tag:/Text sind neutral (ignorieren);
        // leeres task-todo:/task-done:/task: = Existenz-Check (behalten).
        if (t.field === 'task-todo' || t.field === 'task-done' || t.field === 'task') cur.push(t)
        return
      }
      cur.push(t)
    })
    if (cur.length) groups.push(cur)
    groups.forEach((g) => { terms.push(...g) })
  } catch { groups = []; terms = [] }
  return { raw, groups, terms, isEmpty: groups.length === 0 }
}

/* ---------- Buch-Korpus + Matcher ---------- */

function bookTitleOf(book: unknown): string {
  if (!book) return ''
  const title = prop(book, 'title')
  if (title == null) return ''
  return typeof title === 'string' ? title : String(title)
}

function bookHtmls(book: unknown): string[] {
  const out: string[] = []
  try {
    const pages = Array.isArray(prop(book, 'pages')) ? prop(book, 'pages') as unknown[] : []
    pages.forEach((p) => {
      const texts = Array.isArray(prop(p, 'texts')) ? prop(p, 'texts') as unknown[] : []
      texts.forEach((t) => {
        const html = prop(t, 'html')
        out.push(t && html != null ? String(html) : '')
      })
    })
    // Karteikarten-Decks: front/back zählen als Volltext mit
    const cards = Array.isArray(prop(book, 'cards')) ? prop(book, 'cards') as unknown[] : []
    cards.forEach((c) => {
      if (!c) return
      const front = prop(c, 'front')
      const back = prop(c, 'back')
      if (front != null) out.push(String(front))
      if (back != null) out.push(String(back))
    })
  } catch { /* Bestand darf nie crashen */ }
  return out
}

/* ---------- Korpus-Cache ----------
 * buildCorpus() strippt den kompletten HTML-Volltext eines Buchs (jo Box
 * mehrere Regex-Durchlaeufe) und leitet daraus Klein-Text, Tags und
 * Task-Listen ab. Im Suchfeld war das pro Tastendruck zweimal teuer:
 * rankBooks() ruft matchBook() und scoreBook(), und beide bauten den Korpus
 * neu. Der Cache haelt einen Korpus je Buch.
 *
 * Der Stempel muss Text-Änderungen FANGEN, ohne selbst stripHtml zu kosten:
 * O(Zeilen) Zaehl-/Vergleichsschritte sind um Groessenordnungen billiger.
 * Erfasst werden Buch- und Kartennummer, Box-Anzahl, das jüngste
 * updatedAt aus Buch/Textboxen/Karten sowie die Summe aller HTML-Laengen
 * (string.length ist O(1), der Durchlauf also O(Boxen)).
 *
 * Wichtig: ein Textedit ruft touchBook() NICHT auf – nur die Box bekommt
 * updatedAt. Deshalb stehen box.updatedAt UND die Laengensumme im Stempel.
 * Was danach noch durchrutschen kann, ist eine Inhaltsaenderung derselben
 * Laenge ohne updatedAt; dafuer gibt es dropCorpusCache(), und die App ruft
 * es an den Schreibstellen auf (touchBook, Textbox speichern, Karten). */
const corpusCache: Map<unknown, { stamp: string; corpus: Corpus }> | null =
  typeof Map !== 'undefined' ? new Map() : null
const CORPUS_CACHE_MAX = 64

function corpusStamp(book: unknown): string {
  try {
    const pages: unknown[] = Array.isArray(prop(book, 'pages')) ? prop(book, 'pages') as unknown[] : []
    let texts = 0
    let newestBox: any = 0
    let lenSum = 0
    for (let i = 0; i < pages.length; i++) {
      const p = pages[i]
      const ts: unknown[] = Array.isArray(prop(p, 'texts')) ? prop(p, 'texts') as unknown[] : []
      for (let k = 0; k < ts.length; k++) {
        const t = ts[k]
        if (!t) continue
        texts++
        const u: any = prop(t, 'updatedAt') || 0
        if (u > newestBox) newestBox = u
        const html = prop(t, 'html')
        if (html != null) lenSum += String(html).length
      }
    }
    const cards: unknown[] = Array.isArray(prop(book, 'cards')) ? prop(book, 'cards') as unknown[] : []
    let newestCard: any = 0
    for (let c = 0; c < cards.length; c++) {
      const card = cards[c]
      if (!card) continue
      const u2: any = prop(card, 'updatedAt') || 0
      if (u2 > newestCard) newestCard = u2
      const front = prop(card, 'front')
      const back = prop(card, 'back')
      if (front != null) lenSum += String(front).length
      if (back != null) lenSum += String(back).length
    }
    const id = prop(book, 'id')
    const updatedAt = prop(book, 'updatedAt')
    const firstPart: any = (book && id ? id : '')
    const secondPart: any = book ? updatedAt : 0
    return firstPart + '|' + secondPart + '|' + newestBox + '|' + newestCard + '|' + bookTitleOf(book)
      + '|' + pages.length + '|' + texts + '|' + cards.length + '|' + lenSum
  } catch { return '' } // leerer Stempel -> immer neu bauen
}

function corpusFor(book: unknown): Corpus {
  if (!corpusCache) return buildCorpus(book)
  const stamp = corpusStamp(book)
  const hit = corpusCache.get(book)
  if (hit && hit.stamp === stamp) return hit.corpus
  const cp = buildCorpus(book)
  if (corpusCache.size >= CORPUS_CACHE_MAX) corpusCache.clear()
  corpusCache.set(book, { stamp, corpus: cp })
  return cp
}

export function dropCorpusCache(book?: unknown): void {
  if (corpusCache) { if (book) corpusCache.delete(book); else corpusCache.clear() }
}

function buildCorpus(book: unknown): Corpus {
  const title = bookTitleOf(book)
  const htmls = bookHtmls(book)
  const plain = htmls.map(stripHtml).join('\n')
  let pageCount = 0
  try { pageCount = Array.isArray(prop(book, 'pages')) ? (prop(book, 'pages') as unknown[]).length : 0 } catch { pageCount = 0 }
  const labels: string[] = []
  for (let k = 1; k <= pageCount; k++) labels.push('seite ' + k)
  let tasks: ExtractedTasks = { todo: [], done: [] }
  try {
    const r = extractTasks(htmls, plain)
    tasks = { todo: r.todo.map(normLower), done: r.done.map(normLower) }
  } catch { tasks = { todo: [], done: [] } }
  return {
    titleLower: normLower(title),
    fileHayLower: normLower(title + ' ' + labels.join(' ')),
    textLower: normLower(plain),
    tags: extractTags(title + '\n' + plain),
    todo: tasks.todo,
    done: tasks.done,
  }
}

// Präfix-Match, case-insensitiv (Eingaben bereits kleingeschrieben):
// Treffer bei Ganz-Präfix oder wenn jedes Wert-Wort Präfix eines
// Korpus-Worts ist (deckt Einwort- UND Phrasenwerte ab).
function matchesPrefix(hayLower: unknown, needleLower: unknown): boolean {
  const hay = String(hayLower || '')
  const nd = String(needleLower || '')
  if (!nd) return true
  if (hay.slice(0, nd.length) === nd) return true
  const hayWords = splitWords(hay)
  const ndWords = splitWords(nd)
  if (!ndWords.length) return hay.indexOf(nd) !== -1
  return ndWords.every((w) => hayWords.some((hw) => hw.slice(0, w.length) === w))
}

// Tag-Match: führende '#' am Wert sind optional, Präfix genügt.
function tagMatch(tagsLower: string[], rawVal: unknown): boolean {
  const v = normLower(rawVal).replace(/^#+/, '').trim()
  if (!v) return true
  for (let i = 0; i < tagsLower.length; i++) {
    if (tagsLower[i]! === v || tagsLower[i]!.slice(0, v.length) === v) return true
  }
  return false
}

function taskListMatch(listLower: string[], needleLower: string): boolean {
  if (!needleLower) return listLower.length > 0 // Existenz-Check
  for (let i = 0; i < listLower.length; i++) {
    if (listLower[i]!.indexOf(needleLower) !== -1) return true
  }
  return false
}

function matchTerm(cp: Corpus, term: QueryTerm): boolean {
  const vl = normLower(term.value)
  if (!vl) {
    if (term.field === 'task-todo') return cp.todo.length > 0
    if (term.field === 'task-done') return cp.done.length > 0
    if (term.field === 'task') return (cp.todo.length + cp.done.length) > 0
    return true // file:/path:/tag:/Text ohne Wert sind neutral
  }
  switch (term.field) {
    case 'file':
    case 'path':
      return matchesPrefix(cp.fileHayLower, vl)
    case 'tag':
      return tagMatch(cp.tags, vl)
    case 'task-todo':
      return taskListMatch(cp.todo, vl)
    case 'task-done':
      return taskListMatch(cp.done, vl)
    case 'task':
      return taskListMatch(cp.todo, vl) || taskListMatch(cp.done, vl)
    default:
      return cp.titleLower.indexOf(vl) !== -1 || cp.textLower.indexOf(vl) !== -1
  }
}

// Buch passt, wenn eine OR-Gruppe komplett (AND) passt; Negation kehrt um.
// Leere Query passt auf alles. Wirft nie (Fehler -> true = alles zeigen).
export function matchBook(book: unknown, parsed: ParsedQueryInput = null): boolean {
  try {
    const p = (typeof parsed === 'string' || parsed == null) ? parseQuery(parsed) : parsed
    if (!p || p.isEmpty || !Array.isArray(p.groups) || !p.groups.length) return true
    const cp = corpusFor(book)
    for (let g = 0; g < p.groups.length; g++) {
      const grp = p.groups[g]!
      let ok = true
      for (let t = 0; t < grp.length; t++) {
        let hit = true
        try { hit = matchTerm(cp, grp[t]!) } catch { hit = true }
        if (grp[t]!.negated) hit = !hit
        if (!hit) { ok = false; break }
      }
      if (ok) return true
    }
    return false
  } catch { return true }
}

// Score eines (nicht-negierten) Terms im Korpus.
function scoreTerm(cp: Corpus, term: QueryTerm): number {
  if (term.negated) return 0
  const vl = normLower(term.value)
  if (!vl) {
    if (term.field === 'task-todo') return cp.todo.length ? SCORE_TASK : 0
    if (term.field === 'task-done') return cp.done.length ? SCORE_TASK : 0
    if (term.field === 'task') return (cp.todo.length + cp.done.length) ? SCORE_TASK : 0
    return 0
  }
  switch (term.field) {
    case 'file':
    case 'path':
      return matchesPrefix(cp.fileHayLower, vl) ? SCORE_TITLE : 0
    case 'tag':
      return tagMatch(cp.tags, vl) ? SCORE_TAG : 0
    case 'task-todo':
      return taskListMatch(cp.todo, vl) ? SCORE_TASK : 0
    case 'task-done':
      return taskListMatch(cp.done, vl) ? SCORE_TASK : 0
    case 'task':
      return (taskListMatch(cp.todo, vl) || taskListMatch(cp.done, vl)) ? SCORE_TASK : 0
    default: {
      let s = 0
      if (cp.titleLower.indexOf(vl) !== -1) s += SCORE_TITLE
      if (tagMatch(cp.tags, vl)) s += SCORE_TAG
      if (cp.textLower.indexOf(vl) !== -1) s += SCORE_TEXT
      return s
    }
  }
}

export function scoreBook(book: unknown, parsed: ParsedQueryInput = null): number {
  try {
    const p = (typeof parsed === 'string' || parsed == null) ? parseQuery(parsed) : parsed
    if (!p || p.isEmpty) return 0
    const cp = corpusFor(book)
    let s = 0
    for (let g = 0; g < p.groups.length; g++) {
      const grp = p.groups[g]!
      for (let t = 0; t < grp.length; t++) {
        try { s += scoreTerm(cp, grp[t]!) } catch { /* Term zahlt 0 */ }
      }
    }
    return s
  } catch { return 0 }
}

// Filtert + sortiert: [{ book, score, index }], Score absteigend,
// bei Gleichstand Originalreihenfolge (stabil). Leere Query -> alle
// in Originalreihenfolge mit Score 0. Wirft nie.
export function rankBooks<T>(books: readonly T[] | null | undefined, query: ParsedQueryInput = null): RankedBook<T>[] {
  try {
    const list: readonly T[] = Array.isArray(books) ? books : []
    const p = (typeof query === 'string' || query == null) ? parseQuery(query) : query
    if (!p || p.isEmpty || !Array.isArray(p.groups) || !p.groups.length) {
      return list.map((b, i) => ({ book: b, score: 0, index: i }))
    }
    const out: RankedBook<T>[] = []
    list.forEach((b, i) => {
      let ok = false
      try { ok = matchBook(b, p) } catch { ok = true }
      if (ok) {
        let s = 0
        try { s = scoreBook(b, p) } catch { s = 0 }
        out.push({ book: b, score: s, index: i })
      }
    })
    out.sort((a, b) => (b.score - a.score) || (a.index - b.index))
    return out
  } catch { return [] }
}
