'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const T = require('../js/timetable.js');
const timetableSource = fs.readFileSync(path.join(__dirname, '..', 'js', 'timetable.js'), 'utf8');

test('browser API root reaches the WebUntis factory',()=>{
  assert.match(timetableSource,/const api = factory\(root\)/);
  assert.match(timetableSource,/function \(root\) \{/);
});

test('formatRemaining begrenzt und formatiert', () => {
  assert.equal(T.formatRemaining(0), '00:00:00');
  assert.equal(T.formatRemaining(-5), '00:00:00');
  assert.equal(T.formatRemaining(45 * 1000), '00:00:45');
  assert.equal(T.formatRemaining(45 * 60 * 1000), '00:45:00');
  assert.equal(T.formatRemaining(3661 * 1000), '01:01:01');
  assert.equal(T.formatRemaining(2 * 3600 * 1000), '02:00:00');
});

test('computeState erkennt aktuelle und naechste Stunde inkl. Countdown', () => {
  const data = {
    timeZone: 'Europe/Berlin',
    lessons: [
      { uid: 'd', date: '2026-01-06', start: '09:00', end: '10:30', startMinute: 540, endMinute: 630, subject: 'Kunst' },
      { uid: 'b', date: '2026-01-05', start: '11:00', end: '11:45', startMinute: 660, endMinute: 705, subject: 'Englisch' },
      { uid: 'a', date: '2026-01-05', start: '09:00', end: '10:30', startMinute: 540, endMinute: 630, subject: 'Mathe' },
      { uid: 'c', date: '2026-01-05', start: '13:00', end: '15:00', startMinute: 780, endMinute: 900, subject: 'Physik', cancelled: true },
    ],
  };
  const now = new Date('2026-01-05T08:45:00Z'); // 09:45 Uhr in Berlin
  const st = T.computeState(data, now);
  assert.equal(st.date, '2026-01-05');
  assert.equal(st.time, '09:45');
  assert.equal(st.current.uid, 'a');
  assert.equal(st.next.uid, 'b');
  assert.equal(st.remainingMs, 45 * 60 * 1000);
  assert.equal(st.progress, 0.5);
  // Ohne laufende Stunde: naechste Stunde, kein Countdown.
  const st2 = T.computeState(data, new Date('2026-01-05T09:50:00Z')); // 10:50 Uhr, keine laufende Stunde
  assert.equal(st2.current, null);
  assert.equal(st2.next.uid, 'b');
  assert.equal(st2.remainingMs, 0);
});

test('Datums- und Anzeige-Helfer', () => {
  assert.equal(T.localTodayIso(new Date(2026, 0, 5)), '2026-01-05');
  assert.ok(T.isValidDate('2026-01-05'));
  assert.ok(!T.isValidDate('2026-1-5'));
  assert.ok(!T.isValidDate('2026-02-30'));
  assert.equal(T.shiftDate('2026-01-31', 1), '2026-02-01');
  assert.equal(T.shiftDate('2026-01-05', -10), '2025-12-26');
  assert.equal(T.formatDateLabel('2026-01-05'), 'Montag, 5. Januar 2026');
  assert.equal(T.formatDateLabel('ungueltig'), 'ungueltig');
});

test('Lesson-Metadaten', () => {
  const lesson = { subject: 'Mathe', date: '2026-01-05', start: '09:00', end: '10:30', startMinute: 540, endMinute: 630, rooms: 'Raum 1', teachers: 'Herr X', classes: 'Klasse 2', studentGroup: '3. KL' };
  assert.equal(T.lessonMeta(lesson), 'Raum Raum 1 · Herr X · Klasse Klasse 2 · 3. KL');
  assert.equal(T.lessonTime(lesson), '09:00–10:30');
  assert.equal(T.lessonDuration(lesson), '90 Min.');
  assert.ok(!T.lessonDuration({ start: '10:00', end: '09:00', startMinute: 600, endMinute: 540 }));
  const list = T.lessonsForDate({ lessons: [lesson, { subject: 'E', date: '2026-01-05', start: '11:00', end: '12:00', startMinute: 660, endMinute: 720 }] }, '2026-01-05');
  assert.equal(list.length, 2);
  assert.equal(list[0].subject, 'Mathe');
});

test('gongViewLessons filtert nach Ansicht', () => {
  const data = {
    from: '2026-01-05',
    to: '2026-01-05',
    serverDate: '2026-01-05',
    lessons: [
      { uid: 'a', date: '2026-01-05', cancelled: false },
      { uid: 'b', date: '2026-01-05', cancelled: true },
      { uid: 'c', date: '2026-01-06', cancelled: false },
    ],
  };
  assert.equal(T.gongViewLessons(data, 'tag').length, 2);
  assert.equal(T.gongViewLessons(data, 'ausfall').length, 1);
  assert.equal(T.gongViewLessons(data, 'klausur').length, 0);
  assert.equal(T.gongViewLessons(data, 'woche').length, 3);
  assert.equal(T.gongViewLessons(data, 'jetzt').length, 2);
});

/* --- Statisches UI-/Verdrahtungspruefung --- */
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

test('index.html enthaelt Stundenplan-UI (Einstellungen, Widget, Overlay)', () => {
  for (const id of ['timetableEnabled', 'timetableLessonTimer', 'gongEnabled', 'gongDesign', 'timetableServer', 'timetableSchool',
    'timetableUsername', 'timetablePassword', 'timetableTestBtn', 'timetableSaveBtn',
    'timetableDisconnectBtn', 'timetableTopbarBtn', 'timetableWidget', 'timetableWidgetRemaining',
    'timetableOverlay', 'timetableBody']) {
    assert.ok(html.includes('id="' + id + '"'), 'fehlt id=' + id);
  }
  assert.ok(html.includes('FederwerkTimetable.setEnabled'));
  assert.ok(html.includes('FederwerkTimetable.setLessonTimer'));
  assert.ok(html.includes('<script src="js/timetable.js"></script>'));
  assert.ok(html.includes('id="creditsSection"'));
  assert.ok(html.includes('data-gong-view="jetzt"'));
  assert.ok(html.includes('data-nav="timetable"'));
  assert.ok(html.includes('Gong – https://github.com/LeviiiCraft/gong-untis-widget'));
  assert.ok(html.includes('id="i-calendar"'));
});

test('js/api.js ruft die Stundenplan-Endpunkte auf', async () => {
  const Api = require('../js/api.js');
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url, { method, body }) => {
    calls.push([method, String(url), body]);
    return new Response('{}', { headers: { 'content-type': 'application/json' } });
  };
  try {
    await Api.timetableConfig();
    await Api.saveTimetableConfig({ a: 1 });
    await Api.testTimetableConfig({ a: 2 });
    await Api.deleteTimetableConfig();
    await Api.saveTimetablePreferences({ a: 3 });
    await Api.timetableCurrent({ date: '2026-01-05' });
  } finally {
    global.fetch = originalFetch;
  }
  assert.deepEqual(calls, [
    ['GET', '/api/timetable/config', undefined],
    ['PUT', '/api/timetable/config', '{"a":1}'],
    ['POST', '/api/timetable/test', '{"a":2}'],
    ['DELETE', '/api/timetable/config', undefined],
    ['PUT', '/api/timetable/preferences', '{"a":3}'],
    ['GET', '/api/timetable/current?date=2026-01-05', undefined],
  ]);
});

