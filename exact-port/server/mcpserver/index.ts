/* Federwerk MCP server core (JSON-RPC 2.0, no dependencies).
 *
 * Stateless protocol engine: all business operations come in as injected
 * handlers (`deps`); the core knows no database. It does not decide identity.
 *
 * Tools (26):
 *  read: list_documents, get_document, list_folders, search_documents,
 *        advanced_search, get_graph
 *  notes: create_document, update_document, delete_document,
 *         duplicate_document, move_document
 *  folders: create_folder, rename_folder, delete_folder
 *  flashcards (SM-2): create_deck, list_cards, add_cards, update_card,
 *         delete_card, review_card, deck_stats
 *  learning via LLM: ask_tutor, generate_cards
 *  session: session_info, login, logout
 */

export const PROTOCOL_VERSION = '2024-11-05';
export const SERVER_VERSION = '1.1.0';

export interface JsonRpcError { jsonrpc: '2.0'; id: string | number | null; error: { code: number; message: string } }
export type JsonRpcResult = { jsonrpc: '2.0'; id?: string | number | null; result: unknown } | JsonRpcError;

function jsonRpcError(id: unknown, code: number, message: string): JsonRpcError {
  return { jsonrpc: '2.0', id: id == null ? null : (id as string | number), error: { code, message } };
}

function toolResult(text: string, structuredContent?: unknown): { content: Array<{ type: string; text: string }>; structuredContent?: unknown } {
  return {
    content: [{ type: 'text', text }],
    ...(structuredContent === undefined ? {} : { structuredContent }),
  };
}

const LIMIT = { type: 'integer', minimum: 1, maximum: 100, description: 'Max results (1-100)' };

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
  [k: string]: unknown;
}

export type McpDeps = Record<string, (...args: unknown[]) => unknown>;

/* ---------- tool registry ---------- */

interface ToolDef { name: string; description: string; inputSchema: Record<string, unknown> }

