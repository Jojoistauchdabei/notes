/* Zeitmessung: Deck mit 1000 Karten oeffnen, suchen, eine Karte pausieren (Median). */
const T = require('./browser-ui.cjs'), html = T.read(T.repo, 'index.html');
(async () => {
  const browser = await T.launch(), out = {};
  for (const which of ['original', 'blood']) {
    const page = await (await browser.newContext()).newPage();
    await page.route('**/*', (x) => x.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' + T.cut(html, 'id="flashOverlay"') })); await page.goto('http://fw.test/');
    await page.evaluate(() => { window.esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';'); window.state = { books: [{ id: 'd', title: 'Gross', cards: Array.from({ length: 1000 }, (_, i) => ({ id: 'c' + i, front: 'Begriff Nummer ' + i, back: 'Erklärung zu ' + i + ' mit etwas Text', ease: 2.5, interval: i % 60, reps: 3, lapses: 0, due: Date.now() + i * 1e6, lastReview: Date.now() - 1e8, createdAt: i })) }] }; });
    for (const f of ['flashcards.js', 'flash-games.js']) await page.addScriptTag({ content: T.read(T.repo, 'js/' + f) });
    if (which === 'original') await page.addScriptTag({ content: T.read(T.repo, 'js/flash-ui.js') }); else await T.blood(page, 'flash-ui.js');
    out[which] = await page.evaluate(() => { const med = (f) => { const a = []; for (let i = 0; i < 9; i++) { const t = performance.now(); f(i); a.push(performance.now() - t); } return +a.sort((x, y) => x - y)[4].toFixed(1); };
      return { oeffnen: med(() => { closeDeckView(); openDeckView('d'); }), sortieren: med((i) => flashListSort(i % 2 ? 'az' : 'due')), pausieren: med((i) => deckToggleSuspend('c' + i)) }; });
  }
  await browser.close(); console.log('1000 Karten, ms:', JSON.stringify(out));
})().catch((e) => { console.log(e); process.exit(1); });
