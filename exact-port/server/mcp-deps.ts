/* Federwerk: MCP business operations on SQLite.
 *
 * The JSON-RPC core (mcpserver/index.ts) knows no database; it calls injected
 * handlers. All logic here - envelope, SM-2, search, wikilink graph.
 *
 * ---- Why userId is NOT passed through ----
 * The core calls listDocuments(limit, folderId, opts), never listDocuments(userId, ...).
 * The core is user-blind on purpose: it makes no identity decision. createMcpDeps()
 * binds the user once over a closure; the caller creates deps PER REQUEST after
 * resolving the session cookie, so every call has exactly the HTTP identity.
 *
 * ---- Not here ----
 * file attachments (files.ts, referenced by hash in document JSON; not touched
 * by MCP writes) and shares/live-share (social.db; none of the tools touch them).
 */

import * as C from './mcpserver/content.ts';
import * as db from './db.ts';
import * as docsApi from './docs.ts';
import { createLlm, parseCards } from './mcpserver/llm.ts';
import * as authApi from './auth.ts';

/* cap on documents re-parented in one folder delete; unbounded would be a
 * denial-of-service clamp */
export const MAX_FOLDER_MOVE = 100;

/* ---------- SQLite row <-> MCP form ---------- */

interface DocRow {
  id: string;
  title: string | null;
  folder_id: string | null;
  content: string | null;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
  [k: string]: unknown;
}

