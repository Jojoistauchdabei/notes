/* Huelle um Blood (src/games.blood). Schnittstelle wie js/flash-games.js.
 *
 * Spielzustand und Kacheln bleiben Objekte (die Oberflaeche vergleicht sie per Identitaet);
 * Mischen, Luecken, Trefferregeln, Punkte und Fortschritt rechnet Blood. `random` ist
 * injizierbar und wird in derselben Reihenfolge befragt wie bisher. Buchstabenklassen
 * (\p{L}) und Kleinschreibung kommen aus den Unicode-Tabellen der Engine. */
(function () {
  'use strict';
  const node = typeof module !== 'undefined' && module.exports;
  const B = node ? require('./bridge.js') : globalThis.FederBlood;

  const MIN_DECK = 4, MAX_OPTIONS = 4, SPEED_MS = 60000, CLOZE_MAX_HOLES = 2;
  const GAMES = [
    { id: 'quiz', name: 'Quiz', icon: '🎯', minCards: 2, desc: 'Antwort aus vier Optionen wählen' },
    { id: 'cloze', name: 'Lücken', icon: '🧩', minCards: 1, desc: 'Fehlendes Wort in der Antwort ergänzen' },
    { id: 'truefalse', name: 'Wahr/Falsch', icon: '⚖️', minCards: 1, desc: 'Aussage prüfen' },
    { id: 'match', name: 'Zuordnung', icon: '🔗', minCards: MIN_DECK, desc: 'Vorderseiten den Rückseiten zuordnen' },
    { id: 'memory', name: 'Memory', icon: '🃏', minCards: 2, desc: 'Verdeckte Paare finden' },
    { id: 'speed', name: 'Schnellfeuer', icon: '⚡', minCards: 2, desc: 'So viele Treffer wie möglich in 60 Sekunden' },
  ];

  const f64 = (op, a) => new Float64Array(B.callBytes(op, new Uint8Array(Float64Array.from(a).buffer)).buffer);
  const wire = (v) => JSON.stringify(v).toWellFormed().replace(/\\ud[89a-f][0-9a-f]{2}/g, '\ufffd');
  const num = (v, fb) => { const n = Number(v); return isFinite(n) ? n : fb; };
  const txt = (v) => String(v == null ? '' : v);
  const rndOf = (f) => (typeof f === 'function' ? f : Math.random);
  // Kartenlogik: im Browser global, in Tests das Modul; ohne sie wird nur grob entschaerft.
  const FC = (() => {
    if (typeof window !== 'undefined' && window.FederwerkFlashcards) return window.FederwerkFlashcards;
    if (globalThis.FederwerkFlashcards) return globalThis.FederwerkFlashcards;
    if (!node) return null;
    const fs = require('fs'), path = require('path');
    const near = ['./flashcards.js', '../.repo/js/flashcards.js', '../../js/flashcards.js'].find((f) => fs.existsSync(path.join(__dirname, f)));
    return near ? require(near) : null;
  })();

  function plain(card, side) {
    const raw = card ? (side === 'back' ? card.back : card.front) : '';
    if (FC && typeof FC.stripTags === 'function') { try { return txt(FC.stripTags(raw)).trim(); } catch { /* Fallback */ } }
    return txt(raw).replace(/<[^>]*>/g, '').trim();
  }
  const playable = (card) => !!(card && plain(card, 'front') && plain(card, 'back'));

  function shuffle(arr, random) {
    const rnd = rndOf(random), a = arr.slice();
    if (a.length < 2) return a;
    const rolls = new Float64Array(a.length - 1);
    for (let i = 0; i < rolls.length; i++) rolls[i] = rnd();
    return Array.from(f64(730, rolls), (i) => a[i]);
  }

  /* ---------- Karten-Auswahl ---------- */
  // Faellige zuerst, dann neue, dann der Rest; mit `cardIds` genau diese in dieser Reihenfolge.
  function pickPool(book, opts) {
    const o = opts || {}, rnd = rndOf(o.random), limit = Math.max(1, Math.floor(num(o.limit, 12)));
    const cards = book && Array.isArray(book.cards) ? book.cards : [];
    let chosen;
    if (Array.isArray(o.cardIds) && o.cardIds.length) {
      const known = new Map();
      for (const c of cards) if (playable(c) && !known.has(txt(c.id))) known.set(txt(c.id), c);
      chosen = o.cardIds.map((id) => known.get(txt(id))).filter(Boolean);
    } else {
      const due = [], fresh = [], rest = [], t = num(o.now, Date.now());
      for (const c of cards) {
        if (!playable(c)) continue;
        let isDue = false;
        try { isDue = !!(FC && FC.isDue && FC.isDue(c, t) && !c.suspended); } catch { /* egal */ }
        (isDue ? due : !c.lastReview ? fresh : rest).push(c);
      }
      chosen = shuffle(due, rnd).concat(shuffle(fresh, rnd), shuffle(rest, rnd));
    }
    return chosen.slice(0, limit);
  }
  function buildDistractors(correct, pool, count, random) {
    const want = Math.max(0, Math.floor(num(count, 3))), backs = Array.from(pool || [], (c) => plain(c, 'back'));
    const keep = new Float64Array(B.callBytes(731, wire([txt(correct), ...backs].map((s) => s.toLowerCase()))).buffer);
    return shuffle(Array.from(keep, (i) => backs[i]), random).slice(0, want);
  }

  /* ---------- Aufgaben-Bau ---------- */
  function buildQuiz(card, pool, opts) {
    const rnd = rndOf(opts && opts.random), front = plain(card, 'front'), back = plain(card, 'back');
    const options = shuffle([back].concat(buildDistractors(back, pool, MAX_OPTIONS - 1, rnd)), rnd);
    return { cardId: txt(card.id), front, back, prompt: front, options, correctIndex: options.indexOf(back), hint: 'Wähle die richtige Antwort.' };
  }
  function makeCloze(card, hole, random) {
    const back = plain(card, 'back'), front = plain(card, 'front');
    if (!back) return null;
    const many = Array.isArray(hole) && hole.length > 0, count = back.split(/\s+/).length;
    const holes = (many ? hole : [hole]).filter((i) => typeof i === 'number' && i >= 0 && i < count);
    if (many && !holes.length) return null;
    const c = JSON.parse(B.callText(732, wire({ back, holes, roll: holes.length ? 0 : num(rndOf(random)(), 0) })));
    if (!c) return null;
    return { cardId: txt(card.id), front, prompt: front + '\n' + c.text, text: c.text, answers: c.answers, holes: c.answers.length, hint: 'Fehlende Wörter: ' + c.answers.length };
  }
  // Vertauschte Seiten ergeben eine falsche Aussage.
  function makeStatement(card, negate, random) {
    const a = plain(card, 'front'), b = plain(card, 'back');
    const flip = negate == null ? rndOf(random)() < 0.5 : !!negate;
    return { cardId: txt(card.id), front: a, prompt: flip ? b + ' – ' + a : a + ' – ' + b, correct: !flip, back: b, hint: 'Stimmt die Zuordnung?' };
  }

  /* ---------- Spielzustand ---------- */
  const gameSpec = (id) => GAMES.find((g) => g.id === txt(id)) || null;
  function createGame(book, gameId, opts) {
    const o = opts || {}, rnd = rndOf(o.random), spec = gameSpec(gameId);
    if (!spec) return { ok: false, reason: 'Unbekanntes Spiel: ' + txt(gameId) };
    const now = num(o.now, Date.now());
    const pool = o.cards && o.cards.length ? o.cards.filter(playable) : pickPool(book, { random: rnd, limit: o.limit, cardIds: o.cardIds, now });
    if (pool.length < spec.minCards) {
      return { ok: false, reason: spec.minCards > 1 ? 'Zu wenige Karten – ' + spec.name + ' braucht mindestens ' + spec.minCards + '.' : 'Keine Karten mit Text auf beiden Seiten.' };
    }
    const game = { id: spec.id, name: spec.name, icon: spec.icon, startedAt: now, graded: {}, answered: 0, correct: 0, score: 0, finished: false };
    const tasks = (make) => { game.pool = pool.map((c) => c.id); game.items = shuffle(pool, rnd).map(make).filter(Boolean); game.index = 0; };
    if (spec.id === 'quiz' || spec.id === 'speed') tasks((c) => buildQuiz(c, pool, { random: rnd }));
    if (spec.id === 'cloze') { tasks((c) => makeCloze(c, null, rnd)); game.accept = answersAcceptor(); }
    if (spec.id === 'truefalse') tasks((c) => makeStatement(c, null, rnd));
    if (spec.id === 'speed') Object.assign(game, { limitMs: Math.max(5000, Math.floor(num(o.limitMs, SPEED_MS))), streak: 0, bestStreak: 0 });
    if (spec.id === 'match') {
      const rows = shuffle(pool, rnd).map((c) => ({ cardId: txt(c.id), left: plain(c, 'front'), right: plain(c, 'back'), leftDone: false, rightDone: false }));
      const column = (side) => shuffle(rows.map((r) => ({ pair: r.cardId, side, text: r[side] })), rnd);
      game.rows = rows;
      game.lefts = column('left');
      game.rights = column('right');
      Object.assign(game, { sel: null, matched: 0 });
    }
    if (spec.id === 'memory') {
      const tile = (c, side) => ({ cardId: txt(c.id), pair: txt(c.id), face: plain(c, side), side, up: false, done: false });
      game.tiles = shuffle(shuffle(pool, rnd).flatMap((c) => [tile(c, 'front'), tile(c, 'back')]), rnd);
      Object.assign(game, { sel: null, matched: 0 });
    }
    return { ok: true, game };
  }

  function normalizeAnswer(s) {
    return txt(s).toLowerCase().replace(/\s+/g, ' ').replace(/^[^\p{L}\p{N}]+/u, '').replace(/[^\p{L}\p{N}]+$/u, '').trim();
  }
  const answersAcceptor = () => (given, expected) => B.callText(733, wire([given].concat(expected).map(normalizeAnswer))) === '1';

  /* ---------- Antwort auswerten ---------- */
  function gradeForCorrectness(correct, opts) {
    const o = opts || {};
    return !correct ? 'again' : o.fast ? 'easy' : o.slow ? 'hard' : 'good';
  }
  // Einzelaufgabe: Zaehler, Punkte und Serie fortschreiben.
  function turn(game, right, a) {
    const speed = game.id === 'speed';
    const t = JSON.parse(B.callText(734, JSON.stringify({
      speed, right, fast: !!a.fast, slow: !!a.slow, elapsed: Math.max(0, num(a.elapsedMs, 0)), limit: num(game.limitMs, 0), answered: num(game.answered, 0), correct: num(game.correct, 0),
      index: game.index, total: game.items.length, score: num(game.score, 0), streak: num(game.streak, 0), best: num(game.bestStreak, 0), finished: !!game.finished,
    })));
    game.graded[game.items[game.index].cardId] = t.grade;
    game.answered = t.answered; game.correct = t.correct; game.index = t.index; game.finished = t.finished;
    if (speed) { game.score = t.score; game.streak = t.streak; game.bestStreak = t.best; }
    return t.grade;
  }
  function applyAnswer(game, answer) {
    if (!game || game.finished) return { ok: false, reason: 'Spiel beendet' };
    const a = answer || {};
    if (game.id === 'match' || game.id === 'memory') return applyPairGame(game, a);
    if (!['quiz', 'cloze', 'truefalse', 'speed'].includes(game.id)) return { ok: false, reason: 'Unbekanntes Spiel' };
    const item = game.items[game.index];
    if (!item) return { ok: false, reason: 'Keine Aufgabe' };
    const correct = game.id === 'cloze' ? (game.accept || answersAcceptor())(a.text, item.answers)
      : game.id === 'truefalse' ? (a.value === true || a.value === 'true') === item.correct
        : num(a.optionIndex, -1) === item.correctIndex;
    const r = { ok: true, correct, grade: turn(game, correct, a), cardId: item.cardId };
    if (game.id === 'quiz') r.correctAnswer = item.options[item.correctIndex];
    if (game.id === 'cloze') r.expected = item.answers.join(' ');
    if (game.id === 'truefalse') r.expectedAnswer = item.correct ? 'wahr' : 'falsch';
    if (game.id === 'speed') { r.score = game.score; r.streak = game.streak; }
    r.done = game.finished;
    return r;
  }
  function applyPairGame(game, a) {
    const sel = game.sel, next = a.tile, isMatch = game.id === 'match';
    if (!next) return { ok: false, reason: 'Keine Kachel' };
    const [stage, done] = f64(735, [sel ? 1 : 0, sel === next ? 1 : 0, sel && sel.side === next.side ? 1 : 0, sel && sel.pair === next.pair ? 1 : 0, game.matched, isMatch ? game.rows.length : game.tiles.length / 2]);
    if (stage === 1) return { ok: false, reason: 'Gleiche Kachel' };
    if (stage === 0 || stage === 2) { game.sel = next; return { ok: true, stage: stage ? 'reselect' : 'first', cardId: next.pair, matched: false }; }
    game.sel = null;
    // Ein Fehlgriff laesst den Lernstand unberuehrt: die Karte ist noch nicht beantwortet.
    if (stage === 4) return { ok: true, stage: 'miss', matched: false, cardId: sel.pair, done: game.finished };
    if (isMatch) {
      const row = game.rows.find((r) => r.cardId === sel.pair);
      if (row) row.leftDone = row.rightDone = true;
    } else sel.done = next.done = true;
    game.matched++;
    game.graded[sel.pair] = game.graded[sel.pair] || 'good';
    game.answered++;
    game.correct++;
    if (done) game.finished = true;
    return { ok: true, stage: 'pair', matched: true, cardId: sel.pair, done: game.finished };
  }

  /* ---------- Fortschritt / Ergebnis ---------- */
  function totalTasks(game) {
    if (!game) return 0;
    if (game.id === 'match') return (game.rows || []).length;
    if (game.id === 'memory') return (game.tiles || []).length / 2;
    return (game.items || []).length;
  }
  function gameProgress(game, now) {
    if (!game) return 0;
    const done = game.id === 'match' || game.id === 'memory' ? game.matched : game.index || 0;
    const timed = game.id === 'speed';
    return f64(736, [done, totalTasks(game), timed ? num(now, game.startedAt) - game.startedAt : 0, timed ? Math.max(1, num(game.limitMs, SPEED_MS)) : 0])[0];
  }
  function gameResult(game, pendingIds) {
    const g = game || {}, grades = g.graded || {}, byGrade = { again: 0, hard: 0, good: 0, easy: 0 }, answered = num(g.answered, 0);
    for (const id of Object.keys(grades)) if (byGrade[grades[id]] != null) byGrade[grades[id]]++;
    return {
      game: txt(g.id), name: txt(g.name), tasks: totalTasks(g), answered, correct: num(g.correct, 0),
      accuracy: answered ? Math.round((g.correct / answered) * 100) : 0, score: num(g.score, 0), bestStreak: num(g.bestStreak, 0),
      byGrade, grades, untouched: (pendingIds || []).length,
    };
  }

  const api = {
    MIN_DECK, MAX_OPTIONS, SPEED_MS, CLOZE_MAX_HOLES, GAMES, gameSpec, playable, plain, shuffle, pickPool, buildDistractors, buildQuiz, makeCloze,
    makeStatement, normalizeAnswer, answersAcceptor, createGame, applyAnswer, gradeForCorrectness, gameProgress, totalTasks, gameResult,
  };
  if (node) module.exports = api;
  if (typeof window !== 'undefined') window.FederwerkFlashGames = api;
})();
