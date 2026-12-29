'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const P = require('../js/pencil.js');
const { drawStroke } = require('../js/inkdraw.js');

const approx = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

// localStorage-Mock (DOM-frei)
function memStore(initial) {
  const data = Object.assign({}, initial);
  return {
    getItem(k) { return Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null; },
    setItem(k, v) { data[k] = String(v); },
    _data: data,
  };
}

describe('Druck -> Strichbreite', () => {
  const width = (p) => {
    let w = 0;
    const ctx = { save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() { w = this.lineWidth; } };
    drawStroke(ctx, { color: '#000', size: 10, points: [{ x: 0, y: 0, p }, { x: 9, y: 0, p }] });
    return w;
  };
  it('schwacher Druck wird auf 0.5x geclampt', () => assert.ok(approx(width(0.01), 5), width(0.01)));
  it('p=0.5 und fehlender Druck (0) ergeben 0.8x', () => {
    assert.ok(approx(width(0.5), 8), width(0.5));
    assert.ok(approx(width(0), 8), width(0));
  });
  it('p=1 und mehr ergibt 1.25x', () => {
    assert.ok(approx(width(1), 12.5), width(1));
    assert.ok(approx(width(4), 12.5), width(4));
  });
});

describe('Punkte-Normalisierung', () => {
  it('p=0/unbekannt/NaN wird 0.5 (Fallback)', () => {
    assert.equal(P.normalizePoint({ x: 0, y: 0, p: 0 }).p, 0.5);
    assert.equal(P.normalizePressure(0), 0.5);
    assert.equal(P.normalizePressure(undefined), 0.5);
    assert.equal(P.normalizePressure(null), 0.5);
    assert.equal(P.normalizePressure(NaN), 0.5);
  });
  it('gültiges p bleibt, >1 wird auf 1 geclampt', () => {
    assert.equal(P.normalizePoint({ x: 1, y: 1, p: 0.7 }).p, 0.7);
    assert.equal(P.normalizePressure(2.5), 1);
  });
  it('x/y bleiben erhalten', () => {
    assert.deepEqual(P.normalizePoint({ x: 5, y: 7 }), { x: 5, y: 7, p: 0.5 });
  });
});

describe('Default-Stil (localStorage gemockt)', () => {
  it('get ohne Eintrag liefert Defaults', () => {
    assert.deepEqual(P.getTextDefault(memStore()), { fontSize: 17, color: '#2a1a0e', align: 'left' });
  });
  it('set/get Roundtrip unter Key grimoireTextDefault', () => {
    const s = memStore();
    const back = P.setTextDefault({ fontSize: 24, color: '#ff0000', align: 'center' }, s);
    assert.deepEqual(back, { fontSize: 24, color: '#ff0000', align: 'center' });
    assert.deepEqual(P.getTextDefault(s), { fontSize: 24, color: '#ff0000', align: 'center' });
    assert.equal(JSON.parse(s._data[P.TEXT_DEFAULT_KEY]).fontSize, 24);
  });
  it('ungültige Werte fallen auf Defaults zurück', () => {
    const s = memStore({ grimoireTextDefault: JSON.stringify({ fontSize: 'riesig', color: 'pink', align: 'diagonal' }) });
    assert.deepEqual(P.getTextDefault(s), { fontSize: 17, color: '#2a1a0e', align: 'left' });
  });
  it('kaputtes JSON liefert Defaults', () => {
    assert.deepEqual(
      P.getTextDefault(memStore({ grimoireTextDefault: '{defekt' })),
      { fontSize: 17, color: '#2a1a0e', align: 'left' }
    );
  });
  it('applyDefaultToBox überschreibt keine vorhandenen Felder', () => {
    const box = P.applyDefaultToBox({ id: 'a', fontSize: 30 }, { fontSize: 17, color: '#2a1a0e', align: 'left' });
    assert.equal(box.fontSize, 30);
    assert.equal(box.color, '#2a1a0e');
    assert.equal(box.align, 'left');
  });
  it('editorStyleFromComputed parst computed CSS (fontSize/color/align)', () => {
    assert.deepEqual(
      P.editorStyleFromComputed({ fontSize: '24px', color: 'rgb(255, 0, 0)', textAlign: 'center' }),
      { fontSize: 24, color: '#ff0000', align: 'center' }
    );
  });
});
