/* Laedt js/app.js (Original) oder host/app.js (Port) vollstaendig in einen eigenen Kontext:
 * eigene Uhr, eigener Zufall, kleines DOM, protokollierte Seiteneffekte. Bei gleicher
 * Eingabe muessen beide Kontexte denselben Zustand und dasselbe Protokoll liefern. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const here = path.join(__dirname, '..'), repo = fs.realpathSync(fs.existsSync(here + '/.repo') ? here + '/.repo' : here + '/..');
// Wie im Browser als Skripte im selben Kontext, damit auch sie dessen Uhr und Zufall benutzen.
const MODULES = ['inkdraw', 'paper-templates', 'flashcards', 'pages-import', 'erase', 'pencil', 'laser', 'split', 'folders', 'ink-index', 'pageflow', 'graph', 'format-doc', 'office-doc'];
const scripts = MODULES.map((n) => new vm.Script(fs.readFileSync(path.join(repo, 'js', n + '.js'), 'utf8'), { filename: n + '.js' }));
const plain = (v) => JSON.parse(JSON.stringify(v));

class El {
  constructor(env, id, tag = 'div') { this.env = env; this._id = id || ''; this.tagName = tag.toUpperCase(); this.nodeType = 1; this.childNodes = []; this.parentNode = null; this.attrs = {}; this.ls = {}; this.dataset = {}; this.text = ''; this.value = ''; this.hidden = false; this.disabled = false; this.checked = false; this.scrollTop = 0; this.scrollLeft = 0; this.isConnected = true; this.width = 0; this.height = 0; this.files = []; this.ink = '';
    const css = (this.css = {}); this.style = new Proxy({ setProperty: (k, v) => { css[k] = String(v); }, removeProperty: (k) => { delete css[k]; }, getPropertyValue: (k) => css[k] || '' }, { get: (t, k) => t[k] ?? css[k] ?? '', set: (t, k, v) => { if (!/^NaN/.test(v)) css[k] = String(v); /* sonst ungueltig, wie im Browser */ return true; } });
    const c = (this.classes = new Set()); this.classList = { add: (...x) => x.forEach((k) => c.add(k)), remove: (...x) => x.forEach((k) => c.delete(k)), contains: (k) => c.has(k), toggle: (k, f) => { const on = f === undefined ? !c.has(k) : !!f; if (on) c.add(k); else c.delete(k); return on; } }; }
  get id() { return this._id; }
  set id(v) { this._id = v; this.env.byId.set(v, this); }
  get className() { return [...this.classes].join(' '); }
  set className(v) { this.classes.clear(); String(v).split(/\s+/).filter(Boolean).forEach((k) => this.classes.add(k)); }
  get textContent() { return this.childNodes.length ? this.childNodes.map((c) => c.textContent).join('') : this.text; }
  set textContent(v) { this.childNodes = []; this.text = String(v); }
  get innerHTML() { return this.text; }
  set innerHTML(v) { this.childNodes = []; this.text = String(v); }
  get firstChild() { return this.childNodes[0] || null; } get options() { return this.childNodes.filter((c) => c.tagName === 'OPTION'); }
  get parentElement() { return this.parentNode; }
  get offsetHeight() { return Number.parseFloat(this.css['--slot-max-w'] || 500) * 1.4; }
  get offsetWidth() { return 100; } get offsetTop() { return 0; }
  get clientHeight() { return this.env.size('ch' + this._id, 300, 1100); }
  get clientWidth() { return this.env.size('cw' + this._id, 300, 1500); }
  setAttribute(k, v) {
    if (k === 'class') { this.className = v; return; }
    if (k === 'style') { for (const n in this.css) delete this.css[n]; for (const d of String(v).split(';')) { const i = d.indexOf(':'); if (i > 0) this.css[d.slice(0, i).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = d.slice(i + 1); } return; }
    this.attrs[k] = String(v); if (k === 'id') this.id = v;
  }
  getAttribute(k) { return this.attrs[k] ?? null; }
  removeAttribute(k) { if (k === 'style') for (const n in this.css) delete this.css[n]; delete this.attrs[k]; if (k === 'id') { this.env.byId.delete(this._id); this._id = ''; } }
  // Im Browser spiegeln diese Eigenschaften ihr Attribut.
  get title() { return this.attrs.title || ''; } set title(v) { this.attrs.title = String(v); }
  get src() { return this.attrs.src || ''; } set src(v) { this.attrs.src = String(v); }
  get draggable() { return this.attrs.draggable !== 'false'; } set draggable(v) { this.attrs.draggable = String(!!v); }
  addEventListener(t, f) { (this.ls[t] ||= []).push(f); }
  removeEventListener(t, f) { this.ls[t] = (this.ls[t] || []).filter((x) => x !== f); }
  dispatchEvent() { return true; }
  fire(type, ev = {}) { const e = { type, target: this, currentTarget: this, cancelable: true, prevented: 0, preventDefault() { this.prevented++; }, stopPropagation() {}, ...ev }; for (const f of [...(this.ls[type] || [])]) f(e); this.env.log.push([type, e.prevented]); return e; }
  appendChild(c) { c.remove?.(); c.parentNode = this; this.childNodes.push(c); return c; }
  append(...c) { c.forEach((x) => (typeof x === 'string' ? 0 : this.appendChild(x))); }
  get ownerDocument() { const e = this.env; return { createElement: (t) => new El(e, '', t), createElementNS: (_, t) => new El(e, '', t), createTextNode: (t) => { const n = new El(e, '', '#text'); n.nodeType = 3; n.text = t; return n; } }; }
  get nodeValue() { return this.text; } set nodeValue(v) { this.text = v; }
  insertBefore(c, ref) { c.remove?.(); c.parentNode = this; const i = ref ? this.childNodes.indexOf(ref) : -1; this.childNodes.splice(i < 0 ? this.childNodes.length : i, 0, c); return c; }
  removeChild(c) { this.childNodes = this.childNodes.filter((x) => x !== c); c.parentNode = null; return c; }
  remove() { this.parentNode?.removeChild(this); }
  // Aufbau der Seitenvorschau vergleicht der Browsertest, hier nur Seiten und Markierung.
  rail() { return this.childNodes.map((c) => [c.attrs['data-pid'], c.classes.has('selected'), c.childNodes[0]?.ink]).filter((x) => x[0]); }
  replaceChildren() { this.childNodes = []; this.text = ''; }
  querySelector(s) { if (s === '.btn-label') { if (!this.label) { this.label = new El(this.env, '', 'span'); this.label.className = 'btn-label'; this.appendChild(this.label); } return this.label; } const m = /^\[data-part="(\w+)"\]$/.exec(s); if (!m) return null; const find = (n) => { for (const c of n.childNodes) { if (c.attrs?.['data-part'] === m[1]) return c; const d = c.childNodes && find(c); if (d) return d; } return null; }; return find(this); }
  querySelectorAll() { return []; }
  contains(x) { return x === this; }
  closest(s) { let n = this; while (n) { if (s.startsWith('.') && s.split(',').some((q) => n.classes?.has(q.trim().slice(1)))) return n; n = n.parentNode; } return null; }
  getClientRects() { return [1]; }
  getBoundingClientRect() { const e = this.env, k = this._id || this.className; const w = e.size('w' + k, 40, 900), h = e.size('h' + k, 20, 900), l = e.size('l' + k, 0, 500), t = e.size('t' + k, 0, 700); return { left: l, top: t, width: w, height: h, right: l + w, bottom: t + h }; }
  getContext() { const el = this; return (this.ctx ||= new Proxy({ measureText: (s) => ({ width: s.length * 9 }) }, { get: (t, k) => t[k] ?? ((...a) => { if ((k === 'fillRect' || k === 'clearRect') && !a[0] && !a[1]) el.ink = ''; /* alles uebermalt */ const look = /^(stroke|fill)/.test(k) ? [k[0] === 's' ? t.strokeStyle : t.fillStyle, k[0] === 's' ? t.lineWidth : '', t.globalAlpha, t.shadowBlur, t.font].map((x) => (typeof x === 'number' ? Math.round(x * 1e6) / 1e6 : x ?? '')).join('/') : k === 'save' || k === 'restore' ? null : ''; if (k === 'save') (t._s ||= []).push({ ...t, _s: 0 }); if (k === 'restore' && t._s?.length) { const old = t._s.pop(), list = t._s; for (const n in t) delete t[n]; Object.assign(t, old, { _s: list }); } if (look === null) return; el.ink = (el.ink + k + look + a.map((x) => (typeof x === 'number' ? Math.round(x * 1e6) / 1e6 : '')).join()).slice(-3000); }), set: (t, k, v) => { t[k] = v; return true; } })); }
  setPointerCapture() {} releasePointerCapture() {} focus() {} click() { this.fire('click'); } scrollTo(o) { this.scrollTop = o.top; } scrollIntoView() {}
  dump() {
    // Reiner Text zaehlt gleich, ob als Eigenschaft oder als Textknoten gesetzt; leerer Stil wie keiner.
    const plain = this.childNodes.every((c) => c.nodeType === 3), sorted = (o) => Object.fromEntries(Object.entries(o).filter((x) => x[1] !== '').sort((a, b) => (a[0] < b[0] ? -1 : 1)));
    return [this._id, this.tagName, [...this.classes].sort(), sorted(this.css), sorted(this.attrs), plain ? this.textContent : this.text, String(this.value), this.checked, this.hidden, this.scrollTop, this.scrollLeft, this.ink, plain ? [] : this.childNodes.map((c) => c.dump?.())];
  }
}

