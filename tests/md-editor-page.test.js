/* Seitenlogik von js/md-editor.js mit einer Attrappe statt eines DOM: Speichern,
 * Dokumentwechsel und Loeschen duerfen nie eine Eingabe verlieren. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../js/md-editor.js'), 'utf8').replace(/^\uFEFF/, '');
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

async function openPage(docs, mode = 'Source') {
  const saved = new Map(docs.map((d) => [d.id, { ...d }]));
  const store = {
    fail: false,
    list: async () => [...saved.values()].map((d) => ({ ...d })),
    put: async (doc) => {
      if (store.fail) throw new Error('voll');
      saved.set(doc.id, { ...doc });
    },
    create: async (title, text) => {
      const doc = { id: 'n' + saved.size, title, source: text, updatedAt: 1 };
      await store.put(doc);
      return doc;
    },
    remove: async (id) => { saved.delete(id); },
    currentId: () => docs[0].id,
    setCurrentId() {},
  };
  const nodes = {};
  const element = () => ({
    on: {}, value: '', files: [], textContent: '', children: [],
    classList: { add() {}, remove() {}, toggle() {} },
    setAttribute() {}, focus() {}, contains: () => false, querySelectorAll: () => [],
    addEventListener(type, fn) { this.on[type] = fn; },
  });
  const el = (id) => (nodes[id] ||= element());
  const document = { readyState: 'complete', body: element(), getElementById: el, addEventListener() {} };
  const window = {
    addEventListener() {},
    FederwerkMarkdownStore: store,
    FederwerkMarkdown: {
      ready: async () => {}, render: (s) => s, serialize: (s) => s, outline: () => [],
      stats: () => ({}), titleFromSource: () => 'Import',
    },
    FederwerkDialog: { confirm: async () => true, prompt: async () => null },
  };
  vm.runInNewContext(source, {
    window, document, location: { hash: '' }, history: { replaceState() {} }, setTimeout, clearTimeout,
  });
  await tick();
  el('mdMode' + mode).on.click();
  return {
    saved, store, el,
    type(text) { el('mdSource').value = text; el('mdSource').on.input(); },
    async click(id) { el(id).on.click(); await tick(); },
    async open(id) {
      el('mdDocList').on.click({ target: { closest: () => ({ getAttribute: () => id }) } });
      await tick();
    },
  };
}

const DOCS = [
  { id: 'a', title: 'A', source: 'alt', updatedAt: 1 },
  { id: 'b', title: 'B', source: 'zweites', updatedAt: 1 },
];

test('fehlgeschlagenes Speichern haelt das Dokument offen', async () => {
  const page = await openPage(DOCS);
  page.type('neu');
  page.store.fail = true;
  await page.open('b');
  assert.equal(page.el('mdSource').value, 'neu');
  assert.match(page.el('mdStatus').textContent, /Speichern fehlgeschlagen/);
  assert.match(page.el('mdStats').innerHTML, /md-dirty/);

  page.store.fail = false;
  await page.open('b');
  assert.equal(page.el('mdSource').value, 'zweites');
  assert.equal(page.saved.get('a').source, 'neu');
});

test('ein wieder geoeffnetes Dokument zeigt den gespeicherten Stand', async () => {
  const page = await openPage(DOCS);
  page.type('neu');
  await page.open('b');
  await page.open('a');
  assert.equal(page.el('mdSource').value, 'neu');
});

test('das Quelltextfeld schreibt nur im Quelltext-Modus ins Dokument', async () => {
  for (const mode of ['Live', 'Preview']) {
    const page = await openPage(DOCS, mode);
    page.type('x');
    await page.open('b');
    assert.equal(page.saved.get('a').source, 'alt', mode);
  }
});

test('ein geloeschtes Dokument wird nicht erneut gespeichert', async () => {
  const page = await openPage(DOCS);
  page.type('neu');
  await page.click('mdDeleteBtn');
  assert.deepEqual([...page.saved.keys()], ['b']);
  assert.equal(page.el('mdSource').value, 'zweites');
});

test('Import meldet unlesbare Dateien und uebernimmt den Rest', async () => {
  const page = await openPage(DOCS);
  const input = page.el('mdImportFile');
  input.files = [
    { name: 'kaputt.md', text: async () => { throw new Error('nicht lesbar'); } },
    { name: 'gut.md', text: async () => 'Inhalt' },
  ];
  input.on.change();
  await tick();
  assert.equal(page.saved.size, 3);
  assert.equal(page.el('mdSource').value, 'Inhalt');
  assert.match(page.el('mdStatus').textContent, /^1 Datei.*kaputt\.md/);
});
