/* Federwerk – Lernspiele für Karteikarten (Spiel-Logik, rein DOM-frei).
 *
 * Zweck: dieselben Karten wie im Lernmodus, aber als Spiel. Jedes Spiel
 * bekommt eine Kartenliste, stellt Aufgaben, wertet Antworten aus und
 * übersetzt das Ergebnis in SM-2-Bewertungen – der Lernstand bleibt also
 * einheitlich im Kartenmodell (`ease`, `interval`, `due`, …) und wird an
 * FederwerkFlashcards delegiert. Kein Spiel pflegt eigene Aufgaben-Daten.
 *
 * Enthaltene Spiele (alle nutzen nur die Karten des Decks):
 * - quiz      Multiple Choice: Vorderseite vorgegeben, Antwort wählen
 * - cloze     Lücken: ein Wort der Rückseite wird als ____ versteckt
 * - match     Zuordnung: Vorderseiten den Rückseiten zuordnen (Tippen)
 * - memory    Memory/Domino: verdeckte Paare finden
 * - speed     Schnellfeuer: Zeitlimit, nur ehrliche Treffer zählen
 * - truefalse Wahr/Falsch: Aussage aus Karte erzeugen und bewerten
 *
 * Design-Regeln (bewusst simpel und testbar):
 * - Kein DOM, kein localStorage, kein Netzwerk. Alle Zeiten kommen aus `now`.
 * - Spielzustand ist ein reines Objekt (`createGame`) mit `apply`- und
 *   `serialize`-freier Struktur: der UI-Layer malt nur, er rechnet nicht.
 * - Distraktoren (falsche Antwortoptionen) kommen aus den anderen Karten des
 *   Decks – kein Netzwerk, keine KI. Zu wenige Karten → weniger Optionen.
 * - `random` ist injizierbar (Default `Math.random`), damit Tests deterministisch
 *   sind und der Seed-Wert für „gleiche Runde" reproduzierbar bleibt.
 *
 * Öffentliche API (global `FederwerkFlashGames`, CommonJS für Tests):
 *   GAMES, gameSpec, pickPool, createGame, applyAnswer, gameProgress,
 *   gameResult, gradeForCorrectness, buildDistractors, makeCloze, makeStatement
 */
