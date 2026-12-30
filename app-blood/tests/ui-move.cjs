/* Verschieben und Bibliothek in der ganzen App: Original und Port im selben Chromium, dieselben
 * Zufallsschritte, danach gleicher Dialog, gleiche Karten, gleiche Buecher, gleicher Verlauf.
 *   ROUNDS=6 SEED=3 node tests/ui-move.cjs   (braucht build/app; CONTROL=1: Original gegen Original) */
const http = require('http'), fs = require('fs'), path = require('path'), T = require('./browser-ui.cjs');
const port = path.join(T.root, 'build/app'), ROUNDS = Number(process.env.ROUNDS || 6), STEPS = Number(process.env.STEPS || 60);
let rnd = Number(process.env.SEED || 3); const r = (n) => (rnd = (rnd * 48271) % 2147483647) % n, pick = (a) => a[r(a.length)];
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.json': 'application/json' };
const serve = (root) => new Promise((ok) => { const s = http.createServer((q, a) => { const u = decodeURIComponent(q.url.split('?')[0]), f = path.join(root, u === '/' ? 'index.html' : u); if (u === '/sw.js' || !f.startsWith(root) || !fs.statSync(f, { throwIfNoEntry: false })?.isFile()) { a.writeHead(404); return a.end(); } a.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(a); }).listen(0, '127.0.0.1', () => ok(s)); });

const stroke = (i) => ({ id: 's' + i, tool: 'pen', color: '#224488', size: 3, points: [{ x: 10 + i, y: 20, p: 0.5 }, { x: 90, y: 80 + i, p: 0.5 }] });
const world = () => {
  let n = 0; const page = () => ({ id: 'p' + ++n, strokes: r(2) ? [stroke(n)] : [], texts: r(3) ? [] : [{ id: 't' + n, x: 0.1, y: 0.1, html: '<p>Text ' + n + ' <b>ä</b></p>' }], images: [], bg: null, ...(r(4) ? {} : { size: { w: 1000, h: 1000 } }) });
  const folders = Array.from({ length: pick([2, 5, 12]) }, (_, i) => ({ id: 'f' + i, name: pick(['Schule', 'Über', 'Mathe <x>', 'ÄRZTE', 'zebra', 'İstanbul']) + ' ' + i, parentId: i && r(2) ? 'f' + r(i) : null, createdAt: 1, updatedAt: 1 }));
  const where = () => (r(3) ? 'f' + r(folders.length) : null);
  const books = Array.from({ length: pick([3, 6, 14]) }, (_, i) => ({ id: 'b' + i, title: pick(['Heft', 'Übung', '', 'Bio & <i>x</i>', '😀 Emoji']) + (r(4) ? ' ' + i : ''), kind: 'notebook', paper: pick(['dots-a4', 'blank-square', '']), updatedAt: 1.76e12 + r(1e9), folderId: where(), pages: Array.from({ length: pick([1, 1, 2, 4]) }, page) }));
  books.push({ id: 'deck', title: 'Deck', kind: 'flashcards', cards: [{ id: 'c', front: 'a', back: 'b' }], pages: [page()], updatedAt: 1.76e12, folderId: where() }, { id: 'bild', title: 'Skizze', kind: 'notebook', drawing: { elements: [] }, pages: [page()], updatedAt: 1.76e12 + 5, folderId: null }, { id: 'brief', title: 'Brief', kind: 'office', office: { kind: 'doc', blocks: [{ id: 'x', type: 'p', html: 'Hallo Welt' }] }, pages: [], updatedAt: 1.76e12 + 9, folderId: where() });
  return { books, folders };
};
const setup = async ({ books, folders }) => {
  await window.federwerkReady; const T0 = 1767000000000; Date.now = () => T0; let seed = 7; Math.random = () => (seed = (seed * 48271) % 2147483647) / 2147483647; window.reseed = (n) => { seed = n; };
  if (crypto.randomUUID) { let id = 0; crypto.randomUUID = () => String(++id).padStart(8, '0') + '-0000-4000-8000-000000000000'; }
  // Weiches Scrollen wechselt je nach Bildrate den aktiven Bereich: hier springt es.
  const jump = Element.prototype.scrollTo; Element.prototype.scrollTo = function (o, y) { return typeof o === 'object' ? jump.call(this, { ...o, behavior: 'instant' }) : jump.call(this, o, y); };
  window.persistNow = () => {}; window.alert = () => {}; state.books = books; state.folders = folders; state.openBookId = state.openPageId = null; showLibrary();
};
const steps = () => pick([
  ...Array(3).fill(0).map(() => ['buch', r(99)]), ['ordner', r(99)], ['ordner', r(99)], ...Array(6).fill(0).map(() => ['seite', r(99), r(2)]), ...Array(9).fill(0).map(() => ['ziel', r(1e6)]), ['suche', pick(['ü', 'HEFT ', 'zzz', '', 'mathe <', 'i̇'])],
  ['platz', pick(['1', '2', '9', '0', '', '3'])], ['tippen', pick(['1', '2', '3'])], ['tippen', '2'], ['zu', r(3)], ['zurueck'], ['zurueck'], ['nochmal'], ['nochmal'], ['aendern', r(99), r(3)], ['oeffnen', r(99)], ['oeffnen', r(99)], ['teilen', r(99)], ['blick', pick(['home', 'folders', 'files', 'activity']), pick(['', '', 'ü', 'heft OR bio', 'zzz', 'tag:x'])], ['inordner', r(99)], ['umzug', r(99), r(99)], ['umzug', r(99), r(99)], ['toast'], ...Array(12).fill(0).map(() => ['folge', r(99), r(99), r(99), r(6), r(6), r(3) > 0])]);
