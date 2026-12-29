'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

// Das Dialog-Plugin der Tauri-Shell ersetzt window.confirm durch eine
// async-Funktion: Ihr Promise ist immer truthy, ein synchroner Aufruf also "Ja".
test('Rückfragen laufen nie über das native confirm()', () => {
  const files = ['js', 'code'].flatMap((dir) => fs.readdirSync(path.join(root, dir))
    .filter((name) => /\.jsx?$/.test(name)).map((name) => dir + '/' + name))
    .concat(fs.readdirSync(root).filter((name) => name.endsWith('.html')), 'code/index.html');
  const calls = [];
  for (const file of files) {
    read(file).split('\n').forEach((line, i) => {
      if (/^\s*(\*|\/\/)/.test(line)) return;
      if (/(?<![\w.])confirm\s*\(|\b(?:window|root|self|globalThis)\s*\??\.\s*confirm\b/.test(line)) calls.push(file + ':' + (i + 1));
    });
  }
  assert.deepEqual(calls, []);
});

test('Seiten mit Rückfragen laden den eigenen Dialog vor ihrem Skript', () => {
  for (const [page, user] of [['index.html', 'js/app.js'], ['md.html', 'js/md-editor.js'], ['code/index.html', 'editor.js']]) {
    const html = read(page);
    const at = html.search(/src="(\.\.\/)?js\/dialog\.js"/);
    assert.ok(at > 0 && html.indexOf('src="' + user + '"') > at, page);
  }
});

function openCraft(answers) {
  const el = () => ({ style: {}, append() {}, remove() {}, focus() {}, addEventListener() {} });
  const parts = { iframe: Object.assign(el(), { contentWindow: { postMessage() {} } }), span: el(), button: el() };
  const host = Object.assign(el(), {
    isConnected: true, querySelector: (sel) => parts[sel],
    showModal() {}, close() {}, remove() { this.isConnected = false; },
  });
  const listeners = {};
  const window = { addEventListener(type, fn) { listeners[type] = fn; }, removeEventListener() {} };
  let library = 0;
  vm.runInNewContext(read('js/artcraft-host.js'), {
    window, location: { origin: 'https://app.test' }, setTimeout: () => 0, clearTimeout() {},
    atob: () => '', Uint8Array, ArrayBuffer, showLibrary() { library++; },
    document: { createElement: () => host, body: { append() {} } },
    FederwerkDialog: { confirm: () => new Promise((resolve) => answers.push(resolve)) },
  });
  const opened = window.openArtCraft({ id: 'b', title: 'Tabelle', office: { kind: 'sheet', artcraftBytes: 'x' } });
  return opened.then(() => ({
    host, libraryShown: () => library,
    close: () => host.oncancel({ preventDefault() {} }),
    dirty: (dirty) => listeners.message({ source: parts.iframe.contentWindow, origin: 'https://app.test', data: { type: 'gridcraft:dirty', dirty } }),
  }));
}

test('ArtCraft-Dokument mit Änderungen schließt erst nach Bestätigung', async () => {
  const answers = [];
  const craft = await openCraft(answers);
  await craft.dirty(true);
  let closing = craft.close();
  await craft.close();
  assert.equal(answers.length, 1);
  assert.equal(craft.host.isConnected, true);
  answers.shift()(false);
  await closing;
  assert.equal(craft.host.isConnected, true);
  closing = craft.close();
  answers.shift()(true);
  await closing;
  assert.equal(craft.host.isConnected, false);
  assert.equal(craft.libraryShown(), 1);
});

test('WebUntis wird nur nach Bestätigung getrennt', async () => {
  let deleted = 0, answer = false;
  const sandbox = { console, Intl, Date, setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {} };
  sandbox.window = sandbox;
  sandbox.FederwerkDialog = { confirm: async () => answer };
  sandbox.FederwerkApi = { deleteTimetableConfig: async () => { deleted++; return null; } };
  sandbox.confirm = async () => false;
  sandbox.document = { getElementById: () => null, addEventListener() {}, querySelector: () => null, querySelectorAll: () => [] };
  sandbox.addEventListener = () => {};
  vm.runInNewContext(read('js/timetable.js'), sandbox);
  await sandbox.FederwerkTimetable.disconnect();
  assert.equal(deleted, 0);
  answer = true;
  await sandbox.FederwerkTimetable.disconnect();
  assert.equal(deleted, 1);
});
