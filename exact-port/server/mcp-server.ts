/* Federwerk MCP server wiring (TypeScript ESM, no external deps).
 *
 * Faithful port + merge of:
 *   - mcpserver/cli.js   -> stdio + HTTP transports, CLI `main`, demo backend
 *   - mcp/index.js       -> Appwrite backend `createAppwriteHandler`, session
 *                           management, `getConfig`, `requireConfig`, `main`,
 *                           offload, patchRow, ... (+ `mcp/mcpserver.js` core)
 *   - mcpserver/login.js -> Appwrite login store + session (`createSession`,
 *                           `deleteSession`, `sessionTokenFrom`, credentials)
 *   - server/mcp.js      -> SQLite backend `createMcpDeps` (exact-port server),
 *                           FIXED known bug: `throw newFoundDeleted()` ->
 *                           `throw notFoundDeleted()`.
 *
 * SM-2 shared logic comes from `../modules/federwerk/flashcards.ts`; content
 * model (`mcp.ts` = mcpserver/content.js + mcpserver/index.js + mcpserver/llm.js)
 * is re-used; nothing is re-implemented.
 */

import { createServer } from 'node:http';
import { webcrypto } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, chmodSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { docs as sqliteDocs } from './db.ts';
import * as sqliteDocsApi from './docs.ts';
import * as sqliteAuth from './auth.ts';
import { notFoundDeleted, type McpError,
  // protocol core
  createMcpHandler, PROTOCOL_VERSION, SERVER_VERSION, runStdio, jsonRpcError, toolResult, TOOLS,
  // content model
  contentToPages, pagesToMarkdown, mdToHtmlLite, htmlToMdLite, stripTagsLite, pageText, snippetFor,
  blankPage, encodeContent, decodeContent, docFromRow, rowDataFromDocParts, docText,
  checkTitle, checkContentBytes, checkCards, normTitle, rowIdFor, newId, nowMs, nowIso, num,
  // SM-2 shared
  normalizeCard, normalizeGrade, normalizeDeckOptions, normalizeReviewLog, newCard,
  gradeCardInPlace, isDue, previewIntervals, deckStats, GRADES,
  // search + graph
  advancedSearchDocs, extractTagsLite, extractTasksLite, parseQueryLite, extractWikilinks, buildGraph, localGraph,
  // llm
  createLlm, parseCards,
  // types
  OFFLOAD_BYTES, INLINE_ROW_MAX, INLINE_MARKDOWN_MAX, MAX_FOLDER_MOVE,
} from './mcp.ts';
import type { McpDeps, McpHandler, JsonRpcRequest, JsonRpcResponse, Card, Grade, ReviewEntry, Page, SearchDoc } from './mcp.ts';

// Re-export the whole core so `mcp-server` alone suffices.
export * from './mcp.ts';

/* ---------------- environment ---------------- */

function env(name: string): string { try { return (typeof process !== 'undefined' && process.env ? (process.env[name] || '') : ''); } catch { return ''; } }

/* ---------------- demo backend (mcpserver/cli.js createDemoHandler) ---------------- */

interface DemoDoc {
  id: string; title: string; folderId: string | null;
  pages: Page[]; kind: string; cards: Card[]; deckOptions: { newPerDay: number; maxReviewsPerDay: number };
  reviewLog: ReviewEntry[]; updatedAt: string; deleted: boolean;
}
interface DemoFolder { id: string; name: string; parentId: string | null }
interface SessionInfo { authenticated: boolean; ownedByMcp: boolean; userId: string; email: string; expiresAt: string | null }

/** In-memory backend with the full toolset (nothing persists after exit). */
export function createDemoHandler(): McpHandler {
  const docs = new Map<string, DemoDoc>();
  const folders = new Map<string, DemoFolder>();
  const session: SessionInfo = { authenticated: false, ownedByMcp: false, userId: '', email: '', expiresAt: null };
  const info = (extra?: Record<string, unknown>) => ({ ...session, ...(extra || {}) });

  const seed: DemoDoc = {
    id: 'demo-1', title: 'Willkommen bei Federwerk', folderId: null,
    pages: contentToPages('Dies ist eine lokale Demo-Notiz.\n\n- [ ] Aufgabe ausprobieren\n- [x] MCP-Server starten', 'markdown'),
    kind: 'notebook', cards: [], deckOptions: normalizeDeckOptions(null),
    reviewLog: [], updatedAt: new Date().toISOString(), deleted: false,
  };
  docs.set(seed.id, seed);
  folders.set('folder-1', { id: 'folder-1', name: 'Hauptordner', parentId: null });

  const liveDocs = () => [...docs.values()].filter((d) => !d.deleted);
  const getDoc = (id: unknown): DemoDoc => {
    const d = docs.get(String(id));
    if (!d || d.deleted) throw new Error('Document not found');
    return d;
  };
  const getFolder = (id: unknown): DemoFolder => {
    const f = folders.get(String(id));
    if (!f) throw new Error('Folder not found');
    return f;
  };
  const toDoc = (d: DemoDoc) => {
    const md = pagesToMarkdown(d.pages);
    const out: Record<string, unknown> = {
      id: d.id, title: d.title, folderId: d.folderId, kind: d.kind,
      updatedAt: d.updatedAt, pages: d.pages.length,
      markdown: md.slice(0, INLINE_MARKDOWN_MAX + 500), truncated: md.length > INLINE_MARKDOWN_MAX + 500,
    };
    if (d.kind === 'flashcards') {
      out.cards = d.cards.slice(0, 200);
      out.cardsTruncated = d.cards.length > 200;
      out.cardsTotal = d.cards.length;
      out.deckOptions = d.deckOptions;
    }
    return out;
  };
  const fullDocs = (): SearchDoc[] => liveDocs().map((d) => ({ ...toDoc(d), markdown: pagesToMarkdown(d.pages), id: d.id, title: d.title, kind: d.kind }));

  const appendPage = (pages: Page[], html: string): Page[] => {
    if (!pages.length) pages.push(blankPage());
    const last = pages[pages.length - 1];
    last.texts = Array.isArray(last.texts) ? last.texts : [];
    last.texts.push({ id: newId('t'), x: 0.08, y: 0.05, html });
    return pages;
  };

  const deps: McpDeps = {
    sessionInfo: async () => info(),
    login: async () => {
      session.authenticated = true; session.ownedByMcp = true;
      session.email = 'demo@federwerk.local'; session.userId = 'demo-user';
      session.expiresAt = new Date(Date.now() + 3600e3).toISOString();
      return info();
    },
    logout: async () => {
      if (!session.authenticated) return info({ loggedOut: false, note: 'Keine Session aktiv' });
      const owned = session.ownedByMcp;
      Object.assign(session, { authenticated: false, ownedByMcp: false, userId: '', email: '', expiresAt: '' });
      return info({ loggedOut: owned });
    },
    listDocuments: async (limit = 100, folderId: unknown = null, opts: unknown = {}) => {
      const max = Math.min(Math.max(Number(limit) || 100, 1), 100);
      const o = (opts || {}) as { folderId?: unknown; kind?: unknown };
      const target = folderId || o.folderId;
      const kind = o.kind;
      return liveDocs()
        .filter((d) => (!target || d.folderId === target) && (!kind || d.kind === kind))
        .slice(0, max).map(toDoc);
    },
    getDocument: async (id: unknown) => toDoc(getDoc(id)),
    listFolders: async () => [...folders.values()],
    searchDocuments: async (query: unknown, limit = 100) => {
      const needle = String(query || '').trim().toLowerCase();
      if (!needle) return [];
      const max = Math.min(Math.max(Number(limit) || 100, 1), 100);
      const out: unknown[] = [];
      for (const d of liveDocs()) {
        const hay = [d.title, pagesToMarkdown(d.pages),
          ...d.cards.map((c) => `${stripTagsLite(c.front)} ${stripTagsLite(c.back)}`)].join('\n').toLowerCase();
        if (hay.includes(needle)) {
          out.push({ id: d.id, title: d.title, snippet: snippetFor(pagesToMarkdown(d.pages), [needle]), updatedAt: d.updatedAt });
        }
        if (out.length >= max) break;
      }
      return out;
    },
    advancedSearch: async (query: unknown, limit?: unknown) => advancedSearchDocs(fullDocs(), String(query || ''), limit as number | undefined),
    getGraph: async (id: unknown, depth: unknown) => {
      const graph = buildGraph(fullDocs());
      if (id) {
        if (!graph.nodes.some((n) => n.id === id)) throw new Error('Document not found');
        return localGraph(graph, String(id), depth == null ? 1 : (depth as number));
      }
      return graph;
    },
    createDocument: async (input: Record<string, unknown> = {}) => {
      checkTitle(input.title);
      if (input.folderId) getFolder(String(input.folderId));
      const kind = input.kind === 'flashcards' ? 'flashcards' : 'notebook';
      const d: DemoDoc = {
        id: newId('n'), title: normTitle(input.title),
        folderId: input.folderId ? String(input.folderId) : null,
        pages: contentToPages(input.content || '', (input.contentFormat as string) || 'markdown'),
        kind, cards: [], deckOptions: normalizeDeckOptions(null), reviewLog: [],
        updatedAt: new Date().toISOString(), deleted: false,
      };
      docs.set(d.id, d);
      return toDoc(d);
    },
    updateDocument: async (id: unknown, input: Record<string, unknown> = {}) => {
      const d = getDoc(id);
      if (input.title !== undefined) { checkTitle(input.title); d.title = normTitle(input.title); }
      if (input.folderId !== undefined) {
        const fid = String(input.folderId || '').trim();
        if (fid) getFolder(fid);
        d.folderId = fid || null;
      }
      if (input.content !== undefined) {
        const pages = contentToPages(input.content || '', (input.contentFormat as string) || 'markdown');
        if (input.append) {
          const html = pages.length && pages[0].texts.length ? (pages[0].texts[0] as { html?: string }).html : '<p></p>';
          appendPage(d.pages, html || '<p></p>');
        } else {
          d.pages = pages;
        }
      }
      d.updatedAt = new Date().toISOString();
      return toDoc(d);
    },
    deleteDocument: async (id: unknown, input: Record<string, unknown> = {}) => {
      const d = getDoc(id);
      if (input && input.permanent) { docs.delete(d.id); return { id: d.id, deleted: true, permanent: true }; }
      d.deleted = true; d.title = '(gelöscht)';
      return { id: d.id, deleted: true, permanent: false };
    },
    duplicateDocument: async (id: unknown, input: Record<string, unknown> = {}) => {
      const d = getDoc(id);
      if (input && input.title !== undefined) checkTitle(input.title);
      const copy: DemoDoc = {
        ...d, id: newId('n'),
        title: input && input.title ? normTitle(input.title) : `${d.title} (Kopie)`,
        pages: JSON.parse(JSON.stringify(d.pages)) as Page[],
        cards: d.cards.map((c) => ({ ...normalizeCard(c), id: newId('c') })),
        updatedAt: new Date().toISOString(), deleted: false,
      };
      docs.set(copy.id, copy);
      return toDoc(copy);
    },
    moveDocument: async (id: unknown, folderId: unknown) => {
      const d = getDoc(id);
      const fid = String(folderId || '').trim();
      if (fid) getFolder(fid);
      d.folderId = fid || null;
      d.updatedAt = new Date().toISOString();
      return toDoc(d);
    },
    createFolder: async (input: Record<string, unknown> = {}) => {
      const name = String(input.name || '').trim().slice(0, 60);
      if (!name) throw new Error('name ist erforderlich');
      if (input.parentId) getFolder(String(input.parentId));
      const f: DemoFolder = { id: newId('f'), name, parentId: input.parentId ? String(input.parentId) : null };
      folders.set(f.id, f);
      return f;
    },
    renameFolder: async (id: unknown, name: unknown) => {
      const f = getFolder(id);
      const clean = String(name || '').trim().slice(0, 60);
      if (!clean) throw new Error('name ist erforderlich');
      f.name = clean;
      return { ...f };
    },
    deleteFolder: async (id: unknown, input: Record<string, unknown> = {}) => {
      getFolder(id);
      const target = input && input.moveDocumentsTo ? String(input.moveDocumentsTo) : '';
      if (target) getFolder(target);
      let moved = 0;
      for (const d of liveDocs()) {
        if (d.folderId === id) { d.folderId = target || null; moved++; }
      }
      folders.delete(String(id));
      return { id, deleted: true, documentsMoved: moved, moveDocumentsTo: target || null };
    },
    createDeck: async (input: Record<string, unknown> = {}) => {
      checkTitle(input.title);
      if (input.folderId) getFolder(String(input.folderId));
      const cards = checkCards(input.cards || [], false);
      const d: DemoDoc = {
        id: newId('n'), title: normTitle(input.title),
        folderId: input.folderId ? String(input.folderId) : null,
        pages: [blankPage()], kind: 'flashcards', cards,
        deckOptions: normalizeDeckOptions(null), reviewLog: [],
        updatedAt: new Date().toISOString(), deleted: false,
      };
      docs.set(d.id, d);
      return toDoc(d);
    },
    listCards: async (deckId: unknown, filter: unknown, limit: unknown) => {
      const d = getDoc(deckId);
      if (d.kind !== 'flashcards') throw new Error('Document is not a deck');
      const t = nowMs();
      const max = Math.min(Math.max(Number(limit) || 100, 1), 100);
      let list = d.cards;
      if (filter === 'due') list = list.filter((c) => isDue(c, t));
      else if (filter === 'new') list = list.filter((c) => !c.lastReview && !c.suspended);
      return list.slice(0, max);
    },
    addCards: async (deckId: unknown, cards: unknown) => {
      const fresh = checkCards(cards, true);
      const d = getDoc(deckId);
      if (d.kind !== 'flashcards') throw new Error('Document is not a deck');
      d.cards.push(...fresh);
      d.updatedAt = new Date().toISOString();
      return fresh;
    },
    updateCard: async (deckId: unknown, cardId: unknown, input: Record<string, unknown> = {}) => {
      const d = getDoc(deckId);
      if (d.kind !== 'flashcards') throw new Error('Document is not a deck');
      const card = d.cards.find((c) => c.id === cardId);
      if (!card) throw new Error('Card not found');
      if (input.front !== undefined) card.front = String(input.front);
      if (input.back !== undefined) card.back = String(input.back);
      if (input.suspended !== undefined) card.suspended = !!input.suspended;
      card.updatedAt = nowMs();
      normalizeCard(card);
      d.updatedAt = new Date().toISOString();
      return card;
    },
    deleteCard: async (deckId: unknown, cardId: unknown) => {
      const d = getDoc(deckId);
      if (d.kind !== 'flashcards') throw new Error('Document is not a deck');
      const ix = d.cards.findIndex((c) => c.id === cardId);
      if (ix < 0) throw new Error('Card not found');
      d.cards.splice(ix, 1);
      d.updatedAt = new Date().toISOString();
      return { deckId, cardId, deleted: true };
    },
    reviewCard: async (deckId: unknown, cardId: unknown, grade: unknown) => {
      const d = getDoc(deckId);
      if (d.kind !== 'flashcards') throw new Error('Document is not a deck');
      const card = d.cards.find((c) => c.id === cardId);
      if (!card) throw new Error('Card not found');
      if (!normalizeGrade(grade)) throw new Error('grade muss again|hard|good|easy sein');
      gradeCardInPlace(card, grade);
      d.reviewLog = normalizeReviewLog([...d.reviewLog, { t: nowMs(), g: normalizeGrade(grade) as Grade, id: String(cardId) }]);
      d.updatedAt = new Date().toISOString();
      return { card, preview: previewIntervals(card) };
    },
    deckStats: async (deckId: unknown) => {
      const d = getDoc(deckId);
      if (d.kind !== 'flashcards') throw new Error('Document is not a deck');
      return { deckId, ...deckStats(d.cards, d.reviewLog) };
    },
  };
  return createMcpHandler(deps);
}

