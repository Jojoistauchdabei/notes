/* Federwerk – Lernen-Missionsmodul (Web-Frontend).
 *
 * "Lernen"-Tab: Fach-Auswahl → Thema auswählen (mit vorgeschlagenen Ressourcen) →
 * Mission starten (Duolingo-Style-Quiz) → Fortschritt speichern (Federwerk).
 *
 * - Fach: Physik, Mathe, Chemie, Informatik.
 * - Thema: passende Videos/Webseiten werden vorgeschlagen (mit Thumbnails/Links).
 * - Quiz: Multiple Choice, Zuordnung (Paare matchen), Lückentext.
 * - Gamification: XP, Level, Streak.
 * - Fortschritt: localStorage (Fallback) + window.FederwerkApi (Federwerk-Backend
 *   ueber /api/learn/progress, siehe server/index.js).
 *
 * Das Datenmodell (Subjects/Themen/Fragen/XP/Level/Streak) ist rein und fuer
 * Unit-Tests ohne DOM nutzbar; die Phasen-Rendering-Funktionen halten sich an
 * Id-Strings und helper zum DOM.
 */
(function () {
  'use strict';

  // Rechnen und Entscheiden: Blood, siehe src/learn.blood.
  const P = typeof module !== 'undefined' && module.exports ? require('./pack.js') : globalThis.FederPack;

  var XP_CORRECT = { mc: 10, cloze: 10, match: 5 };
  var BONUS_ALL_STEPS = 20;

  /* ==================== Gamification: XP / Level / Streak ==================== */

  function levelFromXp(xp) { return P.num(460, Number(xp)); }
  function levelTitleFor(level) { return P.text(461, Number(level)); }
  function levelProgress(xp) {
    var r = P.nums(462, [Number(xp)]);
    return { level: r[0], title: levelTitleFor(r[0]), xp: Number(xp) || 0, into: r[1], span: r[2], pct: r[3] };
  }
  function dayKey(d) {
    var dt = d instanceof Date ? d : new Date(d);
    var pad = function (n) { return String(n).padStart(2, '0'); };
    return dt.getFullYear() + '-' + pad(dt.getMonth() + 1) + '-' + pad(dt.getDate());
  }
  function yesterdayKey() { return dayKey(new Date(Date.now() - 24 * 60 * 60 * 1000)); }

  function createStats() {
    return { xp: 0, level: 1, title: 'Anfaenger', streak: 0, lastDay: '', missionsDone: 0, correct: 0, answered: 0 };
  }
  // Zahlen aus Blood: [Serie, XP, Missionen, richtig, beantwortet, Stufe].
  function booked(s, key, r) {
    var last = String(s.lastDay || '');
    var day = last === key ? 0 : last === yesterdayKey() ? 1 : 2;
    return { sameDay: !day, n: P.nums(463, [day, Number(s.streak), Number(s.xp), Number(r.xp), Number(s.missionsDone), 1,
      Number(s.correct), Number(r.correct), Number(s.answered), Number(r.answered)]) };
  }
  function withStreak(s, key, b) {
    if (!b.sameDay) { s.streak = b.n[0]; s.lastDay = key; }
    return s;
  }
  function streakAfter(stats, today) {
    var s = Object.assign({}, stats || createStats()), key = dayKey(today);
    return withStreak(s, key, booked(s, key, {}));
  }
  function completeMission(stats, result) {
    var next = Object.assign({}, stats || createStats()), key = dayKey(new Date());
    var b = booked(next, key, result || {});
    withStreak(next, key, b);
    next.xp = b.n[1];
    next.missionsDone = b.n[2];
    next.correct = b.n[3];
    next.answered = b.n[4];
    next.level = b.n[5];
    next.title = levelTitleFor(next.level);
    return next;
  }

  /* ==================== Content: Faecher, Themen, Fragen ==================== */

  var SUBJECTS = [
    {
      id: 'physik', label: 'Physik', icon: '⚛️', color: '#3b82f6',
      blurb: 'Mechanik · Energie · Elektrizität · Optik',
      topics: [
        {
          id: 'newtonsches-gesetz', subjectId: 'physik', subjectLabel: 'Physik',
          title: 'Newtonsche Gesetze', subtitle: 'Mechanik',
          resources: [
            { type: 'video', title: 'Newtonsche Gesetze – einfach erklärt', url: 'https://www.youtube.com/results?search_query=Newtonsche+Gesetze+Physik', thumb: '', duration: '' },
            { type: 'website', title: 'Wikipedia: Newtonsches Gesetz / Mechanik', url: 'https://de.wikipedia.org/wiki/Newtonsches_Gesetz', thumb: '', duration: '' },
          ],
          questions: {
            mc: [
              { q: 'Welche Einheit beschreibt Kraft?', options: ['Newton (N)', 'Joule (J)', 'Watt (W)', 'Pascal (Pa)'], answer: 'Newton (N)', explain: 'Kraft wird in Newton (N) angegeben, Energie in Joule (J).' },
              { q: 'Das 2. Newtonsche Gesetz lautet …', options: ['F = m · a', 'F = m · Δv', 'a = F · m', 'F = m · g'], answer: 'F = m · a', explain: 'F = m · a: Die Kraft ist die Masse mal der Beschleunigung. Δv = a · Δt.' },
              { q: 'Was gilt laut 1. Newtonschem Gesetz?', options: ['Körper mit großer Masse sind schwerer', 'Ohne äußere Kraft ändert sich die Geschwindigkeit nicht', 'Beschleunigung benötigt Energie', 'Masse erzeugt eine Kraft'], answer: 'Ohne äußere Kraft ändert sich die Geschwindigkeit nicht', explain: 'Inertialmasse: Erst eine äußere Kraft erzeugt eine Änderung der Geschwindigkeit.' },
            ],
            match: [
              { pairs: [ { left: 'Kraft', right: 'F = m · a' }, { left: 'Masse', right: 'Trägheitsmaß' }, { left: 'Geschwindigkeit', right: 'gemessen in m/s' } ] },
            ],
            cloze: [
              { sentence: 'Das 2. Newtonsche Gesetz: Kraft = Masse × ___', options: ['Beschleunigung (a)', 'Geschwindigkeit (v)', 'Energie (E)'], answer: 'Beschleunigung (a)', explain: 'F = m · a – je größer die Masse oder die Beschleunigung, desto größer die Kraft.' },
            ],
          },
        },
        {
          id: 'energie', subjectId: 'physik', subjectLabel: 'Physik',
          title: 'Energie & Erhaltung', subtitle: 'Physiktheorie',
          resources: [
            { type: 'video', title: 'Energieerhaltung – so funktioniert sie', url: 'https://www.youtube.com/results?search_query=Energieerhaltung+Physik', thumb: '', duration: '' },
            { type: 'website', title: 'Wikipedia: Energie', url: 'https://de.wikipedia.org/wiki/Energie', thumb: '', duration: '' },
          ],
          questions: {
            mc: [
              { q: 'Die Einheit der Energie ist …', options: ['Joule (J)', 'Newton (N)', 'Watt (W)', 'Pascal (Pa)'], answer: 'Joule (J)', explain: 'Arbeit und Energie werden in Joule (J) angegeben.' },
              { q: 'Das Arbeits-Energie-Theorem besagt …', options: ['ΔE = W_net', 'E = m · c²', 'F = m · g', 'p = m · v'], answer: 'ΔE = W_net', explain: 'Die zugefasste netto Arbeit entspricht der Änderung der Energie: ΔE = W_net.' },
            ],
            match: [
              { pairs: [ { left: 'Energie', right: 'bleibt erhalten' }, { left: 'Leistung', right: 'P = ΔE / Δt' }, { left: 'Arbeit', right: 'Energieübertragung' } ] },
            ],
            cloze: [
              { sentence: 'Energie wird weder ___ noch vernichtet, sie wandelt sich nur um.', options: ['erschaffen', 'verbraucht', 'umwandelt sich'], answer: 'umwandelt sich', explain: 'Erhaltung der Energie: Die Gesamtenergie bleibt in einem abgeschlossenen System konstant.' },
            ],
          },
        },
      ],
    },
    {
      id: 'mathe', label: 'Mathe', icon: '🔢', color: '#f59e0b',
      blurb: 'Algebra · Analysis · Geometrie · Zahlen',
      topics: [
        {
          id: 'potenzfunktionen', subjectId: 'mathe', subjectLabel: 'Mathe',
          title: 'Potenzfunktionen & Wurzeln', subtitle: 'Algebra',
          resources: [
            { type: 'video', title: 'Potenzfunktionen und Wurzeln', url: 'https://www.youtube.com/results?search_query=Potenzfunktionen+Wurzeln+Mathe', thumb: '', duration: '' },
            { type: 'website', title: 'Wikipedia: Potenz (Mathematik)', url: 'https://de.wikipedia.org/wiki/Potenz_(Mathematik)', thumb: '', duration: '' },
          ],
          questions: {
            mc: [
              { q: 'Die Quadratwurzel aus 144 ist …', options: ['12', '14', '144', '24'], answer: '12', explain: '√144 = 12, denn 12 · 12 = 144.' },
              { q: '(a · b)ⁿ = aⁿ · bⁿ nennt man …', options: ['Potenzgesetz', 'Quadratwurzel', 'Termvorschrift', 'Nullsummenregel'], answer: 'Potenzgesetz', explain: 'Potenzgesetz: (a·b)ⁿ = aⁿ·bⁿ.' },
            ],
            match: [
              { pairs: [ { left: 'Potenz', right: 'xⁿ' }, { left: 'Wurzel', right: '√x' }, { left: 'Potenzgesetz', right: '(ab)ⁿ = aⁿbⁿ' } ] },
            ],
            cloze: [
              { sentence: 'Für x² = 9 gilt: x = ___.', options: ['3', '9', '√9'], answer: '3', explain: 'Quadratwurzel: x² = 9 → x = ±3.' },
            ],
          },
        },
        {
          id: 'ableitung', subjectId: 'mathe', subjectLabel: 'Mathe',
          title: 'Ableitung (Analysis)', subtitle: 'Analysis',
          resources: [
            { type: 'video', title: 'Die Ableitung einfach erklärt', url: 'https://www.youtube.com/results?search_query=Ableitung+Mathe+erklaert', thumb: '', duration: '' },
            { type: 'website', title: 'Wikipedia: Ableitung', url: 'https://de.wikipedia.org/wiki/Ableitung', thumb: '', duration: '' },
          ],
          questions: {
            mc: [
              { q: 'Die Ableitung von f(x) = x² ist …', options: ['2x', 'x² / 2', '2x²', 'x'], answer: '2x', explain: 'f′(x) = lim (x+h)² − x² / h = 2x.' },
              { q: 'Die Ableitung beschreibt …', options: ['die Kurvenänderung (Steigung)', 'die Fläche unter der Kurve', 'die Nullstelle', 'den y-Achsenabschnitt'], answer: 'die Kurvenänderung (Steigung)', explain: 'Die Ableitung ist der Differentialquotient: lokale Steigung der Funktion.' },
            ],
            match: [
              { pairs: [ { left: 'Ableitung', right: 'Differenzenquotient' }, { left: 'Steigung', right: 'Ableitung an x' } ] },
            ],
            cloze: [
              { sentence: 'Die erste Ableitung von f(x) = ___ ergibt die Steigung der Funktion.', options: ['x²', '2x', 'x³'], answer: 'x²', explain: 'f′(x) = 2x ist die Steigung der Parabel.' },
            ],
          },
        },
      ],
    },
    {
      id: 'chemie', label: 'Chemie', icon: '🧪', color: '#10b981',
      blurb: 'Periodensystem · Reaktionen · Trends',
      topics: [
        {
          id: 'periodensystem', subjectId: 'chemie', subjectLabel: 'Chemie',
          title: 'Periodensystem & Elemente', subtitle: 'Elemente',
          resources: [
            { type: 'video', title: 'Das Periodensystem einfach erklärt', url: 'https://www.youtube.com/results?search_query=Periodensystem+Chemie+erklaert', thumb: '', duration: '' },
            { type: 'website', title: 'Wikipedia: Periodensystem', url: 'https://de.wikipedia.org/wiki/Periodensystem', thumb: '', duration: '' },
          ],
          questions: {
            mc: [
              { q: 'Welche Ordnungszahl gehört zu Kohlenstoff (C)?', options: ['6', '12', '16', '8'], answer: '6', explain: 'Ordnungszahl = Anzahl der Protonen im Atomkern.' },
              { q: 'Welches Element hat die Ordnungszahl 79?', options: ['Gold (Au)', 'Silber (Ag)', 'Platin (Pt)', 'Blei (Pb)'], answer: 'Gold (Au)', explain: 'Ordnungszahl 79 = Gold.' },
            ],
            match: [
              { pairs: [ { left: 'Helium', right: 'Ordnungszahl 2' }, { left: 'Wasserstoff', right: 'Ordnungszahl 1' }, { left: 'Kohlenstoff', right: 'Ordnungszahl 6' } ] },
            ],
            cloze: [
              { sentence: 'Die Ordnungszahl eines Elements entspricht der Anzahl der Protonen im ___.', options: ['Atomkern', 'Elektronenhülle'], answer: 'Atomkern', explain: 'Ordnungszahl = Kernladungszahl = Protonenzahl.' },
            ],
          },
        },
        {
          id: 'reaktionen', subjectId: 'chemie', subjectLabel: 'Chemie',
          title: 'Chemische Reaktionen', subtitle: 'Reaktionschemie',
          resources: [
            { type: 'video', title: 'Chemische Reaktionen – Grundlagen', url: 'https://www.youtube.com/results?search_query=Chemische+Reaktionen+Grundlagen', thumb: '', duration: '' },
            { type: 'website', title: 'Wikipedia: Chemische Reaktion', url: 'https://de.wikipedia.org/wiki/Chemische_Reaktion', thumb: '', duration: '' },
          ],
          questions: {
            mc: [
              { q: 'Welches Gesetz gilt in jeder chemischen Reaktion?', options: ['Erhaltung der Masse', 'Erhaltung der Entropie', 'Gleichung der Ströme', 'Gesetz der Äquivalenz'], answer: 'Erhaltung der Masse', explain: 'Die Masse wird weder erzeugt noch vernichtet – sie bleibt erhalten.' },
            ],
            match: [
              { pairs: [ { left: 'Reaktionsgleichung', right: 'Reaktanten + Produkte' }, { left: 'Katalysator', right: 'beschleunigt, bleibt selbst unverändert' } ] },
            ],
            cloze: [
              { sentence: 'Bei einer chemischen Reaktion verändern sich ___ und Produkte.', options: ['Stoffe', 'Nur Energie'], answer: 'Stoffe', explain: 'Stoffe werden in andere umgewandelt; Energie bleibt in Summe erhalten.' },
            ],
          },
        },
      ],
    },
    {
      id: 'informatik', label: 'Informatik', icon: '💻', color: '#8b5cf6',
      blurb: 'Algorithmen · Datenstrukturen · Netzwerke',
      topics: [
        {
          id: 'algorithmus', subjectId: 'informatik', subjectLabel: 'Informatik',
          title: 'Algorithmen & Komplexität', subtitle: 'Algorithmik',
          resources: [
            { type: 'video', title: 'Komplexität (Big O) einfach erklärt', url: 'https://www.youtube.com/results?search_query=Komplexitaet+Big+O+Algorithmus', thumb: '', duration: '' },
            { type: 'website', title: 'Wikipedia: Komplexität', url: 'https://de.wikipedia.org/wiki/Komplexitaet', thumb: '', duration: '' },
          ],
          questions: {
            mc: [
              { q: 'Die Komplexität einer Binärsuche über n Elemente ist …', options: ['O(log n)', 'O(n)', 'O(n²)', 'O(1)'], answer: 'O(log n)', explain: 'Bei Verdopplung der Elemente halbiert sich die Anzahl der Schritte bei Binärsuche.' },
              { q: 'Wie wird eine lineare Suche über n Elemente beschrieben?', options: ['O(n)', 'O(log n)', 'O(1)', 'O(n · log n)'], answer: 'O(n)', explain: 'Lineare Suche: maximal n Prüfungen – einmal durchlaufen.' },
            ],
            match: [
              { pairs: [ { left: 'Binärsuche', right: 'O(log n)' }, { left: 'Lineare Suche', right: 'O(n)' } ] },
            ],
            cloze: [
              { sentence: 'Die effiziente Sortierung großer Datenmengen nutzt oft einen Algorithmus mit Komplexität ___.', options: ['O(n · log n)', 'O(n²)', 'O(1)'], answer: 'O(n · log n)', explain: 'Merge-Sort: lineareithmetische Sortierung O(n log n).' },
            ],
          },
        },
        {
          id: 'datenstrukturen', subjectId: 'informatik', subjectLabel: 'Informatik',
          title: 'Datenstrukturen (Stacks & Queues)', subtitle: 'Datenstrukturen',
          resources: [
            { type: 'video', title: 'Datenstrukturen einfach erklärt', url: 'https://www.youtube.com/results?search_query=Datenstrukturen+Stacks+Queues', thumb: '', duration: '' },
            { type: 'website', title: 'Wikipedia: Datenstruktur', url: 'https://de.wikipedia.org/wiki/Datenstruktur', thumb: '', duration: '' },
          ],
          questions: {
            mc: [
              { q: 'Welches Prinzip beschreibt einen Stack?', options: ['LIFO (Last In, First Out)', 'FIFO (First In, First Out)', 'LRU', 'AVL'], answer: 'LIFO (Last In, First Out)', explain: 'Stack: Das zuletzt hinzugefügte Element wird zuerst wieder entfernt.' },
            ],
            match: [
              { pairs: [ { left: 'Stack', right: 'LIFO' }, { left: 'Queue', right: 'FIFO' } ] },
            ],
            cloze: [
              { sentence: 'In einer ___ werden Elemente am rechten Ende angehängt (Push) und am linken wieder entfernt (Pop).', options: ['Stack', 'Queue', 'Graph'], answer: 'Stack', explain: 'Stack = LIFO.' },
            ],
          },
        },
      ],
    },
  ];

  function allTopics() {
    var out = [];
    SUBJECTS.forEach(function (s) { (s.topics || []).forEach(function (t) { out.push(t); }); });
    return out;
  }
  function subjectFor(subjectId) {
    return SUBJECTS.filter(function (x) { return x.id === subjectId; })[0] || null;
  }
  function topicFor(topicId) {
    return allTopics().filter(function (t) { return t.id === topicId; })[0] || null;
  }
  function resourcesFor(topicId) {
    var t = topicFor(topicId);
    if (!t) return [];
    var out = (t.resources || []).slice();
    out.forEach(function (r) {
      if (r.type === 'website' && !r.thumb) {
        var domain = new URL(r.url).hostname.split('.').slice(1).join('.');
        r.thumb = 'https://www.google.com/s2/favicons?domain=' + encodeURIComponent(domain) + '&sz=128';
      }
    });
    return out;
  }

  /* ==================== Quiz: Mission bauen ==================== */

  function pickSome(arr, n, rnd) {
    var a = arr || [], r = (typeof rnd === 'function') ? rnd : Math.random, input = [a.length, n];
    for (var i = a.length - 1; i > 0; i--) input.push(r());
    return Array.from(P.nums(464, input), function (k) { return a[k]; });
  }
  function shuffleArr(arr, rnd) { return pickSome(arr, (arr || []).length, rnd); }
  function buildMission(topic, rnd) {
    var pick = function (list, n) { return pickSome(list, n, rnd); };
    var steps = [];
    pick(topic.questions && topic.questions.mc, 2).forEach(function (q) { steps.push({ type: 'mc', question: q }); });
    pick(topic.questions && topic.questions.cloze, 2).forEach(function (q) { steps.push({ type: 'cloze', question: q }); });
    pick(topic.questions && topic.questions.match, 1).forEach(function (q) { steps.push({ type: 'match', question: q }); });
    return {
      title: (topic.subjectLabel || '') + ' · ' + topic.title,
      steps: steps,
      score: { xp: 0, correctCount: 0, answered: 0 },
    };
  }
  function stepXp(step, correct) {
    if (!step) return 0;
    if (step.type === 'match') {
      if (correct && step.question && Array.isArray(step.question.pairs)) {
        return (step.question.pairs.length || 0) * XP_CORRECT.match;
      }
      return 0;
    }
    return correct ? (XP_CORRECT[step.type] || 10) : 0;
  }

  var api = {
    SUBJECTS: SUBJECTS,
    resourcesFor: resourcesFor,
    buildMission: buildMission,
    stepXp: stepXp,
    levelFromXp: levelFromXp,
    levelProgress: levelProgress,
    dayKey: dayKey,
    createStats: createStats,
    completeMission: completeMission,
    streakAfter: streakAfter,
  };

  // Oberflaeche: learn-ui.js (src/learn_ui.blood).
  if (typeof window !== 'undefined') window.FederLearnLogic = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
