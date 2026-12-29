'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const PI = require('../js/pages-import.js');

describe('pages-import/buildNewPageModel', () => {
  it('leeres Modell: Ink leer, bg null, Layer-Trennung', () => {
    const p = PI.buildNewPageModel({});
    assert.deepEqual(p.strokes, []);
    assert.deepEqual(p.texts, []);
    assert.deepEqual(p.images, []);
    assert.equal(p.bg, null);
  });
  it('generiert id ohne Argument', () => {
    const p = PI.buildNewPageModel();
    assert.ok(typeof p.id === 'string' && p.id.length > 0);
  });
  it('übernimmt bg-Ref, Ink bleibt leer', () => {
    const p = PI.buildNewPageModel({ bg: 'blob:abc' });
    assert.equal(p.bg, 'blob:abc');
    assert.deepEqual(p.strokes, []);
    assert.deepEqual(p.texts, []);
  });
});

describe('pages-import/parsePageRange', () => {
  it('„1-3,5" bei 10 Seiten', () => {
    assert.deepEqual(PI.parsePageRange('1-3,5', 10), [1, 2, 3, 5]);
  });
  it('leer -> alle Seiten', () => {
    assert.deepEqual(PI.parsePageRange('', 3), [1, 2, 3]);
    assert.deepEqual(PI.parsePageRange(null, 3), [1, 2, 3]);
    assert.deepEqual(PI.parsePageRange(undefined, 2), [1, 2]);
  });
  it('Spaces, Duplikate, Sortierung', () => {
    assert.deepEqual(PI.parsePageRange(' 5 , 2-3, 2', 6), [2, 3, 5]);
  });
  it('gedrehter Bereich wird normalisiert', () => {
    assert.deepEqual(PI.parsePageRange('3-1', 5), [1, 2, 3]);
  });
  it('Out-of-Range wird geclampt/ignoriert', () => {
    assert.deepEqual(PI.parsePageRange('0,2,99', 3), [2]);
    assert.deepEqual(PI.parsePageRange('2-99', 3), [2, 3]);
  });
  it('ungültige Tokens tolerant ignorieren', () => {
    assert.deepEqual(PI.parsePageRange('abc,,2-, -,4', 5), [4]);
    assert.deepEqual(PI.parsePageRange('abc', 5), []);
  });
  it('total<=0 -> []', () => {
    assert.deepEqual(PI.parsePageRange('1-3', 0), []);
    assert.deepEqual(PI.parsePageRange('', 0), []);
  });
});

describe('pages-import/offline-fallback', () => {
  it('enthält Kennsatz „PDF-Hintergrund offline nicht ladbar"', () => {
    const html = PI.offlinePdfFallbackHtml('abenteuer.pdf', 2);
    assert.match(html, /PDF-Hintergrund offline nicht ladbar/);
    assert.match(html, /abenteuer\.pdf/);
  });
  it('Status-Text nennt Fortschritt', () => {
    assert.match(PI.pdfImportStatus(2, 7, 'a.pdf'), /2\/7/);
  });
});
