/* Zeitmessung gegen das Original, getrennt vom Zufallsvergleich, damit kaputte Eingaben den JIT
 * nicht verfaelschen. Aufruf: node tests/bench-ink.cjs <modul> */
const K = require('./fuzzkit.cjs');
const want = process.argv[2];
const groups = {};
groups['inkdraw'] = () => {
  const [O, H] = K.pair('inkdraw');
  globalThis.GrimoirePencil = K.pair('pencil')[0];
  const c = { globalAlpha: 1, n: 0, save() {}, restore() {}, beginPath() {}, moveTo(a) { this.n += a; }, lineTo(a) { this.n += a; }, quadraticCurveTo(a, b, d) { this.n += d; }, stroke() {}, arc() {}, fill() {} };
  for (const n of [50, 500, 5000]) {
    const s = { color: '#000', size: 3, tool: 'pen', points: K.line(n) };
    K.timing('drawStroke, ' + n + ' Punkte', () => O.drawStroke(c, s), () => H.drawStroke(c, s), n > 1000 ? 80 : 1000);
  }
  for (const n of [50, 500, 5000]) for (const paint of [false, true]) {
    const pts = K.line(n);
    const run = (M) => {
      const t = [];
      for (let k = 0; k < (n > 1000 ? 6 : 60); k++) {
        const raw = [], l = M.liveStroke();
        for (let i = 0; i < n; i += 4) {
          for (let j = i; j < Math.min(n, i + 4); j++) raw.push(pts[j]);
          const a = performance.now(), q = l.update(raw);
          if (paint) M.drawStroke(c, { color: '#000', size: 3, tool: 'pen', points: q, presmoothed: true });
          t.push(performance.now() - a);
        }
      }
      t.sort((x, y) => x - y);
      return [0.5, 0.99, 1].map((q) => (t[Math.min(t.length - 1, Math.floor(t.length * q))] * 1000).toFixed(1)).join(' / ');
    };
    run(O); run(H);
    console.log(('  pointermove ' + (paint ? 'mit' : 'ohne') + ' Zeichnen, bis ' + n).padEnd(44), 'JS', run(O), '  Blood', run(H), 'us (Median / p99 / max)');
  }
  const page = Array.from({ length: 2000 }, (_, i) => ({ color: '#000', size: 3, tool: 'pen', points: K.line(50, i % 900, i % 1300) }));
  K.timing('Seite mit 2000 Strichen zu 50 Punkten', () => page.forEach((s) => O.drawStroke(c, s)), () => page.forEach((s) => H.drawStroke(c, s)), 30);
};
groups['pencil'] = () => {
  const [O, H] = K.pair('pencil');
  const push = (M) => { const s = M.createStabilizer({ minDistance: 0.45 }); return () => { for (let i = 0; i < 100; i++) s.push({ x: i % 50, y: i % 37, p: 0.5 }, i * 4); }; };
  K.timing('Stabilisator, 100 Punkte', push(O), push(H), 1000);
  for (const n of [50, 500, 5000]) { const p = K.line(n); K.timing('chaikinSmooth, ' + n + ' Punkte', () => O.chaikinSmooth(p), () => H.chaikinSmooth(p), n > 1000 ? 100 : 1000); }
};
groups['erase'] = () => {
  const [O, H] = K.pair('erase');
  for (const n of [50, 500]) {
    const page = Array.from({ length: 2000 }, (_, i) => ({ id: i, tool: 'pen', size: 3, points: K.line(n, (i % 45) * 200, Math.floor(i / 45) * 200) }));
    const empty = { x: -500, y: -500 }, hit = { x: 200, y: 255 }, trail = Array.from({ length: 40 }, (_, i) => ({ x: 200 + i % 20, y: 250 + i % 7, t: i }));
    K.timing('Radierer frei, 2000 Striche zu ' + n, () => O.filterStrokesForErase(page, empty, undefined, {}), () => H.filterStrokesForErase(page, empty, undefined, {}), 300);
    K.timing('Radierer Treffer, 2000 Striche zu ' + n, () => O.filterStrokesForErase(page, hit, undefined, { mode: 'precision' }), () => H.filterStrokesForErase(page, hit, undefined, { mode: 'precision' }), 300);
    K.timing('Gekritzel, 2000 Striche zu ' + n, () => O.collectScribbleVictims(page, trail, undefined, {}), () => H.collectScribbleVictims(page, trail, undefined, {}), 300);
    const cold = (M) => () => M.filterStrokesForErase(page.map((s) => ({ ...s })), empty, undefined, {});
    K.timing('Erster Kontakt (Rechtecke), 2000 zu ' + n, cold(O), cold(H), 15);
  }
  const trail = Array.from({ length: 60 }, (_, i) => ({ x: i % 9 * 5, y: 3, t: i * 5 }));
  K.timing('Gekritzel erkennen, 60 Punkte', () => O.isScribbleGesture(trail), () => H.isScribbleGesture(trail), 2000);
};
groups['smart-ink-core'] = () => {
  const [O, H] = K.pair('smart-ink-core');
  const sample = (n) => ({ strokes: [{ points: K.line(n).map((p) => ({ x: Math.abs(p.x) / 80, y: p.y / 80, p: p.p })) }], advance: 0.8 });
  const p = { version: 1, id: 'p', name: 'x', glyphs: {}, words: {} };
  for (const c of 'abcdefghijklmnopqrstuvwxyz') p.glyphs[c] = [sample(25), sample(30), sample(28)];
  const text = 'das ist ein kurzer text zum testen '.repeat(30), o = { em: 14 };
  K.timing('generate, 1050 Zeichen', () => O.generate(p, text, o), () => H.generate(p, text, o), 60);
  K.timing('validateProfile, 78 Proben', () => O.validateProfile(p), () => H.validateProfile(p), 300);
};
groups.flow = () => {
  const [O, H] = K.pair('pageflow');
  for (const n of [12, 500]) {
    const l = O.buildLayout(Array(n).fill(1000)), top = l.height * 0.7;
    K.timing('buildLayout, ' + n + ' Seiten', () => O.buildLayout(l.heights), () => H.buildLayout(l.heights), 2000);
    K.timing('pageFromScroll + windowRange, ' + n, () => [O.pageFromScroll(l, top, 900), O.windowRange(l, top, 900)], () => [H.pageFromScroll(l, top, 900), H.windowRange(l, top, 900)], 2000);
  }
};
groups['contact-sheet'] = () => {
  const [O, H] = K.pair('contact-sheet');
  const sizes = Array(40).fill({ w: 1000, h: 1414 }), html = '<h2>Titel</h2><p>a &lt; b<br>&Uuml;ben</p><ul><li>eins</li></ul>'.repeat(200);
  K.timing('sheetLayout, 40 Seiten', () => O.sheetLayout(sizes), () => H.sheetLayout(sizes), 1000);
  K.timing('textBlocks, 13 KB', () => O.textBlocks(html), () => H.textBlocks(html), 200);
};
/* Kandidaten, die in JavaScript bleiben: ein Blood-Aufruf je Wert gegen das Original. */
groups.bleibt = () => {
  const B = require('../host/bridge.js');
  const L = require('../.repo/js/laser.js'), [P] = K.pair('pencil');
  const tiny = new Uint8Array(new Float64Array([1, 2, 3]).buffer);
  const each = (fn) => () => { for (let i = 0; i < 1000; i++) fn(i); };
  let sink = 0;
  K.timing('1000x laser.alphaFor gegen leeren Aufruf', each((i) => { sink += L.alphaFor(i, 700); }), each(() => B.callBytes(215, tiny)), 200);
  K.timing('1000x normalizePressure gegen leeren Aufruf', each((i) => { sink += P.normalizePressure(i / 900); }), each(() => B.callBytes(215, tiny)), 200);
  if (sink === 1) console.log(sink);
};
if (!groups[want]) throw new Error('Modul: ' + Object.keys(groups).join(', '));
groups[want]();
