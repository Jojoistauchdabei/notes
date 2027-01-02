'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('Realtime-Verbindungswechsel löscht den letzten Sync-Fehler nicht', () => {
  const handlers = {};
  const heading = { textContent: '' };
  const label = { dataset: {}, setAttribute(_name, value) { this.aria = value; }, querySelector(selector) { return selector === 'b' ? heading : null; } };
  const window = { addEventListener(name, fn) { handlers[name] = fn; } };
  const document = { querySelectorAll: selector => selector === '.dash-sync' ? [label] : [], addEventListener() {} };
  const context = vm.createContext({ window, document, navigator: { onLine: true }, setInterval() {} });
  const source = fs.readFileSync(path.join(__dirname, '../js/sync-status.js'), 'utf8');
  vm.runInContext(source, context);
  handlers['federwerk:sync-status']({ detail: { state: 'error', error: 'Quota', at: 1 } });
  handlers['federwerk:sync-status']({ detail: { state: 'realtime', enabled: true, connected: false } });
  assert.equal(label.dataset.syncState, 'error');
  assert.match(heading.textContent, /Sync fehlgeschlagen/);
});
