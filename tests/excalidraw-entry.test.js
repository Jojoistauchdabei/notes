'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const app = fs.readFileSync(path.join(__dirname,'../js/app.js'),'utf8');

test('Excalidraw retries a script that loaded without registering an editor and records the new file', async () => {
  const source = app.slice(app.indexOf('let drawingLoader;'), app.indexOf('\nfunction createDrawing('));
  const scripts = [], alerts = [], recent = [], state = {books:[]}, window = {};
  const document = {baseURI:'https://example.test/',createElement:()=>({remove(){this.removed=true;}}),head:{append(script){scripts.push(script);}}};
  const showDrawing = new Function('document','window','state','alert','rememberOpen','persistNow','renderLibrary',source+'\nreturn showDrawing;')(document, window,state,m=>alerts.push(m),b=>recent.push(b),()=>{},()=>{});
  const book={title:'New'};
  const bad = showDrawing(book);
  scripts[0].onload();
  await bad;
  assert.match(alerts[0],/nicht initialisiert/);
  assert.equal(scripts[0].removed,true);
  assert.deepEqual(state.books,[]);
  const good = showDrawing(book);
  assert.equal(scripts.length,2);
  window.openDrawingEditor = (_book,_file,save) => save('{"type":"excalidraw","elements":[]}',true);
  scripts[1].onload();
  await good;
  assert.equal(state.books[0],book);
  assert.equal(recent[0],book);
});
