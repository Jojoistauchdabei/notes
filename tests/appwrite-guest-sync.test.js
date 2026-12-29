'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const Sync = require('../js/appwrite-sync.js');

// Exercise the real sync routine (not just planRows) in a browser-state
// fixture. The guest view must not detach mutation operations from state.books.
test('guest isolation retains remote downloads, conflict copies and tombstone deletions in the actual library', async () => {
  const storage = new Map(), rows = new Map();
  const guest = {id:'live-guest',title:'Private guest view',_guestSession:true,pages:[],updatedAt:100};
  const state = {books:[guest],folders:[]};
  const descriptors = Object.getOwnPropertyDescriptors(globalThis);
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:key=>storage.get(key) ?? null,
    setItem:(key,value)=>storage.set(key,value),
  }});
  globalThis.window = {
    state, location:{origin:'https://test.invalid'}, federwerkReady:Promise.resolve(),
    FederwerkFiles:{loadConfig:()=>({base:'https://test.invalid'}),session:async()=>({id:'owner'}),sha256Hex:async b=>crypto.createHash('sha256').update(b).digest('hex')},
    FederwerkApi:{
      listDocs: async ()=>Array.from(rows.values(),r=>({...r})), listFolders:async()=>[],
      putDoc:async d=>{const row={...d}; rows.set(row.id,row);return {...row};},
    },
    persistNow(){}, renderAll(){},
  };
  try {
    const content = JSON.stringify({v:1,pages:[]});
    rows.set('remote1',{id:'remote1',title:'Initial',createdAt:1000,updatedAt:1000,content});
    const down = await Sync.syncNow();
    assert.equal(down.downloaded,1);
    assert.deepEqual(down.errors,[]);
    const original = state.books.find(b=>b.id==='remote1');
    assert.ok(original, 'remote book belongs in actual state.books');
    assert.ok(state.books.includes(guest));
    assert.ok(!rows.has(guest.id));

    original.title='Local revision'; original.updatedAt=2000;
    rows.set('remote1',{...rows.get('remote1'),title:'Remote revision',updatedAt:3000});
    const conflict = await Sync.syncNow();
    assert.deepEqual(conflict.errors,[]);
    assert.equal(conflict.conflictCopies.length,1);
    const copy = state.books.find(b=>b.id===conflict.conflictCopies[0].id);
    assert.ok(copy, 'conflict copy survives in actual state.books');
    assert.match(copy.title,/^Local revision \(Konflikt /);
    assert.ok(rows.has(copy.cloudRowId), 'queued conflict copy is uploaded');
    assert.equal(original.title,'Remote revision');
    assert.equal(JSON.parse(rows.get(copy.cloudRowId).content).conflictSource, original.cloudRowId);

    // A failed resolution upload must leave the cloud backup untouched.
    const put = window.FederwerkApi.putDoc;
    window.FederwerkApi.putDoc = async d => {
      if (d.id === original.cloudRowId) throw new Error('offline');
      return put(d);
    };
    state.books.splice(state.books.indexOf(copy), 1);
    Sync.markDeleted(copy.id);
    original.title = 'Resolved';
    const failed = await Sync.syncNow();
    assert.match(failed.errors[0], /offline/);
    assert.ok(!rows.get(copy.cloudRowId).deletedAt);
    window.FederwerkApi.putDoc = put;
    original.title = 'Remote revision';
    state.books.unshift(copy);

    rows.set('remote1',{...rows.get('remote1'),updatedAt:4000,deletedAt:4000});
    const remove = await Sync.syncNow();
    assert.deepEqual(remove.errors,[]);
    assert.ok(!state.books.includes(original), 'remote tombstone removes actual local book');
    assert.ok(state.books.includes(guest));
    assert.ok(state.books.includes(copy));
    assert.ok(!rows.has(guest.id));
  } finally {
    if (descriptors.localStorage) Object.defineProperty(globalThis,'localStorage',descriptors.localStorage);
    else delete globalThis.localStorage;
    if (descriptors.window) Object.defineProperty(globalThis,'window',descriptors.window);
    else delete globalThis.window;
  }
});
