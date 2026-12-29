/* Huelle um Blood (src/learn_ui.blood): Oberflaeche der Lernmissionen.
 *
 * Inhalte und Rechnung kommen aus learn.js (window.FederLearnLogic). Hier bleiben Zufall,
 * Speichern und Netz. */
(function () {
  'use strict';
  const L = window.FederLearnLogic, KEY = 'federwerkLearnStats';
  const storage = () => window.FederwerkScope?.storage || window.localStorage;
  let stats = L.createStats();
  try { stats = { ...stats, ...JSON.parse(storage().getItem(KEY) || '{}') }; } catch { /* Vorgabe */ }

  const shown = () => { const p = L.levelProgress(stats.xp || 0); return { stats: { xp: stats.xp, level: String(p.level), title: p.title, streak: stats.streak } }; };
  const topicOf = (id) => L.SUBJECTS.flatMap((s) => s.topics || []).find((t) => t.id === id);
  const shuffled = (n) => { const a = Array.from({ length: n }, (_, i) => i); for (let i = n - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

  const jobs = {
    'learn-resources': ({ id }) => ({ resources: L.resourcesFor(id) }),
    'learn-mission'({ id }) {
      const topic = topicOf(id);
      if (!topic) return { steps: [] };
      const { title, steps } = L.buildMission(topic);
      // Die Reihenfolge einer Zuordnung steht von Anfang an fest.
      return { title, steps: steps.map((s) => (s.type === 'match' ? { ...s, lefts: shuffled(s.question.pairs.length), rights: shuffled(s.question.pairs.length) } : s)) };
    },
    'learn-finish'(result) {
      stats = L.completeMission(stats, result);
      try { storage().setItem(KEY, JSON.stringify(stats)); } catch { /* voll oder gesperrt */ }
      try { window.FederwerkApi?.saveLearnProgress?.(stats).catch(() => { /* offline ok */ }); } catch { /* optional */ }
      return shown();
    },
  };
  let ui = null;
  const send = (msg, data) => {
    // Erst beim ersten Gebrauch: das Skript steht vor den Elementen seines Fensters nicht im Weg.
    ui ||= FederDom.attach(document, 'learn', { ...shown(), subjects: L.SUBJECTS.map(({ topics, ...s }) => ({ ...s, topics: (topics || []).map(({ id, title, subtitle }) => ({ id, title, subtitle })) })) }, jobs);
    void ui.send(msg, data);
  };
  window.federwerkLearnOpen = () => send('open');
  window.federwerkLearnClose = () => send('close');
  window.federwerkLearnBack = () => send('back');
  window.federwerkLearnNext = () => send('next');
  window.federwerkLearnStartMission = () => send('start');
  window.federwerkLearnPickSubject = (id) => send('subject', { id });
  window.federwerkLearnPickTopic = (id) => send('topic', { id });
  window.federwerkLearnPick = (el) => send('pick', { index: Number(el.dataset.oi) });
  window.federwerkLearnMatchTap = (el, side) => send('tap', { index: Number(el.getAttribute('data-pair')), side });
})();
