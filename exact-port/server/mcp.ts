/* Federwerk MCP server core (JSON-RPC 2.0, TypeScript ESM, no external deps).
 *
 * Faithful port + merge of:
 *   - mcpserver/index.js   -> protocol engine `createMcpHandler` + `runStdio`,
 *                             PROTOCOL_VERSION, SERVER_VERSION, jsonRpcError,
 *                             toolResult, all 26 tools
 *   - mcpserver/content.js -> content model (Federwerk v1/v2 envelope, pages,
 *                             markdown-lite, query-language search, wikilink
 *                             graph, validation) — "content model from Federwerk"
 *   - mcpserver/llm.js     -> OpenAI-compatible LLM adapter + `parseCards`
 *
 * SM-2 is NOT re-implemented: shared logic comes from
 * `../modules/federwerk/flashcards.ts`. Core data model from
 * `../modules/federwerk/types.ts` (+ markdown from
 * `../modules/federwerk/markdown.ts`, re-exported).
 *
 * SQLite backend `createMcpDeps` (server/mcp.js) lives in `mcp-server.ts`;
 * known bug `throw newFoundDeleted()` -> `throw notFoundDeleted()` fixed there.
 */

import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline';
import {
  EASE_START, EASE_MIN, EASE_MAX, AGAIN_DELAY_MS, DAY_MS,
  GRADES, GRADE_Q, MATURE_DAYS, REVIEW_LOG_MAX, LEECH_LAPSES, DECK_OPTIONS_DEFAULT,
  normalizeGrade, newCard, normalizeCard, normalizeReviewLog,
  easeAfter, intervalAfter, previewIntervals, gradeCard, isDue,
  deckOptions, dayKey, currentStreak, forecastDue, leeches, maturity, stripTags,
} from '../modules/federwerk/flashcards.ts';
import type { Card, Grade, ReviewEntry, DeckOptions } from '../modules/federwerk/flashcards.ts';
import type { Page, TextBox } from '../modules/federwerk/types.ts';

/* ---------------- protocol constants ---------------- */

export const PROTOCOL_VERSION = '2024-11-05';
export const SERVER_VERSION = '1.1.0';

/* ---------------- Federwerk content model ---------------- */

export {
  EASE_START, EASE_MIN, EASE_MAX, AGAIN_DELAY_MS, DAY_MS,
  GRADES, GRADE_Q, MATURE_DAYS, REVIEW_LOG_MAX, LEECH_LAPSES, DECK_OPTIONS_DEFAULT,
  normalizeGrade, newCard, normalizeCard, normalizeReviewLog,
  easeAfter, intervalAfter, previewIntervals, gradeCard, isDue,
  deckOptions, dayKey, currentStreak, forecastDue, leeches, maturity, stripTags,
};
export type { Card, Grade, ReviewEntry, DeckOptions };

export type {
  Point, Stroke, TextBox, ImageItem, PageSize, Page,
  BookKind, Book, Folder, Library,
} from '../modules/federwerk/types.ts';
export { FORMAT_VERSION, CANVAS_W, CANVAS_H } from '../modules/federwerk/types.ts';
export { mdToHtml, htmlToMd, isMarkdown, safeUrl, escapeHtml } from '../modules/federwerk/markdown.ts';

/* ---------- sizes / ids ---------- */

export const OFFLOAD_BYTES = 40000;
export const INLINE_ROW_MAX = 60000;
export const INLINE_MARKDOWN_MAX = 8000;
export const CONTENT_MAX_BYTES = 200000;
export const TITLE_MAX = 200;
export const BULK_CARDS_MAX = 100;
export const MAX_FOLDER_MOVE = 100;

const ROW_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,35}$/;

export function nowMs(): number { return Date.now(); }
export function nowIso(ms?: number | null): string { try { return new Date(ms == null ? Date.now() : ms).toISOString(); } catch { return new Date(0).toISOString(); } }
export function num(v: unknown, fb: number): number { const n = Number(v); return Number.isFinite(n) ? n : fb; }

export function newId(prefix?: string): string {
  const p = prefix || 'n';
  try {
    const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
    if (c && typeof c.randomUUID === 'function') return p + c.randomUUID().replace(/-/g, '').slice(0, 12);
  } catch { /* fallback below */ }
  try { return p + randomBytes(8).toString('hex').slice(0, 12); } catch { /* fallback below */ }
  return p + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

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
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>)[c]);
}

/* ---------- markdown <-> HTML (lite subset; Federwerk-compatible output) ---------- */

