const K = require('./fuzzkit.cjs'), { r, f, pick, junk } = K;
const [O, H] = K.pair('flash-games');
const seeded = (s) => () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
const words = ['Hund', 'der', 'Säuger', 'ab', 'Größe!', '„Zitat“', '😀', '<b>fett</b>', 'ΑΣ', 'ας', 'x&amp;y', '42', '-', 'Łódź', '\u00a0', 'Straße', 'STRASSE', 'ünü'];
const text = () => (r(30) ? Array.from({ length: r(5) }, () => pick(words)).join(pick([' ', '  ', '\n', '\u2003'])) : junk());
const card = (i) => (r(25) ? { id: r(9) ? 'c' + i : pick([i, 'c0', null]), front: text(), back: text(), due: pick([0, 1e12, 3e12]), lastReview: pick([null, 5]), suspended: r(9) === 0, interval: 1, ease: 2.5 } : junk());
/* Funktionen und Zufallszustand gleich halten, dann beide Zustaende vergleichen. */
const show = (g) => JSON.parse(JSON.stringify(g, (k, v) => (k === 'accept' ? undefined : v)));
for (let i = 0; i < 4000; i++) {
  const seed = r(1e9), cards = Array.from({ length: r(9) }, (_, k) => card(k)), book = r(30) ? { cards } : junk();
  const opts = (random) => ({ random, now: 2e12, limit: pick([undefined, 20, 3, 0, 'x']), cardIds: r(4) ? undefined : [pick(['c1', 'c0', 7]), 'c2', 'c1'], limitMs: pick([undefined, 1000, 20000]) });
  const seedOpts = r(1e6), both = (fn) => { const s = [seeded(seed), seeded(seed)], save = seedOpts; void save; return [() => fn(O, s[0]), () => fn(H, s[1])]; };
  const o = opts(null), with_ = (rnd) => Object.assign({}, o, { random: rnd });
  K.compare('pickPool', ...both((M, s) => M.pickPool(book, with_(s))), [book, o]);
  const c = card(1), hole = pick([null, undefined, r(5), [r(4), r(4), r(9)], [99], [], -1, 'x', [1.5]].slice(0, 8));
  if (c && typeof c === 'object') for (const [n, fn] of [['makeCloze', (M, s) => M.makeCloze(c, hole, s)], ['makeStatement', (M, s) => M.makeStatement(c, pick([null]), s)], ['buildQuiz', (M, s) => M.buildQuiz(c, cards, { random: s })]]) K.compare(n, ...both(fn), [c, hole, cards]);
  const given = text(), exp = r(2) ? text() : [text(), text()];
  K.compare('accept', () => O.answersAcceptor()(given, exp), () => H.answersAcceptor()(given, exp), [given, exp]);
  K.compare('shuffle', ...both((M, s) => M.shuffle(cards, s)), cards);
  const id = pick(['quiz', 'cloze', 'truefalse', 'match', 'memory', 'speed', 'speed', 'nix']);
  const [ga, gb] = both((M, s) => M.createGame(book, id, with_(s))).map((fn) => { try { return fn(); } catch (e) { return { error: e.constructor.name }; } });
  if (!K.check('createGame', show(ga), show(gb), [book, id, o]) || !ga.ok) continue;
  const a = ga.game, b = gb.game;
  for (let k = 0; k < 14; k++) {
    const tiles = (g) => (g.tiles ? g.tiles : g.lefts ? g.lefts.concat(g.rights) : []), t = r(20), it = a.items && a.items[a.index];
    const ans = { optionIndex: it && r(2) ? it.correctIndex : pick([0, 1, '2', undefined]), text: it && it.answers && r(2) ? it.answers.join(' ') : text(), value: pick([true, false, 'true', 0]), fast: r(3) === 0, slow: r(3) === 0, elapsedMs: pick([0, 2999, 3000, 3001, 8000, 15000.5, 70000, NaN, undefined, -5]) };
    const go = (M, g) => M.applyAnswer(g, r.skip ? null : Object.assign({}, ans, { tile: tiles(g)[t] }));
    K.compare('applyAnswer', () => show(go(O, a)), () => show(go(H, b)), [id, ans, t]);
    K.check('Zustand', show(a), show(b), [id, ans]);
    const now = pick([2e12, 2e12 + r(70000), undefined, NaN]);
    K.compare('gameProgress', () => O.gameProgress(a, now), () => H.gameProgress(b, now), [id, now]);
  }
  K.compare('gameResult', () => O.gameResult(a, [1]), () => H.gameResult(b, [1]), id);
}
K.done('flash-games');
const deck = { cards: Array.from({ length: 300 }, (_, i) => ({ id: 'c' + i, front: '<b>Frage ' + i + '</b>', back: 'Eine laengere Antwort Nummer ' + i, due: 0 })) };
for (const g of ['quiz', 'cloze', 'memory']) K.timing('createGame ' + g + ' (300 Karten, 20 gespielt)', () => O.createGame(deck, g, { limit: 20, now: 1 }), () => H.createGame(deck, g, { limit: 20, now: 1 }), 60);
