/* Teil waehlen mit PART=render|serialize|text, sonst alle. */
const F = require('./fuzzkit-text.cjs'), { r, pick, gen, tree, same } = F;
const O = F.orig('md-render.js'), P = F.port('md-render.js');
const part = process.env.PART || 'render serialize text';
const md = F.COMMON.concat(F.MD, F.MD, F.MD, ['\n- ', '\n  - ', '\n> ', '\n> > ', '\n```\n', '\n\n', '\n1. ', '\n| ', ' |', '<b>', '</b>', '\uE0001\uE001', '\uE001', '<blockquote>', '[!tip]']);
const html = F.COMMON.concat(F.HTML, F.HTML, ['\uE002', '<blockquote><p>[!note] x', 'class="anchor"']);
const doc = () => { let s = ''; for (let k = r(6) + 1; k > 0; k--) s += pick(['# T' + gen(md, 3), '- a\n  - b' + gen(md, 3) + '\n- [ ] c', '> [!note]- K' + gen(md, 2) + '\n> b\n> - c', '```js\n' + gen(md, 5) + '\n```', '| a | b |\n| --- | --- |\n| [[x\\|y]] | `a\\|b` |', gen(md, 8), '1. x\n\n   ```\n   y\n  z\n   ```\n2. [/] h', '> ```\n> q\n> ```\nx', 'Text **f** `c` ![[a.png|20]]']) + pick(['\n', '\n\n']); return s; };
const weird = (h) => h.replace(/<(\/?)div/g, '<$1section');
let thrown = 0, alike = 0;
const both = (name, input, f, g) => { let want; try { want = f(); } catch (e) { try { g(); thrown++; } catch (e2) { if (String(e2) !== String(e)) throw e2; alike++; } return; } same(name, input, g(), want); };
(async () => {
  await O.ready(); await P.ready();
  if (part.includes('render')) for (let i = 0; i < F.N(12000); i++) {
    const s = i % 2 ? doc() : gen(md, 22), h = i % 3 ? tree(3) : gen(html, 14);
    for (const opts of [undefined, { sanitize: (x) => x }, { sanitize: (x) => x, editable: false }, { sanitize: () => { throw 1; } }]) both('render', [s, opts && opts.editable], () => O.render(s, opts), () => P.render(s, opts));
    both('Marker', h, () => O.render('x', { sanitize: () => h }), () => P.render('x', { sanitize: () => h }));
    if (i % 4 === 0) { O._internals._setEngine(null); P._internals._setEngine(null); both('ohne Parser', s, () => O.render(s, { sanitize: (x) => x }), () => P.render(s, { sanitize: (x) => x })); await O.ready(); await P.ready(); }
  }
  if (part.includes('serialize')) for (let i = 0; i < F.N(20000); i++) {
    const s = i % 2 ? doc() : gen(md, 22), h = tree(4), g = gen(html, 16);
    const full = O.render(s, { sanitize: (x) => x });
    for (const x of [full, weird(full), h, g]) both('serialize', x, () => O.serialize(x), () => P.serialize(x));
  }
  if (part.includes('text')) {
    for (let i = 0; i < F.N(20000); i++) for (const s of [doc(), gen(md, 24), gen(html.concat(md), 12)]) {
      both('outline', s, () => O.outline(s), () => P.outline(s));
      both('stats', s, () => O.stats(s), () => P.stats(s));
      both('title', s, () => O.titleFromSource(s), () => P.titleFromSource(s));
    }
    for (const v of [null, undefined, 5, {}]) for (const f of ['serialize', 'outline', 'stats', 'titleFromSource', 'render']) both(f, v, () => O[f](v), () => P[f](v));
  }
  console.log('nur Vorlage wirft: ' + thrown + ', beide gleich: ' + alike);
  F.done();
  const id = { sanitize: (x) => x };
  for (const n of [4, 160]) {
    const d = F.DOC.repeat(n), h = O.render(d, id), kb = (d.length / 1024).toFixed(0) + ' KB', runs = n > 100 ? 6 : 60;
    F.time('render ' + kb, () => O.render(d, id), () => P.render(d, id), runs);
    F.time('serialize ' + kb, () => O.serialize(h), () => P.serialize(h), runs);
    F.time('stats ' + kb, () => O.stats(d), () => P.stats(d), runs);
    F.time('outline ' + kb, () => O.outline(d), () => P.outline(d), runs);
  }
})();
