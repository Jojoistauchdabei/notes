/* Zufallsvergleich der Karteikarten-Oberflaeche: gleiche Klicks und Tasten, gleiches DOM, gleiche Karten. */
const T = require('./browser-ui.cjs');
const html = T.read(T.repo, 'index.html'), ROUNDS = Number(process.env.ROUNDS || 24), STEPS = 60;
let rnd = Number(process.env.SEED || 3); const r = (n) => (rnd = (rnd * 48271) % 2147483647) % n, pick = (a) => a[r(a.length)];
const NOW = Date.UTC(2026, 0, 5, 9);
const word = () => pick(['Haus', 'Übung', 'Zebra <b>fett</b>', 'ähnlich', '😀 Emoji', 'Der schnelle Fuchs', 'a & b', '']);
const card = (i) => { const seen = r(3) > 0; return { id: 'c' + i, front: word() + (r(3) ? ' ' + i : ''), back: word() + ' ' + (r(4) ? i : ''), frontImg: r(6) ? null : 'blob:bild' + i, backImg: r(9) ? null : 'blob:r' + i, ease: pick([2.5, 1.3, 2.36, 1.75]), interval: pick([0, 1, 5, 25, 90]), reps: seen ? r(9) : 0, lapses: r(10), due: NOW + (r(20) - 12) * 864e5 / 2, lastReview: seen ? NOW - r(20) * 864e5 : null, suspended: r(7) === 0, createdAt: NOW - r(1e9), updatedAt: NOW, totalReviews: seen ? 5 : 0, correctReviews: seen ? r(6) : 0 }; };
const setup = (books) => {
  const Real = Date; window.now = Real.UTC(2026, 0, 5, 9); window.Date = class extends Real { constructor(...a) { if (a.length) super(...a); else super(window.now); } static now() { return window.now; } };
  let seed = 7; Math.random = () => (seed = (seed * 48271) % 2147483647) / 2147483647; window.reseed = (n) => { seed = n; };
  let id = 0; if (crypto.randomUUID) crypto.randomUUID = () => 'id-' + ++id;
  window.later = window.setTimeout.bind(window); window.waits = []; window.ticks = []; window.setTimeout = (f, ms, ...a) => { if (ms === 700 || ms === 150) { waits.push([() => f(...a), ms, id]); return waits.length; } return 0; }; window.clearTimeout = (n) => { if (waits[n - 1]) waits[n - 1][0] = () => {}; };
  window.setInterval = (f) => { ticks.push(f); return ticks.length; }; window.clearInterval = (n) => { if (n) ticks[n - 1] = null; };
  window.esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  window.state = { books }; window.log = []; window.persistSoon = () => log.push('speichern'); window.renderLibrary = () => {};
  window.alert = (m) => log.push('alert ' + m); window.download = (...a) => log.push(a.join('|')); window.FederwerkDialog = { confirm: async () => window.yes };
  window.GrimoireStore = { url: (x) => (String(x).startsWith('blob:') ? 'http://fw.test/' + String(x).slice(5) : ''), subscribe() {}, putBlob: async (f) => 'blob:' + f.name };
  window.ignoreAttrs = [];
};
const steps = () => pick([...Array(16).fill(0).map(() => ['klick', '#flashBody button:not([disabled]), #flashBody .flash-card', r(1e6)]), ...Array(9).fill(0).map(() => ['klick', '#flashBody .game-pair:not([disabled]), #flashBody .game-tile-card:not([disabled]), #flashBody .game-option, #flashBody .game-tf button, #flashBody .game-feedback button', r(1e6)]),
  ['klick', '.editor-toolbar button', r(1e6)], ['klick', '.editor-toolbar button', r(1e6)], ['taste', pick(['Escape', 'Enter', ' ', '1', '2', '4', 'a', 'B', 'c', 'd', 'w', 'F']), pick(['body', 'feld'])], ['taste', pick(['1', '3', ' ', 'Enter']), 'body'], ['taste', pick(['Enter', 'a']), 'body'],
  ['speichern', word(), word(), r(3) === 0], ['limits', pick(['5', 'x', '9999', '']), pick(['7', '-3'])], ['suche', pick(['', 'ü', 'haus', 'zzz', ' EMOJI '])], ['filter', pick(['all', 'due', 'new', 'learning', 'young', 'mature', 'leech', 'suspended', 'x'])], ['sort', pick(['due', 'created', 'interval', 'mastery', 'accuracy', 'az', 'x'])],
  ['zeit', pick([1, 300, 5000, 70000])], ['zeit', 800], ['bild', pick(['front', 'back'])], ['csv', pick(['Vorderseite;Rückseite\na;b\nc;"d;e"', 'nur', ''])], ['spiel', pick(['quiz', 'cloze', 'truefalse', 'match', 'memory', 'speed'])], ['spiel', pick(['memory', 'speed', 'match'])], ['lernen']]);
