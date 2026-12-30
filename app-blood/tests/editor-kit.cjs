/* Zufaellige Bedienfolgen in zwei echten Browserseiten: Original gegen Blood. Nach jedem Schritt
 * muessen DOM, Textfelder, Cursor, Fokus, Buch, Speicher- und Netzaufrufe gleich sein.
 * FW_SELF=1 vergleicht das Original mit sich selbst (zeigt Schwankungen des Browsers).
 * Nur die Reihenfolge gleichzeitig eintreffender Antworten innerhalb eines Schritts zaehlt nicht. */
const T = require('./browser-ui.cjs');
const SEED = Number(process.env.SEED || 5);

/* Laeuft in der Seite: Uhr, Zufall, Protokoll und haltbare Antworten. */
const setup = () => {
  let now = 1.8e12; Date.now = () => now; window.tick = () => { now += 1000; };
  let s = 99; Math.random = () => (s = (s * 48271) % 2147483647) / 2147483647;
  window.log = []; window.note = (...a) => { log.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')); };
  window.held = []; window.holding = false; window.next = {};
  // Antwort sofort oder erst beim Schritt "release"; `next[name]` legt sie fest, Error lehnt ab.
  window.answer = (name, fallback) => (...a) => {
    note(name, ...a);
    const v = name in next ? next[name] : fallback, give = () => { if (v && v.__error !== undefined) throw Object.assign(new Error(v.__error), v.status ? { status: v.status } : {}); return typeof v === 'function' ? v(...a) : v === undefined ? v : structuredClone(v); };
    return window.holding ? new Promise((res) => held.push(res)).then(give) : Promise.resolve().then(give);
  };
  window.release = () => held.splice(0).forEach((f) => f());
  // Cursor als Weg vom Editor zum Knoten: gleicher Text an gleicher Stelle, nicht nur gleiche Zahl.
  window.caret = () => {
    const a = document.activeElement, where = (n, o) => { const p = []; for (; n && n !== document.body; n = n.parentNode) p.unshift(n.parentNode ? [...n.parentNode.childNodes].indexOf(n) : '-'); return p.join('.') + ':' + o; };
    const sel = getSelection();
    return [a && (a.getAttribute('aria-label') || a.id || a.textContent.slice(0, 30) || a.localName), a && 'selectionStart' in a ? a.selectionStart + '-' + a.selectionEnd : '', sel.rangeCount ? where(sel.anchorNode, sel.anchorOffset) + ' ' + where(sel.focusNode, sel.focusOffset) : 'ohne'].join(' | ');
  };
};

/* plan: { html, base: Skripte beider Seiten, modules, prepare(page-Funktion), selectors, steps(): Schritt, act(page, Schritt), state: Funktion in der Seite } */
async function compare(plan, { runs = 4, length = 200 } = {}) {
  const browser = await T.launch(); let bad = 0, count = 0; const used = {}, moved = [0, 0, 0, 0];
  await Promise.all(Array.from({ length: runs }, async (_, run) => {
    // RUN=n wiederholt genau einen Lauf; TRACE=1 zeigt dessen Schritte.
    if (process.env.RUN && run !== Number(process.env.RUN)) return;
    let rnd = SEED * 1000 + run + 1; const r = (n) => (rnd = (rnd * 48271) % 2147483647) % n, pick = (a) => a[r(a.length)];
    const pages = [];
    for (const which of ['original', 'blood']) {
      const page = await (await browser.newContext()).newPage(); pages.push(page);
      page.setDefaultTimeout(4000);
      page.on('pageerror', (e) => { if (bad++ < 4) console.log(which, e.stack); });
      page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load|ERR_|Content Security|sandboxed/.test(m.text()) && bad++ < 4) console.log(which, m.text()); });
      const url = plan.url || 'http://localhost/';
      await page.route('**/*', (x) => (x.request().isNavigationRequest() && x.request().frame() === page.mainFrame() ? x.fulfill({ contentType: 'text/html; charset=utf-8', body: plan.html }) : x.abort()));
      await page.goto(url);
      await page.evaluate(setup); await page.evaluate(T.snapshot);
      for (const f of plan.base || []) await page.addScriptTag({ content: T.read(T.repo, 'js/' + f) });
      await page.evaluate(plan.prepare);
      if (which === 'original' || process.env.FW_SELF) for (const f of plan.modules) await page.addScriptTag({ content: (plan.patch || ((_, s) => s))(f, T.read(T.repo, 'js/' + f)) });
      else { await T.blood(page, plan.modules[0]); for (const f of plan.modules.slice(1)) await page.addScriptTag({ content: T.read(T.root, 'host/' + f) }); }
      if (plan.start) await page.evaluate(plan.start);
    }
    let last = []; const trail = [], look = (page) => page.evaluate(async ([selectors, state]) => { for (let i = 0; i < 6; i++) await new Promise((f) => setTimeout(f)); // Ein verstecktes Feld verliert den Fokus erst mit dem naechsten Bild.
      for (let i = 0; i < 2; i++) await new Promise((f) => requestAnimationFrame(f)); if (window.lost && lost()) throw new Error('TEXT VERLOREN: ' + lost()); return [caret(), snapshot(selectors), JSON.stringify((0, eval)(state)()), log.splice(0).sort().join('\n')]; }, [plan.selectors, '(' + plan.state + ')']);
    for (let i = 0; i <= length; i++) {
      if (i) {
        const step = plan.step(r, pick); trail.push(step); used[step[0]] = (used[step[0]] || 0) + 1; count++;
        const ends = await Promise.all(pages.map(async (p) => { await p.evaluate(() => tick()); return plan.act(p, step).then(() => 'ok', (e) => String(e.message).split('\n')[0]); }));
        if (ends[0] !== ends[1]) { if (bad++ < 3) console.log('Schritt', step, ends); return; }
      }
      const [a, b] = await Promise.all(pages.map(look)), at = a.findIndex((x, j) => x !== b[j]);
      a.forEach((x, j) => { if (x !== last[j]) moved[j]++; }); last = a;
      if (at >= 0) { if (bad++ < 3) { console.log('SEED=' + SEED + ' RUN=' + run + ' Schritt ' + i); a.forEach((x, j) => x !== b[j] && console.log(['Cursor', 'DOM', 'Zustand', 'Protokoll'][j], T.diff(x, b[j]))); console.log('nach', JSON.stringify(trail.slice(process.env.TRACE ? 0 : -6))); } return; }
    }
  }));
  await browser.close();
  console.log(plan.name + ': ' + (bad ? 'ABWEICHUNGEN ' + bad : 'identisch') + ', ' + count + ' Schritte; Wechsel von Cursor/DOM/Zustand/Protokoll ' + moved.join('/') + ' ' + JSON.stringify(used));
  return bad;
}
module.exports = { T, compare };
