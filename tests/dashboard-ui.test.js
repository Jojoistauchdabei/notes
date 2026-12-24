'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
test('dashboard timer has its own card, not the hideable toolbox', () => {
  const html = read('index.html');
  const toolbox = html.match(/<aside class="dashboard-tools"[\s\S]*?<\/aside>/)[0];
  const timer = html.match(/<aside class="dashboard-timer"[\s\S]*?<\/aside>/)[0];
  assert.doesNotMatch(toolbox, /focusTime|focusToggle|focusReset/);
  for (const id of ['focusTime','focusToggle','focusReset']) {
    assert.match(timer,new RegExp('id="'+id+'"'));
    assert.equal(html.split('id="'+id+'"').length,2);
  }
  for(const name of ['Neues Notizbuch','Textdokument','KI-Chat']) {
    assert.match(toolbox,new RegExp('aria-label="'+name+'"'));
  }
  assert.match(read('css/dashboard.css'), /@media\(min-width:1101px\) and \(min-height:530px\)/);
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
