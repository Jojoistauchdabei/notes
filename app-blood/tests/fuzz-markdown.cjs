const F = require('./fuzzkit-text.cjs');
const O = F.orig('markdown.js'), P = F.port('markdown.js');
const md = F.COMMON.concat(F.MD, F.MD), html = F.COMMON.concat(F.HTML, F.HTML);
let crashed = 0;
for (let i = 0; i < F.N(20000); i++) {
  for (const s of [F.gen(md, 24), F.gen(html, 14), i % 2 ? F.gen(md.concat(html), 30) : F.tree(3)]) {
    let a; try { a = O.mdToHtml(s); } catch { P.mdToHtml(s); crashed++; continue; } // Vorlage wirft bei U+2028 in Listenzeilen
    const b = O.htmlToMd(s);
    F.same('mdToHtml', s, P.mdToHtml(s), a);
    F.same('htmlToMd', s, P.htmlToMd(s), b);
    F.same('zurueck', a, P.htmlToMd(a), O.htmlToMd(a));
  }
}
for (const v of [null, undefined, 5, '', {}]) { F.same('md', v, P.mdToHtml(v), O.mdToHtml(v)); F.same('html', v, P.htmlToMd(v), O.htmlToMd(v)); }
console.log('Vorlage geworfen: ' + crashed); F.done();
for (const n of [2, 200]) { const d = F.DOC.repeat(n), h = O.mdToHtml(d), kb = (d.length / 1024).toFixed(0) + ' KB'; F.time('mdToHtml ' + kb, () => O.mdToHtml(d), () => P.mdToHtml(d)); F.time('htmlToMd ' + kb, () => O.htmlToMd(h), () => P.htmlToMd(h)); }