const act = async ([kind, a, b, c], seed, yes) => {
  reseed(seed); window.yes = yes; log.length = 0;
  const body = document.querySelector('#flashBody'), active = () => document.querySelector('#flashOverlay.active');
  if (!active()) openDeckView(state.books[seed % state.books.length].id);
  if (kind === 'klick') { const all = [...document.querySelectorAll(a)].filter((x) => !/CSV-Import|Bild vorne|Bild hinten/.test(x.textContent)); if (all.length) { const x = all[b % all.length]; log.push('klick ' + x.textContent); x.click(); } }
  else if (kind === 'taste') { const field = b === 'feld' && document.querySelector('#flashBody input[type=text], #flashFront'); (field || document.querySelector('#flashTabCards')).dispatchEvent(new KeyboardEvent('keydown', { key: a, code: a === ' ' ? 'Space' : '', bubbles: true, cancelable: true })); }
  else if (kind === 'speichern') { const f = document.getElementById('flashFront'); if (f) { f.value = a; document.getElementById('flashBack').value = b; if (c) f.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true })); else deckSaveCard(); } }
  else if (kind === 'limits') { const f = document.getElementById('flashNewPerDay'); if (f) { f.value = a; document.getElementById('flashMaxRev').value = b; deckSaveOptions(); } }
  else if (kind === 'suche') { const q = document.getElementById('flashListQ'); if (q) { q.value = a; q.dispatchEvent(new Event('input', { bubbles: true })); window.now += 200; for (const w of waits.splice(0).filter((w) => w[1] === 150)) w[0](); } }
  else if (kind === 'filter' || kind === 'sort') { const q = document.getElementById(kind === 'filter' ? 'flashListFilter' : 'flashListSort'); if (q) { if ([...q.options].some((o) => o.value === a)) { q.value = a; q.dispatchEvent(new Event('change', { bubbles: true })); } else (kind === 'filter' ? flashListFilter : flashListSort)(a); } }
  else if (kind === 'zeit') { window.now += a; for (const w of waits.splice(0)) w[0](); for (const t of ticks.slice()) t?.(); }
  else if (kind === 'bild') { if (document.getElementById('flashFront')) await deckImagePicked({ target: { files: [new File(['x'], 'neu.png')], dataset: { side: a }, value: '' } }); }
  else if (kind === 'csv') { await deckImportCsv({ target: { files: [new File([a], 'x.csv')], value: '' } }); await new Promise((d) => later(d, 30)); }
  else if (kind === 'spiel') { flashSwitchMode('games'); startGame(a); }
  else if (kind === 'lernen') startLearn();
  await new Promise((d) => { const m = new MessageChannel(); let n = 0; m.port1.onmessage = () => (++n > 12 ? d() : m.port2.postMessage(0)); m.port2.postMessage(0); });
  return [log.join('\n'), active() ? snapshot(['#flashOverlay']) : 'zu', JSON.stringify(state.books), document.activeElement.id];
};
(async () => {
  const browser = await T.launch(); let bad = 0, count = 0, played = 0; const runs = Array.from({ length: ROUNDS }, () => ({ books: [0, 1].map((k) => ({ id: 'd' + k, title: pick(['Vokabeln', '', 'Bio <1>']), kind: 'flashcards', type: 'flashcards', cards: Array.from({ length: pick([0, 3, 8, 14]) }, (_, i) => card(k * 100 + i)) })), steps: Array.from({ length: STEPS }, () => [steps(), 1 + r(1e6), r(2) === 0]) }));
  await Promise.all([1, 2, 3, 4].map(async () => {
    for (let run; (run = runs.pop());) {
      const context = await browser.newContext({ timezoneId: 'Europe/Berlin' }), pages = [];
      for (const which of ['original', 'blood']) {
        const page = await context.newPage(); pages.push(page);
        page.on('pageerror', (e) => { if (bad++ < 4) console.log(which, String(e.stack).slice(0, 500)); });
        await page.route('**/*', (x) => (x.request().url() === 'http://fw.test/' ? x.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' + T.cut(html, 'id="flashOverlay"') }) : x.abort()));
        await page.goto('http://fw.test/'); await page.evaluate(setup, run.books); await page.evaluate(T.snapshot);
        for (const f of ['flashcards.js', 'flash-games.js']) await page.addScriptTag({ content: T.read(T.repo, 'js/' + f) });
        if (which === 'original') await page.addScriptTag({ content: T.read(T.repo, 'js/flash-ui.js') }); else await T.blood(page, 'flash-ui.js');
      }
      const trace = [];
      for (const s of run.steps) {
        trace.push(s[0].slice(0, 2).join(':').slice(0, 40)); count++;
        const [a, b] = await Promise.race([Promise.all(pages.map((p) => p.evaluate(([f, s]) => (0, eval)('(' + f + ')')(...s), [act.toString(), s]))), new Promise((_, no) => setTimeout(no, 6000, new Error('haengt ' + trace.slice(-4))).unref())]);
        if (/geschafft/.test(a[1])) played++;
        // Blood behaelt den Fokus, wo das Original ihn beim Neuzeichnen verliert.
        const i = a.findIndex((x, k) => x !== b[k] && (k < 3 || x));
        if (i >= 0) { if (bad++ < 5) console.log(['Aufrufe', 'DOM', 'Karten', 'Fokus'][i], trace.slice(-5).join(' > '), a[0].slice(0, 120), T.diff(a[i], b[i])); break; }
      }
      await context.close();
    }
  }));
  await browser.close();
  console.log(bad ? 'ABWEICHUNGEN ' + bad : 'identisch', count + ' Schritte, ' + played + ' Abschluesse');
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.log(String(e.stack).slice(0, 600)); process.exit(1); });
