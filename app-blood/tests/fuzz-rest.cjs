/* Restliche Entscheidungen (Operationen 951-959) gegen das Original, ueber die echten Module. */
const fs = require('fs'), path = require('path'), vm = require('vm'), F = require('./fuzzkit-import.cjs'), { r, pick, some, f, cmp, load, done } = F;
const root = path.join(__dirname, '..'), B = require('../host/bridge.js'), Pack = require('../host/pack.js');
const text = (which, m) => fs.readFileSync(path.join(root, which ? 'host' : '.repo/js', m + '.js'), 'utf8');
const between = (s, a, b) => { const i = s.indexOf(a), j = s.indexOf(b, i); if (i < 0 || j < 0) throw new Error('Ausschnitt fehlt: ' + a); return s.slice(i, j); };
const names = ['Mathe', 'Ä & <b>', '😀.pdf', '', 'x"y', '\ufeffa', 'Halb \ud83d', 'a\nb'];
const well = (v) => JSON.parse(JSON.stringify(v), (k, x) => (typeof x === 'string' ? x.toWellFormed() : x));
const settle = async (g) => { try { return await g(); } catch (e) { return { fehler: e.message }; } };
const both = async (what, g, h, arg) => { const a = await settle(g), b = await settle(h); cmp(what, () => a, () => b, arg); };

