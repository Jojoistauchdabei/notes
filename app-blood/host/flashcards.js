/* Federwerk – Karteikarten (Dokumenttyp) + intelligentes Lernsystem (SM-2/Anki-Hybrid).
 *
 * Datenmodell (abwärtskompatibel, federwerk-1):
 * - book.kind: 'notebook' (Default, Feld fehlt = Notizbuch) | 'flashcards' (Deck).
 * - Decks behalten `pages[]` (min. 1, Notiz-/Skizzen-Seiten, GoodNotes-kompatibel)
 *   und tragen zusätzlich `cards[]` + optional `deckOptions{}`.
  * - card: { id, front, back, frontImg, backImg, createdAt, updatedAt,
  *           ease, interval, reps, lapses, due, lastReview,
  *           suspended, totalReviews, correctReviews }
  * - book.reviewLog: [{t, g, id}] – Verlauf der Bewertungen (t = ms-Epoch,
  *   g = again|hard|good|easy, id = Karten-ID), auf REVIEW_LOG_MAX (1000)
  *   Einträge gedeckelt. Basis für Aktivität, Streak und Tages-Trefferquote.
  *   Fehlt bei Alt-Decks (wird geheilt), Auswertungen dann ggf. sparsamer.
 *   - front/back: Plain-Text (Rich-Text light: HTML erlaubt, wird beim Suchen gestrippt).
 *   - frontImg/backImg: optionales Bild als dataURL oder App-interne `blob:`-Ref
 *     (gleicher Blob-Store wie Seitenbilder; Export löst zu dataURL auf).
 *   - ease: SM-2-Ease-Faktor (Start 2.5, clamp 1.3..2.8).
 *   - interval: Intervall in Tagen (0 = Relearning/intraday, fällig in ~10 Min).
 *   - reps: aufeinanderfolgende korrekte Wiederholungen (SM-2 repetition number).
 *   - lapses: Anzahl "Nochmal"-Fehler. due/lastReview: ms seit Epoch.
 *
 * Lernalgorithmus (SM-2 nach SuperMemo, mit Anki-Buttons):
 * - Buttons: 'again' (q=0, Nochmal) | 'hard' (q=3, Hart) |
 *            'good' (q=4, Gut) | 'easy' (q=5, Leicht).
 * - Ease-Update nur bei q>=3 (SM-2-Formel), geclampt.
 * - Intervalle: Neu (reps==0): again->10min, hard/good->1 Tag, easy->4 Tage.
 *   Wiederholung: again->Reset (10min), hard->prev*1.2,
 *   good->SM-2 (reps==1 -> 6 Tage, sonst prev*ease), easy->prev*ease*1.3
 *   (reps==1 -> 8 Tage).
 * - due = grade-Zeitpunkt + Intervall (again = +10 Minuten, sonst +Tage).
 *
 * - Rein DOM-frei (kein Zugriff auf Browser-APIs außer gegardetem Export):
 *   per <script> (global FederwerkFlashcards) + require() in Node-Tests.
 * - Alle Funktionen werfen nie bei kaputten Eingaben (tolerant: Defaults),
 *   Zeitstempel via Date.now(), per Param `now` überschreibbar (testbar).
 */
