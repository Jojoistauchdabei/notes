'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const H = require('../js/handwriting-core.js');

function page(strokes) { return { id: 'p1', strokes }; }

test('handwriting-core: Signatur ist stabil und reagiert auf Strichänderungen', () => {
  const p1 = page([{ points: [{ x: 1.2, y: 3.4 }, { x: 5.6, y: 7.8 }] }]);
  const p2 = JSON.parse(JSON.stringify(p1));
  assert.equal(H.signature(p1), H.signature(p1));
  assert.equal(H.signature(p1), H.signature(p2));
  p2.strokes[0].points[1].x = 5.9;
  assert.notEqual(H.signature(p1), H.signature(p2));
  p2.strokes.push({ points: [{ x: 1, y: 2 }] });
  assert.notEqual(H.signature(p1), H.signature(p2));
});

test('handwriting-core: Transkript gilt nur bei passender Strichsignatur', () => {
  const p = page([{ points: [{ x: 10, y: 20 }, { x: 30, y: 40 }] }]);
  assert.equal(H.transcript(p), '');
  p.handwriting = { source: H.signature(p), text: 'Hallo Welt' };
  assert.equal(H.transcript(p), 'Hallo Welt');
  // Neue Strichbewegung invalidiert das alte Transkript, ohne es zu löschen.
  p.strokes[0].points[0].x = 11;
  assert.equal(H.transcript(p), '');
  assert.equal(p.handwriting.text, 'Hallo Welt');
  p.handwriting.source = H.signature(p);
  assert.equal(H.transcript(p), 'Hallo Welt');
});

test('handwriting-core: ungültige Eingaben werfen nicht', () => {
  assert.equal(H.transcript(null), '');
  assert.equal(H.transcript({ handwriting: { text: 'x' } }), '');
  const sig = H.signature({ strokes: [{ points: [null, { x: 'kaputt', y: NaN }] }] });
  assert.equal(typeof sig, 'string');
  assert.equal(sig, H.signature({ strokes: [{ points: [null, { x: 'kaputt', y: NaN }] }] }));
});
