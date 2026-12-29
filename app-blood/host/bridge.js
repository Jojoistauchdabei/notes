/* Laedt federapp.wasm und bietet synchrone Aufrufe an.
 * Browser: await FederBlood.load(url); Node-Tests: FederBlood.loadSync(bytes). */
(function (root) {
  'use strict';
  const enc = new TextEncoder(), dec = new TextDecoder('utf-8', { ignoreBOM: true });
  let x = null;
  const waiting = [];
  const attach = (instance) => { x = instance.exports; if (x.__wasm_call_ctors) x.__wasm_call_ctors(); for (const fn of waiting.splice(0)) fn(); };

  function callBytes(op, input) {
    if (!x) throw new Error('federapp.wasm ist noch nicht geladen.');
    const bytes = typeof input === 'string' ? enc.encode(input) : input;
    const n = bytes.length, p = n ? x.blood_alloc(n, 16) >>> 0 : 0;
    if (n && !p) throw new Error('WASM-Speicher erschoepft.');
    let h;
    try {
      if (n) new Uint8Array(x.memory.buffer, p, n).set(bytes);
      h = x.fw_call(op, p, n);
    } finally { if (n) x.blood_free(p, n); }
    if (!h) throw new Error('Blood-Operation ' + op + ' fehlgeschlagen.');
    const len = x.fw_len(h) >>> 0, q = len ? x.blood_alloc(len, 16) >>> 0 : 0;
    x.fw_take(h, q, len);
    // Ansicht erst nach dem letzten Aufruf holen: memory.grow entwertet sie.
    const out = len ? new Uint8Array(x.memory.buffer, q, len).slice() : new Uint8Array();
    if (len) x.blood_free(q, len);
    return out;
  }

  /* Wie callBytes, aber ohne Kopie: `read` bekommt das Ergebnis als Float64Array-Ansicht,
   * gueltig nur bis zur Rueckkehr und solange `read` selbst keine Operation aufruft. */
  function callFloats(op, input, read) {
    if (!x) throw new Error('federapp.wasm ist noch nicht geladen.');
    const n = input.length, p = n ? x.blood_alloc(n, 16) >>> 0 : 0;
    if (n && !p) throw new Error('WASM-Speicher erschoepft.');
    let h;
    try {
      if (n) new Uint8Array(x.memory.buffer, p, n).set(input);
      h = x.fw_call(op, p, n);
    } finally { if (n) x.blood_free(p, n); }
    if (!h) throw new Error('Blood-Operation ' + op + ' fehlgeschlagen.');
    const len = x.fw_len(h) >>> 0, q = len ? x.blood_alloc(len, 16) >>> 0 : 0;
    x.fw_take(h, q, len);
    try { return read(new Float64Array(x.memory.buffer, q, len >>> 3)); } finally { if (len) x.blood_free(q, len); }
  }

  // In Node sofort laden, damit die vorhandenen Modultests ohne Umbau laufen.
  if (typeof module !== 'undefined' && module.exports) {
    const p = require('path').join(__dirname, '../build/federapp.wasm');
    attach(new WebAssembly.Instance(new WebAssembly.Module(require('fs').readFileSync(p)), {}));
  }

  const api = {
    async load(url) { attach((await WebAssembly.instantiateStreaming(fetch(url), {})).instance); },
    loadSync(bytes) { attach(new WebAssembly.Instance(new WebAssembly.Module(bytes), {})); },
    ready: () => !!x,
    /** Sofort, falls geladen, sonst direkt nach dem Laden. */
    whenReady(fn) { if (x) fn(); else waiting.push(fn); },
    callBytes,
    callFloats,
    callText: (op, input) => dec.decode(callBytes(op, input)),
    callJson: (op, value) => JSON.parse(dec.decode(callBytes(op, JSON.stringify(value)))),
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.FederBlood = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
