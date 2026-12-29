/* Reine Funktionen und Textfilter; den DOM-Weg prueft tests/browser.cjs in Firefox. */
const F = require('./fuzzkit-text.cjs'), { r, pick, gen, same } = F;
const O = F.orig('sanitize.js'), P = F.port('sanitize.js');
const X = require('./sanitize-cases.js');
for (let i = 0; i < F.N(20000); i++) {
  const u = gen(X.url, 7), st = gen(X.style, 14), h = gen(X.html, 14), n = gen(X.name, 3), t = pick(X.tags.filter((x) => x !== 'constructor' && x !== '__proto__')); // als Tag fallen beide vorher weg; die Vorlage liest dort Object.name usw.
  same('safeUrl', u, [P.safeUrl(u), P.safeUrl(u, true)], [O.safeUrl(u), O.safeUrl(u, true)]);
  same('cleanStyle', st, P.cleanStyle(st), O.cleanStyle(st));
  same('cleanClass', n, P.cleanClass(n), O.cleanClass(n));
  same('sanitizeHtml', h, P.sanitizeHtml(h), O.sanitizeHtml(h));
  for (const x of [n, t, pick(X.attrs)]) same('Namen', [t, x], [P.isAllowedTag(x), P.isDropTag(x), P.isAllowedAttr(t, x)], [O.isAllowedTag(x), O.isDropTag(x), O.isAllowedAttr(t, x)]);
}
for (const t of X.tags) for (const a of X.attrs) if (t !== 'constructor' && t !== '__proto__') same('Tabelle', [t, a], [P.isAllowedTag(t), P.isDropTag(t), P.isAllowedAttr(t, a)], [O.isAllowedTag(t), O.isDropTag(t), O.isAllowedAttr(t, a)]);
for (const v of [null, undefined, 0, 5, {}, '']) for (const f of ['safeUrl', 'cleanStyle', 'cleanClass', 'isAllowedTag', 'isDropTag', 'sanitizeHtml']) same(f, v, P[f](v), O[f](v));
F.done();
