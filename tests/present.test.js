'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const settle = () => new Promise(resolve => setImmediate(resolve));

/* Wie eine echte PresentationConnection: transportiert nur Text. */
function connectionPair() {
  const end = () => ({
    listeners: [],
    addEventListener(type, fn) { if (type === 'message') this.listeners.push(fn); },
    send(data) { for (const fn of this.peer.listeners) fn({ data: String(data) }); },
    close() {},
  });
  const a = end(), b = end();
  a.peer = b; b.peer = a;
  return [a, b];
}

function element() {
  const ctx = new Proxy({}, { get: () => () => {}, set: () => true });
  const node = {
    style: {}, classList: { toggle() {}, remove() {}, add() {} }, children: [], hidden: false, textContent: '',
    clientWidth: 1600, clientHeight: 900, setAttribute() {}, appendChild(child) { this.children.push(child); },
    addEventListener(type, fn) { this['on' + type] = fn; }, getContext: () => ctx, querySelector: () => element(),
  };
  return node;
}
function fakeDocument() {
  const nodes = {}, listeners = {};
  return {
    nodes, listeners, readyState: 'complete', baseURI: 'https://example.test/',
    getElementById: id => nodes[id] ||= element(), createElement: element,
    addEventListener: (type, fn) => { listeners[type] = fn; },
  };
}
const common = { URL, setTimeout: () => 0, clearTimeout() {}, requestAnimationFrame: () => 1, cancelAnimationFrame() {} };

function controller(connection, book) {
  const app = { page: book.pages[0].id };
  const window = { isSecureContext: true };
  if (connection) {
    window.PresentationRequest = class { getAvailability() { return Promise.resolve({ value: true }); } start() { return Promise.resolve(connection); } };
  }
  const context = {
    ...common, window, document: fakeDocument(), isSecureContext: true, location: {},
    openBook: () => book, activePageId: () => app.page, activePaneIdx: () => 0,
    currentPage: () => book.pages.find(page => page.id === app.page),
    pageDimsOf: () => ({ w: 1000, h: 1414 }),
  };
  context.FederwerkPresentFlow = require('../js/presentflow.js');
  vm.runInNewContext(read('js/present.js'), context);
  context.activatePanePage = (pane, id) => { app.page = id; window.FederwerkPresent.onPage(id); };
  return { context, window, app };
}

function receiver(connection) {
  const document = fakeDocument();
  const navigator = { presentation: { receiver: { connectionList: { then: ok => ok({ connections: [connection] }) } } } };
  vm.runInNewContext(read('js/present-view.js'), {
    ...common, document, navigator, window: { innerWidth: 1600, innerHeight: 900, addEventListener() {} },
    FederwerkPresentFlow: require('../js/presentflow.js'), FederwerkInk: { drawStroke() {} }, GrimoireLaser: require('../js/laser.js'),
    GrimoireSanitize: { sanitizeHtml: html => html },
  });
  return document;
}

const deck = () => ({ title: 'Vortrag', paper: 'grid', pages: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] });

test('the second screen follows the main window over the text-only Presentation API and can page back', async () => {
  const [here, there] = connectionPair();
  const main = controller(here, deck());
  assert.equal(await main.window.presentToggle(), true);
  await settle();
  const screen = receiver(there);
  await settle();
  assert.equal(screen.nodes.presentTitle.textContent, 'Vortrag');
  assert.equal(screen.nodes.presentCount.textContent, '1 / 3');
  main.app.page = 'c';
  main.window.FederwerkPresent.onPage('c');
  await settle();
  assert.equal(screen.nodes.presentCount.textContent, '3 / 3');
  screen.nodes.presentPrevBtn.onclick();
  await settle();
  assert.equal(main.app.page, 'b');
  assert.equal(screen.nodes.presentCount.textContent, '2 / 3');
});

test('scrolling, paging and rail clicks report the page of the active pane only', () => {
  const source = read('js/app.js').match(/function activatePanePage\([^)]*\) \{[\s\S]*?\r?\n\}/)[0];
  for (const active of [0, 1]) {
    const shown = [];
    const panes = [{ pageId: 'a' }, { pageId: 'a' }];
    const context = {
      window: { FederwerkPresent: { onPage: id => shown.push([id, panes[active].pageId]) } },
      state: {}, split: { panes }, paneUI: [], selectedBox: null, selectedImg: null, undoStack: [], redoStack: [],
      selectedStrokeIds: [], selectedStrokePageId: null,
      panePageId: i => panes[i].pageId, paneBookId: () => 'book', GrimoireSplit: { setPaneDoc(split, i, bookId, pageId) { split.panes[i] = { bookId, pageId }; } }, activePaneIdx: () => active,
      stageForPageId: () => ({}), pageIndexInPane: () => 0, mountSlotFor() {}, promoteStageEl() {}, renderActiveChromeFor() {},
      syncSplitToState() {}, clearOverlayFor() {}, renderTextInto() {}, renderImgInto() {}, stagePartOf() {}, panePage() {}, paneBook: () => null,
    };
    vm.runInNewContext(source + '\nactivatePanePage(0, "b");', context);
    assert.deepEqual(shown, active === 0 ? [['b', 'b']] : []);
  }
});
