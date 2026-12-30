/* Huelle um Blood (src/web_document.blood). Schnittstelle wie js/web-document.js: das fremde
 * HTML kommt nie ins DOM von Federwerk. Richtlinie, Rahmenrechte, Grenze und Maskierung in Blood. */
(function (root, factory) {
  'use strict';
  const node = typeof module === 'object' && module.exports;
  const api = factory(node ? require('./bridge.js') : root.FederBlood);
  if (node) module.exports = api;
  else root.FWWebDocument = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (B) {
  'use strict';
  const SHELL = B.callJson(800, null);
  function source(html) {
    const error = B.callText(801, String(typeof html === 'string' ? new TextEncoder().encode(html).length : -1));
    if (error) throw new Error(error);
    return SHELL.prefix + html;
  }
  /* Halbe Emoji kennt UTF-8 nicht: sie bleiben in JS stehen, damit der Rahmen genau das
   * geschriebene Dokument bekommt. */
  const HALF = /(\p{Surrogate})/u;
  const escape = (s) => (HALF.test(s) ? s.split(HALF).map((part, i) => (i % 2 ? part : B.callText(802, part))).join('') : B.callText(802, s));
  function preview(document, html, title) {
    const src = source(html);
    const frame = document.createElement('iframe');
    for (const [name, value] of SHELL.attrs) {
      if (name === 'allow') frame.setAttribute('title', String(title || SHELL.title));
      frame.setAttribute(name, value);
    }
    frame.srcdoc = SHELL.before + escape(src) + SHELL.after;
    return frame;
  }
  return Object.freeze({ MAX_HTML_BYTES: SHELL.limit, preview, source });
});
