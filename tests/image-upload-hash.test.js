'use strict';
// uploadEntry gegen den echten Server; nur der Bild-Codec des Browsers ist ersetzt.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'federwerk-upload-'));
Object.assign(process.env, {
  FW_DATA_DIR: tmp, FW_FILES_DIR: path.join(tmp, 'files'), FW_ARCHIVE_DIR: path.join(tmp, 'archive'),
  FW_APP_DIR: tmp, FW_SESSION_SECRET: 'test-only',
});
const { server } = require('../server/index.js');
const api = require('../js/api.js');
const F = require('../js/appwrite-files.js');

const realFetch = globalThis.fetch;
const bild = (size, fill) => new Uint8Array(size).fill(fill);
let uploads = 0;

async function roundtrip(bytes, mime) {
  const hash = await F.sha256Hex(bytes);
  const r = await F.uploadEntry(hash, bytes, mime);
  const back = await F.downloadEntry(hash);
  assert.ok(Buffer.from(back.bytes).equals(Buffer.from(bytes)), 'Download weicht vom Original ab');
  assert.equal(back.mime, mime);
  assert.equal(r.size, bytes.length);
}

describe('Bild-Upload: Hash und Bytes passen zusammen', () => {
  before(async () => {
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    globalThis.location = { search: '?api=http://127.0.0.1:' + server.address().port };
    let cookie = '';
    globalThis.fetch = async (url, opts) => {
      if (opts.method === 'POST' && url.endsWith('/api/files')) uploads++;
      const r = await realFetch(url, { ...opts, headers: { ...opts.headers, cookie } });
      cookie = (r.headers.get('set-cookie') || cookie).split(';')[0];
      return r;
    };
    // Codec wie im Browser: ein großes Bild kommt kleiner wieder heraus.
    globalThis.createImageBitmap = async () => ({ width: 4000, height: 3000 });
    globalThis.document = { createElement: () => ({
      getContext: () => ({ drawImage() {}, getImageData: () => ({ data: new Uint8Array(4).fill(255) }) }),
      toBlob: (cb, type) => cb(new Blob([bild(1000, 9)], { type })),
    }) };
    globalThis.window = { FederwerkApi: api, FederwerkOptimize: require('../js/optimize.js') };
    await api.register('a@example.org', 'test-password-123', 'a');
  });
  after(() => {
    globalThis.fetch = realFetch;
    for (const k of ['location', 'createImageBitmap', 'document', 'window']) delete globalThis[k];
    server.close();
    server.closeAllConnections();
    require('../server/db.js').closeAll();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('großes JPEG und PNG kommen unverändert an und zurück', async () => {
    await roundtrip(bild(500 * 1024, 1), 'image/jpeg');
    await roundtrip(bild(500 * 1024, 2), 'image/png');
  });
  it('kleines Bild wie bisher, zweiter Upload ist Dedupe', async () => {
    globalThis.createImageBitmap = async () => ({ width: 300, height: 200 });
    const bytes = bild(5000, 3);
    await roundtrip(bytes, 'image/jpeg');
    assert.equal((await F.uploadEntry(await F.sha256Hex(bytes), bytes, 'image/jpeg')).dedup, true);
  });
  it('über dem Limit: klarer Fehler ohne Anfrage, knapp darunter nimmt der Server an', { timeout: 20000 }, async () => {
    const max = 64 * 1024 * 1024 - 4096;
    const big = bild(max + 1, 4);
    const hash = await F.sha256Hex(big);
    uploads = 0;
    await assert.rejects(F.uploadEntry(hash, big, 'image/jpeg'), e => e.status === 413 && /zu groß/.test(e.message));
    assert.equal(uploads, 0);
    await roundtrip(bild(max, 5), 'image/jpeg');
  });
});
