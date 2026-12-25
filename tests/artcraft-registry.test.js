'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const src = fs.readFileSync(require('node:path').join(__dirname, '../js/app.js'),'utf8');
const registry = src.match(/const CRAFT_APPS = Object.freeze\(\[[\s\S]*?\]\);/)[0];
const filter = src.match(/function craftProjectDocs\(kind, books, folderId\) \{[\s\S]*?\n\}/)[0];
const {apps,docs} = new Function(registry+'\n'+filter+'\nreturn {apps:CRAFT_APPS, docs:craftProjectDocs}')();
test('all upstream catalogue products uniquely represented, only supported editors launchable',()=>{
 assert.equal(apps.length,18);
 assert.equal(new Set(apps.map(a=>a.name)).size,18);
 assert.deepEqual(apps.filter(a=>a.kind).map(a=>a.kind),['doc','sheet','slides']);
 assert.equal(apps.filter(a=>a.engine && !a.kind).length,0);
 assert.equal(apps.filter(a=>!a.engine).length,15);
});
test('existing project documents filter by kind and folder without changing contents',()=>{
 const books=[{id:'a',office:{kind:'doc'},folderId:'one'},{id:'b',office:{kind:'doc'},folderId:'two'},{id:'c',office:{kind:'doc'}},{id:'d',office:{kind:'sheet'},folderId:'one'},null];
 const copy=JSON.stringify(books);
 assert.deepEqual(docs('doc',books,'one').map(b=>b.id),['a']);
 assert.deepEqual(docs('doc',books,'unsorted').map(b=>b.id),['c']);
 assert.deepEqual(docs('doc',books,'all').map(b=>b.id),['a','b','c']);
 assert.equal(JSON.stringify(books),copy);
});
