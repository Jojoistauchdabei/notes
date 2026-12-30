/* Zeiten an der Grenze zu Blood. Oben: portierte Stellen, Original gegen Blood. Unten: Stellen, die in
 * JavaScript bleiben. "Grenze" ist dort die Untergrenze jeder Blood-Fassung: packen, uebergeben und
 * Ergebnisobjekte bauen, ohne die Rechnung selbst. Ist sie langsamer als JS, lohnt kein Port. */
const path = require('path'), K = require('./fuzzkit.cjs'), { line } = K, B = require('../host/bridge.js');
const orig = (m) => require(path.join(__dirname, '../.repo/js', m + '.js')), host = (m) => require('../host/' + m + '.js');
const mid = (fn, k) => { const t = []; for (let i = 0; i < k; i++) { const a = performance.now(); fn(); t.push(performance.now() - a); } return t.sort((a, b) => a - b)[k >> 1] * 1000; };
/* Kleine Aufrufe gebuendelt, damit die Uhr aufloest. */
function row(name, js, other, { k = 40, times = 1, what = 'Blood ' } = {}) {
  const many = (f) => () => { for (let i = 0; i < times; i++) f(); }, a = many(js), b = many(other);
  mid(a, k); mid(b, k);
  const x = Math.min(mid(a, k), mid(b, 0) || Infinity, mid(a, k)) / times, y = Math.min(mid(b, k), mid(b, k)) / times;
  console.log(name.padEnd(52), 'JS', x.toFixed(2).padStart(10), 'us  ', what, y.toFixed(2).padStart(10), 'us  ', (y / x).toFixed(1) + 'x');
}
const bytes = (a) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength), send = (a) => B.callBytes(959, a); // liest nur drei Zahlen, vor jeder Textwandlung
const pts = (strokes) => { const a = new Float64Array(strokes.reduce((n, s) => n + 1 + 3 * s.points.length, 0)); let i = 0; for (const s of strokes) { a[i++] = s.points.length; for (const p of s.points) { a[i++] = p.x; a[i++] = p.y; a[i++] = p.p; } } return a; };

