/* Huelle um Blood (src/markdown.blood). Schnittstelle wie js/markdown.js. */
var GrimoireMarkdown = (function () {
  'use strict';
  const B = typeof module !== 'undefined' && module.exports ? require('./bridge.js') : globalThis.FederBlood;
  return {
    mdToHtml: (src) => (src == null ? '' : B.callText(100, String(src))),
    htmlToMd: (html) => (html == null ? '' : B.callText(101, String(html))),
  };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = GrimoireMarkdown;
