/* Vorschlagssuche der Vorlage aus ihrem Quelltext herausgeloest gegen Blood. */
const fs = require('fs'), path = require('path');
const F = require('./fuzzkit-text.cjs'), { r, pick, gen, same } = F, B = require('../host/bridge.js');
const src = fs.readFileSync(path.join(F.js, 'autocorrect.js'), 'utf8');
const cut = (a, b) => src.slice(src.indexOf(a), src.indexOf(b));
const make = (roots, chatWords) => new Function('roots', 'chatWords', 'const fold = s => String(s).toLocaleLowerCase(); let spell = { de: { suggest: () => spell.d }, en: { suggest: () => spell.e } };'
  + cut('  const typoDistance = ', '  const validWord') + cut('  const dictionarySuggestions', '  const modelsForLanguage')
  + 'return { typoDistance, suggest(word, de, en, d, e) { spell.d = d; spell.e = e; return dictionarySuggestions(word, (de ? [spell.de] : []).concat(en ? [spell.en] : [])); } };')(roots, chatWords);
const setup = (roots, chat) => {
  const h = B.callText(170, '');
  for (const l of ['de', 'en']) for (let i = 0; i < roots[l].length; i += 2000) B.callText(171, h + ' ' + l + '\n' + roots[l].slice(i, i + 2000).join('\n'));
  const size = B.callText(172, JSON.stringify({ lexicon: h, rows: chat }));
  const map = new Map(); for (const c of chat) map.set(c.word.toLocaleLowerCase(), c.count);
  same('Chatwoerter', chat.length, Number(size), map.size);
  return { h, O: make(roots, map), ask: (word, de, en, d, e) => B.callJson(173, { lexicon: h, word, de, en, models: (de ? [d] : []).concat(en ? [e] : []) }).map((f) => (/^\p{Lu}/u.test(word) ? f[0].toLocaleUpperCase() + f.slice(1) : f)) };
};
const abc = ['a', 'b', 'e', 'n', 'r', 's', 't', 'ä', 'ß', 'E', 'N', 'T', 'Ü', '-', "'", '’', 'İ', '𝒳', 'Σ'];
const word = () => { const w = gen(abc, 9); return w || 'an'; };
for (let k = 0; k < F.N(150); k++) {
  const roots = { de: Array.from({ length: 80 }, word), en: Array.from({ length: 60 }, word) };
  const { h, O, ask } = setup(roots, Array.from({ length: 20 }, () => ({ word: pick(pick([roots.de, roots.en])), count: 1 + r(4) })));
  for (let i = 0; i < 80; i++) {
    const w = i % 2 ? word() : pick(roots.de).replace(pick(abc), pick(abc)) || 'an', d = Array.from({ length: r(11) }, word), e = Array.from({ length: r(4) }, () => pick(roots.en)), a = !!r(4), b = !!r(3);
    same('Vorschlaege', [w, a, b, d, e], ask(w, a, b, d, e), O.suggest(w, a, b, d, e));
    const words = [...new Set(d.concat(roots.en).map((x) => x.toLowerCase()))].map((x) => ({ word: x, count: r(5) })), key = w.toLowerCase(), n = new Map(words.map((x) => [x.word, x.count]));
    same('Gelernt', [key], B.callJson(174, { key, words }), [...n.keys()].filter((x) => O.typoDistance(key, x) <= 1 && x !== key).sort((x, y) => n.get(y) - n.get(x)).slice(0, 3));
  }
  B.callText(175, h);
}
// Echte Woerterbuecher.
const dic = (l) => fs.readFileSync(path.join(F.js, 'dictionaries', l + '.dic'), 'utf8').split('\n').slice(1).map((x) => x.split(/[\s/]/, 1)[0]).filter((x) => /^\p{L}[\p{L}'’-]*$/u.test(x));
const real = { de: dic('de'), en: dic('en') }, chat = JSON.parse(fs.readFileSync(path.join(F.js, 'dictionaries/chat-words.json'), 'utf8')).filter((x) => x && typeof x.word === 'string').map((x) => ({ word: x.word, count: x.count || 1 }));
const t0 = performance.now(), R = setup(real, chat), build = performance.now() - t0;
const typos = ['Tastertur', 'recieve', 'Hauss', 'Zelteilung', 'teh', 'Straßse', 'schwirig', 'becuase', 'Äpfle', 'xqzvw', 'Verbesserrung', 'im'];
for (const w of typos.concat(Array.from({ length: F.N(60) }, () => { const x = pick(pick([real.de, real.en])), i = r(x.length); return x.slice(0, i) + pick(['', 'e', 's']) + x.slice(i + 1) || 'an'; }))) same('echt', w, R.ask(w, true, true, [], []), R.O.suggest(w, true, true, [], []));
F.done();
if (process.env.TIME) console.log('Aufbau 125 000 Woerter: ' + build.toFixed(0) + ' ms gesamt, in Stuecken zu 2000');
F.time('Vorschlag, 125 000 Woerter', () => R.O.suggest('Tastertur', true, true, [], []), () => R.ask('Tastertur', true, true, [], []), 6);
F.time('Vorschlag, kurzes Wort', () => R.O.suggest('tehn', true, true, [], []), () => R.ask('tehn', true, true, [], []), 6);
