/* Federwerk isolated HTML lesson preview. Deliberately never inserts HTML into
 * the Federwerk DOM. This module has no account, sync or AI integration yet. */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FWWebDocument = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const MAX_HTML_BYTES = 2 * 1024 * 1024;
  const POLICY = [
    "default-src 'none'", "script-src 'unsafe-inline'", "style-src 'unsafe-inline'",
    'img-src data: blob:', 'font-src data:', 'media-src data: blob:',
    "connect-src 'none'", "form-action 'none'", "base-uri 'none'",
    "object-src 'none'", "frame-src 'none'", "worker-src 'none'", "manifest-src 'none'"
  ].join('; ');
  function source(html) {
    if (typeof html !== 'string' || new TextEncoder().encode(html).length > MAX_HTML_BYTES) {
      throw new Error('HTML-Dokument zu groß oder ungültig (maximal 2 MB).');
    }
    // Place policy before any supplied markup. A second CSP can only tighten
    // this policy; a document's own <base> cannot override base-uri 'none'.
    return '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' +
      POLICY + '"><meta name="referrer" content="no-referrer">' + html;
  }
  function preview(document, html, title) {
    const src = source(html);
    const frame = document.createElement('iframe');
    // Opaque origin even when executing local JS. Never add allow-same-origin,
    // allow-popups, allow-forms, allow-downloads or allow-top-navigation.
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.setAttribute('title', String(title || 'HTML-Dokument (isolierte Vorschau)'));
    frame.setAttribute('allow', "camera 'none'; microphone 'none'; geolocation 'none'; payment 'none'");
    frame.srcdoc = src;
    return frame;
  }
  return Object.freeze({ MAX_HTML_BYTES, preview, source });
});