/* ---------------- Appwrite login store (mcpserver/login.js) ---------------- */

export interface AppwriteCredentials { email: string; password: string; endpoint?: string; projectId?: string }

export function credentialsPath(): string {
  const override = env('MCP_CREDENTIALS_FILE') || (typeof process !== 'undefined' ? (process.argv.find((a: string) => a.startsWith('--credentials=')) || '') : '');
  if (override) return String(override.startsWith('--credentials=') ? override.slice(14) : override).trim();
  const base = env('XDG_CONFIG_HOME') || path.join(homedir() || '.', '.config');
  return path.join(base, 'federwerk', 'mcp-credentials.json');
}

/** {email, password, endpoint?, projectId?} — never throws, never logs secrets. */
export function loadCredentials(): AppwriteCredentials {
  const e = {
    email: (env('APPWRITE_EMAIL') || '').trim(),
    password: env('APPWRITE_PASSWORD'),
    endpoint: env('APPWRITE_ENDPOINT'),
    projectId: env('APPWRITE_PROJECT_ID'),
  };
  if (e.email && e.password) return e;
  let raw: string | null = null;
  try { raw = readFileSync(credentialsPath(), 'utf8'); } catch { return e; }
  try {
    const j = JSON.parse(raw ?? '') as Partial<AppwriteCredentials>;
    return {
      email: e.email || String(j.email || '').trim(),
      password: e.password || String(j.password || ''),
      endpoint: e.endpoint || j.endpoint || '',
      projectId: e.projectId || j.projectId || '',
    };
  } catch { return e; }
}

export function saveCredentials(creds: AppwriteCredentials): string {
  const file = credentialsPath();
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify({
    email: creds.email, password: creds.password,
    ...(creds.endpoint ? { endpoint: creds.endpoint } : {}),
    ...(creds.projectId ? { projectId: creds.projectId } : {}),
  }, null, 2), { mode: 0o600 });
  try { chmodSync(file, 0o600); } catch { /* fs without chmod */ }
  return file;
}

/** Appwrite session token: `secret` field or `a_session[_<project>]` cookie. */
export function sessionTokenFrom(data: unknown, headers: unknown, projectId: string): string {
  const secret = data && typeof (data as { secret?: unknown }).secret === 'string' ? String((data as { secret: string }).secret).trim() : '';
  if (secret) return secret;
  const h = headers as { getSetCookie?: () => string[]; get?: (name: string) => string | null } | null;
  const raw = h && typeof h.getSetCookie === 'function'
    ? h.getSetCookie()
    : ((h && h.get && h.get('set-cookie')) ? [h.get('set-cookie') as string] : []);
  const cookies = Array.isArray(raw) ? raw.join(',') : String(raw || '');
  const esc = projectId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`a_session_${esc}=([^;,]+)`).exec(cookies);
  if (m) return decodeURIComponent(m[1]);
  const generic = /a_session[^=]*=([^;,]+)/.exec(cookies);
  return generic ? decodeURIComponent(generic[1]) : '';
}

async function appwriteApi(endpoint: string, projectId: string, pathName: string, opts: { method?: string; body?: string; headers?: Record<string, string> } = {}): Promise<{ data: unknown; headers: unknown }> {
  const res = await fetch(`${endpoint.replace(/\/$/, '')}${pathName}`, {
    ...opts,
    headers: {
      'X-Appwrite-Project': projectId,
      'X-Appwrite-Response-Format': '2.0.0',
      'Content-Type': 'application/json',
      ...(opts.headers || {}),
    },
  });
  const body = await res.text().catch(() => '');
  let data: unknown = null;
  try { data = body ? JSON.parse(body) : null; } catch { data = { message: body }; }
  if (!res.ok) throw new Error(`Appwrite ${res.status}: ${(data as { message?: string } | null)?.message || 'request failed'}`);
  return { data, headers: res.headers };
}

export interface AppwriteSession { token: string; userId: string; email: string; sessionId: string; expire: string | null }

/** Create a user session; returns {token, userId, sessionId, expire} — no password. */
export async function createSession(opts: { endpoint?: string; projectId?: string; email?: string; password?: string }): Promise<AppwriteSession> {
  const endpoint = opts.endpoint || 'https://fra.cloud.appwrite.io/v1';
  const projectId = opts.projectId || '6ab0067c00244c28560a';
  const email = String(opts.email || '').trim();
  const password = String(opts.password || '');
  if (!email || !password) throw new Error('E-Mail und Passwort erforderlich');
  const { data, headers } = await appwriteApi(endpoint, projectId, '/account/sessions/email', { method: 'POST', body: JSON.stringify({ email, password }) });
  const token = sessionTokenFrom(data, headers, projectId);
  if (!token) throw new Error('Login fehlgeschlagen (E-Mail/Passwort prüfen)');
  const me = await appwriteApi(endpoint, projectId, '/account', { headers: { 'X-Appwrite-Session': token } });
  const meData = (me.data || {}) as { $id?: string; email?: string; name?: string; expire?: string };
  const sData = (data || {}) as { $id?: string; expire?: string };
  return {
    token,
    userId: meData.$id || '',
    email: meData.email || meData.name || email,
    sessionId: sData.$id || '',
    expire: sData.expire || null,
  };
}

/** Revoke exactly the given session id (never pauschal all). */
export async function deleteSession(opts: { endpoint?: string; projectId?: string; token?: string; sessionId?: string }): Promise<boolean> {
  const endpoint = opts.endpoint || 'https://fra.cloud.appwrite.io/v1';
  const projectId = opts.projectId || '6ab0067c00244c28560a';
  const token = String(opts.token || '');
  const sessionId = String(opts.sessionId || '');
  if (!token) throw new Error('Session-Token fehlt');
  const target = sessionId ? `/account/sessions/${encodeURIComponent(sessionId)}` : '/account/sessions/current';
  await appwriteApi(endpoint, projectId, target, { method: 'DELETE', headers: { 'X-Appwrite-Session': token } });
  return true;
}

/* ---------------- Appwrite backend (mcp/index.js) ---------------- */

export interface AppwriteConfig {
  endpoint: string;
  projectId: string;
  databaseId: string;
  notesTableId: string;
  foldersTableId: string;
  bucketId: string;
  apiKey?: string;
  session?: string;
  userId?: string;
  token?: string;
}

export function getConfig(): AppwriteConfig {
  return {
    endpoint: env('APPWRITE_ENDPOINT') || 'https://fra.cloud.appwrite.io/v1',
    projectId: env('APPWRITE_PROJECT_ID') || '6ab0067c00244c28560a',
    databaseId: env('APPWRITE_DATABASE_ID') || 'federwerk',
    notesTableId: env('APPWRITE_NOTES_TABLE_ID') || 'notes',
    foldersTableId: env('APPWRITE_FOLDERS_TABLE_ID') || 'folders',
    bucketId: env('APPWRITE_BUCKET_ID') || 'attachments',
    apiKey: env('APPWRITE_API_KEY') || undefined,
    session: env('APPWRITE_SESSION') || undefined,
    userId: env('APPWRITE_USER_ID') || undefined,
    token: env('MCP_TOKEN') || undefined,
  };
}

export function getHeader(headers: unknown, name: string): string {
  if (!headers || typeof headers !== 'object') return '';
  const target = name.toLowerCase();
  for (const [key, val] of Object.entries(headers as Record<string, unknown>)) {
    if (key.toLowerCase() === target && typeof val === 'string') return val;
  }
  return '';
}

export function authValue(headers: unknown): string {
  const auth = getHeader(headers, 'authorization');
  if (auth && auth.startsWith('Bearer ')) return auth.slice(7).trim();
  return getHeader(headers, 'x-mcp-token').trim();
}

export function canLoginFromStore(config: Partial<AppwriteConfig>): boolean {
  if (config.apiKey || config.session) return true;
  try { const c = loadCredentials(); return !!(c && c.email && c.password); } catch { return false; }
}

export function requireConfig(config: AppwriteConfig, headers?: unknown): void {
  if (!config.apiKey && !config.session && !canLoginFromStore(config)) {
    throw new Error('Anmeldedaten erforderlich: APPWRITE_SESSION, APPWRITE_API_KEY oder E-Mail/Passwort (Env APPWRITE_EMAIL/APPWRITE_PASSWORD bzw. `node mcpserver/login.js --save`, siehe docs/mcp.md)');
  }
  if (config.token && authValue(headers) !== config.token) throw new Error('Unauthorized');
}

/* --- session management: API-Key > APPWRITE_SESSION > self-login; `owned` tracks ownership --- */

const sessionState = { token: '', owned: false, sessionId: '', userId: '', email: '', expire: null as string | null };
let cachedSessionUser: { session: string; userId: string } | null = null;

export function resetSession(): void {
  sessionState.token = ''; sessionState.owned = false; sessionState.sessionId = '';
  sessionState.userId = ''; sessionState.email = ''; sessionState.expire = null;
  cachedSessionUser = null;
}