(function () {
  'use strict';

  var MIN_DECK = 4;      // unter dieser Größe sind MC-/Zuordnungsspiele sinnlos
  var MAX_OPTIONS = 4;   // Antwortoptionen im Multiple Choice
  var SPEED_MS = 60000;  // Zeitlimit Schnellfeuer (60 s)
  var SPEED_STEP_MS = 1000; // Punktabzug pro überzogener Sekunde
  var CLOZE_MAX_HOLES = 2;  // Lücken pro Karte (max.)

  /* Katalog der verfügbaren Spiele. `minCards` blendet zu kleine Decks aus. */
  var GAMES = [
    { id: 'quiz', name: 'Quiz', icon: '🎯', minCards: 2, desc: 'Antwort aus vier Optionen wählen' },
    { id: 'cloze', name: 'Lücken', icon: '🧩', minCards: 1, desc: 'Fehlendes Wort in der Antwort ergänzen' },
    { id: 'truefalse', name: 'Wahr/Falsch', icon: '⚖️', minCards: 1, desc: 'Aussage prüfen' },
    { id: 'match', name: 'Zuordnung', icon: '🔗', minCards: MIN_DECK, desc: 'Vorderseiten den Rückseiten zuordnen' },
    { id: 'memory', name: 'Memory', icon: '🃏', minCards: 2, desc: 'Verdeckte Paare finden' },
    { id: 'speed', name: 'Schnellfeuer', icon: '⚡', minCards: 2, desc: 'So viele Treffer wie möglich in 60 Sekunden' },
  ];

  /* ---------- Kleine Helfer (tolerant, werfen nie) ---------- */

  function num(v, fb) {
    var n = Number(v);
    return isFinite(n) ? n : fb;
  }

  function txt(v) {
    return String(v == null ? '' : v);
  }

  /* FederwerkFlashcards auflösen: im Browser das globale, in Node-Tests das
   * CommonJS-Modul. `typeof`-Guards, damit das Bundle (kein require) nicht
   * abbricht. Ohne Treffer wird lokal gestrippt – die Spiele laufen dann mit
   * gerahmtem Text statt gar nicht. */
  var FC = (function () {
    try {
      if (typeof window !== 'undefined' && window.FederwerkFlashcards) return window.FederwerkFlashcards;
    } catch (e) { /* ignore */ }
    try {
      if (typeof globalThis !== 'undefined' && globalThis.FederwerkFlashcards) return globalThis.FederwerkFlashcards;
    } catch (e) { /* ignore */ }
    try {
      if (typeof require === 'function') return require('./flashcards.js');
    } catch (e) { /* Bundle ohne require */ }
    return null;
  })();

  // Sichtbarer Text einer Karte: HTML (Rich-Text light) wird entfernt.
  function plain(card, side) {
    var raw = card ? (side === 'back' ? card.back : card.front) : '';
    if (FC && typeof FC.stripTags === 'function') {
      try { return txt(FC.stripTags(raw)).trim(); } catch (e) { /* Fallback unten */ }
    }
    return txt(raw).replace(/<[^>]*>/g, '').trim();
  }

  function shuffle(arr, random) {
    var rnd = typeof random === 'function' ? random : Math.random;
    var a = arr.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(rnd() * (i + 1));
      if (j < 0) j = 0;
      if (j > i) j = i;
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  function pick(arr, rnd) {
    if (!arr || !arr.length) return null;
    var n = Math.floor(rnd() * arr.length);
    if (n < 0) n = 0;
    if (n >= arr.length) n = arr.length - 1;
    return arr[n];
  }

  // Karten mit Inhalt auf beiden Seiten – Grundlage aller Spiele.
  function playable(card) {
    return !!(card && plain(card, 'front') && plain(card, 'back'));
  }

  /* ---------- Karten-Auswahl ---------- */

  /* Wählt die Karten für eine Runde.
   * - Ohne `cardIds`: bis `limit` Karten aus dem Deck, bevorzugt fällige und
   *   neue (Reihenfolge wie im Lernmodus), danach shuffling.
   * - Mit `cardIds`: exakt diese Karten (für "diese Auswahl spielen").
   * Entfernt leere Karten und hängt Duplikate ab – jede Karte nur 1x.
   */
  function pickPool(book, opts) {
    var o = opts || {};
    var rnd = typeof o.random === 'function' ? o.random : Math.random;
    var limit = Math.max(1, Math.floor(num(o.limit, 12)));
    var cards = (book && Array.isArray(book.cards)) ? book.cards : [];
    var chosen;
    if (Array.isArray(o.cardIds) && o.cardIds.length) {
      var want = {};
      o.cardIds.forEach(function (id) { want[txt(id)] = true; });
      chosen = cards.filter(function (c) { return playable(c) && want[txt(c.id)]; });
      // Reihenfolge wie angefordert, fehlende Karten übersprungen.
      chosen = o.cardIds.map(function (id) {
        return chosen.find(function (c) { return txt(c.id) === txt(id); });
      }).filter(Boolean);
    } else {
      var due = [], fresh = [], rest = [];
      var t = num(o.now, Date.now());
      for (var i = 0; i < cards.length; i++) {
        var c = cards[i];
        if (!playable(c)) continue;
        var isDue = false;
        try { isDue = !!(FC && FC.isDue && FC.isDue(c, t) && !c.suspended); } catch (e) { /* egal */ }
        if (isDue) due.push(c);
        else if (!c.lastReview) fresh.push(c);
        else rest.push(c);
      }
      // Fällige zuerst, dann neue, dann der Rest – wie eine Lerneinheit.
      chosen = shuffle(due, rnd).concat(shuffle(fresh, rnd), shuffle(rest, rnd));
    }
    return chosen.slice(0, limit);
  }

  /* Falsche Antwortoptionen aus den übrigen Karten. */
  function buildDistractors(correct, pool, count, random) {
    var rnd = typeof random === 'function' ? random : Math.random;
    var want = Math.max(0, Math.floor(num(count, 3)));
    var seen = {};
    seen[txt(correct).toLowerCase()] = true;
    var bag = [];
    (pool || []).forEach(function (c) {
      var v = plain(c, 'back');
      if (!v) return;
      var k = v.toLowerCase();
      if (seen[k]) return;
      seen[k] = true;
      bag.push(v);
    });
    return shuffle(bag, rnd).slice(0, want);
  }

  /* ---------- Aufgaben-Bau ---------- */

  /* Multiple Choice: Optionen = richtige Antwort + Distraktoren, gemischt.
   * `correctIndex` bleibt nach dem Mischen gültig.
   */
  function buildQuiz(card, pool, opts) {
    var o = opts || {};
    var rnd = typeof o.random === 'function' ? o.random : Math.random;
    var correct = plain(card, 'back');
    var options = shuffle([correct].concat(buildDistractors(correct, pool, MAX_OPTIONS - 1, rnd)), rnd);
    return {
      cardId: txt(card.id),
      front: plain(card, 'front'),
      back: correct,
      prompt: plain(card, 'front'),
      options: options,
      correctIndex: options.indexOf(correct),
      hint: 'Wähle die richtige Antwort.',
    };
  }

  /* Lückentext: markiert `hole` Wörter der Rückseite als ____ .
   * Ohne Parameter: ein zufälliges, hinreichend langes Wort.
   */
  function makeCloze(card, hole, random) {
    var rnd = typeof random === 'function' ? random : Math.random;
    var back = plain(card, 'back');
    var words = back.split(/\s+/).filter(Boolean);
    if (!words.length) return null;
    var idx;
    if (Array.isArray(hole) && hole.length) {
      idx = hole.filter(function (i) { return typeof i === 'number' && i >= 0 && i < words.length; });
      idx = idx.slice(0, CLOZE_MAX_HOLES);
    } else if (typeof hole === 'number' && hole >= 0 && hole < words.length) {
      idx = [hole];
    } else {
      // Bevorzugt ein längeres Wort (auffälliger als "der"/"und").
      var cands = [];
      words.forEach(function (w, i) { if (w.replace(/[^A-Za-zÀ-ɏ0-9]/g, '').length >= 4) cands.push(i); });
      if (!cands.length) cands = words.map(function (_, i) { return i; });
      idx = [pick(cands, rnd)];
    }
    if (!idx.length) return null;
    var mark = {};
    idx.forEach(function (i) { mark[i] = true; });
    var parts = words.map(function (w, i) { return mark[i] ? '____' : w; });
    var answers = idx.map(function (i) { return words[i]; });
    return {
      cardId: txt(card.id),
      front: plain(card, 'front'),
      prompt: plain(card, 'front') + '\n' + parts.join(' '),
      text: parts.join(' '),
      answers: answers,
      holes: idx.length,
      hint: 'Fehlende Wörter: ' + answers.length,
    };
  }

  /* Wahre Aussage: erzeugt "front – back" bzw. "back – front".
   * `negate` vertauscht die Seiten (dann ist die Aussage falsch).
   */
  function makeStatement(card, negate, random) {
    var rnd = typeof random === 'function' ? random : Math.random;
    var a = plain(card, 'front');
    var b = plain(card, 'back');
    var flip = negate == null ? (rnd() < 0.5) : !!negate;
    var text = flip ? (b + ' – ' + a) : (a + ' – ' + b);
    return {
      cardId: txt(card.id),
      front: a,
      prompt: text,
      // Bei flip ist die Aussage falsch, sonst wahr.
      correct: !flip,
      back: b,
      hint: 'Stimmt die Zuordnung?',
    };
  }

  /* ---------- Spielzustand ---------- */

  function gameSpec(id) {
    var key = txt(id);
    for (var i = 0; i < GAMES.length; i++) if (GAMES[i].id === key) return GAMES[i];
    return null;
  }

  /* Erzeugt einen spielbaren Zustand für `gameId`.
   * Rückgabe: `{ok:false, reason}` bei zu wenig Karten, sonst `{game, ...}`.
   */
  function createGame(book, gameId, opts) {
    var o = opts || {};
    var rnd = typeof o.random === 'function' ? o.random : Math.random;
    var spec = gameSpec(gameId);
    if (!spec) return { ok: false, reason: 'Unbekanntes Spiel: ' + txt(gameId) };
    var now = num(o.now, Date.now());
    var pool = o.cards && o.cards.length
      ? o.cards.filter(playable)
      : pickPool(book, { random: rnd, limit: o.limit, cardIds: o.cardIds, now: now });
    if (pool.length < spec.minCards) {
      return {
        ok: false,
        reason: spec.minCards > 1
          ? 'Zu wenige Karten – ' + spec.name + ' braucht mindestens ' + spec.minCards + '.'
          : 'Keine Karten mit Text auf beiden Seiten.',
      };
    }

    var game = {
      id: spec.id,
      name: spec.name,
      icon: spec.icon,
      startedAt: now,
      // Gemeinsame Buchführung: jede beantwortete Karte zählt genau einmal.
      graded: {},        // cardId -> grade (letzte Bewertung gewinnt)
      answered: 0,
      correct: 0,
      score: 0,          // Schnellfeuer-Punkte
      finished: false,
    };

    if (spec.id === 'quiz') {
      game.pool = pool.map(function (c) { return c.id; });
      game.items = shuffle(pool, rnd).map(function (c) { return buildQuiz(c, pool, { random: rnd }); });
      game.index = 0;
    } else if (spec.id === 'cloze') {
      game.pool = pool.map(function (c) { return c.id; });
      game.items = shuffle(pool, rnd).map(function (c) { return makeCloze(c, null, rnd); }).filter(Boolean);
      game.index = 0;
      // Toleranz: Anführungszeichen/Satzfall ignorieren, mehrere Varianten akzeptiert.
      game.accept = answersAcceptor();
    } else if (spec.id === 'truefalse') {
      game.pool = pool.map(function (c) { return c.id; });
      game.items = shuffle(pool, rnd).map(function (c) { return makeStatement(c, null, rnd); });
      game.index = 0;
    } else if (spec.id === 'match') {
      // Beide Spalten tragen dieselbe Kachel-Form {pair, side, text} wie
      // Memory, damit applyPairGame für Zuordnung und Memory identisch bleibt.
      var rows = shuffle(pool, rnd).map(function (c) {
        return { cardId: txt(c.id), left: plain(c, 'front'), right: plain(c, 'back'), leftDone: false, rightDone: false };
      });
      game.rows = rows;
      game.lefts = shuffle(rows.map(function (r) { return { pair: r.cardId, side: 'left', text: r.left }; }), rnd);
      game.rights = shuffle(rows.map(function (r) { return { pair: r.cardId, side: 'right', text: r.right }; }), rnd);
      game.sel = null;
      game.matched = 0;
    } else if (spec.id === 'memory') {
      var tiles = [];
      shuffle(pool, rnd).forEach(function (c) {
        var id = txt(c.id);
        tiles.push({ cardId: id, pair: id, face: plain(c, 'front'), side: 'front', up: false, done: false });
        tiles.push({ cardId: id, pair: id, face: plain(c, 'back'), side: 'back', up: false, done: false });
      });
      game.tiles = shuffle(tiles, rnd);
      game.sel = null;
      game.matched = 0;
    } else if (spec.id === 'speed') {
      game.pool = pool.map(function (c) { return c.id; });
      game.items = shuffle(pool, rnd).map(function (c) { return buildQuiz(c, pool, { random: rnd }); });
      game.index = 0;
      game.limitMs = Math.max(5000, Math.floor(num(o.limitMs, SPEED_MS)));
      game.score = 0;
      game.streak = 0;
      game.bestStreak = 0;
    }
    return { ok: true, game: game };
  }

  /* Antwort-Normalisierung: kleingeschrieben, ohne Satzzeichen/Artikel-Anhang. */
  function normalizeAnswer(s) {
    return txt(s)
      .toLowerCase()
      .replace(/[\s ]+/g, ' ')
      .replace(/^[^\p{L}\p{N}]+/u, '')
      .replace(/[^\p{L}\p{N}]+$/u, '')
      .trim();
  }

  /* Akzeptiert jede Variante der Lückenwörter (auch Deklination/Beugung
   * per Präfix: "Gabels" gilt als "Gabel"). */
  function answersAcceptor() {
    return function (given, expected) {
      var g = normalizeAnswer(given);
      var list = Array.isArray(expected) ? expected : [expected];
      for (var i = 0; i < list.length; i++) {
        var e = normalizeAnswer(list[i]);
        if (!e) continue;
        if (g === e) return true;
        // Beugungsanhang: mindestens 3 gemeinsame Präfix-Zeichen.
        if (g.length >= 3 && e.length >= 3) {
          var n = Math.min(3, Math.min(g.length, e.length));
          if (g.slice(0, n) === e.slice(0, n)) return true;
        }
      }
      return false;
    };
  }

  /* ---------- Antwort auswerten ---------- */

  /* Zentral: Spielresultat -> SM-2-Grade.
   * - korrekt            -> 'good' (Sicherheit: schnell/leicht = 'easy')
   * - falsch             -> 'again'
   * - teilweise (Match/Memory-Zug) wird nicht bewertet, sondern addiert
   * `partial` fortschritte, ohne den Lernstand zu verbiegen.
   */
  function gradeForCorrectness(correct, opts) {
    var o = opts || {};
    if (!correct) return 'again';
    if (o.fast) return 'easy';
    if (o.slow) return 'hard';
    return 'good';
  }

  /* Wertet eine Antwort aus, mutiert `game` und liefert ein Ereignis-Objekt.
   * `game` wird NICHT bewertet/gemutiert – das macht der Aufrufer über
   * FederwerkFlashcards.gradeAndLog, damit SM-2 an einer Stelle bleibt.
   */
  function applyAnswer(game, answer) {
    if (!game || game.finished) return { ok: false, reason: 'Spiel beendet' };
    var a = answer || {};

    if (game.id === 'quiz') {
      var item = game.items[game.index];
      if (!item) return { ok: false, reason: 'Keine Aufgabe' };
      var correct = num(a.optionIndex, -1) === item.correctIndex;
      var grade = gradeForCorrectness(correct, { fast: a.fast, slow: a.slow });
      game.graded[item.cardId] = grade;
      game.answered++;
      if (correct) game.correct++;
      game.index++;
      if (game.index >= game.items.length) game.finished = true;
      return {
        ok: true, correct: correct, grade: grade, cardId: item.cardId,
        correctAnswer: item.options[item.correctIndex], done: game.finished,
      };
    }

    if (game.id === 'cloze') {
      var ci = game.items[game.index];
      if (!ci) return { ok: false, reason: 'Keine Aufgabe' };
      var accept = game.accept || answersAcceptor();
      var ok = accept(a.text, ci.answers);
      var cgrade = gradeForCorrectness(ok, { fast: a.fast, slow: a.slow });
      game.graded[ci.cardId] = cgrade;
      game.answered++;
      if (ok) game.correct++;
      game.index++;
      if (game.index >= game.items.length) game.finished = true;
      return {
        ok: true, correct: ok, grade: cgrade, cardId: ci.cardId,
        expected: ci.answers.join(' '), done: game.finished,
      };
    }

    if (game.id === 'truefalse') {
      var ti = game.items[game.index];
      if (!ti) return { ok: false, reason: 'Keine Aufgabe' };
      // `a.value` ist die Nutzerwahl; verglichen wird gegen `ti.correct`.
      var chose = a.value === true || a.value === 'true';
      var tOk = chose === ti.correct;
      var tgrade = gradeForCorrectness(tOk, { fast: a.fast, slow: a.slow });
      game.graded[ti.cardId] = tgrade;
      game.answered++;
      if (tOk) game.correct++;
      game.index++;
      if (game.index >= game.items.length) game.finished = true;
      return {
        ok: true, correct: tOk, grade: tgrade, cardId: ti.cardId,
        expectedAnswer: ti.correct ? 'wahr' : 'falsch', done: game.finished,
      };
    }

    if (game.id === 'match' || game.id === 'memory') {
      return applyPairGame(game, a);
    }

    if (game.id === 'speed') {
      return applySpeed(game, a);
    }

    return { ok: false, reason: 'Unbekanntes Spiel' };
  }

  /* Zuordnung/Memory: zwei Kacheln gewählt -> Treffer oder Fehlgriff.
   * Ein Treffer bewertet die Karte mit 'good' (Zuordnung war korrekt),
   * ein Fehlgriff mit 'again'. Memory zählt nur bestätigte Paare.
   */
  function applyPairGame(game, a) {
    var isMatch = game.id === 'match';
    var sel = game.sel;
    var next = a.tile;
    if (!next) return { ok: false, reason: 'Keine Kachel' };

    if (!sel) {
      game.sel = next;
      return { ok: true, stage: 'first', cardId: next.pair, matched: false };
    }
    if (sel === next) return { ok: false, reason: 'Gleiche Kachel' };

    // Erneut dieselbe Seite getippt: Auswahl wandert mit, statt als Fehlgriff
    // zu zählen – sonst wäre jede Korrektur beim Zuordnen ein Penalty.
    if (sel.side === next.side) {
      game.sel = next;
      return { ok: true, stage: 'reselect', cardId: next.pair, matched: false };
    }

    var hit = sel.pair === next.pair;
    if (hit) {
      // Bei Memory nur die beiden Kacheln zulegen; bei Match die ganze Zeile.
      if (isMatch) {
        var row = (game.rows || []).find(function (r) { return r.cardId === sel.pair; });
        if (row) { row.leftDone = true; row.rightDone = true; }
        game.matched++;
      } else {
        sel.done = true;
        next.done = true;
        game.matched++;
      }
      game.graded[sel.pair] = game.graded[sel.pair] || 'good';
      game.answered++;
      game.correct++;
      game.sel = null;
      if (isMatch && game.matched >= game.rows.length) game.finished = true;
      if (!isMatch && game.matched * 2 >= game.tiles.length) game.finished = true;
      return { ok: true, stage: 'pair', matched: true, cardId: sel.pair, done: game.finished };
    }

    // Fehlgriff: Auswahl wird verworfen, der Lernstand bleibt unberührt – der
    // Spieler hat die Karte ja (noch) nicht beantwortet.
    game.sel = null;
    return { ok: true, stage: 'miss', matched: false, cardId: sel.pair, done: game.finished };
  }

  /* Schnellfeuer: MC mit Zeitlimit, Punkte + Streak, Penalty für Zögern. */
  function applySpeed(game, a) {
    var item = game.items[game.index];
    if (!item) return { ok: false, reason: 'Keine Aufgabe' };
    var correct = num(a.optionIndex, -1) === item.correctIndex;
    var elapsed = Math.max(0, num(a.elapsedMs, 0));
    var grade = gradeForCorrectness(correct, {
      fast: correct && elapsed <= 3000,
      slow: correct && elapsed > game.limitMs * 0.7,
    });
    game.graded[item.cardId] = grade;
    game.answered++;
    if (correct) {
      game.correct++;
      // Basis 10, Malus pro überzogener Sekunde, Bonus ab dem 2. Treffer in
      // Folge. Der Streak wird VOR der Punkteberechnung erhöht, sonst wäre der
      // Bonus immer 0 und die Serie würde sich nicht auszahlen.
      var late = Math.floor(elapsed / 1000);
      var penalty = Math.min(9, late);
      game.streak++;
      if (game.streak > game.bestStreak) game.bestStreak = game.streak;
      game.score += Math.max(1, 10 - penalty) + Math.max(0, game.streak - 1);
    } else {
      game.streak = 0;
    }
    game.index++;
    // Zeitlimit: sobald überschritten, ist das Spiel vorbei (unbewertet bleibt).
    if (game.index >= game.items.length) game.finished = true;
    return {
      ok: true, correct: correct, grade: grade, cardId: item.cardId,
      score: game.score, streak: game.streak, done: game.finished,
    };
  }

  /* ---------- Fortschritt / Ergebnis ---------- */

  /* 0..1 für Fortschrittsbalken. Bei Zeitlimit-Spielen zählt die Zeit mit. */
  function gameProgress(game, now) {
    if (!game) return 0;
    var total = totalTasks(game);
    if (!total) return 0;
    var done = 0;
    if (game.id === 'match') done = game.matched;
    else if (game.id === 'memory') done = game.matched;
    else done = game.index || 0;
    if (game.id === 'speed') {
      var lim = Math.max(1, num(game.limitMs, SPEED_MS));
      var used = Math.max(0, num(now, game.startedAt) - game.startedAt);
      return Math.min(1, Math.max(done / total, used / lim));
    }
    return Math.min(1, Math.max(0, done / total));
  }

  function totalTasks(game) {
    if (!game) return 0;
    if (game.id === 'match') return (game.rows || []).length;
    if (game.id === 'memory') return (game.tiles || []).length / 2;
    return (game.items || []).length;
  }

  /* Abschluss-Zusammenfassung. `pendingIds` sind Karten, die noch nie in
   * dieser Runde bewertet wurden – sie bleiben unangetastet (kein SM-2-Push).
   */
  function gameResult(game, pendingIds) {
    var g = game || {};
    var graded = g.graded || {};
    var ids = Object.keys(graded);
    var byGrade = { again: 0, hard: 0, good: 0, easy: 0 };
    ids.forEach(function (id) { if (byGrade[graded[id]] != null) byGrade[graded[id]]++; });
    var attempts = num(g.answered, 0);
    return {
      game: txt(g.id),
      name: txt(g.name),
      tasks: totalTasks(g),
      answered: attempts,
      correct: num(g.correct, 0),
      accuracy: attempts ? Math.round((g.correct / attempts) * 100) : 0,
      score: num(g.score, 0),
      bestStreak: num(g.bestStreak, 0),
      byGrade: byGrade,
      // Karte -> Grade, direkt an gradeAndLog weiterreichbar.
      grades: graded,
      untouched: (pendingIds || []).length,
    };
  }

  var api = {
    MIN_DECK: MIN_DECK,
    MAX_OPTIONS: MAX_OPTIONS,
    SPEED_MS: SPEED_MS,
    CLOZE_MAX_HOLES: CLOZE_MAX_HOLES,
    GAMES: GAMES,
    gameSpec: gameSpec,
    playable: playable,
    plain: plain,
    shuffle: shuffle,
    pickPool: pickPool,
    buildDistractors: buildDistractors,
    buildQuiz: buildQuiz,
    makeCloze: makeCloze,
    makeStatement: makeStatement,
    normalizeAnswer: normalizeAnswer,
    answersAcceptor: answersAcceptor,
    createGame: createGame,
    applyAnswer: applyAnswer,
    gradeForCorrectness: gradeForCorrectness,
    gameProgress: gameProgress,
    totalTasks: totalTasks,
    gameResult: gameResult,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.FederwerkFlashGames = api;
})();