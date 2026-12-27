'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
test('home has only header AI and initially hidden movable timer, no toolbox', () => {
  const html = read('index.html');
  assert.doesNotMatch(html,/<aside class="dashboard-tools"/);
  assert.doesNotMatch(html,/id="showTools"/);
  const timer = html.match(/<aside class="dashboard-timer"[^>]*hidden[\s\S]*?<\/aside>/)[0];
  for (const id of ['focusTime','focusToggle','focusReset']) {
    assert.match(timer,new RegExp('id="'+id+'"'));
    assert.equal(html.split('id="'+id+'"').length,2);
  }
  assert.match(html,/class="dash-ai" aria-label="KI-Chat öffnen"/);
  assert.match(read('css/dashboard.css'), /dashboard-timer \{position:fixed/);
  assert.match(read('js/app.js'), /panel\.hidden = !state\.running/);
});
test('editor uses one share disclosure for original actions and supports Escape', () => {
  const js = read('js/ink-editor.js');
  assert.match(js,/Teilen und Präsentieren/);
  assert.match(js,/get\('presentBtn'\)/);
  assert.match(js,/shareBody\.append\(action\)/);
  assert.match(js,/e\.key === 'Escape' && share\.open/);
  assert.match(js,/shareToggle\.focus\(\)/);
  assert.match(read('js/app.js'), /e\.key === 'Escape' && menu\.open/);
  assert.doesNotMatch(read('index.html'), /class="app-menu-body" role="menu"/);
});

test('empty library offers creation, filtered views offer recovery in place', () => {
  const js = read('js/app.js');
  const source = js.slice(js.indexOf('function clearLibraryQuery()'), js.indexOf('function renderLibrary()'));
  const input = {value:'Mathe', focus() { this.focused = true; }};
  let renders = 0;
  const ui = { $: id => id === 'librarySearch' && input, renderLibrary: () => renders++,
    clearTimeout, librarySearchTimer: 0 };
  require('node:vm').runInNewContext(source, ui);
  const empty = ui.libraryEmptyState(false, false, false);
  assert.match(empty, /createNotebook\(\)/);
  assert.match(empty, /libraryImport/);
  assert.match(ui.libraryEmptyState(false, false, true), /Dieser Ordner ist leer/);
  assert.match(ui.libraryEmptyState(false, true, true), /toggleConflictsOnly/);
  const search = ui.libraryEmptyState(true, true, true);
  assert.doesNotMatch(search, /createNotebook|libraryImport/);
  assert.match(search, /clearLibraryQuery/);
  ui.clearLibraryQuery();
  assert.equal(input.value, '');
  assert.equal(input.focused, true);
  assert.equal(renders, 1);
});