(async () => {
  // Bildqualitaet: Encoder-Attrappe mit beliebigen Groessen, auch Aussetzern. Gleiche Anfragen, gleiches Ergebnis.
  const [OA, OB] = load('optimize'), blobs = new Map(), blob = (n) => blobs.get(n) || (blobs.set(n, new Uint8Array(n)), blobs.get(n));
  const T = OA.TARGET_BYTES, sizes = [0, 1, 1000, 150000, 200000, T - 1, T, T + 1, 400000, 500000, 700000];
  for (let i = 0; i < 12000; i++) {
    const input = blob(pick(sizes)), mime = pick(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/jpg']), w = pick([10, 1600, 1601, 5000]), h = pick([10, 900, 4000]);
    const falling = r(2) ? pick(sizes) : 0, plan = some(8, (_, k) => (r(12) ? falling ? Math.max(0, falling - k * 40000) : pick(sizes) : pick([null, 'leer', 'wurf']))), alpha = pick([true, false, null]), out = pick([undefined, 'image/jpg', 'image/png']);
    const go = (O) => async () => {
      const asked = [];
      const res = await O.optimizeImageAdaptive(input, mime, {
        decode: async () => ({ width: w, height: h, close() { asked.push('zu'); } }), draw: () => ({ canvas: {}, ctx: {} }), detectAlpha: () => alpha,
        encode: async (c, m, q) => { const n = plan[asked.length]; asked.push([m, q]); if (n === 'wurf') throw new Error('kaputt'); return n === null ? null : n === 'leer' ? {} : { bytes: blob(n), mime: out }; },
      });
      return { ...res, bytes: res.bytes.length, original: res.bytes === input, asked, keys: Object.keys(res) };
    };
    await both('Bildqualitaet', go(OA), go(OB), [input.length, mime, w, h, plan, alpha]);
  }
  // Seitenformat, Offline-Hinweis, Exportmassstab
  const [PA, PB] = load('pages-import'), [GA, GB] = load('goodnotes').map((G) => G._internals);
  const odd = [0, -5, 199.4, 199.5, 200, 999.5, 1000, 1000.4, 1414, 1413.5, 2400, 2400.4, 2400.5, 9999, NaN, Infinity, null, undefined, '1414', 'x', true];
  const size = () => pick([() => ({ w: pick(odd), h: pick(odd) }), () => ({ w: pick([1000, 1414]), h: pick([1000, 1414]) }), () => ({ w: f(150, 2500), h: f(150, 2500) }), () => pick([null, undefined, 'a4p', 'a4l', 'square', 'constructor', 'x', 5, [], {}])])();
  for (let i = 0; i < 20000; i++) {
    const s = size(), n = pick([...names, null, undefined, 5]), no = pick([null, undefined, 1, 12, 0, '3']);
    cmp('Format', () => [PA.matchPageFormat(s), PA.formatLabel(s)], () => [PB.matchPageFormat(s), PB.formatLabel(s)], s);
    cmp('Offline-Hinweis', () => well(PA.offlinePdfFallbackHtml(n, no)), () => PB.offlinePdfFallbackHtml(n, no), [n, no]);
    const page = pick([{ size: s }, { size: s }, {}, null]);
    cmp('Exportmassstab', () => GA.pageExportScale(page), () => GB.pageExportScale(page), page);
  }
  // Anhaenge: Beschriftung und Hinweis ueber render() mit Attrappen fuer die Sammelbilder
  const [CA, CB] = load('chat-attachments'), labels = [];
  globalThis.document = { createElement: () => ({}) }; globalThis.window = {};
  globalThis.FederwerkSheets = { JPEG_QUALITY: 0.7, chunk: (p) => [p], composeSheet: async (g) => { labels.push(g.map((p) => p.label)); return { canvas: { toDataURL: () => 'x' }, layout: { width: 1000, height: 500, cellW: pick([9000]) } }; } };
  for (let i = 0; i < 4000; i++) {
    const n = r(20) ? 1 + r(4) : 20 + r(40), sel = some(n, () => { const total = 1 + r(9), from = 1 + r(total), to = Math.min(total, from + r(3)); return { from, to, source: { name: pick(names), total, open: async () => ({ page: async () => ({ text: async () => '' }), close() {} }) } }; });
    const go = (C) => async () => { labels.length = 0; const p = await C.render(sel, 'q'); return well([p.note, p.images, p.tokens, p.pageCount, labels]); };
    await both('Anhang', go(CA), go(CB), sel.map((s) => [s.source.name, s.from, s.to, s.source.total]));
  }
  // Autokorrektur-Leiste: die Funktion aus dem Quelltext, Masse aus einer Attrappe
  const placer = (which) => new Function('bar', 'window', 'B', between(text(which, 'autocorrect'), '  function positionBar(el) {', '  function repositionBar()') + 'return positionBar;');
  const PLA = placer(0), PLB = placer(1);
  for (let i = 0; i < 12000; i++) {
    const v = () => (r(3) ? f(-50, 900) : pick([0, 8, 16, 48, 64, 520, 536, 700])), port = r(3) ? { offsetLeft: v(), offsetTop: v(), width: v(), height: v() } : null, a = [v(), v(), v(), v()], tall = v(), short = v(), form = r(2);
    const go = (P) => () => {
      const style = {}, seen = [], bar = { classList: { contains: () => true }, style: new Proxy(style, { set: (t, k, x) => { seen.push([k, x]); t[k] = x; return true; } }), getBoundingClientRect: () => ({ width: parseFloat(style.width) || 0, height: seen.length > 3 ? short : tall }) };
      const box = { getBoundingClientRect: () => ({ left: a[0], top: a[1], width: a[2], bottom: a[1] + a[3] }) };
      P(bar, { visualViewport: port, innerWidth: 1200, innerHeight: 800 }, B)(form ? box : { closest: () => box });
      return seen;
    };
    cmp('Leiste', go(PLA), go(PLB), [port, a, tall, short]);
  }
  // Rasterflaeche einer Schreibzeile und Folie auf dem zweiten Schirm
  const canvas = () => { const log = []; return { log, getContext: () => new Proxy({}, { get: (t, k) => (k === 'getImageData' ? () => { throw new Error('fertig'); } : (...x) => log.push([k, ...x])), set: () => true }) }; };
  const rec = (which) => new Function('document', 'drawStroke', between(text(which, 'handwriting'), '  function recognize(line, onProgress) {', '  async function read(all)') + 'return recognize;');
  const RA = rec(0), RB = rec(1); globalThis.FederBlood = B;
  const siz = (which) => new Function('window', between(text(which, 'present-view'), '  var MAX_PIXELS', which ? '  /* Leiste' : '  /* Leiste') .replace(/^/, '') + between(text(which, 'present-view'), '  function sizeCanvas(cv, d) {', '  function clearCanvas(cv)') + 'return sizeCanvas;');
  const SA = siz(0), SB = new Function('window', between(text(1, 'present-view'), '  function sizeCanvas(cv, d) {', '  function clearCanvas(cv)') + 'return sizeCanvas;');
  for (let i = 0; i < 12000; i++) {
    const l = f(-20, 900), t = f(0, 1400), line = { l, t, r: l + pick([0, f(0, 30), f(0, 2500)]), b: t + pick([0, f(0, 20), f(0, 500)]), items: [] };
    const go = (R) => () => { const c = canvas(); try { R({ createElement: () => c }, () => {})(line); } catch (e) { if (e.message !== 'fertig') throw e; } return [c.width, c.height, c.log]; };
    cmp('Zeilenraster', go(RA), go(RB), line);
    const d = r(4) ? { w: Math.round(f(200, 2400)), h: Math.round(f(200, 2400)) } : { w: pick([1000, 1500, 2400]), h: pick([1000, 1414, 1500, 2400]) }, ratio = pick([1, 2, 3, 1.5, 1.25, 0.5, 0, undefined, f(0.3, 4)]);
    const show = (S) => () => { const c = canvas(); S({ devicePixelRatio: ratio })(c, d); return [c.width, c.height, c.log]; };
    cmp('Folie', show(SA), show(SB), [d, ratio]);
  }
  // Bericht nach dem Abgleich: echte Oberflaeche, der Abgleich selbst liefert zufaellige Ergebnisse
  const ui = (which) => {
    const nodes = {}, status = [], win = { addEventListener() {}, dispatchEvent: (e) => status.push(e.detail) };
    const ctx = vm.createContext({ window: win, document: { addEventListener() {}, getElementById: (k) => (nodes[k] ||= {}) }, navigator: { onLine: true }, CustomEvent: class { constructor(t, o) { this.detail = o.detail; } }, Date: class extends Date { constructor() { super(1767000000000); } static now() { return 1767000000000; } }, console, FederPack: Pack, FederBlood: B });
    vm.runInContext(text(which, 'appwrite-sync'), ctx);
    return async (result) => { status.length = 0; win.FederwerkSyncUI._errors = []; win.FederwerkSync.syncNow = async () => result; await win.FederwerkSyncUI.syncNow(); return well([nodes.awDbStatus.textContent, win.FederwerkSyncUI._errors, status]); };
  };
  const UA = ui(0), UB = ui(1);
  for (let i = 0; i < 10000; i++) {
    const c = () => (r(2) ? 0 : r(60)), result = { pushed: c(), pulled: c(), downloaded: c(), deleted: c(), conflicts: some(r(3), () => pick(names)), conflictCopies: [], errors: some(r(3), () => pick(names)), missingImages: some(r(3), () => ({ id: 'x', title: pick(names), count: 1 + r(9) })) };
    await both('Bericht', () => UA(result), () => UB(result), result);
  }
  done('rest');
})();
