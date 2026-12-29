'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Doc = require('../js/office-doc.js');
const Sync = require('../js/appwrite-sync.js');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const base64 = text => Buffer.from(text).toString('base64');

async function openEditor(book) {
  const nodes = {};
  const element = tag => ({
    tag, isConnected: true, focus() {}, remove() {}, showModal() {}, close() {}, append() {},
    contentWindow: { postMessage() {} },
    getContext: () => ({ isContextLost: () => false, getExtension() {} }),
    querySelector(name) { return nodes[name] ||= element(name); },
  });
  const listeners = {}, state = { books: [book] }, recorded = [];
  const window = {
    addEventListener: (type, fn) => { listeners[type] = fn; }, removeEventListener() {},
    FederwerkSync: { makeConflictTitle: Sync.makeConflictTitle, recordConflictCopies: list => recorded.push(...list) },
  };
  const context = {
    window, state, btoa, atob, Uint8Array, ArrayBuffer, location: { origin: 'https://example.test' },
    document: { createElement: element, body: { append() {} } }, navigator: {},
    setTimeout: () => 0, clearTimeout() {}, showLibrary() {}, persistNow() {},
    GrimoireStore: { saveNow: async () => {} },
  };
  vm.createContext(context);
  vm.runInContext(read('js/office-doc.js'), context);
  context.FederwerkOfficeDoc = window.FederwerkOfficeDoc;
  vm.runInContext(read('js/artcraft-host.js'), context);
  await window.openArtCraft(book);
  const save = (text, extra) => listeners.message({
    source: nodes.iframe.contentWindow, origin: 'https://example.test',
    data: { type: 'wordcraft:save', name: 'Bericht.docx', bytes: Uint8Array.from(Buffer.from(text)).buffer, ...extra },
  });
  return { state, recorded, save, status: () => nodes.span.textContent };
}

function wordBook() {
  const book = Doc.create('doc', 'Bericht');
  book.cloudRowId = 'row1';
  book.office.artcraftBytes = base64('alt');
  return book;
}

test('saving an unchanged document updates it in place', async () => {
  const book = wordBook();
  const editor = await openEditor(book);
  await editor.save('A1');
  await editor.save('A2');
  assert.equal(editor.state.books.length, 1);
  assert.equal(book.office.artcraftBytes, base64('A2'));
});

test('a version synced in while the editor is open survives the next saves', async () => {
  const book = wordBook();
  const editor = await openEditor(book);
  // Der Sync tauscht das office-Objekt am selben Buch aus.
  Sync.applyEnvelopeToBook(book, { office: { ...book.office, artcraftBytes: base64('anderes Gerät') } });
  book.updatedAt += 1000;
  await editor.save('A1');
  assert.equal(book.office.artcraftBytes, base64('anderes Gerät'));
  assert.equal(editor.state.books.length, 2);
  const copy = editor.state.books.find(b => b !== book);
  assert.equal(copy.office.artcraftBytes, base64('A1'));
  assert.notEqual(copy.id, book.id);
  assert.equal(copy.cloudRowId, undefined);
  assert.ok(Sync.isConflictTitle(copy.title));
  assert.equal(editor.recorded[0].id, copy.id);
  assert.equal(editor.recorded[0].sourceId, book.id);
  assert.match(editor.status(), /Konflikt-Kopie/);

  await editor.save('A2');
  assert.equal(editor.state.books.length, 2, 'weitere Speicherungen landen in derselben Kopie');
  assert.equal(copy.office.artcraftBytes, base64('A2'));
  assert.equal(book.office.artcraftBytes, base64('anderes Gerät'));
});

test('moving or renaming on another device alone is no conflict', async () => {
  const book = wordBook();
  const editor = await openEditor(book);
  Sync.applyEnvelopeToBook(book, { office: { ...book.office } });
  Object.assign(book, { folderId: 'f1', updatedAt: book.updatedAt + 1000 });
  await editor.save('A1');
  assert.equal(editor.state.books.length, 1);
  assert.equal(book.office.artcraftBytes, base64('A1'));
});