function toMcpRow(r: DocRow | null): C.McpRow | null {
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

function live(row: { deleted_at?: unknown; title?: unknown } | null | undefined): boolean {
  // deleted_at is the app's tombstone; '(gelöscht)' is the title older clients
  // wrote as a delete signal - both are respected so a migrated doc doesn't reappear
  return !!row && !row.deleted_at && row.title !== '(gelöscht)';
}

function requireUser(state: McpState): string {
  if (!state.userId) throw new Error('Nicht angemeldet: keine Session fuer diesen MCP-Aufruf.');
  return state.userId;
}

function notFound(what?: string): Error & { status: number } {
  const e = new Error(what || 'Document not found') as Error & { status: number };
  e.status = 404;
  return e;
}

function notFoundDeleted(): Error & { status: number } {
  const e = new Error('Document has been deleted') as Error & { status: number };
  e.status = 404;
  return e;
}

/* ---------- reads on per-user DB ---------- */

function allRows(userId: string): DocRow[] {
  return db.docs(userId).prepare(
    'SELECT id, title, folder_id, content, created_at, updated_at, deleted_at FROM docs'
  ).all() as DocRow[];
}

function liveRows(userId: string): DocRow[] {
  return allRows(userId).filter(live);
}

function getRow(userId: string, id: string): DocRow | undefined {
  return db.docs(userId).prepare(
    'SELECT id, title, folder_id, content, created_at, updated_at, deleted_at FROM docs WHERE id = ?'
  ).get(String(id)) as DocRow | undefined;
}

/* documents with decoded envelope; search and graph need markdown/wikilinks.
 * loaded once per call; unreadable envelopes are skipped, not fatal. */
function fullDocs(userId: string): C.SearchDoc[] {
  const docs: C.SearchDoc[] = [];
  for (const row of liveRows(userId)) {
    try {
      const d = C.docFromRow(toMcpRow(row)) as unknown as C.SearchDoc;
      // hard cap, or a 2-MB doc would drag through every call
      d.markdown = String(d.markdown || '').slice(0, 20000);
      docs.push(d);
    } catch { /* skip unreadable envelope, don't kill search */ }
  }
  return docs;
}

/* ---------- working copy; all writes go through saveDocParts ---------- */

export interface DocParts {
  title: string;
  folderId: string | null;
  pages: C.Page[];
  kind: string;
  cards: C.Card[];
  deckOptions: unknown;
  reviewLog: C.ReviewEntry[];
  createdAt: number;
  [k: string]: unknown;
}

function loadDocParts(userId: string, id: string): { row: DocRow; parts: DocParts } {
  const row = getRow(userId, id);
  if (!row) throw notFound('Document not found');
  if (!live(row)) throw notFoundDeleted();
  const dec = C.decodeContent(row.content || '');
  return {
    row,
    parts: {
      title: row.title || '',
      folderId: row.folder_id || null,
      pages: dec.pages,
      kind: dec.kind,
      cards: dec.cards.map((c) => C.normalizeCard(c)),
      deckOptions: C.normalizeDeckOptions(dec.deckOptions),
      reviewLog: C.normalizeReviewLog(dec.reviewLog),
      createdAt: row.created_at,
    },
  };
}

function saveDocParts(userId: string, rowId: string, parts: Partial<DocParts> & { title: string; folderId: string | null }): docsApi.Doc {
  const content = C.encodeContent({
    pages: parts.pages || [],
    kind: parts.kind,
    cards: parts.cards,
    deckOptions: parts.deckOptions,
    reviewLog: parts.reviewLog,
  });
  C.checkContentBytes(content);
  /* docs.ts truncates title, updates the GC reference index, and protects
   * against older device pushes via last-write-wins. We pass the time
   * explicitly; otherwise the push would be "unknown age" and silently dropped. */
  const now = Date.now();
  return docsApi.upsert(userId, {
    id: rowId,
    title: parts.title,
    folderId: parts.folderId,
    content,
    updatedAt: now,
  });
}

function newDocId(): string {
  // same id rule as row ids (^[a-zA-Z0-9][a-zA-Z0-9._-]{0,35}$) so old links don't break
  return C.rowIdFor(C.newId('n'), 'b');
}

function ensureFolder(userId: string, folderId: unknown): { id: string } | null {
  if (!folderId) return null;
  const fid = String(folderId).trim();
  if (!fid) return null;
  const row = db.docs(userId).prepare('SELECT id, deleted_at FROM folders WHERE id = ?').get(fid) as
    | { id: string; deleted_at: number | null; title?: string }
    | undefined;
  if (!row || !live(row)) throw notFound('Folder not found');
  return row;
}

/* ---------- tutor / learning context via LLM ---------- */

interface TutorCtx {
  deckId: string;
  deckTitle: string;
  cards: Array<{ front: unknown; back: unknown }>;
  notes: Array<{ id: string; title: string; text: string }>;
}

async function tutorContext(userId: string, deckId: unknown): Promise<TutorCtx> {
  const ctx: TutorCtx = { deckId: String(deckId || ''), deckTitle: '', cards: [], notes: [] };
  const docs = fullDocs(userId);
  const decks = docs.filter((d) => d.kind === 'flashcards');
  const did = String(deckId || '');
  if (did) {
    const deck = decks.find((d) => d.id === did);
    if (deck) {
      ctx.deckTitle = String(deck.title || '');
      ctx.cards = ((deck.cards as C.Card[] | undefined) || []).slice(0, 20).map((c) => ({ front: c.front, back: c.back }));
    }
  }
  const notes = docs.filter((d) => d.kind !== 'flashcards').slice(0, 3);
  for (const n of notes) {
    ctx.notes.push({ id: n.id, title: String(n.title || ''), text: String(n.markdown || '').slice(0, 1200) });
  }
  return ctx;
}

function tutorContextText(ctx: TutorCtx): string {
  const parts: string[] = [];
  if (ctx.deckTitle) parts.push('Deck: ' + ctx.deckTitle);
  if (ctx.cards && ctx.cards.length) {
    parts.push('Karteikarten:');
    ctx.cards.forEach((c, i) => parts.push((i + 1) + '. F: ' + String(c.front) + ' | A: ' + String(c.back)));
  }
  if (ctx.notes && ctx.notes.length) {
    parts.push('Eigene Notizen:');
    ctx.notes.forEach((n) => parts.push('Notiz "' + n.title + '": ' + n.text));
  }
  return parts.join('\n');
}

function buildTutorSystemPrompt(mode: string): string {
  if (mode === 'socratic') {
    return 'Du bist ein geduldiger sokratischer KI-Tutor. Stelle gezielte Rueckfragen, statt die Antwort vorwegzunehmen. Fuehr das Gespraech schrittweise, bis das Verstaendnis da ist.';
  }
  if (mode === 'solve') {
    return 'Du bist ein KI-Tutor, der eine Aufgabe Schritt fuer Schritt durchfuehrt. Erklae den Schritt und pruefe nach jedem Schritt die Vorstellung des Schuelers.';
  }
  if (mode === 'quiz') {
    return 'Du erstellst ein kleines Quiz zum Thema. Stelle zielgerichtete Fragen und gib danach die Antwort.';
  }
  return 'Du bist ein geduldiger KI-Tutor. Erklae Schritt fuer Schritt, pruefe nach jedem Schritt, ob der Schueler es verstanden hat, und biete bei Bedarf Rueckfragen an.';
}

function buildTutorUserPrompt(mode: string, prompt: string, ctx: TutorCtx): string {
  const lines = ['Schuelerfrage: ' + prompt];
  const ct = tutorContextText(ctx);
  if (ct) lines.push('Lernkontext:\n' + ct);
  if (mode === 'socratic') lines.push('Starte mit einer Rueckfrage.');
  if (mode === 'quiz') lines.push('Stelle zuerst Fragen.');
  return lines.join('\n');
}

async function upsertDeckWithCards(userId: string, title: string, cards: C.Card[]): Promise<C.McpDoc> {
  C.checkTitle(title);
  const rowId = newDocId();
  saveDocParts(userId, rowId, {
    title: C.normTitle(title),
    folderId: null,
    pages: [C.blankPage()],
    kind: 'flashcards',
    cards,
    deckOptions: C.normalizeDeckOptions(null),
    reviewLog: [],
    createdAt: Date.now(),
  });
  const { row } = loadDocParts(userId, rowId);
  return C.docFromRow(toMcpRow(row), { cardsLimit: 200 });
}

async function addCardsToDeck(userId: string, deckId: string, cards: unknown): Promise<C.Card[]> {
  const fresh = C.checkCards(cards, true);
  const { parts } = loadDocParts(userId, deckId);
  if (parts.kind !== 'flashcards') throw new Error('Document is not a deck');
  for (const c of fresh) parts.cards.push(c);
  saveDocParts(userId, deckId, parts);
  return fresh;
}

/* ---------- session state ---------- */

export interface McpState {
  userId: string;
  email: string;
  sessionToken: string;
  ownedSession: boolean;
}

export interface CreateMcpDepsOptions {
  /** user id resolved from HTTP session */
  userId?: string;
  /** display only */
  email?: string;
  /** token managed by MCP itself */
  sessionToken?: string;
  /** whether logout may delete the session */
  ownedSession?: boolean;
  /** {email, password} for the login tool */
  credentials?: { email?: string; password?: string };
}

export type McpDeps = Record<string, (...args: any[]) => any>;

/* Returns the handlers for createMcpHandler(deps). */
export function createMcpDeps(opts: CreateMcpDepsOptions = {}): McpDeps {
  /* mutable: only login/logout write here; data ops read requireUser(state) */
  const state: McpState = {
    userId: opts.userId ? String(opts.userId) : '',
    email: opts.email ? String(opts.email) : '',
    sessionToken: opts.sessionToken ? String(opts.sessionToken) : '',
    ownedSession: !!opts.ownedSession,
  };

  const sessionInfo = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    authenticated: !!state.userId,
    ownedByMcp: state.ownedSession,
    userId: state.userId,
    email: state.email,
    expiresAt: null,
    backend: 'sqlite',
    note: 'Die Identitaet kommt aus der HTTP-Session des Servers, nicht aus einer Appwrite-Session.',
    ...extra,
  });

  return {
    /* ---------- session ---------- */

    sessionInfo: async () => sessionInfo(),

    /* login tool exists for stdio without server session; in HTTP mode
     * identity is already set and an extra session would just duplicate it. */
    login: async () => {
      const c = opts.credentials;
      if (!c || !c.email || !c.password) {
        return sessionInfo({ loggedIn: false, note: 'Keine Zugangsdaten hinterlegt. Im Serverbetrieb wird die Session vom Client mitgeschickt; createMcpDeps({userId}) genuegt.' });
      }
      const s = authApi.login(c.email, c.password, 'mcp');
      state.userId = s.user!.id;
      state.email = s.user!.email || '';
      state.sessionToken = s.token;
      state.ownedSession = true;
      return sessionInfo({ loggedIn: true, token: s.token });
    },

    logout: async () => {
      if (!state.sessionToken) return sessionInfo({ loggedOut: false, note: 'Keine Session aktiv' });
      if (!state.ownedSession) {
        return sessionInfo({
          loggedOut: false,
          note: 'Session gehoert nicht dem MCP (vom Server durchgereicht) - nicht geloescht, damit die App angemeldet bleibt.',
        });
      }
      authApi.logout(state.sessionToken);
      const was = state.userId;
      state.sessionToken = '';
      state.ownedSession = false;
      state.userId = '';
      state.email = '';
      return sessionInfo({ loggedOut: true, previousUserId: was });
    },

    /* ---------- read ---------- */

    listDocuments: async (limit = 100, folderId: string | null = null, o: { folderId?: unknown; kind?: unknown } = {}) => {
      const userId = requireUser(state);
      const max = Math.min(Math.max(Number(limit) || 100, 1), 100);
      const target = folderId || (o && o.folderId);
      const kind = o && o.kind;
      let list = liveRows(userId);
      if (target) list = list.filter((r) => r.folder_id === String(target));
      // kind lives in the envelope, not a column - decode then filter
      if (kind === 'notebook' || kind === 'flashcards') {
        list = list.filter((r) => C.decodeContent(r.content || '').kind === kind);
      }
      // ascending recency like the app; oldest first is easier for a model to work through
      list.sort((a, b) => (a.updated_at - b.updated_at) || String(a.id).localeCompare(String(b.id)));
      return list.slice(0, max).map((r) => C.docFromRow(toMcpRow(r), { includeContent: false }));
    },

    getDocument: async (id: string) => {
      const userId = requireUser(state);
      const { row } = loadDocParts(userId, id);
      // full cards only here - lists and search stay lean
      return C.docFromRow(toMcpRow(row), { cardsLimit: 200 });
    },

    listFolders: async () => {
      const userId = requireUser(state);
      return (db.docs(userId)
        .prepare('SELECT id, name, parent_id, created_at, updated_at, deleted_at FROM folders ORDER BY updated_at ASC, id ASC')
        .all() as Array<{ id: string; name: string; parent_id: string | null; created_at: number; updated_at: number; deleted_at: number | null }>)
        .filter(live)
        .map((r) => docsApi.rowToFolder(r));
    },

    searchDocuments: async (text: string, limit = 100) => {
      const userId = requireUser(state);
      const needle = String(text || '').trim().toLowerCase();
      if (!needle) return [];
      const max = Math.min(Math.max(Number(limit) || 100, 1), 100);
      const out: Array<{ id: string; title: string; snippet: string; updatedAt: string | null }> = [];
      /* content lives as HTML in page textboxes; a SQL LIKE on the JSON column
       * wouldn't find "word" stored as <b>word</b> - decode first, then compare */
      for (const row of liveRows(userId)) {
        const dec = C.decodeContent(row.content || '');
        const md = C.pagesToMarkdown(dec.pages);
        const hay = [
          String(row.title || ''),
          md,
          ...dec.cards.map((c) => `${C.stripTagsLite(c.front)} ${C.stripTagsLite(c.back)}`),
        ].join('\n').toLowerCase();
        if (!hay.includes(needle)) continue;
        out.push({
          id: row.id,
          title: row.title || 'Unbenannt',
          snippet: C.snippetFor(md.replace(/\s+/g, ' ') || String(row.title || ''), [needle]),
          updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
        });
        if (out.length >= max) break;
      }
      return out;
    },

    advancedSearch: async (text: string, limit?: unknown) => {
      const userId = requireUser(state);
      const q = String(text || '').trim();
      if (!q) return [];
      return C.advancedSearchDocs(fullDocs(userId), q, limit);
    },

    getGraph: async (id: string | null, depth?: unknown) => {
      const userId = requireUser(state);
      const graph = C.buildGraph(fullDocs(userId));
      if (!id) return graph;
      if (!graph.nodes.some((n) => n.id === id)) throw notFound('Document not found');
      return C.localGraph(graph, id, depth == null ? 1 : depth);
    },

    /* ---------- write notes ---------- */

    createDocument: async (input: { title?: unknown; folderId?: unknown; kind?: unknown; content?: unknown; contentFormat?: unknown } = {}) => {
      const userId = requireUser(state);
      C.checkTitle(input.title);
      ensureFolder(userId, input.folderId);
      const kind = input.kind === 'flashcards' ? 'flashcards' : 'notebook';
      const rowId = newDocId();
      saveDocParts(userId, rowId, {
        title: C.normTitle(input.title),
        folderId: input.folderId ? String(input.folderId) : null,
        pages: C.contentToPages(input.content || '', (input.contentFormat as string) || 'markdown'),
        kind,
        cards: [],
        deckOptions: C.normalizeDeckOptions(null),
        reviewLog: [],
        createdAt: Date.now(),
      });
      const { row } = loadDocParts(userId, rowId);
      return C.docFromRow(toMcpRow(row));
    },

    updateDocument: async (id: string, input: { title?: unknown; folderId?: unknown; content?: unknown; contentFormat?: unknown; append?: unknown } = {}) => {
      const userId = requireUser(state);
      const { parts } = loadDocParts(userId, id);
      if (input.title !== undefined) {
        C.checkTitle(input.title);
        parts.title = C.normTitle(input.title);
      }
      if (input.folderId !== undefined) {
        const fid = String(input.folderId || '').trim();
        ensureFolder(userId, fid || null);
        parts.folderId = fid || null;
      }
      if (input.content !== undefined) {
        const pages = C.contentToPages(input.content || '', (input.contentFormat as string) || 'markdown');
        if (input.append) {
          // append instead of replace: a new textbox on the last page keeps existing content visible
          const html = pages.length && (pages[0]!.texts?.length ?? 0) ? (pages[0]!.texts![0] as C.TextBox).html : '';
          if (!parts.pages.length) parts.pages = [C.blankPage()];
          const last = parts.pages[parts.pages.length - 1]!;
          last.texts = Array.isArray(last.texts) ? last.texts : [];
          last.texts.push({ id: C.newId('t'), x: 0.08, y: 0.05, html: html || '<p></p>' });
        } else {
          parts.pages = pages;
        }
      }
      saveDocParts(userId, id, parts);
      const { row } = loadDocParts(userId, id);
      return C.docFromRow(toMcpRow(row));
    },

    deleteDocument: async (id: string, input: { permanent?: unknown } = {}) => {
      const userId = requireUser(state);
      loadDocParts(userId, id); // existence check: foreign/deleted -> 404
      const d = db.docs(userId);
      const sid = String(id);
      if (input && input.permanent) {
        d.prepare('DELETE FROM file_refs WHERE doc_id = ?').run(sid);
        d.prepare('DELETE FROM docs WHERE id = ?').run(sid);
        return { id: sid, deleted: true, permanent: true };
      }
      // tombstone instead of DELETE: app sync deletes this way, so an offline
      // device can't resurrect the note on next push
      const now = Date.now();
      d.prepare("UPDATE docs SET title = '(gelöscht)', content = '', folder_id = NULL, deleted_at = ?, updated_at = ? WHERE id = ?")
        .run(now, now, sid);
      d.prepare('DELETE FROM file_refs WHERE doc_id = ?').run(sid);
      return { id: sid, deleted: true, permanent: false, deletedAt: new Date(now).toISOString() };
    },

    duplicateDocument: async (id: string, input: { title?: unknown } = {}) => {
      const userId = requireUser(state);
      const { parts } = loadDocParts(userId, id);
      if (input && input.title !== undefined) C.checkTitle(input.title);
      const rowId = newDocId();
      const title = input && input.title ? C.normTitle(input.title) : `${parts.title} (Kopie)`;
      saveDocParts(userId, rowId, {
        ...parts,
        title,
        // reassign card ids: original and copy must not share ids or reviews attach to the wrong card
        cards: parts.cards.map((c) => ({ ...C.normalizeCard(c), id: C.newId('c') })),
        createdAt: Date.now(),
      });
      const { row } = loadDocParts(userId, rowId);
      return C.docFromRow(toMcpRow(row));
    },

    moveDocument: async (id: string, folderId: unknown) => {
      const userId = requireUser(state);
      const { parts } = loadDocParts(userId, id);
      const fid = String(folderId || '').trim();
      ensureFolder(userId, fid || null);
      parts.folderId = fid || null;
      saveDocParts(userId, id, parts);
      const { row } = loadDocParts(userId, id);
      return C.docFromRow(toMcpRow(row));
    },

    /* ---------- folders ---------- */

    createFolder: async (input: { name?: unknown; parentId?: unknown } = {}) => {
      const userId = requireUser(state);
      const name = String(input.name || '').trim().slice(0, 60);
      if (!name) throw new Error('name ist erforderlich');
      const parentId = input.parentId ? String(input.parentId) : null;
      if (parentId) ensureFolder(userId, parentId);
      const id = C.rowIdFor(C.newId('f'), 'f');
      docsApi.upsertFolder(userId, { id, name, parentId, updatedAt: Date.now() });
      return { id, name, parentId };
    },

    renameFolder: async (id: string, name: unknown) => {
      const userId = requireUser(state);
      const clean = String(name || '').trim().slice(0, 60);
      if (!clean) throw new Error('name ist erforderlich');
      const row = db.docs(userId).prepare('SELECT * FROM folders WHERE id = ?').get(String(id)) as
        | { id: string; parent_id: string | null; deleted_at: number | null; title?: string }
        | undefined;
      if (!row || !live(row)) throw notFound('Folder not found');
      const f = docsApi.upsertFolder(userId, {
        id: String(id), name: clean, parentId: row.parent_id, updatedAt: Date.now(),
      });
      return { id: f!.id, name: f!.name, parentId: f!.parentId };
    },

    deleteFolder: async (id: string, input: { moveDocumentsTo?: unknown } = {}) => {
      const userId = requireUser(state);
      const d = db.docs(userId);
      const sid = String(id);
      const row = d.prepare('SELECT * FROM folders WHERE id = ?').get(sid) as
        | { id: string; deleted_at: number | null; title?: string }
        | undefined;
      if (!row || !live(row)) throw notFound('Folder not found');
      const target = input && input.moveDocumentsTo ? String(input.moveDocumentsTo) : '';
      if (target) ensureFolder(userId, target);
      const victims = liveRows(userId).filter((r) => r.folder_id === sid).slice(0, MAX_FOLDER_MOVE);
      const now = Date.now();
      const move = d.prepare('UPDATE docs SET folder_id = ?, updated_at = ? WHERE id = ?');
      for (const v of victims) move.run(target || null, now, v.id);
      /* hard delete, like before: a folder is only a sorting marker; a
       * tombstone would just preserve "not there anymore" and reappear on next push */
      d.prepare('DELETE FROM folders WHERE id = ?').run(sid);
      return { id: sid, deleted: true, documentsMoved: victims.length, moveDocumentsTo: target || null };
    },

    /* ---------- flashcards (SM-2) ---------- */

    createDeck: async (input: { title?: unknown; folderId?: unknown; cards?: unknown } = {}) => {
      const userId = requireUser(state);
      C.checkTitle(input.title);
      ensureFolder(userId, input.folderId);
      const cards = C.checkCards(input.cards || [], false);
      const rowId = newDocId();
      saveDocParts(userId, rowId, {
        title: C.normTitle(input.title),
        folderId: input.folderId ? String(input.folderId) : null,
        pages: [C.blankPage()],
        kind: 'flashcards',
        cards,
        deckOptions: C.normalizeDeckOptions(null),
        reviewLog: [],
        createdAt: Date.now(),
      });
      const { row } = loadDocParts(userId, rowId);
      return C.docFromRow(toMcpRow(row), { cardsLimit: 200 });
    },

    listCards: async (deckId: string, filter?: unknown, limit?: unknown) => {
      const userId = requireUser(state);
      const { parts } = loadDocParts(userId, deckId);
      if (parts.kind !== 'flashcards') throw new Error('Document is not a deck');
      const t = C.nowMs();
      const max = Math.min(Math.max(Number(limit) || 100, 1), 100);
      let list = parts.cards;
      if (filter === 'due') list = list.filter((c) => C.isDue(c, t));
      else if (filter === 'new') list = list.filter((c) => !c.lastReview && !c.suspended);
      return list.slice(0, max);
    },

    addCards: async (deckId: string, cards: unknown) => {
      const userId = requireUser(state);
      const fresh = C.checkCards(cards, true);
      const { parts } = loadDocParts(userId, deckId);
      if (parts.kind !== 'flashcards') throw new Error('Document is not a deck');
      parts.cards.push(...fresh);
      saveDocParts(userId, deckId, parts);
      return fresh;
    },

    updateCard: async (deckId: string, cardId: string, input: { front?: unknown; back?: unknown; suspended?: unknown } = {}) => {
      const userId = requireUser(state);
      const { parts } = loadDocParts(userId, deckId);
      if (parts.kind !== 'flashcards') throw new Error('Document is not a deck');
      const card = parts.cards.find((c) => c.id === cardId);
      if (!card) throw notFound('Card not found');
      if (input.front !== undefined) card.front = String(input.front);
      if (input.back !== undefined) card.back = String(input.back);
      if (input.suspended !== undefined) card.suspended = !!input.suspended;
      card.updatedAt = C.nowMs();
      C.normalizeCard(card);
      saveDocParts(userId, deckId, parts);
      return card;
    },

    deleteCard: async (deckId: string, cardId: string) => {
      const userId = requireUser(state);
      const { parts } = loadDocParts(userId, deckId);
      if (parts.kind !== 'flashcards') throw new Error('Document is not a deck');
      const ix = parts.cards.findIndex((c) => c.id === cardId);
      if (ix < 0) throw notFound('Card not found');
      parts.cards.splice(ix, 1);
      saveDocParts(userId, deckId, parts);
      return { deckId, cardId, deleted: true };
    },

    reviewCard: async (deckId: string, cardId: string, grade: unknown) => {
      const userId = requireUser(state);
      const { parts } = loadDocParts(userId, deckId);
      if (parts.kind !== 'flashcards') throw new Error('Document is not a deck');
      const card = parts.cards.find((c) => c.id === cardId);
      if (!card) throw notFound('Card not found');
      const g = C.normalizeGrade(grade);
      if (!g) throw new Error('grade muss again|hard|good|easy sein');
      C.gradeCardInPlace(card, g);
      // append, don't replace: the only source for the streak in deck stats
      parts.reviewLog = C.normalizeReviewLog([...parts.reviewLog, { t: C.nowMs(), g, id: cardId }]);
      saveDocParts(userId, deckId, parts);
      return { card, preview: C.previewIntervals(card) };
    },

    deckStats: async (deckId: string) => {
      const userId = requireUser(state);
      const { parts } = loadDocParts(userId, deckId);
      if (parts.kind !== 'flashcards') throw new Error('Document is not a deck');
      return { deckId, ...C.deckStats(parts.cards, parts.reviewLog) };
    },

    /* ---------- learning via LLM ---------- */

    askTutor: async (deckId: string, input?: { prompt?: unknown; mode?: unknown }) => {
      const userId = requireUser(state);
      const prompt = String((input && input.prompt) || '');
      const modeRaw = String((input && input.mode) || 'explain');
      const mode = ['explain', 'socratic', 'solve', 'quiz'].indexOf(modeRaw) >= 0 ? modeRaw : 'explain';
      const llm = createLlm({
        baseUrl: process.env.DEEPSEEK_BASE_URL,
        apiKey: process.env.DEEPSEEK_API_KEY,
        model: process.env.DEEPSEEK_MODEL,
      });
      const ctx = await tutorContext(userId, deckId);
      const systemPrompt = buildTutorSystemPrompt(mode);
      const userPrompt = buildTutorUserPrompt(mode, prompt, ctx);
      const answer = await llm.ask([
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ], { temperature: 0.2, maxTokens: 3000 });
      return { answer: answer.content, deckId: String(deckId || ''), mode, model: answer.model };
    },

    generateCards: async (deckId: string, input?: { prompt?: unknown; sourceDeckId?: unknown; count?: unknown }) => {
      const userId = requireUser(state);
      const prompt = String((input && input.prompt) || '');
      const sourceDeckId = String((input && input.sourceDeckId) || '');
      const count = Math.max(1, Math.min(100, Math.round(Number((input && input.count) || 10)) || 10));
      const llm = createLlm({
        baseUrl: process.env.DEEPSEEK_BASE_URL,
        apiKey: process.env.DEEPSEEK_API_KEY,
        model: process.env.DEEPSEEK_MODEL,
      });
      const ctx = await tutorContext(userId, sourceDeckId);
      const systemPrompt = [
        'Du erstellst Karteikarten fuer einen Lern-Deck.',
        'Antworte AUSSCHLIESSLICH mit einem JSON-Array oder Objekt {"cards":[...]}.',
        'Jede Karte: {"front": "Fragewort", "back": "Antwort"}.',
      ].join(' ');
      const userPrompt = [
        'Thema: ' + prompt,
        'Anzahl: ' + count,
      ].join('\n') + '\n\nKontext:\n' + tutorContextText(ctx);
      const gen = await llm.ask([
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ], { temperature: 0.2, maxTokens: 3000 });
      const cards = parseCards(gen.content).slice(0, count);
      if (!cards || !cards.length) throw new Error('LLM hat keine Karten zurueckgegeben');
      const fresh = C.checkCards(cards, true);
      let targetDeckId = String(deckId || '');
      let created = false;
      let added: C.Card[] = fresh;
      if (!targetDeckId) {
        const deck = await upsertDeckWithCards(userId, 'KI-Karten: ' + String(prompt || 'Unbenannt').slice(0, 40), fresh);
        targetDeckId = String(deck.id);
        created = true;
      } else {
        added = await addCardsToDeck(userId, targetDeckId, fresh);
      }
      return { created, deckId: targetDeckId, added: added.length, cards: added };
    },
  };
}

export default createMcpDeps;
