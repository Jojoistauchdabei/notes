'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const GNZip = require('../js/gnzip.js');
const GoodNotes = require('../js/goodnotes.js');
const GNFolder = require('../js/gn-folder.js');
const Folders = require('../js/folders.js');

function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (~c) >>> 0;
}
function makeZip(entries) {
  const locals = [], central = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data || '', 'utf8');
    const comp = zlib.deflateRawSync(data);
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(name.length, 26);
    locals.push(lh, name, comp);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(offset, 42);
    central.push(ch, name);
    offset += 30 + name.length + comp.length;
  }
  const cd = Buffer.concat(central);
  const body = Buffer.concat([...locals, cd]);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(body.length - cd.length, 16);
  return new Uint8Array(Buffer.concat([body, eocd]));
}

test('gn-folder: Ordnerstruktur planen, Metadaten ignorieren, Arten erkennen', () => {
  const members = {
    'Schule/Mathe/Notizen.goodnotes': Buffer.from('x'),
    'Schule/Mathe/Anhang/Scan.PDF': Buffer.from('y'),
    'Schule/Bilder/foto.JPG': Buffer.from('z'),
    'Schule/leer.txt': Buffer.from('nope'),
    '__MACOSX/Schule/._Notizen.goodnotes': Buffer.from('meta'),
    '.DS_Store': Buffer.from('meta'),
    'Schule/.versteckt/a.goodnotes': Buffer.from('meta'),
  };
  const plan = GNFolder.planArchive(members);
  assert.deepEqual(plan.files.map(f => [f.path, f.kind, f.folderPath, f.title]), [
    ['Schule/Bilder/foto.JPG', 'image', ['Schule', 'Bilder'], 'foto'],
    ['Schule/Mathe/Anhang/Scan.PDF', 'pdf', ['Schule', 'Mathe', 'Anhang'], 'Scan'],
    ['Schule/Mathe/Notizen.goodnotes', 'goodnotes', ['Schule', 'Mathe'], 'Notizen'],
  ]);
  assert.ok(plan.folders.includes('Schule'));
  assert.ok(plan.folders.includes('Schule/Mathe/Anhang'));
  assert.ok(!plan.folders.some(f => f.includes('__MACOSX') || f.includes('.versteckt')));
  assert.ok(plan.ignored >= 3);
  assert.equal(plan.unsupported, 1);
});

test('gn-folder: Pfadnormalisierung und Dateilimit', () => {
  assert.equal(GNFolder.normalizePath('./A\\B/../C/x.goodnotes'), 'A/C/x.goodnotes');
  assert.deepEqual(GNFolder.dirSegments('/A//B/x.goodnotes'), ['A', 'B']);
  assert.throws(() => GNFolder.planArchive({ 'a.goodnotes': 1, 'b.pdf': 1 }, { maxFiles: 1 }), /zu viele/);
});

test('gn-folder: verschachtelte Ordner wiederverwenden und Buchordner liefern', () => {
  const folders = [];
  const id1 = GNFolder.ensureFolderPath(Folders, folders, ['Schule', 'Mathe']);
  const id2 = GNFolder.ensureFolderPath(Folders, folders, ['Schule', 'Mathe']);
  const id3 = GNFolder.ensureFolderPath(Folders, folders, ['Schule', 'Physik']);
  assert.equal(id1, id2, 'gleicher Pfad wird wiederverwendet');
  assert.notEqual(id1, id3);
  assert.equal(folders.filter(f => f.name === 'Schule').length, 1);
  assert.equal(folders.find(f => f.name === 'Mathe').parentId, folders.find(f => f.name === 'Schule').id);
  assert.equal(GNFolder.ensureFolderPath(Folders, folders, []), null);
});

test('gn-folder: GoodNotes-Ordner-ZIP mit verschachtelter .goodnotes-Datei', async () => {
  const sample = fs.readFileSync(path.join(__dirname, 'fixtures', 'Notizen.goodnotes'));
  const outer = makeZip([
    { name: 'Schule/Mathe/Notizen.goodnotes', data: sample },
    { name: '__MACOSX/Schule/._Notizen.goodnotes', data: Buffer.from('x') },
  ]);
  const members = await GNZip.readZip(outer);
  const plan = GNFolder.planArchive(members);
  assert.equal(plan.files.length, 1);
  assert.deepEqual(plan.files[0].folderPath, ['Schule', 'Mathe']);
  const inner = await GNZip.readZip(new Uint8Array(plan.files[0].bytes));
  const doc = GoodNotes.parseDocument(inner, plan.files[0].title);
  assert.equal(doc.pages.length, 2);
  assert.equal(plan.files[0].title, 'Notizen');
});

