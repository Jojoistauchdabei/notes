// tests/gnzip-limits.test.js – Import-Härtung: Zip-Bombs, Bounds-Checks,
// __proto__-Einträge und abgeschnittene Central Directories.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const GNZip = require('../js/gnzip.js');
const { makeZip } = require('./fixtures/make-zip.js');

describe('gnzip/limits', () => {
  it('liest ein normales ZIP weiterhin', async () => {
    const zip = makeZip([
      { name: 'notes/notes.pb', data: 'hello' },
      { name: 'notes/', data: '' },
    ]);
    const out = await GNZip.readZip(zip);
    assert.equal(Buffer.from(out['notes/notes.pb']).toString('utf8'), 'hello');
  });

  it('verwirft __proto__/constructor-Einträge (kein Proto-Pollution)', async () => {
    const zip = makeZip([
      { name: '__proto__', data: '{"polluted":1}' },
      { name: 'constructor', data: 'x' },
      { name: 'ok.json', data: '{}' },
    ]);
    const out = await GNZip.readZip(zip);
    assert.equal(Object.getPrototypeOf(out), null);
    assert.equal(({}).polluted, undefined);
    assert.equal(out['ok.json'] instanceof Uint8Array, true);
  });

  it('verwirft Zip-Slip-Namen mit .. oder absolutem Pfad', async () => {
    const zip = makeZip([
      { name: '../../evil.txt', data: 'x' },
      { name: '/etc/passwd', data: 'x' },
      { name: 'notes/ok.txt', data: 'y' },
    ]);
    const out = await GNZip.readZip(zip);
    assert.deepEqual(Object.keys(out), ['notes/ok.txt']);
  });

  it('bricht bei Zip-Bomb (huge Kompressionsverhältnis) ab', async () => {
    const bomb = Buffer.alloc(24 * 1024 * 1024, 0);
    const zip = makeZip([{ name: 'big.bin', data: bomb }]);
    await assert.rejects(() => GNZip.readZip(zip), /Verdächtiges Kompressionsverhältnis|zu groß|Zip-Bomb/);
  });

  it('bricht bei zu vielen Eintraegen ab', async () => {
    const zip = makeZip([{ name: 'a.txt', data: 'x' }], { count: 5000 });
    await assert.rejects(() => GNZip.readZip(zip), /Zu viele Einträge/);
  });

  it('bricht bei abgeschnittenem Central Directory ab (kein RangeError)', async () => {
    const zip = makeZip([{ name: 'a.txt', data: 'x' }], { cdOff: 5 });
    await assert.rejects(() => GNZip.readZip(zip), /ZIP:/);
  });

  it('meldet kaputte Container sauber als Fehler', async () => {
    await assert.rejects(() => GNZip.readZip(new Uint8Array([1, 2, 3])), /ZIP: Datei zu klein|EOCD/);
  });
});

it('rejects forged declared ZIP lengths before accepting content', async () => {
  const zip = makeZip([{ name: 'a.txt', data: 'hello', store: true }]);
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const cd = view.getUint32(zip.length - 22 + 16, true);
  view.setUint32(cd + 24, 1, true);
  await assert.rejects(() => GNZip.readZip(zip), /Eintragsgröße/);
});

// ZIP64: 32-Bit-Felder tragen Sentinels, die Werte stehen im Extra Field.
function makeZip64(data, name = 'notes/a.pb', extraTag = 1) {
  const nb = Buffer.from(name);
  const lh = Buffer.alloc(30);
  lh.writeUInt32LE(0x04034b50, 0);
  lh.writeUInt16LE(nb.length, 26);
  const extra = Buffer.alloc(4 + 2 + 4 + 24);
  extra.writeUInt16LE(0x5455, 0); extra.writeUInt16LE(2, 2); // fremdes Feld davor
  extra.writeUInt16LE(extraTag, 6); extra.writeUInt16LE(24, 8);
  extra.writeBigUInt64LE(BigInt(data.length), 10);
  extra.writeBigUInt64LE(BigInt(data.length), 18);
  extra.writeBigUInt64LE(0n, 26);
  const ch = Buffer.alloc(46);
  ch.writeUInt32LE(0x02014b50, 0);
  for (const o of [20, 24, 42]) ch.writeUInt32LE(0xffffffff, o);
  ch.writeUInt16LE(nb.length, 28); ch.writeUInt16LE(extra.length, 30);
  const local = Buffer.concat([lh, nb, data]), cd = Buffer.concat([ch, nb, extra]);
  const end64 = Buffer.alloc(56);
  end64.writeUInt32LE(0x06064b50, 0);
  end64.writeBigUInt64LE(1n, 32);
  end64.writeBigUInt64LE(BigInt(cd.length), 40);
  end64.writeBigUInt64LE(BigInt(local.length), 48);
  const loc = Buffer.alloc(20);
  loc.writeUInt32LE(0x07064b50, 0);
  loc.writeBigUInt64LE(BigInt(local.length + cd.length), 8);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0xffff, 10); eocd.writeUInt32LE(0xffffffff, 12); eocd.writeUInt32LE(0xffffffff, 16);
  return new Uint8Array(Buffer.concat([local, cd, end64, loc, eocd]));
}

describe('gnzip/zip64', () => {
  const data = Buffer.from('zip64-inhalt');
  it('beide Leser lösen ZIP64-Sentinels auf', async () => {
    const zip = makeZip64(data);
    const members = await GNZip.readZip(zip);
    assert.deepEqual(Buffer.from(members['notes/a.pb']), data);
    const archive = await GNZip.readZipFile(new Blob([zip]));
    assert.deepEqual(Buffer.from(await archive.readEntry('notes/a.pb')), data);
  });
  it('fehlende ZIP64-Daten sind ein Fehler, unsichere Namen werden vorher übersprungen', async () => {
    const broken = makeZip64(data, 'notes/a.pb', 2);
    await assert.rejects(() => GNZip.readZip(broken), /ZIP64: Eintragsdaten fehlen/);
    await assert.rejects(() => GNZip.readZipFile(new Blob([broken])), /ZIP64: Eintragsdaten fehlen/);
    const unsafe = makeZip64(data, '../a.pb', 2);
    assert.deepEqual(Object.keys(await GNZip.readZip(unsafe)), []);
    assert.deepEqual(Object.keys((await GNZip.readZipFile(new Blob([unsafe]))).entries), []);
  });
});
