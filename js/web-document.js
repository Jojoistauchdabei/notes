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
  const PREFIX = '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' +
    POLICY + '"><meta name="referrer" content="no-referrer">';
  function source(html) {
    if (typeof html !== 'string' || new TextEncoder().encode(html).length > MAX_HTML_BYTES) {
      throw new Error('HTML-Dokument zu groß oder ungültig (maximal 2 MB).');
    }
    // Place policy before any supplied markup. A second CSP can only tighten
    // this policy; a document's own <base> cannot override base-uri 'none'.
    return PREFIX + html;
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
    // A trusted outer srcdoc enforces frame-src 'none' on every navigation
    // of the sandboxed inner lesson, even if the application shell permits
    // specific packaged editor URLs. The lesson cannot access or navigate
    // its outer sandbox, and its content is escaped into an attribute.
    const escaped = src.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    frame.srcdoc = PREFIX + '<style>html,body{margin:0;width:100%;height:100%;overflow:hidden}iframe{display:block;width:100%;height:100%;border:0}</style>' +
      '<iframe sandbox="allow-scripts" title="HTML-Dokument" referrerpolicy="no-referrer" srcdoc="' + escaped + '"></iframe>';
    return frame;
  }
  return Object.freeze({ MAX_HTML_BYTES, preview, source });
});
