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
