/* Huelle um Blood (src/md-render.blood, src/md-serialize.blood, src/md-text.blood).
 * Schnittstelle wie js/md-render.js. Hier bleiben nur der fremde Parser (markdown-wasm)
 * und der Sanitizer, der ein DOM braucht:
 *   Quelle -> Blood -> markdown-wasm -> Blood -> Sanitizer -> Blood (Marker) -> HTML */
var FederwerkMarkdown = (function () {
  'use strict';
  const NODE = typeof module !== 'undefined' && !!module.exports;
  const B = NODE ? require('./bridge.js') : globalThis.FederBlood;
  const text = (v) => String(v == null ? '' : v);

  let engine = null;
  function loadEngine() {
    if (!engine && typeof window !== 'undefined' && window.markdown) engine = window.markdown;
    return engine;
  }
  /* Node: Emscripten holt die .wasm per fetch(), das keine Dateipfade kennt. Fuer die Dauer
   * des require() liest ein Ersatz lokale Pfade (POSIX, Windows, file://) von der Platte. */
  function loadEngineNode() {
    if (!NODE) return null;
    const fs = require('fs'), path = require('path'), realFetch = fetch;
    const file = ['vendor', '../js/vendor', '../.repo/js/vendor', '../../js/vendor'].map((d) => path.join(__dirname, d, 'markdown.js')).find((f) => fs.existsSync(f));
    globalThis.fetch = function (input) {
      const p = String(input && input.url ? input.url : input);
      if (/^[a-z]:[\\/]/i.test(p) || /^\/(?!\/)/.test(p) || p.startsWith('file://')) {
        try { return Promise.resolve(new Response(fs.readFileSync(p.replace(/^file:\/\//, '')), { headers: { 'content-type': 'application/wasm' } })); }
        catch { /* Datei fehlt: das echte fetch zeigt den Fehler */ }
      }
      return realFetch.apply(null, arguments);
    };
    try { engine = file ? require(file) : null; } catch { engine = null; } finally { globalThis.fetch = realFetch; }
    return engine;
  }
  function ready() {
    const e = loadEngine() || loadEngineNode();
    if (!e) return Promise.reject(new Error('markdown-wasm fehlt (js/vendor/markdown.js)'));
    return e.ready ? e.ready.then(() => e) : Promise.resolve(e);
  }

  /* Rohes HTML bleibt erlaubt, weil Blood eigenes Inline-HTML einsetzt; deshalb laeuft der
   * Sanitizer immer mit. NO_HTML_BLOCKS zeigt ganze HTML-Bloecke als Text. */
  function parse(source) {
    const e = loadEngine();
    if (!e) return null;
    const P = e.ParseFlags;
    return e.parse(source, {
      parseFlags: P.COLLAPSE_WHITESPACE | P.PERMISSIVE_ATX_HEADERS | P.PERMISSIVE_URL_AUTO_LINKS
        | P.PERMISSIVE_EMAIL_AUTO_LINKS | P.TABLES | P.STRIKETHROUGH | P.TASK_LISTS | P.NO_HTML_BLOCKS,
    });
  }

  const harden = (html) => B.callText(113, html);
  const defaultSanitize = (html) => (typeof GrimoireSanitize !== 'undefined' && GrimoireSanitize.sanitizeHtml ? GrimoireSanitize.sanitizeHtml(html) : harden(html));

  function render(src, opts) {
    opts = opts || {};
    const editable = opts.editable !== false, source = text(src);
    const sanitize = typeof opts.sanitize === 'function' ? opts.sanitize : defaultSanitize;
    const prepared = JSON.parse(B.callText(110, source));
    const parsed = parse(prepared.text);
    let html = B.callText(111, JSON.stringify({
      parsed: parsed != null, html: parsed || '', source: parsed == null ? source : '', blocks: prepared.blocks, markers: editable,
    }));
    try { html = sanitize(html); } catch { html = harden(html); }
    return editable ? B.callText(112, html) : html;
  }

  return {
    ready,
    available: () => !!loadEngine(),
    render,
    serialize: (html) => B.callText(114, text(html)),
    outline: (src) => JSON.parse(B.callText(115, text(src))),
    stats: (src) => JSON.parse(B.callText(116, text(src))),
    titleFromSource: (src) => B.callText(117, text(src)),
    _internals: { _setEngine(e) { engine = e; } },
  };
})();
if (typeof window !== 'undefined') window.FederwerkMarkdown = FederwerkMarkdown;
if (typeof module !== 'undefined' && module.exports) module.exports = FederwerkMarkdown;
