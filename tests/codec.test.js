'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const B = require('./build-gn.js');
const GNZip = require('../js/gnzip.js');
const GoodNotes = require('../js/goodnotes.js');
const I = GoodNotes._internals;

describe('wire', () => {
  it('delimited roundtrip', () => {
    const f = B.delimited([B.msg([[1, 2, B.str('hi')], [3, 0, 42]]), B.msg([[7, 5, 1.5]])]);
    const recs = I.decodeDelimited(f);
    assert.equal(recs.length, 2);
    assert.equal(recs[0].fields[0].v.toString(), 'hi');
    assert.equal(recs[1].fields[0].v >>> 0, 0x3fc00000);
  });
  it('fixed32 float', () => {
    const m = I.decodeMessage(B.msg([[1, 5, 0.5], [2, 0, 7]]));
    assert.equal(m.fields[0].v >>> 0, 0x3f000000);
  });
  it('kaputte bytes werfen', () => {
    assert.throws(() => I.decodeMessage(Buffer.from([0xff, 0xff])));
  });
});

describe('lz4/apple', () => {
  it('literals roundtrip', () => {
    const raw = Buffer.from('tpl\0hello world, das ist tinte');
    const blob = B.bv41(raw);
    const { bytes, consumed } = I.decodeAppleLz4(blob);
    assert.equal(Buffer.from(bytes).toString(), raw.toString());
    assert.equal(consumed, blob.length); // inkl. bv4$
  });
  it('abgeschnitten wirft', () => {
    assert.throws(() => I.decodeAppleLz4(Buffer.from('bv41')));
  });
});

describe('tpl', () => {
  it('schema1 roundtrip', () => {
    const P = (x, y) => [B.f32bits(x), B.f32bits(y)];
    const tpl = B.tplEncode('vuA(v)A(S(uu))A(S(uuuu))vA(f)',
      [0, B.f32bits(2.5), [1], [P(100, 200)], [[...P(100, 200), ...P(150, 250)]], 0, [1.0]]);
    const img = I.decodeTpl(tpl);
    assert.equal(img.format, 'vuA(v)A(S(uu))A(S(uuuu))vA(f)');
    assert.equal(img.values.length, 7);
    const { groups, width } = I.extractPoints(img);
    assert.equal(width, 2.5);
    assert.equal(groups.length, 1);
    assert.deepEqual(groups[0].map(p => [p.x, p.y]), [[100, 200], [150, 250]]);
  });
  it('falscher magic wirft', () => {
    assert.throws(() => I.decodeTpl(Buffer.from('xxxx')));
  });
});

describe('zip', () => {
  it('stored roundtrip + mehrere dateien', async () => {
    const z = B.zipStore([['a.txt', Buffer.from('hallo')], ['n/b.bin', Buffer.from([1, 2, 3])]]);
    const out = await GNZip.readZip(new Uint8Array(z));
    assert.deepEqual(Object.keys(out).sort(), ['a.txt', 'n/b.bin']);
    assert.equal(Buffer.from(out['a.txt']).toString(), 'hallo');
    assert.deepEqual(Array.from(out['n/b.bin']), [1, 2, 3]);
  });
});