export async function ensureSession(config: AppwriteConfig, opts: { force?: boolean } = {}): Promise<string | null> {
  if (config.apiKey) return null;
  if (config.session) {
    if (sessionState.token !== config.session) {
      sessionState.token = config.session; sessionState.owned = false; sessionState.sessionId = ''; cachedSessionUser = null;
    }
    return sessionState.token;
  }
  if (sessionState.token && !opts.force) return sessionState.token;
  const c = loadCredentials();
  if (!c.email || !c.password) {
    throw new Error('Keine Anmeldedaten: APPWRITE_EMAIL/APPWRITE_PASSWORD setzen oder `node mcpserver/login.js --save` ausführen');
  }
  if (opts.force && sessionState.owned && sessionState.token) {
    await deleteSession({ endpoint: config.endpoint, projectId: config.projectId, token: sessionState.token, sessionId: sessionState.sessionId }).catch(() => { /* old session already gone */ });
  }
  const s = await createSession({ endpoint: c.endpoint || config.endpoint, projectId: c.projectId || config.projectId, email: c.email, password: c.password });
  sessionState.token = s.token; sessionState.owned = true; sessionState.sessionId = s.sessionId;
  sessionState.userId = s.userId; sessionState.email = s.email; sessionState.expire = s.expire;
  cachedSessionUser = null;
  return sessionState.token;
}

export interface AppwriteSessionInfo { authenticated: boolean; ownedByMcp: boolean; userId: string; email: string; expiresAt: string | null }

export function sessionInfo(): AppwriteSessionInfo {
  return {
    authenticated: !!sessionState.token,
    ownedByMcp: sessionState.owned,
    userId: sessionState.userId || '',
    email: sessionState.email || '',
    expiresAt: sessionState.expire || null,
  };
}

export async function authHeaders(config: AppwriteConfig): Promise<Record<string, string>> {
  const h: Record<string, string> = { 'X-Appwrite-Project': config.projectId };
  if (config.apiKey) { h['X-Appwrite-Key'] = config.apiKey; return h; }
  const token = sessionState.token || config.session || await ensureSession(config);
  if (token) h['X-Appwrite-Session'] = token;
  return h;
}

export async function resolveUserId(config: AppwriteConfig): Promise<string> {
  if (config.userId) return config.userId;
  if (config.apiKey) throw new Error('APPWRITE_USER_ID erforderlich (nur im Session-Modus automatisch)');
  if (!sessionState.token && !config.session) await ensureSession(config);
  const token = sessionState.token || config.session;
  if (!token) throw new Error('APPWRITE_USER_ID erforderlich (nur im Session-Modus automatisch)');
  if (cachedSessionUser && cachedSessionUser.session === token) return cachedSessionUser.userId;
  const res = await fetch(`${config.endpoint.replace(/\/$/, '')}/account`, { headers: { ...(await authHeaders(config)), 'X-Appwrite-Response-Format': '2.0.0' } });
  if (!res.ok) { const err = new Error('Session ungültig oder abgelaufen – bitte neu einloggen (`node mcpserver/login.js`)') as Error & { status?: number }; err.status = res.status; throw err; }
  const me = await res.json().catch(() => ({})) as { $id?: string };
  if (!me || !me.$id) throw new Error('Session ungültig – bitte neu einloggen (`node mcpserver/login.js`)');
  cachedSessionUser = { session: token, userId: me.$id };
  return me.$id;
}

export function withUser(config: AppwriteConfig, userId: string): AppwriteConfig { return { ...config, userId }; }

export function query(method: string, values?: unknown[], attribute?: string): string {
  return JSON.stringify({ method, ...(values && values.length ? { values } : {}), ...(attribute ? { attribute } : {}) });
}

interface AppwriteRequestOptions { _retried?: boolean }

export async function appwriteRequest(config: AppwriteConfig, pathName: string, queries: string[] = [], method = 'GET', bodyData: unknown = null, opts: AppwriteRequestOptions = {}): Promise<unknown> {
  const url = new URL(config.endpoint.replace(/\/$/, '') + pathName);
  queries.forEach((value, index) => url.searchParams.set(`queries[${index}]`, value));
  const body = bodyData === null || bodyData === undefined ? undefined : (typeof bodyData === 'string' ? bodyData : JSON.stringify(bodyData));
  const send = async () => {
    const response = await fetch(url, {
      method,
      headers: { ...(await authHeaders(config)), 'X-Appwrite-Response-Format': '2.0.0', 'Content-Type': 'application/json' },
      body,
    });
    const bodyText = await response.text();
    let data: unknown;
    try { data = bodyText ? JSON.parse(bodyText) : null; } catch { data = { message: bodyText }; }
    return { response, data };
  };
  let { response, data } = await send();
  if (response.status === 401 && !opts._retried && !config.apiKey && !config.session) {
    try { await ensureSession(config, { force: true }); ({ response, data } = await send()); } catch { /* throw original below */ }
  }
  if (!response.ok) {
    const err = new Error(`Appwrite ${response.status}: ${(data as { message?: string } | null)?.message || 'request failed'}`) as Error & { status?: number; data?: unknown };
    err.status = response.status; err.data = data;
    throw err;
  }
  return data;
}

export async function fetchTableRows(config: AppwriteConfig, tableId: string, queries: string[] = []): Promise<unknown> {
  const enc = encodeURIComponent;
  const primaryPath = `/tablesdb/${enc(config.databaseId)}/tables/${enc(tableId)}/rows`;
  try { return await appwriteRequest(config, primaryPath, queries); }
  catch (err) {
    if ((err as { status?: number }).status === 404) {
      const fallbackPath = `/databases/${enc(config.databaseId)}/tables/${enc(tableId)}/rows`;
      try { return await appwriteRequest(config, fallbackPath, queries); }
      catch (err2) {
        if ((err2 as { status?: number }).status === 404) {
          return await appwriteRequest(config, `/databases/${enc(config.databaseId)}/collections/${enc(tableId)}/documents`, queries);
        }
        throw err2;
      }
    }
    throw err;
  }
}

export async function fetchTableRow(config: AppwriteConfig, tableId: string, rowId: string): Promise<AppwriteRow | null> {
  const enc = encodeURIComponent;
  const primaryPath = `/tablesdb/${enc(config.databaseId)}/tables/${enc(tableId)}/rows/${enc(rowId)}`;
  try { return (await appwriteRequest(config, primaryPath)) as AppwriteRow; }
  catch (err) {
    if ((err as { status?: number }).status === 404) {
      const fallbackPath = `/databases/${enc(config.databaseId)}/tables/${enc(tableId)}/rows/${enc(rowId)}`;
      try { return (await appwriteRequest(config, fallbackPath)) as AppwriteRow; }
      catch (err2) {
        if ((err2 as { status?: number }).status === 404) {
          return (await appwriteRequest(config, `/databases/${enc(config.databaseId)}/collections/${enc(tableId)}/documents/${enc(rowId)}`)) as AppwriteRow;
        }
        throw err2;
      }
    }
    throw err;
  }
}

export interface AppwriteRow {
  $id?: string; id?: string; title?: string; userId?: string; folderId?: string | null;
  content?: string; contentFileId?: string | null; createdAt?: string | null; updatedAt?: string | null;
  $createdAt?: string | null; $updatedAt?: string | null; deletedAt?: string | null; deleted?: boolean | number;
  name?: string; parentId?: string | null; [key: string]: unknown;
}

export async function resolveNoteContent(config: AppwriteConfig, row: AppwriteRow | null): Promise<AppwriteRow | null> {
  if (!row) return row;
  if (!row.content && row.contentFileId) {
    try {
      const bucketId = config.bucketId || 'attachments';
      const fileUrl = `${config.endpoint.replace(/\/$/, '')}/storage/buckets/${encodeURIComponent(bucketId)}/files/${encodeURIComponent(row.contentFileId)}/download`;
      const res = await fetch(fileUrl, { headers: await authHeaders(config) });
      if (res.ok) row.content = await res.text();
    } catch { /* content download failure leaves metadata intact */ }
  }
  return row;
}

export function isLiveRow(row: AppwriteRow | null | undefined): boolean {
  if (!row) return false;
  if (row.deletedAt) return false;
  if (row.deleted === true || row.deleted === 1) return false;
  if (row.title === '(gelöscht)') return false;
  return true;
}

export function userPerms(userId: string): string[] { return [`read("user:${userId}")`, `update("user:${userId}")`, `delete("user:${userId}")`]; }

export function rowsPath(config: AppwriteConfig, tableId: string): string {
  return `/tablesdb/${encodeURIComponent(config.databaseId)}/tables/${encodeURIComponent(tableId)}/rows`;
}

/** POST rowId+permissions; on 409 (exists) PUT — like appwrite-sync upsertRow. */
export async function upsertRow(config: AppwriteConfig, tableId: string, rowId: string, data: unknown): Promise<unknown> {
  const perms = userPerms(config.userId || '');
  try { return await appwriteRequest(config, rowsPath(config, tableId), [], 'POST', { rowId, data, permissions: perms }); }
  catch (err) {
    if ((err as { status?: number }).status === 409) return await appwriteRequest(config, `${rowsPath(config, tableId)}/${encodeURIComponent(rowId)}`, [], 'PUT', { data });
    throw err;
  }
}

/** Partial update: load current row + merge (PUT replaces whole row). */
export async function patchRow(config: AppwriteConfig, tableId: string, rowId: string, data: Record<string, unknown>): Promise<unknown> {
  const current = await fetchTableRow(config, tableId, rowId);
  if (!current) throw new Error('Document not found');
  const merged: Record<string, unknown> = {};
  for (const key of Object.keys(current)) { if (key.charAt(0) === '$') continue; merged[key] = (current as Record<string, unknown>)[key]; }
  for (const key of Object.keys(data || {})) { if (data[key] === undefined) continue; merged[key] = data[key]; }
  return await appwriteRequest(config, `${rowsPath(config, tableId)}/${encodeURIComponent(rowId)}`, [], 'PUT', { data: merged });
}

export async function deleteRow(config: AppwriteConfig, tableId: string, rowId: string): Promise<unknown> {
  return await appwriteRequest(config, `${rowsPath(config, tableId)}/${encodeURIComponent(rowId)}`, [], 'DELETE');
}