console.log('-- portiert');
{
  // Abgleich zweier Tabs mit 300 Buechern, jedes zehnte dort geaendert
  const values = new Map(), books = () => Array.from({ length: 300 }, (_, i) => ({ id: 'b' + i, title: 'Buch ' + i, updatedAt: 5, pages: [] }));
  globalThis.localStorage = { getItem: (k) => values.get(k) ?? null, setItem: (k, v) => values.set(k, v), removeItem() {} };
  const go = (S) => { let at = 10; const mine = { books: books() }; return () => { const other = books(); at += 10; other.forEach((b, i) => { if (i % 10 === 0) b.updatedAt = at; }); values.set('grimoire-dnd-v1', JSON.stringify({ books: other, savedAt: Date.now() + at })); values.set('grimoire-saved-at', String(Date.now() + at)); S.mergeOtherTab(mine); }; };
  row('Tabs zusammenfuehren, 300 Buecher', go(orig('store')), go(host('store')));
  const [PA, PB] = [orig('pages-import'), host('pages-import')], [GA, GB] = [orig('goodnotes')._internals, host('goodnotes')._internals], s = { w: 1000, h: 750 };
  row('Seitenformat beschriften', () => PA.formatLabel(s), () => PB.formatLabel(s), { times: 500 });
  row('Offline-Hinweis', () => PA.offlinePdfFallbackHtml('a.pdf', 3), () => PB.offlinePdfFallbackHtml('a.pdf', 3), { times: 500 });
  row('GoodNotes-Massstab', () => GA.pageExportScale({ size: s }), () => GB.pageExportScale({ size: s }), { times: 500 });
  const eight = Float64Array.of(0, 0, 1200, 800, 100, 300, 400, 340, 520, 90);
  let sink = 0;
  row('Leiste, Raster, Folie: ein Aufruf mit 10 Zahlen', () => { sink += Math.max(8, Math.min(eight[4] + eight[6] / 2 - eight[8] / 2, eight[2] - eight[8] - 8)); }, () => { sink += B.callBytes(957, bytes(eight)).length; }, { times: 2000 });
}
{
  const doc = JSON.stringify({ body: Array.from({ length: 800 }, (_, i) => ({ kind: 'para', text: 'Ein Absatz mit etwas Text Nummer ' + i, props: { style: i % 9 ? '' : 'Heading1' }, runs: [{ len: 10, props: { bold: true } }, { len: 30, props: {} }] })) }), [OA, OB] = [orig('office-bridge'), host('office-bridge')];
  row('fromDocJson, 800 Absaetze', () => OA.fromDocJson(doc), () => OB.fromDocJson(doc));
}
console.log('-- bleibt in JavaScript');
{
  const strokes = Array.from({ length: 1500 }, (_, i) => ({ id: 's' + i, tool: 'pen', size: 3, color: '#000', points: line(40, i % 60, i / 60) }));
  const P = host('pages-import'), L = orig('laser');
  // Die Punkte behalten fremde Felder, also muss auch eine Blood-Fassung jeden kopieren.
  row('retargetStrokes, 60000 Punkte', () => P.retargetStrokes(strokes, { w: 1000, h: 1414 }, { w: 1414, h: 1000 }), () => { const a = pts(strokes); send(bytes(a)); let i = 0; strokes.map((s) => { i++; return Object.assign({}, s, { points: s.points.map((p) => { const q = Object.assign({}, p, { x: a[i], y: a[i + 1] }); i += 3; return q; }) }); }); }, { what: 'Grenze' });
  let sink = 0; const one = Float64Array.of(300, 700);
  row('laser alphaFor', () => { sink += L.alphaFor(300, 700); }, () => { sink += send(bytes(one)).length; }, { times: 2000, what: 'Grenze' });
  const Paper = host('paper-templates'), size = { w: 1000, h: 1414 }, Pen = host('pencil'), ev = { pointerType: 'pen', buttons: 1, button: 0 };
  row('paper sanitizeSize', () => { sink += Paper.sanitizeSize(size).w; }, () => { sink += send(bytes(Float64Array.of(size.w, size.h))).length; }, { times: 2000, what: 'Grenze' });
  row('pencil shouldInkForPointer', () => { sink += Pen.shouldInkForPointer(ev, null); }, () => { sink += send(bytes(one)).length; }, { times: 2000, what: 'Grenze' });
  // Transparenz: 1600x1600 Bildpunkte, alle deckend (laengster Fall)
  const rgba = new Uint8Array(1600 * 1600 * 4).fill(255);
  row('detectCanvasAlpha, 2,56 Megapixel', () => { for (let i = 3; i < rgba.length; i += 4) if (rgba[i] < 250) return; }, () => send(rgba), { k: 15, what: 'Grenze' });
  const ch = new Float32Array(16000 * 60);
  row('Whisper: Mono mischen, 1 min Stereo', () => { const m = new Float32Array(ch.length); for (let c = 0; c < 2; c++) for (let i = 0; i < m.length; i++) m[i] += ch[i] / 2; return m; }, () => { send(bytes(ch)); send(bytes(ch)); return new Float32Array(ch.length); }, { k: 15, what: 'Grenze' });
  const docs = Array.from({ length: 200 }, (_, i) => ({ title: 'Notiz ' + i, source: 'Lorem ipsum dolor sit amet '.repeat(700) })), needle = 'kommt nicht vor';
  row('md-editor filteredDocs, 200 x 19 KB', () => docs.filter((d) => d.title.toLowerCase().indexOf(needle) >= 0 || d.source.toLowerCase().indexOf(needle) >= 0), () => { for (const d of docs) send(d.source); }, { k: 15, what: 'Grenze' });
  // Hier zaehlt das Lesen des JSON in Blood: Operation 573 liest es ganz und rechnet dann nichts.
  const parse = (s) => B.callText(573, s);
  const env = JSON.stringify({ f: 'ago', sec: 1, v: 1, pages: [{ id: 'p', strokes: strokes.slice(0, 500), texts: [], images: [] }] }), S = host('appwrite-sync');
  row('parseEnvelope, 20000 Punkte', () => S.parseEnvelope(env), () => { parse(env); JSON.parse(env); }, { k: 15, what: 'Grenze' });
  void sink;
}