(function () {
  'use strict';

  // Rechnen und Entscheiden: Blood, siehe src/cards.blood und src/csv.blood.
  var P = typeof module !== 'undefined' && module.exports ? require('./pack.js') : globalThis.FederPack;

  var EASE_START = 2.5;

  // SM-2-Qualität pro Button (Anki-Mapping).
  var GRADE_Q = { again: 0, hard: 3, good: 4, easy: 5 };
  // Reife-Schwelle wie in Anki: Intervalle >= 21 Tage gelten als gefestigt.
  var MATURE_DAYS = 21;
  // Max. Einträge im Bewertungs-Verlauf (Speicherdeckel pro Deck).
  var REVIEW_LOG_MAX = 1000;
  // Ab so vielen "Nochmal"-Fehlern gilt eine Karte als schwierig (Leech).
  var LEECH_LAPSES = 3;

  function uid() {
    try {
      if (typeof crypto !== 'undefined' && crypto.randomUUID) {
        return 'c' + crypto.randomUUID().replace(/-/g, '').slice(0, 12);
      }
    } catch (e) { /* Fallback unten */ }
    return 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  }

  function num(v, fb) {
    var n = Number(v);
    return (isFinite(n) ? n : fb);
  }

  function isDeck(book) {
    return !!(book && (book.kind === 'flashcards' || book.kind === 'deck'));
  }

  function normalizeGrade(g) {
    if (g === 'again' || g === 'hard' || g === 'good' || g === 'easy') return g;
    return null;
  }

  /* ---------- Karten anlegen / heilen ---------- */

  function timeOr(now) { return (typeof now === 'number' && isFinite(now)) ? now : Date.now(); }

  function newCard(front, back, now) {
    var t = timeOr(now);
    return {
      id: uid(),
      front: String(front == null ? '' : front),
      back: String(back == null ? '' : back),
      frontImg: null,
      backImg: null,
      createdAt: t,
      updatedAt: t,
      ease: EASE_START,
      interval: 0,
      reps: 0,
      lapses: 0,
      due: t,
      lastReview: null,
      suspended: false,
      totalReviews: 0,
      correctReviews: 0,
    };
  }

  function numbersOf(c) {
    return [Number(c.createdAt), Number(c.updatedAt), Number(c.ease), Number(c.interval), Number(c.reps), Number(c.lapses),
      Number(c.due), c.lastReview == null ? 0 : Number(c.lastReview), Number(c.totalReviews), Number(c.correctReviews)];
  }
  // Schreibt die geheilten Zahlen `r` ab `o` zurueck. Die Reihenfolge der Zuweisungen
  // bestimmt die Reihenfolge neuer Schluessel und damit den Sync-Hash.
  function applyHealed(card, r, o, t) {
    if (typeof card.id !== 'string' || !card.id) card.id = uid();
    if (typeof card.front !== 'string') card.front = String(card.front == null ? '' : card.front);
    if (typeof card.back !== 'string') card.back = String(card.back == null ? '' : card.back);
    if (typeof card.frontImg !== 'string' || !card.frontImg) card.frontImg = null;
    if (typeof card.backImg !== 'string' || !card.backImg) card.backImg = null;
    if (r[o] & 1) card.createdAt = t;
    if (r[o] & 2) card.updatedAt = t;
    card.ease = r[o + 1];
    card.interval = r[o + 2];
    card.reps = r[o + 3];
    card.lapses = r[o + 4];
    if (r[o] & 4) card.due = t;
    if (r[o] & 8) card.lastReview = null;
    card.suspended = !!card.suspended;
    card.totalReviews = r[o + 5];
    card.correctReviews = r[o + 6];
    return card;
  }

  // Heilt eine Karte in place (tolerant, gibt card zurück). Fremde Keys bleiben.
  function normalizeCard(card, now) {
    var t = timeOr(now);
    if (!card || typeof card !== 'object') return newCard('', '', t);
    return applyHealed(card, P.nums(410, numbersOf(card)), 0, t);
  }

  function ensureDeck(book, now) {
    if (!book || typeof book !== 'object') return null;
    if (book.kind !== 'flashcards') book.kind = 'flashcards';
    if (!Array.isArray(book.cards)) book.cards = [];
    if (!Array.isArray(book.pages) || !book.pages.length) {
      book.pages = [{ id: uid(), strokes: [], texts: [], images: [], bg: null }];
    }
    if (!book.deckOptions || typeof book.deckOptions !== 'object') {
      book.deckOptions = { newPerDay: 20, maxReviewsPerDay: 100 };
    } else {
      var limits = P.nums(426, [Number(book.deckOptions.newPerDay), Number(book.deckOptions.maxReviewsPerDay)]);
      book.deckOptions.newPerDay = limits[0];
      book.deckOptions.maxReviewsPerDay = limits[1];
    }
    var t = timeOr(now);
    // Alle Karten in einem Aufruf; was sich nicht lesen laesst, wird eine leere Karte.
    var list = book.cards, input = [], from = [];
    for (var i = 0; i < list.length; i++) {
      from[i] = -1;
      if (!list[i] || typeof list[i] !== 'object') continue;
      try { var row = numbersOf(list[i]); from[i] = input.length / 10 * 7; for (var k = 0; k < 10; k++) input.push(row[k]); }
      catch (e) { from[i] = -1; }
    }
    var healed = P.nums(410, input);
    for (i = 0; i < list.length; i++) {
      try { list[i] = from[i] < 0 ? newCard('', '', t) : applyHealed(list[i], healed, from[i], t); }
      catch (e) { list[i] = newCard('', '', t); }
    }
    book.reviewLog = normalizeReviewLog(book.reviewLog);
    return book;
  }

  // Heilt den Bewertungs-Verlauf (tolerant, gibt Array zurück, gedeckelt).
  function normalizeReviewLog(log) {
    if (!Array.isArray(log)) return [];
    var input = [];
    for (var i = 0; i < log.length; i++) {
      var e = log[i], ok = !!e && typeof e === 'object';
      input.push(ok ? Number(e.t) : NaN, ok && normalizeGrade(e.g) ? 1 : 0);
    }
    var keep = P.nums(425, input), out = [];
    for (var j = 0; j < keep.length; j += 2) {
      e = log[keep[j]];
      out.push({ t: keep[j + 1], g: e.g, id: typeof e.id === 'string' ? e.id : '' });
    }
    return out;
  }

  /* ---------- SM-2-Kern ---------- */

  function easeAfter(ease, q) { return P.num(413, Number(ease), Number(q)); }

  // Vorschau der nächsten Fälligkeiten pro Button (für UI-Labels "1d", "6d").
  function previewIntervals(card, now) {
    var c = normalizeCard(Object.assign({}, card || {}), now);
    var r = P.nums(412, [c.ease, c.interval, c.reps]);
    return { again: 0, hard: r[0], good: r[1], easy: r[2] };
  }

  function formatInterval(days) { return days ? P.withText(414, [Number(days)], String(days)) : '<10m'; }

  // Fälligkeit als lesbarer Text relativ zu `now`: "heute", "morgen",
  // "in N Tagen", "überfällig seit N Tagen" oder Datum (de-DE, kurz).
  function formatDue(due, now) {
    var t = timeOr(now);
    var d = Number(due);
    var label = P.text(415, d, dayKey(d) || 0, dayKey(t) || 0);
    if (label) return label;
    return 'fällig ' + new Date(d).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: '2-digit' });
  }

  // Bewertet eine Karte, mutiert sie (in place) + gibt sie zurück.
  // Unbekanntes grade -> null (keine Mutation).
  function gradeCard(card, grade, now) {
    var g = normalizeGrade(grade);
    if (!g || !card || typeof card !== 'object') return null;
    var t = timeOr(now);
    normalizeCard(card, t);
    var r = P.nums(411, [GRADE_Q[g], t, card.ease, card.interval, card.reps, card.lapses, card.totalReviews, card.correctReviews]);
    card.ease = r[0];
    card.interval = r[1];
    card.reps = r[2];
    card.lapses = r[3];
    card.totalReviews = r[4];
    card.correctReviews = r[5];
    card.due = r[6];
    card.lastReview = t;
    card.updatedAt = t;
    return card;
  }

  /* ---------- Queue + Statistik (intelligentes Lernen) ---------- */

  function isDue(card, now) {
    if (!card || card.suspended) return false;
    var t = timeOr(now);
    return num(card.due, 0) <= t;
  }

  // kind: 0 faellige, 1 neue, 2 ganze Lerneinheit.
  function queueOf(book, kind, t, fresh, reviews) {
    if (!book || !Array.isArray(book.cards)) return [];
    var cards = book.cards, idOf = P.intern(), input = [kind, t, fresh, reviews];
    for (var i = 0; i < cards.length; i++) {
      var c = cards[i];
      if (!c || c.suspended) input.push(0, 0, 0, 0, 0);
      else input.push(1, c.lastReview ? 1 : 0, Number(c.due), Number(c.createdAt), kind === 2 ? idOf(c) : 0);
    }
    return Array.from(P.nums(416, input), function (k) { return cards[k]; });
  }
  function dueCards(book, now) { return queueOf(book, 0, timeOr(now), 0, 0); }

  function newCards(book) { return queueOf(book, 1, 0, 0, 0); }

  // Baut eine Lerneinheit: erst Fällige (älteste zuerst), dann Neue bis newPerDay.
  // Respektiert deckOptions (newPerDay/maxReviewsPerDay), Default 20/100.
  function buildSession(book, opts) {
    var o = opts || {}, d = (book && book.deckOptions) || {};
    var limit = function (v, fallback) { return Number(num(v, fallback)); };
    return queueOf(book, 2, timeOr(o.now), limit(o.newPerDay, d.newPerDay), limit(o.maxReviewsPerDay, d.maxReviewsPerDay));
  }

  function deckStats(book, now) {
    var t = timeOr(now);
    var s = { total: 0, active: 0, suspended: 0, fresh: 0, due: 0, learned: 0, retention: null, totalReviews: 0,
      maturity: { new: 0, learning: 0, young: 0, mature: 0 }, leeches: 0, streak: 0, todayReviews: 0, todayAccuracy: null, weekReviews: 0 };
    if (!book || !Array.isArray(book.cards)) return s;
    s.total = book.cards.length;
    var today = dayKey(t);
    var input = [t, today == null ? NaN : today, s.total];
    for (var i = 0; i < s.total; i++) {
      var c = book.cards[i];
      if (!c || c.suspended) input.push(c ? 2 : 0, 0, 0, 0, 0, 0, 0, 0, 0);
      else input.push(1, c.lastReview ? 1 : 0, Number(c.due), Number(c.totalReviews), Number(c.correctReviews),
        Number(c.lapses), Number(c.ease), Number(c.interval), Number(c.reps));
    }
    var r = P.nums(418, input.concat(logDays(normalizeReviewLog(book.reviewLog))));
    var orNull = function (x) { return x < 0 ? null : x; };
    s.active = r[0]; s.suspended = r[1]; s.fresh = r[2]; s.due = r[3]; s.learned = r[4];
    s.retention = orNull(r[5]); s.totalReviews = r[6];
    s.maturity = { new: r[7], learning: r[8], young: r[9], mature: r[10] };
    s.leeches = r[11]; s.streak = r[12]; s.todayReviews = r[13]; s.todayAccuracy = orNull(r[14]); s.weekReviews = r[15];
    return s;
  }

  /* ---------- Auswertungen: Reife, Verlauf, Streak ---------- */

  // Diese drei laufen je Karte und in Sortiervergleichen: ein Aufruf nach Blood kostet
  // das Vielfache der Rechnung, darum bleiben sie hier (Messwerte im Portierungsbericht).
  // Lernstand einer Karte (Anki-Logik): new = ungesehen, learning = erste
  // Wiederholungen, young = Intervall < 21 Tage, mature = gefestigt (>= 21).
  function maturity(card) {
    if (!card || card.suspended) return card && card.suspended ? 'suspended' : 'new';
    if (!card.lastReview) return 'new';
    var reps = Math.max(0, Math.round(num(card.reps, 0)));
    var iv = Math.max(0, Math.round(num(card.interval, 0)));
    if (reps <= 1 || iv < 1) return 'learning';
    if (iv < MATURE_DAYS) return 'young';
    return 'mature';
  }

  function maturityLabel(m) {
    if (m === 'new') return 'Neu';
    if (m === 'learning') return 'Lernend';
    if (m === 'young') return 'Jung';
    if (m === 'mature') return 'Reif';
    if (m === 'suspended') return 'Pausiert';
    return String(m || '');
  }

  // Beherrschung 0..100 (für Sortierung/Fortschrittsbalken): wächst mit dem
  // Intervall (30+ Tage = 100). Neu = 0, gelernt mind. 5.
  function masteryScore(card) {
    if (!card || !card.lastReview) return 0;
    var iv = Math.max(0, Math.round(num(card.interval, 0)));
    return Math.min(100, Math.max(5, Math.round(iv / 30 * 100)));
  }

  // Trefferquote einer Karte in % (1 Nachkomma) oder null ohne Daten.
  function accuracyOf(card) {
    if (!card) return null;
    var total = Math.max(0, Math.round(num(card.totalReviews, 0)));
    if (total <= 0) return null;
    var correct = Math.max(0, Math.round(num(card.correctReviews, 0)));
    return Math.round((Math.min(correct, total) / total) * 1000) / 10;
  }

  // Schwierige Karten (Leeches): viele Nochmal-Fehler oder Ease am Minimum.
  // Sortiert: meiste lapses zuerst. minLapses Default LEECH_LAPSES.
  function leeches(book, minLapses) {
    if (!book || !Array.isArray(book.cards)) return [];
    var input = [num(minLapses, LEECH_LAPSES)];
    book.cards.forEach(function (c) {
      if (!c || c.suspended) input.push(0, 0, 0);
      else input.push(1, Number(c.lapses), Number(c.ease));
    });
    return Array.from(P.nums(421, input), function (k) { return book.cards[k]; });
  }

  // Hängt eine Bewertung an den Verlauf (mutiert book.reviewLog, gedeckelt).
  // Gibt true zurück, false bei ungültiger Bewertung (keine Mutation).
  function logReview(book, cardId, grade, now) {
    var g = normalizeGrade(grade);
    if (!book || !g) return false;
    var t = timeOr(now);
    if (!Array.isArray(book.reviewLog)) book.reviewLog = [];
    book.reviewLog.push({ t: Math.round(t), g: g, id: typeof cardId === 'string' ? cardId : '' });
    if (book.reviewLog.length > REVIEW_LOG_MAX) {
      book.reviewLog = book.reviewLog.slice(book.reviewLog.length - REVIEW_LOG_MAX);
    }
    return true;
  }

  // Komfort: Karte bewerten + Verlauf schreiben. Gibt Karte oder null zurück.
  function gradeAndLog(book, cardId, grade, now) {
    if (!book || !Array.isArray(book.cards)) return null;
    var c = null;
    for (var i = 0; i < book.cards.length; i++) {
      if (book.cards[i] && book.cards[i].id === cardId) { c = book.cards[i]; break; }
    }
    if (!c) return null;
    var out = gradeCard(c, grade, now);
    if (out) logReview(book, cardId, grade, now);
    return out;
  }

  // Tages-Schlüssel (Mitternacht lokal) für Aktivitäts-Statistiken.
  function dayKey(t) {
    var d = new Date(Number(t));
    if (!isFinite(d.getTime())) return null;
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  }

  // Bewertungen pro Tag (ältester -> neuster, Default 7, max 30):
  // [{ day, total, correct }]. Akzeptiert Deck oder rohen Verlauf.
  function activityByDay(bookOrLog, days, now) {
    var todayKey = dayKey(timeOr(now));
    if (todayKey == null) return [];
    var r = P.nums(419, [todayKey, Number(days)].concat(logDays(logOf(bookOrLog)))), out = [];
    for (var i = 0; i < r.length; i += 3) out.push({ day: r[i], total: r[i + 1], correct: r[i + 2] });
    return out;
  }
  function logOf(bookOrLog) { return Array.isArray(bookOrLog) ? bookOrLog : normalizeReviewLog(bookOrLog && bookOrLog.reviewLog); }
  // Je Bewertung (Tag, richtig); die Tagesgrenze haengt an der Zeitzone des Geraets.
  function logDays(log) {
    var out = [];
    for (var i = 0; i < log.length; i++) {
      var k = dayKey(log[i] && log[i].t);
      out.push(k == null ? NaN : k, log[i] == null || log[i].g === 'again' ? 0 : 1);
    }
    return out;
  }

  // Lern-Streak: aufeinanderfolgende Tage mit >= 1 Bewertung (heute oder
  // gestern endend – gestern zählt, damit der Streak morgens nicht reißt).
  function currentStreak(bookOrLog, now) {
    var today = dayKey(timeOr(now));
    if (today == null) return 0;
    return P.num.apply(null, [420, today].concat(logDays(logOf(bookOrLog)).filter(function (_, i) { return i % 2 === 0; })));
  }

  /* ---------- Text / Suche / CSV ---------- */

  function stripTags(s) {
    s = String(s == null ? '' : s);
    // Ohne Tag, Entity und mehrfachen Leerraum gibt es nichts zu tun ausser Rand abschneiden.
    return /[<&\t\u00a0]| {2}/.test(s) ? P.toText(422, s) : s.trim();
  }

  function cardText(card) {
    if (!card) return '';
    return (stripTags(card.front) + '\n' + stripTags(card.back)).trim();
  }

  // CSV: "Vorderseite;Rückseite" pro Zeile, Quotes nach RFC 4180 ("..." + ""-Escape).
  // Beim Lesen zählt das Trennzeichen (; Tab ,), das in den meisten Zeilen vorkommt;
  // die übrigen gehören zum Text. Zeilen ohne dieses Zeichen nutzen das nächste.
  function parseCardCsv(text) { return P.json(423, String(text == null ? '' : text)); }

  function cardToCsvRow(card) {
    return csvCell(card && card.front) + ';' + csvCell(card && card.back);
  }

  function csvCell(v) { return P.toText(424, String(v == null ? '' : v)); }

  var api = {
    MATURE_DAYS: MATURE_DAYS,
    LEECH_LAPSES: LEECH_LAPSES,
    isDeck: isDeck,
    newCard: newCard,
    normalizeCard: normalizeCard,
    ensureDeck: ensureDeck,
    easeAfter: easeAfter,
    previewIntervals: previewIntervals,
    formatInterval: formatInterval,
    formatDue: formatDue,
    gradeCard: gradeCard,
    logReview: logReview,
    gradeAndLog: gradeAndLog,
    maturity: maturity,
    maturityLabel: maturityLabel,
    masteryScore: masteryScore,
    accuracyOf: accuracyOf,
    leeches: leeches,
    activityByDay: activityByDay,
    currentStreak: currentStreak,
    isDue: isDue,
    dueCards: dueCards,
    newCards: newCards,
    buildSession: buildSession,
    deckStats: deckStats,
    stripTags: stripTags,
    cardText: cardText,
    parseCardCsv: parseCardCsv,
    cardToCsvRow: cardToCsvRow,
  };

  if (typeof window !== 'undefined') window.FederwerkFlashcards = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
