'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const C = import('../js/vendor/handwriting-ctc.mjs');

test('German HTR preprocessing makes grayscale 64px lines with white padding', async () => {
  const { preprocess } = await C;
  const rgba = new Uint8ClampedArray([0,0,0,255, 255,255,255,255]);
  const image = preprocess(rgba, 2, 1);
  assert.equal(image.height, 64);
  assert.equal(image.width, 128);
  assert.equal(image.data[0], 0);
  assert.equal(image.data[64], 1);
  assert.equal(image.data[127], 1);
});

test('German HTR preprocessing respects model maximum width', async () => {
  const { preprocess } = await C;
  const image = preprocess(new Uint8ClampedArray(200 * 4).fill(255), 100, 2, { image_height: 64, max_width: 32 });
  assert.equal(image.width, 32);
  assert.equal(image.data.length, 64 * 32);
  assert.ok(image.data.every(value => value === 1));
});

test('German HTR CTC decoder collapses repeats and blanks', async () => {
  const { decode } = await C;
  const classes = 4, ids = [1,1,0,2,2,0,1];
  const logits = new Float32Array(ids.length * classes);
  ids.forEach((id, i) => { logits[i * classes + id] = 1; });
  assert.equal(decode(logits, [1, ids.length, classes], ['a','b','c']), 'aba');
});
