'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const zlib = require('node:zlib');
const GNZip = require('../js/gnzip.js');
const { zipStore } = require('./build-gn.js');

const app = fs.readFileSync(path.join(__dirname, '../js/app.js'), 'utf8');
function section(start, end) {
  const a = app.indexOf('function ' + start + '('), b = app.indexOf('function ' + end + '(', a);
  assert.ok(a >= 0 && b > a, start);
  return app.slice(app.startsWith('async ', a - 6) ? a - 6 : a, b).replace(/async\s*$/, '');
}

// zipStore schreibt keine Prüfsummen; echte Archive haben sie im Zentralverzeichnis.
function zip(files) {
  const out = zipStore(files);
  let p = out.readUInt32LE(out.length - 6);
  for (const [name, data] of files) {
    out.writeUInt32LE(zlib.crc32(data), p + 16);
    p += 46 + Buffer.byteLength(name);
  }
  return out;
}

function setup() {
  let clock = 1000, id = 0;
  const ctx = vm.createContext({
    console, Uint8Array, setTimeout: fn => setImmediate(fn), File: class { constructor(parts, name) { this.parts = parts; this.name = name; } },
    Date: { now: () => ++clock },
    state: { books: [], folders: [] },
    IMPORT_LIMITS: { pdf: 1e9, image: 1e9, goodnotes: 1e9 },
    uid: () => 'id' + (++id),
    newPage: () => ({ id: 'page' + (++id), strokes: [], texts: [], images: [], bg: null }),
    GNZip, GNFolder: require('../js/gn-folder.js'), GrimoireFolders: require('../js/folders.js'),
    // Das innere GoodNotes-Archiv trägt hier nur seinen Titel.
    GoodNotes: { parseDocument: members => ({ title: Buffer.from(members.title).toString(), pages: [{}], stats: { pdfBg: true } }) },
    buildBookFromGN: async doc => ({
      book: { id: ctx.uid(), title: doc.title, updatedAt: ctx.Date.now(), folderId: null, pages: [ctx.newPage()] },
      pdfBytes: new Uint8Array(1),
    }),
    gnRenderPdfDocumentPages: async (bytes, n, onPage) => { for (let i = 0; i < n; i++) await onPage(i, 'data:image/png;base64,AA=='); },
    importPdfAsNewPages: async () => [ctx.newPage()],
    gnImageToDataURL: async bytes => 'data:image/png;base64,' + Buffer.from(bytes).toString('base64'),
    GrimoireStore: { putDataUrl: async url => url },
    stripHtml: html => html, paneBookId: () => null, renderAll() {}, persistSoon() {}, persistNow() {},
    ensureFoldersLocal() {}, setSaveStatus() {},
  });
  vm.runInContext(section('gnStorePdfBackground', 'gnRenderPdfPageLazy') +
    section('buildBookFromArchivePdf', 'importGoodNotes'), ctx);
  return {
    books: () => ctx.state.books,
    ctx,
    async run(name, files) {
      const file = new File([zip(files)], name);
      const result = await ctx.importGoodNotesFolderArchive(file, await GNZip.readZipFile(file));
      assert.deepEqual([...result.failures], []);
      return result;
    },
  };
}
const gn = title => zipStore([['title', Buffer.from(title)]]);

test('ZIP-Import lässt ein vorhandenes Buch mit gleichem Titel und Ordner unberührt', async () => {
  const t = setup();
  const own = { id: 'own', title: 'Mathe', folderId: null, updatedAt: 1, pages: [{ id: 'p', strokes: [{ id: 's' }] }] };
  for (const name of ['Mathe.png', 'Mathe.pdf']) {
    t.books().splice(0, Infinity, own);
    await t.run('a.zip', [[name, Buffer.from('x')]]);
    assert.equal(t.books().length, 2, name);
    assert.ok(t.books().includes(own), name);
  }
});

test('gleicher innerer Titel in einem Ordner ergibt zwei Bücher', async () => {
  const t = setup();
  const result = await t.run('a.zip', [['A/eins.goodnotes', gn('Heft')], ['A/zwei.goodnotes', gn('Heft')]]);
  assert.equal(result.imported, 2);
  assert.equal(t.books().length, 2);
});

test('erneuter Import derselben Datei ersetzt nur unbearbeitete Bücher', async () => {
  const t = setup();
  const files = [['Bild.png', Buffer.from('x')], ['Heft.goodnotes', gn('Heft')], ['Scan.pdf', Buffer.from('y')]];
  await t.run('a.zip', files);
  const ids = t.books().map(b => b.id).sort();
  await t.run('a.zip', files);
  assert.deepEqual(t.books().map(b => b.id).sort(), ids);

  const edited = t.books().find(b => b.title === 'Heft');
  edited.pages[0].strokes.push({ id: 's' });
  edited.updatedAt = t.ctx.Date.now();
  await t.run('a.zip', files);
  assert.equal(t.books().length, 4);
  assert.ok(t.books().includes(edited));
});

test('ein anderes Archiv oder geänderter Inhalt ersetzt nichts', async () => {
  const t = setup();
  await t.run('a.zip', [['Bild.png', Buffer.from('x')]]);
  await t.run('b.zip', [['Bild.png', Buffer.from('x')]]);
  await t.run('a.zip', [['Bild.png', Buffer.from('z')]]);
  assert.equal(t.books().length, 3);
});

test('Bearbeitung während der PDF-Hintergründe bleibt als Bearbeitung erkennbar', async () => {
  const t = setup();
  t.ctx.GrimoireStore.putDataUrl = async url => { t.books()[0].updatedAt = t.ctx.Date.now(); return url; };
  await t.run('a.zip', [['Heft.goodnotes', gn('Heft')]]);
  await t.run('a.zip', [['Heft.goodnotes', gn('Heft')]]);
  assert.equal(t.books().length, 2);
});
