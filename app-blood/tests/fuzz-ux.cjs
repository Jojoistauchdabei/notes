const { r, pick, text, same, end, time, js } = require('./rnd.cjs');
const ref = require(js + 'ux.js'), mine = require('../host/ux.js');
const W = ['Mathe', 'mat', 'Über', 'uber', 'PRÄS', 'prs', 'Präsentation', 'Straße', 'ß', '😀', 'a', 'ab', 'abc', 'Neue', '–', '(', '„x', '"', '.', '-', '_', '/', 'é', 'Ł', 'İ', 'Σας', 'ﬁ', '<b>', '&', "'", 'ei', 'nst', 'en', '\u00a0', '\n', '한글', 'x\u0301'];
const make = (n) => { let s = ''; for (let k = r(n) + 1; k > 0; k--) s += pick(W) + pick(['', ' ', ' ', '-', '  ']); return s; };
const whole = (o) => o && { score: Math.round(o.score * 1e6) / 1e6, ranges: o.ranges };
for (let i = 0; i < 20000; i++) {
  const t = r(30) ? make(5) : pick(['', null, undefined, 5]), q = r(3) ? make(1) : r(2) ? t && String(t).slice(r(4), 4 + r(5)) : text(3), strict = !r(3);
  if (q && !String(q).isWellFormed()) continue; // halbe Emoji kommen als U+FFFD an und treffen nichts
  const a = mine.score(q, t, strict), b = ref.score(q, t, strict);
  same('score', whole(a), whole(b), [q, t, strict]);
  if (b) same('mark', mine.mark(t, b.ranges), ref.mark(t, b.ranges), [t, b.ranges]);
}
for (let h = 0; h < 24; h++) same('greeting', mine.greeting(new Date(2026, 0, 5, h)), ref.greeting(new Date(2026, 0, 5, h)), h);
time('score Blood', () => mine.score('ana ma', 'Mathe – Analysis')); time('score JS', () => ref.score('ana ma', 'Mathe – Analysis'));
end('ux');
