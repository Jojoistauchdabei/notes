const F = require('./fuzzkit-text.cjs');
const O = F.orig('format-doc.js'), P = F.port('format-doc.js');
for (const k of ['FORMAT_VERSION', 'SCHEMA_URL', 'FORMAT_DOC']) F.same(k, k, P[k], O[k]);
F.same('fieldDocs', '', P.fieldDocs(), O.fieldDocs());
F.same('aiHint', '', P.aiHint(), O.aiHint());
for (const v of [null, undefined, 1, 'x', [], [1], {}, { books: [1], _ai: 2 }]) F.same('attach', v, P.attachFormatMeta(structuredClone(v)), O.attachFormatMeta(structuredClone(v)));
F.done();
F.time('attachFormatMeta', () => O.attachFormatMeta({}), () => P.attachFormatMeta({}), 200);
