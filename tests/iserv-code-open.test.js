'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../js/iserv.js'), 'utf8');

function node() {
  const parts = new Map();
  return {
    childNodes: [], style: { setProperty() {} }, textContent: '',
    append(...items) { this.childNodes.push(...items); },
    replaceChildren(...items) { this.childNodes = items; },
    querySelector(selector) {
      if (selector === '.iserv-inline-preview') return null;
      if (!parts.has(selector)) parts.set(selector, node());
      return parts.get(selector);
    }
  };
}

/* Zeichnet einen IServ-Ordner mit einer Datei und liefert deren Karte. */
async function folderWith(name, iservPreview) {
  const heading = node(), session = new Map(), toasts = [], requests = [], local = new Map();
  const location = { href: 'https://fw.test/index.html' };
  const context = {
    atob, btoa, TextDecoder, URL, console, crypto: { randomUUID: () => 'id' }, location,
    libraryMode: 'iserv', libraryPage() {}, renderLibrary() {},
    localStorage: { getItem: k => local.get(k) ?? null, setItem: (k, v) => local.set(k, v), removeItem: k => local.delete(k) },
    sessionStorage: { setItem: (k, v) => session.set(k, v) },
    document: { baseURI: 'https://fw.test/', addEventListener() {}, getElementById: id => id === 'libraryHeading' ? heading : null, querySelectorAll: () => [], createElement: node },
    FederwerkUX: { toast: text => toasts.push(text) },
    FederwerkApi: {
      iservPreview: file => { requests.push(file); return iservPreview(file); },
      iservList: async () => ({ content: { data: [{ id: btoa('Files/Informatik/' + name), name: { text: name }, type: { id: 'File' }, path: 'Files/Informatik' }] } })
    }
  };
  vm.runInNewContext(source, context, { filename: 'js/iserv.js' });
  const grid = node(), root = { name: 'Eigene Dateien', id: btoa('Files'), area: 'folders' };
  context.FederwerkIserv.workspace([root, { name: 'Informatik', id: btoa('Files/Informatik'), area: 'folders' }]);
  context.FederwerkIserv.renderWorkspace(grid, node(), '');
  await new Promise(resolve => setImmediate(resolve));
  const card = grid.childNodes.find(item => item.className === 'notebook-cover iserv-document');
  assert.ok(card, 'Dateikarte fehlt');
  return { card, session, toasts, requests, location };
}

for (const [name, lang] of [['Buch.java', 'java'], ['aufgabe.PY', 'python']]) {
  test('Klick auf ' + name + ' übergibt den Quelltext an den Code-Editor', async () => {
    const text = '// Bücher\n';
    const page = await folderWith(name, async () => ({ mime: 'text/plain', data: Buffer.from(text).toString('base64') }));
    await page.card.onclick();
    assert.deepEqual(page.requests, ['Files/Informatik/' + name]);
    assert.equal(page.location.href, 'https://fw.test/code/index.html?handoff=id');
    assert.deepEqual(JSON.parse(page.session.get('federwerk-code-open-id')), { lang, name, source: text });
    assert.deepEqual(page.toasts, []);
  });
}

test('Ladefehler einer Quelldatei sind in der Bibliothek sichtbar', async () => {
  const page = await folderWith('Buch.java', async () => { throw new Error('Sitzung abgelaufen'); });
  await page.card.onclick();
  assert.equal(page.location.href, 'https://fw.test/index.html');
  assert.equal(page.session.size, 0);
  assert.match(page.toasts[0], /Sitzung abgelaufen/);
});
