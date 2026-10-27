'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const FG = require('../js/flash-games.js');
const FC = require('../js/flashcards.js');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'js', 'flash-games.js'), 'utf8');
const T0 = 1700000000000;

// Deterministischer PRNG (LCG) – gleiche Folge bei gleichem Seed.
function seeded(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

// Vier Karten mit verschiedenen Antworten -> Distraktoren sind immer eindeutig.
function deck(pairs) {
  const cards = (pairs || [['Hund', 'Säuger'], ['Auto', 'Fahrzeug'], ['Rose', 'Blume'], ['Fluss', 'Gewässer']])
    .map(([f, b], i) => {
      const c = FC.newCard(f, b, T0);
      c.id = 'c' + i;
      return c;
    });
  return FC.ensureDeck({ id: 'd1', title: 'Deck', pages: [], cards }, T0);
}

describe('flash-games/datei', () => {
  // Kommentare entfernen: sonst zählt schon die Erwähnung von "localStorage"
  // in der Datei-Doku als Browser-Zugriff.
  const CODE = SRC.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  it('ist ohne DOM ladbar (rein, kein Browser-Zugriff)', () => {
    assert.ok(FG && typeof FG.createGame === 'function');
    assert.ok(!/\bdocument\b/.test(CODE), 'kein document');
    assert.ok(!/\blocalStorage\b/.test(CODE), 'kein localStorage');
    assert.ok(!/\bfetch\b/.test(CODE), 'kein fetch');
    assert.ok(!/\bwindow\.open\b/.test(CODE), 'kein window.open');
  });
  it('exportiert die vereinbarte API', () => {
    for (const k of ['gameSpec', 'pickPool', 'createGame', 'applyAnswer',
      'gameProgress', 'gameResult', 'gradeForCorrectness', 'buildDistractors',
      'makeCloze', 'makeStatement', 'answersAcceptor', 'normalizeAnswer', 'totalTasks']) {
      assert.equal(typeof FG[k], 'function', k);
    }
    assert.ok(Array.isArray(FG.GAMES), 'GAMES ist eine Liste');
  });
});

describe('flash-games/katalog', () => {
  it('kennt die sechs Lernspiele mit stabilen ids', () => {
    assert.deepEqual(FG.GAMES.map((g) => g.id), ['quiz', 'cloze', 'truefalse', 'match', 'memory', 'speed']);
  });
  it('gameSpec findet ein Spiel und lehnt unbekannte ab', () => {
    assert.equal(FG.gameSpec('quiz').name, 'Quiz');
    assert.equal(FG.gameSpec('gibtsnicht'), null);
  });
  it('jedes Spiel hat name, icon und minCards', () => {
    for (const g of FG.GAMES) {
      assert.ok(g.name && g.icon, g.id);
      assert.ok(Number.isInteger(g.minCards) && g.minCards >= 1, g.id);
      assert.ok(g.desc, g.id);
    }
  });
});

describe('flash-games/pickPool', () => {
  it('nur Karten mit Text auf beiden Seiten', () => {
    const b = deck([['A', 'B'], ['', 'nur Rueckseite'], ['nur Vorderseite', ''], ['C', 'D']]);
    const pool = FG.pickPool(b, { random: seeded(1), now: T0 });
    assert.deepEqual(pool.map((c) => c.front).sort(), ['A', 'C']);
  });
  it('respektiert cardIds in genau der gewünschten Reihenfolge', () => {
    const b = deck();
    const pool = FG.pickPool(b, { random: seeded(2), cardIds: ['c2', 'c0'], now: T0 });
    assert.deepEqual(pool.map((c) => c.id), ['c2', 'c0']);
  });
  it('ignoreren unbekannte cardIds statt zu crashen', () => {
    const b = deck();
    const pool = FG.pickPool(b, { random: seeded(3), cardIds: ['c1', 'weg'], now: T0 });
    assert.deepEqual(pool.map((c) => c.id), ['c1']);
  });
  it('deckelt über limit', () => {
    const b = deck();
    assert.equal(FG.pickPool(b, { random: seeded(4), limit: 2, now: T0 }).length, 2);
  });
  it('überlebt kaputtes Deck', () => {
    assert.deepEqual(FG.pickPool(null, {}), []);
    assert.deepEqual(FG.pickPool({ cards: null }, {}), []);
  });
});

describe('flash-games/distraktoren', () => {
  it('nimmt Antworten der anderen Karten, nie die richtige', () => {
    const b = deck();
    const card = b.cards[0];
    const others = b.cards.slice(1);
    const d = FG.buildDistractors('Säuger', others, 3, seeded(5));
    assert.equal(d.length, 3);
    assert.ok(!d.includes('Säuger'));
    assert.deepEqual(d.slice().sort(), ['Blume', 'Fahrzeug', 'Gewässer']);
  });
  it('entfernt Duplikate case-insensitiv', () => {
    const b = deck([['a', 'X'], ['b', 'x'], ['c', 'Y'], ['d', 'Z']]);
    const d = FG.buildDistractors('X', b.cards, 5, seeded(6));
    assert.deepEqual(d.slice().sort(), ['Y', 'Z']);
  });
  it('verträgt zu wenige Karten', () => {
    assert.deepEqual(FG.buildDistractors('X', [], 3, seeded(7)), []);
  });
});

describe('flash-games/quiz', () => {
  it('baut bis zu vier Optionen mit gültigem correctIndex', () => {
    const b = deck();
    const q = FG.buildQuiz(b.cards[0], b.cards, { random: seeded(8) });
    assert.equal(q.options.length, 4);
    assert.ok(q.correctIndex >= 0 && q.correctIndex < q.options.length);
    assert.equal(q.options[q.correctIndex], 'Säuger');
    assert.equal(q.prompt, 'Hund');
  });
  it('weniger Optionen bei kleinem Deck, nie unter 1', () => {
    const b = deck([['a', 'A'], ['b', 'B']]);
    const q = FG.buildQuiz(b.cards[0], b.cards, { random: seeded(9) });
    assert.equal(q.options.length, 2);
  });
  it('richtige Antwort -> good und Fortschritt', () => {
    const b = deck();
    const { game } = FG.createGame(b, 'quiz', { random: seeded(10), now: T0 });
    const item = game.items[0];
    const r = FG.applyAnswer(game, { optionIndex: item.correctIndex });
    assert.equal(r.ok, true);
    assert.equal(r.correct, true);
    assert.equal(r.grade, 'good');
    assert.equal(game.index, 1);
    assert.equal(game.graded[item.cardId], 'good');
  });
  it('falsche Antwort -> again', () => {
    const b = deck();
    const { game } = FG.createGame(b, 'quiz', { random: seeded(11), now: T0 });
    const item = game.items[0];
    const wrong = (item.correctIndex + 1) % item.options.length;
    const r = FG.applyAnswer(game, { optionIndex: wrong });
    assert.equal(r.correct, false);
    assert.equal(r.grade, 'again');
    assert.equal(r.correctAnswer, item.options[item.correctIndex]);
  });
  it('läuft nach der letzten Karte in finished', () => {
    const b = deck();
    const { game } = FG.createGame(b, 'quiz', { random: seeded(12), now: T0 });
    let last = null;
    while (!game.finished) last = FG.applyAnswer(game, { optionIndex: game.items[game.index].correctIndex });
    assert.equal(last.done, true);
    assert.equal(game.finished, true);
    assert.equal(game.correct, game.items.length);
  });
  it('bewertet nach Spielende nichts mehr', () => {
    const b = deck();
    const { game } = FG.createGame(b, 'quiz', { random: seeded(13), now: T0 });
    game.finished = true;
    assert.equal(FG.applyAnswer(game, { optionIndex: 0 }).ok, false);
  });
});

describe('flash-games/cloze', () => {
  it('ersetzt ein Wort durch ____ und nennt die Antwort', () => {
    const b = deck([['Hauptstadt', 'Wien ist die Hauptstadt']]);
    const c = FG.makeCloze(b.cards[0], null, seeded(14));
    assert.ok(c.text.includes('____'));
    assert.equal(c.answers.length, 1);
    assert.ok(c.text.replace('____', c.answers[0]) === 'Wien ist die Hauptstadt');
  });
  it('deckelt Lücken auf zwei', () => {
    const b = deck([['a', 'eins zwei drei vier']]);
    const c = FG.makeCloze(b.cards[0], [0, 1, 2, 3], seeded(15));
    assert.equal(c.holes, 2);
    assert.equal(c.answers.length, 2);
  });
  it('bevorzugt ein längeres Wort', () => {
    const b = deck([['a', 'der Hund']]);
    const c = FG.makeCloze(b.cards[0], null, seeded(16));
    assert.deepEqual(c.answers, ['Hund']);
  });
  it('liefert null bei leerer Rückseite', () => {
    assert.equal(FG.makeCloze({ id: 'x', front: 'a', back: '' }, null, seeded(17)), null);
  });
  it('akzeptiert Beugung, aber nicht beliebiges Raten', () => {
    const accept = FG.answersAcceptor();
    assert.equal(accept('Gabels', 'Gabel'), true);
    assert.equal(accept('Gabel', 'Gabel'), true);
    assert.equal(accept('Gabel.', 'Gabel'), true);
    assert.equal(accept('Baum', 'Gabel'), false);
    assert.equal(accept('X', 'Gabel'), false);
  });
  it('mehrere Lücken: alle müssen passen', () => {
    const b = deck([['a', 'Rot und Blau']]);
    const { game } = FG.createGame(b, 'cloze', { random: seeded(18), now: T0 });
    const item = game.items[0];
    const ok = FG.applyAnswer(game, { text: item.answers.join(' ') });
    assert.equal(ok.correct, true);
  });
});

describe('flash-games/truefalse', () => {
  it('Aussage ist wahr oder falsch – nie zufällig', () => {
    const b = deck();
    const { game } = FG.createGame(b, 'truefalse', { random: seeded(19), now: T0 });
    for (const it of game.items) {
      assert.equal(typeof it.correct, 'boolean');
      assert.ok(it.prompt.includes(' – '));
    }
  });
  it('richtige Wahl -> good, falsche -> again', () => {
    const b = deck();
    const { game } = FG.createGame(b, 'truefalse', { random: seeded(20), now: T0 });
    const it = game.items[0];
    const good = FG.applyAnswer(game, { value: it.correct });
    assert.equal(good.correct, true);
    assert.equal(good.grade, 'good');
    const it2 = game.items[1];
    const bad = FG.applyAnswer(game, { value: !it2.correct });
    assert.equal(bad.correct, false);
    assert.equal(bad.grade, 'again');
  });
  it('nennt die erwartete Antwort', () => {
    const b = deck();
    const { game } = FG.createGame(b, 'truefalse', { random: seeded(21), now: T0 });
    const r = FG.applyAnswer(game, { value: !game.items[0].correct });
    assert.equal(r.expectedAnswer, game.items[0].correct ? 'wahr' : 'falsch');
  });
});

describe('flash-games/zuordnung', () => {
  function fresh() {
    const b = deck();
    return FG.createGame(b, 'match', { random: seeded(22), now: T0 }).game;
  }
  it('zwei Spalten mit gleicher Kachel-Form', () => {
    const g = fresh();
    assert.equal(g.lefts.length, 4);
    assert.equal(g.rights.length, 4);
    for (const t of g.lefts.concat(g.rights)) {
      assert.equal(typeof t.pair, 'string');
      assert.ok(['left', 'right'].includes(t.side));
      assert.ok(t.text);
    }
  });
  it('Treffer schließt die Zeile und zählt gut', () => {
    const g = fresh();
    const L = g.lefts[0];
    const R = g.rights.find((r) => r.pair === L.pair);
    assert.equal(FG.applyAnswer(g, { tile: L }).stage, 'first');
    const r = FG.applyAnswer(g, { tile: R });
    assert.equal(r.matched, true);
    const row = g.rows.find((x) => x.cardId === L.pair);
    assert.equal(row.leftDone, true);
    assert.equal(row.rightDone, true);
    assert.equal(g.graded[L.pair], 'good');
  });
  it('Fehlgriff verändert den Lernstand nicht', () => {
    const g = fresh();
    const L = g.lefts[0];
    const R = g.rights.find((r) => r.pair !== L.pair);
    FG.applyAnswer(g, { tile: L });
    const r = FG.applyAnswer(g, { tile: R });
    assert.equal(r.matched, false);
    assert.equal(g.sel, null);
    assert.deepEqual(g.graded, {});
    assert.equal(g.answered, 0);
  });
  it('erneutes Tippen derselben Seite wandert nur die Auswahl', () => {
    const g = fresh();
    FG.applyAnswer(g, { tile: g.lefts[0] });
    const r = FG.applyAnswer(g, { tile: g.lefts[1] });
    assert.equal(r.stage, 'reselect');
    assert.equal(g.graded[g.lefts[1].pair], undefined);
  });
  it('endet, wenn alle Paare gefunden sind', () => {
    const g = fresh();
    for (const L of g.lefts) {
      const R = g.rights.find((r) => r.pair === L.pair);
      FG.applyAnswer(g, { tile: L });
      FG.applyAnswer(g, { tile: R });
    }
    assert.equal(g.finished, true);
    assert.equal(g.matched, 4);
    assert.equal(Object.keys(g.graded).length, 4);
  });
});

describe('flash-games/memory', () => {
  it('zwei Kacheln je Karte, je eine pro Seite', () => {
    const b = deck();
    const g = FG.createGame(b, 'memory', { random: seeded(23), now: T0 }).game;
    assert.equal(g.tiles.length, 8);
    for (const pair of Object.keys(g.tiles.reduce((m, t) => (m[t.pair] = (m[t.pair] || 0) + 1, m), {}))) {
      assert.equal(g.tiles.filter((t) => t.pair === pair).length, 2);
    }
  });
  it('verdeckt am Anfang, Paar-Fund legt beide um', () => {
    const b = deck();
    const g = FG.createGame(b, 'memory', { random: seeded(24), now: T0 }).game;
    assert.ok(g.tiles.every((t) => t.up === false && t.done === false));
    const a = g.tiles.find((t) => t.side === 'front');
    const z = g.tiles.find((t) => t.pair === a.pair && t.side === 'back');
    FG.applyAnswer(g, { tile: a });
    const r = FG.applyAnswer(g, { tile: z });
    assert.equal(r.matched, true);
    assert.equal(a.done, true);
    assert.equal(z.done, true);
  });
  it('endet, wenn alle Paare liegen', () => {
    const b = deck();
    const g = FG.createGame(b, 'memory', { random: seeded(25), now: T0 }).game;
    const pairs = [...new Set(g.tiles.map((t) => t.pair))];
    for (const p of pairs) {
      const [x, y] = g.tiles.filter((t) => t.pair === p);
      FG.applyAnswer(g, { tile: x });
      FG.applyAnswer(g, { tile: y });
    }
    assert.equal(g.finished, true);
  });
});

describe('flash-games/schnellfeuer', () => {
  function fresh() {
    const b = deck();
    return FG.createGame(b, 'speed', { random: seeded(26), now: T0 }).game;
  }
  it('schnelle Treffer zählen mehr und geben easy', () => {
    const g = fresh();
    const r = FG.applyAnswer(g, { optionIndex: g.items[0].correctIndex, elapsedMs: 1000 });
    assert.equal(r.grade, 'easy');
    assert.ok(r.score > 0);
    assert.equal(r.streak, 1);
  });
  it('langsame Treffer geben hard statt easy', () => {
    const g = fresh();
    const r = FG.applyAnswer(g, { optionIndex: g.items[0].correctIndex, elapsedMs: g.limitMs * 0.9 });
    assert.equal(r.grade, 'hard');
  });
  it('Fehler setzt die Streak zurück und kostet Punkte', () => {
    const g = fresh();
    FG.applyAnswer(g, { optionIndex: g.items[0].correctIndex, elapsedMs: 500 });
    const before = g.score;
    const wrong = (g.items[1].correctIndex + 1) % g.items[1].options.length;
    const r = FG.applyAnswer(g, { optionIndex: wrong, elapsedMs: 500 });
    assert.equal(r.streak, 0);
    assert.equal(g.score, before);
  });
  it('Punkte wachsen mit der Streak', () => {
    const g = fresh();
    FG.applyAnswer(g, { optionIndex: g.items[0].correctIndex, elapsedMs: 500 });
    const first = g.score;
    FG.applyAnswer(g, { optionIndex: g.items[1].correctIndex, elapsedMs: 500 });
    assert.ok(g.score > first + 10, `Streak-Bonus erwartet: ${first} -> ${g.score}`);
    assert.equal(g.bestStreak, 2);
  });
  it('Zeitlimit zählt in den Fortschritt ein', () => {
    const g = fresh();
    assert.equal(FG.gameProgress(g, T0), 0);
    assert.ok(FG.gameProgress(g, T0 + g.limitMs / 2) > 0.4);
    assert.equal(FG.gameProgress(g, T0 + g.limitMs * 2), 1);
  });
});

describe('flash-games/grade-mapping', () => {
  it('richtig -> good, schnell -> easy, langsam -> hard, falsch -> again', () => {
    assert.equal(FG.gradeForCorrectness(true), 'good');
    assert.equal(FG.gradeForCorrectness(true, { fast: true }), 'easy');
    assert.equal(FG.gradeForCorrectness(true, { slow: true }), 'hard');
    assert.equal(FG.gradeForCorrectness(false), 'again');
    assert.equal(FG.gradeForCorrectness(false, { fast: true }), 'again');
  });
});

describe('flash-games/zu kleine decks', () => {
  it('Zuordnung braucht mindestens vier Karten', () => {
    const b = deck([['a', 'A'], ['b', 'B'], ['c', 'C']]);
    const r = FG.createGame(b, 'match', { random: seeded(27), now: T0 });
    assert.equal(r.ok, false);
    assert.match(r.reason, /mindestens 4/);
  });
  it('Lücken läuft auch mit einer Karte', () => {
    const b = deck([['a', 'A']]);
    assert.equal(FG.createGame(b, 'cloze', { random: seeded(28), now: T0 }).ok, true);
  });
  it('leeres Deck und unbekanntes Spiel melden Grund', () => {
    assert.equal(FG.createGame({ cards: [] }, 'cloze', { now: T0 }).ok, false);
    const u = FG.createGame(deck(), 'quatsch', { now: T0 });
    assert.equal(u.ok, false);
    assert.match(u.reason, /Unbekanntes Spiel/);
  });
  it('createGame wirft nie bei Müll', () => {
    assert.equal(FG.createGame(null, null, null).ok, false);
    assert.equal(FG.createGame(undefined, 'quiz', {}).ok, false);
  });
});

describe('flash-games/fortschritt + ergebnis', () => {
  it('Fortschritt steigt monoton und endet bei 1', () => {
    const b = deck();
    const { game } = FG.createGame(b, 'quiz', { random: seeded(29), now: T0 });
    assert.equal(FG.gameProgress(game, T0), 0);
    let prev = 0;
    while (!game.finished) {
      FG.applyAnswer(game, { optionIndex: game.items[game.index].correctIndex });
      const p = FG.gameProgress(game, T0);
      assert.ok(p >= prev, `Fortschritt darf nicht fallen: ${prev} -> ${p}`);
      prev = p;
    }
    assert.equal(prev, 1);
  });
  it('gameProgress überlebt fehlendes Spiel', () => {
    assert.equal(FG.gameProgress(null, T0), 0);
    assert.equal(FG.totalTasks(null), 0);
  });
  it('gameResult zählt Grade und Quote', () => {
    const b = deck();
    const { game } = FG.createGame(b, 'quiz', { random: seeded(30), now: T0 });
    FG.applyAnswer(game, { optionIndex: game.items[0].correctIndex });
    const item = game.items[1];
    FG.applyAnswer(game, { optionIndex: (item.correctIndex + 1) % item.options.length });
    const res = FG.gameResult(game, ['c3']);
    assert.equal(res.tasks, 4);
    assert.equal(res.answered, 2);
    assert.equal(res.correct, 1);
    assert.equal(res.accuracy, 50);
    assert.equal(res.byGrade.good, 1);
    assert.equal(res.byGrade.again, 1);
    assert.equal(res.untouched, 1);
    assert.equal(Object.keys(res.grades).length, 2);
  });
  it('gameResult überlebt fehlendes Spiel', () => {
    const r = FG.gameResult(null, []);
    assert.equal(r.answered, 0);
    assert.equal(r.accuracy, 0);
    assert.deepEqual(r.grades, {});
  });
});

describe('flash-games/SM-2-anbindung', () => {
  it('Grades aus einem Spiel lassen sich in gradeAndLog einspeisen', () => {
    const b = deck();
    const { game } = FG.createGame(b, 'quiz', { random: seeded(31), now: T0 });
    FG.applyAnswer(game, { optionIndex: (game.items[0].correctIndex + 1) % game.items[0].options.length });
    FG.applyAnswer(game, { optionIndex: game.items[1].correctIndex });
    const res = FG.gameResult(game, []);
    let t = T0 + 60000;
    for (const [id, grade] of Object.entries(res.grades)) {
      FC.gradeAndLog(b, id, grade, t);
      t += 1000;
    }
    const again = b.cards.find((c) => c.id === Object.keys(res.grades)[0]);
    assert.equal(again.lapses, 1);
    assert.ok(again.interval === 0, 'Nochmal setzt das Intervall zurück');
    assert.equal((b.reviewLog || []).length, 2);
  });
  it('jede Karte wird höchstens einmal bewertet', () => {
    const b = deck();
    const { game } = FG.createGame(b, 'memory', { random: seeded(32), now: T0 });
    const pairs = [...new Set(game.tiles.map((t) => t.pair))];
    for (const p of pairs) {
      const [x, y] = game.tiles.filter((t) => t.pair === p);
      FG.applyAnswer(game, { tile: x });
      FG.applyAnswer(game, { tile: y });
    }
    assert.equal(game.answered, pairs.length);
    assert.equal(Object.keys(game.graded).length, pairs.length);
  });
});