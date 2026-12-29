/* Zwei gleiche Attrappen, eine je Fassung; danach dieselben zufaelligen Aufrufe und Tasten. */
const { r, pick, text, same, end, time, js } = require('./rnd.cjs');
const { document: fake } = require('./fake-dom.cjs');
const find = (n, id) => { for (const c of n.childNodes || []) { if (c.id === id || (c.attrs && c.attrs.get('id') === id)) return c; const f = find(c, id); if (f) return f; } return null; };
function world(file) {
  const keys = [];
  const doc = { ...fake, dialogs: [], querySelectorAll: () => doc.dialogs, addEventListener: (t, f) => { if (!keys.includes(f)) keys.push(f); }, removeEventListener: (t, f) => { const i = keys.indexOf(f); if (i >= 0) keys.splice(i, 1); }, getElementById: (id) => find(doc.body, id) };
  doc.createElement = (t) => { const e = fake.createElement(t); e.ownerDocument = doc; return e; };
  doc.createElementNS = (ns, t) => { const e = fake.createElementNS(ns, t); e.ownerDocument = doc; return e; };
  doc.body = doc.createElement('body'); doc.body.isBody = true;
  delete require.cache[require.resolve(file)];
  return { doc, keys, api: require(file) };
}
const txt = (n) => (n.nodeValue !== undefined ? n.nodeValue : n.childNodes.map(txt).join(''));
const val = (n, k) => n[k] ?? n.attrs.get(k) ?? '';
function shot({ doc }) {
  const g = (id) => doc.getElementById(id), ov = g('fwDlgOverlay');
  if (!ov) return null;
  const input = g('fwDlgInput'), ok = g('fwDlgOk');
  const active = ov._cls ? ov._cls.has('active') : (ov.attrs.get('class') || '').includes(' active');
  if (!active) return 'zu';
  const hidden = /none/.test(input.style?.display ?? input.attrs.get('style') ?? '');
  return { title: txt(g('fwDlgTitle')), msg: txt(g('fwDlgMsg')), ok: txt(ok), cancel: txt(g('fwDlgCancel')), danger: String(ok.className ?? ok.attrs.get('class') ?? ''), hidden, field: hidden ? '' : [input.value, String(val(input, 'placeholder')), String(input.maxLength ?? input.attrs.get('maxlength'))] };
}
// Das Original schreibt Eigenschaften statt Attribute und liest classList/textContent.
const E = Object.getPrototypeOf(fake.createElement('p'));
Object.defineProperties(E, {
  textContent: { get() { return txt(this); }, set(s) { this.childNodes = []; if (s !== '') this.appendChild(this.ownerDocument.createTextNode(s)); } },
  classList: { get() { this._cls ||= new Set(); return { add: (c) => this._cls.add(c), remove: (c) => this._cls.delete(c), contains: (c) => this._cls.has(c) }; } },
  style: { get() { return this.attrs.has('style') || this.tag !== 'input' ? undefined : (this._style ||= {}); } },
});
(async () => {
  const flush = () => new Promise((f) => setImmediate(f));
  for (let i = 0; i < 700; i++) {
    const W = [world('../host/dialog.js'), world(js + 'dialog.js')], log = [], results = [[], []];
    for (let k = 3 + r(10); k > 0; k--) {
      const act = pick(['confirm', 'prompt', 'prompt', 'ok', 'cancel', 'Enter', 'Escape', 'type', 'back', 'x']);
      const v = text(), opts = r(4) ? { title: r(2) ? text() : undefined, okLabel: r(2) ? text(2) : null, cancelLabel: r(3) ? undefined : text(2), danger: !r(3), placeholder: text(2), maxLength: pick([undefined, 0, 5, 7.9, -3, 'abc', '12']) } : pick([undefined, null, 'x']);
      const msg = pick([v, null, undefined, 5]), def = pick([text(), null, 7]), n = log.length;
      log.push([act, msg, def, opts]);
      W.forEach((w, side) => {
        global.document = w.doc;
        const el = (id) => w.doc.getElementById(id);
        if (act === 'confirm' || act === 'prompt') (act === 'confirm' ? w.api.confirm(msg, opts) : w.api.prompt(msg, def, opts)).then((x) => results[side].push([n, x]));
        else if (act === 'ok') el('fwDlgOk')?.fire('click');
        else if (act === 'cancel') el('fwDlgCancel')?.fire('click');
        else if (act === 'back') el('fwDlgOverlay')?.fire('click');
        else if (act === 'type') { const f = el('fwDlgInput'); if (f) f.value = v; }
        else for (const f of [...w.keys]) f({ key: act, target: null, preventDefault() {} });
      });
      await flush();
      same('Anzeige', shot(W[0]), shot(W[1]), log);
      same('Ergebnisse', results[0], results[1], log);
    }
  }
  const w = world('../host/dialog.js'); global.document = w.doc;
  time('Dialog oeffnen+schliessen', () => { w.api.confirm('Wirklich?'); w.doc.getElementById('fwDlgOk').fire('click'); });
  end('dialog');
})();
