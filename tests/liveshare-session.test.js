'use strict';
// Echte Live-Sitzungen (Browser-Teil von js/liveshare.js) an einem Server-Stub.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = fs.readFileSync(path.join(__dirname, '../js/liveshare.js'), 'utf8');
const CODE = 's0123456789a';

function server(share) {
  const events = [];
  return {
    events,
    push(userId, kind, payload) {
      events.push({ seq: events.length + 1, shareId: CODE, userId, userName: userId, userColor: '', kind,
        payload: typeof payload === 'string' ? payload : JSON.stringify(payload), createdAt: Date.now() });
    },
    api(userId) {
      return {
        shareGet: async () => ({ shareId: CODE, ownerId: 'owner', mode: 'edit', bookId: 'b', pageId: 'p', createdAt: 1, updatedAt: 1, ...share }),
        shareEvents: async (code, after, limit) => ({ items: events.filter(e => e.seq > (after || 0)).slice(0, limit) }),
        shareAppend: async (code, ev) => {
          if (Buffer.byteLength(ev.payload) > 256 * 1024) throw new Error('Ereignis zu gross.');
          this.push(userId, ev.kind, ev.payload);
        },
        subscribe: () => ({ es: { readyState: 1, close() {} } }),
      };
    },
  };
}

async function member(srv, userId, books = []) {
  const els = { liveMsg: { textContent: '' } };
  const warnings = [];
  const ctx = vm.createContext({
    console: { warn: (...args) => warnings.push(args) }, crypto, TextEncoder,
    setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    addEventListener() {}, location: { hash: '' },
    document: { addEventListener() {}, getElementById: id => els[id] || null },
    state: { books },
    FederwerkFiles: { session: async () => ({ id: userId, name: userId }) },
    FederwerkApi: srv.api(userId),
  });
  ctx.window = ctx;
  vm.runInContext(SRC, ctx);
  await ctx.FederwerkLive.join(CODE);
  const page = () => ctx.state.books.find(b => b.id === 'b' || b.id === 'live-' + CODE).pages[0];
  return { ctx, els, warnings, page, poll: () => ctx.FederwerkLive._pollOnce(), live: ctx.FederwerkLive };
}
const settle = () => new Promise(resolve => setImmediate(resolve));
const ownBook = strokes => [{ id: 'b', title: 'Heft', pages: [{ id: 'p', strokes, texts: [] }] }];

test('Polling kommt auch an 200 eigenen und an ungültigen Events in Folge vorbei', async () => {
  const srv = server();
  for (let i = 0; i < 450; i++) srv.push(i % 100 ? 'owner' : '', 'cursor', { nx: 0, ny: 0 });
  srv.push('guest', 'stroke-add', { stroke: { id: 'g', updatedAt: 1, points: [] } });
  const owner = await member(srv, 'owner', ownBook([]));
  for (let i = 0; i < 3; i++) await owner.poll();
  assert.deepEqual(owner.page().strokes.map(s => s.id), ['g']);
});

test('gelöschte Striche und Texte verschwinden bei allen anderen', async () => {
  const srv = server();
  const strokes = [{ id: 's1', updatedAt: 1, points: [] }, { id: 's2', updatedAt: 1, points: [] }];
  const owner = await member(srv, 'owner', ownBook(strokes));
  owner.page().texts.push({ id: 't1', html: 'x', updatedAt: 1 }, { id: 't2', html: 'y', updatedAt: 1 });
  srv.push('guest', 'stroke-del', { ids: ['s1', 'fremd'] });
  srv.push('guest', 'text-del', { ids: ['t2'] });
  await owner.poll();
  assert.deepEqual(owner.page().strokes.map(s => s.id), ['s2']);
  assert.deepEqual(owner.page().texts.map(t => t.id), ['t1']);
});

test('im Lesemodus löscht ein Gast nichts', async () => {
  const srv = server({ mode: 'read' });
  const owner = await member(srv, 'owner', ownBook([{ id: 's1', updatedAt: 1, points: [] }]));
  srv.push('guest', 'stroke-del', { ids: ['s1'] });
  await owner.poll();
  assert.equal(owner.page().strokes.length, 1);
});

const inked = n => Array.from({ length: n }, (_, i) => ({ id: 's' + i, updatedAt: 1,
  points: Array.from({ length: 40 }, (_, k) => ({ x: k + 0.123, y: i + 0.456, p: 0.5 })) }));

test('eine große Seite kommt in Teilen vollständig beim Gast an', async () => {
  const srv = server();
  const owner = await member(srv, 'owner', ownBook(inked(60)));
  const guest = await member(srv, 'guest');
  srv.push('guest', 'sync-request', {});
  await owner.poll(); await settle();
  assert.ok(srv.events.some(e => e.kind === 'sync-chunk'));
  await guest.poll();
  assert.equal(guest.page().strokes.length, 60);
  assert.equal(owner.els.liveMsg.textContent.includes('nicht übertragen'), false);
});

test('eine zu große Seite wird gemeldet statt still verworfen', async () => {
  const srv = server();
  const owner = await member(srv, 'owner', ownBook(inked(400)));
  srv.push('guest', 'sync-request', {});
  await owner.poll(); await settle();
  assert.match(owner.els.liveMsg.textContent, /nicht übertragen.*zu groß/);
  assert.equal(owner.warnings.length, 1);
});
