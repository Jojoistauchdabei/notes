/* Original und Portierung in gleichen gestellten Seiten: dieselben Nachrichten (auch gefaelschte
 * Absender und Herkuenfte) muessen dasselbe bewirken. */
const fs = require('fs'), path = require('path'), vm = require('vm'), K = require('./fuzzkit.cjs'), { r, pick } = K;
const root = path.join(__dirname, '..'), read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const sources = [read('.repo/js/artcraft-host.js'), read('host/artcraft-host.js')], blood = require('../host/bridge.js');
const ORIGIN = 'https://example.test';
const count = { gefaelscht: 0, gespeichert: 0, geladen: 0, konflikt: 0, wiederherstellung: 0 };
function page(source, kind, options) {
  const log = [], nodes = [], listeners = {};
  const element = (tag) => {
    const parts = {}, e = {
      tag, isConnected: true, focus() { log.push('fokus ' + tag); }, remove() { e.isConnected = false; log.push('weg ' + tag); }, showModal() {}, close() {}, append(...a) { log.push('dazu ' + a.map((x) => x.tag + ':' + (x.textContent || '')).join()); },
      click() { log.push('download ' + e.download); }, contentWindow: { postMessage: (m, o) => log.push('post ' + m.type + m.name + (m.bytes && m.bytes.length) + o) },
      getContext: () => (options.gl ? { isContextLost: () => false, getExtension() {} } : null), querySelector: (n) => (parts[n] ||= element(n)),
    };
    nodes.push(e);
    return e;
  };
  const book = { id: 'b', title: options.title, updatedAt: 1, office: { kind, artcraftBytes: 'QUJD' } };
  const state = { books: options.gone ? [] : [book] };
  const ctx = vm.createContext({
    state, btoa, atob, Uint8Array, ArrayBuffer, Date: { now: () => 7 }, location: { origin: ORIGIN }, URL: { createObjectURL: () => 'blob:', revokeObjectURL() {} }, Blob: class {}, Event: class { preventDefault() {} }, navigator: {},
    document: { createElement: element, body: { append() {} } }, setTimeout: () => 0, clearTimeout() {}, showLibrary: () => log.push('bibliothek'), persistNow: () => log.push('persist'), FederBlood: blood,
    GrimoireStore: { saveNow: async () => { if (options.full) throw new Error('voll'); } }, FederwerkDialog: { confirm: async () => options.discard },
    FederwerkOfficeDoc: { keepConflictCopy: (b, over) => { log.push('kopie ' + over.title); const c = { ...b, ...over, id: 'kopie' }; state.books.push(c); return c; } },
  });
  ctx.window = { addEventListener: (t, f) => { listeners[t] = f; }, removeEventListener: (t) => { delete listeners[t]; } };
  vm.runInContext(source, ctx);
  return { log, state, book, listeners, open: () => ctx.window.openArtCraft(book), standalone: (a) => { const n = nodes.length; ctx.window.openCraftStandalone(a, 'T'); return [nodes.length > n, nodes.slice(n).flatMap((x) => [x.src, x.title])]; }, host: () => nodes[0] };
}
const buffer = (s) => Uint8Array.from(Buffer.from(s)).buffer;
(async () => {
  for (let i = 0; i < 2500; i++) {
    const kind = pick(['doc', 'doc', 'sheet', 'slides']), app = { doc: 'wordcraft', sheet: 'gridcraft', slides: 'deckcraft' }[kind], ext = { doc: 'docx', sheet: 'xlsx', slides: 'pptx' }[kind];
    const options = { gl: r(20) > 0, title: pick(['Bericht', 'a/b\\c', 'Ä 😀']), gone: r(12) === 0, full: r(8) === 0, discard: r(2) === 0 };
    const [a, b] = sources.map((s) => page(s, kind, options));
    await Promise.all([a.open(), b.open()]);
    K.check("Oeffnen", a.log.splice(0), b.log.splice(0), options);
    const steps = Array.from({ length: 10 }, () => ({
      who: pick(['frame', 'frame', 'frame', 'frame', 'frame', 'andere', 'null']), origin: pick([ORIGIN, ORIGIN, ORIGIN, ORIGIN, ORIGIN + '/', 'https://EXAMPLE.test', 'https://example.test.evil', 'null', '', undefined, 'https://example.test\ud800']),
      data: pick([null, 5, 'wordcraft:save', { type: pick([app + ':save', app + ':save', app + ':save', app + ':ready', app + ':dirty', app + ':failed', 'gridcraft:ready', app + ':', app.toUpperCase() + ':ready', app + ':save ', undefined, 7]) }]),
      extra: { name: pick(['Neu.' + ext, 'x/y.' + ext.toUpperCase(), 'bild.pdf', '', undefined, null, '.' + ext, 'a.' + ext + '.' + ext, 'halb\ud83d.' + ext]), dirty: pick([true, false, 1, '']), saveAs: pick([true, false, undefined]), error: pick([undefined, '', 'WebGL weg', 'wgpu', 'Surface lost', 'sonst <b>']) },
      body: pick(['A1', 'laenger '.repeat(9000), null]), sync: r(6) === 0, close: r(14) === 0,
    }));
    for (const s of steps) {
      if (s.sync) for (const x of [a, b]) x.book.office = { ...x.book.office, artcraftBytes: 'WFla' };
      const go = async (x) => {
        if (s.close) await x.host().querySelector('button').onclick?.({ preventDefault() {} });
        const frame = x.host().querySelector('iframe'), data = s.data && typeof s.data === 'object' ? { ...s.data, ...s.extra, bytes: s.body === null ? 'kein Puffer' : buffer(s.body) } : s.data;
        await x.listeners.message?.({ source: s.who === 'frame' ? frame.contentWindow : s.who === 'null' ? null : {}, origin: s.origin, data });
        // Ueber die Grenze wird ein halbes Emoji im Titel zu U+FFFD.
        return JSON.parse(JSON.stringify([x.log.splice(0), x.host().querySelector('span').textContent, x.state.books]).replace(/\\ud[89a-f][0-9a-f]{2}/g, '\ufffd'));
      };
      const [x, y] = [await go(a), await go(b)];
      if (!K.check('Nachricht', x, y, s)) break;
      const text = JSON.stringify(x), forged = s.who !== 'frame' || s.origin !== ORIGIN;
      if (forged && !s.close) { count.gefaelscht++; if (x[0].length || y[0].length) K.check('gefaelschte Nachricht wirkt', x[0], [], s); }
      if (text.includes('Lokal gespeichert')) count.gespeichert++;
      if (text.includes('post ')) count.geladen++;
      if (text.includes('kopie ')) count.konflikt++;
      if (text.includes('konnte nicht starten')) count.wiederherstellung++;
    }
  }
  for (const app of ['anicraft', 'photocraft', 'vectorcraft', 'pdfcraft', 'filmcraft', 'lightcraft', 'designcraft', 'effectcraft', 'figcraft', 'texturecraft', 'materialcraft', 'soundcraft', 'cadcraft', 'stencilcraft', 'craft-anything', 'wordcraft', '../evil', 'pdfcraft\n', 'PDFcraft', '', 'xpdfcraft', null]) {
    const [a, b] = sources.map((s) => page(s, 'doc', { gl: true, title: 'T' }));
    K.compare('standalone', () => a.standalone(app), () => b.standalone(app), app);
  }
  K.done('artcraft-host');
  console.log('  erreicht: ' + JSON.stringify(count));
  if (Object.values(count).includes(0)) process.exitCode = 1;
})();
