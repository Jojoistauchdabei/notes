/* Huelle um Blood (src/imports.blood). Schnittstelle wie js/web-document.js.
 * Isolierte HTML-Vorschau: fremdes HTML gelangt nie in das DOM von Federwerk, nur maskiert in
 * das srcdoc eines gesperrten Rahmens. Richtlinie und Maskierung baut Blood. */
(function (root, factory) {
  'use strict';
  const node = typeof module === 'object' && module.exports;
  const api = factory(node ? require('./bridge.js') : null);
  if (node) module.exports = api; else root.FWWebDocument = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (bridge) {
  'use strict';
  const B = () => bridge || globalThis.FederBlood;
  const MAX_HTML_BYTES = 2 * 1024 * 1024;
  function checked(html) {
    const bytes = typeof html === 'string' ? new TextEncoder().encode(html) : null;
    if (!bytes || bytes.length > MAX_HTML_BYTES) throw new Error('HTML-Dokument zu groß oder ungültig (maximal 2 MB).');
    return bytes;
  }
  // Die Richtlinie steht vor jedem fremden Markup; eine zweite kann nur verschaerfen.
  function source(html) { checked(html); return B().callText(753, '') + html; }
  function preview(document, html, title) {
    const bytes = checked(html), frame = document.createElement('iframe');
    // Undurchsichtige Herkunft auch fuer lokales JS. Nie allow-same-origin, -popups, -forms,
    // -downloads oder -top-navigation ergaenzen.
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.setAttribute('title', String(title || 'HTML-Dokument (isolierte Vorschau)'));
    frame.setAttribute('allow', "camera 'none'; microphone 'none'; geolocation 'none'; payment 'none'");
    frame.srcdoc = B().callText(754, bytes);
    return frame;
  }
  return Object.freeze({ MAX_HTML_BYTES, preview, source });
});
