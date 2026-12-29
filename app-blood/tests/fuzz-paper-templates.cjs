const K = require('./fuzzkit.cjs'), { r, f, pick, junk } = K;
const [O, H] = K.pair('paper-templates');
K.check('Katalog', O.TEMPLATES, H.TEMPLATES);
K.check('Gruppen', O.groups(), H.groups());
K.check('Klassen', O.allCssClasses().sort(), H.allCssClasses().sort());
K.check('Identitaet', true, H.byId('grid-a4') === H.TEMPLATES[6] && H.groups()[0].items[0] === H.TEMPLATES[0] && H.resolve('grid') === H.TEMPLATES[6]);
const ids = [...O.TEMPLATES.map((t) => t.id), '', 'lined', 'grid', 'Grid', 'lined-a4 ', 'toString', 'constructor', 'ä😀', '\ud800'];
for (let i = 0; i < 12000; i++) {
  const id = r(6) ? pick(ids) : junk();
  for (const name of ['byId', 'normalizeId', 'resolve', 'dimsFor', 'cssClasses', 'bgFor', 'sizeForTemplateId']) K.compare(name, () => O[name](id), () => H[name](id), id);
  const size = r(8) ? { w: r(9) ? pick([1000, 199.5, 2400.5, f() * 2600]) : junk(), h: r(9) ? pick([1414, 1000, f() * 2600]) : junk() } : junk();
  const page = r(9) ? { size } : junk(), old = r(3) ? O.dimsFor(pick(ids)) : size;
  K.compare('sanitizeSize', () => O.sanitizeSize(size), () => H.sanitizeSize(size), size);
  K.compare('effectiveDims', () => O.effectiveDims(page, id), () => H.effectiveDims(page, id), [page, id]);
  K.compare('followsTemplate', () => O.followsTemplate(page, old), () => H.followsTemplate(page, old), [page, old]);
}
K.done('paper-templates');
