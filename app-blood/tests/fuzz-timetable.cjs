const T = require('./fuzz-lib.cjs'), { r, pick, str, num, junk, maybe, check, report, clock } = T;
const [A, B] = T.load('timetable.js');
const both = (name, ...args) => check(name, A[name], B[name], ...args);
const p2 = (n) => String(n).padStart(2, '0');
const date = () => pick([() => p2(19 + r(3)) + p2(r(100)) + '-' + p2(r(14)) + '-' + p2(r(33)), () => pick(['0000-01-01', '9999-12-31', '2024-02-29', '2023-02-29', '2024-2-9', '2024-01-01\n', '٢٠٢٤-01-01']), () => '2025-12-' + p2(28 + r(4))])();
const clockText = () => pick([() => r(26) + ':' + p2(r(62)), () => p2(r(24)) + ':' + p2(r(60)), () => ' 7:45\u00a0', () => pick(['7:5', ':30', '123:00', '12:000', '1a:00'])])();
const lesson = () => (r(20) ? { uid: r(20), date: pick(['2025-12-29', '2025-12-29', '2025-12-30', undefined]), start: maybe(clockText), end: maybe(clockText), ...(r(2) ? { startMinute: maybe(() => r(1440)), endMinute: maybe(() => r(1440)) } : {}), cancelled: !r(5), irregular: !r(4), subject: maybe(() => str(3)), rooms: maybe(() => str(2)), teachers: maybe(() => str(2)), classes: junk(), studentGroup: maybe(() => str(2)), note: maybe(() => str(4)) } : pick([null, undefined]));
const plan = () => ({ timeZone: pick([undefined, 'Europe/Berlin', 'America/New_York', 'quatsch']), lessons: r(20) ? Array.from({ length: r(9) }, lesson) : junk(), from: pick(['2025-12-29', '2025-12-30', undefined]), serverDate: '2025-12-29', fetchedAt: pick([undefined, 1767000000000]) });
for (let i = 0; i < 12000; i++) {
  both('formatRemaining', maybe(() => r(9e7))); both('isValidDate', maybe(date)); both('shiftDate', maybe(date), maybe(() => r(800) - 400)); both('formatDateLabel', maybe(date));
  both('lessonMeta', lesson()); both('lessonDuration', lesson()); both('lessonTime', lesson()); both('computeState', plan(), 1766962800000 + r(864e5));
}
/* Dieselbe Oberflaeche mit nachgebautem DOM: beide Fassungen muessen dasselbe HTML erzeugen. */
async function page(file, data, config, view, now) {
  const nodes = new Map(), node = (id) => nodes.get(id) || nodes.set(id, { id, style: {}, classList: { add() {}, remove() {}, toggle() {}, contains: () => true }, querySelectorAll: () => [], hidden: false, textContent: '', innerHTML: '', value: '' }).get(id);
  T.define('document', { hidden: false, readyState: 'complete', getElementById: node, querySelector: node, querySelectorAll: () => [], addEventListener() {} });
  T.define('window', { FederwerkApi: { timetableConfig: async () => config, timetableCurrent: async () => structuredClone(data) } });
  T.define('setInterval', () => 1); T.define('clearInterval', () => {});
  delete require.cache[require.resolve(file)];
  const api = require(file); clock.now = now;
  try { for (let i = 0; i < 6; i++) await null; api.open(); for (let i = 0; i < 12; i++) await null; api.setGongView(view); api.refresh(true); for (let i = 0; i < 12; i++) await null; } catch (e) { return e.name; }
  return [...nodes.values()].map((n) => [n.id, n.textContent, n.innerHTML, n.hidden, n.style.width]);
}
(async () => {
  const files = [require('path').join(T.repo, 'timetable.js'), require.resolve('../host/timetable.js')]; let cardsSeen = 0;
  for (let i = 0; i < 2500; i++) {
    const data = plan(); if (Array.isArray(data.lessons)) data.lessons = data.lessons.filter(Boolean);
    const args = [data, { configured: true, enabled: true, lessonTimer: !!r(2), gongEnabled: true }, pick(['tag', 'woche', 'ausfall', 'jetzt', 'klausur']), 1766962800000 + r(864e5)];
    const x = await page(files[0], ...args), y = await page(files[1], ...args);
    if (JSON.stringify(x).includes('timetable-lesson-main')) cardsSeen++;
    report('Oberflaeche', args, x, y);
  }
  console.log('Oberflaeche: 2500 Aufbauten, davon ' + cardsSeen + ' mit Stundenkarten');
  delete globalThis.document;
  const week = { lessons: Array.from({ length: 60 }, (_, i) => ({ uid: i, date: i % 5 ? '2025-12-30' : '2025-12-29', start: p2(7 + i % 10) + ':45', end: p2(8 + i % 10) + ':30', subject: 'Mathe', rooms: 'A' + i })) };
  T.time('computeState (jede Sekunde), 60 Stunden', () => A.computeState(week, 1767000000000), () => B.computeState(week, 1767000000000), 1000);
  T.done();
})();
