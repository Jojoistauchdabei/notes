/* fake-dom als ganze Seite: body, IDs, classList, <select>, blubbernde Klicks. Der Kontext
 * `page()` reicht, um eine Huelle samt Browserteil in vm auszufuehren. */
const vm = require('node:vm'), fs = require('node:fs'), path = require('node:path');
const { document: base } = require('./fake-dom.cjs');
const E = base.createElement('x').constructor;
const def = (name, d) => Object.defineProperty(E.prototype, name, { configurable: true, ...d });
def('id', { get() { return this.attrs.get('id') || ''; }, set(v) { this.attrs.set('id', String(v)); } });
def('className', { get() { return this.attrs.get('class') || ''; }, set(v) { this.attrs.set('class', String(v)); } });
def('isConnected', { get() { let n = this; while (n.parentNode) n = n.parentNode; return n.tag === 'body'; } });
def('textContent', {
  get() { return this.childNodes.map((c) => (c.nodeValue === undefined ? c.textContent : c.nodeValue)).join(''); },
  set(v) { this.replaceChildren(); this.appendChild(this.ownerDocument.createTextNode(String(v))); },
});
def('value', {
  get() {
    if (this.tag !== 'select') return this._v === undefined ? '' : this._v;
    const all = this.childNodes.map((o) => o.value);
    return this._v !== undefined ? (all.includes(this._v) ? this._v : '') : all[0] || '';
  },
  // Wie im Browser: ein unbekannter Wert waehlt nichts aus.
  set(v) { this._v = this.tag === 'select' && !this.childNodes.some((o) => o.value === v) ? '\0' : v; },
});
def('classList', {
  get() {
    const el = this, all = () => new Set(el.className.split(/\s+/).filter(Boolean)), put = (s) => { el.className = [...s].join(' '); };
    return {
      contains: (c) => all().has(c),
      add(c) { put(all().add(c)); }, remove(c) { const s = all(); s.delete(c); put(s); },
      toggle(c, on) { if (on === undefined ? !all().has(c) : on) this.add(c); else this.remove(c); },
    };
  },
});
E.prototype.focus = function () { this.ownerDocument.activeElement = this; };
E.prototype.select = function () { this.selected_ = true; };
E.prototype.all = function* () { for (const c of this.childNodes) if (c instanceof E) { yield c; yield* c.all(); } };
E.prototype.querySelector = function (s) {
  const m = /^(?::scope > )?\.([\w-]+)$/.exec(s);
  for (const c of s.startsWith(':scope') ? this.childNodes : this.all()) if (c instanceof E && m && c.classList.contains(m[1])) return c;
  return null;
};
/* Ereignis mit Aufsteigen bis zum body. */
E.prototype.emit = function (type, extra = {}) {
  for (let n = this; n; n = n.parentNode) for (const f of [...(n.ls[type] || [])]) f({ target: this, preventDefault() {}, ...extra });
};

function page(ids = [], globals = {}) {
  const document = Object.create(base), listeners = {};
  document.body = document.createElement('body');
  document.getElementById = (id) => { for (const e of document.body.all()) if (e.id === id) return e; return null; };
  document.addEventListener = (t, f) => { (listeners[t] ||= []).push(f); };
  document.removeEventListener = () => {};
  document.fire = (t, e = {}) => (listeners[t] || []).forEach((f) => f({ preventDefault() {}, ...e }));
  for (const id of ids) { const e = document.createElement('div'); e.id = id; document.body.appendChild(e); }
  const ctx = {
    console, TextEncoder, TextDecoder, crypto, performance, URL, Blob, setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    addEventListener(t, f) { (listeners['window:' + t] ||= []).push(f); }, removeEventListener() {},
    location: { hash: '', origin: 'https://test.invalid', pathname: '/', search: '' }, navigator: { onLine: true }, document, ...globals,
  };
  ctx.FederBlood = require('../host/bridge.js');
  // Eigene Laufzeit je Seite: Auftraege haengen sonst an der zuletzt geladenen.
  const dom = path.join(__dirname, '../host/dom.js');
  delete require.cache[dom];
  ctx.FederDom = require(dom);
  vm.createContext(ctx);
  ctx.window = ctx;
  ctx.run = (name) => vm.runInContext(fs.readFileSync(path.join(__dirname, '../host', name + '.js'), 'utf8'), ctx, { filename: name + '.js' });
  ctx.$ = document.getElementById;
  return ctx;
}
module.exports = { page, settle: () => new Promise((r) => setTimeout(r, 5)) };
