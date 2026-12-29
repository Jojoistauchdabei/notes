'use strict';
/* Federwerk MCP-Serverkern (JSON-RPC 2.0, ohne Dependencies).
 *
 * Stateless Protokoll-Engine: Alle Fachoperationen kommen als injizierte
 * Handler herein, damit derselbe Kern an drei Stellen laeuft:
 *  1) Appwrite Function (mcp/index.js, mit APPWRITE_API_KEY),
 *  2) lokaler stdio/HTTP-Server (mcpserver/cli.js, Demo- oder Appwrite-Backend),
 *  3) Node-Tests (Mocks).
 */

const PROTOCOL_VERSION = '2024-11-05';
const SERVER_VERSION = '1.1.0';

function jsonRpcError(id, code, message) {
  return { jsonrpc: '2.0', id: id == null ? null : id, error: { code, message } };
}

function toolResult(text, structuredContent) {
  return {
    content: [{ type: 'text', text }],
    ...(structuredContent === undefined ? {} : { structuredContent }),
  };
}

const LIMIT = { type: 'integer', minimum: 1, maximum: 100, description: 'Max results (1-100)' };
const CARD_ITEMS = {
  type: 'object',
  properties: { front: { type: 'string' }, back: { type: 'string' } },
  required: ['front', 'back'],
};

