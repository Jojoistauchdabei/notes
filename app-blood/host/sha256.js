/* Huelle um Blood (src/hashes.blood). Schnittstelle wie js/sha256.js. */
(function () {
  'use strict';
  const P = typeof module !== 'undefined' && module.exports ? require('./import-pack.js') : globalThis.FederImport;
  const sha256 = (bytes) => P.sha256(bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes));
  if (typeof module !== 'undefined' && module.exports) module.exports = sha256;
  else if (typeof window !== 'undefined') window.FederwerkSha256 = sha256;
})();