async function sha256HexWeb(bytes: Uint8Array): Promise<string> {
  const c = ((globalThis as { crypto?: { subtle?: { digest(alg: string, data: Uint8Array): Promise<ArrayBuffer> } } }).crypto?.subtle) || webcrypto.subtle;
  if (!c) throw new Error('kein subtle crypto');
  const d = await c.digest('SHA-256', bytes as unknown as ArrayBuffer);
  return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

const OFFLOAD_NAMES = [
  { ext: 'json', mime: 'application/json' },
  { ext: 'txt', mime: 'text/plain' },
  { ext: 'bin', mime: 'application/octet-stream' },
];

/** Content > OFFLOAD_BYTES -> JSON file in bucket (sha-256 dedupe, 409 ok). */
async function uploadOffloaded(config: AppwriteConfig, jsonBytes: Uint8Array): Promise<string> {
  const hash = await sha256HexWeb(jsonBytes);
  const fileId = 'fw' + hash.slice(0, 32);
  const url = `${config.endpoint.replace(/\/$/, '')}/storage/buckets/${encodeURIComponent(config.bucketId || 'attachments')}/files`;
  let lastErr: string | null = null;
  for (const cand of OFFLOAD_NAMES) {
    const form = new FormData();
    form.append('fileId', fileId);
    form.append('file', new Blob([jsonBytes as unknown as BlobPart], { type: cand.mime }), `${fileId}.${cand.ext}`);
    const res = await fetch(url, { method: 'POST', headers: await authHeaders(config), body: form });
    if (res.ok || res.status === 409) return fileId;
    const t = await res.text().catch(() => '');
    lastErr = `Bucket-Upload ${res.status}: ${t.slice(0, 200)}`;
    if (res.status !== 400) break;
  }
  throw new Error(lastErr || 'Bucket-Upload fehlgeschlagen');
}

async function splitContent(config: AppwriteConfig, contentStr: string): Promise<{ content: string; contentFileId: string | null }> {
  const bytes = new TextEncoder().encode(contentStr);
  if (bytes.length > OFFLOAD_BYTES) {
    try { return { content: '', contentFileId: await uploadOffloaded(config, bytes) }; }
    catch (err) {
      if (bytes.length <= INLINE_ROW_MAX) {
        if (typeof console !== 'undefined' && console.warn) console.warn(`MCP: Offload nicht möglich (${(err as Error).message}) – ${bytes.length} Bytes inline gespeichert.`);
        return { content: contentStr, contentFileId: null };
      }
      const e = new Error(
        `Inhalt zu groß: ${bytes.length} Bytes passen nicht in eine Zeile (max ~${INLINE_ROW_MAX}) ` +
        'und der Bucket "attachments" lehnt den Dateityp ab. In der Appwrite-Console bei ' +
        'Storage → attachments die Endung "json" erlauben, oder die Notiz teilen.',
      ) as Error & { status?: number };
      e.status = 413;
      throw e;
    }
  }
  return { content: contentStr, contentFileId: null };
}

export interface DocParts {
  title: string; folderId: string | null; pages: Page[]; kind: string; cards: Card[];
  deckOptions: { newPerDay: number; maxReviewsPerDay: number }; reviewLog: ReviewEntry[];
  createdAt?: string | number | null; contentFileId?: string | null;
}

/** Row + offload resolved + envelope decoded -> working copy. */
export async function loadDocPartsAppwrite(config: AppwriteConfig, id: string): Promise<{ row: AppwriteRow; parts: DocParts }> {
  const row = await fetchTableRow(config, config.notesTableId, id);
  if (!row || row.userId !== config.userId) throw new Error('Document not found');
  if (!isLiveRow(row)) throw new Error('Document has been deleted');
  await resolveNoteContent(config, row);
  const dec = decodeContent(row.content || '');
  return {
    row,
    parts: {
      title: row.title || '',
      folderId: row.folderId || null,
      pages: dec.pages,
      kind: dec.kind,
      cards: dec.cards.map((c) => normalizeCard(c)),
      deckOptions: normalizeDeckOptions(dec.deckOptions),
      reviewLog: normalizeReviewLog(dec.reviewLog),
      createdAt: row.createdAt || row.$createdAt || null,
      contentFileId: row.contentFileId || null,
    },
  };
}

export async function saveDocPartsAppwrite(config: AppwriteConfig, rowId: string, parts: Partial<DocParts> & { pages?: Page[] }): Promise<unknown> {
  const built = rowDataFromDocParts(parts as never, config.userId || '', {
    title: parts.title, folderId: parts.folderId ?? null,
    pages: parts.pages, kind: parts.kind, cards: parts.cards,
    deckOptions: parts.deckOptions, reviewLog: parts.reviewLog,
    createdAt: parts.createdAt ?? null, contentFileId: parts.contentFileId ?? null,
  });
  checkContentBytes(built.content);
  const split = await splitContent(config, built.content);
  const data = { ...built.data, content: split.content, contentFileId: split.contentFileId };
  const saved = await upsertRow(config, config.notesTableId, rowId, data) as { $id?: string; id?: string } | null;
  return saved && (saved.$id || saved.id) ? saved : { $id: rowId, ...data };
}

export async function ensureFolderAppwrite(config: AppwriteConfig, folderId: unknown): Promise<AppwriteRow | null> {
  if (!folderId) return null;
  const fid = String(folderId);
  if (!fid.trim()) return null;
  const all = await rows(config, config.foldersTableId);
  const hit = all.find((f) => (f.$id || f.id) === fid && isLiveRow(f));
  if (!hit) throw new Error('Folder not found');
  return hit;
}

export function folderRowFor(config: AppwriteConfig, f: { name: string; parentId: string | null }): Record<string, unknown> {
  return { userId: config.userId, name: f.name, parentId: f.parentId || null };
}

/** Paginated rows for one user (max 20 pages x 100). */
export async function rows(config: AppwriteConfig, tableId: string, additionalQueries: string[] = []): Promise<AppwriteRow[]> {
  const result: AppwriteRow[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 20; page += 1) {
    const queries = [query('limit', [100]), query('equal', [config.userId], 'userId'), ...additionalQueries];
    if (cursor) queries.push(query('cursorAfter', [cursor]));
    const data = await fetchTableRows(config, tableId, queries);
    const pageRows = Array.isArray((data as { rows?: unknown[] })?.rows || (data as { documents?: unknown[] })?.documents)
      ? (((data as { rows?: AppwriteRow[] }).rows || (data as { documents?: AppwriteRow[] }).documents) as AppwriteRow[])
      : [];
    result.push(...pageRows);
    if (pageRows.length < 100) break;
    cursor = (pageRows[pageRows.length - 1].$id || pageRows[pageRows.length - 1].id || null);
  }
  return result;
}

/* ---------- tutor / learn context via LLM ---------- */

export interface TutorContext { deckId: string; deckTitle: string; cards: Array<{ front: string; back: string }>; notes: Array<{ id: string; title: string; text: string }> }

function tutorContextText(ctx: TutorContext): string {
  const parts: string[] = [];
  if (ctx.deckTitle) parts.push('Deck: ' + ctx.deckTitle);
  if (ctx.cards && ctx.cards.length) {
    parts.push('Karteikarten:');
    ctx.cards.forEach((c, i) => parts.push((i + 1) + '. F: ' + c.front + ' | A: ' + c.back));
  }
  if (ctx.notes && ctx.notes.length) {
    parts.push('Eigene Notizen:');
    ctx.notes.forEach((n) => parts.push('Notiz "' + n.title + '": ' + n.text));
  }
  return parts.join('\n');
}

export function buildTutorSystemPrompt(mode: string): string {
  if (mode === 'socratic') return 'Du bist ein geduldiger sokratischer KI-Tutor. Stelle gezielte Rueckfragen, statt die Antwort vorwegzunehmen. Fuehr das Gespraech schrittweise, bis das Verstaendnis da ist.';
  if (mode === 'solve') return 'Du bist ein KI-Tutor, der eine Aufgabe Schritt fuer Schritt durchfuehrt. Erklae den Schritt und pruefe nach jedem Schritt die Vorstellung des Schuelers.';
  if (mode === 'quiz') return 'Du erstellst ein kleines Quiz zum Thema. Stelle zielgerichtete Fragen und gib danach die Antwort.';
  return 'Du bist ein geduldiger KI-Tutor. Erklae Schritt fuer Schritt, pruefe nach jedem Schritt, ob der Schueler es verstanden hat, und biete bei Bedarf Rueckfragen an.';
}

export function buildTutorUserPrompt(mode: string, prompt: string, ctx: TutorContext): string {
  const lines = ['Schuelerfrage: ' + prompt];
  const ct = tutorContextText(ctx);
  if (ct) lines.push('Lernkontext:\n' + ct);
  if (mode === 'socratic') lines.push('Starte mit einer Rueckfrage.');
  if (mode === 'quiz') lines.push('Stelle zuerst Fragen.');
  return lines.join('\n');
}

async function tutorContextAppwrite(config: AppwriteConfig, deckId: string): Promise<TutorContext> {
  const ctx: TutorContext = { deckId: String(deckId || ''), deckTitle: '', cards: [], notes: [] };
  const all = await rows(config, config.notesTableId);
  const did = String(deckId || '');
  if (did) {
    const deckRow = all.find((row) => isLiveRow(row) && (row.$id || row.id) === did);
    if (deckRow) {
      await resolveNoteContent(config, deckRow);
      const dec = decodeContent(deckRow.content || '');
      if (dec.kind === 'flashcards') {
        ctx.deckTitle = deckRow.title || '';
        ctx.cards = (dec.cards || []).slice(0, 20).map((c) => ({ front: c.front, back: c.back }));
      }
    }
  }
  const notes: TutorContext['notes'] = [];
  for (const row of all) {
    if (!isLiveRow(row)) continue;
    if ((row.$id || row.id) === did) continue;
    let dec = decodeContent(row.content || '');
    if (dec.kind === 'flashcards') continue;
    await resolveNoteContent(config, row);
    dec = decodeContent(row.content || '');
    if (dec.kind === 'flashcards') continue;
    const markdown = (pagesToMarkdown(dec.pages) || '').slice(0, 1200);
    notes.push({ id: row.$id || row.id || '', title: row.title || '', text: markdown });
    if (notes.length >= 3) break;
  }
  ctx.notes = notes;
  return ctx;
}

/* ---------- Appwrite protocol backend ---------- */

async function upsertDeckWithCardsAppwrite(config: AppwriteConfig, title: string, cards: Card[]): Promise<unknown> {
  checkTitle(title);
  const rowId = rowIdFor(newId('n'), 'b');
  await saveDocPartsAppwrite(config, rowId, {
    title: normTitle(title), folderId: null, pages: [blankPage()], kind: 'flashcards',
    cards, deckOptions: normalizeDeckOptions(null), reviewLog: [], createdAt: Date.now(),
  });
  const { row } = await loadDocPartsAppwrite(config, rowId);
  return docFromRow(row, { cardsLimit: 200 });
}

async function addCardsToDeckAppwrite(config: AppwriteConfig, deckId: string, cards: unknown): Promise<Card[]> {
  const fresh = checkCards(cards, true);
  const { parts } = await loadDocPartsAppwrite(config, deckId);
  if (parts.kind !== 'flashcards') throw new Error('Document is not a deck');
  for (const c of fresh) parts.cards.push(c);
  await saveDocPartsAppwrite(config, deckId, parts);
  return fresh;
}

export function createAppwriteHandler(config: AppwriteConfig): McpHandler {
  async function allDocs() {
    const all = await rows(config, config.notesTableId);
    const docs = [];
    for (const row of all.filter(isLiveRow)) {
      try {
        await resolveNoteContent(config, row);
        const d = docFromRow(row);
        d.markdown = (d.markdown || '').slice(0, 20000);
        docs.push(d);
      } catch { /* skip unreadable row */ }
    }
    return docs;
  }

  return createMcpHandler({
    sessionInfo: async () => sessionInfo(),
    login: async () => {
      if (!config.apiKey && !canLoginFromStore(config)) throw new Error('Keine Anmeldedaten hinterlegt (APPWRITE_EMAIL/APPWRITE_PASSWORD oder `node mcpserver/login.js --save`)');
      await ensureSession(config, { force: true });
      return sessionInfo();
    },
    logout: async () => {
      if (!sessionState.token) return { ...sessionInfo(), loggedOut: false, note: 'Keine Session aktiv' };
      if (!sessionState.owned) {
        return { ...sessionInfo(), loggedOut: false, note: 'Session gehört nicht dem MCP (z. B. per APPWRITE_SESSION gesetzt) – nicht gelöscht, damit die App angemeldet bleibt.' };
      }
      await deleteSession({ endpoint: config.endpoint, projectId: config.projectId, token: sessionState.token, sessionId: sessionState.sessionId });
      resetSession();
      return { authenticated: false, ownedByMcp: false, userId: '', email: '', expiresAt: null, loggedOut: true };
    },
    listDocuments: async (limit = 100, folderId: unknown = null, opts: unknown = {}) => {
      const max = Math.min(Math.max(Number(limit) || 100, 1), 100);
      const o = (opts || {}) as { folderId?: unknown; kind?: unknown };
      const targetFolder = folderId || o.folderId;
      const kind = o.kind;
      const extra = [query('orderAsc', [], 'updatedAt')];
      if (targetFolder) extra.push(query('equal', [targetFolder], 'folderId'));
      const all = await rows(config, config.notesTableId, extra);
      let live = all.filter(isLiveRow);
      if (kind === 'notebook' || kind === 'flashcards') {
        live = live.filter((r) => { const k = decodeContent(r.content || '').kind || 'notebook'; return k === kind; });
      }
      return live.slice(0, max);
    },
    getDocument: async (id: unknown) => {
      const { row } = await loadDocPartsAppwrite(config, String(id));
      return docFromRow({ ...row }, { cardsLimit: 200 });
    },
    listFolders: async () => {
      const all = await rows(config, config.foldersTableId, [query('orderAsc', [], '$updatedAt')]);
      return all.filter(isLiveRow);
    },
    searchDocuments: async (text: unknown, limit = 100) => {
      const needle = String(text || '').trim().toLowerCase();
      if (!needle) return [];
      const max = Math.min(Math.max(Number(limit) || 100, 1), 100);
      const all = await rows(config, config.notesTableId);
      const out: unknown[] = [];
      for (const row of all) {
        if (!isLiveRow(row)) continue;
        const dec = decodeContent(row.content || '');
        const md = pagesToMarkdown(dec.pages);
        const hay = [String(row.title || ''), md, ...dec.cards.map((c) => `${stripTagsLite(c.front)} ${stripTagsLite(c.back)}`)].join('\n').toLowerCase();
        if (hay.includes(needle)) {
          out.push({
            id: row.$id || row.id, title: row.title || 'Unbenannt',
            snippet: snippetFor(md.replace(/\s+/g, ' ') || String(row.title || ''), [needle]),
            updatedAt: row.updatedAt || row.$updatedAt || null,
          });
        }
        if (out.length >= max) break;
      }
      return out;
    },
    advancedSearch: async (text: unknown, limit = 100) => {
      const q = String(text || '').trim();
      if (!q) return [];
      return advancedSearchDocs(await allDocs(), q, limit as number);
    },
    getGraph: async (id: unknown, depth: unknown) => {
      const graph = buildGraph(await allDocs());
      if (id) {
        if (!graph.nodes.some((n) => n.id === id)) throw new Error('Document not found');
        return localGraph(graph, String(id), depth == null ? 1 : (depth as number));
      }
      return graph;
    },
    createDocument: async (input: Record<string, unknown> = {}) => {
      checkTitle(input.title);
      await ensureFolderAppwrite(config, input.folderId);
      const kind = input.kind === 'flashcards' ? 'flashcards' : 'notebook';
      const pages = contentToPages(input.content || '', (input.contentFormat as string) || 'markdown');
      const rowId = rowIdFor(newId('n'), 'b');
      await saveDocPartsAppwrite(config, rowId, {
        title: normTitle(input.title), folderId: input.folderId ? String(input.folderId) : null,
        pages, kind, cards: [], deckOptions: normalizeDeckOptions(null), reviewLog: [],
      });
      const { row } = await loadDocPartsAppwrite(config, rowId);
      return docFromRow(row);
    },
    updateDocument: async (id: unknown, input: Record<string, unknown> = {}) => {
      const { parts } = await loadDocPartsAppwrite(config, String(id));
      if (input.title !== undefined) { checkTitle(input.title); parts.title = normTitle(input.title); }
      if (input.folderId !== undefined) {
        const fid = String(input.folderId || '').trim();
        await ensureFolderAppwrite(config, fid || null);
        parts.folderId = fid || null;
      }
      if (input.content !== undefined) {
        const pages = contentToPages(input.content || '', (input.contentFormat as string) || 'markdown');
        if (input.append) {
          const html = pages.length && pages[0].texts.length ? (pages[0].texts[0] as { html?: string }).html : '';
          if (!parts.pages.length) parts.pages = [blankPage()];
          const last = parts.pages[parts.pages.length - 1];
          last.texts = Array.isArray(last.texts) ? last.texts : [];
          last.texts.push({ id: newId('t'), x: 0.08, y: 0.05, html: html || '<p></p>' });
        } else { parts.pages = pages; }
      }
      await saveDocPartsAppwrite(config, String(id), parts);
      const { row } = await loadDocPartsAppwrite(config, String(id));
      return docFromRow(row);
    },
    deleteDocument: async (id: unknown, input: Record<string, unknown> = {}) => {
      const sid = String(id);
      await loadDocPartsAppwrite(config, sid);
      if (input && input.permanent) { await deleteRow(config, config.notesTableId, sid); return { id: sid, deleted: true, permanent: true }; }
      const t = nowIso();
      await patchRow(config, config.notesTableId, sid, { title: '(gelöscht)', content: '', contentFileId: null, folderId: null, updatedAt: t, deletedAt: t });
      return { id: sid, deleted: true, permanent: false };
    },
    duplicateDocument: async (id: unknown, input: Record<string, unknown> = {}) => {
      const { parts } = await loadDocPartsAppwrite(config, String(id));
      if (input && input.title !== undefined) checkTitle(input.title);
      const rowId = rowIdFor(newId('n'), 'b');
      const title = input && input.title ? normTitle(input.title) : `${parts.title} (Kopie)`;
      const fresh = { ...parts, title, createdAt: null, cards: parts.cards.map((c) => ({ ...normalizeCard(c), id: newId('c') })) };
      await saveDocPartsAppwrite(config, rowId, fresh);
      const { row } = await loadDocPartsAppwrite(config, rowId);
      return docFromRow(row);
    },
    moveDocument: async (id: unknown, folderId: unknown) => {
      const { parts } = await loadDocPartsAppwrite(config, String(id));
      const fid = String(folderId || '').trim();
      await ensureFolderAppwrite(config, fid || null);
      parts.folderId = fid || null;
      await saveDocPartsAppwrite(config, String(id), parts);
      const { row } = await loadDocPartsAppwrite(config, String(id));
      return docFromRow(row);
    },
    createFolder: async (input: Record<string, unknown> = {}) => {
      const name = String(input.name || '').trim().slice(0, 60);
      if (!name) throw new Error('name ist erforderlich');
      if (input.parentId) await ensureFolderAppwrite(config, String(input.parentId));
      const id = rowIdFor(newId('f'), 'f');
      await upsertRow(config, config.foldersTableId, id, folderRowFor(config, { name, parentId: input.parentId ? String(input.parentId) : null }));
      return { id, name, parentId: input.parentId ? String(input.parentId) : null };
    },
    renameFolder: async (id: unknown, name: unknown) => {
      const clean = String(name || '').trim().slice(0, 60);
      if (!clean) throw new Error('name ist erforderlich');
      const all = await rows(config, config.foldersTableId);
      const hit = all.find((f) => (f.$id || f.id) === id);
      if (!hit || !isLiveRow(hit)) throw new Error('Folder not found');
      await patchRow(config, config.foldersTableId, String(id), { name: clean });
      return { id, name: clean, parentId: hit.parentId || null };
    },
    deleteFolder: async (id: unknown, input: Record<string, unknown> = {}) => {
      const sid = String(id);
      const all = await rows(config, config.foldersTableId);
      const hit = all.find((f) => (f.$id || f.id) === sid);
      if (!hit || !isLiveRow(hit)) throw new Error('Folder not found');
      const target = input && input.moveDocumentsTo ? String(input.moveDocumentsTo) : '';
      if (target) await ensureFolderAppwrite(config, target);
      const docs = await rows(config, config.notesTableId, [query('equal', [sid], 'folderId')]);
      let moved = 0;
      for (const r of docs.filter(isLiveRow).slice(0, 100)) {
        await patchRow(config, config.notesTableId, r.$id || r.id || '', { folderId: target || null, updatedAt: nowIso() });
        moved++;
      }
      await deleteRow(config, config.foldersTableId, sid);
      return { id: sid, deleted: true, documentsMoved: moved, moveDocumentsTo: target || null };
    },
    createDeck: async (input: Record<string, unknown> = {}) => {
      checkTitle(input.title);
      await ensureFolderAppwrite(config, input.folderId);
      const cards = checkCards(input.cards || [], false);
      const rowId = rowIdFor(newId('n'), 'b');
      await saveDocPartsAppwrite(config, rowId, {
        title: normTitle(input.title), folderId: input.folderId ? String(input.folderId) : null,
        pages: [blankPage()], kind: 'flashcards', cards, deckOptions: normalizeDeckOptions(null), reviewLog: [],
      });
      const { row } = await loadDocPartsAppwrite(config, rowId);
      return docFromRow(row, { cardsLimit: 200 });
    },
    listCards: async (deckId: unknown, filter: unknown, limit: unknown) => {
      const { parts } = await loadDocPartsAppwrite(config, String(deckId));
      if (parts.kind !== 'flashcards') throw new Error('Document is not a deck');
      const t = nowMs();
      const max = Math.min(Math.max(Number(limit) || 100, 1), 100);
      let list = parts.cards;
      if (filter === 'due') list = list.filter((c) => isDue(c, t));
      else if (filter === 'new') list = list.filter((c) => !c.lastReview && !c.suspended);
      return list.slice(0, max);
    },
    addCards: async (deckId: unknown, cards: unknown) => {
      const fresh = checkCards(cards, true);
      const { parts } = await loadDocPartsAppwrite(config, String(deckId));
      if (parts.kind !== 'flashcards') throw new Error('Document is not a deck');
      parts.cards.push(...fresh);
      await saveDocPartsAppwrite(config, String(deckId), parts);
      return fresh;
    },
    updateCard: async (deckId: unknown, cardId: unknown, input: Record<string, unknown> = {}) => {
      const { parts } = await loadDocPartsAppwrite(config, String(deckId));
      if (parts.kind !== 'flashcards') throw new Error('Document is not a deck');
      const card = parts.cards.find((c) => c.id === cardId);
      if (!card) throw new Error('Card not found');
      if (input.front !== undefined) card.front = String(input.front);
      if (input.back !== undefined) card.back = String(input.back);
      if (input.suspended !== undefined) card.suspended = !!input.suspended;
      card.updatedAt = nowMs();
      normalizeCard(card);
      await saveDocPartsAppwrite(config, String(deckId), parts);
      return card;
    },
    deleteCard: async (deckId: unknown, cardId: unknown) => {
      const { parts } = await loadDocPartsAppwrite(config, String(deckId));
      if (parts.kind !== 'flashcards') throw new Error('Document is not a deck');
      const ix = parts.cards.findIndex((c) => c.id === cardId);
      if (ix < 0) throw new Error('Card not found');
      parts.cards.splice(ix, 1);
      await saveDocPartsAppwrite(config, String(deckId), parts);
      return { deckId, cardId, deleted: true };
    },
    reviewCard: async (deckId: unknown, cardId: unknown, grade: unknown) => {
      const { parts } = await loadDocPartsAppwrite(config, String(deckId));
      if (parts.kind !== 'flashcards') throw new Error('Document is not a deck');
      const card = parts.cards.find((c) => c.id === cardId);
      if (!card) throw new Error('Card not found');
      const g = normalizeGrade(grade);
      if (!g) throw new Error('grade muss again|hard|good|easy sein');
      gradeCardInPlace(card, g);
      parts.reviewLog = normalizeReviewLog([...parts.reviewLog, { t: nowMs(), g, id: String(cardId) }]);
      await saveDocPartsAppwrite(config, String(deckId), parts);
      return { card, preview: previewIntervals(card) };
    },
    deckStats: async (deckId: unknown) => {
      const { parts } = await loadDocPartsAppwrite(config, String(deckId));
      if (parts.kind !== 'flashcards') throw new Error('Document is not a deck');
      return { deckId, ...deckStats(parts.cards, parts.reviewLog) };
    },
    askTutor: async (deckId: unknown, input: Record<string, unknown> = {}) => {
      const prompt = String((input && input.prompt) || '');
      const modeRaw = String((input && input.mode) || 'explain');
      const mode = ['explain', 'socratic', 'solve', 'quiz'].indexOf(modeRaw) >= 0 ? modeRaw : 'explain';
      const llm = createLlm({ baseUrl: env('DEEPSEEK_BASE_URL'), apiKey: env('DEEPSEEK_API_KEY'), model: env('DEEPSEEK_MODEL') });
      const ctx = await tutorContextAppwrite(config, String(deckId || ''));
      const answer = await llm.ask([
        { role: 'system', content: buildTutorSystemPrompt(mode) },
        { role: 'user', content: buildTutorUserPrompt(mode, prompt, ctx) },
      ], { temperature: 0.2, maxTokens: 3000 });
      return { answer: answer.content, deckId: String(deckId || ''), mode, model: answer.model };
    },
    generateCards: async (deckId: unknown, input: Record<string, unknown> = {}) => {
      const prompt = String((input && input.prompt) || '');
      const sourceDeckId = String((input && input.sourceDeckId) || '');
      const count = Math.max(1, Math.min(100, Math.round(Number((input && input.count) || 10)) || 10));
      const llm = createLlm({ baseUrl: env('DEEPSEEK_BASE_URL'), apiKey: env('DEEPSEEK_API_KEY'), model: env('DEEPSEEK_MODEL') });
      const ctx = await tutorContextAppwrite(config, sourceDeckId);
      const systemPrompt = [
        'Du erstellst Karteikarten fuer einen Lern-Deck.',
        'Antworte AUSSCHLIESSLICH mit einem JSON-Array oder Objekt {"cards":[...]}.',
        'Jede Karte: {"front": "Fragewort", "back": "Antwort"}.',
      ].join(' ');
      const userPrompt = ['Thema: ' + prompt, 'Anzahl: ' + count].join('\n') + '\n\nKontext:\n' + tutorContextText(ctx);
      const gen = await llm.ask([{ role: 'system', content: systemPrompt }, { role: 'user', content: userPrompt }], { temperature: 0.2, maxTokens: 3000 });
      const cards = parseCards(gen.content).slice(0, count);
      if (!cards || !cards.length) throw new Error('LLM hat keine Karten zurueckgegeben');
      const fresh = checkCards(cards, true);
      let targetDeckId = String(deckId || '');
      let created = false;
      let added = fresh;
      if (!targetDeckId) {
        const deck = await upsertDeckWithCardsAppwrite(config, 'KI-Karten: ' + String(prompt || 'Unbenannt').slice(0, 40), fresh) as { id?: string };
        targetDeckId = String(deck.id);
        created = true;
      } else {
        added = await addCardsToDeckAppwrite(config, targetDeckId, fresh);
      }
      return { created, deckId: targetDeckId, added: added.length, cards: added };
    },
  });
}

/* ---------------- Appwrite function `main` (mcp/index.js) ---------------- */

export function parseBody(req: unknown): unknown {
  if (!req) return null;
  const r = req as { bodyJson?: unknown; body?: unknown; bodyText?: unknown };
  if (r.bodyJson && typeof r.bodyJson === 'object') return r.bodyJson;
  if (r.body && typeof r.body === 'object') return r.body;
  const raw = typeof r.bodyText === 'string' ? r.bodyText : (typeof r.body === 'string' ? r.body : null);
  if (raw) { try { return JSON.parse(raw); } catch { return raw; } }
  return req;
}

export interface SafeRes {
  json(data: unknown, status?: number, headers?: Record<string, string>): unknown;
  empty(): unknown;
  text(str: string, status?: number, headers?: Record<string, string>): unknown;
}

export async function mainAppwrite(context: Record<string, unknown> = {}, resArg?: unknown): Promise<unknown> {
  let req: { method?: string; headers?: unknown; body?: unknown; bodyJson?: unknown; bodyText?: unknown };
  let res: { json?: (d: unknown, s?: number, h?: Record<string, string>) => unknown; text?: (s: string, st?: number, h?: Record<string, string>) => unknown; empty?: () => unknown } | undefined;
  let log: (...a: unknown[]) => void; let error: (...a: unknown[]) => void;
  if (resArg !== undefined || (context && (context as { headers?: unknown }).headers && !(context as { req?: unknown }).req)) {
    req = context as typeof req; res = resArg as typeof res; log = console.log; error = console.error;
  } else {
    req = ((context as { req?: typeof req }).req || {}) as typeof req;
    res = (context as { res?: typeof res }).res;
    log = ((context as { log?: (...a: unknown[]) => void }).log || console.log);
    error = ((context as { error?: (...a: unknown[]) => void }).error || console.error);
  }
  void log;

  const safeRes: SafeRes = {
    json: (data, status = 200, headers = {}) => {
      if (res && typeof res.json === 'function') return res.json(data, status, { 'Access-Control-Allow-Origin': '*', ...headers });
      return { status, body: data, headers };
    },
    empty: () => {
      if (res && typeof res.empty === 'function') return res.empty();
      if (res && typeof res.text === 'function') return res.text('', 204);
      return { status: 204 };
    },
    text: (str, status = 200, headers = {}) => {
      if (res && typeof res.text === 'function') return res.text(str, status, { 'Access-Control-Allow-Origin': '*', ...headers });
      return { status, body: str, headers };
    },
  };

  const method = (req && req.method ? String(req.method) : 'POST').toUpperCase();
  if (method === 'OPTIONS') {
    return safeRes.text('', 204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-MCP-Token, X-Appwrite-Project',
    });
  }
  if (method === 'GET') {
    return safeRes.json({ status: 'ok', service: 'federwerk-mcp', description: 'Federwerk Model Context Protocol (MCP) server running on Appwrite Functions', protocolVersion: PROTOCOL_VERSION });
  }

  const config = getConfig();
  try {
    requireConfig(config, req && req.headers);
    const userId = await resolveUserId(config);
    const handler = createAppwriteHandler(withUser(config, userId));
    const result = await handler(parseBody(req) as JsonRpcRequest);
    if (result === null || result === undefined) return safeRes.empty();
    return safeRes.json(result);
  } catch (err) {
    const e = err as Error & { message?: string };
    if (typeof error === 'function') error(e.message || String(err));
    const isAuth = e.message === 'Unauthorized';
    const status = isAuth ? 401 : 500;
    return safeRes.json({ jsonrpc: '2.0', id: null, error: { code: isAuth ? -32001 : -32000, message: e.message } }, status);
  }
}