function createMcpHandler(deps) {
  const d = deps || {};
  const need = (name) => {
    const fn = d[name];
    if (typeof fn !== 'function') throw new Error(`Tool nicht verfugbar (Backend ohne ${name})`);
    return fn;
  };

  const tools = [
    {
      name: 'session_info',
      description: 'Show the current Appwrite login: signed in as (email, userId), whether the session belongs to this MCP (ownedByMcp) and when it expires. Never returns passwords.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'login',
      description: 'Sign in with the configured Appwrite credentials (E-Mail/Passwort from env or the credential store) and create a session. Use after a session error or to switch users.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'logout',
      description: 'Sign out: ends the session this MCP created. Refuses to delete sessions it does not own (e.g. a browser session passed in as APPWRITE_SESSION) so the app stays logged in.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'list_documents',
      description: 'List Federwerk documents for the authenticated user. Optional kind filter (notebook|flashcards).',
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
      description: 'Get one Federwerk document by its Appwrite row ID (with markdown content; decks include cards).',
      inputSchema: {
        type: 'object',
        properties: { id: { type: 'string', minLength: 1, description: 'Document ID' } },
        required: ['id'],
      },
    },
    {
      name: 'list_folders',
      description: 'List the complete Federwerk folder tree for the authenticated user.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'search_documents',
      description: 'Search Federwerk document titles and contents (substring; for query language use advanced_search).',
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
      description: 'Query-language search (SPEC-07 light): OR (uppercase), -negation, "phrases", file:/path:/tag:/task:/task-todo:/task-done:. Scores title 10 > tag 5 > task 3 > text 1.',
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
      description: 'Create a flashcard deck (SM-2) like via "Neues Deck", optionally with first cards [{front, back}].',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', maxLength: 200 },
          folderId: { type: 'string' },
          cards: { type: 'array', maxItems: 100, items: CARD_ITEMS },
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
          cards: { type: 'array', minItems: 1, maxItems: 100, items: CARD_ITEMS },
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
          grade: { type: 'string', enum: ['again', 'hard', 'good', 'easy'], description: 'again=Nochmal, hard=Hart, good=Gut, easy=Leicht' },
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
      description: 'Tutor-Chat via LLM (DeepSeek). modes: explain (Schritt-fuer-Schritt), socratic (fragend), solve (Hilfe bei Aufgabe), quiz (Selbsttest).',
      inputSchema: {
        type: 'object',
        properties: {
          prompt: { type: 'string', minLength: 1, description: 'Frage/Problem des Schuelers.' },
          deckId: { type: 'string', description: 'Optionale Deck-ID als Lernkontext.' },
          mode: { type: 'string', enum: ['explain', 'socratic', 'solve', 'quiz'], description: 'Tutor-Modus. Default explain.' },
        },
        required: ['prompt'],
      },
    },
    {
      name: 'generate_cards',
      description: 'LLM generiert Karteikarten (front/back) aus Prompt, Notiz oder Deck-Inhalt.',
      inputSchema: {
        type: 'object',
        properties: {
          prompt: { type: 'string', minLength: 1, description: 'Thema/Frage fuer die Karten.' },
          deckId: { type: 'string', description: 'Ziel-Deck (Karten werden hinzugefuegt); ohne Deck wird neu erstellt.' },
          sourceDeckId: { type: 'string', description: 'Quell-Deck (Lernkontext).' },
          count: { type: 'integer', minimum: 1, maximum: 100, description: 'Anzahl Karten. Default 10.' },
        },
        required: ['prompt'],
      },
    },
  ];

  // Nur anbieten, wenn das Backend rendern kann: ein Tool, das immer
  // fehlschlaegt, kostet das Modell bloss Versuche.
  if (typeof d.viewPages === 'function') {
    tools.splice(tools.findIndex((t) => t.name === 'get_document') + 1, 0, {
      name: 'view_pages',
      description: 'Look at document pages (handwriting, scans, PDF pages, drawings) as ONE compressed contact-sheet image. Always request a page range in one call, never page by page: the token cost is about the same for 1 or 40 pages. At most 40 pages per call; longer ranges are cut and nextFromPage tells where to continue. Tiles shrink as the range grows: 40 pages give an overview (headings, layout), up to about 12 pages are readable including small print. So survey first, then call again with a narrower range to read details.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', minLength: 1, description: 'Document ID' },
          fromPage: { type: 'integer', minimum: 1, description: 'First page (1-based)' },
          toPage: { type: 'integer', minimum: 1, description: 'Last page (inclusive); may exceed the document length' },
        },
        required: ['id', 'fromPage', 'toPage'],
      },
    });
  }

  // Tool -> [Handler, Argumente vor dem vollständigen input].
  const text = (key) => (input) => String(input[key]);
  const raw = (key) => (input) => input[key];
  const optional = (key) => (input) => String(input[key] || '');
  const routes = {
    session_info: ['sessionInfo'],
    login: ['login'],
    logout: ['logout'],
    list_documents: ['listDocuments', raw('limit'), raw('folderId')],
    get_document: ['getDocument', text('id')],
    view_pages: ['viewPages', text('id'), (input) => Number(input.fromPage), (input) => Number(input.toPage)],
    list_folders: ['listFolders'],
    search_documents: ['searchDocuments', text('query'), raw('limit')],
    advanced_search: ['advancedSearch', text('query'), raw('limit')],
    get_graph: ['getGraph', (input) => (input.id ? String(input.id) : null), raw('depth')],
    create_document: ['createDocument'],
    update_document: ['updateDocument', text('id')],
    delete_document: ['deleteDocument', text('id')],
    duplicate_document: ['duplicateDocument', text('id')],
    move_document: ['moveDocument', text('id'), raw('folderId')],
    create_folder: ['createFolder'],
    rename_folder: ['renameFolder', text('id'), text('name')],
    delete_folder: ['deleteFolder', text('id')],
    create_deck: ['createDeck'],
    list_cards: ['listCards', text('deckId'), raw('filter'), raw('limit')],
    add_cards: ['addCards', text('deckId'), raw('cards')],
    update_card: ['updateCard', text('deckId'), text('cardId')],
    delete_card: ['deleteCard', text('deckId'), text('cardId')],
    review_card: ['reviewCard', text('deckId'), text('cardId'), text('grade')],
    deck_stats: ['deckStats', text('deckId')],
    ask_tutor: ['askTutor', optional('deckId')],
    generate_cards: ['generateCards', optional('deckId')],
  };

  async function callTool(name, args) {
    const input = args && typeof args === 'object' ? args : {};
    const tool = tools.find((t) => t.name === name);
    if (!tool) throw new Error(`Unknown tool: ${name}`);
    for (const key of tool.inputSchema.required || []) {
      if (!input[key]) throw new Error(`${key} is required`);
    }
    if (name === 'view_pages') {
      const from = Number(input.fromPage), to = Number(input.toPage);
      if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from) {
        throw new Error('fromPage and toPage must be whole numbers (1-based, fromPage <= toPage)');
      }
    }
    const [dep, ...params] = routes[name];
    const result = await need(dep)(...params.map((pick) => pick(input)), input);
    if (name === 'view_pages') {
      // Bilddaten nur als Bild-Inhalt: als Text wuerden sie Tokens verbrennen.
      const { image, ...info } = result;
      const reply = toolResult(JSON.stringify(info), info);
      reply.content.push({ type: 'image', data: image.data, mimeType: image.mimeType });
      return reply;
    }
    return toolResult(JSON.stringify(result), result);
  }

  return async function handle(request) {
    const id = request && request.id;
    if (!request || request.jsonrpc !== '2.0' || typeof request.method !== 'string') {
      return jsonRpcError(id, -32600, 'Invalid JSON-RPC request');
    }
    try {
      if (request.method === 'initialize') {
        const clientVersion = request.params && request.params.protocolVersion;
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
        return { jsonrpc: '2.0', id, result: { tools } };
      }
      if (request.method === 'tools/call') {
        const params = request.params || {};
        return { jsonrpc: '2.0', id, result: await callTool(params.name, params.arguments) };
      }
      return jsonRpcError(id, -32601, `Method not found: ${request.method}`);
    } catch (error) {
      return jsonRpcError(id, -32000, error && error.message ? error.message : 'MCP request failed');
    }
  };
}

function runStdio(handler) {
  const readline = require('node:readline');
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: false,
  });

  rl.on('line', async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const req = JSON.parse(trimmed);
      const res = await handler(req);
      if (res !== null && res !== undefined) {
        process.stdout.write(JSON.stringify(res) + '\n');
      }
    } catch (err) {
      process.stdout.write(JSON.stringify(jsonRpcError(null, -32700, 'Parse error: ' + (err && err.message))) + '\n');
    }
  });

  process.stderr.write('Federwerk MCP Server running on stdio\n');
}

module.exports = { createMcpHandler, PROTOCOL_VERSION, SERVER_VERSION, runStdio };