/** `port`: host/app.js, sonst js/app.js. `books`: gespeicherter Stand beim Start. */
function load(port, { books = [], folders = [], patch } = {}) {
  let seed = 11, clock = 1700000000000, timer = 0;
  const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const env = { byId: new Map(), log: [], timers: new Map(), frames: [], sizes: 1, storage: new Map() };
  env.size = (key, lo, hi) => { let h = env.sizes; for (const c of key) h = (h * 31 + c.charCodeAt(0)) >>> 0; return lo + ((h % 10007) / 10007) * (hi - lo); };
  const el = (id, tag) => { const e = new El(env, id, tag); if (id) env.byId.set(id, e); return e; };
  const tools = ['pen', 'marker', 'eraser', 'text', 'move', 'laser'].map((t) => { const b = el('tool-' + t, 'button'); b.classList.add('mini-button'); b.dataset.tool = t; return b; });
  const documentStub = Object.assign(el('', 'document'), {
    getElementById: (id) => (id === 'creationWheel' || id === 'conflictBanner' || /^(libraryPlus|appMenu)/.test(id) ? null : env.byId.get(id) || (/^(stage|drawCanvas|overlayCanvas|bgLayer|imgLayer|textLayer)B?$/.test(id) ? null : el(id))),
    createElement: (t) => new El(env, '', t), querySelector: (s) => (/^#\w+$/.test(s) ? documentStub.getElementById(s.slice(1)) : s.startsWith('#toolButtons') ? env.byId.get('tool-' + /data-tool="(\w+)"/.exec(s)[1]) : s === '#fingerDrawToggle .btn-label' ? documentStub.getElementById('fingerDrawToggle').querySelector('.btn-label') : s === '.toolbar' ? env.byId.get('toolbar') || el('toolbar') : s === '.app-header' ? env.byId.get('hdr') || el('hdr') : s.includes('book-nav') ? env.byId.get('nav') || el('nav') : null),
    querySelectorAll: (s) => (s === '#toolButtons .mini-button' ? tools : []), activeElement: null, documentElement: el('root'), body: el('body'), head: el('head'), baseURI: 'http://x/', scrollingElement: { scrollHeight: 2000 },
  });
  class FakeDate extends Date { constructor(...a) { if (a.length) super(...a); else super(clock); } static now() { return clock; } }
  const note = (name) => (...a) => { env.log.push([name, ...a.map((x) => (x && typeof x === 'object' ? plain(x) : x))]); };
  const g = {
    console: { ...console, error: note('console.error'), warn: note('console.warn') }, URL, Blob, TextEncoder, TextDecoder, document: documentStub, Math: Object.assign(Object.create(Math), { random: rnd }), Date: FakeDate,
    setTimeout: (f, ms) => { env.timers.set(++timer, { f, at: clock + (ms || 0) }); return timer; }, clearTimeout: (id) => env.timers.delete(id), setInterval: () => 0, clearInterval() {},
    requestAnimationFrame: (f) => { env.frames.push(f); return env.frames.length; }, cancelAnimationFrame() {}, getComputedStyle: () => ({ getPropertyValue: () => '7px' }),
    localStorage: { getItem: (k) => env.storage.get(k) ?? null, setItem: (k, v) => { env.storage.set(k, String(v)); }, removeItem: (k) => env.storage.delete(k) },
    navigator: {}, location: { hash: '' }, alert: note('alert'), CustomEvent: class { constructor(type) { this.type = type; } }, Event: class {}, MutationObserver: class { observe() {} }, DOMParser: class { parseFromString(s) { return { body: { textContent: String(s).replace(/<[^>]*>/g, '') } }; } },
    innerWidth: 1200, innerHeight: 900, devicePixelRatio: 1, scrollY: 0, scrollTo() {}, ls: {},
    GoodNotes: { mapPage: (p) => ({ strokes: [], texts: p.texts }), exportGoodNotes: () => 'zip' },
    FederwerkDialog: { confirm: async () => true, prompt: async () => 'Neu ' + clock }, FederwerkMove: { applyOrder: (pages, order) => order.map((id) => pages.find((p) => p.id === id)).filter(Boolean).concat(pages.filter((p) => !order.includes(p.id))), dismissMoveToast() {} },
    FederwerkLive: { isReadonlyGuest: () => env.readonly, emitLocalStroke: note('live-stroke'), emitLocalStrokeDeletes: note('live-delete'), emitLocalText: note('live-text') },
    // Ein anderer Tab: `env.other` aendert den Stand beim naechsten Abgleich (js/store.js).
    GrimoireStore: { STAMP_KEY: 'fw-stamp', mergeOtherTab: (st) => env.other?.(st), absorbOtherTab: async (st) => env.other?.(st), init: async () => ({ books: plain(books), folders: plain(folders), openBookId: books[0]?.id, openPageId: books[0]?.pages[0]?.id }), subscribe() {}, url: (r) => r, backupOnly: () => false, saveNow: async (s) => { env.log.push(['saveNow', clock, JSON.stringify(s)]); }, inlineBook: async (b) => plain(b), extractBook: async () => {}, putDataUrl: async (u) => u, putBlob: async () => 'blob:1' },
  };
  g.window = g; g.globalThis = g; g.addEventListener = (t, f) => (g.ls[t] ||= []).push(f); g.removeEventListener = (t, f) => { g.ls[t] = (g.ls[t] || []).filter((x) => x !== f); }; g.dispatchEvent = (e) => { env.log.push(['event', e.type]); };
  if (port) {
    for (const n of require('./app-source.cjs').shells) require('../host/' + n);
    for (const k of Object.keys(globalThis)) if (/^FederwerkApp[A-Z]/.test(k)) g[k] = globalThis[k]; // eigene Huellen weiterer Bereiche
    Object.assign(g, { FederBlood: require('../host/bridge.js'), FederDom: require('../host/dom.js'), FederwerkAppCore: require('../host/app-core.js') });
  }
  vm.createContext(g);
  for (const script of scripts) script.runInContext(g);
  for (const i of ['', 'B']) for (const id of ['stageScroll', 'stageStack', 'pageRail', 'pane1']) el(id + i);
  // Der Zwei-Finger-Zoom haengt nur an der Editoransicht.
  for (const i of ['', 'B']) { const box = el('editor' + i); box.classList.add('ink-editor'); box.appendChild(env.byId.get('stageScroll' + i)); }
  documentStub.getElementById('viewBook').classList.add('active');
  // Die Bibliothek vergleicht der Browsertest; hier zaehlt nur, wann sie neu gezeichnet wird.
  // Bereiche mit eigener Huelle bauen ihre Bedienelemente anders auf; die vergleicht tests/browser/steps-parts.js.
  const elsewhere = fs.existsSync(path.join(here, 'host/app-split.js')) ? /^(bookSelect|bookTitle|paperSelect|pageFormat|pane|split|graph|settings|conflict|body$|bgLayer)/ : /^$/;
  const ownGraph = /\blet graphLayout\b/.test(require('./app-source.cjs').read()); // sonst gehoert er einer eigenen Huelle
  const quiet = `;renderLibrary = () => { __note('renderLibrary'); }; renderDashboardRecent = () => {};
    globalThis.__get = () => ({ state, split, undoStack, redoStack, tool, selectedBox, selectedImg, selectedStrokeIds, selectedStrokePageId, drawing: drawing && { ...drawing, stabilizer: 0 }, eraseTrail, graphLayout: ${ownGraph ? 'graphLayout' : 0}, activeFolderId, paneUI });
    globalThis.__set = (f) => f({ get state() { return state; }, get split() { return split; } });`;
  g.__note = (n) => env.log.push([n]);
  let src = port ? require('./app-source.cjs').read() : fs.readFileSync(path.join(repo, 'js/app.js'), 'utf8');
  if (patch) src = patch(src);
  vm.runInContext(src + quiet, g, { filename: port ? 'host/app.js' : 'js/app.js' });
  return {
    g, env, el: documentStub.getElementById, get: () => g.__get(),
    async settle() { for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); },
    tick(ms) { clock += ms; for (const [id, t] of [...env.timers]) if (t.at <= clock) { env.timers.delete(id); t.f(); } for (const f of env.frames.splice(0)) f(); },
    stage: (i = 0) => env.byId.get(i ? 'stageB' : 'stage'),
    keydown(ev) { return documentStub.fire('keydown', ev); },
    windowEvent(type, ev) { for (const f of [...(g.ls[type] || [])]) f(ev); },
    /** Alles Sichtbare und Gespeicherte als Text. */
    dump(full) { const s = g.__get(); return JSON.stringify([s, [...env.storage], env.log.splice(0), full ? [...env.byId].filter(([k]) => !elsewhere.test(k)).sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([k, e]) => [k, e.parentNode ? 0 : k.startsWith('pageRail') ? [[...e.classes], e.rail()] : e.dump()]) : 0], (k, v) => (v === undefined ? '__undef' : typeof v === 'number' && !Number.isInteger(v) && Math.abs(v) < 1e12 ? Math.round(v * 1e7) / 1e7 : v))
      // exp() weicht zwischen V8 und Blood in der letzten Stelle ab; nur diese Anzeigegroesse darf das.
      .replace(/"--paper-scale":"([\d.]+)"/g, (m, x) => '"--paper-scale":' + (+x).toFixed(12)); },
  };
}
const firstDiff = (a, b) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return i === a.length && i === b.length ? null : '\n  Original …' + a.slice(Math.max(0, i - 160), i + 200) + '\n  Port     …' + b.slice(Math.max(0, i - 160), i + 200); };
module.exports = { load, firstDiff, repo, plain };