/* ---------------- SQLite backend (server/mcp.js createMcpDeps) ---------------- */

export interface SqliteStatement {
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
  run(...params: unknown[]): unknown;
}
export interface SqliteDatabase { prepare(sql: string): SqliteStatement }
export interface McpDb { docs(userId: string): SqliteDatabase }

export interface DocsApi {
  upsert(userId: string, input: { id: unknown; title?: unknown; folderId?: unknown; content?: unknown; updatedAt?: number }): unknown;
  upsertFolder(userId: string, input: { id: unknown; name?: unknown; parentId?: unknown; updatedAt?: number }): unknown;
  rowToFolder(row: unknown): { id: string; name: string; parentId: string | null; createdAt?: unknown; updatedAt?: unknown; deletedAt?: unknown } | null;
}
export interface McpAuth {
  login(email: string, password: string, kind?: string): { token: string; user: { id: string; email?: string | null } };
  logout(token: string): unknown;
}

export interface CreateMcpDepsOptions {
  userId?: string;
  email?: string;
  sessionToken?: string;
  ownedSession?: boolean;
  credentials?: { email: string; password: string };
  /** SQLite access; defaults to exact-port `server/db.ts` `docs`. */
  db?: McpDb;
  /** document/folder persistence; defaults to exact-port `server/docs.ts`. */
  docsApi?: DocsApi;
  /** accounts/sessions; defaults to exact-port `server/auth.ts`. */
  auth?: McpAuth;
}

