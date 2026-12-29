/* js/editor.js: Speichern einer Textbox aus dem Texteditor. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('Speichern einer Textbox stempelt das Buch des Panes, bevor gesichert wird', () => {
  const books = [0, 1].map((i) => ({ updatedAt: 1, pages: [{ id: 'p' + i, texts: [{ id: 'box', html: 'alt' }] }] }));
  let active = 1;
  let savedAt = null;
  const nodes = {};
  const el = (id) => (nodes[id] ||= {
    style: {}, innerHTML: '', classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    querySelectorAll: () => [], focus() {},
  });
  const context = vm.createContext({
    window: { getComputedStyle: () => ({ fontSize: '17px', color: 'red', textAlign: 'left' }) },
    document: { getElementById: el, addEventListener() {} },
    GrimoireSanitize: require('../js/sanitize.js'),
    GrimoirePencil: require('../js/pencil.js'),
    editorPaneIdx: 0,
    setTimeout() {},
    activePaneIdx: () => active,
    panePage: (i) => books[i].pages[0],
    touchPaneBook: (i) => { books[i].updatedAt = Date.now(); },
    persistSoon: () => { savedAt = books[1].updatedAt; },
    renderTextLayerFor() {},
    redrawPageThumb() {},
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/editor.js'), 'utf8'), context);
  context.openTextEditorForBox('box');
  el('editorContent').innerHTML = '<b>neu</b>';
  active = 0;
  context.saveTextEditor();
  assert.equal(books[1].pages[0].texts[0].html, '<b>neu</b>');
  assert.ok(savedAt > 1, 'Buch vor persistSoon gestempelt');
  assert.equal(books[0].updatedAt, 1, 'anderes Buch unveraendert');
});
