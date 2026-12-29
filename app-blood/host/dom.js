/* Haengt Blood-Bauteile ins DOM und wendet ihre Aenderungslisten an.
 *
 * Eintraege: ["set",pfad,name,wert] ["del",pfad,name] ["on",pfad,ereignis,nachricht]
 *            ["off",pfad,ereignis] ["ins",pfad,i,knoten] ["mov",pfad,von,nach]
 *            ["rem",pfad,i] ["txt",pfad,text]
 * Knoten: "text" oder [tag, attribute, ereignisse, kinder]. */
(function (root) {
  'use strict';
  const B = typeof module !== 'undefined' && module.exports ? require('./bridge.js') : root.FederBlood;
  const SVG = 'http://www.w3.org/2000/svg';
  const OPEN = 500, STEP = 501, CLOSE = 502;
  const handlers = {}; // Auftragsname -> async (args) => Daten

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

  function mount(el, name) {
    const doc = el.ownerDocument;
    const id = B.callText(OPEN, name);
    let closed = false;
    const listeners = new WeakMap(); // Element -> { ereignis: [nachricht, funktion] }

    function on(node, type, msg) {
      let mine = listeners.get(node);
      if (!mine) listeners.set(node, (mine = {}));
      if (mine[type]) { mine[type][0] = msg; return; }
      const slot = [msg, null];
      slot[1] = (e) => {
        if (type === 'submit') e.preventDefault();
        send(slot[0], eventData(e, node));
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

    // Aenderungen koennen selbst Ereignisse ausloesen (blur beim Entfernen eines
    // Felds). Die warten, bis das DOM wieder zum gemerkten Baum passt.
    let busy = false;
    const waiting = [];
    function send(msg, data) {
      if (closed) return;
      waiting.push([msg, data]);
      if (busy) return;
      const todo = [];
      busy = true;
      try {
        while (waiting.length && !closed) {
          const [m, d] = waiting.shift();
          const r = JSON.parse(B.callText(STEP, JSON.stringify({ h: id, msg: m, data: d === undefined ? null : d })));
          apply(r.ops);
          todo.push(...r.fx);
        }
      } finally { busy = false; }
      for (const fx of todo) run(fx);
    }
    async function run({ run: name_, args, reply }) {
      let data;
      try {
        if (!handlers[name_]) throw new Error('Kein Handler fuer Auftrag ' + name_);
        data = await handlers[name_](args);
      } catch (e) { data = { error: (e && e.message) || String(e) }; }
      if (reply) send(reply, data);
    }

    el.replaceChildren();
    send('', null);
    return { send, close() { if (!closed) { closed = true; B.callText(CLOSE, id); el.replaceChildren(); } } };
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

  // Nur einfache Werte: das Ereignis selbst ueberlebt die Grenze nicht.
  function eventData(e, node) {
    const d = { x: e.offsetX, y: e.offsetY, pressure: e.pressure, pointer: e.pointerType, button: e.button, key: e.key, shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey };
    const t = e.target;
    if (t && 'value' in t) d.value = String(t.value);
    if (t && 'checked' in t) d.checked = !!t.checked;
    d.self = t === node;
    for (const k in d) if (d[k] === undefined) delete d[k];
    return d;
  }

  const api = { mount, automat, handle(name, fn) { handlers[name] = fn; } };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.FederDom = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
