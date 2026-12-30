/* Operationen 900-904 gegen die Regeln des Originals (js/app.js, js/move.js); Karten: fuzz-flashcards.cjs. */
const T = require('./fuzzkit.cjs'), { r, f, pick, check, compare } = T, P = require('../host/pack.js'), B = require('../host/bridge.js'), Core = require('../host/app-core.js');
const fs = require('fs'), path = require('path'), repo = path.join(__dirname, '../.repo');
const [, C] = T.pair('flashcards'), [A] = T.pair('flashcards');

/* Umzug: alle Kombinationen, Regeln wie in replayTransfer(). */
const verdict = (reverse, src, dst, ns, nt, takes, same) => {
  if (reverse) return src >= 0 ? 0 : dst >= 0 && nt > 1 && same ? 2 : 3;
  return !takes || dst >= 0 || src < 0 || ns < 2 || !same ? 1 : 4;
};
for (const reverse of [0, 1]) for (const takes of [0, 1]) for (const same of [0, 1]) for (let ns = 0; ns < 6; ns++) for (let nt = 0; nt < 6; nt++) for (let src = -1; src < ns; src++) for (let dst = -1; dst < nt; dst++) {
  const want = verdict(reverse, src, dst, ns, nt, takes, same), [got, next] = P.nums(901, [reverse, src, dst, ns, nt, takes, same]);
  check('Umzug', want, got, [reverse, src, dst, ns, nt, takes, same]);
  if (want === 4) check('danach offen', Math.min(src, ns - 2), next, [src, ns]);
}
/* Rollen am Rand. */
const roll = (rt, rb, h, y, tray) => {
  const top = Math.max(0, rt), bottom = Math.min(h, rb), edge = 56;
  if (y < top + edge) return -Math.min(14, (top + edge - y) / 4);
  return y > bottom - edge && !tray ? Math.min(14, (y - bottom + edge) / 4) : 0;
};
for (let i = 0; i < 30000; i++) { const a = [f() * 900 - 200, f() * 1600, 300 + r(900), pick([r(1200), f() * 1200]), r(2)]; check('Rollen', roll(...a), P.num(902, ...a), a); }
/* Was die Bibliothek zeigt. */
for (const s of [false, true]) for (const c of [false, true]) for (const mode of ['home', 'folders', 'files', 'activity']) for (const id of ['all', 'unsorted', 'f1']) {
  const files = mode === 'files';
  check('Bibliothek', { scope: id === 'all' ? 0 : s ? 2 : 1, folders: !s && !c && !files && id !== 'unsorted', books: !(!s && !c && id === 'all' && !files) }, Core.libraryShown(s, c, files, id), [s, c, mode, id]);
}
/* Kennzahlen einer Karte, auch mit kaputten Werten. */
const num = () => pick([() => r(60), () => r(9), () => f() * 40, T.junk])();
for (let i = 0; i < 40000; i++) {
  const card = r(30) ? { suspended: pick([true, false, undefined, 0, 1]), lastReview: pick([null, 0, 5, 1.7e12, undefined]), reps: num(), interval: num(), totalReviews: num(), correctReviews: num() } : pick([null, undefined]);
  for (const k of ['maturity', 'masteryScore', 'accuracyOf']) compare(k, () => A[k](card), () => C[k](card), card);
  const m = pick(['new', 'learning', 'young', 'mature', 'suspended', 'x', 'ä😀', '', null, undefined, 0, 7, ['new']]); compare('maturityLabel', () => A.maturityLabel(m), () => C.maturityLabel(m), m);
}
if (process.env.TIME) {
  T.timing('Rollen (je Bild beim Ziehen)', () => roll(10, 700, 800, 30, 0), () => P.num(902, 10, 700, 800, 30, 0), 2000);
  T.timing('Bibliotheksregel', () => 0, () => Core.libraryShown(true, false, false, 'f1'), 2000);
  // Was in JS bleibt. Die Blood-Spalte ist je ein vorhandener Aufruf mit gleich grosser Eingabe,
  // also eine Untergrenze fuer das, was die Portierung kosten wuerde.
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v)); let sink = 0;
  T.timing('Uhr am Zeiger halten (pointermove)', () => { sink += clamp(300, 0, 900) + clamp(200, 0, 600); }, () => { sink += P.nums(837, [300, 200, 0, 0, 900, 600, 0, 0, 0, 0])[0] || 0; }, 2000);
  const pages = Array.from({ length: 300 }, (_, i) => ({ id: 'p' + i, strokes: { length: i } })), stamp = () => { const o = ['b', 'x']; for (const p of pages) o.push(p.id + '@' + (p.size || '') + '#' + p.strokes.length); return o.join('|'); };
  T.timing('Vorschau-Stempel, 300 Seiten', stamp, () => P.nums(642, pages.flatMap((p) => [p.strokes.length, 1])), 300);
  const books = Array.from({ length: 2000 }, (_, i) => ({ id: 'b' + i, folderId: i % 3 ? 'f' + i % 40 : null, updatedAt: 1.7e12 + i * 7919 % 5000 }));
  const count = () => { const o = {}; for (const b of books) if (b.folderId) o[b.folderId] = (o[b.folderId] || 0) + 1; return o; };
  T.timing('Buecher je Ordner zaehlen, 2000', count, () => { const id = P.intern(), x = []; for (const b of books) x.push(b.folderId ? id(b.folderId) : -1, 1); return P.nums(403, [0, ...x]); }, 300);
  T.timing('Aktivitaet sortieren, 2000', () => books.map((b) => ({ id: b.id, at: b.updatedAt })).sort((a, b) => b.at - a.at), () => { const x = [0]; for (const b of books) x.push(0, 0, b.updatedAt); return Array.from(P.nums(650, x), (i) => ({ id: books[i].id, at: books[i].updatedAt })); }, 200);
  const entry = JSON.stringify({ bookId: 'b', pageId: 'p', page: { id: 'p', strokes: Array.from({ length: 400 }, () => ({ points: Array.from({ length: 60 }, (_, i) => ({ x: i * 1.234567, y: i * 2.345678, p: 0.5 })) })) } });
  T.timing('Verlaufseintrag lesen (1 MB)', () => JSON.parse(entry).pageId, () => B.callText(512, entry), 15); // 512 liest das JSON ganz ein und rechnet fast nichts
  const history = Array.from({ length: 40 }, (_, i) => ({ id: 'b' + i, at: i })), remember = () => JSON.stringify([{ id: 'b7', at: 1 }, ...JSON.parse(raw).filter((x) => x.id !== 'b7')].slice(0, 40)), raw = JSON.stringify(history);
  T.timing('Zuletzt geoeffnet fortschreiben', remember, () => P.toText(904, raw), 500);
  const grades = Object.fromEntries(Array.from({ length: 20 }, (_, i) => ['c' + i, pick(['good', 'again'])])), tally = () => { const o = { again: 0, good: 0 }; for (const k in grades) o[grades[k]]++; return o; };
  T.timing('Spielergebnis zaehlen, 20 Karten', tally, () => P.nums(410, Object.values(grades).map((g) => (g === 'good' ? 1 : 0))), 2000);
}
T.done('fuzz-app-rest');
