/* Zeit und Spitzenspeicher gegen das Original, je Fall und Fassung ein eigener Prozess.
 *   node --expose-gc tests/bench-import.cjs            alle Faelle
 * Zeit = bester von drei Laeufen; Speicher = hoechstes RSS waehrend des ersten Laufs ueber dem Stand davor. */
const path = require('path'), fs = require('fs'), os = require('os'), zlib = require('zlib'), { spawnSync } = require('child_process');
const load = (v, m) => require(path.join(__dirname, v === 'JS' ? '../.repo/js' : '../host', m + '.js'));
const JSG = () => load('JS', 'goodnotes');
let rnd = 9; const r = (n) => (rnd = (rnd * 48271) % 2147483647) % n;
const noise = (n) => { const b = Buffer.alloc(n); for (let i = 0; i < n; i++) b[i] = i % 64 < 40 ? 65 + r(6) : r(256); return b; };
const line = (n) => { let x = r(500), y = r(700); return Array.from({ length: n }, () => ({ x: x += (r(100) - 45) / 20, y: y += (r(100) - 50) / 20 })); };
const id = (i) => 'aaaaaaaa-bbbb-4ccc-8ddd-' + String(i).padStart(12, '0');
function files() { // 40 Seiten mit je 250 Strichen zu 60 Punkten (~10 MB), 20 MB PDF, 20 MB Bilder
  const I = JSG()._internals, out = []; let n = 1;
  for (let p = 0; p < 40; p++) out.push(['notes/' + id(n++), I.wdelimited(Array.from({ length: 250 }, () => I.strokeRecord(id(n++), line(60), '#112233', 2, 1)))]);
  const pdf = noise(20e6); pdf.write('%PDF-1.4 /MediaBox [0 0 595 842]'); out.push(['attachments/' + id(n++), pdf]);
  const png = noise(20e6); png.set([0x89, 0x50, 0x4e, 0x47]); out.push(['attachments/' + id(n++), png]);
  return out;
}
function deflated(list) { // wie writeZip, aber komprimiert
  const I = JSG()._internals, parts = [], cen = []; let off = 0;
  for (const [name, data] of list) {
    const z = zlib.deflateRawSync(data), nb = Buffer.from(name), l = Buffer.alloc(30), c = Buffer.alloc(46);
    l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(nb.length, 26); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(8, 10);
    c.writeUInt32LE(z.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(nb.length, 28); c.writeUInt32LE(off, 42);
    parts.push(l, nb, z); cen.push(c, nb); off += 30 + nb.length + z.length;
  }
  const cd = Buffer.concat(cen), e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(list.length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16);
  return new Uint8Array(Buffer.concat([...parts, cd, e]));
}
const LIM = { maxEntry: 1 << 30, maxTotal: 1536 << 20 };
const dir = path.join(os.tmpdir(), 'fw-bench-' + process.getuid());
const file = (n) => new Uint8Array(fs.readFileSync(path.join(dir, n)));
const CASES = {
  'sha256, 50 MB': (v) => { const f = load(v, 'sha256'), d = file('gespeichert.goodnotes'); return () => f(d); },
  'readZip deflate, 50 MB': (v) => { const Z = load(v, 'gnzip'), d = file('deflate.goodnotes'); return () => Z.readZip(d, LIM); },
  'readZip gespeichert, 50 MB': (v) => { const Z = load(v, 'gnzip'), d = file('gespeichert.goodnotes'); return () => Z.readZip(d, LIM); },
  'parseDocument, 600 000 Punkte': (v) => { const Z = load(v, 'gnzip'), G = load(v, 'goodnotes'), d = file('gespeichert.goodnotes'); let m; return async () => { m ||= await Z.readZip(d, LIM); return G.parseDocument(m, 'x'); }; },
  'Import ganz (ZIP, lesen, mapPage)': (v) => { const Z = load(v, 'gnzip'), G = load(v, 'goodnotes'), d = file('deflate.goodnotes'); return async () => { const x = G.parseDocument(await Z.readZip(d, LIM), 'x'); for (const p of x.pages) G.mapPage(p); }; },
  'exportGoodNotes, 600 000 Punkte + 15 MB Bilder': (v) => { const G = load(v, 'goodnotes'); const img = 'data:image/png;base64,' + noise(15e6).toString('base64'); const b = { title: 'x', pages: Array.from({ length: 40 }, (_, i) => ({ strokes: Array.from({ length: 250 }, () => ({ points: line(60), color: '#123456', size: 3, tool: 'pen' })), texts: [], images: i ? [] : [{ src: img, x: 0, y: 0, w: 1 }] })) }; return () => G.exportGoodNotes(b); },
  'simplifyBookStrokes, 600 000 Punkte': (v) => { const O = load(v, 'optimize'); const p = Array.from({ length: 10000 }, () => ({ size: 3, points: line(60) })); return () => O.simplifyBookStrokes({ pages: Array.from({ length: 40 }, (_, i) => ({ strokes: p.slice(i * 250, i * 250 + 250) })) }); },
  'xlsx, 10 MB Blatt': (v) => { const I = load(v, 'pages-import'); const s = Buffer.from(Array.from({ length: 15000 }, (_, i) => `<row r="${i}"><c r="A${i}" s="${'1'.repeat(600)}"><v>${i}</v></c><c r="B${i}" t="s"><v>1</v></c></row>`).join('')); const m = { 'xl/workbook.xml': 1, 'xl/sharedStrings.xml': Buffer.from('<si><t>a</t></si><si><t>b</t></si>'), 'xl/worksheets/sheet1.xml': s }; return () => I.officeSections('xlsx', m); },
  'htmlToText, 5 MB': (v) => { const I = load(v, 'pages-import'); const h = '<div class="x"><p>Hallo &amp; <b>Welt</b></p><script>a<b</script></div>\n'.repeat(70000); return () => I.htmlToText(h); },
  'plainText Office, 5 MB': (v) => { const D = load(v, 'office-doc'); const b = { office: { kind: 'doc', blocks: Array.from({ length: 20000 }, () => ({ html: '<p>Hallo &amp; <b>Welt</b> und mehr</p>'.repeat(6) })) } }; return () => D.plainText(b); },
  'fromDocJson, 20 000 Absaetze': (v) => { const O = load(v, 'office-bridge'); const j = JSON.stringify({ body: Array.from({ length: 20000 }, () => ({ kind: 'para', text: 'Größe und mehr Text hier', runs: [{ len: 8, props: { bold: true } }, { len: 19, props: {} }] })) }); return () => O.fromDocJson(j); },
  'toSheetJson, 50 000 Zellen': (v) => { const O = load(v, 'office-bridge'); const c = {}; for (let i = 0; i < 50000; i++) c[O.spalteZuBuchstaben(i % 50) + (1 + Math.floor(i / 50))] = { v: i % 3 ? i / 7 : 'Text ' + i }; return () => O.toSheetJson({ office: { sheets: [{ name: 'x', cells: c }] } }); },
};
/* WASM-Speicher mitlesen, ohne die Bruecke zu aendern. */
let memory = null; const Real = WebAssembly.Instance;
WebAssembly.Instance = function (m, i) { const x = new Real(m, i); memory = x.exports.memory; return x; };
const rss = () => Number(/VmHWM:\s+(\d+)/.exec(fs.readFileSync('/proc/self/status', 'utf8'))[1]) / 1024;
if (process.argv[2] === 'kind') (async () => {
  const go = CASES[process.argv[4]](process.argv[3]); global.gc?.();
  const before = process.memoryUsage().rss / 1048576; let peak = before, best = Infinity;
  try { fs.writeFileSync('/proc/self/clear_refs', '5'); } catch { /* Hoechststand laesst sich nicht zuruecksetzen */ }
  for (let i = 0; i < 3; i++) { const t = performance.now(); await go(); best = Math.min(best, performance.now() - t); if (!i) peak = rss(); }
  console.log(JSON.stringify([best, peak - before, memory ? memory.buffer.byteLength / 1048576 : 0]));
})(); else {
  fs.mkdirSync(dir, { recursive: true });
  const list = files(); console.log('Archiv:', (list.reduce((n, [, d]) => n + d.length, 0) / 1e6).toFixed(1), 'MB'); fs.writeFileSync(path.join(dir, 'gespeichert.goodnotes'), JSG()._internals.writeZip(list)); fs.writeFileSync(path.join(dir, 'deflate.goodnotes'), deflated(list));
  for (const c of Object.keys(CASES)) {
    const [a, b] = ['JS', 'Blood'].map((v) => { const p = spawnSync(process.execPath, ['--expose-gc', __filename, 'kind', v, c], { encoding: 'utf8' }); try { return JSON.parse(p.stdout); } catch { return [NaN, NaN, p.stderr.slice(0, 300)]; } });
    console.log(c.padEnd(48), 'JS', a[0].toFixed(0).padStart(6), 'ms', a[1].toFixed(0).padStart(5), 'MB | Blood', b[0].toFixed(0).padStart(6), 'ms', b[1].toFixed(0).padStart(5), 'MB, davon WASM', isNaN(b[0]) ? b[2] : b[2].toFixed(0) + ' MB');
  }
  fs.rmSync(dir, { recursive: true });
}
