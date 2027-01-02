'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'js', 'appwrite-files.js'), 'utf8');
const F = require('../js/appwrite-files.js');

const H1 = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'; // sha256('abc')

describe('appwrite-files/datei', () => {
  it('ist ohne DOM ladbar und degradiert ohne Browser sauber', () => {
    assert.equal(F.loadConfig().base, '');
  });
});

describe('appwrite-files/mime', () => {
  it('normalisiert', () => {
    assert.equal(F.normalizeMime('image/JPG;foo=1'), 'image/jpeg');
  });
});

describe('appwrite-files/bytes', () => {
  it('sha256 stimmt (Vektor)', async () => {
    assert.equal(await F.sha256Hex(new TextEncoder().encode('abc')), H1);
  });
  it('dataUrl roundtrip', () => {
    const bytes = new TextEncoder().encode('abc');
    const du = 'data:image/jpeg;base64,' + F.bytesToBase64(bytes);
    const out = F.dataUrlToBytes(du);
    assert.equal(out.mime, 'image/jpeg');
    assert.deepEqual(Array.from(out.bytes), [97, 98, 99]);
  });
});

describe('appwrite-files/collect', () => {
  it('sammelt Hashes aus Büchern (dataURL, ohne Store)', async () => {
    const du = 'data:image/jpeg;base64,' + F.bytesToBase64(new TextEncoder().encode('abc'));
    const books = [{ pages: [{ images: [{ src: du }], bg: du }] }];
    const entries = await F.collectLocalEntries(books, null);
    assert.ok(entries[H1]);
    assert.equal(entries[H1].size, 3);
  });
  it('sammelt auch Karteikarten-Bilder', async () => {
    const du = 'data:image/png;base64,' + F.bytesToBase64(new TextEncoder().encode('abc'));
    const entries = await F.collectLocalEntries([{ pages: [], cards: [{ frontImg: null, backImg: du }] }], null);
    assert.deepEqual(Object.keys(entries), [H1]);
  });
  it('sammelt auch Audio-Refs und meldet defekte Refs', async () => {
    const du = 'data:audio/webm;base64,YWJj';
    const audio = await F.collectLocalEntries([{ pages: [{ audio: { src: du } }] }], null);
    assert.ok(audio[H1]);
    const errors = [];
    const entries = await F.collectLocalEntries([{ pages: [{ images: [{ src: 'kaputt' }] }] }], null, e => errors.push(e));
    assert.deepEqual(entries, {});
    assert.equal(errors.length, 1);
    assert.equal(errors[0].ref, 'kaputt');
  });
});

describe('appwrite-files/config-ls', () => {
  it('merkt sich nur noch Realtime, kein Bucket', () => {
    const mem = new Map();
    F._internals._setLsBackend({
      getItem: k => (mem.has(k) ? mem.get(k) : null),
      setItem: (k, v) => { mem.set(k, String(v)); },
    });
    try {
      const cfg = F.saveConfig({ realtime: true });
      assert.equal(cfg.realtime, true);
      // Leer bedeutet: gleicher Origin. js/api.js haelt die Basis.
      assert.equal(cfg.base, '');
      assert.equal(mem.get('federwerkRealtimeV1'), 'true', 'Realtime wird gemerkt');
    } finally {
      F._internals._resetLs();
    }
  });
});

it('bindet auch den eigenständigen Datei-Sync an den Bibliotheksbesitzer', async () => {
  const values = new Map();
  let user = 'alice', requests = 0;
  const api = { cfg: () => ({base:'https://qa.invalid'}), session: async () => ({id:user}),
    putFile: async () => { requests++; return {deduplicated:requests > 1}; } };
  const src = 'data:image/png;base64,YWJj';
  const ctx = { window: { FederwerkApi:api, state:{books:[{pages:[{images:[{src}]}]}]} },
    crypto, atob, localStorage: {
    getItem:k=>values.get(k), setItem:(k,v)=>values.set(k,v)
  }, module:{exports:{}} };
  require('node:vm').runInNewContext(SRC, ctx);
  const files = ctx.module.exports;
  assert.equal((await files.syncNow()).uploaded, 1);
  // Auch bekannte Dateien gehen hinaus, damit eine verlorene ersetzt wird.
  assert.equal((await files.syncNow()).upToDate, 1);
  user = 'bob';
  await assert.rejects(files.syncNow(), /anderen Konto/);
  assert.equal(requests, 2);
});

it('lädt genau die gehashten Bytes hoch, auch wenn ein Optimierer sie verkleinern könnte', async () => {
  const sent = [];
  const small = async () => ({ bytes: new Uint8Array([9]), mime: 'image/jpeg', optimized: true });
  const window = {
    FederwerkApi: { putFile: async (hash, mime, bytes) => { sent.push({ hash, mime, bytes }); return {}; } },
    FederwerkOptimize: { optimizeImageAdaptive: small, downscaleBytes: small, hasCanvas: () => true },
  };
  const ctx = { window, crypto, atob, createImageBitmap() {}, document: { createElement() {}, addEventListener() {} }, module: { exports: {} } };
  require('node:vm').runInNewContext(SRC, ctx);
  const bytes = new Uint8Array(400 * 1024).fill(7);
  const hash = await F.sha256Hex(bytes);
  await ctx.module.exports.uploadEntry(hash, bytes, 'image/png');
  assert.equal(sent[0].mime, 'image/png');
  assert.equal(await F.sha256Hex(sent[0].bytes), sent[0].hash);
});
