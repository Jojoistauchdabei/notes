/* Blood-App auf Blood-Server, im echten Browser: Konto, Notizbuch, Strich, Text, Sync auf
 * ein zweites Geraet, Neustart ohne Netz.
 *   NODE_PATH=… CHROMIUM_PATH=… node tests/e2e.cjs <server-binary> [dist-ordner] */
const { chromium } = require('playwright'), { spawn } = require('child_process'), fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fwe2e-')), port = 19100 + Math.floor(Math.random() * 400), U = `http://127.0.0.1:${port}`;
const app = path.join(dir, 'app'); fs.mkdirSync(path.join(dir, 'files')); fs.mkdirSync(app); fs.symlinkSync(path.resolve(process.argv[3] || path.join(__dirname, '../build/dist')), path.join(app, 'dist'));
const server = spawn(process.argv[2], [], { env: { ...process.env, FW_HOST: '127.0.0.1', FW_PORT: String(port), FW_DATA_DIR: path.join(dir, 'data'), FW_FILES_DIR: path.join(dir, 'files'), FW_APP_DIR: app }, stdio: ['ignore', 'ignore', 'inherit'] });
let bad = 0; const ok = (name, c, extra = '') => { if (!c) bad++; console.log((c ? '  OK   ' : '  FAIL ') + name + (c ? '' : ' -> ' + extra)); };
(async () => {
  await new Promise((r) => setTimeout(r, 800));
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  const errors = [];
  const device = async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } }), page = await ctx.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', (e) => errors.push(e.message)); page.on('console', (m) => m.type() === 'error' && !/401|404|favicon/.test(m.text()) && errors.push(m.text()));
    const t = Date.now(); await page.goto(U + '/'); await page.evaluate(() => window.federwerkReady); page.startMs = Date.now() - t;
    return { ctx, page };
  };
  const api = (page, method, p, body) => page.evaluate(async ([m, p, b]) => { const r = await fetch(p, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }); return { status: r.status, data: await r.json().catch(() => null) }; }, [method, p, body]);
  try {
    const a = await device();
    ok('App startet, WASM laeuft', await a.page.evaluate(() => (typeof FederBlood === 'undefined' || FederBlood.ready()) && typeof state === 'object'), '');
    console.log('       Start bis bereit: ' + a.page.startMs + ' ms');
    const who = { email: 'e2e@example.org', password: 'passwort123', name: 'E2E' };
    // Wie die App: anmelden, neu laden (je Konto eine eigene Bibliothek).
    const enter = async (page, fn, args) => { await page.evaluate(([f, a]) => FederwerkApi[f](...a), [fn, args]).catch((e) => errors.push(e.message)); await page.waitForTimeout(400); await page.reload(); await page.evaluate(() => window.federwerkReady); return page.evaluate(async () => (await FederwerkApi.session())?.email); };
    ok('Konto anlegen', (await enter(a.page, 'register', [who.email, who.password, who.name])) === who.email);
    const id = await a.page.evaluate(async () => {
      const b = newBook('Übung – Größe'), p = b.pages[0];
      p.strokes.push({ tool: 'pen', color: '#2152ac', id: uid(), size: 5, points: [{ x: 130, y: 240, p: .6 }, { x: 285, y: 245, p: .6 }, { x: 470, y: 210, p: .6 }] });
      p.texts.push({ id: uid(), x: .14, y: .12, html: '<p>Hallo #Prüfung &amp; 😀</p>' });
      state.books.push(b); await persistNow(); return b.id;
    });
    ok('Suche findet den Tag', (await a.page.evaluate(() => GrimoireInkIndex.searchBooks(state.books, '#prüf').map((h) => h.match).join())) === 'tag');
    const push = await a.page.evaluate(() => FederwerkSync.syncNow());
    const docs = await api(a.page, 'GET', '/api/docs');
    ok('Server hat das Buch', docs.data.items.some((d) => d.id === id && d.title === 'Übung – Größe'), JSON.stringify([push, docs.data]).slice(0, 300));
    const b = await device();
    ok('Zweites Geraet meldet sich an', (await enter(b.page, 'login', [who.email, who.password])) === who.email);
    await b.page.evaluate(() => FederwerkSync.syncNow());
    const got = await b.page.evaluate((id) => { const x = state.books.find((b) => b.id === id); return x && { t: x.title, n: x.pages[0].strokes[0]?.points.length, h: x.pages[0].texts[0]?.html }; }, id);
    ok('Strich und Text kommen an', got && got.t === 'Übung – Größe' && got.n === 3 && /😀/.test(got.h), JSON.stringify(got));
    const typed = await a.page.evaluate(async () => {
      const done = FederwerkDialog.prompt('Name', 'alt'); await new Promise((r) => setTimeout(r, 150));
      const field = document.getElementById('fwDlgInput'), ratio = document.getElementById('splitRatio'), before = ratio.value; field.value = 'getippt'; ratio.value = '71'; renderAll();
      const now = [field.value, ratio.value === before]; document.getElementById('fwDlgOk').click(); return [...now, await done];
    });
    ok('Neuzeichnen laesst Getipptes stehen', JSON.stringify(typed) === '["getippt",true,"getippt"]', JSON.stringify(typed));
    await a.page.evaluate(() => navigator.serviceWorker.ready); await a.page.reload(); await a.page.evaluate(() => window.federwerkReady);
    await a.ctx.setOffline(true); await a.page.reload(); await a.page.evaluate(() => window.federwerkReady);
    ok('Startet ohne Netz mit den Notizen', await a.page.evaluate((id) => state.books.some((b) => b.id === id), id));
    ok('keine Fehler in der Konsole', errors.filter((e) => !/ERR_INTERNET|Failed to fetch|NetworkError/.test(e)).length === 0, [...new Set(errors)].slice(0, 4).join(' | '));
    console.log('       Server-RSS: ' + (/VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${server.pid}/status`, 'utf8'))[1] >> 10) + ' MB');
  } catch (e) { bad++; console.log('ABBRUCH ' + e.message.slice(0, 600)); console.log([...new Set(errors)].slice(0, 5).join('\n')); }
  await browser.close(); server.kill('SIGTERM'); server.on('exit', () => { fs.rmSync(dir, { recursive: true, force: true }); process.exit(bad ? 1 : 0); });
})();
