const T = require('./fuzz-lib.cjs'), { r, pick, str, num, junk, maybe, check } = T;
const [A, B] = T.load('flashcards.js');
const grade = () => pick(['again', 'hard', 'good', 'easy', 'good', 'x', null, 'constructor']);
const card = () => {
  if (!r(12)) return junk();
  const c = {};
  const fields = { id: () => str(2), front: () => str(), back: () => str(), frontImg: () => pick([null, 'blob:x', '']), createdAt: num, updatedAt: num, ease: () => r(300) / 100, interval: () => r(60), reps: () => r(5), lapses: () => r(6), due: num, lastReview: () => pick([null, 0, num()]), suspended: () => !r(5), totalReviews: () => r(9), correctReviews: () => r(9), fremd: num };
  for (const k of Object.keys(fields).sort(() => r(3) - 1)) if (r(8)) c[k] = maybe(fields[k]);
  return c;
};
const list = (f, n) => Array.from({ length: r(n) }, f);
const entry = () => (r(9) ? { t: maybe(num), g: grade(), id: maybe(() => str(2)) } : junk());
const book = () => {
  const cards = list(card, 9);
  if (cards.length && !r(4)) cards.push(cards[0]);
  return r(20) ? { kind: pick(['flashcards', 'deck', undefined]), cards: r(20) ? cards : junk(), deckOptions: maybe(() => ({ newPerDay: maybe(() => r(9)), maxReviewsPerDay: maybe(() => r(9)) })), reviewLog: maybe(() => list(entry, 20)) } : junk();
};
const now = () => (r(4) ? 1767000000000 + r(1e6) : junk());
const both = (name, ...args) => check(name, A[name], B[name], ...args);
// Zeigt, welche Karte (nicht nur welcher Inhalt) geliefert wird.
const which = (api, name) => (b, ...rest) => { const out = api[name](b, ...rest); return Array.isArray(out) && b && b.cards ? out.map((c) => b.cards.indexOf(c)) : out; };
for (let i = 0; i < 6000; i++) {
  both('normalizeCard', card(), now()); both('ensureDeck', book(), now()); both('easeAfter', junk(), pick([0, 3, 4, 5, junk()]));
  both('previewIntervals', card(), now()); both('formatInterval', maybe(num)); both('formatDue', maybe(num), now());
  both('gradeCard', card(), grade(), now()); both('maturity', card()); both('masteryScore', card()); both('accuracyOf', card());
  // Leere Eintraege im rohen Verlauf: Original wirft, wenn `now` 1970 liegt (null zaehlt dort als Tag 0).
  both('activityByDay', pick([book(), list(entry, 30).filter((e) => e != null)]), junk(), now()); both('currentStreak', pick([book(), list(entry, 30)]), now());
  both('deckStats', book(), now()); both('stripTags', maybe(() => str(14))); both('cardToCsvRow', card()); both('parseCardCsv', maybe(() => str(25)));
  both('cardText', card()); both('gradeAndLog', book(), str(1), grade(), now());
  for (const n of ['dueCards', 'newCards']) check(n, which(A, n), which(B, n), book(), now());
  check('leeches', which(A, 'leeches'), which(B, 'leeches'), book(), junk());
  check('buildSession', which(A, 'buildSession'), which(B, 'buildSession'), book(), pick([undefined, { now: now(), newPerDay: junk(), maxReviewsPerDay: junk() }, { now: now() }]));
}
const DAY = 864e5, big = () => ({ kind: 'flashcards', cards: Array.from({ length: 1000 }, (_, i) => ({ id: 'c' + i, front: '<b>Frage</b> &amp; ' + i, back: 'Antwort ' + i, createdAt: i, updatedAt: i, ease: 2.5, interval: i % 40, reps: i % 6, lapses: i % 5, due: 1767000000000 + (i % 40 - 20) * DAY, lastReview: i % 3 ? 5 : null, totalReviews: 4, correctReviews: 3 })), reviewLog: Array.from({ length: 1000 }, (_, i) => ({ t: 1767000000000 - i * 3e6, g: 'good', id: 'c1' })) });
const x = big(), y = big(), csv = 'Frage;"Antwort, ""lang"""\n'.repeat(5000), html = '<p>Hallo <b>Welt</b> &amp; mehr</p>'.repeat(20);
T.time('ensureDeck, 1000 Karten', () => A.ensureDeck(x), () => B.ensureDeck(y));
T.time('deckStats, 1000 Karten + 1000 Bewertungen', () => A.deckStats(x), () => B.deckStats(y));
T.time('buildSession, 1000 Karten', () => A.buildSession(x), () => B.buildSession(y));
T.time('gradeCard', () => A.gradeCard(x.cards[1], 'good'), () => B.gradeCard(y.cards[1], 'good'), 5000);
T.time('previewIntervals', () => A.previewIntervals(x.cards[1]), () => B.previewIntervals(y.cards[1]), 5000);
T.time('accuracyOf, 1000 Karten', () => x.cards.forEach(A.accuracyOf), () => y.cards.forEach(B.accuracyOf));
T.time('stripTags, 1000 kurze Karten', () => x.cards.forEach(A.cardText), () => y.cards.forEach(B.cardText), 50);
T.time('stripTags, 700 Zeichen', () => A.stripTags(html), () => B.stripTags(html), 3000);
T.time('parseCardCsv, 5000 Zeilen', () => A.parseCardCsv(csv), () => B.parseCardCsv(csv), 20);
T.done();
