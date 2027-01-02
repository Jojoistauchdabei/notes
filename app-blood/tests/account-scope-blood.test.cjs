const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Blood = require('../host/bridge.js');

test('Blood entscheidet den Kontowechsel anhand des Save-Ergebnisses', () => {
  Blood.loadSync(fs.readFileSync(path.join(__dirname, '../build/federapp.wasm')));
  assert.equal(Blood.callBytes(775, Uint8Array.of(0))[0], 0);
  assert.equal(Blood.callBytes(775, Uint8Array.of(1))[0], 1);
});
