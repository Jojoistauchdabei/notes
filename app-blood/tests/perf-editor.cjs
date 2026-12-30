/* Kosten je Cursorbewegung und Eingabe im Writer sowie je Eingabe im HTML-Editor (echter Browser). */
const { T } = require('./editor-kit.cjs');
const html = '<!doctype html><body><div id="viewLibrary"></div>' + T.cut(T.read(T.repo, 'index.html'), 'id="viewOffice"');
const MODS = ['web-document.js', 'web-editor.js', 'office-writer.js'];
(async () => {
  const browser = await T.launch();
  for (const which of ['Original', 'Blood', 'Original', 'Blood']) {
    const page = await browser.newPage(); await page.setContent(html);
    for (const f of ['sanitize.js', 'office-doc.js']) await page.addScriptTag({ content: T.read(T.repo, 'js/' + f) });
    await page.evaluate(() => { window.state = { books: [] }; window.persistNow = window.persistSoon = () => {}; });
    if (which === 'Original') for (const f of MODS) await page.addScriptTag({ content: T.read(T.repo, 'js/' + f) });
    else { await T.blood(page, MODS[0]); for (const f of MODS.slice(1)) await page.addScriptTag({ content: T.read(T.root, 'host/' + f) }); }
    console.log(which.padEnd(9), await page.evaluate(() => {
      const median = (f, n) => { const t = []; for (let i = 0; i < n; i++) { const a = performance.now(); f(i); t.push(performance.now() - a); } t.sort((x, y) => x - y); return t[n >> 1].toFixed(2) + ' ms (p95 ' + t[Math.floor(n * 0.95)].toFixed(2) + ')'; };
      const out = {};
      for (const n of [10, 300]) {
        const book = FederwerkOfficeDoc.create('doc', 'T'); book.office.blocks = Array.from({ length: n }, (_, i) => ({ id: 'b' + i, type: 'p', html: 'Absatz ' + i + (i % 2 ? ' <b>fett</b> und mehr Text' : ' ohne Format') })); state.books.push(book); FederwerkOfficeWriter.openBook(book.id);
        const rows = document.querySelectorAll('.fw-office-block');
        out[n + ' Absaetze: Cursor'] = median((i) => { getSelection().setBaseAndExtent(i % 2 ? rows[1].querySelector('b').firstChild : rows[0].firstChild, 1, i % 2 ? rows[1].querySelector('b').firstChild : rows[0].firstChild, 1); document.dispatchEvent(new Event('selectionchange')); }, 200);
        out[n + ' Absaetze: speichern'] = median(() => FederwerkOfficeWriter.flushSave(), 40);
        out[n + ' Absaetze: Taste'] = median(() => rows[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true })), 200);
      }
      const web = FederwerkOfficeDoc.create('web', 'W'); web.office.source = '<p>x</p>'.repeat(12000); state.books.push(web); FederwerkOfficeWriter.openBook(web.id);
      const area = document.querySelector('[aria-label="HTML-Quelltext"]');
      out['HTML 96 KB: Eingabe'] = median((i) => { area.setRangeText('y', i, i, 'end'); area.dispatchEvent(new Event('input')); }, 100);
      return out;
    }));
    await page.close();
  }
  await browser.close();
})();
