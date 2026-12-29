/* Kleines DOM fuer Node: gerade genug fuer host/dom.js. */
class N {
  constructor(doc) { this.ownerDocument = doc; this.childNodes = []; this.parentNode = null; }
  _cut(c) { if (c.parentNode) c.parentNode.childNodes.splice(c.parentNode.childNodes.indexOf(c), 1); }
  insertBefore(c, ref) {
    if (ref === c) return c;
    this._cut(c);
    const i = ref ? this.childNodes.indexOf(ref) : this.childNodes.length;
    if (i < 0) throw new Error('NotFoundError');
    this.childNodes.splice(i, 0, c); c.parentNode = this; return c;
  }
  appendChild(c) { return this.insertBefore(c, null); }
  removeChild(c) { if (c?.parentNode !== this) throw new Error('NotFoundError'); this._cut(c); c.parentNode = null; return c; }
  replaceChildren() { this.childNodes = []; }
}
class T extends N { constructor(d, s) { super(d); this.nodeValue = s; } html() { return this.nodeValue.replace(/&/g, '&amp;').replace(/</g, '&lt;'); } }
class E extends N {
  constructor(d, tag, ns) { super(d); this.tag = tag; this.namespaceURI = ns || null; this.attrs = new Map(); this.ls = {}; }
  setAttribute(k, v) { this.attrs.set(k, String(v)); }
  removeAttribute(k) { this.attrs.delete(k); }
  addEventListener(t, f) { (this.ls[t] ||= []).push(f); }
  removeEventListener(t, f) { this.ls[t] = (this.ls[t] || []).filter((x) => x !== f); }
  get isConnected() { let n = this; while (n.parentNode) n = n.parentNode; return !!n.isBody; }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  focus() {}
  select() {}
  fire(type, extra = {}) { for (const f of [...(this.ls[type] || [])]) f({ target: this, preventDefault() {}, ...extra }); }
  html() { return `<${this.tag}${[...this.attrs].sort().map(([k, v]) => ` ${k}="${v}"`).join('')}>${this.childNodes.map((c) => c.html()).join('')}</${this.tag}>`; }
}
/* Ergaenzt fremde Attrappen (Elemente mit children/appendChild) um das, was host/dom.js braucht. */
function enrich(doc) {
  if (doc._enriched) return;
  doc._enriched = true;
  const text = (n) => (n.nodeValue !== undefined ? n.nodeValue : (n.children || []).map(text).join(''));
  const make = doc.createElement;
  const byId = doc._byId || {};
  doc.createTextNode = (s) => ({ nodeValue: s });
  doc.createElement = (tag) => {
    const el = make.call(doc, tag);
    el.ownerDocument = doc;
    let own = null;
    Object.defineProperties(el, {
      childNodes: { get: () => el.children },
      textContent: { get: () => (own !== null ? own : text(el)), set: (v) => { own = v; } },
      isConnected: { get: () => { for (let n = el; n; n = n.parentNode) if (n === doc.body) return true; return false; } },
    });
    const cut = (c) => { const from = c.parentNode && c.parentNode.children; if (from && from.includes(c)) from.splice(from.indexOf(c), 1); };
    const append = el.appendChild;
    el.appendChild = (c) => { cut(c); return append.call(el, c); };
    el.insertBefore = (c, ref) => {
      if (c === ref) return c;
      cut(c);
      append.call(el, c);
      if (ref) { el.children.pop(); el.children.splice(el.children.indexOf(ref), 0, c); }
      return c;
    };
    el.removeChild = (c) => { cut(c); c.parentNode = null; return c; };
    el.replaceChildren = () => { el.children.length = 0; };
    el.setAttribute = (k, v) => {
      if (k === 'class') { el._cls = new Set(v.split(' ').filter(Boolean)); el.className = v; }
      else if (k === 'id') { el.id = v; byId[v] = el; }
      else if (k === 'style') el.style = Object.fromEntries(v.split(';').filter(Boolean).map((p) => p.split(':').map((x) => x.trim())));
      else el[k] = v;
    };
    el.removeAttribute = (k) => { delete el[k]; };
    return el;
  };
}
module.exports = { enrich, document: { createTextNode(s) { return new T(this, s); }, createElement(t) { return new E(this, t); }, createElementNS(ns, t) { return new E(this, t, ns); } } };
