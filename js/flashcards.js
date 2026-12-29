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

  var EASE_START = 2.5;
  var EASE_MIN = 1.3;
  var EASE_MAX = 2.8;
  var AGAIN_DELAY_MS = 10 * 60 * 1000;
  var DAY_MS = 24 * 60 * 60 * 1000;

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

  function clampEase(e) {
    e = num(e, EASE_START);
    if (e < EASE_MIN) return EASE_MIN;
    if (e > EASE_MAX) return EASE_MAX;
    return Math.round(e * 100) / 100;
  }

  function isDeck(book) {
    return !!(book && (book.kind === 'flashcards' || book.kind === 'deck'));
  }

  function normalizeGrade(g) {
    if (g === 'again' || g === 'hard' || g === 'good' || g === 'easy') return g;
    return null;
  }

  /* ---------- Karten anlegen / heilen ---------- */

  function newCard(front, back, now) {
    var t = (typeof now === 'number' && isFinite(now)) ? now : Date.now();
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

  // Heilt eine Karte in place (tolerant, gibt card zurück). Fremde Keys bleiben.
  function normalizeCard(card, now) {
    var t = (typeof now === 'number' && isFinite(now)) ? now : Date.now();
    if (!card || typeof card !== 'object') return newCard('', '', t);
    if (typeof card.id !== 'string' || !card.id) card.id = uid();
    if (typeof card.front !== 'string') card.front = String(card.front == null ? '' : card.front);
    if (typeof card.back !== 'string') card.back = String(card.back == null ? '' : card.back);
    if (card.frontImg != null && typeof card.frontImg !== 'string') card.frontImg = null;
    if (card.backImg != null && typeof card.backImg !== 'string') card.backImg = null;
    if (!card.frontImg) card.frontImg = null;
    if (!card.backImg) card.backImg = null;
    if (!isFinite(Number(card.createdAt))) card.createdAt = t;
    if (!isFinite(Number(card.updatedAt))) card.updatedAt = t;
    card.ease = clampEase(card.ease);
    card.interval = Math.max(0, Math.round(num(card.interval, 0)));
    card.reps = Math.max(0, Math.round(num(card.reps, 0)));
    card.lapses = Math.max(0, Math.round(num(card.lapses, 0)));
    if (!isFinite(Number(card.due))) card.due = t;
    if (card.lastReview != null && !isFinite(Number(card.lastReview))) card.lastReview = null;
    card.suspended = !!card.suspended;
    card.totalReviews = Math.max(0, Math.round(num(card.totalReviews, 0)));
    card.correctReviews = Math.max(0, Math.round(num(card.correctReviews, 0)));
    if (card.correctReviews > card.totalReviews) card.correctReviews = card.totalReviews;
    return card;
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
      book.deckOptions.newPerDay = Math.max(1, Math.min(500, Math.round(num(book.deckOptions.newPerDay, 20))));
      book.deckOptions.maxReviewsPerDay = Math.max(1, Math.min(2000, Math.round(num(book.deckOptions.maxReviewsPerDay, 100))));
    }
    var t = (typeof now === 'number' && isFinite(now)) ? now : Date.now();
    for (var i = 0; i < book.cards.length; i++) {
      try { book.cards[i] = normalizeCard(book.cards[i], t); }
      catch (e) { book.cards[i] = newCard('', '', t); }
    }
    book.reviewLog = normalizeReviewLog(book.reviewLog);
    return book;
  }

  // Heilt den Bewertungs-Verlauf (tolerant, gibt Array zurück, gedeckelt).
  function normalizeReviewLog(log) {
    if (!Array.isArray(log)) return [];
    var out = [];
    for (var i = 0; i < log.length; i++) {
      var e = log[i];
      if (!e || typeof e !== 'object') continue;
      var t = Number(e.t);
      var g = normalizeGrade(e.g);
      if (!isFinite(t) || !g) continue;
      out.push({ t: Math.round(t), g: g, id: typeof e.id === 'string' ? e.id : '' });
    }
    if (out.length > REVIEW_LOG_MAX) out = out.slice(out.length - REVIEW_LOG_MAX);
    return out;
  }

  /* ---------- SM-2-Kern ---------- */

  function easeAfter(ease, q) {
    // SM-2: EF' = EF + (0.1 - (5-q) * (0.08 + (5-q) * 0.02)); nur q>=3.
    if (q < 3) return clampEase(ease);
    var next = num(ease, EASE_START) + (0.1 - (5 - q) * (0.08 + (5 - q) * 0.02));
    return clampEase(next);
  }

  function intervalAfter(card, grade) {
    var prev = Math.max(0, Math.round(num(card && card.interval, 0)));
    var reps = Math.max(0, Math.round(num(card && card.reps, 0)));
    var ease = clampEase(card && card.ease);
    if (grade === 'again') return 0;
    if (reps <= 0) {
      if (grade === 'easy') return 4;
      return 1; // hard + good starten mit 1 Tag
    }
    if (grade === 'hard') return Math.max(1, Math.round(prev * 1.2));
    if (grade === 'easy') {
      if (reps === 1) return 8; // 6 Tage (gut) * 1.3
      return Math.max(1, Math.round(prev * ease * 1.3));
    }
    // good
    if (reps === 1) return 6;
    return Math.max(1, Math.round(prev * ease));
  }

  // Vorschau der nächsten Fälligkeiten pro Button (für UI-Labels "1d", "6d").
  function previewIntervals(card, now) {
    var c = normalizeCard(Object.assign({}, card || {}), now);
    return {
      again: 0,
      hard: intervalAfter(c, 'hard'),
      good: intervalAfter(c, 'good'),
      easy: intervalAfter(c, 'easy'),
    };
  }

  function formatInterval(days) {
    if (!days || days <= 0) return '<10m';
    if (days < 30) return days + 'd';
    if (days < 365) {
      var mo = Math.round(days / 30);
      return mo + 'mo';
    }
    var y = Math.round((days / 365) * 10) / 10;
    return String(y).replace('.', ',') + 'y';
  }

  // Fälligkeit als lesbarer Text relativ zu `now`: "heute", "morgen",
  // "in N Tagen", "überfällig seit N Tagen" oder Datum (de-DE, kurz).
  function formatDue(due, now) {
    var t = (typeof now === 'number' && isFinite(now)) ? now : Date.now();
    var d = Number(due);
    if (!isFinite(d)) return '–';
    var diffDays = Math.floor((dayKey(d) - dayKey(t)) / DAY_MS);
    if (diffDays <= 0) {
      if (diffDays === 0) return 'heute fällig';
      var late = -diffDays;
      return late === 1 ? 'seit 1 Tag überfällig' : 'seit ' + late + ' Tagen überfällig';
    }
    if (diffDays === 1) return 'morgen fällig';
    if (diffDays < 14) return 'in ' + diffDays + ' Tagen fällig';
    return 'fällig ' + new Date(d).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: '2-digit' });
  }

  // Bewertet eine Karte, mutiert sie (in place) + gibt sie zurück.
  // Unbekanntes grade -> null (keine Mutation).
  function gradeCard(card, grade, now) {
    var g = normalizeGrade(grade);
    if (!g || !card || typeof card !== 'object') return null;
    var t = (typeof now === 'number' && isFinite(now)) ? now : Date.now();
    normalizeCard(card, t);
    var q = GRADE_Q[g];
    if (g === 'again') {
      card.reps = 0;
      card.lapses += 1;
      card.interval = 0;
      card.due = t + AGAIN_DELAY_MS;
    } else {
      var nextInterval = intervalAfter(card, g);
      card.ease = easeAfter(card.ease, q);
      card.reps += 1;
      card.interval = nextInterval;
      card.due = t + nextInterval * DAY_MS;
    }
    card.lastReview = t;
    card.updatedAt = t;
    card.totalReviews += 1;
    if (g !== 'again') card.correctReviews += 1;
    return card;
  }

  /* ---------- Queue + Statistik (intelligentes Lernen) ---------- */

  function isDue(card, now) {
    if (!card || card.suspended) return false;
    var t = (typeof now === 'number' && isFinite(now)) ? now : Date.now();
    return num(card.due, 0) <= t;
  }

  function dueCards(book, now) {
    var t = (typeof now === 'number' && isFinite(now)) ? now : Date.now();
    if (!book || !Array.isArray(book.cards)) return [];
    return book.cards
      .filter(function (c) { return c && !c.suspended && num(c.due, 0) <= t; })
      .sort(function (a, b) { return num(a.due, 0) - num(b.due, 0) || num(a.createdAt, 0) - num(b.createdAt, 0); });
  }

  function newCards(book) {
    if (!book || !Array.isArray(book.cards)) return [];
    return book.cards
      .filter(function (c) { return c && !c.suspended && !c.lastReview; })
      .sort(function (a, b) { return num(a.createdAt, 0) - num(b.createdAt, 0); });
  }

  // Baut eine Lerneinheit: erst Fällige (älteste zuerst), dann Neue bis newPerDay.
  // Respektiert deckOptions (newPerDay/maxReviewsPerDay), Default 20/100.
  function buildSession(book, opts) {
    var o = opts || {};
    var t = (typeof o.now === 'number' && isFinite(o.now)) ? o.now : Date.now();
    var newPerDay = Math.max(0, Math.round(num(o.newPerDay, book && book.deckOptions && book.deckOptions.newPerDay, 20)));
    var maxReviews = Math.max(0, Math.round(num(o.maxReviewsPerDay, book && book.deckOptions && book.deckOptions.maxReviewsPerDay, 100)));
    if (!book || !Array.isArray(book.cards)) return [];
    var due = dueCards(book, t);
    // Fällige Wiederholungen zuerst (gecappt), dann neue Karten (fällige zuerst).
    var session = due.filter(function (c) { return c.lastReview; }).slice(0, maxReviews);
    var fresh = due.filter(function (c) { return !c.lastReview; });
    newCards(book).forEach(function (c) { if (fresh.indexOf(c) < 0) fresh.push(c); });
    return session.concat(fresh.slice(0, newPerDay));
  }

  function deckStats(book, now) {
    var t = (typeof now === 'number' && isFinite(now)) ? now : Date.now();
    var s = { total: 0, active: 0, suspended: 0, fresh: 0, due: 0, learned: 0, retention: null, totalReviews: 0,
      maturity: { new: 0, learning: 0, young: 0, mature: 0 }, leeches: 0, streak: 0, todayReviews: 0, todayAccuracy: null, weekReviews: 0 };
    if (!book || !Array.isArray(book.cards)) return s;
    s.total = book.cards.length;
    var correct = 0, total = 0;
    for (var i = 0; i < book.cards.length; i++) {
      var c = book.cards[i];
      if (!c) continue;
      if (c.suspended) { s.suspended++; continue; }
      s.active++;
      if (!c.lastReview) s.fresh++;
      else s.learned++;
      if (num(c.due, 0) <= t) s.due++;
      s.totalReviews += Math.max(0, Math.round(num(c.totalReviews, 0)));
      correct += Math.max(0, Math.round(num(c.correctReviews, 0)));
      total += Math.max(0, Math.round(num(c.totalReviews, 0)));
      s.maturity[maturity(c)]++;
    }
    if (total > 0) s.retention = Math.round((correct / total) * 1000) / 10; // % mit 1 Nachkomma
    s.leeches = leeches(book).length;
    var log = normalizeReviewLog(book.reviewLog);
    s.streak = currentStreak(log, t);
    var act = activityByDay(log, 7, t);
    var today = act.length ? act[act.length - 1] : null;
    if (today) {
      s.todayReviews = today.total;
      s.todayAccuracy = today.total > 0 ? Math.round((today.correct / today.total) * 1000) / 10 : null;
    }
    s.weekReviews = act.reduce(function (n, d) { return n + d.total; }, 0);
    return s;
  }

  /* ---------- Auswertungen: Reife, Verlauf, Streak ---------- */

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
    var ml = Math.max(1, Math.round(num(minLapses, LEECH_LAPSES)));
    return book.cards
      .filter(function (c) {
        if (!c || c.suspended) return false;
        return Math.max(0, Math.round(num(c.lapses, 0))) >= ml ||
          clampEase(c.ease) <= EASE_MIN + 0.05;
      })
      .sort(function (a, b) {
        return (num(b.lapses, 0) - num(a.lapses, 0)) ||
          (num(a.ease, EASE_START) - num(b.ease, EASE_START));
      });
  }

  // Hängt eine Bewertung an den Verlauf (mutiert book.reviewLog, gedeckelt).
  // Gibt true zurück, false bei ungültiger Bewertung (keine Mutation).
  function logReview(book, cardId, grade, now) {
    var g = normalizeGrade(grade);
    if (!book || !g) return false;
    var t = (typeof now === 'number' && isFinite(now)) ? now : Date.now();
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
    var n = Math.max(1, Math.min(30, Math.round(num(days, 7))));
    var t = (typeof now === 'number' && isFinite(now)) ? now : Date.now();
    var log = Array.isArray(bookOrLog) ? bookOrLog : normalizeReviewLog(bookOrLog && bookOrLog.reviewLog);
    var todayKey = dayKey(t);
    if (todayKey == null) return [];
    var out = [];
    for (var d = n - 1; d >= 0; d--) {
      out.push({ day: todayKey - d * DAY_MS, total: 0, correct: 0 });
    }
    var idx = {};
    out.forEach(function (r, i) { idx[r.day] = i; });
    for (var j = 0; j < log.length; j++) {
      var k = dayKey(log[j] && log[j].t);
      if (k == null || !(k in idx)) continue;
      var row = out[idx[k]];
      row.total++;
      if (log[j].g !== 'again') row.correct++;
    }
    return out;
  }

  // Lern-Streak: aufeinanderfolgende Tage mit >= 1 Bewertung (heute oder
  // gestern endend – gestern zählt, damit der Streak morgens nicht reißt).
  function currentStreak(bookOrLog, now) {
    var t = (typeof now === 'number' && isFinite(now)) ? now : Date.now();
    var log = Array.isArray(bookOrLog) ? bookOrLog : normalizeReviewLog(bookOrLog && bookOrLog.reviewLog);
    var days = {};
    for (var i = 0; i < log.length; i++) {
      var k = dayKey(log[i] && log[i].t);
      if (k != null) days[k] = true;
    }
    var cursor = dayKey(t);
    if (cursor == null) return 0;
    if (!days[cursor]) cursor -= DAY_MS; // heute noch nichts -> gestern prüfen
    var streak = 0;
    while (days[cursor]) { streak++; cursor -= DAY_MS; }
    return streak;
  }

  /* ---------- Text / Suche / CSV ---------- */

  function stripTags(s) {
    return String(s == null ? '' : s)
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]*>/g, ' ')
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'").replace(/&#x27;/gi, "'").replace(/&amp;/g, '&')
      .replace(/[ \t\u00a0]+/g, ' ')
      .trim();
  }

  function cardText(card) {
    if (!card) return '';
    return (stripTags(card.front) + '\n' + stripTags(card.back)).trim();
  }

  // CSV: "Vorderseite;Rückseite" pro Zeile, Quotes nach RFC 4180 ("..." + ""-Escape).
  // Beim Lesen zählt das Trennzeichen (; Tab ,), das in den meisten Zeilen vorkommt;
  // die übrigen gehören zum Text. Zeilen ohne dieses Zeichen nutzen das nächste.
  var CSV_SEPARATORS = [';', '\t', ','];

  function parseCardCsv(text) {
    var rows = parseCsvRows(String(text == null ? '' : text));
    var uses = function (row, sep) { return row.some(function (c) { return c.sep === sep; }); };
    var count = function (sep) { return rows.filter(function (r) { return uses(r, sep); }).length; };
    var order = CSV_SEPARATORS.slice().sort(function (a, b) { return count(b) - count(a); });
    return rows.map(function (row) {
      var sep = order.find(function (s) { return uses(row, s); });
      var front = '', back = '', inBack = false;
      row.forEach(function (c) {
        if (!inBack && c.sep && c.sep === sep) inBack = true;
        else if (inBack) back += c.sep;
        else front += c.sep;
        if (inBack) back += c.text; else front += c.text;
      });
      return { front: front.trim(), back: back.trim() };
    }).filter(function (card) { return card.front || card.back; });
  }

  // Zeilen aus Zellen { sep, text }; sep ist das Trennzeichen davor ('' am Anfang).
  function parseCsvRows(text) {
    var cell = { sep: '', text: '' };
    var row = [cell];
    var rows = [row];
    var inQ = false;
    for (var i = 0; i < text.length; i++) {
      var ch = text[i];
      if (inQ) {
        if (ch !== '"') cell.text += ch;
        else if (text[i + 1] === '"') { cell.text += '"'; i++; }
        else inQ = false;
      } else if (ch === '"') inQ = true;
      else if (CSV_SEPARATORS.indexOf(ch) >= 0) row.push(cell = { sep: ch, text: '' });
      else if (ch === '\n') rows.push(row = [cell = { sep: '', text: '' }]);
      else if (ch !== '\r') cell.text += ch;
    }
    return rows;
  }

  function cardToCsvRow(card) {
    return csvCell(card && card.front) + ';' + csvCell(card && card.back);
  }

  function csvCell(v) {
    var s = stripTags(v);
    return /[";,\t\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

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
