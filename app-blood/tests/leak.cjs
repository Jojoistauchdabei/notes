/* Verliert die App bei langer Benutzung Handles oder WASM-Speicher? Zaehlt offene std.hot-Boxen
 * ueber die Bruecke. NODE_PATH=… CHROMIUM_PATH=… node tests/leak.cjs [runden] */
const { chromium } = require('playwright'), http = require('http'), fs = require('fs'), path = require('path');
const root = path.join(__dirname, '../build/app'), N = +(process.argv[2] || 400);
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.wasm': 'application/wasm' };
const srv = http.createServer((q, s) => { const u = q.url.split('?')[0], f = path.join(root, u === '/' ? 'index.html' : u); if (!fs.statSync(f, { throwIfNoEntry: false })?.isFile()) { s.writeHead(404); return s.end(); } s.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(s); }).listen(0, async () => {
  const b = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH }), p = await b.newPage(), errors = [];
  p.on('pageerror', (e) => errors.push(e.message)); await p.goto(`http://127.0.0.1:${srv.address().port}/`); await p.evaluate(() => window.federwerkReady);
  // Freie Plaetze messen: Boxen oeffnen, bis keine mehr geht, und alle wieder schliessen.
  const free = () => p.evaluate(() => { const h = []; try { for (;;) h.push(FederBlood.callText(500, 'toasts')); } catch { /* voll */ } for (const x of h) FederBlood.callText(502, x); return h.length; });
  await p.evaluate(async () => { for (let i = 0; i < 6; i++) { const k = newBook('Buch ' + i); for (let j = 0; j < 5; j++) k.pages.push(newPage()); state.books.push(k); } await persistNow(); });
  const round = (n) => p.evaluate(async (n) => {
    for (let i = 0; i < n; i++) {
      const k = state.books[i % state.books.length]; openBookView(k.id); addPage(); undo(); redo(); undo();
      k.pages[0].strokes.push({ id: uid(), tool: 'pen', color: '#000', size: 3, points: Array.from({ length: 30 }, (_, j) => ({ x: j * 9, y: i % 900, p: .5 })) });
      GrimoireInkIndex.searchBooks(state.books, 'buch ' + i % 7); await persistNow(); if (i % 20 === 0) await new Promise((r) => setTimeout(r));
    }
  }, n);
  await round(30); const start = await free(); await round(N); const end = await free();
  console.log(`freie Plaetze: ${start} -> ${end} nach ${N} Runden; Fehler: ${errors.length ? [...new Set(errors)].slice(0, 3).join(' | ') : 'keine'}`);
  await b.close(); srv.close(); process.exit(errors.length || start - end > 5 ? 1 : 0);
});
