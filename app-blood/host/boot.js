/* Startet die App erst, wenn federapp.wasm bereit ist, und danach in der gewohnten
 * Reihenfolge. Fuer die Skripte sieht es aus wie `defer`: das Dokument ist fertig
 * geparst, DOMContentLoaded und load stehen noch aus. */
(function () {
  'use strict';
  const tag = document.currentScript, base = new URL('.', tag.src);
  const scripts = tag.dataset.scripts.split(' ');
  const wasm = FederBlood.load(new URL(tag.dataset.wasm, base).href);

  // Horcher auf Ereignisse, die beim Nachladen schon vorbei sein koennen.
  const late = { DOMContentLoaded: [], load: [] };
  const natives = [document, window].map((t) => [t, t.addEventListener]);
  let fired = { DOMContentLoaded: false, load: false }, holding = true;
  document.addEventListener('DOMContentLoaded', () => { fired.DOMContentLoaded = true; });
  window.addEventListener('load', () => { fired.load = true; });
  for (const [target, native] of natives) {
    target.addEventListener = function (type, fn, options) {
      if (holding && late[type] && fn) { late[type].push([this, fn]); return undefined; }
      return native.call(this, type, fn, options);
    };
  }
  const run = (type) => {
    for (const [target, fn] of late[type].splice(0)) {
      try { const e = new Event(type); if (typeof fn === 'function') fn.call(target, e); else fn.handleEvent(e); } catch (e) { reportError(e); }
    }
  };
  const event = (type, target) => (fired[type] ? Promise.resolve() : new Promise((r) => natives.find(([t]) => t === target)[1].call(target, type, r, { once: true })));

  const start = (src) => new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src; s.async = false; s.onload = resolve;
    s.onerror = () => reject(new Error('Skript nicht geladen: ' + src));
    document.head.append(s);
  });

  const ready = (async () => {
    // Schon vorab holen, ausfuehren aber erst mit fertigem WASM.
    for (const src of scripts) { const l = document.createElement('link'); l.rel = 'preload'; l.as = 'script'; l.href = src; document.head.append(l); }
    await Promise.all([wasm, event('DOMContentLoaded', document)]);
    await Promise.all(scripts.map(start));
    holding = false;
    for (const [target] of natives) delete target.addEventListener;
    run('DOMContentLoaded');
    event('load', window).then(() => run('load'));
    if (window.federwerkReady !== ready) await window.federwerkReady;
  })();
  window.federwerkReady = ready;
  ready.catch((e) => {
    console.error('[federwerk] Start fehlgeschlagen', e);
    const p = document.createElement('p');
    p.setAttribute('role', 'alert');
    p.style.cssText = 'padding:2rem;font:1rem system-ui';
    p.textContent = 'Federwerk konnte nicht starten. Bitte neu laden oder den Browser aktualisieren.';
    document.body.prepend(p);
  });
})();
