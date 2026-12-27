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
      { uid: 'a', date: '2026-01-05', start: '09:00', end: '10:30', startMinute: 540, endMinute: 630, subject: 'Mathe' },
      { uid: 'b', date: '2026-01-05', start: '11:00', end: '11:45', startMinute: 660, endMinute: 705, subject: 'Englisch' },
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
  assert.equal(st.current.subject, 'Mathe');
  // Ohne laufende Stunde: naechste Stunde, kein Countdown.
  const st2 = T.computeState(data, new Date('2026-01-05T09:50:00Z')); // 10:50 Uhr, keine laufende Stunde
  assert.equal(st2.current, null);
  assert.equal(st2.next.uid, 'b');
  assert.equal(st2.remainingMs, 0);
});

test('Datums- und Anzeige-Helfer', () => {
  const today = T.localTodayIso(new Date());
  assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(today));
  assert.ok(T.isValidDate('2026-01-05'));
  assert.ok(!T.isValidDate('2026-1-5'));
  assert.ok(!T.isValidDate('2026-02-30'));
  assert.equal(T.shiftDate('2026-01-31', 1), '2026-02-01');
  assert.equal(T.shiftDate('2026-01-05', -10), '2025-12-26');
  assert.equal(T.formatDateLabel('2026-01-05'), 'Montag, 5. Januar 2026');
  assert.ok(T.formatDateLabel('ungueltig'));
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
const apiSrc = fs.readFileSync(path.join(__dirname, '..', 'js', 'api.js'), 'utf8');
const swSrc = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8');

test('index.html enthaelt Stundenplan-UI (Einstellungen, Widget, Overlay)', () => {
  for (const id of ['timetableEnabled', 'timetableLessonTimer', 'gongEnabled', 'gongDesign', 'timetableServer', 'timetableSchool',
    'timetableUsername', 'timetablePassword', 'timetableTestBtn', 'timetableSaveBtn',
    'timetableDisconnectBtn', 'timetableTopbarBtn', 'timetableWidget', 'timetableWidgetRemaining',
    'timetableOverlay', 'timetableBody']) {
    assert.ok(html.includes('id="' + id + '"'), 'fehlt id=' + id);
  }
  assert.ok(html.includes('FederwerkTimetable.setEnabled'));
  assert.ok(html.includes('FederwerkTimetable.setLessonTimer'));
  assert.ok(html.includes('js/timetable.js'));
  assert.ok(html.includes('id="creditsSection"'));
  assert.ok(html.includes('data-gong-view="jetzt"'));
  assert.ok(html.includes('data-nav="timetable"'));
  assert.ok(html.includes('Gong – https://github.com/LeviiiCraft/gong-untis-widget'));
  assert.ok(html.includes('id="i-calendar"'));
});

test('js/api.js enthaelt die Zeitplan-API-Methoden', () => {
  for (const m of ['timetableConfig', 'saveTimetableConfig', 'testTimetableConfig', 'deleteTimetableConfig',
    'saveTimetablePreferences', 'timetableCurrent']) {
    assert.ok(apiSrc.includes(m), 'fehlt ' + m);
  }
});

test('sw.js precacheiert js/timetable.js', () => {
  assert.ok(swSrc.includes("'js/timetable.js'"));
});
