'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const GNZip = require('../js/gnzip.js');
const GoodNotes = require('../js/goodnotes.js');
const GNFolder = require('../js/gn-folder.js');
const Folders = require('../js/folders.js');
const { makeZip } = require('./fixtures/make-zip.js');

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
  assert.equal(plan.unsupported, 1);
});

test('gn-folder: Pfadnormalisierung und Dateilimit', () => {
  assert.equal(GNFolder.normalizePath('./A\\B/../C/x.goodnotes'), 'A/C/x.goodnotes');
  assert.deepEqual(GNFolder.planArchive({ '/A//B/x.goodnotes': 1 }).files[0].folderPath, ['A', 'B']);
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