interface SqliteDocRow {
  id: string; title: string | null; folder_id: string | null; content: string | null;
  created_at: number; updated_at: number; deleted_at: number | null;
}

function toMcpRow(r: SqliteDocRow | null | undefined): Record<string, unknown> | null {
  if (!r) return null;
  return {
    id: r.id,
    title: r.title || '',
    folderId: r.folder_id || null,
    content: r.content || '',
    createdAt: r.created_at ? new Date(r.created_at).toISOString() : null,
    updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : null,
  };
}

function live(row: unknown): boolean {
  // tombstone (`deleted_at`) or legacy '(gelöscht)' title (original `live`)
  if (!row) return false;
  const r = row as { deleted_at?: unknown; deletedAt?: unknown; title?: unknown };
  const deletedAt = r.deleted_at !== undefined ? r.deleted_at : r.deletedAt;
  return !deletedAt && r.title !== '(gelöscht)';
}

function requireUser(state: { userId: string }): string {
  if (!state.userId) throw new Error('Nicht angemeldet: keine Session fuer diesen MCP-Aufruf.');
  return state.userId;
}

// `notFound`, `notFoundDeleted`, `notFoundDeletedError`, `McpError` re-exported from `mcp.ts`.
// FIXED known bug: `throw newFoundDeleted()` -> `throw notFoundDeleted()`.
function notFound(what?: string): import('./mcp.ts').McpError { const e = new Error(what || 'Document not found') as import('./mcp.ts').McpError; e.status = 404; return e; }

/**
 * Liefert die 24+2 Handler fuer `createMcpHandler(deps)` (alle 26 Tools).
 * userId is bound once via closure; NOT passed through tool args.
 */
