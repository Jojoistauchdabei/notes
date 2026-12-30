/* Faellt das WASM mitten im Betrieb aus, muss Geschriebenes trotzdem gesichert werden und der
 * Nutzer es erfahren. NODE_PATH=… CHROMIUM_PATH=… node tests/crash.cjs */
const { chromium } = require('playwright'), http = require('http'), fs = require('fs'), path = require('path');
const root = path.join(__dirname, '../build/app'), mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.wasm': 'application/wasm' };
let bad = 0; const ok = (n, c, x = '') => { if (!c) bad++; console.log((c ? '  OK   ' : '  FAIL ') + n + (c ? '' : ' -> ' + x)); };
let block = false;
const srv = http.createServer((q, s) => { const u = q.url.split('?')[0], f = path.join(root, u === '/' ? 'index.html' : u); if ((block && /\.wasm$/.test(u)) || !fs.statSync(f, { throwIfNoEntry: false })?.isFile()) { s.writeHead(404); return s.end(); } s.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(s); }).listen(0, async () => {
  const U = `http://127.0.0.1:${srv.address().port}/`, b = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH }), ctx = await b.newContext({ serviceWorkers: 'block' });
  // Echter Trap-Weg: die Exporte der Instanz werfen auf Zuruf wie nach `unreachable`.
  await ctx.addInitScript(() => { const real = WebAssembly.instantiateStreaming.bind(WebAssembly); WebAssembly.instantiateStreaming = async (...a) => { const r = await real(...a), e = r.instance.exports; return { module: r.module, instance: { exports: { ...e, fw_call: (...x) => { if (window.__trap) throw new WebAssembly.RuntimeError('unreachable'); return e.fw_call(...x); } } } }; }; });
  let p = await ctx.newPage(); await p.goto(U); await p.evaluate(() => window.federwerkReady);
  const id = await p.evaluate(async () => { const k = newBook('Absturz'); state.books.push(k); await persistNow(); await flushLibraryBeforeSwitch(); openBookView(k.id); return k.id; });
  await p.evaluate(() => { window.__trap = true; });
  const said = await p.evaluate(async (id) => {
    const k = state.books.find((x) => x.id === id); k.pages[0].texts.push({ id: 'neu', x: .1, y: .1, html: 'nach dem Absturz' }); k.updatedAt = Date.now();
    try { persistNow(); } catch (e) { return 'geworfen: ' + e.message; } await flushLibraryBeforeSwitch().catch(() => {}); await new Promise((r) => setTimeout(r, 300)); return document.getElementById('statusSave')?.textContent;
  }, id);
  console.log('       Anzeige: ' + said);
  const box = await p.locator('#viewBook canvas').first().boundingBox().catch(() => null);
  if (box) { await p.mouse.move(box.x + 80, box.y + 80); await p.mouse.down(); await p.mouse.move(box.x + 160, box.y + 120, { steps: 6 }); await p.mouse.up(); await p.waitForTimeout(700); }
  const warned = await p.evaluate(() => document.body.innerText.match(/[^\n]*(neu laden|abgestürzt|Fehler)[^\n]*/i)?.[0] || '');
  await p.close(); p = await ctx.newPage(); await p.goto(U); await p.evaluate(() => window.federwerkReady);
  const back = await p.evaluate((id) => { const k = state.books.find((x) => x.id === id); return { t: k?.pages[0].texts.map((t) => t.html), s: k?.pages[0].strokes.length }; }, id);
  ok('Text nach dem Ausfall ist gesichert', back.t?.includes('nach dem Absturz'), JSON.stringify(back)); console.log('       Strich nach dem Ausfall gesichert: ' + back.s);
  ok('Nutzer wird gewarnt', !!warned, 'keine Meldung');
  // Offener Texteditor: geaenderter Text kommt als reiner Text in die Box, ohne ausfuehrbares HTML.
  const reopen = async (page = '') => { await p.close(); p = await ctx.newPage(); await p.goto(U + page); await p.evaluate(() => window.federwerkReady); };
  const crash = () => p.evaluate(async () => { window.__trap = true; try { FederBlood.callText(1, ''); } catch { /* gewollt */ } for (let i = 0; i < 50 && !document.getElementById('bloodCrash'); i++) await new Promise((r) => setTimeout(r, 50)); return document.getElementById('bloodCrash')?.innerText || ''; });
  await reopen(); await p.evaluate((id) => { openBookView(id); openTextEditorForBox('neu'); }, id);
  await p.locator('#editorContent').fill('offen <b>getippt</b>'); let shown = await crash();
  ok('Meldung nennt gespeicherte Notizen', /sind gespeichert/.test(shown), shown);
  await reopen(); let html = await p.evaluate((id) => state.books.find((x) => x.id === id).pages[0].texts.find((t) => t.id === 'neu').html, id);
  ok('offener Texteditor ist gesichert', html === 'offen &lt;b&gt;getippt&lt;/b&gt;', html);
  const oid = await p.evaluate(async () => { const b = FederwerkOfficeDoc.create('doc', 'Brief'); b.office.blocks = [{ id: 'a', type: 'h1', html: 'bleibt <b>fett</b>' }, { id: 'b', type: 'p', html: 'alt' }]; state.books.push(b); await persistNow(); await flushLibraryBeforeSwitch(); FederwerkOfficeWriter.openBook(b.id); return b.id; });
  await p.locator('[data-block-id=b]').evaluate((n) => { n.innerHTML = 'neu<div>zweite</div>'; }); await crash();
  await reopen(); const blocks = await p.evaluate((id) => state.books.find((x) => x.id === id).office.blocks.map((b) => b.type + ':' + b.html), oid);
  ok('offenes Office-Dokument ist gesichert', JSON.stringify(blocks) === JSON.stringify(['h1:bleibt <b>fett</b>', 'p:neu<br>zweite']), JSON.stringify(blocks));
  // Zweiter Tab hat dasselbe Buch geaendert, waehrend hier Blood ausfaellt: beide Fassungen bleiben.
  await reopen(); const other = await ctx.newPage(); await other.goto(U); await other.evaluate(() => window.federwerkReady);
  await p.evaluate((id) => { const k = state.books.find((x) => x.id === id); k.title = 'im ersten Tab'; k.updatedAt = Date.now() + 1; drawing = {}; }, id); // mitten im Strich uebernimmt der Tab noch nichts
  await other.evaluate(async (id) => { const k = state.books.find((x) => x.id === id); k.title = 'im zweiten Tab'; k.updatedAt = Date.now(); await persistNow(); await flushLibraryBeforeSwitch(); state.books.push(newBook('nur dort')); await persistNow(); await flushLibraryBeforeSwitch(); }, id);
  await p.waitForTimeout(500); shown = await crash(); await other.close(); await reopen(); const titles = await p.evaluate(() => state.books.map((b) => b.title));
  ok('zwei Tabs: Speichern klappt ohne Blood', /sind gespeichert/.test(shown), shown);
  ok('zwei Tabs: keine Fassung verloren', ['im ersten Tab', 'im zweiten Tab', 'nur dort'].every((t) => titles.some((x) => x.startsWith(t))), JSON.stringify(titles));
  await reopen('md.html'); await p.waitForSelector('#mdLive *'); await p.waitForTimeout(300);
  await p.locator('#mdLive').evaluate((n) => { const d = document.createElement('p'); d.textContent = 'noch nicht gelesen'; n.append(d); n.dispatchEvent(new Event('input', { bubbles: true })); });
  shown = await crash(); ok('Markdown-Seite meldet den Ausfall', /sind gespeichert/.test(shown), shown);
  await reopen('md.html'); const docs = await p.evaluate(() => FederwerkMarkdownStore.list());
  ok('Markdown: zuletzt Getipptes ist gerettet, das Original unveraendert', docs.length === 2 && docs.some((d) => /gerettet/.test(d.title) && /noch nicht gelesen/.test(d.source)), JSON.stringify(docs.map((d) => [d.title, d.source.length])));
  await p.close(); block = true; p = await ctx.newPage(); await p.goto(U); await p.waitForTimeout(1200);
  ok('Start ohne WASM zeigt eine Meldung', /konnte nicht starten/.test(await p.evaluate(() => document.body.innerText)));
  block = false; await p.reload(); await p.evaluate(() => window.federwerkReady);
  ok('danach startet die App mit allen Daten', await p.evaluate((id) => state.books.some((x) => x.id === id), id));
  await b.close(); srv.close(); process.exit(bad ? 1 : 0);
});
