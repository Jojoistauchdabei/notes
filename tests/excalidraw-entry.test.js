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

test('a drawing synced in while the editor is open is kept and the editor continues in a conflict copy', async t => {
  const source = app.slice(app.indexOf('let drawingLoader;'), app.indexOf('\nfunction createDrawing('));
  const recorded = [], original = {id:'d1',title:'Skizze',cloudRowId:'row1',drawing:'alt',pages:[]};
  const state = {books:[original]};
  let save;
  const window = {
    FederwerkOfficeDoc: require('../js/office-doc.js'),
    FederwerkSync: {makeConflictTitle:title=>title+' (Konflikt x)',recordConflictCopies:list=>recorded.push(...list)},
    openDrawingEditor: async (_book,_file,callback) => { save = callback; }
  };
  const before = ['window','state'].map(key => [key,Object.getOwnPropertyDescriptor(globalThis,key)]);
  Object.assign(globalThis,{window,state});
  t.after(() => { for (const [key,old] of before) { if (old) Object.defineProperty(globalThis,key,old); else delete globalThis[key]; } });
  const document = {baseURI:'https://example.test/',createElement:()=>({}),head:{append(script){script.onload();}}};
  const showDrawing = new Function('document','window','state','alert','rememberOpen','persistNow','renderLibrary',source+'\nreturn showDrawing;')(document,window,state,assert.fail,()=>{},()=>{},()=>{});
  await showDrawing(original);
  save('A1',false);
  assert.equal(original.drawing,'A1');
  original.drawing = 'anderes Gerät';
  save('A2',false);
  save('A3',false);
  assert.equal(original.drawing,'anderes Gerät');
  assert.equal(state.books.length,2);
  const copy = state.books.find(book => book !== original);
  assert.equal(copy.drawing,'A3');
  assert.equal(copy.cloudRowId,undefined);
  assert.equal(recorded[0].id,copy.id);
});
