'use strict';
const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function makeClassList() {
  const s = new Set();
  return {
    add: (c) => s.add(c),
    remove: (c) => s.delete(c),
    contains: (c) => s.has(c),
    toggle: (c, f) => {
      if (f === undefined) {
        if (s.has(c)) s.delete(c);
        else s.add(c);
      } else if (f) s.add(c);
      else s.delete(c);
    },
    _set: s,
  };
}

function makeCtx2d() {
  return {
    clearRect() {}, save() {}, restore() {}, setTransform() {}, scale() {},
    beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, fill() {},
    arc() {}, fillRect() {}, drawImage() {}, fillText() {}, closePath() {},
    setLineDash() {},
  };
}

function makeEl() {
  return {
    classList: makeClassList(),
    style: {},
    dataset: {},
    value: '',
    textContent: '',
    innerHTML: '',
    getBoundingClientRect: () => ({ width: 200, height: 200, left: 0, top: 0 }),
    getContext: () => makeCtx2d(),
    addEventListener: () => {},
    removeEventListener: () => {},
    appendChild: () => {},
    querySelectorAll: () => [],
    focus: () => {},
  };
}

function loadApp() {
  const src = fs.readFileSync(path.join(__dirname, '..', 'js', 'app.js'), 'utf8');
  const cut = src.indexOf("window.addEventListener('resize'");
  const code = cut === -1 ? src : src.slice(0, cut);
  const listeners = {};
  const els = {};
  const windowStub = {
    devicePixelRatio: 1,
    innerWidth: 1200,
    addEventListener: (t, fn) => {
      (listeners[t] = listeners[t] || []).push(fn);
    },
    removeEventListener: (t, fn) => {
      if (!listeners[t]) return;
      listeners[t] = listeners[t].filter((f) => f !== fn);
    },
    _listeners: listeners,
  };
  const documentStub = {
    getElementById: (id) => (els[id] = els[id] || makeEl()),
    querySelectorAll: () => [],
    createElement: () => makeEl(),
    addEventListener: () => {},
    activeElement: null,
  };
  const store = {};
  const sandbox = {
    console,
    JSON, Math, Date, Object, Array, String, Number, Boolean, RegExp, Error,
    setTimeout, clearTimeout,
    document: documentStub,
    window: windowStub,
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    navigator: {},
    alert: () => {},
    FederwerkDialog: { confirm: async () => true },
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    _windowStub: windowStub,
    FederwerkInk: require('../js/inkdraw.js'),
    FederwerkPaper: require('../js/paper-templates.js'),
    FederwerkFlashcards: require('../js/flashcards.js'),
    PagesImport: require('../js/pages-import.js'),
    GrimoireErase: require('../js/erase.js'),
    GrimoirePencil: require('../js/pencil.js'),
    GrimoireLaser: require('../js/laser.js'),
    GrimoireSplit: require('../js/split.js'),
    GrimoireFolders: require('../js/folders.js'),
    GrimoireInkIndex: require('../js/ink-index.js'),
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  const api = `;globalThis.__T = {
    get state() { return state; }, set state(v) { state = v; },
    get split() { return split; },
    get undoStack() { return undoStack; }, set undoStack(v) { undoStack = v; },
    get redoStack() { return redoStack; }, set redoStack(v) { redoStack = v; },
    get tool() { return tool; }, set tool(v) { tool = v; },
    get selectedBox() { return selectedBox; }, set selectedBox(v) { selectedBox = v; },
    get selectedImg() { return selectedImg; }, set selectedImg(v) { selectedImg = v; },
  };`;
  vm.runInContext(code + api, sandbox, { filename: 'app.js' });
  for (const k of ['state', 'split', 'undoStack', 'redoStack', 'tool', 'selectedBox', 'selectedImg']) {
    Object.defineProperty(sandbox, k, {
      configurable: true,
      get: () => sandbox.__T[k],
      set: (v) => { sandbox.__T[k] = v; },
    });
  }
  sandbox.renderAll = () => {};
  sandbox.persistSoon = () => {};
  sandbox.touchBook = () => {};
  sandbox.renderTextLayer = () => { sandbox._renderTextCalls = (sandbox._renderTextCalls || 0) + 1; };
  sandbox.renderImgLayer = () => { sandbox._renderImgCalls = (sandbox._renderImgCalls || 0) + 1; };
  sandbox._renderTextCalls = 0;
  sandbox._renderImgCalls = 0;
  return sandbox;
}

function T(ctx) { return ctx.__T; }

function freshBook(ctx, pages) {
  const t = T(ctx);
  const b = ctx.newBook('T');
  b.pages = pages.map((p, i) => ({
    id: 'p' + (i + 1),
    strokes: p.strokes || [],
    texts: p.texts || [],
    images: p.images || [],
    bg: p.bg || null,
  }));
  t.state.books = [b];
  t.state.openBookId = b.id;
  t.state.openPageId = b.pages[0].id;
  t.split.panes = [{ bookId: b.id, pageId: b.pages[0].id }, { bookId: null, pageId: null }];
  t.split.active = 0;
  t.split.enabled = false;
  t.undoStack.length = 0;
  t.redoStack.length = 0;
  t.selectedBox = null;
  t.selectedImg = null;
  return b;
}

function openPage(ctx, pid) {
  const t = T(ctx);
  t.split.panes[0].pageId = pid;
  t.state.openPageId = pid;
  t.undoStack.length = 0;
  t.redoStack.length = 0;
}

function pageIds(ctx) {
  const b = ctx.openBook();
  return b.pages.map((p) => p.id);
}

describe('app/history seitenoperationen', () => {
  let ctx;
  beforeEach(() => { ctx = loadApp(); });

  it('addPage: undo entfernt neue Seite, redo stellt dieselbe id wieder her', () => {
    freshBook(ctx, [{ strokes: [{ id: 's1' }] }]);
    const before = pageIds(ctx);
    ctx.addPage();
    const afterAdd = pageIds(ctx);
    assert.equal(afterAdd.length, 2);
    const newId = ctx.split.panes[0].pageId;
    assert.ok(afterAdd.includes(newId));
    assert.notEqual(newId, before[0]);
    ctx.undo();
    assert.deepEqual(pageIds(ctx), before);
    assert.equal(ctx.split.panes[0].pageId, before[0]);
    assert.deepEqual(ctx.openBook().pages[0].strokes, [{ id: 's1' }]);
    ctx.redo();
    assert.deepEqual(pageIds(ctx), afterAdd);
    assert.equal(ctx.split.panes[0].pageId, newId);
  });

  it('deletePage: undo stellt Inhalt und Auswahl wieder her, redo löscht erneut', async () => {
    const b = freshBook(ctx, [
      { strokes: [{ id: 'a' }] },
      { texts: [{ id: 't', html: 'B' }], bg: 'blob:x' },
      {},
    ]);
    const victim = JSON.parse(JSON.stringify(b.pages[1]));
    openPage(ctx, 'p2');
    await ctx.deletePage();
    assert.deepEqual(pageIds(ctx), ['p1', 'p3']);
    assert.equal(ctx.split.panes[0].pageId, 'p1');
    ctx.undo();
    assert.deepEqual(pageIds(ctx), ['p1', 'p2', 'p3']);
    assert.equal(ctx.split.panes[0].pageId, 'p2');
    assert.deepEqual(ctx.openBook().pages[1], victim);
    ctx.redo();
    assert.deepEqual(pageIds(ctx), ['p1', 'p3']);
    assert.equal(ctx.split.panes[0].pageId, 'p1');
  });

  it('duplicatePage: undo/redo erhält übrige Seiten und Kopie-id', () => {
    freshBook(ctx, [{ strokes: [{ id: 'a' }] }, { texts: [{ id: 't' }] }]);
    openPage(ctx, 'p2');
    ctx.duplicatePage();
    let ids = pageIds(ctx);
    assert.equal(ids.length, 3);
    const copyId = ctx.split.panes[0].pageId;
    assert.notEqual(copyId, 'p2');
    const copy = JSON.parse(JSON.stringify(ctx.openBook().pages[2]));
    ctx.undo();
    assert.deepEqual(pageIds(ctx), ['p1', 'p2']);
    assert.equal(ctx.split.panes[0].pageId, 'p2');
    ctx.redo();
    ids = pageIds(ctx);
    assert.equal(ids.length, 3);
    assert.equal(ctx.split.panes[0].pageId, copyId);
    assert.deepEqual(ctx.openBook().pages[2], copy);
  });

  it('verschachtelt: Zeichnung + addPage undo in der richtigen Reihenfolge', () => {
    freshBook(ctx, [{}]);
    ctx.snapshot();
    ctx.openBook().pages[0].strokes.push({ id: 's1' });
    ctx.addPage();
    assert.equal(pageIds(ctx).length, 2);
    ctx.undo();
    assert.deepEqual(pageIds(ctx), ['p1']);
    assert.deepEqual(ctx.openBook().pages[0].strokes, [{ id: 's1' }]);
    ctx.undo();
    assert.deepEqual(ctx.openBook().pages[0].strokes, []);
    ctx.redo();
    assert.deepEqual(ctx.openBook().pages[0].strokes, [{ id: 's1' }]);
    ctx.redo();
    assert.equal(pageIds(ctx).length, 2);
    assert.deepEqual(ctx.openBook().pages[0].strokes, [{ id: 's1' }]);
  });

  it('bg überlebt undo/redo der Seite', () => {
    freshBook(ctx, [{ bg: 'blob:alt' }]);
    ctx.snapshot();
    ctx.openBook().pages[0].bg = 'blob:neu';
    ctx.undo();
    assert.equal(ctx.openBook().pages[0].bg, 'blob:alt');
    ctx.redo();
    assert.equal(ctx.openBook().pages[0].bg, 'blob:neu');
  });
});

describe('app/history über mehrere Seiten', () => {
  const plain = v => JSON.parse(JSON.stringify(v));
  function setup(splitView) {
    const ctx = loadApp(), t = T(ctx), b = freshBook(ctx, [{}, {}, {}]);
    if (splitView) {
      ctx.syncPaneChrome = ctx.applySplitLayout = ctx.syncToolbar = () => {};
      t.split.enabled = true;
      t.split.panes[1] = { bookId: b.id, pageId: 'p3' };
    }
    const draw = (pageId, id) => {
      ctx.setActivePageId(pageId);
      ctx.snapshot();
      b.pages.find(p => p.id === pageId).strokes.push({ id });
    };
    return { ctx, t, b, draw, ids: () => b.pages.map(p => p.strokes.map(s => s.id).join('')).join('|') };
  }

  it('Undo und Redo treffen jede Seite, egal welche gerade offen ist', () => {
    const { ctx, t, b, draw, ids } = setup();
    const states = [plain(b.pages)], drawn = ['p1', 'p2', 'p1', 'p3'];
    drawn.forEach((id, i) => { draw(id, String(i)); states.push(plain(b.pages)); });
    for (let round = 0; round < 3; round++) {
      for (let i = drawn.length; i > 0; i--) {
        ctx.setActivePageId('p' + (i % 3 + 1));
        ctx.undo();
        assert.deepEqual(plain(b.pages), states[i - 1]);
        assert.equal(t.split.panes[0].pageId, drawn[i - 1], 'die betroffene Seite wird gezeigt');
      }
      for (let i = 0; i < drawn.length; i++) {
        ctx.setActivePageId('p' + (i % 3 + 1));
        ctx.redo();
        assert.deepEqual(plain(b.pages), states[i + 1]);
        assert.equal(t.split.panes[0].pageId, drawn[i]);
      }
    }
    assert.equal(ids(), '02|1|3');
  });

  it('Seitenaktionen dazwischen bleiben in der Reihenfolge', () => {
    const { ctx, b, draw } = setup();
    const states = [plain(b.pages)], step = run => { run(); states.push(plain(b.pages)); };
    step(() => draw('p1', 'a'));
    step(() => ctx.addPage());
    step(() => draw('p3', 'b'));
    step(() => draw('p1', 'c'));
    for (const want of states.slice(0, -1).reverse()) { ctx.undo(); assert.deepEqual(plain(b.pages), want); }
    for (const want of states.slice(1)) { ctx.redo(); assert.deepEqual(plain(b.pages), want); }
  });

  it('Split: jeder Bereich nimmt nur seine Striche zurück und stellt sie wieder her', () => {
    const { ctx, draw, ids } = setup(true);
    draw('p1', 'a'); draw('p2', 'b');
    ctx.setActivePane(1, true);
    draw('p3', 'x');
    ctx.setActivePane(0, true);
    ctx.undo(); ctx.undo();
    assert.equal(ids(), '||x');
    ctx.redo(); ctx.redo();
    assert.equal(ids(), 'a|b|x');
    ctx.setActivePane(1, true);
    ctx.undo();
    assert.equal(ids(), 'a|b|');
    ctx.redo();
    assert.equal(ids(), 'a|b|x');
  });

  it('Split: Undo für eine entfernte Seite überschreibt später keine andere', () => {
    const { ctx, b, draw, ids } = setup(true);
    ctx.setActivePane(1, true);
    draw('p3', 'x');
    b.pages.pop(); // links gelöscht
    ctx.setActivePageId('p1');
    ctx.undo();
    ctx.setActivePane(0, true);
    draw('p1', 'neu');
    ctx.setActivePane(1, true);
    ctx.redo();
    assert.equal(ids(), 'neu|');
  });
});

describe('app/drag element bleibt angehängt', () => {
  let ctx;
  beforeEach(() => { ctx = loadApp(); });

  function pointerDown(el, obj, kind, tool, x, y) {
    ctx.tool = tool;
    ctx._renderTextCalls = 0;
    ctx._renderImgCalls = 0;
    ctx.makeDraggable(el, obj, kind);
    const ev = {
      preventDefault: () => {},
      stopPropagation: () => {},
      target: { classList: { contains: () => false } },
      currentTarget: el,
      clientX: x,
      clientY: y,
    };
    el.onpointerdown(ev);
    return ev;
  }

  function lastListener(type) {
    const l = ctx._windowStub._listeners[type] || [];
    return l[l.length - 1];
  }

  it('text-drag: kein Layer-Neuaufbau, exklusive Auswahl, sichtbare Bewegung', () => {
    freshBook(ctx, [{}]);
    const el = makeEl();
    const obj = { id: 't1', x: 0.2, y: 0.3 };
    pointerDown(el, obj, 'text', 'move', 50, 60);
    assert.equal(ctx._renderTextCalls, 0);
    assert.equal(ctx._renderImgCalls, 0);
    assert.equal(ctx.selectedBox, 't1');
    assert.equal(ctx.selectedImg, null);
    assert.equal(el.classList.contains('selected'), true);
    lastListener('pointermove')({ clientX: 70, clientY: 80 });
    assert.ok(Math.abs(obj.x - 0.3) < 1e-9);
    assert.ok(Math.abs(obj.y - 0.4) < 1e-9);
    assert.equal(el.style.left, obj.x * 100 + '%');
    assert.equal(el.style.top, obj.y * 100 + '%');
    lastListener('pointerup')();
    assert.deepEqual(ctx._windowStub._listeners['pointermove'] || [], []);
  });

  it('img-drag: pointercancel räumt auf, bild bleibt gewählt', () => {
    freshBook(ctx, [{}]);
    const el = makeEl();
    const obj = { id: 'i1', x: 0.1, y: 0.1 };
    pointerDown(el, obj, 'img', 'move', 10, 10);
    assert.equal(ctx.selectedImg, 'i1');
    assert.equal(ctx.selectedBox, null);
    lastListener('pointermove')({ clientX: 30, clientY: 10 });
    assert.ok(obj.x > 0.1);
    lastListener('pointercancel')();
    assert.deepEqual(ctx._windowStub._listeners['pointermove'] || [], []);
    assert.deepEqual(ctx._windowStub._listeners['pointerup'] || [], []);
  });

  it('startResize registriert pointercancel und skaliert', () => {
    freshBook(ctx, [{}]);
    const im = { id: 'i1', w: 0.5 };
    ctx.startResize({ clientX: 10 }, im);
    const types = Object.keys(ctx._windowStub._listeners);
    assert.ok(types.includes('pointercancel'));
    lastListener('pointermove')({ clientX: 30 });
    assert.ok(im.w > 0.5);
    assert.ok(ctx._renderImgCalls > 0);
    lastListener('pointercancel')();
    assert.deepEqual(ctx._windowStub._listeners['pointermove'] || [], []);
  });
});

describe('app/history: dasselbe Buch in beiden Bereichen', () => {
  const plain = v => JSON.parse(JSON.stringify(v));
  const actions = {
    addPage: ctx => ctx.addPage(),
    duplicatePage: ctx => ctx.duplicatePage(),
    duplicatePageAsTemplate: ctx => ctx.duplicatePageAsTemplate(),
    deletePage: ctx => ctx.deletePage(),
    setPageSize: ctx => ctx.setPageSize('square'),
    setPaper: ctx => ctx.setPaper('blank-square'),
    importPagesFromBook: ctx => {
      const src = ctx.newBook('Quelle');
      src.pages[0].strokes.push({ id: 'import', points: [] });
      T(ctx).state.books.push(src);
      assert.equal(ctx.importPagesFromBook(src.id, '').length, 1);
    },
  };
  function setup() {
    const ctx = loadApp(), t = T(ctx);
    const b = freshBook(ctx, [1, 2, 3].map(n => ({ strokes: [{ id: 's' + n, points: [{ x: 10, y: 10, p: 1 }] }] })));
    ctx.syncPaneChrome = ctx.applySplitLayout = ctx.syncToolbar = () => {};
    t.split.enabled = true;
    t.split.panes[1] = { bookId: b.id, pageId: 'p3' };
    const draw = (id, pageId) => {
      ctx.setActivePageId(pageId);
      ctx.snapshot();
      ctx.openBook().pages.find(p => p.id === pageId).strokes.push({ id, points: [] });
    };
    return { ctx, t, b, draw, strokes: () => b.pages.flatMap(p => p.strokes.map(s => s.id)) };
  }

  for (const [name, run] of Object.entries(actions)) {
    it(name + ': Undo und Redo stellen ohne fremde Änderung den exakten Stand her', async () => {
      const { ctx, t, b } = setup();
      ctx.setActivePageId('p2');
      const before = plain(b.pages);
      await run(ctx);
      const after = plain(b.pages), page = t.split.panes[0].pageId;
      assert.notDeepEqual(after, before);
      for (let i = 0; i < 2; i++) {
        ctx.undo();
        assert.deepEqual(plain(b.pages), before);
        assert.equal(t.split.panes[0].pageId, 'p2');
        ctx.redo();
        assert.deepEqual(plain(b.pages), after);
        assert.equal(t.split.panes[0].pageId, page);
      }
    });
    it(name + ': Undo und Redo behalten Strich und neue Seite aus dem anderen Bereich', async () => {
      const { ctx, t, b, draw, strokes } = setup();
      ctx.setActivePageId('p2');
      await run(ctx);
      ctx.setActivePane(1, true);
      draw('rechts', 'p3');
      ctx.addPage();
      const added = t.split.panes[1].pageId;
      draw('rechts-neu', added);
      ctx.setActivePane(0, true);
      for (const step of [ctx.undo, ctx.redo, ctx.undo]) {
        step();
        assert.ok(strokes().includes('rechts'));
        assert.ok(strokes().includes('rechts-neu'));
      }
      assert.ok(['s1', 's2', 's3'].every(id => strokes().includes(id)));
      assert.equal(b.pages.length, 4);
      ctx.setActivePane(1, true);
      ctx.undo(); ctx.undo(); ctx.undo();
      assert.deepEqual(strokes(), ['s1', 's2', 's3']);
      assert.deepEqual(pageIds(ctx), ['p1', 'p2', 'p3']);
    });
  }

  it('addPage: eine rechts beschriebene neue Seite bleibt, eine wieder leere geht', () => {
    const { ctx, t, b, draw, strokes } = setup();
    ctx.addPage();
    const added = t.split.panes[0].pageId;
    ctx.setActivePane(1, true);
    draw('rechts', added);
    ctx.setActivePane(0, true);
    ctx.undo();
    assert.ok(strokes().includes('rechts'));
    ctx.redo();
    assert.equal(b.pages.filter(p => p.id === added).length, 1);
    ctx.setActivePane(1, true);
    ctx.undo();
    ctx.setActivePane(0, true);
    ctx.undo();
    assert.deepEqual(pageIds(ctx), ['p1', 'p2', 'p3']);
  });

  it('addPage: Undo lässt nie ein Buch ohne Seiten zurück', async () => {
    const { ctx, b } = setup();
    ctx.addPage();
    b.pages.splice(0, b.pages.length, b.pages.find(p => !/^p\d$/.test(p.id)));
    ctx.undo();
    assert.equal(b.pages.length, 1);
  });
});

describe('app/history: beide Bereiche auf derselben Seite', () => {
  const plain = v => JSON.parse(JSON.stringify(v));
  const line = (id, y = 10) => ({ id, tool: 'pen', size: 2, points: [10, 20, 30, 40, 50].map(x => ({ x, y, p: 1 })) });
  function setup(content = {}) {
    const ctx = loadApp(), t = T(ctx), b = freshBook(ctx, [content]), page = b.pages[0];
    ctx.syncPaneChrome = ctx.applySplitLayout = ctx.syncToolbar = () => {};
    ctx.renderCanvas = ctx.redrawPageThumb = () => {};
    ctx.toasts = [];
    ctx._windowStub.FederwerkUX = { toast: m => ctx.toasts.push(m) };
    t.split.enabled = true;
    t.split.panes[1] = { bookId: b.id, pageId: page.id };
    const edit = (pane, change) => { ctx.setActivePane(pane, true); ctx.snapshot(); change(page); ctx.sealStep(); };
    return { ctx, t, b, page, edit,
      draw: (pane, id, y) => edit(pane, p => p.strokes.push(line(id, y))),
      undo: pane => { ctx.setActivePane(pane, true); ctx.undo(); },
      redo: pane => { ctx.setActivePane(pane, true); ctx.redo(); },
      ids: (list = 'strokes') => page[list].map(s => s.id).join('') };
  }
  const drag = (ctx, obj, kind, dx) => {
    const el = makeEl();
    ctx.tool = 'move';
    ctx.makeDraggable(el, obj, kind);
    el.onpointerdown({ preventDefault() {}, stopPropagation() {}, target: {}, clientX: 0, clientY: 0 });
    for (const type of ['pointermove', 'pointerup']) ctx._windowStub._listeners[type].at(-1)({ clientX: dx, clientY: 0 });
  };

  it('Striche: Undo und Redo verschränkt, Reihenfolge bleibt', () => {
    const { draw, undo, redo, ids } = setup();
    draw(0, 'a'); draw(1, 'x'); draw(0, 'b'); draw(1, 'y');
    undo(0); assert.equal(ids(), 'axy');
    undo(0); assert.equal(ids(), 'xy');
    undo(1); assert.equal(ids(), 'x');
    redo(0); redo(0); assert.equal(ids(), 'axb');
    redo(1); assert.equal(ids(), 'axby');
  });

  it('neuer Strich nach Undo lässt den Verlauf des anderen Bereichs unberührt', () => {
    const { draw, undo, redo, ids } = setup();
    draw(0, 'a'); draw(1, 'x'); undo(0); draw(0, 'b'); redo(0);
    assert.equal(ids(), 'xb');
    undo(1); assert.equal(ids(), 'b');
    redo(1); assert.deepEqual([...ids()].sort().join(''), 'bx');
  });

  it('Präzisionsradierer: Undo fügt den Strich an seiner Stelle zusammen', () => {
    const { ctx, page, draw, undo, redo, ids } = setup({ strokes: [line('a', 10), line('b', 60), line('c', 110)] });
    const before = plain(page.strokes);
    vm.runInContext("eraserMode = 'precision'", ctx);
    ctx.eraseAt({ x: 30, y: 60 }); ctx.sealStep();
    assert.equal(ids(), 'abbc');
    const erased = plain(page.strokes);
    draw(1, 'x', 200);
    undo(0);
    assert.deepEqual(plain(page.strokes.slice(0, 3)), before);
    assert.equal(ids(), 'abcx');
    redo(0);
    assert.deepEqual(plain(page.strokes.slice(0, 4)), erased);
  });

  it('Radierer ohne Treffer kostet weder Undo noch Redo', () => {
    const { ctx, t, draw, undo } = setup();
    draw(0, 'a'); undo(0);
    ctx.eraseAt({ x: 900, y: 900 });
    ctx.snapshot(); ctx.sealStep();
    assert.equal(t.undoStack.length, 0);
    assert.equal(t.redoStack.length, 1);
  });

  it('vom anderen Bereich radierter Strich kehrt durch Undo und Redo nicht zurück', () => {
    const { page, edit, draw, undo, redo, ids } = setup();
    draw(0, 'a'); draw(0, 'b');
    edit(1, p => { p.strokes = p.strokes.filter(s => s.id !== 'b'); });
    undo(0); redo(0);
    assert.equal(ids(), 'a');
    undo(1);
    assert.equal(ids(), 'ab');
    undo(0);
    assert.equal(ids(), 'a');
    assert.equal(page.strokes.length, 1);
  });

  it('vom anderen Bereich verschobener Strich bleibt, mit Hinweis', () => {
    const { ctx, page, edit, draw, undo, redo, ids } = setup();
    draw(0, 'a');
    edit(1, p => { p.strokes[0].points = p.strokes[0].points.map(q => ({ ...q, x: q.x + 5 })); });
    undo(0);
    assert.equal(ids(), 'a');
    assert.equal(page.strokes[0].points[0].x, 15);
    assert.equal(ctx.toasts.length, 1);
    redo(0); undo(1); undo(0);
    assert.equal(ids(), '');
  });

  it('Textfeld: Verschieben zurücknehmen behält den Text des anderen Bereichs', () => {
    const { ctx, page, edit, undo, redo } = setup({ texts: [{ id: 't', x: .2, y: .3, html: 'alt', updatedAt: 1 }] });
    drag(ctx, page.texts[0], 'text', 40);
    const moved = page.texts[0].x;
    edit(1, p => { p.texts[0].html = 'neu'; p.texts[0].updatedAt = 2; });
    undo(0);
    assert.equal(page.texts[0].x, .2);
    assert.equal(page.texts[0].html, 'neu');
    redo(0);
    assert.equal(page.texts[0].x, moved);
    undo(1);
    assert.deepEqual(plain(page.texts), [{ id: 't', x: moved, y: .3, html: 'alt', updatedAt: 1 }]);
  });

  it('Textfeld: eine teilweise fremde Position wird nicht halb zurückgesetzt', () => {
    const { page, edit, undo } = setup({ texts: [{ id: 't', x: .1, y: .1, html: '' }] });
    edit(0, p => { p.texts[0].x = .2; p.texts[0].y = .2; });
    edit(1, p => { p.texts[0].y = .5; });
    undo(0);
    assert.deepEqual([page.texts[0].x, page.texts[0].y], [.2, .5]);
  });

  it('Bilder: Größe, Löschen und Leeren der Seite', async () => {
    const { ctx, page, edit, draw, undo, redo, ids } = setup({ images: [{ id: 'i', x: .1, y: .1, w: .5 }, { id: 'j', x: 0, y: 0, w: .1 }] });
    edit(0, p => { p.images[0].w = .8; });
    edit(1, p => { p.images[0].x = .4; });
    undo(0);
    assert.deepEqual(plain(page.images[0]), { id: 'i', x: .4, y: .1, w: .5 });
    draw(0, 'a');
    ctx.setActivePane(0, true);
    await ctx.clearPage();
    edit(1, p => p.images.push({ id: 'k', x: 0, y: 0, w: .2 }));
    draw(1, 'x');
    undo(0);
    assert.equal(ids(), 'ax');
    assert.equal(ids('images'), 'ijk');
    redo(0);
    assert.equal(ids() + ids('images'), 'xk');
  });

  it('Hintergrund und Aufnahme bleiben unabhängig vom Strich', () => {
    const { page, edit, draw, undo } = setup({ bg: 'blob:alt' });
    draw(0, 'a');
    page.strokes[0].rec = 'take'; // Marken ändert die Aufnahme, nicht der Verlauf
    page.audio = { id: 'take' };
    edit(1, p => { p.bg = null; });
    undo(0);
    assert.equal(page.strokes.length, 0);
    assert.equal(page.bg, null);
    assert.deepEqual(plain(page.audio), { id: 'take' });
    undo(1);
    assert.equal(page.bg, 'blob:alt');
  });

  it('Formatwechsel im anderen Bereich: Strich lässt sich trotzdem zurücknehmen', () => {
    const { ctx, page, draw, undo, redo, ids } = setup();
    draw(0, 'a', 100);
    ctx.setActivePane(1, true);
    ctx.setPageSize('square');
    const scaled = plain(page.strokes);
    undo(0); assert.equal(ids(), '');
    redo(0); assert.deepEqual(plain(page.strokes), scaled);
  });

  it('Striche ohne ID aus altem Bestand', () => {
    const old = [1, 2, 3].map(n => { const s = line('', n * 50); delete s.id; return s; });
    const { page, edit, draw, undo, redo } = setup({ strokes: old });
    const before = plain(page.strokes);
    edit(0, p => p.strokes.splice(1, 1));
    draw(1, 'x');
    undo(0); assert.deepEqual(plain(page.strokes.slice(0, 3)), before);
    redo(0); assert.equal(page.strokes.length, 3);
  });

  it('Grenze von 60 Schritten gilt je Bereich, Einträge enthalten nur die Änderung', () => {
    const { ctx, t, draw, undo, ids } = setup({ strokes: Array.from({ length: 500 }, (_, i) => line('s' + i, i)) });
    for (let i = 0; i < 65; i++) draw(0, 'a' + i);
    draw(1, 'x');
    ctx.setActivePane(0, true);
    assert.equal(t.undoStack.length, 60);
    assert.ok(t.undoStack.every(e => e.length < 4000));
    for (let i = 0; i < 70; i++) undo(0);
    assert.ok(ids().endsWith('s499a0a1a2a3a4x'));
  });

  it('48-MB-Grenze gilt auch für abgeschlossene Schritte', () => {
    const { t, edit } = setup();
    const html = 'x'.repeat(10 * 1024 * 1024);
    for (let i = 0; i < 6; i++) edit(0, p => p.texts.push({ id: 't' + i, x: 0, y: 0, html }));
    assert.equal(t.undoStack.length, 4);
  });

  it('zufällige Folgen: allein exakt, zu zweit ohne Verlust fremder Arbeit', () => {
    let seed = 7;
    const rnd = n => (seed = (seed * 48271) % 2147483647) % n;
    for (let round = 0; round < 60; round++) {
      const { ctx, page, edit, undo, redo } = setup({ strokes: [line('0a'), line('1a'), line('0b'), line('1b')] });
      const both = round % 2, own = pane => plain(page.strokes.filter(s => s.id[0] === String(pane)));
      const states = [[both ? own(0) : plain(page)], [own(1)]];
      for (let i = 0; i < 25; i++) {
        const pane = both ? rnd(2) : 0, other = own(1 - pane), kind = rnd(3), n = rnd(9);
        edit(pane, p => {
          const mine = p.strokes.filter(s => s.id[0] === String(pane)), s = mine[n % (mine.length || 1)];
          if (kind === 0 || !s) p.strokes.push(line(pane + 'n' + i, i));
          else if (kind === 1) p.strokes = p.strokes.filter(x => x !== s);
          else s.points = s.points.map(q => ({ ...q, x: q.x + 1 }));
        });
        states[pane].push(both ? own(pane) : plain(page));
        assert.deepEqual(own(1 - pane), other);
      }
      const at = states.map(s => s.length - 1);
      const sorted = v => Array.isArray(v) ? v.slice().sort((a, b) => a.id < b.id ? -1 : 1) : v;
      for (let i = 0; i < 80; i++) {
        const pane = both ? rnd(2) : 0, back = i < 20 || rnd(2), other = own(1 - pane);
        (back ? undo : redo)(pane);
        at[pane] = Math.max(0, Math.min(states[pane].length - 1, at[pane] + (back ? -1 : 1)));
        assert.deepEqual(sorted(both ? own(pane) : plain(page)), sorted(states[pane][at[pane]]));
        assert.deepEqual(own(1 - pane), other);
      }
      assert.equal(ctx.toasts.length, 0);
    }
  });
});