export function createMcpDeps(opts: CreateMcpDepsOptions = {}): McpDeps {
  const db: McpDb = opts.db || { docs: sqliteDocs };
  const docsApi: DocsApi = opts.docsApi || (sqliteDocsApi as unknown as DocsApi);
  const auth: McpAuth = opts.auth || (sqliteAuth as unknown as McpAuth);

  const state = {
    userId: opts.userId ? String(opts.userId) : '',
    email: opts.email ? String(opts.email) : '',
    sessionToken: opts.sessionToken ? String(opts.sessionToken) : '',
    ownedSession: !!opts.ownedSession,
  };

  const sessionInfo = (extra: Record<string, unknown> = {}) => ({
    authenticated: !!state.userId,
    ownedByMcp: state.ownedSession,
    userId: state.userId,
    email: state.email,
    expiresAt: null,
    backend: 'sqlite',
    note: 'Die Identitaet kommt aus der HTTP-Session des Servers, nicht aus einer Appwrite-Session.',
    ...extra,
  });

  /* ---- reads ---- */

  function allRows(userId: string): SqliteDocRow[] {
    return db.docs(userId).prepare('SELECT id, title, folder_id, content, created_at, updated_at, deleted_at FROM docs').all() as SqliteDocRow[];
  }
  function liveRows(userId: string): SqliteDocRow[] { return allRows(userId).filter(live); }
  function getRow(userId: string, id: unknown): SqliteDocRow | undefined {
    return db.docs(userId).prepare('SELECT id, title, folder_id, content, created_at, updated_at, deleted_at FROM docs WHERE id = ?').get(String(id)) as SqliteDocRow | undefined;
  }

  /** docs + decoded envelope, capped markdown; search/graph need it once per call. */
  function fullDocs(userId: string) {
    const docs = [];
    for (const row of liveRows(userId)) {
      try {
        const d = docFromRow(toMcpRow(row) as never);
        d.markdown = (d.markdown || '').slice(0, 20000);
        docs.push(d);
      } catch { /* skip unreadable envelope, don't kill search */ }
    }
    return docs;
  }

  interface LoadedParts {
    row: SqliteDocRow;
    parts: {
      title: string; folderId: string | null; pages: Page[]; kind: string; cards: Card[];
      deckOptions: { newPerDay: number; maxReviewsPerDay: number }; reviewLog: ReviewEntry[]; createdAt: number | null;
    };
  }

  /** Row -> working copy. All writes mutate `parts` + save via saveDocParts. */
  function loadDocParts(userId: string, id: unknown): LoadedParts {
    const row = getRow(userId, id);
    if (!row) throw notFound('Document not found');
    // FIXED known bug: original `throw newFoundDeleted()` -> `throw notFoundDeleted()`.
    if (!live(row)) throw notFoundDeleted();
    const dec = decodeContent(row.content || '');
    return {
      row,
      parts: {
        title: row.title || '',
        folderId: row.folder_id || null,
        pages: dec.pages,
        kind: dec.kind,
        cards: dec.cards.map((c) => normalizeCard(c)),
        deckOptions: normalizeDeckOptions(dec.deckOptions),
        reviewLog: normalizeReviewLog(dec.reviewLog),
        createdAt: row.created_at,
      },
    };
  }

  function saveDocParts(userId: string, rowId: string, parts: { title?: string; folderId?: string | null; pages?: Page[]; kind?: string; cards?: unknown[]; deckOptions?: unknown; reviewLog?: unknown; createdAt?: unknown; contentFileId?: unknown }): unknown {
    const content = encodeContent({ pages: parts.pages || [], kind: parts.kind, cards: parts.cards, deckOptions: parts.deckOptions, reviewLog: parts.reviewLog });
    checkContentBytes(content);
    // docsApi handles title cap + GC refs + last-write-wins; we pass `now`.
    const now = Date.now();
    return docsApi.upsert(userId, { id: rowId, title: parts.title, folderId: parts.folderId, content, updatedAt: now });
  }

  function newDocId(): string { return rowIdFor(newId('n'), 'b'); }

  function ensureFolder(userId: string, folderId: unknown): unknown | null {
    if (!folderId) return null;
    const fid = String(folderId).trim();
    if (!fid) return null;
    const d = db.docs(userId);
    const row = d.prepare('SELECT id, deleted_at FROM folders WHERE id = ?').get(fid) as { id?: string; deleted_at?: number | null } | undefined;
    if (!row || !live(row)) throw notFound('Folder not found');
    return row;
  }

  /* ---- tutor context ---- */

  function tutorContext(userId: string, deckId: unknown): TutorContext {
    const ctx: TutorContext = { deckId: String(deckId || ''), deckTitle: '', cards: [], notes: [] };
    const docs = fullDocs(userId);
    const decks = docs.filter((d) => d.kind === 'flashcards');
    const did = String(deckId || '');
    if (did) {
      const deck = decks.find((d) => d.id === did);
      if (deck) {
        ctx.deckTitle = deck.title || '';
        ctx.cards = (deck.cards || []).slice(0, 20).map((c) => ({ front: String(c.front || ''), back: String(c.back || '') }));
      }
    }
    const notes = docs.filter((d) => d.kind !== 'flashcards').slice(0, 3);
    for (const n of notes) ctx.notes.push({ id: n.id, title: n.title || '', text: String(n.markdown || '').slice(0, 1200) });
    return ctx;
  }

  function upsertDeckWithCards(userId: string, title: string, cards: Card[]): unknown {
    checkTitle(title);
    const rowId = newDocId();
    saveDocParts(userId, rowId, {
      title: normTitle(title), folderId: null, pages: [blankPage()], kind: 'flashcards',
      cards, deckOptions: normalizeDeckOptions(null), reviewLog: [],
    });
    const { row } = loadDocParts(userId, rowId);
    return docFromRow(toMcpRow(row) as never, { cardsLimit: 200 });
  }

  function addCardsToDeck(userId: string, deckId: string, cards: unknown): Card[] {
    const fresh = checkCards(cards, true);
    const { parts } = loadDocParts(userId, deckId);
    if (parts.kind !== 'flashcards') throw new Error('Document is not a deck');
    for (const c of fresh) parts.cards.push(c);
    saveDocParts(userId, deckId, parts);
    return fresh;
  }

  const llmEnv = () => ({ baseUrl: env('DEEPSEEK_BASE_URL'), apiKey: env('DEEPSEEK_API_KEY'), model: env('DEEPSEEK_MODEL') });

  return {
    /* ---------- session ---------- */

    sessionInfo: async () => sessionInfo(),

    // login tool exists for stdio-without-server-session use; HTTP servers already set userId.
    login: async () => {
      const c = opts.credentials;
      if (!c || !c.email || !c.password) {
        return sessionInfo({ loggedIn: false, note: 'Keine Zugangsdaten hinterlegt. Im Serverbetrieb wird die Session vom Client mitgeschickt; createMcpDeps({userId}) genuegt.' });
      }
      const s = auth.login(c.email, c.password, 'mcp');
      state.userId = s.user.id;
      state.email = s.user.email || '';
      state.sessionToken = s.token;
      state.ownedSession = true;
      return sessionInfo({ loggedIn: true, token: s.token });
    },

    logout: async () => {
      if (!state.sessionToken) return sessionInfo({ loggedOut: false, note: 'Keine Session aktiv' });
      if (!state.ownedSession) {
        return sessionInfo({ loggedOut: false, note: 'Session gehoert nicht dem MCP (vom Server durchgereicht) - nicht geloescht, damit die App angemeldet bleibt.' });
      }
      auth.logout(state.sessionToken);
      const was = state.userId;
      state.sessionToken = ''; state.ownedSession = false; state.userId = ''; state.email = '';
      return sessionInfo({ loggedOut: true, previousUserId: was });
    },

    /* ---------- reading ---------- */

    listDocuments: async (limit = 100, folderId: unknown = null, o: unknown = {}) => {
      const userId = requireUser(state);
      const max = Math.min(Math.max(Number(limit) || 100, 1), 100);
      const opts = (o || {}) as { folderId?: unknown; kind?: unknown };
      const target = folderId || opts.folderId;
      const kind = opts.kind;
      let list = liveRows(userId);
      if (target) list = list.filter((r) => r.folder_id === String(target));
      // kind lives in the envelope, not a column -> decode instead of SQL filter
      if (kind === 'notebook' || kind === 'flashcards') list = list.filter((r) => decodeContent(r.content || '').kind === kind);
      // ascending by recency, then id (like the app)
      list.sort((a, b) => (a.updated_at - b.updated_at) || String(a.id).localeCompare(String(b.id)));
      return list.slice(0, max).map((r) => docFromRow(toMcpRow(r) as never, { includeContent: false }));
    },

    getDocument: async (id: unknown) => {
      const userId = requireUser(state);
      const { row } = loadDocParts(userId, id);
      return docFromRow(toMcpRow(row) as never, { cardsLimit: 200 });
    },

    listFolders: async () => {
      const userId = requireUser(state);
      const rows = db.docs(userId).prepare('SELECT id, name, parent_id, created_at, updated_at, deleted_at FROM folders ORDER BY updated_at ASC, id ASC').all();
      return rows.filter(live).map((r) => docsApi.rowToFolder(r));
    },

    searchDocuments: async (text: unknown, limit = 100) => {
      const userId = requireUser(state);
      const needle = String(text || '').trim().toLowerCase();
      if (!needle) return [];
      const max = Math.min(Math.max(Number(limit) || 100, 1), 100);
      const out: unknown[] = [];
      // content is HTML in page textboxes; SQL LIKE would miss <b>Wort</b> -> decode first
      for (const row of liveRows(userId)) {
        const dec = decodeContent(row.content || '');
        const md = pagesToMarkdown(dec.pages);
        const hay = [String(row.title || ''), md, ...dec.cards.map((c) => `${stripTagsLite(c.front)} ${stripTagsLite(c.back)}`)].join('\n').toLowerCase();
        if (!hay.includes(needle)) continue;
        out.push({
          id: row.id, title: row.title || 'Unbenannt',
          snippet: snippetFor(md.replace(/\s+/g, ' ') || String(row.title || ''), [needle]),
          updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
        });
        if (out.length >= max) break;
      }
      return out;
    },

    advancedSearch: async (text: unknown, limit?: unknown) => {
      const userId = requireUser(state);
      const q = String(text || '').trim();
      if (!q) return [];
      return advancedSearchDocs(fullDocs(userId), q, limit as number | undefined);
    },

    getGraph: async (id: unknown, depth: unknown) => {
      const userId = requireUser(state);
      const graph = buildGraph(fullDocs(userId));
      if (!id) return graph;
      if (!graph.nodes.some((n) => n.id === id)) throw notFound('Document not found');
      return localGraph(graph, String(id), depth == null ? 1 : (depth as number));
    },

    /* ---------- writing notes ---------- */

    createDocument: async (input: Record<string, unknown> = {}) => {
      const userId = requireUser(state);
      checkTitle(input.title);
      ensureFolder(userId, input.folderId);
      const kind = input.kind === 'flashcards' ? 'flashcards' : 'notebook';
      const rowId = newDocId();
      saveDocParts(userId, rowId, {
        title: normTitle(input.title), folderId: input.folderId ? String(input.folderId) : null,
        pages: contentToPages(input.content || '', (input.contentFormat as string) || 'markdown'),
        kind, cards: [], deckOptions: normalizeDeckOptions(null), reviewLog: [],
      });
      const { row } = loadDocParts(userId, rowId);
      return docFromRow(toMcpRow(row) as never);
    },

    updateDocument: async (id: unknown, input: Record<string, unknown> = {}) => {
      const userId = requireUser(state);
      const { parts } = loadDocParts(userId, id);
      if (input.title !== undefined) { checkTitle(input.title); parts.title = normTitle(input.title); }
      if (input.folderId !== undefined) {
        const fid = String(input.folderId || '').trim();
        ensureFolder(userId, fid || null);
        parts.folderId = fid || null;
      }
      if (input.content !== undefined) {
        const pages = contentToPages(input.content || '', (input.contentFormat as string) || 'markdown');
        if (input.append) {
          // append as a new textbox on the last page, keep existing content visible
          const html = pages.length && pages[0].texts.length ? (pages[0].texts[0] as { html?: string }).html : '';
          if (!parts.pages.length) parts.pages = [blankPage()];
          const last = parts.pages[parts.pages.length - 1];
          last.texts = Array.isArray(last.texts) ? last.texts : [];
          last.texts.push({ id: newId('t'), x: 0.08, y: 0.05, html: html || '<p></p>' });
        } else { parts.pages = pages; }
      }
      saveDocParts(userId, String(id), parts);
      const { row } = loadDocParts(userId, id);
      return docFromRow(toMcpRow(row) as never);
    },

    deleteDocument: async (id: unknown, input: Record<string, unknown> = {}) => {
      const userId = requireUser(state);
      loadDocParts(userId, id); // existence check: foreign/deleted -> 404
      const d = db.docs(userId);
      const sid = String(id);
      if (input && input.permanent) {
        d.prepare('DELETE FROM file_refs WHERE doc_id = ?').run(sid);
        d.prepare('DELETE FROM docs WHERE id = ?').run(sid);
        return { id: sid, deleted: true, permanent: true };
      }
      // tombstone, not DELETE: an offline device must not revive the note on next push
      const now = Date.now();
      d.prepare("UPDATE docs SET title = '(gelöscht)', content = '', folder_id = NULL, deleted_at = ?, updated_at = ? WHERE id = ?").run(now, now, sid);
      d.prepare('DELETE FROM file_refs WHERE doc_id = ?').run(sid);
      return { id: sid, deleted: true, permanent: false, deletedAt: new Date(now).toISOString() };
    },

    duplicateDocument: async (id: unknown, input: Record<string, unknown> = {}) => {
      const userId = requireUser(state);
      const { parts } = loadDocParts(userId, id);
      if (input && input.title !== undefined) checkTitle(input.title);
      const rowId = newDocId();
      const title = input && input.title ? normTitle(input.title) : `${parts.title} (Kopie)`;
      saveDocParts(userId, rowId, {
        ...parts, title,
        // fresh card ids: original + copy must not share review assignment
        cards: parts.cards.map((c) => ({ ...normalizeCard(c), id: newId('c') })),
        createdAt: Date.now(),
      });
      const { row } = loadDocParts(userId, rowId);
      return docFromRow(toMcpRow(row) as never);
    },

    moveDocument: async (id: unknown, folderId: unknown) => {
      const userId = requireUser(state);
      const { parts } = loadDocParts(userId, id);
      const fid = String(folderId || '').trim();
      ensureFolder(userId, fid || null);
      parts.folderId = fid || null;
      saveDocParts(userId, String(id), parts);
      const { row } = loadDocParts(userId, id);
      return docFromRow(toMcpRow(row) as never);
    },

    /* ---------- folders ---------- */

    createFolder: async (input: Record<string, unknown> = {}) => {
      const userId = requireUser(state);
      const name = String(input.name || '').trim().slice(0, 60);
      if (!name) throw new Error('name ist erforderlich');
      const parentId = input.parentId ? String(input.parentId) : null;
      if (parentId) ensureFolder(userId, parentId);
      const id = rowIdFor(newId('f'), 'f');
      docsApi.upsertFolder(userId, { id, name, parentId, updatedAt: Date.now() });
      return { id, name, parentId };
    },

    renameFolder: async (id: unknown, name: unknown) => {
      const userId = requireUser(state);
      const clean = String(name || '').trim().slice(0, 60);
      if (!clean) throw new Error('name ist erforderlich');
      const row = db.docs(userId).prepare('SELECT * FROM folders WHERE id = ?').get(String(id)) as { parent_id?: string | null } | undefined;
      if (!row || !live(row)) throw notFound('Folder not found');
      const f = docsApi.upsertFolder(userId, { id: String(id), name: clean, parentId: row.parent_id ?? null, updatedAt: Date.now() }) as { id?: string; name?: string; parentId?: string | null } | null;
      return { id: f?.id ?? String(id), name: f?.name ?? clean, parentId: f?.parentId ?? (row.parent_id ?? null) };
    },

    deleteFolder: async (id: unknown, input: Record<string, unknown> = {}) => {
      const userId = requireUser(state);
      const d = db.docs(userId);
      const sid = String(id);
      const row = d.prepare('SELECT * FROM folders WHERE id = ?').get(sid);
      if (!row || !live(row)) throw notFound('Folder not found');
      const target = input && input.moveDocumentsTo ? String(input.moveDocumentsTo) : '';
      if (target) ensureFolder(userId, target);
      const victims = liveRows(userId).filter((r) => r.folder_id === sid).slice(0, MAX_FOLDER_MOVE);
      const now = Date.now();
      const move = d.prepare('UPDATE docs SET folder_id = ?, updated_at = ? WHERE id = ?');
      for (const v of victims) move.run(target || null, now, v.id);
      // hard delete, like Appwrite before: a tombstone would only preserve "not there"
      d.prepare('DELETE FROM folders WHERE id = ?').run(sid);
      return { id: sid, deleted: true, documentsMoved: victims.length, moveDocumentsTo: target || null };
    },

    /* ---------- flashcards (SM-2 shared) ---------- */

    createDeck: async (input: Record<string, unknown> = {}) => {
      const userId = requireUser(state);
      checkTitle(input.title);
      ensureFolder(userId, input.folderId);
      const cards = checkCards(input.cards || [], false);
      const rowId = newDocId();
      saveDocParts(userId, rowId, {
        title: normTitle(input.title), folderId: input.folderId ? String(input.folderId) : null,
        pages: [blankPage()], kind: 'flashcards', cards, deckOptions: normalizeDeckOptions(null), reviewLog: [],
      });
      const { row } = loadDocParts(userId, rowId);
      return docFromRow(toMcpRow(row) as never, { cardsLimit: 200 });
    },

    listCards: async (deckId: unknown, filter: unknown, limit: unknown) => {
      const userId = requireUser(state);
      const { parts } = loadDocParts(userId, deckId);
      if (parts.kind !== 'flashcards') throw new Error('Document is not a deck');
      const t = nowMs();
      const max = Math.min(Math.max(Number(limit) || 100, 1), 100);
      let list = parts.cards;
      if (filter === 'due') list = list.filter((c) => isDue(c, t));
      else if (filter === 'new') list = list.filter((c) => !c.lastReview && !c.suspended);
      return list.slice(0, max);
    },

    addCards: async (deckId: unknown, cards: unknown) => {
      const userId = requireUser(state);
      const fresh = checkCards(cards, true);
      const { parts } = loadDocParts(userId, String(deckId));
      if (parts.kind !== 'flashcards') throw new Error('Document is not a deck');
      parts.cards.push(...fresh);
      saveDocParts(userId, String(deckId), parts);
      return fresh;
    },

    updateCard: async (deckId: unknown, cardId: unknown, input: Record<string, unknown> = {}) => {
      const userId = requireUser(state);
      const { parts } = loadDocParts(userId, deckId);
      if (parts.kind !== 'flashcards') throw new Error('Document is not a deck');
      const card = parts.cards.find((c) => c.id === cardId);
      if (!card) throw notFound('Card not found');
      if (input.front !== undefined) card.front = String(input.front);
      if (input.back !== undefined) card.back = String(input.back);
      if (input.suspended !== undefined) card.suspended = !!input.suspended;
      card.updatedAt = nowMs();
      normalizeCard(card);
      saveDocParts(userId, String(deckId), parts);
      return card;
    },

    deleteCard: async (deckId: unknown, cardId: unknown) => {
      const userId = requireUser(state);
      const { parts } = loadDocParts(userId, deckId);
      if (parts.kind !== 'flashcards') throw new Error('Document is not a deck');
      const ix = parts.cards.findIndex((c) => c.id === cardId);
      if (ix < 0) throw notFound('Card not found');
      parts.cards.splice(ix, 1);
      saveDocParts(userId, String(deckId), parts);
      return { deckId, cardId, deleted: true };
    },

    reviewCard: async (deckId: unknown, cardId: unknown, grade: unknown) => {
      const userId = requireUser(state);
      const { parts } = loadDocParts(userId, deckId);
      if (parts.kind !== 'flashcards') throw new Error('Document is not a deck');
      const card = parts.cards.find((c) => c.id === cardId);
      if (!card) throw notFound('Card not found');
      const g = normalizeGrade(grade);
      if (!g) throw new Error('grade muss again|hard|good|easy sein');
      gradeCardInPlace(card, g);
      // append, don't replace: the only source for the streak in deck stats
      parts.reviewLog = normalizeReviewLog([...parts.reviewLog, { t: nowMs(), g, id: String(cardId) }]);
      saveDocParts(userId, String(deckId), parts);
      return { card, preview: previewIntervals(card) };
    },

    deckStats: async (deckId: unknown) => {
      const userId = requireUser(state);
      const { parts } = loadDocParts(userId, deckId);
      if (parts.kind !== 'flashcards') throw new Error('Document is not a deck');
      return { deckId, ...deckStats(parts.cards, parts.reviewLog) };
    },

    /* ---------- learning via LLM ---------- */

    askTutor: async (deckId: unknown, input: Record<string, unknown> = {}) => {
      const userId = requireUser(state);
      const prompt = String((input && input.prompt) || '');
      const modeRaw = String((input && input.mode) || 'explain');
      const mode = ['explain', 'socratic', 'solve', 'quiz'].indexOf(modeRaw) >= 0 ? modeRaw : 'explain';
      const llm = createLlm(llmEnv());
      const ctx = tutorContext(userId, String(deckId || ''));
      const answer = await llm.ask([
        { role: 'system', content: buildTutorSystemPrompt(mode) },
        { role: 'user', content: buildTutorUserPrompt(mode, prompt, ctx) },
      ], { temperature: 0.2, maxTokens: 3000 });
      return { answer: answer.content, deckId: String(deckId || ''), mode, model: answer.model };
    },

    generateCards: async (deckId: unknown, input: Record<string, unknown> = {}) => {
      const userId = requireUser(state);
      const prompt = String((input && input.prompt) || '');
      const sourceDeckId = String((input && input.sourceDeckId) || '');
      const count = Math.max(1, Math.min(100, Math.round(Number((input && input.count) || 10)) || 10));
      const llm = createLlm(llmEnv());
      const ctx = tutorContext(userId, sourceDeckId);
      const systemPrompt = [
        'Du erstellst Karteikarten fuer einen Lern-Deck.',
        'Antworte AUSSCHLIESSLICH mit einem JSON-Array oder Objekt {"cards":[...]}.',
        'Jede Karte: {"front": "Fragewort", "back": "Antwort"}.',
      ].join(' ');
      const userPrompt = ['Thema: ' + prompt, 'Anzahl: ' + count].join('\n') + '\n\nKontext:\n' + tutorContextText(ctx);
      const gen = await llm.ask([{ role: 'system', content: systemPrompt }, { role: 'user', content: userPrompt }], { temperature: 0.2, maxTokens: 3000 });
      const cards = parseCards(gen.content).slice(0, count);
      if (!cards || !cards.length) throw new Error('LLM hat keine Karten zurueckgegeben');
      const fresh = checkCards(cards, true);
      let targetDeckId = String(deckId || '');
      let created = false;
      let added = fresh;
      if (!targetDeckId) {
        const deck = upsertDeckWithCards(userId, 'KI-Karten: ' + String(prompt || 'Unbenannt').slice(0, 40), fresh) as { id?: string };
        targetDeckId = String(deck.id);
        created = true;
      } else {
        added = addCardsToDeck(userId, targetDeckId, fresh);
      }
      return { created, deckId: targetDeckId, added: added.length, cards: added };
    },
  };
}