test('fehlgeschlagenes Speichern behält die getippten Zugangsdaten', async () => {
  const elements = new Map();
  const el = (id) => {
    if (!elements.has(id)) elements.set(id, { value: '', style: {}, classList: { toggle() {} } });
    return elements.get(id);
  };
  const document = { readyState: 'complete', getElementById: el, querySelector: () => null, addEventListener() {} };
  const window = { FederwerkApi: {
    timetableConfig: async () => ({ configured: false, enabled: true }),
    saveTimetableConfig: async () => { throw new Error('Login abgelehnt'); },
  } };
  require('node:vm').runInNewContext(timetableSource, { window, document });
  await new Promise(setImmediate);
  const typed = { timetableServer: 'mese.webuntis.com', timetableSchool: 'Schule', timetableUsername: 'anna', timetablePassword: 'geheim' };
  for (const [id, value] of Object.entries(typed)) el(id).value = value;
  await window.FederwerkTimetable.saveCredentials();
  assert.equal(el('timetableSettingsStatus').textContent, 'Login abgelehnt');
  for (const [id, value] of Object.entries(typed)) assert.equal(el(id).value, value, id);
});

test('WebUntis-Schullink übernimmt nur Server und Schulnamen', () => {
  for (const link of ['https://meine.webuntis.com/WebUntis/?school=A+B#/basic/login',
    'meine.webuntis.com/#/login?school=A%20B']) {
    assert.deepEqual(T.parseSchoolLink(link), {server:'https://meine.webuntis.com', school:'A B'});
  }
  assert.equal(T.parseSchoolLink('https://meine.webuntis.com.example.org/?school=A'), null);
  assert.equal(T.parseSchoolLink('https://user:pass@meine.webuntis.com'), null);
});
