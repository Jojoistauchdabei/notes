/* Federwerk MCP content helpers (DOM-free, no dependencies).
 *
 * SM-2 mirrors the app; advanced-search scoring mirrors the app
 * (title 10 > tag 5 > task 3 > text 1); markdown<->HTML is a lite subset.
 *
 * Content envelope:
 *  - v1: {v:1, pages}
 *  - v2: {v:2, pages, kind, cards, deckOptions, reviewLog}
 */

import { randomBytes, randomUUID } from 'node:crypto';

export const OFFLOAD_BYTES = 40000;
export const INLINE_ROW_MAX = 60000;
export const INLINE_MARKDOWN_MAX = 8000;
export const CONTENT_MAX_BYTES = 200000;
export const TITLE_MAX = 200;
export const BULK_CARDS_MAX = 100;
const ROW_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,35}$/;

export function nowMs(): number { return Date.now(); }

export function nowIso(ms?: number | null): string {
  try { return new Date(ms == null ? Date.now() : ms).toISOString(); }
  catch { return new Date(0).toISOString(); }
}

function num(v: unknown, fb: number): number { const n = Number(v); return Number.isFinite(n) ? n : fb; }

export function newId(prefix?: string): string {
  const p = prefix || 'n';
  try {
    if (randomUUID) return p + randomUUID().replace(/-/g, '').slice(0, 12);
  } catch { /* fallback */ }
  try {
    return p + randomBytes(8).toString('hex').slice(0, 12);
  } catch { /* fallback */ }
  return p + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

// row id rule (^[a-zA-Z0-9][a-zA-Z0-9._-]{0,35}$); map otherwise
export function rowIdFor(id: unknown, prefix?: string): string {
  const s = String(id || '');
  if (ROW_ID_RE.test(s)) return s;
  const clean = s.toLowerCase().replace(/[^a-z0-9._-]/g, '').replace(/^[^a-z0-9]+/, '');
  return ((prefix || 'b') + (clean || 'doc')).slice(0, 36);
}

export function normTitle(t: unknown, fallback?: string): string {
  const s = String(t == null ? '' : t).trim().slice(0, TITLE_MAX);
  return s || (fallback || 'Unbenannt');
}

export function escHtml(s: unknown): string {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/* ---------- Markdown <-> HTML (lite) ---------- */

export function mdToHtmlLite(src: unknown): string {
  const text = String(src == null ? '' : src).replace(/\r\n?/g, '\n');
  if (!text.trim()) return '';
  let html = escHtml(text);
  // code blocks ```...```
  html = html.replace(/```(\w*)\n?([\s\S]*?)(?:```|$)/g, (_m, _lang: string, code: string) =>
    '<pre><code>' + String(code).replace(/\n$/, '') + '</code></pre>');
  // inline code `...`
  html = html.replace(/`([^`\n]+)`/g, '<code>$1</code>');
  // headings
  html = html.replace(/^###### (.*)$/gm, '<h6>$1</h6>')
    .replace(/^##### (.*)$/gm, '<h5>$1</h5>')
    .replace(/^#### (.*)$/gm, '<h4>$1</h4>')
    .replace(/^### (.*)$/gm, '<h3>$1</h3>')
    .replace(/^## (.*)$/gm, '<h2>$1</h2>')
    .replace(/^# (.*)$/gm, '<h1>$1</h1>');
  // tasks (before lists, so markers survive)
  html = html.replace(/^(\s*)[-*] \[ \] (.*)$/gm, '$1<ul><li><input type="checkbox" data-marker=" "> $2</li></ul>')
    .replace(/^(\s*)[-*] \[[xX]\] (.*)$/gm, '$1<ul><li><input type="checkbox" data-marker="x" checked> $2</li></ul>');
  // bold/italic (after headings, before links)
  html = html.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/__([^_]+)__/g, '<b>$1</b>')
    .replace(/\*([^*\n]+)\*/g, '<i>$1</i>')
    .replace(/(^|\W)_([^_\n]+)_(\W|$)/g, '$1<i>$2</i>$3');
  // links [text](url) + [[wikilink]]
  html = html.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>')
    .replace(/\[\[([^\]|#]+)(?:\|([^\]]+))?\]\]/g, '<a data-wikilink="$1">$2</a>');
  // paragraphs: leave already-HTML blocks, wrap rest
  const parts = html.split(/\n{2,}/).map((blk) => {
    const t = blk.trim();
    if (!t) return '';
    if (/^<(h[1-6]|ul|ol|pre|blockquote|hr)/i.test(t)) return t;
    if (/^<li>/i.test(t)) return '<ul>' + t + '</ul>';
    return '<p>' + t.replace(/\n/g, '<br>') + '</p>';
  }).filter(Boolean);
  let out = parts.join('\n');
  // empty wikilink anchors without alias get target as text
  out = out.replace(/<a data-wikilink="([^"]+)"><\/a>/g, '<a data-wikilink="$1">$1</a>');
  return out;
}

export function htmlToMdLite(html: unknown): string {
  let s = String(html == null ? '' : html);
  s = s.replace(/<input[^>]*>/gi, (im) => {
    const dm = /data-marker="([ xX/])"/.exec(im);
    let mk = dm ? dm[1]!.toLowerCase() : (/checked/i.test(im) ? 'x' : ' ');
    if (mk === 'X') mk = 'x';
    return mk === 'x' ? '- [x] ' : '- [ ] ';
  });
  s = s.replace(/<li[^>]*>/gi, '- ');
  s = s.replace(/<(br|hr)[^>]*>/gi, '\n');
  s = s.replace(/<\/(p|div|li|ul|ol|h[1-6]|blockquote|section|article|header|footer|tr|pre)[^>]*>/gi, '\n');
  s = s.replace(/<h([1-6])[^>]*>/gi, (_m, n: string) => '#'.repeat(Number(n)) + ' ');
  s = s.replace(/<(b|strong)[^>]*>([\s\S]*?)<\/(b|strong)>/gi, '**$2**');
  s = s.replace(/<(i|em)[^>]*>([\s\S]*?)<\/(i|em)>/gi, '*$2*');
  s = s.replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, '`$1`');
  s = s.replace(/<a[^>]*data-wikilink="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, '[[$1]]');
  s = s.replace(/<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, '[$2]($1)');
  s = s.replace(/<[^>]*>/g, '');
  s = s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'").replace(/&nbsp;/gi, ' ');
  // last on purpose (no double-decoding)
  s = s.replace(/&amp;/g, '&');
  return s.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

/* ---------- pages / envelope ---------- */

export interface TextBox { id?: string; x?: number; y?: number; html?: string; [k: string]: unknown }
export interface Page {
  id?: string;
  strokes?: unknown[];
  texts?: Array<TextBox | string>;
  images?: unknown[];
  bg?: unknown;
  [k: string]: unknown;
}

export function blankPage(): Page {
  return { id: newId('p'), strokes: [], texts: [], images: [], bg: null };
}

export function contentToPages(content: unknown, format?: string): Page[] {
  const fmt = String(format || 'markdown').toLowerCase();
  if (!content || !String(content).trim()) return [blankPage()];
  if (fmt === 'pages') {
    const pages = content && typeof content === 'object' && 'pages' in content
      ? (content as { pages: unknown }).pages
      : content;
    if (Array.isArray(pages) && pages.length) return pages as Page[];
    return [blankPage()];
  }
  const html = fmt === 'html' ? String(content) : mdToHtmlLite(content);
  const page = blankPage();
  page.texts = [{ id: newId('t'), x: 0.08, y: 0.05, html }];
  return [page];
}

export function pagesToMarkdown(pages: unknown): string {
  if (!Array.isArray(pages)) return '';
  const parts: string[] = [];
  for (const p of pages) {
    const page = (p || {}) as Page;
    const texts = Array.isArray(page.texts) ? page.texts : [];
    for (const t of texts) {
      const html = (t && typeof t === 'object' && typeof (t as TextBox).html === 'string')
        ? (t as TextBox).html
        : (typeof t === 'string' ? t : '');
      const md = htmlToMdLite(html).trim();
      if (md) parts.push(md);
    }
  }
  return parts.join('\n\n');
}

export function stripTagsLite(h: unknown): string {
  return String(h == null ? '' : h).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

export function pageText(p: unknown): string {
  const parts: string[] = [];
  const page = (p || {}) as Page;
  const texts = Array.isArray(page.texts) ? page.texts : [];
  for (const t of texts) {
    const html = (t && typeof t === 'object' && typeof (t as TextBox).html === 'string')
      ? (t as TextBox).html
      : (typeof t === 'string' ? t : '');
    if (html) parts.push(stripTagsLite(html));
  }
  return parts.join('\n');
}

/* ---------- cards (SM-2) ---------- */

export type Grade = 'again' | 'hard' | 'good' | 'easy';
export const GRADES: Grade[] = ['again', 'hard', 'good', 'easy'];
const GRADE_Q: Record<Grade, number> = { again: 0, hard: 3, good: 4, easy: 5 };

export const EASE_START = 2.5, EASE_MIN = 1.3, EASE_MAX = 2.8;
export const AGAIN_DELAY_MS = 10 * 60 * 1000, DAY_MS = 24 * 60 * 60 * 1000;

export interface Card {
  id: string;
  front: string;
  back: string;
  frontImg: string | null;
  backImg: string | null;
  createdAt: number;
  updatedAt: number;
  ease: number;
  interval: number;
  reps: number;
  lapses: number;
  due: number;
  lastReview: number | null;
  suspended: boolean;
  totalReviews: number;
  correctReviews: number;
  [k: string]: unknown;
}

export interface ReviewEntry { t: number; g: Grade; id: string }
export interface DeckOptions { newPerDay: number; maxReviewsPerDay: number }

function clampEase(e: unknown): number {
  const n = num(e, EASE_START);
  if (n < EASE_MIN) return EASE_MIN;
  if (n > EASE_MAX) return EASE_MAX;
  return Math.round(n * 100) / 100;
}

export function normalizeGrade(g: unknown): Grade | null {
  if (g === 'again' || g === 'hard' || g === 'good' || g === 'easy') return g;
  if (g === 0 || g === '0' || g === 'forgot') return 'again';
  if (g === 3 || g === '3') return 'hard';
  if (g === 4 || g === '4') return 'good';
  if (g === 5 || g === '5') return 'easy';
  return null;
}

export function newCard(front: unknown, back: unknown, t?: number): Card {
  const tt = (typeof t === 'number' && Number.isFinite(t)) ? t : nowMs();
  return {
    id: newId('c'), front: String(front == null ? '' : front), back: String(back == null ? '' : back),
    frontImg: null, backImg: null, createdAt: tt, updatedAt: tt,
    ease: EASE_START, interval: 0, reps: 0, lapses: 0, due: tt,
    lastReview: null, suspended: false, totalReviews: 0, correctReviews: 0,
  };
}

export function normalizeCard(card: unknown, t?: number): Card {
  const tt = (typeof t === 'number' && Number.isFinite(t)) ? t : nowMs();
  if (!card || typeof card !== 'object') return newCard('', '', tt);
  const c = card as Card;
  if (typeof c.id !== 'string' || !c.id) c.id = newId('c');
  if (typeof c.front !== 'string') c.front = String(c.front == null ? '' : c.front);
  if (typeof c.back !== 'string') c.back = String(c.back == null ? '' : c.back);
  if (!c.frontImg) c.frontImg = null;
  if (!c.backImg) c.backImg = null;
  if (!Number.isFinite(Number(c.createdAt))) c.createdAt = tt;
  if (!Number.isFinite(Number(c.updatedAt))) c.updatedAt = tt;
  c.ease = clampEase(c.ease);
  c.interval = Math.max(0, Math.round(num(c.interval, 0)));
  c.reps = Math.max(0, Math.round(num(c.reps, 0)));
  c.lapses = Math.max(0, Math.round(num(c.lapses, 0)));
  if (!Number.isFinite(Number(c.due))) c.due = tt;
  if (c.lastReview != null && !Number.isFinite(Number(c.lastReview))) c.lastReview = null;
  c.suspended = !!c.suspended;
  c.totalReviews = Math.max(0, Math.round(num(c.totalReviews, 0)));
  c.correctReviews = Math.max(0, Math.round(num(c.correctReviews, 0)));
  if (c.correctReviews > c.totalReviews) c.correctReviews = c.totalReviews;
  return c;
}

export function normalizeDeckOptions(o: unknown): DeckOptions {
  const opts = (o && typeof o === 'object') ? (o as Record<string, unknown>) : {};
  return {
    newPerDay: Math.max(1, Math.min(500, Math.round(num(opts.newPerDay, 20)))),
    maxReviewsPerDay: Math.max(1, Math.min(2000, Math.round(num(opts.maxReviewsPerDay, 100)))),
  };
}

export function normalizeReviewLog(log: unknown): ReviewEntry[] {
  if (!Array.isArray(log)) return [];
  const out: ReviewEntry[] = [];
  for (const e of log) {
    if (!e || typeof e !== 'object') continue;
    const entry = e as { t?: unknown; g?: unknown; id?: unknown };
    const t = Number(entry.t);
    const g = normalizeGrade(entry.g);
    if (!Number.isFinite(t) || !g) continue;
    out.push({ t: Math.round(t), g, id: typeof entry.id === 'string' ? entry.id : '' });
  }
  return out.length > 1000 ? out.slice(out.length - 1000) : out;
}

function easeAfter(ease: number, q: number): number {
  if (q < 3) return clampEase(ease);
  return clampEase(num(ease, EASE_START) + (0.1 - (5 - q) * (0.08 + (5 - q) * 0.02)));
}

export function intervalAfter(card: { interval?: unknown; reps?: unknown; ease?: unknown } | null, grade: Grade): number {
  const prev = Math.max(0, Math.round(num(card && card.interval, 0)));
  const reps = Math.max(0, Math.round(num(card && card.reps, 0)));
  const ease = clampEase(card && card.ease);
  if (grade === 'again') return 0;
  if (reps <= 0) return grade === 'easy' ? 4 : 1;
  if (grade === 'hard') return Math.max(1, Math.round(prev * 1.2) || 1);
  if (grade === 'easy') {
    if (reps === 1) return 6;
    return Math.max(1, Math.round(prev * ease * 1.3));
  }
  if (reps === 1) return 6;
  return Math.max(1, Math.round(prev * ease));
}

export function previewIntervals(card: Card | Record<string, unknown> | null): { again: number; hard: number; good: number; easy: number } {
  const c = normalizeCard({ ...(card || {}) });
  return { again: 0, hard: intervalAfter(c, 'hard'), good: intervalAfter(c, 'good'), easy: intervalAfter(c, 'easy') };
}

export function gradeCardInPlace(card: Card, grade: Grade | unknown, t?: number): Card | null {
  const g = normalizeGrade(grade);
  if (!g || !card || typeof card !== 'object') return null;
  const tt = (typeof t === 'number' && Number.isFinite(t)) ? t : nowMs();
  normalizeCard(card, tt);
  const q = GRADE_Q[g];
  if (g === 'again') {
    card.reps = 0; card.lapses += 1; card.interval = 0; card.due = tt + AGAIN_DELAY_MS;
  } else {
    card.interval = intervalAfter(card, g);
    card.ease = easeAfter(card.ease, q);
    card.reps += 1;
    card.due = tt + card.interval * DAY_MS;
  }
  card.lastReview = tt; card.updatedAt = tt;
  card.totalReviews += 1;
  if (g !== 'again') card.correctReviews += 1;
  return card;
}

export function isDue(card: Card | null | undefined, t?: number): boolean {
  if (!card || card.suspended) return false;
  const tt = (typeof t === 'number' && Number.isFinite(t)) ? t : nowMs();
  return num(card.due, 0) <= tt;
}

export interface DeckStats {
  total: number; active: number; suspended: number; fresh: number; due: number;
  learned: number; leeches: number; accuracy: number | null;
  forecast: Array<{ dayOffset: number; due: number }>;
  streak: number;
}

export function deckStats(cards: unknown, reviewLog: unknown, t?: number): DeckStats {
  const tt = (typeof t === 'number' && Number.isFinite(t)) ? t : nowMs();
  const list = Array.isArray(cards) ? cards : [];
  const s: DeckStats = { total: list.length, active: 0, suspended: 0, fresh: 0, due: 0, learned: 0, leeches: 0, accuracy: null, forecast: [], streak: 0 };
  let ok = 0, all = 0;
  for (const item of list) {
    const c = normalizeCard(item, tt);
    if (c.suspended) { s.suspended++; continue; }
    s.active++;
    if (!c.lastReview) s.fresh++; else s.learned++;
    if (isDue(c, tt)) s.due++;
    if (c.lapses >= 3) s.leeches++;
    all += c.totalReviews; ok += c.correctReviews;
  }
  if (all > 0) s.accuracy = Math.round((ok / all) * 1000) / 10;
  // forecast next 7 days (day 0 = today/overdue)
  for (let d = 0; d < 7; d++) {
    const from = tt + d * DAY_MS, to = from + DAY_MS;
    let n = 0;
    for (const cc of list) {
      if (!cc || typeof cc !== 'object' || (cc as Card).suspended) continue;
      const due = num((cc as Card).due, 0);
      if (d === 0 ? due <= to : (due > from && due <= to)) n++;
    }
    s.forecast.push({ dayOffset: d, due: n });
  }
  // streak from reviewLog (consecutive days up to today/yesterday)
  try {
    const days = new Set<number>();
    for (const e of normalizeReviewLog(reviewLog)) {
      const dk = new Date(e.t); dk.setHours(0, 0, 0, 0);
      days.add(dk.getTime());
    }
    let cur = new Date(tt); cur.setHours(0, 0, 0, 0);
    if (!days.has(cur.getTime())) cur = new Date(cur.getTime() - DAY_MS);
    while (days.has(cur.getTime())) { s.streak++; cur = new Date(cur.getTime() - DAY_MS); }
  } catch { /* streak stays 0 */ }
  return s;
}

/* ---------- envelope ---------- */

export type ContentKind = 'notebook' | 'flashcards';

export interface DecodedContent {
  pages: Page[];
  kind: ContentKind;
  cards: Card[];
  deckOptions: unknown;
  reviewLog: ReviewEntry[];
}

export interface EncodeOpts {
  pages?: Page[];
  kind?: string;
  cards?: Card[];
  deckOptions?: unknown;
  reviewLog?: ReviewEntry[];
}

export function encodeContent(opts: EncodeOpts): string {
  const o = opts || {};
  const pages = Array.isArray(o.pages) ? o.pages : [];
  const isDeck = o.kind === 'flashcards' || o.kind === 'deck';
  /* deck marker: kind, cards, or review log. deckOptions alone does NOT make
   * a deck; deckOptions count only when the book is a deck anyway. */
  const hasDeck = isDeck
    || (Array.isArray(o.cards) && o.cards.length > 0)
    || (Array.isArray(o.reviewLog) && o.reviewLog.length > 0);
  if (!hasDeck) return JSON.stringify({ v: 1, pages });
  return JSON.stringify({
    v: 2,
    pages,
    kind: 'flashcards',
    cards: Array.isArray(o.cards) ? o.cards.map((c) => normalizeCard(c)) : [],
    deckOptions: normalizeDeckOptions(o.deckOptions),
    reviewLog: normalizeReviewLog(o.reviewLog),
  });
}

export function decodeContent(contentStr: unknown): DecodedContent {
  const out: DecodedContent = { pages: [], kind: 'notebook', cards: [], deckOptions: null, reviewLog: [] };
  if (!contentStr) return out;
  let p: unknown = null;
  try { p = JSON.parse(String(contentStr)); } catch { return out; }
  if (!p || typeof p !== 'object') return out;
  const obj = p as Record<string, unknown>;
  if (Array.isArray(obj.pages)) out.pages = obj.pages as Page[];
  else if (Array.isArray(p)) out.pages = p as Page[];
  if (obj.kind === 'flashcards' || obj.kind === 'deck') out.kind = 'flashcards';
  if (Array.isArray(obj.cards)) out.cards = obj.cards as Card[];
  if (obj.deckOptions && typeof obj.deckOptions === 'object') out.deckOptions = obj.deckOptions;
  if (Array.isArray(obj.reviewLog)) out.reviewLog = obj.reviewLog as ReviewEntry[];
  return out;
}

export function docText(doc: { title?: unknown; pages?: unknown; cards?: unknown }): string {
  const parts: string[] = [];
  if (doc && doc.title) parts.push(String(doc.title));
  const md = pagesToMarkdown(doc && doc.pages);
  if (md) parts.push(md);
  const cards = (doc && Array.isArray(doc.cards)) ? doc.cards : [];
  for (const c of cards) {
    const card = (c || {}) as { front?: unknown; back?: unknown };
    if (card.front) parts.push(stripTagsLite(card.front));
    if (card.back) parts.push(stripTagsLite(card.back));
  }
  return parts.join('\n');
}

export function snippetFor(text: unknown, tokens: string[], maxLen?: number): string {
  const max = maxLen || 160;
  const str = String(text || '');
  const low = str.toLowerCase();
  let ix = -1;
  for (const tok of tokens) {
    const at = low.indexOf(tok);
    if (at >= 0 && (ix < 0 || at < ix)) ix = at;
  }
  const flat = str.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  if (ix < 0) return flat.slice(0, max) + ' …';
  const from = Math.max(0, ix - 60);
  return (from > 0 ? '… ' : '') + flat.slice(from, from + max) + ' …';
}

/* row <-> doc */

export interface McpRow {
  id?: string;
  title?: string;
  folderId?: string | null;
  content?: string;
  createdAt?: string | null;
  updatedAt?: string | null;
  [k: string]: unknown;
}

export interface McpDoc {
  id: string;
  title: string;
  folderId: string | null;
  kind: ContentKind;
  updatedAt: string | null;
  pages: number;
  markdown?: string;
  truncated?: boolean;
  cards?: Card[];
  cardsTruncated?: boolean;
  cardsTotal?: number;
  deckOptions?: DeckOptions;
  [k: string]: unknown;
}

export function docFromRow(row: McpRow | null, opts?: { includeContent?: boolean; cardsLimit?: number }): McpDoc {
  const o = opts || {};
  const dec = decodeContent(row && (row.content || ''));
  const md = pagesToMarkdown(dec.pages);
  const doc: McpDoc = {
    id: (row && (row.id || (row as { $id?: string }).$id)) || '',
    title: (row && row.title) || 'Unbenannt',
    folderId: (row && (row.folderId || null)) || null,
    kind: dec.kind,
    updatedAt: (row && (row.updatedAt || (row as { $updatedAt?: string }).$updatedAt)) || null,
    pages: dec.pages.length,
  };
  if (o.includeContent !== false) {
    doc.markdown = md.slice(0, INLINE_MARKDOWN_MAX + 500);
    doc.truncated = md.length > INLINE_MARKDOWN_MAX + 500;
  }
  if (dec.kind === 'flashcards') {
    const max = Math.max(1, Math.min(200, num(o.cardsLimit, 200)));
    doc.cards = dec.cards.slice(0, max).map((c) => normalizeCard(c));
    doc.cardsTruncated = dec.cards.length > max;
    doc.cardsTotal = dec.cards.length;
    doc.deckOptions = normalizeDeckOptions(dec.deckOptions);
  }
  return doc;
}

/* ---------- search (query language lite, scoring like app) ---------- */

export function extractTagsLite(s: unknown): string[] {
  const out: string[] = [];
  String(s == null ? '' : s).replace(/(^|\s)#([\w/-]+)/g, (m, _pre: string, tag: string) => {
    out.push(String(tag).toLowerCase());
    return m;
  });
  return out;
}

export function extractTasksLite(md: unknown): { todo: string[]; done: string[] } {
  const todo: string[] = [], done: string[] = [];
  String(md == null ? '' : md).split('\n').forEach((ln) => {
    const t = /-\s*\[\s\]\s*(.*)$/.exec(ln);
    if (t) { todo.push((t[1] || '').trim()); return; }
    const d = /-\s*\[[xX]\]\s*(.*)$/.exec(ln);
    if (d) { done.push((d[1] || '').trim()); }
  });
  return { todo, done };
}

export interface QueryToken { text: string; negated: boolean; op: string | null; raw: string }

export function parseQueryLite(q: unknown): QueryToken[][] {
  const query = String(q == null ? '' : q);
  const groups = query.split(/\s+OR\s+/);
  return groups.map((g) => {
    const tokens: QueryToken[] = [];
    const re = /(-)?"([^"]+)"|(-)?(\S+)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(g)) !== null) {
      const neg = !!(m[1] || m[3]);
      const text = m[2] !== undefined ? m[2] : m[4];
      if (!text) continue;
      let op: string | null = null, val = text;
      const cm = /^(file|path|tag|task-todo|task-done|task):(.*)$/i.exec(text);
      if (cm) { op = cm[1]!.toLowerCase(); val = cm[2]!; }
      tokens.push({ text: val.toLowerCase(), negated: neg, op, raw: text });
    }
    return tokens;
  }).filter((g) => g.length > 0);
}

export interface SearchDoc {
  id: string;
  title?: string;
  markdown?: string;
  kind?: string;
  cards?: Array<{ front?: string; back?: string }>;
  [k: string]: unknown;
}

function matchDoc(doc: SearchDoc, groups: QueryToken[][]): number {
  const title = String(doc.title || '').toLowerCase();
  const text = String(doc.markdown || '').toLowerCase();
  let cardText = '';
  (doc.cards || []).forEach((c) => {
    cardText += ' ' + stripTagsLite(c.front).toLowerCase() + ' ' + stripTagsLite(c.back).toLowerCase();
  });
  const full = text + cardText;
  const tags = extractTagsLite(String(doc.title || '') + '\n' + (doc.markdown || ''));
  const tasks = extractTasksLite(doc.markdown || '');
  let score = 0, matched = false;
  for (const toks of groups) {
    let ok = true, gs = 0;
    for (const tk of toks) {
      let hit = false, w = 0;
      if (tk.op === 'file' || tk.op === 'path') {
        hit = title.indexOf(tk.text) >= 0;
        w = 10;
      } else if (tk.op === 'tag') {
        const needle = tk.text.replace(/^#/, '');
        hit = tags.some((t) => t.indexOf(needle) === 0);
        w = 5;
      } else if (tk.op === 'task-todo' || tk.op === 'task') {
        hit = tasks.todo.some((t) => t.toLowerCase().indexOf(tk.text) >= 0) ||
          (tk.op === 'task' && tasks.done.some((t) => t.toLowerCase().indexOf(tk.text) >= 0));
        w = 3;
      } else if (tk.op === 'task-done') {
        hit = tasks.done.some((t) => t.toLowerCase().indexOf(tk.text) >= 0);
        w = 3;
      } else if (tk.text.charAt(0) === '#') {
        const nt = tk.text.slice(1);
        hit = tags.some((t) => t.indexOf(nt) === 0);
        w = hit && title.indexOf(tk.text) >= 0 ? 10 : 5;
        if (title.indexOf(tk.text) >= 0) { hit = true; w = 10; }
      } else {
        const inTitle = title.indexOf(tk.text) >= 0;
        const inText = full.indexOf(tk.text) >= 0;
        hit = inTitle || inText;
        w = (inTitle ? 10 : 0) + (inText ? 1 : 0);
        const tagHit = tags.some((t) => t.indexOf(tk.text) === 0);
        if (tagHit) { hit = true; w += 5; }
      }
      if (tk.negated) {
        if (hit) { ok = false; break; }
      } else {
        if (!hit) { ok = false; break; }
        gs += w;
      }
    }
    if (ok) { matched = true; score = Math.max(score, gs); }
  }
  return matched ? score : -1;
}

export interface SearchHit { id: string; title: string; score: number; snippet: string }

export function advancedSearchDocs(docs: SearchDoc[], query: unknown, limit?: unknown): SearchHit[] {
  const groups = parseQueryLite(query);
  if (!groups.length) return [];
  const q = String(query || '');
  const out: SearchHit[] = [];
  for (const d of docs) {
    const s = matchDoc(d, groups);
    if (s >= 0) {
      const toks = q.toLowerCase().split(/[^a-z0-9äöüß#]+/).filter((t) => t.length >= 2);
      out.push({
        id: d.id, title: d.title || 'Unbenannt', score: s,
        snippet: snippetFor(String(d.markdown || '').replace(/\s+/g, ' '), toks),
      });
    }
  }
  out.sort((a, b) => b.score - a.score || String(a.title).localeCompare(String(b.title), 'de'));
  const n = Math.max(1, Math.min(100, num(limit, 20)));
  return out.slice(0, n);
}

/* ---------- graph (wikilinks [[...]]) ---------- */

const WIKILINK_RE = /\[\[([^\]]+)\]\]/g;

export function extractWikilinks(input: unknown): string[] {
  const out: string[] = [];
  const s = String(input == null ? '' : input);
  if (!s) return out;
  WIKILINK_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = WIKILINK_RE.exec(s)) !== null) {
    let inner = m[1]!;
    const pipe = inner.indexOf('|');
    if (pipe !== -1) inner = inner.slice(0, pipe);
    const hash = inner.indexOf('#');
    if (hash !== -1) inner = inner.slice(0, hash);
    const target = inner.trim();
    if (target) out.push(target);
  }
  return out;
}

export interface GraphNode { id: string; title: string; kind: string }
export interface GraphEdge { from: string; toTitle: string; to: string | null }
export interface Graph { nodes: GraphNode[]; edges: GraphEdge[] }

export function buildGraph(docs: SearchDoc[]): Graph {
  const nodes = (docs || []).map((d) => ({ id: d.id, title: d.title || 'Unbenannt', kind: d.kind || 'notebook' }));
  const byTitle: Record<string, string> = {};
  nodes.forEach((n) => { byTitle[String(n.title).toLowerCase()] = n.id; });
  const edges: GraphEdge[] = [];
  (docs || []).forEach((d) => {
    const links = extractWikilinks(d.markdown || '');
    const seen: Record<string, boolean> = {};
    links.forEach((t) => {
      const key = String(t).toLowerCase();
      if (seen[key]) return;
      seen[key] = true;
      edges.push({ from: d.id, toTitle: t, to: byTitle[key] || null });
    });
  });
  return { nodes, edges };
}

export function localGraph(full: Graph, startId: string, depth?: unknown): Graph {
  const maxDepth = Math.max(0, Math.min(3, num(depth, 1)));
  const adj: Record<string, string[]> = {};
  full.edges.forEach((e) => {
    if (!e.to) return;
    (adj[e.from] = adj[e.from] || []).push(e.to);
    (adj[e.to] = adj[e.to] || []).push(e.from);
  });
  const seen: Record<string, boolean> = {};
  let frontier = [startId];
  let d = 0;
  seen[startId] = true;
  while (frontier.length && d < maxDepth) {
    const next: string[] = [];
    frontier.forEach((id) => {
      (adj[id] || []).forEach((nb) => {
        if (!seen[nb]) { seen[nb] = true; next.push(nb); }
      });
    });
    frontier = next; d++;
  }
  return {
    nodes: full.nodes.filter((n) => seen[n.id]),
    edges: full.edges.filter((e) => e.to && seen[e.from] && seen[e.to]),
  };
}

/* ---------- validation ---------- */

export function checkTitle(t: unknown): void {
  if (t !== undefined && String(t).length > TITLE_MAX) throw new Error('title zu lang (max ' + TITLE_MAX + ' Zeichen)');
}

export function checkContentBytes(contentStr: string): void {
  if (Buffer.byteLength(contentStr, 'utf8') > CONTENT_MAX_BYTES) {
    throw new Error('Inhalt zu groß (max ' + Math.round(CONTENT_MAX_BYTES / 1024) + ' KB pro Schreibvorgang)');
  }
}

export function checkCards(cards: unknown, required?: boolean): Card[] {
  if (cards === undefined) {
    if (required) throw new Error('cards fehlt (Array aus {front, back})');
    return [];
  }
  if (!Array.isArray(cards)) throw new Error('cards muss ein Array sein');
  if (!cards.length && required) throw new Error('cards ist leer');
  if (cards.length > BULK_CARDS_MAX) throw new Error('max ' + BULK_CARDS_MAX + ' Karten pro Aufruf');
  return cards.map((c, i) => {
    if (!c || typeof c !== 'object') throw new Error('cards[' + i + '] ist kein Objekt');
    const card = c as { front?: unknown; back?: unknown };
    return newCard(card.front, card.back);
  });
}