const TOOLS: ToolDef[] = [
  {
    name: 'session_info',
    description: 'Show the current login: signed in as (email, userId), whether the session belongs to this MCP (ownedByMcp) and when it expires. Never returns passwords.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'login',
    description: 'Sign in with the configured credentials and create a session. Use after a session error or to switch users.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'logout',
    description: 'Sign out: ends the session this MCP created. Refuses to delete sessions it does not own so the app stays logged in.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'list_documents',
    description: 'List documents for the authenticated user. Optional kind filter (notebook|flashcards).',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { ...LIMIT, description: 'Max documents to return (1-100)' },
        folderId: { type: 'string', description: 'Filter documents by folder ID' },
        kind: { type: 'string', enum: ['notebook', 'flashcards'], description: 'Filter by document type' },
      },
    },
  },
  {
    name: 'get_document',
    description: 'Get one document by its row ID (with markdown content; decks include cards).',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', minLength: 1, description: 'Document ID' } },
      required: ['id'],
    },
  },
  {
    name: 'list_folders',
    description: 'List the complete folder tree for the authenticated user.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'search_documents',
    description: 'Search document titles and contents (substring; for query language use advanced_search).',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 1, description: 'Search term' },
        limit: LIMIT,
      },
      required: ['query'],
    },
  },
  {
    name: 'advanced_search',
    description: 'Query-language search: OR (uppercase), -negation, "phrases", file:/path:/tag:/task:/task-todo:/task-done:. Scores title 10 > tag 5 > task 3 > text 1.',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string', minLength: 1 }, limit: LIMIT },
      required: ['query'],
    },
  },
  {
    name: 'get_graph',
    description: 'Wikilink graph ([[...]]) over all documents. With id: local subgraph up to depth (max 3).',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Document ID for local subgraph' },
        depth: { type: 'integer', minimum: 0, maximum: 3, description: 'Neighborhood depth (default 1)' },
      },
    },
  },
  {
    name: 'create_document',
    description: 'Create a note like a human in the editor. content is markdown by default (contentFormat: markdown|html|text).',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', maxLength: 200, description: 'Note title' },
        content: { type: 'string', description: 'Note body (markdown default)' },
        contentFormat: { type: 'string', enum: ['markdown', 'html', 'text'], description: 'Body format (default markdown)' },
        folderId: { type: 'string', description: 'Folder ID (omit = unsorted)' },
        kind: { type: 'string', enum: ['notebook', 'flashcards'], description: 'Document type (default notebook)' },
      },
      required: ['title'],
    },
  },
  {
    name: 'update_document',
    description: 'Update title/body/folder of a note. append=true appends the body as new textbox instead of replacing.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', minLength: 1 },
        title: { type: 'string', maxLength: 200 },
        content: { type: 'string' },
        contentFormat: { type: 'string', enum: ['markdown', 'html', 'text'] },
        folderId: { type: 'string', description: 'New folder ID (empty string = unsorted)' },
        append: { type: 'boolean', description: 'Append body instead of replacing' },
      },
      required: ['id'],
    },
  },
  {
    name: 'delete_document',
    description: 'Delete a note (default: tombstone like the app sync; permanent=true deletes the row).',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', minLength: 1 },
        permanent: { type: 'boolean', description: 'Hard-delete the row (default false)' },
      },
      required: ['id'],
    },
  },
  {
    name: 'duplicate_document',
    description: 'Duplicate a note (with pages and, for decks, cards) under a new title.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', minLength: 1 },
        title: { type: 'string', maxLength: 200, description: 'Title of the copy' },
      },
      required: ['id'],
    },
  },
  {
    name: 'move_document',
    description: 'Move a note into another folder (empty folderId = unsorted).',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', minLength: 1 },
        folderId: { type: 'string', description: 'Target folder ID (empty = unsorted)' },
      },
      required: ['id'],
    },
  },
  {
    name: 'create_folder',
    description: 'Create a folder (optionally nested via parentId).',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 60 },
        parentId: { type: 'string', description: 'Parent folder ID' },
      },
      required: ['name'],
    },
  },
  {
    name: 'rename_folder',
    description: 'Rename a folder.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', minLength: 1 },
        name: { type: 'string', minLength: 1, maxLength: 60 },
      },
      required: ['id', 'name'],
    },
  },
  {
    name: 'delete_folder',
    description: 'Delete a folder. Contained documents move to moveDocumentsTo (default unsorted).',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', minLength: 1 },
        moveDocumentsTo: { type: 'string', description: 'Target folder for contained docs (empty = unsorted)' },
      },
      required: ['id'],
    },
  },
  {
    name: 'create_deck',
    description: 'Create a flashcard deck (SM-2), optionally with first cards [{front, back}].',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', maxLength: 200 },
        folderId: { type: 'string' },
        cards: {
          type: 'array', maxItems: 100,
          items: { type: 'object', properties: { front: { type: 'string' }, back: { type: 'string' } }, required: ['front', 'back'] },
        },
      },
      required: ['title'],
    },
  },
  {
    name: 'list_cards',
    description: 'List cards of a deck (filter: all|due|new).',
    inputSchema: {
      type: 'object',
      properties: {
        deckId: { type: 'string', minLength: 1 },
        filter: { type: 'string', enum: ['all', 'due', 'new'], description: 'Default all' },
        limit: LIMIT,
      },
      required: ['deckId'],
    },
  },
  {
    name: 'add_cards',
    description: 'Add flashcards to a deck (max 100 per call).',
    inputSchema: {
      type: 'object',
      properties: {
        deckId: { type: 'string', minLength: 1 },
        cards: {
          type: 'array', minItems: 1, maxItems: 100,
          items: { type: 'object', properties: { front: { type: 'string' }, back: { type: 'string' } }, required: ['front', 'back'] },
        },
      },
      required: ['deckId', 'cards'],
    },
  },
  {
    name: 'update_card',
    description: 'Edit front/back of a card or (un)suspend it.',
    inputSchema: {
      type: 'object',
      properties: {
        deckId: { type: 'string', minLength: 1 },
        cardId: { type: 'string', minLength: 1 },
        front: { type: 'string' },
        back: { type: 'string' },
        suspended: { type: 'boolean' },
      },
      required: ['deckId', 'cardId'],
    },
  },
  {
    name: 'delete_card',
    description: 'Delete a card from a deck.',
    inputSchema: {
      type: 'object',
      properties: {
        deckId: { type: 'string', minLength: 1 },
        cardId: { type: 'string', minLength: 1 },
      },
      required: ['deckId', 'cardId'],
    },
  },
  {
    name: 'review_card',
    description: 'Grade a card SM-2 style (again|hard|good|easy) like tapping the buttons in the app.',
    inputSchema: {
      type: 'object',
      properties: {
        deckId: { type: 'string', minLength: 1 },
        cardId: { type: 'string', minLength: 1 },
        grade: { type: 'string', enum: ['again', 'hard', 'good', 'easy'], description: 'again=retry, hard=hard, good=good, easy=easy' },
      },
      required: ['deckId', 'cardId', 'grade'],
    },
  },
  {
    name: 'deck_stats',
    description: 'Deck statistics: totals, due/new/learned, accuracy, leeches, 7-day forecast, streak.',
    inputSchema: {
      type: 'object',
      properties: { deckId: { type: 'string', minLength: 1 } },
      required: ['deckId'],
    },
  },
  {
    name: 'ask_tutor',
    description: 'Tutor chat via LLM. modes: explain (step-by-step), socratic (questioning), solve (help with a task), quiz (self-test).',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', minLength: 1, description: 'Student question/problem.' },
        deckId: { type: 'string', description: 'Optional deck id as learning context.' },
        mode: { type: 'string', enum: ['explain', 'socratic', 'solve', 'quiz'], description: 'Tutor mode. Default explain.' },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'generate_cards',
    description: 'LLM generates flashcards (front/back) from a prompt, note, or deck content.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', minLength: 1, description: 'Topic/question for the cards.' },
        deckId: { type: 'string', description: 'Target deck (cards are added); without a deck a new one is created.' },
        sourceDeckId: { type: 'string', description: 'Source deck (learning context).' },
        count: { type: 'integer', minimum: 1, maximum: 100, description: 'Number of cards. Default 10.' },
      },
      required: ['prompt'],
    },
  },
];

