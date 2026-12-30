/* Die geaenderten Stellen im echten Chromium: Original-App gegen build/app, gleiche Eingaben.
 *   NODE_PATH=… CHROMIUM_PATH=… node tests/browser-rest.cjs */
const { chromium } = require('playwright'), fs = require('fs'), path = require('path');
const apps = { Original: fs.realpathSync(path.join(__dirname, '../.repo')), Blood: path.join(__dirname, '../build/app') }, U = 'http://127.0.0.1:48371';
async function collect(browser, root) {
  const out = {}, errors = [], ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
  await ctx.route('**/*', (route) => {
    const url = new URL(route.request().url()), file = path.join(root, url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname));
    return url.origin === U && fs.statSync(file, { throwIfNoEntry: false })?.isFile() ? route.fulfill({ path: file }) : route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
  });
  const open = async (p) => { const page = await ctx.newPage(); page.on('pageerror', (e) => errors.push(e.message)); await page.goto(U + p); await page.evaluate(() => window.federwerkReady); return page; };
  const page = await open('/');
  // Echter Encoder: Rauschen, Flaechen, Transparenz und Uebergroesse
  out.bilder = await page.evaluate(async () => {
    const res = [];
    for (const [w, h, kind, type, q] of [[400, 300, 'glatt', 'image/png'], [2400, 1800, 'rausch', 'image/jpeg', 0.95], [1600, 1600, 'rausch', 'image/png'], [1200, 900, 'rausch', 'image/jpeg', 0.5], [2000, 500, 'loch', 'image/png'], [1600, 1200, 'lochrausch', 'image/png'], [3000, 3000, 'glatt', 'image/webp', 0.9], [900, 900, 'verlauf', 'image/jpeg', 1]]) {
      const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d'), d = x.createImageData(w, h); let s = 7;
      for (let i = 0; i < d.data.length; i += 4) { const n = (s = (s * 48271) % 2147483647) & 255, v = kind.includes('rausch') ? n : kind === 'verlauf' ? (i >> 6) & 255 : 200; d.data[i] = v; d.data[i + 1] = kind.includes('rausch') ? (n * 7) & 255 : v; d.data[i + 2] = 90; d.data[i + 3] = kind.includes('loch') && i % 4000 < 400 ? 0 : 255; }
      x.putImageData(d, 0, 0);
      const bytes = new Uint8Array(await (await new Promise((r) => c.toBlob(r, type, q))).arrayBuffer()), o = await FederwerkOptimize.optimizeImageAdaptive(bytes, type);
      let sum = 0; for (const b of o.bytes) sum = (sum * 31 + b) >>> 0;
      res.push([kind, bytes.length, o.bytes.length, sum, o.mime, o.optimized, o.reason, o.w, o.h, o.quality]);
    }
    return res;
  });
  // Autokorrektur-Leiste ueber und unter Feldern, in mehreren Fenstern
  await page.evaluate(() => { const l = FWAutoCorrect; return new Promise((r) => l.whenReady(r)); });
  out.leiste = [];
  for (const [w, h] of [[1280, 800], [700, 420], [360, 260], [360, 130]]) {
    await page.setViewportSize({ width: w, height: h });
    for (const [left, top] of [[10, 5], [w / 2, h / 2], [w - 60, h - 40], [0, h - 90]]) out.leiste.push(await page.evaluate(async ([left, top]) => {
      document.getElementById('probe')?.remove(); document.getElementById('fw-autocorrect-bar')?.classList.remove('visible');
      const f = document.createElement('textarea'); f.id = 'probe'; f.style.cssText = `position:fixed;z-index:9;left:${left}px;top:${top}px;width:120px;height:30px`; document.body.append(f);
      f.focus(); f.value = 'teh'; f.setSelectionRange(3, 3); f.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const b = document.getElementById('fw-autocorrect-bar'), r = b.getBoundingClientRect(); return [b.className, b.style.cssText, r.x, r.y, r.width, r.height];
    }, [left, top]));
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  out.formate = await page.evaluate(() => [null, { w: 1414, h: 1000 }, { w: 1000, h: 1000 }, { w: 1000, h: 777.4 }, 'a4l'].map((s) => [PagesImport.matchPageFormat(s), PagesImport.formatLabel(s)]).concat([[PagesImport.offlinePdfFallbackHtml('ä<b>.pdf', 2)]]));
  // Zweiter Tab hat gespeichert: Zusammenfuehren mit dem echten Speicher
  out.tabs = await page.evaluate(async () => {
    const S = GrimoireStore, box = FederwerkScope.storage, mk = (id, title, at) => ({ id, title, updatedAt: at, pages: [] });
    const mine = { books: [mk('a', 'A', 1), mk('b', 'B', 1), mk('c', 'C', 1), mk('d', 'D', 1)], folders: [{ id: 'f', name: 'F', updatedAt: 1 }] };
    await S.saveNow(mine);
    const other = JSON.parse(box.getItem('grimoire-dnd-v1'));
    other.books = [mk('a', 'A dort', 5), mk('b', 'B dort', 5), mk('d', 'D', 1), mk('e', 'E neu', 5)]; other.folders[0].name = 'F dort'; other.folders[0].updatedAt = 9; other.savedAt += 1000;
    mine.books[1].title = 'B hier'; mine.books[1].updatedAt = 4; mine.books.splice(3, 1);
    box.setItem('grimoire-dnd-v1', JSON.stringify(other)); box.setItem(S.STAMP_KEY, String(other.savedAt));
    const changed = S.mergeOtherTab(mine);
    return [changed.size, mine.books.map((b) => [b.id.length > 3 ? 'kopie' : b.id, b.title.replace(/\(Konflikt .*/, '(Konflikt)'), b.id.length > 3 ? 0 : b.updatedAt]), mine.folders];
  });
  out.docx = await page.evaluate(() => { const r = FederwerkOfficeBridge.fromDocJson(JSON.stringify({ core: { title: 'T' }, body: [{ kind: 'para', text: 'äöü <x>', runs: [{ len: 4, props: { bold: true, strike: true } }], props: { style: 'Heading2' } }, { kind: 'table', rows: [{ cells: [{ text: 'a\t b' }] }] }] })); r.blocks.forEach((b) => delete b.id); return r; });
  await page.close();
  // Folie auf dem zweiten Schirm bei verschiedener Pixeldichte
  out.folie = [];
  for (const ratio of [1, 1.5, 3]) {
    const c2 = await browser.newContext({ viewport: { width: 1000, height: 700 }, deviceScaleFactor: ratio, serviceWorkers: 'block' });
    await c2.route('**/*', (route) => { const url = new URL(route.request().url()), file = path.join(root, url.pathname); return url.origin === U && fs.statSync(file, { throwIfNoEntry: false })?.isFile() ? route.fulfill({ path: file }) : route.fulfill({ status: 404, body: '' }); });
    const show = await c2.newPage(); show.on('pageerror', (e) => errors.push(e.message)); await show.goto(U + '/present.html'); await show.evaluate(() => window.federwerkReady);
    for (const [w, h] of [[1000, 1414], [2400, 2400], [1414, 1000]]) out.folie.push(await show.evaluate(async ([w, h]) => {
      const bc = new BroadcastChannel('federwerk-present'); bc.postMessage({ t: 'slide', k: 0, w, h, strokes: [{ tool: 'pen', color: '#000', size: 9, points: [{ x: 10, y: 10 }, { x: w - 10, y: h - 10 }] }] });
      await new Promise((r) => setTimeout(r, 120)); bc.close();
      const c = document.querySelector('#presentPage [data-part="drawCanvas"]'), l = document.getElementById('presentLaser'), px = c.getContext('2d').getImageData(c.width >> 1, c.height >> 1, 1, 1).data; return [c.width, c.height, l.width, l.height, px[3], c.parentNode.style.width];
    }, [w, h]));
    await c2.close();
  }
  // Statuszeile der Markdown-Seite
  const md = await open('/md.html'); await md.waitForSelector('#mdStats span');
  const stats = () => md.evaluate(() => document.getElementById('mdStats').innerHTML);
  out.md = [await stats()];
  await md.evaluate(() => { document.getElementById('mdModeSource').click(); const t = document.getElementById('mdSource'); t.value = '# Ü\n\nEins zwei <b> & drei'; t.dispatchEvent(new Event('input', { bubbles: true })); const n = document.getElementById('mdTitle'); n.value = 'Neu'; n.dispatchEvent(new Event('input', { bubbles: true })); });
  await md.evaluate(() => document.getElementById('mdModePreview').click()); out.md.push(await stats());
  await md.waitForTimeout(1100); out.md.push(await stats());
  out.fehler = errors; await ctx.close(); return out;
}
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH }); let bad = 0;
  const [a, b] = await Promise.all(Object.values(apps).map((root) => collect(browser, root)));
  for (const k of Object.keys(a)) {
    const x = JSON.stringify(a[k]), y = JSON.stringify(b[k]), same = x === y; if (!same) bad++;
    console.log((same ? 'gleich     ' : 'ABWEICHUNG ') + k.padEnd(9), same ? x.slice(0, 260) : '\n  Original ' + x + '\n  Blood    ' + y);
  }
  await browser.close(); process.exit(bad ? 1 : 0);
})();
