'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const mcpFunction = require('../mcp/index');

describe('mcp/appwrite-function', () => {
  const origEnv = { ...process.env };

  beforeEach(() => {
    process.env.APPWRITE_API_KEY = 'test-key';
    process.env.APPWRITE_USER_ID = 'user-123';
    process.env.MCP_TOKEN = 'secret-token';
  });

  afterEach(() => {
    process.env = { ...origEnv };
  });

  function createMockRes() {
    return {
      status: null,
      headers: {},
      body: null,
      json(data, status = 200, headers = {}) {
        this.status = status;
        this.headers = headers;
        this.body = data;
        return this;
      },
      text(str, status = 200, headers = {}) {
        this.status = status;
        this.headers = headers;
        this.body = str;
        return this;
      },
      empty() {
        this.status = 204;
        return this;
      },
    };
  }

  it('beantwortet GET mit Service-Info', async () => {
    const res = createMockRes();
    await mcpFunction({
      req: { method: 'GET' },
      res,
      error: () => {},
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.status, 'ok');
    assert.equal(res.body.service, 'federwerk-mcp');
  });

  it('beantwortet OPTIONS mit CORS-Headern', async () => {
    const res = createMockRes();
    await mcpFunction({
      req: { method: 'OPTIONS' },
      res,
      error: () => {},
    });
    assert.equal(res.status, 204);
    assert.ok(res.headers['Access-Control-Allow-Origin']);
  });

  it('lehnt unautorisierte Anfragen bei gesetztem MCP_TOKEN ab', async () => {
    const res = createMockRes();
    await mcpFunction({
      req: {
        method: 'POST',
        headers: { authorization: 'Bearer wrong-token' },
        body: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      },
      res,
      error: () => {},
    });
    assert.equal(res.status, 401);
    assert.equal(res.body.error.code, -32001);
    assert.equal(res.body.error.message, 'Unauthorized');
  });

  it('erfordert APPWRITE_API_KEY oder APPWRITE_SESSION', async () => {
    delete process.env.APPWRITE_API_KEY;
    const res = createMockRes();
    await mcpFunction({
      req: {
        method: 'POST',
        headers: { authorization: 'Bearer secret-token' },
        body: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      },
      res,
      error: () => {},
    });
    assert.equal(res.status, 500);
    assert.equal(res.body.error.code, -32000);
    assert.match(res.body.error.message, /APPWRITE_SESSION/);
  });

  it('akzeptiert Session statt API-Key (Header-Auswahl)', async () => {
    const withKey = await mcpFunction.authHeaders({ projectId: 'p', apiKey: 'k', session: 's' });
    assert.equal(withKey['X-Appwrite-Key'], 'k');
    assert.equal(withKey['X-Appwrite-Session'], undefined);
    const withSession = await mcpFunction.authHeaders({ projectId: 'p', session: 's' });
    assert.equal(withSession['X-Appwrite-Session'], 's');
    assert.equal(withSession['X-Appwrite-Key'], undefined);
  });

  it('meldet sich mit hinterlegten Credentials selbst an', async () => {
    mcpFunction._resetSession();
    const realFetch = global.fetch;
    const calls = [];
    global.fetch = async (url, init = {}) => {
      calls.push({ url: String(url), headers: init.headers || {} });
      if (String(url).includes('/account/sessions/email')) {
        const body = JSON.stringify({ $id: 's1', secret: '', userId: 'u9' });
        return {
          ok: true,
          status: 201,
          headers: { getSetCookie: () => ['a_session_proj=sess-token; HttpOnly'] },
          text: async () => body,
          json: async () => JSON.parse(body),
        };
      }
      return {
        ok: true,
        status: 200,
        headers: {},
        text: async () => JSON.stringify({ $id: 'u9', email: 'a@b.de' }),
        json: async () => ({ $id: 'u9', email: 'a@b.de' }),
      };
    };
    const credFile = path.join(os.tmpdir(), `fw-cred-${process.pid}.json`);
    fs.writeFileSync(credFile, JSON.stringify({ email: 'a@b.de', password: 'geheim' }));
    const prevFile = process.env.MCP_CREDENTIALS_FILE;
    process.env.MCP_CREDENTIALS_FILE = credFile;
    try {
      const cfg = { endpoint: 'https://x/v1', projectId: 'proj', databaseId: 'db' };
      assert.equal(mcpFunction.canLoginFromStore(cfg), true);
      await mcpFunction.ensureSession(cfg);
      const info = mcpFunction.sessionInfo();
      assert.equal(info.authenticated, true);
      assert.equal(info.ownedByMcp, true, 'Session gehört dem MCP');
      assert.equal(info.userId, 'u9');
      assert.equal(await mcpFunction.resolveUserId(cfg), 'u9');
      // Anmeldung nur einmal, nicht bei jedem Request
      const logins = calls.filter((c) => c.url.includes('/account/sessions/email')).length;
      assert.equal(logins, 1);
    } finally {
      global.fetch = realFetch;
      if (prevFile === undefined) delete process.env.MCP_CREDENTIALS_FILE;
      else process.env.MCP_CREDENTIALS_FILE = prevFile;
      try { fs.unlinkSync(credFile); } catch { /* ignore */ }
      mcpFunction._resetSession();
    }
  });

  it('meldet fehlende Credentials klar', async () => {
    const prevFile = process.env.MCP_CREDENTIALS_FILE;
    const prevMail = process.env.APPWRITE_EMAIL;
    const prevPass = process.env.APPWRITE_PASSWORD;
    process.env.MCP_CREDENTIALS_FILE = path.join(os.tmpdir(), `fw-missing-${process.pid}.json`);
    delete process.env.APPWRITE_EMAIL;
    delete process.env.APPWRITE_PASSWORD;
    try {
      const cfg = { endpoint: 'https://x/v1', projectId: 'proj', databaseId: 'db' };
      assert.equal(mcpFunction.canLoginFromStore(cfg), false);
      assert.throws(() => mcpFunction.requireConfig(cfg, {}), /Anmeldedaten erforderlich/);
      await assert.rejects(mcpFunction.ensureSession(cfg), /Keine Anmeldedaten/);
    } finally {
      if (prevFile === undefined) delete process.env.MCP_CREDENTIALS_FILE;
      else process.env.MCP_CREDENTIALS_FILE = prevFile;
      if (prevMail === undefined) delete process.env.APPWRITE_EMAIL; else process.env.APPWRITE_EMAIL = prevMail;
      if (prevPass === undefined) delete process.env.APPWRITE_PASSWORD; else process.env.APPWRITE_PASSWORD = prevPass;
      mcpFunction._resetSession();
    }
  });

  it('löst die User-ID aus der Session auf (einmalig, dann Cache)', async () => {
    mcpFunction._resetSessionCache();
    const realFetch = global.fetch;
    let calls = 0;
    global.fetch = async () => {
      calls++;
      return { ok: true, json: async () => ({ $id: 'user-xyz' }) };
    };
    try {
      const cfg = { endpoint: 'https://x/v1', projectId: 'p', session: 'sess-1' };
      assert.equal(await mcpFunction.resolveUserId(cfg), 'user-xyz');
      assert.equal(await mcpFunction.resolveUserId(cfg), 'user-xyz');
      assert.equal(calls, 1);
      assert.deepEqual(mcpFunction.withUser(cfg, 'user-xyz').userId, 'user-xyz');
    } finally {
      global.fetch = realFetch;
      mcpFunction._resetSessionCache();
    }
  });

  it('meldet abgelaufene Sessions verständlich', async () => {
    mcpFunction._resetSessionCache();
    const realFetch = global.fetch;
    global.fetch = async () => ({ ok: false, status: 401 });
    try {
      await assert.rejects(
        mcpFunction.resolveUserId({ endpoint: 'https://x/v1', projectId: 'p', session: 'alt' }),
        /neu einloggen/,
      );
    } finally {
      global.fetch = realFetch;
      mcpFunction._resetSessionCache();
    }
  });

  it('parst Body im String- oder JSON-Format', () => {
    assert.deepEqual(mcpFunction.parseBody({ bodyJson: { a: 1 } }), { a: 1 });
    assert.deepEqual(mcpFunction.parseBody({ bodyText: '{"b":2}' }), { b: 2 });
    assert.deepEqual(mcpFunction.parseBody({ body: '{"c":3}' }), { c: 3 });
    assert.deepEqual(mcpFunction.parseBody({ body: { d: 4 } }), { d: 4 });
  });

  it('extrahiert Bearer- und X-MCP-Token case-insensitiv', () => {
    assert.equal(mcpFunction.authValue({ authorization: 'Bearer abc' }), 'abc');
    assert.equal(mcpFunction.authValue({ Authorization: 'Bearer def' }), 'def');
    assert.equal(mcpFunction.authValue({ 'x-mcp-token': 'ghi' }), 'ghi');
    assert.equal(mcpFunction.authValue({ 'X-MCP-Token': 'jkl' }), 'jkl');
  });

  describe('Schreiben auf Office-Dokumente', () => {
    const realFetch = global.fetch;
    const office = { kind: 'doc', artcraftBytes: 'QUJD' };
    const content = JSON.stringify({ v: 3, pages: [], office, neu: 1 });
    let store, offloaded;

    beforeEach(() => {
      offloaded = false;
      store = {
        notes: { n1: { $id: 'n1', userId: 'u', title: 'Alt', folderId: null, content, contentFileId: null, createdAt: 'x' } },
        folders: { f1: { $id: 'f1', userId: 'u', name: 'Ordner' } },
      };
      global.fetch = async (url, init = {}) => {
        const { pathname } = new URL(url);
        const reply = (status, data) => ({ ok: status < 400, status, text: async () => JSON.stringify(data) });
        if (pathname.includes('/storage/')) return { ok: offloaded, status: offloaded ? 200 : 503, text: async () => content };
        const [, table, id] = /\/tables\/(\w+)\/rows(?:\/(\w+))?$/.exec(pathname);
        const body = init.body && JSON.parse(init.body);
        if (init.method === 'POST' && store[table][body.rowId]) return reply(409, {});
        if (init.method === 'POST') return reply(201, store[table][body.rowId] = { $id: body.rowId, ...body.data });
        if (init.method === 'PUT') return reply(200, store[table][id] = { $id: id, ...body.data });
        if (id) return store[table][id] ? reply(200, store[table][id]) : reply(404, {});
        return reply(200, { rows: Object.values(store[table]) });
      };
    });
    afterEach(() => { global.fetch = realFetch; });

    async function call(name, args) {
      const handler = mcpFunction.createAppwriteHandler({
        endpoint: 'https://x/v1', projectId: 'p', databaseId: 'db', notesTableId: 'notes', foldersTableId: 'folders', apiKey: 'k', userId: 'u',
      });
      const res = await handler({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
      if (res.error) throw new Error(res.error.message);
      return res.result.structuredContent;
    }

    it('Umbenennen und Verschieben lassen den Inhalt unberührt', async () => {
      await call('update_document', { id: 'n1', title: 'Neu' });
      await call('move_document', { id: 'n1', folderId: 'f1' });
      assert.equal(store.notes.n1.title, 'Neu');
      assert.equal(store.notes.n1.folderId, 'f1');
      assert.equal(store.notes.n1.content, content);
    });

    it('Duplizieren und Anhängen behalten Office- und unbekannte Felder', async () => {
      const copy = await call('duplicate_document', { id: 'n1' });
      assert.deepEqual(JSON.parse(store.notes[copy.id].content), JSON.parse(content));
      await call('update_document', { id: 'n1', content: 'Zusatz', append: true });
      const saved = JSON.parse(store.notes.n1.content);
      assert.deepEqual(saved.office, office);
      assert.equal(saved.neu, 1);
      assert.equal(saved.pages.length, 1);
    });

    it('schreibt nichts Leeres, wenn der ausgelagerte Inhalt nicht ladbar ist', async () => {
      Object.assign(store.notes.n1, { content: '', contentFileId: 'fw1' });
      await call('update_document', { id: 'n1', title: 'Neu' });
      assert.equal(store.notes.n1.contentFileId, 'fw1');
      await assert.rejects(call('update_document', { id: 'n1', content: 'x', append: true }), /nicht geladen/);
      await assert.rejects(call('duplicate_document', { id: 'n1' }), /nicht geladen/);
      assert.equal(store.notes.n1.contentFileId, 'fw1');
      offloaded = true;
      const copy = await call('duplicate_document', { id: 'n1' });
      assert.deepEqual(JSON.parse(store.notes[copy.id].content).office, office);
    });
  });

  it('enthält unveränderte Kopien der mcpserver-Quellen', () => {
    const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    for (const [source, copy] of [['index.js', 'mcpserver.js'], ['content.js', 'content.js'], ['llm.js', 'llm.js']]) {
      assert.equal(read('mcp/' + copy), read('mcpserver/' + source), copy + ' veraltet: npm run build:mcp');
    }
  });
});