/* ---------- dispatch ---------- */

export function createMcpHandler(deps: McpDeps): (request: JsonRpcRequest) => Promise<JsonRpcResult | null> {
  const d = deps || {};
  const need = (name: string): ((...args: unknown[]) => unknown) => {
    const fn = d[name];
    if (typeof fn !== 'function') throw new Error(`Tool nicht verfugbar (Backend ohne ${name})`);
    return fn as (...args: unknown[]) => unknown;
  };

  async function callTool(name: string, args: unknown): Promise<unknown> {
    const input = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>;
    const call = (dep: string, ...a: unknown[]): unknown => need(dep)(...a);

    if (name === 'session_info') {
      const rows = await call('sessionInfo');
      return toolResult(JSON.stringify(rows), rows);
    }
    if (name === 'login') {
      const rows = await call('login');
      return toolResult(JSON.stringify(rows), rows);
    }
    if (name === 'logout') {
      const rows = await call('logout');
      return toolResult(JSON.stringify(rows), rows);
    }
    if (name === 'list_documents') {
      const rows = await call('listDocuments', input.limit, input.folderId, input);
      return toolResult(JSON.stringify(rows), rows);
    }
    if (name === 'get_document') {
      if (!input.id) throw new Error('id is required');
      const row = await call('getDocument', String(input.id), input);
      return toolResult(JSON.stringify(row), row);
    }
    if (name === 'list_folders') {
      const rows = await call('listFolders', input);
      return toolResult(JSON.stringify(rows), rows);
    }
    if (name === 'search_documents') {
      if (!input.query) throw new Error('query is required');
      const rows = await call('searchDocuments', String(input.query), input.limit, input);
      return toolResult(JSON.stringify(rows), rows);
    }
    if (name === 'advanced_search') {
      if (!input.query) throw new Error('query is required');
      const rows = await call('advancedSearch', String(input.query), input.limit, input);
      return toolResult(JSON.stringify(rows), rows);
    }
    if (name === 'get_graph') {
      const rows = await call('getGraph', input.id ? String(input.id) : null, input.depth, input);
      return toolResult(JSON.stringify(rows), rows);
    }
    if (name === 'create_document') {
      if (!input.title) throw new Error('title is required');
      const row = await call('createDocument', input);
      return toolResult(JSON.stringify(row), row);
    }
    if (name === 'update_document') {
      if (!input.id) throw new Error('id is required');
      const row = await call('updateDocument', String(input.id), input);
      return toolResult(JSON.stringify(row), row);
    }
    if (name === 'delete_document') {
      if (!input.id) throw new Error('id is required');
      const row = await call('deleteDocument', String(input.id), input);
      return toolResult(JSON.stringify(row), row);
    }
    if (name === 'duplicate_document') {
      if (!input.id) throw new Error('id is required');
      const row = await call('duplicateDocument', String(input.id), input);
      return toolResult(JSON.stringify(row), row);
    }
    if (name === 'move_document') {
      if (!input.id) throw new Error('id is required');
      const row = await call('moveDocument', String(input.id), input.folderId, input);
      return toolResult(JSON.stringify(row), row);
    }
    if (name === 'create_folder') {
      if (!input.name) throw new Error('name is required');
      const row = await call('createFolder', input);
      return toolResult(JSON.stringify(row), row);
    }
    if (name === 'rename_folder') {
      if (!input.id) throw new Error('id is required');
      if (!input.name) throw new Error('name is required');
      const row = await call('renameFolder', String(input.id), String(input.name), input);
      return toolResult(JSON.stringify(row), row);
    }
    if (name === 'delete_folder') {
      if (!input.id) throw new Error('id is required');
      const row = await call('deleteFolder', String(input.id), input);
      return toolResult(JSON.stringify(row), row);
    }
    if (name === 'create_deck') {
      if (!input.title) throw new Error('title is required');
      const row = await call('createDeck', input);
      return toolResult(JSON.stringify(row), row);
    }
    if (name === 'list_cards') {
      if (!input.deckId) throw new Error('deckId is required');
      const rows = await call('listCards', String(input.deckId), input.filter, input.limit, input);
      return toolResult(JSON.stringify(rows), rows);
    }
    if (name === 'add_cards') {
      if (!input.deckId) throw new Error('deckId is required');
      if (!input.cards) throw new Error('cards is required');
      const rows = await call('addCards', String(input.deckId), input.cards, input);
      return toolResult(JSON.stringify(rows), rows);
    }
    if (name === 'update_card') {
      if (!input.deckId) throw new Error('deckId is required');
      if (!input.cardId) throw new Error('cardId is required');
      const row = await call('updateCard', String(input.deckId), String(input.cardId), input);
      return toolResult(JSON.stringify(row), row);
    }
    if (name === 'delete_card') {
      if (!input.deckId) throw new Error('deckId is required');
      if (!input.cardId) throw new Error('cardId is required');
      const row = await call('deleteCard', String(input.deckId), String(input.cardId), input);
      return toolResult(JSON.stringify(row), row);
    }
    if (name === 'review_card') {
      if (!input.deckId) throw new Error('deckId is required');
      if (!input.cardId) throw new Error('cardId is required');
      if (!input.grade) throw new Error('grade is required');
      const row = await call('reviewCard', String(input.deckId), String(input.cardId), String(input.grade), input);
      return toolResult(JSON.stringify(row), row);
    }
    if (name === 'deck_stats') {
      if (!input.deckId) throw new Error('deckId is required');
      const row = await call('deckStats', String(input.deckId), input);
      return toolResult(JSON.stringify(row), row);
    }
    if (name === 'ask_tutor') {
      if (!input.prompt) throw new Error('prompt is required');
      const rows = await call('askTutor', String(input.deckId || ''), input);
      return toolResult(JSON.stringify(rows), rows);
    }
    if (name === 'generate_cards') {
      if (!input.prompt) throw new Error('prompt is required');
      const rows = await call('generateCards', String(input.deckId || ''), input);
      return toolResult(JSON.stringify(rows), rows);
    }
    throw new Error(`Unknown tool: ${name}`);
  }

  return async function handle(request: JsonRpcRequest): Promise<JsonRpcResult | null> {
    const id = request && request.id;
    if (!request || request.jsonrpc !== '2.0' || typeof request.method !== 'string') {
      return jsonRpcError(id, -32600, 'Invalid JSON-RPC request');
    }
    try {
      if (request.method === 'initialize') {
        const params = request.params || {};
        const clientVersion = params.protocolVersion;
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: clientVersion || PROTOCOL_VERSION,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: 'federwerk-appwrite', version: SERVER_VERSION },
          },
        };
      }
      if (request.method === 'notifications/initialized' || request.method === 'ping') {
        return request.id === undefined ? null : { jsonrpc: '2.0', id, result: {} };
      }
      if (request.method === 'tools/list') {
        return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
      }
      if (request.method === 'tools/call') {
        const params = request.params || {};
        return { jsonrpc: '2.0', id, result: await callTool(String(params.name ?? ''), params.arguments) };
      }
      return jsonRpcError(id, -32601, `Method not found: ${request.method}`);
    } catch (error) {
      return jsonRpcError(id, -32000, error instanceof Error ? error.message : 'MCP request failed');
    }
  };
}
