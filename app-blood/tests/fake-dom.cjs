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
  fire(type, extra = {}) { for (const f of [...(this.ls[type] || [])]) f({ target: this, preventDefault() {}, ...extra }); }
  html() { return `<${this.tag}${[...this.attrs].sort().map(([k, v]) => ` ${k}="${v}"`).join('')}>${this.childNodes.map((c) => c.html()).join('')}</${this.tag}>`; }
}
module.exports = { document: { createTextNode(s) { return new T(this, s); }, createElement(t) { return new E(this, t); }, createElementNS(ns, t) { return new E(this, t, ns); } } };
