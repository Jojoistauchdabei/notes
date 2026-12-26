'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname,'../js/app.js'),'utf8');
function section(start,end) {
  const a=source.indexOf('function '+start+'('), b=source.indexOf('function '+end+'(',a);
  assert.ok(a>=0 && b>a); return source.slice(a,b);
}
test('temporary guest books are excluded from fallback persistence and whole-library exports', async()=>{
  const own={id:'owned',title:'Mine',pages:[]};
  const guest={id:'guest',title:'Guest secret',pages:[{texts:[{html:'Private guest text'}]}],_guestSession:true};
  const state={books:[own,guest],folders:[],openBookId:'guest',openPageId:'guest-page'};
  let saved, exported;
  const ctx=vm.createContext({state,clearTimeout,saveTimer:null,LS_KEY:'test',localStorage:{setItem:(k,v)=>saved=JSON.parse(v)},
    contentRevision:()=>'', libraryRevision:'',syncSplitToState(){},ensureFoldersLocal(){},pushFoldersToMirror(){},
    setSaveStatus(){},withFormatMeta:v=>v,download:(name,text)=>exported=JSON.parse(text),alert:msg=>{throw new Error(msg);}});
  vm.runInContext(section('permanentBooks','persistSoon')+section('exportAllJSON','exportBookJSON'),ctx);
  vm.runInContext('persistNow()',ctx);
  assert.deepEqual(saved.books,[own]);
  vm.runInContext('exportAllJSON()',ctx);
  assert.deepEqual(exported.books,[own]);
  assert.equal(exported.openBookId,null); assert.equal(exported.openPageId,null);
  let visited=[];
  ctx.GrimoireStore={inlineBook:async b=>{visited.push(b.id);return b;}};
  vm.runInContext('exportAllJSON()',ctx);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(visited,['owned']); assert.deepEqual(exported.books,[own]);
  assert.equal(state.books.length,2,'guest view still available in memory');
});
test('explicit guest export and duplication are stopped before copying state or invoking a download',()=>{
 const guest={id:'guest',_guestSession:true,pages:[]};
 const state={books:[guest]}; let messages=0;
 const ctx=vm.createContext({state,setSaveStatus:()=>messages++,download:()=>{throw new Error('unexpected download');}});
 vm.runInContext(section('permanentBooks','persistNow')+section('duplicateBook','folderList')+section('exportBookJSON','normalizeBook'),ctx);
  vm.runInContext("duplicateBook('guest'); exportBookJSON('guest'); exportGoodNotes('guest')",ctx);
  assert.equal(state.books.length,1); assert.equal(messages,3);
});
