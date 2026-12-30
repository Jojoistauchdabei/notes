/* Import und Export ganzer Dateien: Original und Port bekommen dieselben Attrappen fuer Bild,
 * Leinwand, PDF und Archive; verglichen werden Buecher, Statuszeilen und Meldungen.
 *   node tests/fuzz-app-transfer.cjs [Faelle] [Saat] */
const { load, firstDiff } = require('./pair.cjs');
const path = require('path'), fs = require('fs'), vm = require('vm'), repo = require('./pair.cjs').repo;
const N = +(process.argv[2] || 3000);
let rnd = +(process.argv[3] || 5) * 7919 + 1; const r = (n) => (rnd = (rnd * 48271) % 2147483647) % n, pick = (a) => a[r(a.length)];
const names = ['Heft.goodnotes', 'Ordner.zip', 'Bild.PNG', 'foto.jpg', 'Skript.pdf', 'Blatt.docx', 'Tab.xlsx', 'Folie.pptx', 'Seite.html', 'alt.htm', 'Notiz.txt', 'x.md', 'Daten.csv', 'film.mov', 'ohne', 'Grafik.idml', 'Über 😀 & <x>.pdf', 'a.b.zip', 'plan.json'];
class Img { set src(u) { this._s = u; const f = this.files.get(u) || { w: 300, h: 200 }; this.width = this.naturalWidth = f.w; this.height = this.naturalHeight = f.h; queueMicrotask(() => (f.broken ? this.onerror?.() : this.onload?.())); } get src() { return this._s; } }
(async () => {
  const books = [{ id: 'z', title: 'Ziel', kind: 'notebook', paper: 'dots-a4', updatedAt: 1, folderId: null, pages: [{ id: 'p', strokes: [], texts: [], images: [], bg: null }] }];
  const patch = process.env.BREAK && ((src) => { const [a, b] = process.env.BREAK.split('=>'); if (!src.includes(a)) throw new Error('Stelle fehlt'); return src.replace(a, b); });
  const pair = [load(false, { books }), load(true, { books, patch })];
  const seen = {}; let now = null;
  for (const t of pair) {
    await t.settle(); const { g, env } = t, urls = new Map(); let nr = 0;
    env.lines = [];
    g.setSaveStatus = (s) => env.lines.push('Status ' + s); g.alert = (s) => env.lines.push('Meldung ' + s); g.renderAll = g.renderLibrary = g.showLibrary = g.renderImgLayer = () => {};
    g.console.warn = (...a) => env.lines.push('Warnung ' + a.map((x) => x?.message || x).join(' '));
    g.Image = class extends Img { constructor() { super(); this.files = urls; } };
    g.URL = Object.assign(function (...a) { return new URL(...a); }, { createObjectURL: (f) => { const u = 'u:' + nr++; urls.set(u, f.pic || f.parts?.[0]?.pic || { w: 300, h: 200 }); return u; }, revokeObjectURL() {} });
    g.Blob = class { constructor(parts) { this.parts = parts; } };
    g.File = class { constructor(parts, name) { Object.assign(this, parts[0], { name, parts }); this.size = parts[0].size ?? 5; } async arrayBuffer() { return this.parts[0].buffer || new ArrayBuffer(4); } };
    g.FileReader = class { readAsDataURL(b) { this.result = b.url; queueMicrotask(() => this.onload()); } readAsText(f) { this.result = f.text; queueMicrotask(() => this.onload()); } };
    const el = Object.getPrototypeOf(t.el('x')); el.toBlob = function (f) { const n = this.width; f({ url: `data:image/jpeg;${n}x${this.height}`, arrayBuffer: async () => new ArrayBuffer(n) }); }; el.toDataURL = function (type, q) { const len = Math.max(4, Math.round(this.width * this.height * (q || 1) * (this.heavy || 1) / 4) * 4); return 'data:' + type + ',' + 'A'.repeat(Math.min(len, 9e6)) + (this.width % 3 ? '=' : ''); };
    Object.assign(g.GrimoireStore, { putDataUrl: async (u) => 'blob:' + u.slice(0, 40), dataUrl: async (u) => u, inlineBook: async (b) => JSON.parse(JSON.stringify(b)) });
    g.gnGetPdfPageCount = async () => { if (now.pdf === 'kaputt') throw new Error('offline'); return now.pdf; };
    g.gnRenderPdfPage = async (_b, no) => { if (no === now.badPage) throw new Error('Seite <kaputt> & "so"'); return 'data:pdf' + no; };
    g.gnRenderPdfDocumentPages = async (_b, n, f) => { for (let i = 0; i < n; i++) { if (i + 1 === now.badPage) throw new Error('x'.repeat(r2(now.badPage))); await f(i, 'data:hg' + i); } };
    const r2 = (n) => 170 + n * 5;
    g.GoodNotes = { ...g.GoodNotes, parseDocument: (_m, title) => { if (now.gnBad) throw new Error(now.gnBad); return JSON.parse(JSON.stringify({ title: now.gnTitle && title, pages: now.gn, stats: now.stats })); }, mapPage: (p) => ({ strokes: p.s, texts: p.texts }) };
    const zip = async () => now.members; g.GNZip = { readZip: async () => { const m = {}; for (const k of now.inner) m[k] = { length: 9, 0: 0x25, 1: 0x50, pic: { w: 50, h: 40 } }; return m; }, readZipFile: async () => ({ entries: Object.fromEntries(now.inner.map((k) => [k, { crc: 1, uSize: 2 }])), readEntry: async () => ({ length: 5, 0: 1, pic: { w: 60, h: 70, broken: now.badPage === 1 } }) }) };
    g.GNFolder = require(path.join(repo, 'js/gn-folder.js'));
    g.CraftNotebookImport = { kind: (n) => (/\.(idml|psd)$/i.test(n) ? 'x' : null), convert: async (f) => (now.badPage === 1 ? { image: new g.File([{ pic: { w: 10, h: 10 } }], 'b.png'), note: 'als Bild' } : { sections: [{ title: 'S', text: 'Text ä' }], note: 'als Text' }) };
    g.FederwerkDialog = { ...g.FederwerkDialog, prompt: async (q) => { env.lines.push('Frage ' + q); return now.answer; }, confirm: async () => true };
    g.PagesImport.officeSections = (k) => [{ title: k, text: 'Absatz 1\nAbsatz 2' }]; g.PagesImport.htmlToText = (s) => 'html:' + s;
    g.download = (name, text) => env.lines.push('Datei ' + name + ' ' + String(text).slice(0, 300));
    g.FederwerkPdfWorkspace = { buildPdf: (p) => JSON.stringify(p.map((x) => [x.width, x.height])) };
  }
  const gnPage = () => ({ s: Array.from({ length: r(3) }, (_, i) => ({ id: 's' + i, points: [] })), dim: pick([null, { w: 300, h: 400 }]), texts: Array.from({ length: r(3) }, () => ({ x: 0.1, y: 0.2, html: 'T' })), images: Array.from({ length: r(2) }, () => ({ ie: { x: 1, y: 2, w: 3 }, bytes: { pic: { w: r(3000), h: r(3000), broken: !r(5) } }, mime: 'image/png' })) });
  const file = () => ({ name: pick(names), size: pick([10, 1000, 10, 1000, 33 * 1048576, 70 * 1048576, 1.2e9, 129 * 1048576, 300 * 1048576]), pic: { w: pick([1, 100, 1601, 5000, 20000]), h: pick([1, 99, 3000, 20000]), broken: !r(9) }, type: '', buffer: new TextEncoder().encode(pick(['Hallo ä', '<b>x</b>', 'Zeile\n\nzwei'])).buffer });
  const actions = {
    dokumente: () => { const list = Array.from({ length: 1 + r(3) }, file); return (g) => g.importDocumentsAsPages({ target: { files: list.map((f) => new g.File([f], f.name)) } }); },
    goodnotes: () => { const list = Array.from({ length: 1 + r(3) }, () => ({ ...file(), name: pick(['a.goodnotes', 'b.zip', 'C & <d>.goodnotes']) })); return (g) => g.importGoodNotes({ target: { files: list.map((f) => new g.File([f], f.name)) } }); },
    pdf: () => { const f = file(); return (g) => g.importPdfAsPages({ target: { files: [new g.File([f], f.name)] } }); },
    pdfHeft: () => { const f = { ...file(), name: 'Skript.PDF' }; return (g) => g.importPdfWorkspace({ target: { files: [new g.File([f], f.name)] } }); },
    bilder: () => { const list = Array.from({ length: 1 + r(3) }, file); return (g) => g.importImageAsPage({ target: { files: list.map((f) => new g.File([f], f.name)) } }); },
    overlay: () => { const f = file(); return (g) => g.importImage({ target: { files: [new g.File([f], f.name)] } }); },
    json: () => { const list = Array.from({ length: 1 + r(3) }, () => ({ name: pick(['a.json', 'ä.json', '']), size: pick([5, 5, 5, 2e8]), text: pick(['{"title":"A","pages":[{}]}', '[{"title":"B","pages":[]},{"title":"C","pages":[{"size":{"w":500,"h":500}}]}]', 'kaputt', '{"folders":[{"name":"Neu"}],"books":[{"pages":[]}]}', '{"x":1}']) })); return (g) => g.importAllJSON({ target: { files: list } }); },
    waehlen: () => (g) => { if (!g.state.books.some((b) => b.id === 'q')) g.state.books.push({ id: 'q', title: 'Quelle „ä“', pages: [{ id: 'q1', strokes: [], texts: [], images: [], bg: null }, { id: 'q2', strokes: [], texts: [], images: [], bg: null }] }, { id: 'q9', title: '', pages: [] }); return g.openDocImportDialog(0); },
    anhang: () => { const w = 1 + r(4000), h = 1 + r(4000), heavy = pick([1, 3, 30]); return (g, t) => { const c = t.el('leinwand'); c.width = w; c.height = h; c.heavy = heavy; Object.getPrototypeOf(c).heavy = heavy; try { const a = g.federwerkCanvasAttachment(c, 'x.png'); return [a.filename, a.base64.length]; } finally { delete Object.getPrototypeOf(c).heavy; } }; },
    export: () => (g) => { g.exportAllJSON(); g.exportGoodNotes('z'); return g.exportPdfWorkspace(); },
  };
  let bad = 0;
  for (let i = 0; i < N && bad < 5; i++) {
    const kind = pick(Object.keys(actions)), run = actions[kind]();
    now = { pdf: pick([0, 1, 3, 3, 7, 201, 250, 'kaputt']), badPage: r(6), answer: pick(['', '', '1', '2', '1–2', '1-3,5', '99', 'x', null, '1-250']), gn: Array.from({ length: r(4) }, gnPage), gnBad: pick([null, null, null, null, 'defekt']), gnTitle: r(2), stats: { pdfBg: !!r(2), texts: r(3), shapes: r(3) },
      inner: pick([['index.notes.pb', 'schema.pb', 'attachments/x'], ['word/document.xml', '[Content_Types].xml'], ['xl/workbook.xml'], ['ppt/presentation.xml'], ['a.pdf', 'b/c.png', '__MACOSX/a.pdf', 'd.zip', 'e.psd', 'f.txt'], ['x/Heft.goodnotes', 'y.jpeg', 'z.webp', 'n.mov'], ['nix.bin'], Array.from({ length: 45 }, (_, k) => k + '.png'), []]) };
    const out = [];
    for (const t of pair) {
      const { g, env } = t; env.lines.length = 0;
      if (g.state.books.length > 12 || i % 40 === 0) { g.state.books = JSON.parse(JSON.stringify(books)); g.state.folders = []; g.__set((x) => { x.split.panes[0] = { bookId: 'z', pageId: 'p' }; x.split.enabled = false; x.split.active = 0; }); }
      const before = g.setTimeout; g.setTimeout = (f, ms) => (ms ? before(f, ms) : (setImmediate(f), 0));
      let v; try { v = await run(g, t); } catch (e) { v = 'Fehler ' + e.message; }
      for (let k = 0; k < 25; k++) await new Promise((ok) => setImmediate(ok)); g.setTimeout = before; t.tick(1);
      out.push(JSON.stringify([v === undefined ? null : v, env.lines, g.state.books, g.state.folders, t.get().split]));
      if (t === pair[0]) for (const l of env.lines) { const k = kind + ': ' + l.replace(/[\d„“].*/s, '').slice(0, 40); seen[k] = (seen[k] || 0) + 1; }
      env.log.length = 0;
    }
    const d = firstDiff(...out); if (d) { bad++; console.log('ABWEICHUNG', kind, i, JSON.stringify(now).slice(0, 200), d); }
  }
  console.log(bad ? 'ABWEICHUNGEN ' + bad : `identisch: ${N} Importe und Exporte`);
  if (process.env.SEEN) console.log(seen);
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
