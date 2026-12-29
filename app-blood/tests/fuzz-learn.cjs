const T = require('./fuzz-lib.cjs'), { r, pick, num, junk, maybe, check } = T;
const [A, B] = T.load('learn.js');
const day = () => pick([() => A.dayKey(Date.now() - r(4) * 864e5), junk])();
const stats = () => pick([undefined, null, { xp: maybe(num), level: 1, title: 'x', streak: maybe(() => r(9)), lastDay: day(), missionsDone: maybe(() => r(9)), correct: maybe(() => r(9)), answered: junk(), fremd: 1 }, {}]);
const topics = A.SUBJECTS.flatMap((s) => s.topics);
const mission = (api) => (t, seed) => { let s = seed, reads = 0; const m = api.buildMission(t, () => { reads++; return (s = (s * 16807) % 2147483647) / 2147483647; }); return [m, reads]; };
for (let i = 0; i < 15000; i++) {
  const qs = (n) => Array.from({ length: r(n) }, (_, k) => ({ q: 'q' + k }));
  check('levelFromXp', A.levelFromXp, B.levelFromXp, maybe(num)); check('levelProgress', A.levelProgress, B.levelProgress, maybe(num));
  check('streakAfter', A.streakAfter, B.streakAfter, stats(), Date.now() - r(3) * 864e5); check('completeMission', A.completeMission, B.completeMission, stats(), pick([undefined, { xp: maybe(num), correct: junk(), answered: junk() }]));
  check('buildMission', mission(A), mission(B), pick([pick(topics), { title: 't', questions: { mc: qs(9), cloze: pick([undefined, qs(5)]), match: qs(4) } }, { title: 'leer' }]), 1 + r(1e6));
  check('stepXp', A.stepXp, B.stepXp, pick([null, { type: 'mc' }, { type: 'match', question: { pairs: qs(5) } }]), !!r(2));
}
T.time('completeMission', () => A.completeMission({ xp: 500 }, { xp: 20 }), () => B.completeMission({ xp: 500 }, { xp: 20 }), 5000);
T.done();