export function mdToHtmlLite(src: unknown): string {
  const text = String(src == null ? '' : src).replace(/\r\n?/g, '\n');
  if (!text.trim()) return '';
  let html = escHtml(text);
  html = html.replace(/```(\w*)\n?([\s\S]*?)(?:```|$)/g, (_m, _lang, code: string) => '<pre><code>' + String(code).replace(/\n$/, '') + '</code></pre>');
  html = html.replace(/`([^`\n]+)`/g, '<code>$1</code>');
  html = html.replace(/^###### (.*)$/gm, '<h6>$1</h6>').replace(/^##### (.*)$/gm, '<h5>$1</h5>').replace(/^#### (.*)$/gm, '<h4>$1</h4>')
    .replace(/^### (.*)$/gm, '<h3>$1</h3>').replace(/^## (.*)$/gm, '<h2>$1</h2>').replace(/^# (.*)$/gm, '<h1>$1</h1>');
  html = html.replace(/^(\s*)[-*] \[ \] (.*)$/gm, '$1<ul><li><input type="checkbox" data-marker=" "> $2</li></ul>')
    .replace(/^(\s*)[-*] \[[xX]\] (.*)$/gm, '$1<ul><li><input type="checkbox" data-marker="x" checked> $2</li></ul>');
  html = html.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/__([^_]+)__/g, '<b>$1</b>').replace(/\*([^*\n]+)\*/g, '<i>$1</i>').replace(/(^|\W)_([^_\n]+)_(\W|$)/g, '$1<i>$2</i>$3');
  html = html.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>').replace(/\[\[([^\]|#]+)(?:\|([^\]]+))?\]\]/g, '<a data-wikilink="$1">$2</a>');
  const parts = html.split(/\n{2,}/).map((blk) => {
    const t = blk.trim();
    if (!t) return '';
    if (/^<(h[1-6]|ul|ol|pre|blockquote|hr)/i.test(t)) return t;
    if (/^<li>/i.test(t)) return '<ul>' + t + '</ul>';
    return '<p>' + t.replace(/\n/g, '<br>') + '</p>';
  }).filter(Boolean);
  let out = parts.join('\n');
  out = out.replace(/<a data-wikilink="([^"]+)"><\/a>/g, '<a data-wikilink="$1">$1</a>');
  return out;
}

export function htmlToMdLite(html: unknown): string {
  let s = String(html == null ? '' : html);
  s = s.replace(/<input[^>]*>/gi, (im) => { const dm = /data-marker="([ xX\/])"/.exec(im); let mk = dm ? dm[1].toLowerCase() : (/checked/i.test(im) ? 'x' : ' '); if (mk === 'X') mk = 'x'; return mk === 'x' ? '- [x] ' : '- [ ] '; });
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
  s = s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/gi, ' ');
  s = s.replace(/&amp;/g, '&'); // intentionally last (no double decoding)
  return s.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

/* ---------- pages / envelope ---------- */

export function blankPage(): Page { return { id: newId('p'), strokes: [], texts: [], images: [], bg: null }; }

export function contentToPages(content: unknown, format?: string): Page[] {
  const fmt = String(format || 'markdown').toLowerCase();
  if (!content || !String(content).trim()) return [blankPage()];
  if (fmt === 'pages') {
    const src = content as { pages?: unknown };
    const pages = (content && typeof content === 'object' && src.pages ? src.pages : content);
    if (Array.isArray(pages) && pages.length) return pages as Page[];
    return [blankPage()];
  }
  const html = (fmt === 'html') ? String(content) : mdToHtmlLite(content);
  const page = blankPage();
  page.texts = [{ id: newId('t'), x: 0.08, y: 0.05, html }];
  return [page];
}

export function pagesToMarkdown(pages: unknown): string {
  if (!Array.isArray(pages)) return '';
  const parts: string[] = [];
  for (const p of pages) {
    const texts = (p && typeof p === 'object' && Array.isArray((p as { texts?: unknown }).texts)) ? (p as { texts: unknown[] }).texts : [];
    for (const t of texts) {
      const html = (t && typeof t === 'object' && typeof (t as { html?: unknown }).html === 'string') ? (t as { html: string }).html : (typeof t === 'string' ? t : '');
      const md = htmlToMdLite(html).trim();
      if (md) parts.push(md);
    }
  }
  return parts.join('\n\n');
}

export function stripTagsLite(h: unknown): string { return String(h == null ? '' : h).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim(); }

export function pageText(p: unknown): string {
  const parts: string[] = [];
  const texts = (p && typeof p === 'object' && Array.isArray((p as { texts?: unknown }).texts)) ? (p as { texts: unknown[] }).texts : [];
  for (const t of texts) {
    const html = (t && typeof t === 'object' && typeof (t as { html?: unknown }).html === 'string') ? (t as { html: string }).html : (typeof t === 'string' ? t : '');
    if (html) parts.push(stripTagsLite(html));
  }
  return parts.join('\n');
}

/* ---------- content envelope v1/v2 (Federwerk) ---------- */

export interface EncodeContentOptions { pages?: unknown[]; kind?: string; cards?: unknown[]; deckOptions?: unknown; reviewLog?: unknown }

export function encodeContent(opts: EncodeContentOptions): string {
  const o = opts || {};
  const pages = Array.isArray(o.pages) ? o.pages : [];
  const isDeckKind = o.kind === 'flashcards' || o.kind === 'deck';
  const hasDeck = isDeckKind || (Array.isArray(o.cards) && o.cards.length > 0) || (Array.isArray(o.reviewLog) && o.reviewLog.length > 0);
  if (!hasDeck) return JSON.stringify({ v: 1, pages });
  return JSON.stringify({ v: 2, pages, kind: 'flashcards', cards: Array.isArray(o.cards) ? o.cards.map((c) => normalizeCard(c)) : [], deckOptions: normalizeDeckOptions(o.deckOptions), reviewLog: normalizeReviewLog(o.reviewLog) });
}

export interface DecodedContent { pages: Page[]; kind: string; cards: Card[]; deckOptions: Partial<DeckOptions> | null; reviewLog: ReviewEntry[] }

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
  if (obj.deckOptions && typeof obj.deckOptions === 'object') out.deckOptions = obj.deckOptions as Partial<DeckOptions>;
  if (Array.isArray(obj.reviewLog)) out.reviewLog = obj.reviewLog as ReviewEntry[];
  return out;
}

/* ---------- search-index helpers ---------- */

export function docText(doc: unknown): string {
  const parts: string[] = [];
  const d = (doc && typeof doc === 'object' ? doc : {}) as { title?: unknown; pages?: unknown; cards?: unknown };
  if (d.title) parts.push(String(d.title));
  const md = pagesToMarkdown(d.pages);
  if (md) parts.push(md);
  const cards = Array.isArray(d.cards) ? d.cards : [];
  for (const raw of cards) { const c = (raw || {}) as { front?: unknown; back?: unknown }; if (c.front) parts.push(stripTagsLite(c.front)); if (c.back) parts.push(stripTagsLite(c.back)); }
  return parts.join('\n');
}

export function snippetFor(text: unknown, tokens: string[], maxLen?: number): string {
  const max = maxLen || 160;
  const low = String(text || '').toLowerCase();
  let ix = -1;
  for (const tok of tokens) { const at = low.indexOf(tok); if (at >= 0 && (ix < 0 || at < ix)) ix = at; }
  const flat = String(text || '').replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  if (ix < 0) return flat.slice(0, max) + ' …';
  const from = Math.max(0, ix - 60);
  return (from > 0 ? '… ' : '') + flat.slice(from, from + max) + ' …';
}

/* ---------- row <-> doc ---------- */

export interface DocFromRowOptions { includeContent?: boolean; cardsLimit?: number }
export interface McpDoc { id: string; title: string; folderId: string | null; kind: string; updatedAt: string | null; pages: number; markdown?: string; truncated?: boolean; cards?: Card[]; cardsTruncated?: boolean; cardsTotal?: number; deckOptions?: DeckOptions; [key: string]: unknown }
export interface ContentRow { $id?: string; id?: string; title?: string; folderId?: string | null; content?: string; updatedAt?: string | null; $updatedAt?: string | null; [key: string]: unknown }

export function docFromRow(row: ContentRow | null | undefined, opts?: DocFromRowOptions): McpDoc {
  const o = opts || {};
  const dec = decodeContent(row && (row.content || ''));
  const md = pagesToMarkdown(dec.pages);
  const doc: McpDoc = {
    id: (row && (row.$id || row.id)) || '', title: (row && row.title) || 'Unbenannt', folderId: (row && (row.folderId || null)) || null,
    kind: dec.kind, updatedAt: (row && (row.updatedAt || row.$updatedAt)) || null, pages: dec.pages.length,
  };
  if (o.includeContent !== false) { doc.markdown = md.slice(0, INLINE_MARKDOWN_MAX + 500); doc.truncated = md.length > INLINE_MARKDOWN_MAX + 500; }
  if (dec.kind === 'flashcards') {
    const max = Math.max(1, Math.min(200, num(o.cardsLimit, 200)));
    doc.cards = dec.cards.slice(0, max).map((c) => normalizeCard(c));
    doc.cardsTruncated = dec.cards.length > max;
    doc.cardsTotal = dec.cards.length;
    doc.deckOptions = normalizeDeckOptions(dec.deckOptions);
  }
  return doc;
}

export interface DocParts { title?: string; folderId?: string | null; pages?: unknown[]; kind?: string; cards?: unknown[]; deckOptions?: unknown; reviewLog?: unknown; createdAt?: string | number | null; contentFileId?: string | null }
export interface RowData { content: string; data: Record<string, unknown> }

export function rowDataFromDocParts(parts: DocParts, userId: string, existing?: DocParts & { title?: string; folderId?: string | null; createdAt?: string | number | null; contentFileId?: string | null }): RowData {
  const ex = existing || {};
  const pick = <T>(v: T | undefined, fallback: T): T => (v !== undefined ? v : fallback);
  const content = encodeContent({
    pages: pick(parts.pages, ex.pages || []),
    kind: pick(parts.kind, ex.kind),
    cards: pick(parts.cards, ex.cards),
    deckOptions: pick(parts.deckOptions, ex.deckOptions),
    reviewLog: pick(parts.reviewLog, ex.reviewLog),
  });
  const t = nowMs();
  return {
    content,
    data: {
      userId, title: pick(parts.title, ex.title || 'Unbenannt'), content, contentFileId: ex.contentFileId || null,
      folderId: parts.folderId !== undefined ? (parts.folderId || null) : (ex.folderId || null),
      createdAt: ex.createdAt || nowIso(t), updatedAt: nowIso(t), deletedAt: null,
    },
  };
}

/* ---------- SM-2 shared (modules/federwerk/flashcards.ts) ---------- */

export function normalizeDeckOptions(o: unknown): DeckOptions { return deckOptions({ deckOptions: o }); }
export function gradeCardInPlace(card: Card | null | undefined, grade: unknown, t?: number): Card | null { return gradeCard(card, grade, t); }

export interface McpDeckStats { total: number; active: number; suspended: number; fresh: number; due: number; learned: number; leeches: number; accuracy: number | null; forecast: { dayOffset: number; due: number }[]; streak: number }

export function deckStats(cards: unknown, reviewLog: unknown, t?: number): McpDeckStats {
  const now = typeof t === 'number' && Number.isFinite(t) ? t : Date.now();
  const list: Card[] = Array.isArray(cards) ? (cards as Card[]) : [];
  const s: McpDeckStats = { total: list.length, active: 0, suspended: 0, fresh: 0, due: 0, learned: 0, leeches: 0, accuracy: null, forecast: [], streak: 0 };
  let ok = 0; let all = 0;
  for (let i = 0; i < list.length; i++) {
    const raw = list[i];
    const c = (raw && typeof raw === 'object') ? normalizeCard(raw, now) : newCard('', '', now);
    if (raw && typeof raw === 'object') list[i] = c; // heal in place
    if (c.suspended) { s.suspended++; continue; }
    s.active++;
    if (!c.lastReview) s.fresh++; else s.learned++;
    if (isDue(c, now)) s.due++;
    if (Math.max(0, Math.round(num(c.lapses, 0))) >= LEECH_LAPSES) s.leeches++;
    all += Math.max(0, Math.round(num(c.totalReviews, 0)));
    ok += Math.max(0, Math.round(num(c.correctReviews, 0)));
  }
  if (all > 0) s.accuracy = Math.round((ok / all) * 1000) / 10;
  for (let d = 0; d < 7; d++) {
    const from = now + d * DAY_MS; const to = from + DAY_MS; let n = 0;
    for (const cc of list) { if (!cc || cc.suspended) continue; const due = num(cc.due, 0); if (d === 0 ? due <= to : (due > from && due <= to)) n++; }
    s.forecast.push({ dayOffset: d, due: n });
  }
  try { s.streak = currentStreak(normalizeReviewLog(reviewLog), now); } catch { s.streak = 0; }
  return s;
}

/* ---------- search (query language lite; scoring like Federwerk search) ---------- */

export function extractTagsLite(s: unknown): string[] { const out: string[] = []; String(s == null ? '' : s).replace(/(^|\s)#([\w/-]+)/g, (m, _pre, tag: string) => { out.push(String(tag).toLowerCase()); return m; }); return out; }
export interface ExtractedTasks { todo: string[]; done: string[] }
export function extractTasksLite(md: unknown): ExtractedTasks {
  const todo: string[] = []; const done: string[] = [];
  String(md == null ? '' : md).split('\n').forEach((ln) => { const t = ln.match(/-\s*\[\s\]\s*(.*)$/); if (t) { todo.push((t[1] || '').trim()); return; } const d = ln.match(/-\s*\[[xX]\]\s*(.*)$/); if (d) { done.push((d[1] || '').trim()); } });
  return { todo, done };
}

export interface QueryToken { text: string; negated: boolean; op: string | null; raw: string }
export function parseQueryLite(q: unknown): QueryToken[][] {
  const query = String(q == null ? '' : q);
  return query.split(/\s+OR\s+/).map((g) => {
    const tokens: QueryToken[] = []; const re = /(-)?"([^"]+)"|(-)?(\S+)/g; let m: RegExpExecArray | null;
    while ((m = re.exec(g)) !== null) {
      const neg = !!(m[1] || m[3]); const text = m[2] !== undefined ? m[2] : m[4]; if (!text) continue;
      let op: string | null = null; let val = text; const cm = /^(file|path|tag|task-todo|task-done|task):(.*)$/i.exec(text); if (cm) { op = cm[1].toLowerCase(); val = cm[2]; }
      tokens.push({ text: val.toLowerCase(), negated: neg, op, raw: text });
    }
    return tokens;
  }).filter((g) => g.length > 0);
}

export interface SearchDoc { id: string; title?: string; markdown?: string; kind?: string; cards?: Array<{ front?: string; back?: string }>; [key: string]: unknown }

export function matchDoc(doc: SearchDoc, groups: QueryToken[][]): number {
  const title = String(doc.title || '').toLowerCase(); const text = String(doc.markdown || '').toLowerCase();
  let cardText = ''; (doc.cards || []).forEach((c) => { cardText += ' ' + stripTagsLite(c.front).toLowerCase() + ' ' + stripTagsLite(c.back).toLowerCase(); });
  const full = text + cardText; const tags = extractTagsLite(String(doc.title || '') + '\n' + (doc.markdown || '')); const tasks = extractTasksLite(doc.markdown || '');
  let score = 0; let matched = false;
  for (const toks of groups) {
    let ok = true; let gs = 0;
    for (const tk of toks) {
      let hit = false; let w = 0;
      if (tk.op === 'file' || tk.op === 'path') { hit = title.indexOf(tk.text) >= 0; w = 10; }
      else if (tk.op === 'tag') { const needle = tk.text.replace(/^#/, ''); hit = tags.some((t) => t.indexOf(needle) === 0); w = 5; }
      else if (tk.op === 'task-todo' || tk.op === 'task') { hit = tasks.todo.some((t) => t.toLowerCase().indexOf(tk.text) >= 0) || (tk.op === 'task' && tasks.done.some((t) => t.toLowerCase().indexOf(tk.text) >= 0)); w = 3; }
      else if (tk.op === 'task-done') { hit = tasks.done.some((t) => t.toLowerCase().indexOf(tk.text) >= 0); w = 3; }
      else if (tk.text.charAt(0) === '#') { const nt = tk.text.slice(1); hit = tags.some((t) => t.indexOf(nt) === 0); w = hit && title.indexOf(tk.text) >= 0 ? 10 : 5; if (title.indexOf(tk.text) >= 0) { hit = true; w = 10; } }
      else { const inTitle = title.indexOf(tk.text) >= 0; const inText = full.indexOf(tk.text) >= 0; hit = inTitle || inText; w = (inTitle ? 10 : 0) + (inText ? 1 : 0); const tagHit = tags.some((t) => t.indexOf(tk.text) === 0); if (tagHit) { hit = true; w += 5; } }
      if (tk.negated) { if (hit) { ok = false; break; } } else { if (!hit) { ok = false; break; } gs += w; }
    }
    if (ok) { matched = true; score = Math.max(score, gs); }
  }
  return matched ? score : -1;
}

export interface AdvancedSearchHit { id: string; title: string; score: number; snippet: string }
export function advancedSearchDocs(docs: SearchDoc[], query: string, limit?: number): AdvancedSearchHit[] {
  const groups = parseQueryLite(query); if (!groups.length) return [];
  const out: AdvancedSearchHit[] = [];
  for (const doc of docs) { const s = matchDoc(doc, groups); if (s >= 0) { const toks = String(query || '').toLowerCase().split(/[^a-z0-9äöüß#]+/).filter((t) => t.length >= 2); out.push({ id: doc.id, title: doc.title || 'Unbenannt', score: s, snippet: snippetFor(String(doc.markdown || '').replace(/\s+/g, ' '), toks) }); } }
  out.sort((a, b) => b.score - a.score || String(a.title).localeCompare(String(b.title), 'de'));
  return out.slice(0, Math.max(1, Math.min(100, num(limit, 20))));
}

/* ---------- graph (wikilinks [[...]]) ---------- */

const WIKILINK_RE = /\[\[([^\]]+)\]\]/g;
export function extractWikilinks(input: unknown): string[] {
  const out: string[] = []; const s = String(input == null ? '' : input); if (!s) return out;
  const re = new RegExp(WIKILINK_RE.source, 'g'); let m: RegExpExecArray | null;
  while ((m = re.exec(s)) !== null) { let inner = m[1]; const pipe = inner.indexOf('|'); if (pipe !== -1) inner = inner.slice(0, pipe); const hash = inner.indexOf('#'); if (hash !== -1) inner = inner.slice(0, hash); const target = inner.trim(); if (target) out.push(target); }
  return out;
}

export interface GraphNode { id: string; title: string; kind: string }
export interface GraphEdge { from: string; toTitle: string; to: string | null }
export interface Graph { nodes: GraphNode[]; edges: GraphEdge[] }

export function buildGraph(docs: SearchDoc[]): Graph {
  const list = docs || []; const nodes: GraphNode[] = list.map((d) => ({ id: d.id, title: d.title || 'Unbenannt', kind: d.kind || 'notebook' }));
  const byTitle: Record<string, string> = {}; nodes.forEach((n) => { byTitle[String(n.title).toLowerCase()] = n.id; });
  const edges: GraphEdge[] = [];
  list.forEach((d) => { const links = extractWikilinks(d.markdown || ''); const seen: Record<string, boolean> = {}; links.forEach((t) => { const key = String(t).toLowerCase(); if (seen[key]) return; seen[key] = true; edges.push({ from: d.id, toTitle: t, to: byTitle[key] || null }); }); });
  return { nodes, edges };
}

export function localGraph(full: Graph, startId: string, depth?: number): Graph {
  const dep = Math.max(0, Math.min(3, num(depth, 1))); const adj: Record<string, string[]> = {};
  full.edges.forEach((e) => { if (!e.to) return; (adj[e.from] = adj[e.from] || []).push(e.to); (adj[e.to] = adj[e.to] || []).push(e.from); });
  const seen: Record<string, boolean> = {}; let frontier = [startId]; let d = 0; seen[startId] = true;
  while (frontier.length && d < dep) { const next: string[] = []; frontier.forEach((id) => { (adj[id] || []).forEach((nb) => { if (!seen[nb]) { seen[nb] = true; next.push(nb); } }); }); frontier = next; d++; }
  return { nodes: full.nodes.filter((n) => seen[n.id]), edges: full.edges.filter((e) => !!e.to && seen[e.from] && seen[e.to]) };
}

/* ---------- validation ---------- */

export function checkTitle(t: unknown): void { if (t !== undefined && String(t).length > TITLE_MAX) throw new Error('title zu lang (max ' + TITLE_MAX + ' Zeichen)'); }

export function utf8Length(s: string): number {
  try { const B = (globalThis as { Buffer?: { byteLength(s: string, enc: string): number } }).Buffer; if (B) return B.byteLength(s, 'utf8'); } catch { /* fallback */ }
  return new TextEncoder().encode(s).length;
}

export function checkContentBytes(contentStr: string): void { if (utf8Length(contentStr) > CONTENT_MAX_BYTES) throw new Error('Inhalt zu groß (max ' + Math.round(CONTENT_MAX_BYTES / 1024) + ' KB pro Schreibvorgang)'); }

export interface CardInput { front?: unknown; back?: unknown }
export function checkCards(cards: unknown, required?: boolean): Card[] {
  if (cards === undefined) { if (required) throw new Error('cards fehlt (Array aus {front, back})'); return []; }
  if (!Array.isArray(cards)) throw new Error('cards muss ein Array sein');
  if (!cards.length && required) throw new Error('cards ist leer');
  if (cards.length > BULK_CARDS_MAX) throw new Error('max ' + BULK_CARDS_MAX + ' Karten pro Aufruf');
  return cards.map((c, i) => { if (!c || typeof c !== 'object') throw new Error('cards[' + i + '] ist kein Objekt'); return newCard((c as CardInput).front, (c as CardInput).back); });
}

/* ---------- errors ---------- */

export interface McpError extends Error { status?: number }
export function notFound(what?: string): McpError { const e = new Error(what || 'Document not found') as McpError; e.status = 404; return e; }
/** Known-bug fix: original `throw newFoundDeleted()` -> `throw notFoundDeleted()`. */
export function notFoundDeleted(): McpError { const e = new Error('Document has been deleted') as McpError; e.status = 404; return e; }
/** Alias. */ export const notFoundDeletedError = notFoundDeleted;

/* ---------------- JSON-RPC 2.0 protocol engine ---------------- */

export interface JsonRpcRequest { jsonrpc: '2.0'; id?: string | number | null; method: string; params?: unknown; [key: string]: unknown }
export interface JsonRpcError { code: number; message: string; data?: unknown }
export interface JsonRpcSuccess { jsonrpc: '2.0'; id: string | number | null; result: unknown }
export interface JsonRpcFailure { jsonrpc: '2.0'; id: string | number | null; error: JsonRpcError }
export type JsonRpcResponse = JsonRpcSuccess | JsonRpcFailure;

export function jsonRpcError(id: unknown, code: number, message: string): JsonRpcFailure { return { jsonrpc: '2.0', id: id == null ? null : (id as string | number), error: { code, message } }; }
export interface ToolResult { content: Array<{ type: 'text'; text: string }>; structuredContent?: unknown; [key: string]: unknown }
export function toolResult(text: string, structuredContent?: unknown): ToolResult { return { content: [{ type: 'text', text }], ...(structuredContent === undefined ? {} : { structuredContent }) }; }

export type McpDepFn = (...args: any[]) => any;
export interface McpDeps { [key: string]: McpDepFn | undefined }
export type McpHandler = (request: JsonRpcRequest) => Promise<JsonRpcResponse | null>;

const LIMIT = { type: 'integer', minimum: 1, maximum: 100, description: 'Max results (1-100)' };
export interface ToolSchema { type: string; properties?: Record<string, unknown>; required?: string[]; [key: string]: unknown }
export interface ToolDef { name: string; description: string; inputSchema: ToolSchema }

export const TOOLS: ToolDef[] = [
  { name: 'session_info', description: 'Show the current Appwrite login: signed in as (email, userId), whether the session belongs to this MCP (ownedByMcp) and when it expires. Never returns passwords.', inputSchema: { type: 'object', properties: {} } },
  { name: 'login', description: 'Sign in with the configured Appwrite credentials (E-Mail/Passwort from env or the credential store) and create a session. Use after a session error or to switch users.', inputSchema: { type: 'object', properties: {} } },
  { name: 'logout', description: 'Sign out: ends the session this MCP created. Refuses to delete sessions it does not own (e.g. a browser session passed in as APPWRITE_SESSION) so the app stays logged in.', inputSchema: { type: 'object', properties: {} } },
  { name: 'list_documents', description: 'List Federwerk documents for the authenticated user. Optional kind filter (notebook|flashcards).', inputSchema: { type: 'object', properties: { limit: { ...LIMIT, description: 'Max documents to return (1-100)' }, folderId: { type: 'string', description: 'Filter documents by folder ID' }, kind: { type: 'string', enum: ['notebook', 'flashcards'], description: 'Filter by document type' } } } },
  { name: 'get_document', description: 'Get one Federwerk document by its Appwrite row ID (with markdown content; decks include cards).', inputSchema: { type: 'object', properties: { id: { type: 'string', minLength: 1, description: 'Document ID' } }, required: ['id'] } },
  { name: 'list_folders', description: 'List the complete Federwerk folder tree for the authenticated user.', inputSchema: { type: 'object', properties: {} } },
  { name: 'search_documents', description: 'Search Federwerk document titles and contents (substring; for query language use advanced_search).', inputSchema: { type: 'object', properties: { query: { type: 'string', minLength: 1, description: 'Search term' }, limit: LIMIT }, required: ['query'] } },
  { name: 'advanced_search', description: 'Query-language search (SPEC-07 light): OR (uppercase), -negation, "phrases", file:/path:/tag:/task:/task-todo:/task-done:. Scores title 10 > tag 5 > task 3 > text 1.', inputSchema: { type: 'object', properties: { query: { type: 'string', minLength: 1 }, limit: LIMIT }, required: ['query'] } },
  { name: 'get_graph', description: 'Wikilink graph ([[...]]) over all documents. With id: local subgraph up to depth (max 3).', inputSchema: { type: 'object', properties: { id: { type: 'string', description: 'Document ID for local subgraph' }, depth: { type: 'integer', minimum: 0, maximum: 3, description: 'Neighborhood depth (default 1)' } } } },
  { name: 'create_document', description: 'Create a note like a human in the editor. content is markdown by default (contentFormat: markdown|html|text).', inputSchema: { type: 'object', properties: { title: { type: 'string', maxLength: 200, description: 'Note title' }, content: { type: 'string', description: 'Note body (markdown default)' }, contentFormat: { type: 'string', enum: ['markdown', 'html', 'text'], description: 'Body format (default markdown)' }, folderId: { type: 'string', description: 'Folder ID (omit = unsorted)' }, kind: { type: 'string', enum: ['notebook', 'flashcards'], description: 'Document type (default notebook)' } }, required: ['title'] } },
  { name: 'update_document', description: 'Update title/body/folder of a note. append=true appends the body as new textbox instead of replacing.', inputSchema: { type: 'object', properties: { id: { type: 'string', minLength: 1 }, title: { type: 'string', maxLength: 200 }, content: { type: 'string' }, contentFormat: { type: 'string', enum: ['markdown', 'html', 'text'] }, folderId: { type: 'string', description: 'New folder ID (empty string = unsorted)' }, append: { type: 'boolean', description: 'Append body instead of replacing' } }, required: ['id'] } },
  { name: 'delete_document', description: 'Delete a note (default: tombstone like the app sync; permanent=true deletes the row).', inputSchema: { type: 'object', properties: { id: { type: 'string', minLength: 1 }, permanent: { type: 'boolean', description: 'Hard-delete the row (default false)' } }, required: ['id'] } },
  { name: 'duplicate_document', description: 'Duplicate a note (with pages and, for decks, cards) under a new title.', inputSchema: { type: 'object', properties: { id: { type: 'string', minLength: 1 }, title: { type: 'string', maxLength: 200, description: 'Title of the copy' } }, required: ['id'] } },
  { name: 'move_document', description: 'Move a note into another folder (empty folderId = unsorted).', inputSchema: { type: 'object', properties: { id: { type: 'string', minLength: 1 }, folderId: { type: 'string', description: 'Target folder ID (empty = unsorted)' } }, required: ['id'] } },
  { name: 'create_folder', description: 'Create a folder (optionally nested via parentId).', inputSchema: { type: 'object', properties: { name: { type: 'string', minLength: 1, maxLength: 60 }, parentId: { type: 'string', description: 'Parent folder ID' } }, required: ['name'] } },
  { name: 'rename_folder', description: 'Rename a folder.', inputSchema: { type: 'object', properties: { id: { type: 'string', minLength: 1 }, name: { type: 'string', minLength: 1, maxLength: 60 } }, required: ['id', 'name'] } },
  { name: 'delete_folder', description: 'Delete a folder. Contained documents move to moveDocumentsTo (default unsorted).', inputSchema: { type: 'object', properties: { id: { type: 'string', minLength: 1 }, moveDocumentsTo: { type: 'string', description: 'Target folder for contained docs (empty = unsorted)' } }, required: ['id'] } },
  { name: 'create_deck', description: 'Create a flashcard deck (SM-2) like via "Neues Deck", optionally with first cards [{front, back}].', inputSchema: { type: 'object', properties: { title: { type: 'string', maxLength: 200 }, folderId: { type: 'string' }, cards: { type: 'array', maxItems: 100, items: { type: 'object', properties: { front: { type: 'string' }, back: { type: 'string' } }, required: ['front', 'back'] } } }, required: ['title'] } },
  { name: 'list_cards', description: 'List cards of a deck (filter: all|due|new).', inputSchema: { type: 'object', properties: { deckId: { type: 'string', minLength: 1 }, filter: { type: 'string', enum: ['all', 'due', 'new'], description: 'Default all' }, limit: LIMIT }, required: ['deckId'] } },
  { name: 'add_cards', description: 'Add flashcards to a deck (max 100 per call).', inputSchema: { type: 'object', properties: { deckId: { type: 'string', minLength: 1 }, cards: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'object', properties: { front: { type: 'string' }, back: { type: 'string' } }, required: ['front', 'back'] } } }, required: ['deckId', 'cards'] } },
  { name: 'update_card', description: 'Edit front/back of a card or (un)suspend it.', inputSchema: { type: 'object', properties: { deckId: { type: 'string', minLength: 1 }, cardId: { type: 'string', minLength: 1 }, front: { type: 'string' }, back: { type: 'string' }, suspended: { type: 'boolean' } }, required: ['deckId', 'cardId'] } },
  { name: 'delete_card', description: 'Delete a card from a deck.', inputSchema: { type: 'object', properties: { deckId: { type: 'string', minLength: 1 }, cardId: { type: 'string', minLength: 1 } }, required: ['deckId', 'cardId'] } },
  { name: 'review_card', description: 'Grade a card SM-2 style (again|hard|good|easy) like tapping the buttons in the app.', inputSchema: { type: 'object', properties: { deckId: { type: 'string', minLength: 1 }, cardId: { type: 'string', minLength: 1 }, grade: { type: 'string', enum: ['again', 'hard', 'good', 'easy'], description: 'again=Nochmal, hard=Hart, good=Gut, easy=Leicht' } }, required: ['deckId', 'cardId', 'grade'] } },
  { name: 'deck_stats', description: 'Deck statistics: totals, due/new/learned, accuracy, leeches, 7-day forecast, streak.', inputSchema: { type: 'object', properties: { deckId: { type: 'string', minLength: 1 } }, required: ['deckId'] } },
  { name: 'ask_tutor', description: 'Tutor-Chat via LLM (DeepSeek). modes: explain (Schritt-fuer-Schritt), socratic (fragend), solve (Hilfe bei Aufgabe), quiz (Selbsttest).', inputSchema: { type: 'object', properties: { prompt: { type: 'string', minLength: 1, description: 'Frage/Problem des Schuelers.' }, deckId: { type: 'string', description: 'Optionale Deck-ID als Lernkontext.' }, mode: { type: 'string', enum: ['explain', 'socratic', 'solve', 'quiz'], description: 'Tutor-Modus. Default explain.' } }, required: ['prompt'] } },
  { name: 'generate_cards', description: 'LLM generiert Karteikarten (front/back) aus Prompt, Notiz oder Deck-Inhalt.', inputSchema: { type: 'object', properties: { prompt: { type: 'string', minLength: 1, description: 'Thema/Frage fuer die Karten.' }, deckId: { type: 'string', description: 'Ziel-Deck (Karten werden hinzugefuegt); ohne Deck wird neu erstellt.' }, sourceDeckId: { type: 'string', description: 'Quell-Deck (Lernkontext).' }, count: { type: 'integer', minimum: 1, maximum: 100, description: 'Anzahl Karten. Default 10.' } }, required: ['prompt'] } },
];

export const TOOL_NAMES: string[] = TOOLS.map((t) => t.name);

export function createMcpHandler(deps?: McpDeps): McpHandler {
  const d: McpDeps = deps || {};
  const need = (name: string): McpDepFn => { const fn = d[name]; if (typeof fn !== 'function') throw new Error(`Tool nicht verfugbar (Backend ohne ${name})`); return fn; };

  async function callTool(name: string, args: unknown): Promise<ToolResult> {
    const input: Record<string, unknown> = (args && typeof args === 'object') ? (args as Record<string, unknown>) : {};
    const call = async (dep: string, ...a: unknown[]): Promise<unknown> => need(dep)(...a);
    if (name === 'session_info') { const rows = await call('sessionInfo'); return toolResult(JSON.stringify(rows), rows); }
    if (name === 'login') { const rows = await call('login'); return toolResult(JSON.stringify(rows), rows); }
    if (name === 'logout') { const rows = await call('logout'); return toolResult(JSON.stringify(rows), rows); }
    if (name === 'list_documents') { const rows = await call('listDocuments', input.limit, input.folderId, input); return toolResult(JSON.stringify(rows), rows); }
    if (name === 'get_document') { if (!input.id) throw new Error('id is required'); const row = await call('getDocument', String(input.id), input); return toolResult(JSON.stringify(row), row); }
    if (name === 'list_folders') { const rows = await call('listFolders', input); return toolResult(JSON.stringify(rows), rows); }
    if (name === 'search_documents') { if (!input.query) throw new Error('query is required'); const rows = await call('searchDocuments', String(input.query), input.limit, input); return toolResult(JSON.stringify(rows), rows); }
    if (name === 'advanced_search') { if (!input.query) throw new Error('query is required'); const rows = await call('advancedSearch', String(input.query), input.limit, input); return toolResult(JSON.stringify(rows), rows); }
    if (name === 'get_graph') { const rows = await call('getGraph', input.id ? String(input.id) : null, input.depth, input); return toolResult(JSON.stringify(rows), rows); }
    if (name === 'create_document') { if (!input.title) throw new Error('title is required'); const row = await call('createDocument', input); return toolResult(JSON.stringify(row), row); }
    if (name === 'update_document') { if (!input.id) throw new Error('id is required'); const row = await call('updateDocument', String(input.id), input); return toolResult(JSON.stringify(row), row); }
    if (name === 'delete_document') { if (!input.id) throw new Error('id is required'); const row = await call('deleteDocument', String(input.id), input); return toolResult(JSON.stringify(row), row); }
    if (name === 'duplicate_document') { if (!input.id) throw new Error('id is required'); const row = await call('duplicateDocument', String(input.id), input); return toolResult(JSON.stringify(row), row); }
    if (name === 'move_document') { if (!input.id) throw new Error('id is required'); const row = await call('moveDocument', String(input.id), input.folderId, input); return toolResult(JSON.stringify(row), row); }
    if (name === 'create_folder') { if (!input.name) throw new Error('name is required'); const row = await call('createFolder', input); return toolResult(JSON.stringify(row), row); }
    if (name === 'rename_folder') { if (!input.id) throw new Error('id is required'); if (!input.name) throw new Error('name is required'); const row = await call('renameFolder', String(input.id), String(input.name), input); return toolResult(JSON.stringify(row), row); }
    if (name === 'delete_folder') { if (!input.id) throw new Error('id is required'); const row = await call('deleteFolder', String(input.id), input); return toolResult(JSON.stringify(row), row); }
    if (name === 'create_deck') { if (!input.title) throw new Error('title is required'); const row = await call('createDeck', input); return toolResult(JSON.stringify(row), row); }
    if (name === 'list_cards') { if (!input.deckId) throw new Error('deckId is required'); const rows = await call('listCards', String(input.deckId), input.filter, input.limit, input); return toolResult(JSON.stringify(rows), rows); }
    if (name === 'add_cards') { if (!input.deckId) throw new Error('deckId is required'); if (!input.cards) throw new Error('cards is required'); const rows = await call('addCards', String(input.deckId), input.cards, input); return toolResult(JSON.stringify(rows), rows); }
    if (name === 'update_card') { if (!input.deckId) throw new Error('deckId is required'); if (!input.cardId) throw new Error('cardId is required'); const row = await call('updateCard', String(input.deckId), String(input.cardId), input); return toolResult(JSON.stringify(row), row); }
    if (name === 'delete_card') { if (!input.deckId) throw new Error('deckId is required'); if (!input.cardId) throw new Error('cardId is required'); const row = await call('deleteCard', String(input.deckId), String(input.cardId), input); return toolResult(JSON.stringify(row), row); }
    if (name === 'review_card') { if (!input.deckId) throw new Error('deckId is required'); if (!input.cardId) throw new Error('cardId is required'); if (!input.grade) throw new Error('grade is required'); const row = await call('reviewCard', String(input.deckId), String(input.cardId), String(input.grade), input); return toolResult(JSON.stringify(row), row); }
    if (name === 'deck_stats') { if (!input.deckId) throw new Error('deckId is required'); const row = await call('deckStats', String(input.deckId), input); return toolResult(JSON.stringify(row), row); }
    if (name === 'ask_tutor') { if (!input.prompt) throw new Error('prompt is required'); const rows = await call('askTutor', String(input.deckId || ''), input); return toolResult(JSON.stringify(rows), rows); }
    if (name === 'generate_cards') { if (!input.prompt) throw new Error('prompt is required'); const rows = await call('generateCards', String(input.deckId || ''), input); return toolResult(JSON.stringify(rows), rows); }
    throw new Error(`Unknown tool: ${name}`);
  }

  return async function handle(request: JsonRpcRequest): Promise<JsonRpcResponse | null> {
    const id = request && (request as { id?: unknown }).id;
    if (!request || request.jsonrpc !== '2.0' || typeof request.method !== 'string') return jsonRpcError(id, -32600, 'Invalid JSON-RPC request');
    try {
      if (request.method === 'initialize') {
        const params = (request.params || {}) as { protocolVersion?: unknown };
        return { jsonrpc: '2.0', id: (id ?? null) as string | number | null, result: { protocolVersion: params.protocolVersion || PROTOCOL_VERSION, capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'federwerk-appwrite', version: SERVER_VERSION } } };
      }
      if (request.method === 'notifications/initialized' || request.method === 'ping') return request.id === undefined ? null : { jsonrpc: '2.0', id: (id ?? null) as string | number | null, result: {} };
      if (request.method === 'tools/list') return { jsonrpc: '2.0', id: (id ?? null) as string | number | null, result: { tools: TOOLS } };
      if (request.method === 'tools/call') { const params = (request.params || {}) as { name?: string; arguments?: unknown }; return { jsonrpc: '2.0', id: (id ?? null) as string | number | null, result: await callTool(params.name as string, params.arguments) }; }
      return jsonRpcError(id, -32601, `Method not found: ${request.method}`);
    } catch (error) {
      const message = (error && typeof error === 'object' && 'message' in error && typeof (error as { message?: unknown }).message === 'string') ? (error as { message: string }).message : 'MCP request failed';
      return jsonRpcError(id, -32000, message);
    }
  };
}

/* ---------------- stdio transport ---------------- */

export function runStdio(handler: McpHandler): void {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: false });
  rl.on('line', (line: string) => { void (async () => {
    const trimmed = line.trim(); if (!trimmed) return;
    try { const req = JSON.parse(trimmed) as JsonRpcRequest; const res = await handler(req); if (res !== null && res !== undefined) process.stdout.write(JSON.stringify(res) + '\n'); }
    catch (err) { const msg = (err && typeof err === 'object' && 'message' in err) ? String((err as { message?: unknown }).message) : String(err); process.stdout.write(JSON.stringify(jsonRpcError(null, -32700, 'Parse error: ' + msg)) + '\n'); }
  })(); });
  process.stderr.write('Federwerk MCP Server running on stdio\n');
}

/* ---------------- LLM adapter (OpenAI-compatible; DeepSeek default) ---------------- */

export const DEFAULT_LLM_BASE_URL = 'https://api.deepseek.com/v1';
export const DEFAULT_LLM_MODEL = 'deepseek-chat';
export const DEFAULT_BASE_URL = DEFAULT_LLM_BASE_URL;
export const DEFAULT_MODEL = DEFAULT_LLM_MODEL;
export interface LlmMessage { role?: string; content?: string }
export interface LlmAskOptions { temperature?: number; maxTokens?: number }
export interface LlmResult { content: string; model: string; usage: unknown }
export interface Llm { baseUrl: string; model: string; ask(messages: LlmMessage[], opts?: LlmAskOptions): Promise<LlmResult> }
export interface CreateLlmOptions { baseUrl?: string; apiKey?: string; model?: string; fetchImpl?: (url: string, init?: unknown) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }> }

function envVar(name: string): string { try { return (typeof process !== 'undefined' && process.env ? (process.env[name] || '') : ''); } catch { return ''; } }

export function createLlm(opts?: CreateLlmOptions): Llm {
  const o = opts || {};
  const baseUrl = String(o.baseUrl || envVar('DEEPSEEK_BASE_URL') || DEFAULT_LLM_BASE_URL).replace(/\/+$/, '');
  const apiKey = o.apiKey || envVar('DEEPSEEK_API_KEY') || '';
  const model = String(o.model || envVar('DEEPSEEK_MODEL') || DEFAULT_LLM_MODEL);
  const globalFetch = (globalThis as { fetch?: CreateLlmOptions['fetchImpl'] }).fetch;
  const fetchImpl = o.fetchImpl || (typeof globalFetch === 'function' ? globalFetch.bind(globalThis) : null);
  if (!fetchImpl) { const e = new Error('LLM-Adapter: kein fetch verfuegbar') as Error & { status?: number }; e.status = 500; throw e; }
  const fi = fetchImpl;
  async function ask(messages: LlmMessage[], askOpts?: LlmAskOptions): Promise<LlmResult> {
    const a = askOpts || {};
    const body = { model, messages: (Array.isArray(messages) ? messages : []).map((m) => ({ role: (m && m.role) ? String(m.role) : 'user', content: String((m && m.content) || '') })), temperature: typeof a.temperature === 'number' ? a.temperature : 0.2, max_tokens: typeof a.maxTokens === 'number' ? a.maxTokens : 2000 };
    const r = await fi(baseUrl.replace(/\/+$/, '') + '/chat/completions', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(apiKey ? { Authorization: 'Bearer ' + apiKey } : {}) }, body: JSON.stringify(body) });
    let data: unknown = null; try { data = await r.json(); } catch { data = null; }
    if (!r.ok) { const d = data as { error?: { message?: string } | string } | null; const msg = (d && d.error && (typeof d.error === 'string' ? d.error : d.error.message)) || ('HTTP ' + r.status); const e = new Error('LLM-Anfrage fehlgeschlagen: ' + msg) as Error & { status?: number }; e.status = r.status; throw e; }
    const d = data as { choices?: Array<{ message?: { content?: string } }>; usage?: unknown } | null;
    const content = (d && d.choices && d.choices[0] && d.choices[0].message && d.choices[0].message.content) || '';
    return { content: String(content || ''), model, usage: (d && d.usage) || null };
  }
  return { baseUrl, model, ask };
}

export function parseCards(text: unknown): Array<{ front: string; back: string }> {
  const raw = String(text || '').trim(); if (!raw) return [];
  const candidates: string[] = [];
  if (raw[0] === '[' || raw[0] === '{') candidates.push(raw);
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i); if (fenced && fenced[1]) candidates.push(fenced[1].trim());
  const openObj = raw.indexOf('{'); const closeObj = raw.lastIndexOf('}'); if (openObj >= 0 && closeObj > openObj) candidates.push(raw.slice(openObj, closeObj + 1));
  const openArr = raw.indexOf('['); const closeArr = raw.lastIndexOf(']'); if (openArr >= 0 && closeArr > openArr) candidates.push(raw.slice(openArr, closeArr + 1));
  for (const candidate of candidates) {
    let parsed: unknown; try { parsed = JSON.parse(candidate); } catch { continue; }
    const arr = Array.isArray(parsed) ? parsed : (parsed && ((parsed as { cards?: unknown }).cards || (parsed as { flashcards?: unknown }).flashcards));
    if (!Array.isArray(arr)) continue;
    const out: Array<{ front: string; back: string }> = [];
    for (const c of arr) { if (!c || typeof c !== 'object') continue; const o = c as { front?: unknown; frontText?: unknown; question?: unknown; back?: unknown; backText?: unknown; answer?: unknown }; const front = String(o.front || o.frontText || o.question || '').trim(); const back = String(o.back || o.backText || o.answer || '').trim(); if (!front && !back) continue; out.push({ front, back }); }
    if (out.length) return out;
  }
  return [];
}


/* server/mcp.js role: `createMcpDeps` (fixed `notFoundDeleted`); defined in mcp-server.ts, re-exported here. */
export { createMcpDeps } from "./mcp-server.ts";
export type { CreateMcpDepsOptions } from "./mcp-server.ts";
