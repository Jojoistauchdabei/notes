'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const app = fs.readFileSync(path.join(__dirname, '../js/app.js'), 'utf8');

test('Seitenwechsel zeichnet die verlassene Seite mit ihrem eigenen Inhalt', () => {
  const from = app.indexOf('function activatePanePage('), to = app.indexOf('function renderActiveChromeFor(', from);
  assert.ok(from >= 0 && to > from);
  const pages = [{ id: 'p1', texts: ['TEXT1'] }, { id: 'p2', texts: ['TEXT2'] }];
  const stages = { p1: { shown: 'TEXT1' }, p2: { shown: 'TEXT2' } };
  const ctx = vm.createContext({
    split: { panes: [{ bookId: 'b', pageId: 'p1' }, {}] }, state: {}, paneUI: [{}, {}],
    undoStack: [], redoStack: [], selectedBox: null, selectedImg: null, selectedStrokeIds: [], selectedStrokePageId: null,
    GrimoireSplit: require('../js/split.js'),
    paneBook: () => ({ pages }), paneBookId: () => 'b', panePageId: i => ctx.split.panes[i].pageId,
    panePage: i => pages.find(p => p.id === ctx.split.panes[i].pageId),
    stageForPageId: (i, id) => stages[id], stagePartOf: st => st,
    activePaneIdx: () => 0, syncSplitToState() {}, clearOverlayFor() {}, promoteStageEl() {}, renderActiveChromeFor() {},
    renderTextInto: (st, page) => { st.shown = page.texts[0]; }, renderImgInto() {},
  });
  vm.runInContext(app.slice(from, to), ctx);
  assert.equal(ctx.activatePanePage(0, 'p2'), true);
  assert.equal(stages.p1.shown, 'TEXT1');
  assert.equal(ctx.state.openPageId, 'p2');
});