test('gn-folder: ZIP-Range-Reader liest Einträge ohne das Archiv als Ganzes zu entpacken', async () => {
  const sample = fs.readFileSync(path.join(__dirname, 'fixtures', 'Notizen.goodnotes'));
  const outer = makeZip([{ name: 'Schule/Mathe/Notizen.goodnotes', data: sample }]);
  const archive = await GNZip.readZipFile(new Blob([outer]));
  assert.deepEqual(Object.keys(archive.entries), ['Schule/Mathe/Notizen.goodnotes']);
  const bytes = await archive.readEntry('Schule/Mathe/Notizen.goodnotes');
  assert.deepEqual(Buffer.from(bytes), sample);
});

test('gn-folder: verschachtelter GoodNotes-Import mappt alle Seiten ohne ungültige Koordinaten', async () => {
  const sample = fs.readFileSync(path.join(__dirname, 'fixtures', 'Notizen.goodnotes'));
  const outer = makeZip([
    { name: 'InfoQ1/Mathe/Notizen.goodnotes', data: sample },
  ]);
  const members = await GNZip.readZip(outer);
  const item = GNFolder.planArchive(members).files[0];
  const inner = await GNZip.readZip(new Uint8Array(item.bytes));
  const doc = GoodNotes.parseDocument(inner, item.title);

  assert.equal(doc.pages.length, 2);
  let mappedStrokes = 0;
  let mappedTexts = 0;
  for (const page of doc.pages) {
    const mapped = GoodNotes.mapPage(page);
    mappedStrokes += mapped.strokes.length;
    mappedTexts += mapped.texts.length;
    for (const stroke of mapped.strokes) {
      assert.ok(stroke.points.length > 0);
      for (const point of stroke.points) {
        assert.ok(Number.isFinite(point.x) && Number.isFinite(point.y));
      }
    }
    for (const text of mapped.texts) {
      assert.ok(Number.isFinite(text.x) && Number.isFinite(text.y));
      assert.equal(typeof text.html, 'string');
    }
  }
  assert.ok(mappedStrokes > 0);
  assert.ok(mappedTexts > 0);
});

test('gn-folder: vorhandener Klausur2-Batch verarbeitet jede GoodNotes-Datei', async (t) => {
  const archiveRoot = '/home/jonas/.t3/scratch/2026-12-06-home-jonas-downloads-klausur2-zip-bacf6d1a/klausur2/Klausur2';
  if (!fs.existsSync(archiveRoot)) {
    t.skip('Klausur2-Export nicht in dieser Umgebung vorhanden');
    return;
  }
  const files = [];
  const visit = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (/\.goodnotes$/i.test(entry.name)) files.push(full);
    }
  };
  visit(archiveRoot);
  assert.equal(files.length, 17, 'erwartet alle 17 entpackten Dokumente aus dem Ordnerexport');
  for (const file of files) {
    const members = await GNZip.readZip(new Uint8Array(fs.readFileSync(file)));
    const doc = GoodNotes.parseDocument(members, path.basename(file, '.goodnotes'));
    assert.ok(doc.pages.length > 0, path.relative(archiveRoot, file) + ': keine Seiten');
    for (const page of doc.pages) {
      const mapped = GoodNotes.mapPage(page);
      for (const stroke of mapped.strokes) {
        assert.ok(stroke.points.length > 0, path.relative(archiveRoot, file) + ': leerer Strich');
        for (const point of stroke.points) {
          assert.ok(Number.isFinite(point.x) && Number.isFinite(point.y), path.relative(archiveRoot, file) + ': ungültige Koordinate');
        }
      }
      for (const text of mapped.texts) {
        assert.ok(Number.isFinite(text.x) && Number.isFinite(text.y), path.relative(archiveRoot, file) + ': ungültige Textposition');
      }
    }
  }
});
