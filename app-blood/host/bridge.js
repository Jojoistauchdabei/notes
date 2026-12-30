/* Laedt federapp.wasm und bietet synchrone Aufrufe an.
 * Browser: await FederBlood.load(url); Node-Tests: FederBlood.loadSync(bytes). */
(function (root) {
  'use strict';
  const enc = new TextEncoder(), dec = new TextDecoder('utf-8', { ignoreBOM: true });
  let x = null;
  const waiting = [];
  const attach = (instance) => { x = instance.exports; if (x.__wasm_call_ctors) x.__wasm_call_ctors(); for (const fn of waiting.splice(0)) fn(); };

  /* Ein Trap laesst Speicher und Bauteile in unbekanntem Zustand: die Instanz wird danach nicht
   * mehr benutzt. `rescue` sichert ohne Blood und bittet um Neuladen. */
  let dead = null;
  const onDead = [];
  const usable = () => { if (dead) throw new Error('Blood ist ausgefallen: ' + dead.message); };
  function guarded(run) {
    usable();
    try { return run(); } catch (e) {
      if (e instanceof WebAssembly.RuntimeError && !dead) {
        dead = e; console.error('[federwerk] Blood ist ausgefallen', e);
        for (const fn of onDead.splice(0)) queueMicrotask(fn);
      }
      throw e;
    }
  }

  /* `save` sichert ohne Blood, was offen ist, und meldet, ob es geklappt hat. Danach bittet ein
   * Fenster um Neuladen; ist das Sichern gescheitert, bietet es einen neuen Versuch an. */
  async function rescueDialog(save) {
    let saved = false;
    try { saved = await save(); } catch (e) { console.error('[federwerk] Sichern nach dem Ausfall gescheitert', e); }
    const box = document.createElement('div'), text = document.createElement('p'), button = document.createElement('button');
    box.id = 'bloodCrash';
    box.setAttribute('role', 'alertdialog'); box.setAttribute('aria-modal', 'true');
    box.style.cssText = 'position:fixed;inset:0;z-index:2147483647;display:grid;place-content:center;gap:1rem;padding:2rem;text-align:center;font:1.05rem/1.5 system-ui;color:#fff;background:rgba(20,20,28,.92)';
    text.textContent = saved
      ? 'Federwerk ist auf einen Fehler gestoßen. Deine Notizen sind gespeichert. Bitte lade die Seite neu.'
      : 'Federwerk ist auf einen Fehler gestoßen, und das Speichern ist fehlgeschlagen. Lass dieses Fenster offen, schaffe Speicherplatz und versuche es erneut.';
    button.type = 'button'; button.style.cssText = 'justify-self:center;padding:.7rem 1.4rem;font:inherit';
    button.textContent = saved ? 'Neu laden' : 'Erneut speichern';
    button.onclick = () => { if (saved) location.reload(); else { box.remove(); void rescueDialog(save); } };
    box.append(text, button);
    (document.querySelector('dialog[open]:modal') || document.body).append(box);
    button.focus();
  }
  /* HTML eines Eingabefelds ohne sanitize.js: unveraendert das alte, sonst nur der reine Text. */
  function rescueHtml(node, old) {
    const before = new DOMParser().parseFromString(String(old || ''), 'text/html').body.textContent;
    return node.textContent === before ? old : rescueText(node.innerText);
  }
  const rescueText = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r?\n/g, '<br>');

  const callBytes = (op, input) => guarded(() => rawBytes(op, input));
  function rawBytes(op, input) {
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
  const callFloats = (op, input, read) => guarded(() => rawFloats(op, input, read));
  function rawFloats(op, input, read) {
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
    /** Nach einem Ausfall: `save` ohne Blood ausfuehren, dann um Neuladen bitten. */
    rescue(save) { const run = () => { void rescueDialog(save); }; if (dead) queueMicrotask(run); else onDead.push(run); },
    rescueHtml, rescueText,
    failed: () => !!dead,
    callBytes,
    callFloats,
    callText: (op, input) => dec.decode(callBytes(op, input)),
    callJson: (op, value) => JSON.parse(dec.decode(callBytes(op, JSON.stringify(value)))),
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.FederBlood = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
