/* Haengt Blood-Bauteile ins DOM und wendet ihre Aenderungslisten an.
 *
 * Eintraege: ["set",pfad,name,wert] ["del",pfad,name] ["on",pfad,ereignis,nachricht]
 *            ["off",pfad,ereignis] ["ins",pfad,i,knoten] ["mov",pfad,von,nach]
 *            ["rem",pfad,i] ["txt",pfad,text]
 * Knoten: "text" oder [tag, attribute, ereignisse, kinder].
 *
 * Auftraege: Handler(args, ctx) mit ctx = { root, event, send }. Liefert ein Handler
 * keinen Promise, kommt seine Antwort noch im selben Ereignis an (Fokus, localStorage).
 * Fest eingebaut sind "prevent" und "stop" (preventDefault/stopPropagation). */
(function (root) {
  'use strict';
  const B = typeof module !== 'undefined' && module.exports ? require('./bridge.js') : root.FederBlood;
  const SVG = 'http://www.w3.org/2000/svg';
  const OPEN = 500, STEP = 501, CLOSE = 502;
  const handlers = {}; // Auftragsname -> (args, ctx) => Daten oder Promise

  // Diese Attribute sind im DOM lebende Eigenschaften: das Attribut allein aendert
  // nach der ersten Eingabe nichts mehr.
  const PROPS = new Set(['value', 'checked', 'selected', 'disabled', 'indeterminate', 'open']);
  const FLAGS = new Set(['checked', 'selected', 'disabled', 'indeterminate', 'open']);

  function setAttr(el, name, value) {
    // Skripte kommen nie aus der Ansicht: weder on*-Attribute noch javascript:-Ziele.
    if (/^on/i.test(name)) throw new Error('Ereignisse gehoeren in on(), nicht in Attribute: ' + name);
    // eslint-disable-next-line no-control-regex
    if (/^(?:href|src|action|formaction|xlink:href)$/i.test(name) && /^[\s\x00-\x1f]*(?:javascript|vbscript|data:text\/html)/i.test(value.replace(/[\t\n\r]/g, ''))) return;
    if (PROPS.has(name)) {
      const v = FLAGS.has(name) ? value === 'true' : value;
      if (el[name] !== v) el[name] = v;
      return;
    }
    el.setAttribute(name, value);
  }
  function delAttr(el, name) {
    if (FLAGS.has(name)) el[name] = false;
    else if (name === 'value') el.value = '';
    else el.removeAttribute(name);
  }

  /* init: Startdaten fuer das erste Ereignis (msg ""). own: Handler nur fuer dieses
   * Bauteil, sie gehen den gemeinsamen vor. el = null: Bauteil ohne Ansicht. */
  function mount(el, name, init, own) {
    const doc = el && el.ownerDocument;
    const id = B.callText(OPEN, name);
    let closed = false;
    const queue = [];
    let draining = false;
    const listeners = new WeakMap(); // Element -> { ereignis: [nachricht, funktion] }

    function on(node, type, msg) {
      let mine = listeners.get(node);
      if (!mine) listeners.set(node, (mine = {}));
      if (mine[type]) { mine[type][0] = msg; return; }
      const slot = [msg, null];
      slot[1] = (e) => {
        if (type === 'submit') e.preventDefault();
        send(slot[0], eventData(e, node), e);
      };
      mine[type] = slot;
      node.addEventListener(type, slot[1]);
    }
    function off(node, type) {
      const mine = listeners.get(node);
      if (!mine || !mine[type]) return;
      node.removeEventListener(type, mine[type][1]);
      delete mine[type];
    }
    function build(n, ns) {
      if (typeof n === 'string') return doc.createTextNode(n);
      const [tag, attrs, events, kids] = n;
      if (/^script$/i.test(tag)) throw new Error('script ist in Ansichten nicht erlaubt.');
      const space = tag === 'svg' ? SVG : ns;
      const node = space ? doc.createElementNS(space, tag) : doc.createElement(tag);
      for (const k of kids) node.appendChild(build(k, tag === 'foreignObject' ? null : space));
      // Attribute nach den Kindern: <select value> braucht seine Optionen schon.
      for (const [k, v] of attrs) setAttr(node, k, v);
      for (const [k, m] of events) on(node, k, m);
      return node;
    }
    function apply(ops) {
      for (const [op, path, a, b] of ops) {
        let t = el;
        for (const i of path) t = t.childNodes[i];
        switch (op) {
          case 'set': setAttr(t, a, b); break;
          case 'del': delAttr(t, a); break;
          case 'on': on(t, a, b); break;
          case 'off': off(t, a); break;
          case 'txt': t.nodeValue = a; break;
          case 'ins': t.insertBefore(build(b, t.namespaceURI === SVG ? SVG : null), t.childNodes[a] || null); break;
          case 'mov': t.insertBefore(t.childNodes[a], t.childNodes[b]); break;
          case 'rem': t.removeChild(t.childNodes[a]); break;
          default: throw new Error('Unbekannte Aenderung: ' + op);
        }
      }
    }

    /* Ereignisse laufen streng nacheinander: Entfernt apply() ein fokussiertes Feld,
     * feuert der Browser mittendrin blur/change - das darf den Baum nicht verschieben.
     * Der Promise ist fertig, wenn alle Auftraege samt Folgen erledigt sind. */
    function send(msg, data, event) {
      return new Promise((resolve, reject) => {
        queue.push({ msg, data, event, resolve, reject });
        if (draining) return;
        draining = true;
        try { while (queue.length) work(queue.shift()); } finally { draining = false; }
      });
    }
    function work({ msg, data, event, resolve, reject }) {
      if (closed) return resolve();
      try {
        const r = JSON.parse(B.callText(STEP, wellFormed(JSON.stringify({ h: id, msg, data: data === undefined ? null : data }))));
        if (el) apply(r.ops);
        Promise.all(r.fx.map((fx) => run(fx, event))).then(() => resolve(), reject);
      } catch (e) { reject(e); }
    }
    function run({ run: name_, args, reply }, event) {
      if (name_ === 'prevent') { if (event) event.preventDefault(); return null; }
      if (name_ === 'stop') { if (event) event.stopPropagation(); return null; }
      const failed = (e) => {
        if (!reply) { console.error('Auftrag ' + name_ + ' fehlgeschlagen', e); return null; }
        return send(reply, { error: (e && e.message) || String(e) });
      };
      const done = (v) => (reply ? send(reply, v) : null);
      const fn = (own && own[name_]) || handlers[name_];
      let v;
      try {
        if (!fn) throw new Error('Kein Handler fuer Auftrag ' + name_);
        v = fn(args, { root: el, event, send });
      } catch (e) { return failed(e); }
      return v && typeof v.then === 'function' ? v.then(done, failed) : done(v);
    }

    if (el) el.replaceChildren();
    void send('', init);
    return { send, root: el, close() { if (!closed) { closed = true; B.callText(CLOSE, id); if (el) el.replaceChildren(); } } };
  }

  /* Bauteil ohne Ansicht: Zustand und Entscheidungen in Blood, Auftraege fuehrt `perform`
   * sofort und der Reihe nach aus. Rueckgabe: drive(nachricht, daten). */
  function automat(name, perform) {
    let id = null;
    return function drive(msg, data) {
      if (id === null) id = B.callText(OPEN, name); // erst jetzt ist das WASM sicher da
      const r = JSON.parse(B.callText(STEP, JSON.stringify({ h: id, msg, data: data === undefined ? null : data })));
      for (const { run: what, args, reply } of r.fx) {
        const result = perform[what](args);
        if (reply) drive(reply, result);
      }
    };
  }
  // Halbe Emoji (slice mitten im Zeichen) schreibt JSON.stringify als \udXXX; UTF-8 kennt sie nicht.
  const wellFormed = (json) => (json.includes('\\ud') ? json.replace(/\\(?:\\|(ud[89a-f][0-9a-f]{2}))/g, (m, half) => (half ? '\\ufffd' : m)) : json);

  // Nur einfache Werte: das Ereignis selbst ueberlebt die Grenze nicht.
  function eventData(e, node) {
    const d = { x: e.offsetX, y: e.offsetY, pressure: e.pressure, pointer: e.pointerType, button: e.button, key: e.key, shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey };
    const t = e.target;
    if (t && 'value' in t) d.value = String(t.value);
    if (t && 'checked' in t) d.checked = !!t.checked;
    d.self = t === node;
    // Beim Absenden alle benannten Felder: so braucht nicht jede Eingabe einen Umlauf.
    if (e.type === 'submit' && node.elements) {
      d.fields = {};
      for (const f of node.elements) if (f.name) d.fields[f.name] = f.type === 'checkbox' ? !!f.checked : String(f.value);
    }
    if (e.isComposing) d.composing = true;
    for (const k in d) if (d[k] === undefined) delete d[k];
    return d;
  }

  const api = { mount, automat, start: (name, init, own) => mount(null, name, init, own), handle(name, fn) { handlers[name] = fn; } };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.FederDom = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