const act = async ([kind, a, b, c, d1, d2, watch], seed) => {
  let between = '';
  reseed(seed); const dlg = () => document.querySelector('#moveDialog'), at = (l, i) => l[i % l.length], book = openBook(), inBook = document.querySelector('#viewBook').classList.contains('active');
  if (kind === 'buch') FederwerkMove.pickForBook(at(state.books, a).id);
  else if (kind === 'ordner') FederwerkMove.pickForFolder(at(state.folders, a).id);
  else if (kind === 'seite') { if (inBook && book) FederwerkMove.pickForPage(activePaneIdx(), at(book.pages, a).id); }
  else if (kind === 'ziel') { const l = dlg() ? [...dlg().querySelectorAll('.move-list button:not([disabled]):not([hidden]), .move-quick button:not([disabled])')] : []; if (l.length) at(l, a).click(); }
  else if (kind === 'suche') { const q = dlg()?.querySelector('input[type=search]'); if (q) { q.value = a; q.dispatchEvent(new Event('input', { bubbles: true })); } }
  else if (kind === 'platz') { const f = dlg()?.querySelector('form'); if (f) { f.querySelector('input').value = a; f.requestSubmit(); } }
  else if (kind === 'tippen') { const f = dlg()?.querySelector('input[type=number]'); if (f) f.value = a; renderAll(); } // Neuzeichnen im Hintergrund
  else if (kind === 'zu') { if (dlg()) { if (a === 0) dlg().querySelector('.move-close').click(); else if (a === 1) dlg().click(); else dlg().close(); } }
  else if (kind === 'zurueck') undo(); else if (kind === 'nochmal') redo();
  else if (kind === 'aendern') { const k = at(state.books, a), p = k.pages.at(-1); if (p) { if (b === 0) p.strokes.push({ id: 'neu' + seed, tool: 'pen', color: '#000', size: 1, points: [{ x: 1, y: 1, p: 1 }] }); else if (b === 1 && k.pages.length > 1) k.pages.pop(); else k.updatedAt += seed; } }
  else if (kind === 'oeffnen') { const l = state.books.filter((k) => FederwerkMove.takesPages(k)); openBookView(at(l, a).id); }
  else if (kind === 'teilen') { const l = state.books.filter((k) => FederwerkMove.takesPages(k)); openBookInSplit(at(l, a).id); }
  else if (kind === 'blick') libraryPage(a, b);
  else if (kind === 'inordner') setActiveFolder(at([...state.folders.map((f) => f.id), 'unsorted', 'all'], a));
  else if (kind === 'umzug') { if (inBook && book) FederwerkMove.movePageToBook(activePaneIdx(), at(book.pages, a).id, at(state.books, b).id, null); }
  else if (kind === 'folge') { // umziehen, etwas aendern, zurueck, wieder aendern, nochmal, zurueck
    const books = state.books.filter((k) => FederwerkMove.takesPages(k)), from = at(books.filter((k) => k.pages.length > 1), a), to = from && at(books.filter((k) => k !== from), b);
    if (from && to) {
      openBookView(from.id); const id = at(from.pages, c).id, edit = (p) => p && p.strokes.push({ id: 'e' + p.strokes.length, tool: 'pen', color: '#000', size: 1, points: [{ x: 1, y: 1, p: 1 }] });
      const note = () => { const t = document.querySelector('#moveToast'); between += JSON.stringify([state.books, undoStack, redoStack, panePageId(activePaneIdx()), t && !t.hidden ? t.textContent : '']) + '\n'; };
      const show = () => { if (watch && from.pages.some((p) => p.id === id)) gotoPageInPane(id, activePaneIdx()); };
      const change = (k, one) => { if (k === 1) edit(one.pages.find((p) => p.id === id) || one.pages.at(-1)); else if (k === 2 && one.pages.length > 1) one.pages.pop(); else if (k === 3) one.pages = one.pages.slice(-1); else if (k === 4) edit(one.pages[0]); };
      show(); FederwerkMove.movePageToBook(activePaneIdx(), id, to.id, null); note(); change(d1, to); undo(); note(); change(d2, d2 === 5 ? to : from); show(); redo(); note(); undo(); note();
    }
  }
  else if (kind === 'toast') { const t = document.querySelector('#moveToast:not([hidden]) button'); if (t) t.click(); }
  await new Promise((d) => { const m = new MessageChannel(); let n = 0; m.port1.onmessage = () => (++n > 12 ? d() : m.port2.postMessage(0)); m.port2.postMessage(0); });
  // Zwei Bilder: Scrollereignis und das darauf folgende requestAnimationFrame der App.
  for (let i = 0; i < 3; i++) await new Promise((d) => requestAnimationFrame(d));
  // `close` meldet der Browser erst spaeter; bis dahin steht der zugeklappte Dialog noch da.
  for (let i = 0; i < 100 && dlg() && !dlg().open; i++) await new Promise((d) => setTimeout(d, 5));
  const d = dlg(), toast = document.querySelector('#moveToast');
  return [between, d ? d.open + snapshot(['#moveDialog']) : 'kein Dialog', d ? [document.activeElement?.localName, document.activeElement?.type, document.activeElement?.textContent.slice(0, 40)].join() : '', toast && !toast.hidden ? toast.textContent : '', JSON.stringify(state.books), JSON.stringify([state.folders, undoStack, redoStack, panePageId(0), panePageId(1)]), document.querySelector('#viewLibrary').classList.contains('active') ? snapshot(['#libraryGrid']) : ''].map((x, i) => (i === 6 ? x.replace(/>\s+/g, '>').replace(/\s+</g, '<') : x));
};
(async () => {
  const browser = await T.launch(), servers = await Promise.all([serve(T.repo), serve(process.env.CONTROL ? T.repo : port)]); let bad = 0, count = 0; const seen = {};
  const runs = Array.from({ length: ROUNDS }, () => ({ world: world(), steps: Array.from({ length: STEPS }, () => [steps(), 1 + r(1e6)]) }));
  await Promise.all([1, 2, 3].map(async () => {
    for (let run; (run = runs.pop());) {
      const context = await browser.newContext({ timezoneId: 'Europe/Berlin', viewport: { width: 1300, height: 900 } }), pages = [];
      await Promise.all(servers.map(async (s, i) => { const page = pages[i] = await context.newPage(), own = 'http://127.0.0.1:' + s.address().port + '/'; page.on('pageerror', (e) => { if (bad++ < 4) console.log(['original', 'blood'][i], String(e.stack).slice(0, 400)); }); await page.route((u) => !u.href.startsWith(own), (x) => x.abort()); await page.goto(own); await page.evaluate(setup, run.world); await page.evaluate(T.snapshot + 'window.ignoreAttrs = ["draggable"];'); }));
      const trace = [];
      for (const s of run.steps) {
        trace.push(s[0].join(':')); count++;
        const [a, b] = await Promise.all(pages.map((p) => p.evaluate(([f, s]) => (0, eval)('(' + f + ')')(...s), [act.toString(), s])));
        seen[s[0][0]] = (seen[s[0][0]] || 0) + 1; for (const m of a[0].match(/Original wiederhergestellt|hat sich geändert|bereits im ursprünglichen|→/g) || []) seen['Folge: ' + m] = (seen['Folge: ' + m] || 0) + 1; if (a[1] !== 'kein Dialog') seen.dialogOffen = (seen.dialogOffen || 0) + 1; if (a[3]) seen[a[3].replace(/„.*?“|\d+/g, '…').slice(0, 60)] = (seen[a[3].replace(/„.*?“|\d+/g, '…').slice(0, 60)] || 0) + 1;
        const i = a.findIndex((x, k) => x !== b[k]);
        if (i >= 0) { if (bad++ < 5) console.log('ABWEICHUNG', ['Folge', 'Dialog', 'Fokus', 'Hinweis', 'Buecher', 'Verlauf', 'Raster'][i], trace.slice(-5).join(' > '), T.diff(a[i], b[i]), 'betroffen: ' + a.map((x, k) => (x === b[k] ? '' : k)).filter(String)); if (process.env.DUMP) console.log(a.slice(0, 6).join('\n').slice(0, 6000), '\n=====\n', b.slice(0, 6).join('\n').slice(0, 6000)); break; }
      }
      await context.close();
    }
  }));
  await browser.close(); servers.forEach((s) => s.close());
  if (process.env.SEEN) console.log(seen);
  console.log(bad ? 'ABWEICHUNGEN ' + bad : 'identisch', count + ' Schritte'); process.exit(bad ? 1 : 0);
})().catch((e) => { console.log(String(e.stack).slice(0, 800)); process.exit(1); });
