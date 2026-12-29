/* Zufallsvergleich der Lernmissionen: gleiche Klicks, gleiches DOM, gleicher Speicherstand. */
const T = require('./browser-ui.cjs');
const html = T.read(T.repo, 'index.html'), source = T.read(T.repo, 'js/learn.js');
let rnd = Number(process.env.SEED || 3); const r = (n) => (rnd = (rnd * 48271) % 2147483647) % n;
const setup = () => {
  let s = 99; Math.random = () => (s = (s * 48271) % 2147483647) / 2147483647;
  window.reseed = (n) => { s = n; };
  window.esc ||= (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  window.saved = []; window.FederwerkApi = { saveLearnProgress: async (x) => saved.push(JSON.stringify(x)) };
};
const act = ([k, seed, close]) => {
  // Das Original mischt eine Zuordnung erst beim Zeichnen, Blood beim Start: dort nur die Menge vergleichen.
  reseed(seed);
  if (!document.querySelector('#learnOverlay.active')) federwerkLearnOpen();
  else if (close) federwerkLearnClose();
  else { const all = [...document.querySelectorAll('#learnBody button, #learnFoot button')].filter((b) => !b.disabled && b.textContent !== 'Abbrechen').sort((a, b) => (a.textContent < b.textContent ? -1 : 1)); if (all.length) all[k % all.length].click(); }
  const text = snapshot(['#learnBody', '#learnFoot']);
  // Ein geschlossenes Fenster behaelt im Original seinen letzten Inhalt.
  const parts = !document.querySelector('#learnOverlay.active') ? '' : !document.querySelector('.learn-match') ? text
    : [...document.querySelectorAll('.learn-match button')].map((b) => b.textContent + '|' + b.className + b.disabled).sort().join('\n') + document.querySelector('#learnMatchCount').textContent + document.querySelector('#learnNextBtn').disabled;
  return [document.querySelector('#learnOverlay').className, parts, JSON.stringify(localStorage.getItem('federwerkLearnStats')), saved.join()];
};
(async () => {
  const browser = await T.launch(); let bad = 0, steps = 0, results = 0;
  await Promise.all([1, 2, 3, 4].map(async () => {
    const context = await browser.newContext(), pages = [];
    for (const which of ['original', 'blood']) {
      const page = await (which === 'original' ? context : await browser.newContext()).newPage(); pages.push(page);
      page.on('pageerror', (e) => { if (bad++ < 4) console.log(which, e.stack); });
      await page.route('**/*', (x) => (x.request().url() === 'http://fw.test/' ? x.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' + T.cut(html, 'id="learnOverlay"') }) : x.abort()));
      await page.goto('http://fw.test/'); await page.evaluate(setup); await page.evaluate(T.snapshot);
      if (which === 'original') await page.addScriptTag({ content: source });
      else { await page.addScriptTag({ content: source.replace("if (typeof module !== 'undefined'", "window.FederLearnLogic = api;\n  if (typeof module !== 'undefined'") }); await T.blood(page, 'learn-ui.js'); }
    }
    for (let i = 0; i < 350; i++) {
      const s = [r(1e6), 1 + r(1e6), r(60) === 0]; steps++;
      const [a, b] = await Promise.all(pages.map((p) => p.evaluate(act, s)));
      if (a[1].includes('Mission abgeschlossen')) results++;
      const at = a.findIndex((x, j) => x !== b[j]);
      if (at >= 0) { if (bad++ < 3) console.log(['Fenster', 'DOM', 'Speicher', 'Netz'][at], T.diff(a[at], b[at])); break; }
    }
  }));
  await browser.close();
  console.log(bad ? 'ABWEICHUNGEN ' + bad : 'identisch', steps + ' Schritte, ' + results + ' Ergebnisse');
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.log(String(e.stack).slice(0, 600)); process.exit(1); });
