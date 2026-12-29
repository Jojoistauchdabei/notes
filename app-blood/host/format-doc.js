/* Huelle um Blood (src/format-doc.blood). Schnittstelle wie js/format-doc.js. */
(function () {
  'use strict';
  const B = typeof module !== 'undefined' && module.exports ? require('./bridge.js') : globalThis.FederBlood;
  // Der Text aendert sich nie: einmal holen, je Aufruf ein frisches Objekt liefern.
  let json = '';
  const aiHint = () => JSON.parse(json ||= B.callText(150, ''));
  const api = {
    get FORMAT_VERSION() { return aiHint().version; },
    get SCHEMA_URL() { return aiHint().schema; },
    get FORMAT_DOC() { return aiHint().doc; },
    fieldDocs: () => aiHint().fields,
    aiHint,
    // Haengt die Metadaten an ein Export-Objekt an (veraendert es und gibt es zurueck).
    attachFormatMeta(obj) {
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return obj;
      const ai = aiHint();
      obj.$schema = ai.schema;
      obj.formatVersion = ai.version;
      obj.formatDoc = ai.doc;
      obj._ai = ai;
      return obj;
    },
  };
  if (typeof window !== 'undefined') window.GrimoireFormat = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
