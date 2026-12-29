'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {create,format} = require('../js/focus-timer.js');
test('custom countdown pauses without drift, expires, resets and starts again', () => {
  let ms=0;
  const timer=create(()=>ms);
  timer.configure('countdown',10);
  timer.toggle(); ms=3500;
  assert.equal(timer.snapshot().value,7);
  timer.toggle(); ms=5000;
  assert.equal(timer.snapshot().value,7);
  timer.toggle(); ms=12000;
  assert.deepEqual(timer.snapshot(),{mode:'countdown',duration:10,value:0,running:false});
  assert.equal(timer.toggle().value,10);
  assert.deepEqual(timer.reset(),{mode:'countdown',duration:10,value:10,running:false});
});
test('stopwatch increments across pause and reset, preserves configured countdown', () => {
  let ms=0;
  const timer=create(()=>ms);
  timer.configure('countdown',125);
  timer.configure('stopwatch');
  timer.toggle(); ms=4200;
  assert.equal(timer.snapshot().value,4);
  timer.toggle(); ms=9000;
  assert.equal(timer.snapshot().value,4);
  timer.toggle(); ms=11800;
  assert.equal(timer.snapshot().value,7);
  assert.deepEqual(timer.reset(),{mode:'stopwatch',duration:125,value:0,running:false});
  assert.equal(timer.configure('countdown',timer.snapshot().duration).value,125);
});
test('invalid countdown configuration does not modify mode or duration', () => {
  const timer=create();
  for (const n of [0,-1,86401,NaN,1.5]) assert.throws(()=>timer.configure('countdown',n),RangeError);
  assert.throws(()=>timer.configure('invalid',1),RangeError);
  assert.equal(timer.snapshot().duration,1500);
  assert.equal(format(0),'00:00'); assert.equal(format(1500),'25:00'); assert.equal(format(3661),'01:01:01');
});

function memoryStore() {
  const values = new Map();
  return {
    values, writes:0,
    getItem:key => values.get(key) ?? null,
    setItem(key,value) { this.writes++; values.set(key,value); },
    removeItem:key => values.delete(key)
  };
}
const key = 'fw-focus-timer-v1';

test('running countdown survives a new document and retains unrounded pause across repeated reloads', () => {
  const storage = memoryStore();
  let ms = 1000;
  const opts = {storage,scope:'user-a'};
  let timer = create(()=>ms,opts);
  timer.configure('countdown',180);
  timer.toggle();
  const writes = storage.writes;
  ms = 11250;
  assert.equal(timer.snapshot().value,170);
  assert.equal(storage.writes,writes,'no storage traffic per tick');
  timer = create(()=>ms,opts);
  assert.deepEqual(timer.snapshot(),{mode:'countdown',duration:180,value:170,running:true});
  timer.toggle();
  ms = 20000;
  timer = create(()=>ms,opts);
  assert.deepEqual(timer.snapshot(),{mode:'countdown',duration:180,value:170,running:false});
  timer.toggle();
  ms += 750;
  assert.equal(create(()=>ms,opts).snapshot().value,169);
});

test('expired countdown is stopped once and does not restart on reload', () => {
  const storage = memoryStore(), opts = {storage,scope:'a'};
  let ms = 0;
  let timer = create(()=>ms,opts);
  timer.configure('countdown',2);
  timer.toggle();
  ms = 3000;
  timer = create(()=>ms,opts);
  const writes = storage.writes;
  assert.deepEqual(timer.snapshot(),{mode:'countdown',duration:2,value:0,running:false});
  assert.equal(storage.writes,writes+1);
  assert.equal(create(()=>ms,opts).snapshot().value,0);
  assert.equal(storage.writes,writes+1,'expiry is not repeated on restore');
  assert.equal(timer.toggle().value,2);
});

test('stopwatch mode, fractional elapsed time, reset and previous countdown setting survive reload', () => {
  const storage = memoryStore(), opts = {storage,scope:'a'};
  let ms = 1000;
  let timer = create(()=>ms,opts);
  timer.configure('countdown',125);
  timer.configure('stopwatch');
  timer.toggle();
  ms += 4200;
  timer = create(()=>ms,opts);
  assert.deepEqual(timer.snapshot(),{mode:'stopwatch',duration:125,value:4,running:true});
  timer.toggle();
  ms += 5000;
  timer = create(()=>ms,opts);
  assert.equal(timer.snapshot().value,4);
  timer.toggle();
  ms += 800;
  assert.equal(create(()=>ms,opts).snapshot().value,5);
  timer.reset();
  assert.deepEqual(create(()=>ms,opts).snapshot(),{mode:'stopwatch',duration:125,value:0,running:false});
});

test('account/scope changes cannot restore or write the previous account timer, and new tabs are independent', () => {
  let active = true;
  const storage = memoryStore();
  const a = create(()=>1000,{storage,scope:'a',active:()=>active});
  a.configure('countdown',120);
  a.toggle();
  assert.equal(create(()=>1000,{storage:memoryStore(),scope:'a'}).snapshot().duration,1500);
  active = false;
  const before = storage.writes;
  a.reset();
  assert.equal(storage.writes,before);
  const b = create(()=>1000,{storage,scope:'b'});
  assert.equal(b.snapshot().duration,1500);
  assert.equal(b.snapshot().running,false);
  assert.equal(create(()=>1000,{storage,scope:'a'}).snapshot().duration,1500);
});

test('corrupt, expired, future or out-of-range session records fail closed', () => {
  const storage = memoryStore(), opts = {storage,scope:'a'};
  const now = 700000000;
  const good = {scope:'a',mode:'countdown',duration:60,value:60,started:null,savedAt:now};
  for (const raw of [
    '{broken',
    JSON.stringify({...good,mode:'invalid'}),
    JSON.stringify({...good,duration:86401}),
    JSON.stringify({...good,value:61}),
    JSON.stringify({...good,started:now+1}),
    JSON.stringify({...good,savedAt:now+1}),
    JSON.stringify({...good,savedAt:now-7*86400000-1}),
    JSON.stringify({...good,value:0,started:now}),
    JSON.stringify({...good,value:'60'}),
  ]) {
    storage.setItem(key,raw);
    assert.deepEqual(create(()=>now,opts).snapshot(),{mode:'countdown',duration:1500,value:1500,running:false});
    assert.equal(storage.getItem(key),null);
  }
  storage.setItem(key,JSON.stringify(good));
  assert.equal(create(()=>now,opts).snapshot().value,60);
});

test('blocked storage and guest/inactive scope fall back to the existing memory timer', () => {
  const throwing = {getItem(){throw Error('disabled')},setItem(){throw Error('disabled')},removeItem(){throw Error('disabled')}};
  const timer = create(()=>0,{storage:throwing,scope:'a'});
  timer.configure('countdown',47);
  assert.equal(timer.toggle().value,47);
  const store = memoryStore();
  const guest = create(()=>0,{storage:store,scope:'a',active:()=>false});
  guest.configure('countdown',30);
  guest.toggle();
  assert.equal(store.writes,0);
  assert.equal(guest.snapshot().value,30);
});