export default createMcpDeps;

/* ---------------- transports: stdio + HTTP (mcpserver/cli.js) ---------------- */

/** In-memory demo unless Appwrite credentials are configured (original getHandler). */
export async function getHandler(): Promise<McpHandler> {
  const config = getConfig();
  if (!config.apiKey && !config.session && !canLoginFromStore(config)) {
    process.stderr.write('Federwerk MCP: keine Anmeldedaten – Demo-Backend (flüchtig).\n'
      + '  Für die echten Notizen: Appwrite-Session/API-Key setzen (siehe mcpserver/login.js).\n');
    return createDemoHandler();
  }
  const token = await ensureSession(config);
  const userId = await resolveUserId(config);
  process.stderr.write('Federwerk MCP: Cloud-Backend als Nutzer ' + userId + ' (' + (config.apiKey ? 'API-Key' : (config.session && !token ? 'Session' : 'angemeldet')) + ').\n');
  return createAppwriteHandler(withUser(config, userId));
}

export interface CliOptions { http?: boolean; port?: number }

/** CLI: `--http [port]` -> HTTP transport, else stdio. */
export async function main(argv?: string[]): Promise<void> {
  const args = (argv || (typeof process !== 'undefined' ? process.argv.slice(2) : [])).slice();
  const isHttp = args.includes('--http');
  const handler = await getHandler();

  if (isHttp) {
    const portIndex = args.indexOf('--http') + 1;
    const port = Number(args[portIndex]) || Number(env('PORT')) || 3000;
    const server = createServer((req: { method?: string; on(ev: string, cb: (c?: unknown) => void): void }, res: { setHeader(n: string, v: string): void; writeHead(c: number, h?: Record<string, string>): void; end(d?: string): void }) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

      if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

      if (req.method === 'POST') {
        let body = '';
        req.on('data', (chunk: unknown) => { body += String(chunk); });
        req.on('end', () => {
          void (async () => {
            try {
              const parsed = JSON.parse(body) as JsonRpcRequest;
              const result = await handler(parsed);
              if (result === null) { res.writeHead(204); res.end(); }
              else { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(result)); }
            } catch (e) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: (e as Error).message } }));
            }
          })();
        });
        return;
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ name: 'federwerk-mcpserver', status: 'running' }));
    });

    server.listen(port, () => { console.error(`Federwerk MCP Server running on HTTP http://localhost:${port}`); });
  } else {
    runStdio(handler);
  }
}

/* ---------------- Appwrite login CLI (mcpserver/login.js main) ---------------- */

function cliArg(name: string, fallback?: string): string | undefined {
  const argv = typeof process !== 'undefined' ? process.argv : [];
  const ix = argv.indexOf('--' + name);
  if (ix >= 0 && argv[ix + 1] && !String(argv[ix + 1]).startsWith('--')) return argv[ix + 1];
  const pref = argv.find((a: string) => a.startsWith('--' + name + '='));
  if (pref) return pref.slice(name.length + 3);
  return fallback;
}

function cliPrompt(text: string, hidden?: boolean): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true }) as ReturnType<typeof createInterface> & { stdoutMuted?: boolean; output?: { write(s: string): void }; _writeToOutput?: (s: string) => void };
    if (hidden) {
      rl.stdoutMuted = true;
      const orig = rl._writeToOutput?.bind(rl);
      rl._writeToOutput = (s: string) => {
        if (rl.stdoutMuted && s !== '\n' && s !== '\r\n' && s !== '\r') (rl.output || process.stdout).write('*');
        else orig?.(s);
      };
    }
    rl.question(text, (answer: string) => { rl.close(); if (hidden) process.stdout.write('\n'); resolve(answer); });
  });
}

export async function loginMain(): Promise<void> {
  const argv = typeof process !== 'undefined' ? process.argv : [];
  const endpoint = cliArg('endpoint', env('APPWRITE_ENDPOINT') || 'https://fra.cloud.appwrite.io/v1')!;
  const projectId = cliArg('project', env('APPWRITE_PROJECT_ID') || '6ab0067c00244c28560a')!;
  const store = loadCredentials();

  if (argv.includes('--logout')) {
    const session = cliArg('session', env('APPWRITE_SESSION') || '');
    if (!session) throw new Error('--session oder APPWRITE_SESSION fehlt');
    await appwriteApi(endpoint, projectId, '/account/sessions/current', { method: 'DELETE', headers: { 'X-Appwrite-Session': session } });
    console.log('Session gelöscht.');
    return;
  }

  if (argv.includes('--status')) {
    console.log('Credentials-Datei:', credentialsPath(), existsSync(credentialsPath()) ? '(vorhanden)' : '(nicht vorhanden)');
    console.log('E-Mail aus Env/Store:', store.email || '(keine)');
    console.log('Passwort hinterlegt:', store.password ? 'ja' : 'nein');
    console.log('APPWRITE_SESSION gesetzt:', env('APPWRITE_SESSION') ? 'ja' : 'nein');
    return;
  }

  const email = cliArg('email', store.email || '');
  if (!email) throw new Error('--email oder APPWRITE_EMAIL fehlt');
  let password = cliArg('password', store.password || '');
  if (!password) password = await cliPrompt('Appwrite-Passwort: ', true);
  if (!password) throw new Error('Passwort fehlt');

  const session = await createSession({ endpoint, projectId, email, password });
  password = '';

  if (argv.includes('--save')) {
    const file = saveCredentials({ email: session.email || email, password: env('APPWRITE_PASSWORD') || '' });
    console.log('Credentials gespeichert:', file, '(chmod 600)');
  }

  console.log('Eingeloggt als:', session.email);
  console.log('User-ID:', session.userId);
  console.log('Session läuft ab:', session.expire || 'unbekannt');
  console.log('');
  console.log('Ohne Env/Session-Token starten (MCP meldet sich mit diesen Daten selbst an und erneuert die Session bei Ablauf).');
  console.log('Session-Token manuell nutzen:');
  console.log(`APPWRITE_SESSION=${session.token}`);
}

/* Re-export alias (original name); `export * from './mcp.ts'` re-exports the rest. */
export { runStdio as runMcpStdio };
/** `mcpserver/login.js` name kept. */
export const sessionToken = sessionTokenFrom;

/* Original `mcp/index.js` exported-name aliases. */
export const getConfigAppwrite = getConfig;
export const resetSessionState = resetSession;
export const _resetSession = resetSession;
export const _resetSessionCache = (): void => { cachedSessionUser = null; };

/* CLI entry: `node mcp-server.ts` / `bun mcp-server.ts` [--http [port]]  (mcpserver/cli.js). */
if ((import.meta as { main?: boolean }).main) {
  main().catch((err: unknown) => { console.error(err); process.exit(1); });
}
