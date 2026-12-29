'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const O = require('../js/optimize.js');

describe('optimize/maße', () => {
  it('scaledSize skaliert nie hoch', () => {
    assert.deepEqual(O.scaledSize(3200, 2000, 1600), { w: 1600, h: 1000, scale: 0.5 });
    assert.deepEqual(O.scaledSize(100, 80, 1600), { w: 100, h: 80, scale: 1 });
  });
});

describe('optimize/rdp', () => {
  const line = [];
  for (let i = 0; i <= 20; i++) line.push({ x: i * 10, y: 0, p: 0.5 });
  it('kollineare Linie kollabiert auf Endpunkte', () => {
    const out = O.simplifyPoints(line, 1);
    assert.deepEqual(out.map((p) => p.x), [0, 200]);
  });
  it('epsilon 0 behält alles (nach Dedupe)', () => {
    assert.equal(O.simplifyPoints(line, 0).length, 21);
  });
  it('Spitze bleibt erhalten', () => {
    const pts = [{ x: 0, y: 0 }, { x: 50, y: 50 }, { x: 100, y: 0 }];
    assert.equal(O.simplifyPoints(pts, 1).length, 3);
    assert.equal(O.simplifyPoints(pts, 100).length, 2);
  });
  it('Duplikate fliegen raus, Pressure bleibt dran', () => {
    const pts = [
      { x: 0, y: 0, p: 0.1 }, { x: 0, y: 0, p: 0.9 },
      { x: 10, y: 0, p: 0.5 }, { x: 20, y: 0, p: 0.7 },
    ];
    const out = O.simplifyPoints(pts, 1);
    assert.equal(out.length, 2);
    assert.equal(out[0].p, 0.1); // erstes Original-Objekt, kein Neubau
    assert.equal(out[1].p, 0.7);
  });
  it('Array-Punkte [x,y] werden unterstützt', () => {
    const out = O.simplifyPoints([[0, 0], [5, 0], [10, 0]], 1);
    assert.deepEqual(out, [[0, 0], [10, 0]]);
  });
  it('epsilonForPenSize skaliert mit Stiftstärke', () => {
    assert.ok(O.epsilonForPenSize(9) > O.epsilonForPenSize(2));
    assert.ok(O.epsilonForPenSize(3) >= 0.75);
  });
  it('simplifyBookStrokes mutiert + zählt', () => {
    const book = {
      pages: [{ strokes: [{ size: 3, points: line.map((p) => ({ ...p })) }] }],
    };
    const r = O.simplifyBookStrokes(book);
    assert.equal(r.strokes, 1);
    assert.equal(r.removed, 19);
    assert.equal(book.pages[0].strokes[0].points.length, 2);
  });
});

describe('optimize/groesse', () => {
  it('formatBytes de-Format', () => {
    assert.equal(O.formatBytes(512), '512 B');
    assert.match(O.formatBytes(2048), /KB/);
  });
});

describe('optimize/adaptiv-mock', () => {
  // Simulierter Decoder/Encoder ganz ohne Canvas/DOM.
  const fakeDecode = async () => ({ width: 3200, height: 2000, close() {} });
  const mkEncode = (log) => async (canvas, mime, q) => {
    log.push({ mime, q });
    const bytes = new Uint8Array(Math.round(500000 * (q || 0.8))); // monoton in q, q0 darüber Target
    return { bytes, mime };
  };
  it('skaliert + sucht Qualität unter Target', async () => {
    const log = [];
    const big = new Uint8Array(500000).fill(7);
    const out = await O.optimizeImageAdaptive(big, 'image/jpeg', {
      decode: fakeDecode,
      encode: mkEncode(log),
      detectAlpha: () => true,
      draw: () => ({ canvas: {}, ctx: null }),
    });
    assert.equal(out.optimized, true);
    assert.equal(out.mime, 'image/jpeg');
    assert.equal(out.w, 1600);
    assert.ok(out.bytes.length < big.length);
    assert.ok(log.length > 1); // Binary Search hat iteriert
  });
  it('transparentes Bild ohne WebP-Encoder bleibt Original statt JPEG', async () => {
    // Safari: toBlob('image/webp') liefert PNG, hier größer als das Original.
    const orig = new Uint8Array(400000).fill(7);
    const mimes = [];
    const out = await O.optimizeImageAdaptive(orig, 'image/png', {
      decode: async () => ({ width: 1000, height: 800 }),
      encode: async (canvas, mime) => {
        mimes.push(mime);
        return mime === 'image/jpeg'
          ? { bytes: new Uint8Array(1000), mime }
          : { bytes: new Uint8Array(500000), mime: 'image/png' };
      },
      detectAlpha: () => false,
      draw: () => ({ canvas: {}, ctx: {} }),
    });
    assert.equal(out.optimized, false);
    assert.equal(out.mime, 'image/png');
    assert.equal(out.bytes, orig);
    assert.ok(!mimes.includes('image/jpeg'));
  });
  it('einzelner transparenter Pixel verhindert JPEG', async () => {
    const data = new Uint8ClampedArray(1000 * 800 * 4).fill(255);
    data[4 * 1234 + 3] = 0;
    const out = await O.optimizeImageAdaptive(new Uint8Array(400000), 'image/png', {
      decode: async () => ({ width: 1000, height: 800 }),
      encode: async (canvas, mime) => ({ bytes: new Uint8Array(1000), mime }),
      draw: () => ({ canvas: {}, ctx: { getImageData: () => ({ data }) } }),
    });
    assert.equal(out.mime, 'image/webp');
  });
  it('kleine Datei bleibt unangetastet', async () => {
    let calls = 0;
    const out = await O.optimizeImageAdaptive(new Uint8Array(1000), 'image/jpeg', {
      decode: async () => { calls++; return { width: 100, height: 80 }; },
      encode: async () => { calls++; return null; },
      draw: () => ({}),
    });
    assert.equal(out.optimized, false);
    assert.equal(out.reason, 'small');
    assert.equal(calls, 1); // nur decode, kein encode
  });
  it('ohne deps (Node, kein Canvas) degradiert sauber', async () => {
    const out = await O.optimizeImageAdaptive(new Uint8Array([1, 2, 3]), 'image/jpeg');
    assert.equal(out.optimized, false);
    assert.equal(out.reason, 'no-canvas');
  });
});
