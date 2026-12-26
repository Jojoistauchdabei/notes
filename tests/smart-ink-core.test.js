'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const SmartInk = require('../js/smart-ink-core.js');

function sample(advance = 1.1, x = 0) {
  return {
    strokes: [{ points: [{ x, y: -0.8, p: 0.3 }, { x: x + 0.55, y: 0, p: 0.9 }] }],
    advance, entry: { x, y: -0.8 }, exit: { x: x + 0.55, y: 0 }
  };
}
function profile(glyphs = { a: [sample()], b: [sample()] }, words = {}) {
  return { version: 1, id: 'profile-1', name: 'Meine Schrift', createdAt: 1, updatedAt: 1, glyphs, words };
}

test('Smart Ink: Abdeckung berücksichtigt deutsche Umlaute, Ziffern und Zeichen', () => {
  const p = profile({ a: [sample(), sample(1.2)], ä: [sample()], '7': [sample()], '≤': [sample()] });
  const stats = SmartInk.coverage(p);
  assert.equal(stats.learned, 4);
  assert.equal(stats.variants, 5);
  assert.ok(SmartInk.CHARS.includes('Ä'));
  assert.ok(SmartInk.CHARS.includes('ß'));
  assert.ok(SmartInk.CHARS.includes('÷'));
});

test('Smart Ink: normalisiert mehrere isolierte Striche auf gemeinsame Grundlinie', () => {
  const capture = SmartInk.normalizeCapture([
    { points: [{ x: 100, y: 78, p: 0.3 }, { x: 120, y: 132, p: 0.8 }] },
    { points: [{ x: 106, y: 90, p: 0.6 }] }
  ], 132, 54);
  assert.equal(capture.strokes.length, 2);
  assert.equal(capture.strokes[0].points[0].x, 0);
  assert.equal(capture.strokes[0].points[1].y, 0);
  assert.ok(capture.entry && capture.exit);
  assert.throws(() => SmartInk.normalizeCapture([], 132, 54), /Schreibprobe/);
});

test('Smart Ink: Auswahl aus mehreren Varianten ist deterministisch pro Seed', () => {
  const p = profile({ a: [sample(0.8, 0), sample(1.4, 0.3)] });
  const a = SmartInk.generate(p, 'aaaa', { seed: 'same', em: 30 });
  const b = SmartInk.generate(p, 'aaaa', { seed: 'same', em: 30 });
  assert.deepEqual(a, b);
  assert.ok(a.strokes.length > 0);
});

test('Smart Ink: Wrap benutzt gelernte Breite und bewahrt Zeilenabstand', () => {
  const result = SmartInk.generate(profile({ a: [sample(1.2)] }), 'aa', {
    seed: 'wrap', em: 30, maxWidth: 40, lineGap: 1.6
  });
  assert.equal(result.strokes.length, 2);
  const firstY = result.strokes[0].points[0].y;
  const secondY = result.strokes[1].points[0].y;
  assert.ok(Math.abs(secondY - firstY - 48) < 2);
});

test('Smart Ink: exakte Wortprobe wird genutzt, unbekannte Zeichen werden explizit gemeldet', () => {
  const p = profile({}, { und: [sample(2.5)] });
  const word = SmartInk.generate(p, 'und', { seed: 'word', em: 30 });
  assert.equal(word.strokes.length, 1);
  assert.throws(() => SmartInk.generate(profile(), 'ä', { seed: 'missing' }), /Nicht gelernt: ä/);
});

test('Smart Ink: Schema-, Text- und Zeichenpunktgrenzen werden durchgesetzt', () => {
  const invalid = profile({ a: [{ ...sample(), advance: 100 }] });
  assert.throws(() => SmartInk.validateProfile(invalid), /Breite/);
  assert.throws(() => SmartInk.generate(profile(), 'a'.repeat(SmartInk.MAX_TEXT + 1)), /höchstens/);
  assert.throws(() => SmartInk.generate(profile(), 'a', { em: 500 }), /Schriftgröße/);
  assert.ok(SmartInk.profileBytes(profile()) > 0);
});

test('Smart Ink: begrenzt die Ausgabe vor dem Allozieren übergroßer Texte', () => {
  const dense = sample();
  dense.strokes[0].points = Array.from({ length: 5000 }, (_, i) => ({ x: i / 1000, y: 0, p: 0.5 }));
  assert.throws(() => SmartInk.generate(profile({ a: [dense] }), 'a'.repeat(11)), /zu viele Striche/);
});

test('Smart Ink: Styles und Skripte sind für Offline-Shell und Release-Bundle vorgesehen', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = path.join(__dirname, '..');
  const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
  const app = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const build = fs.readFileSync(path.join(root, 'scripts/build-dist.js'), 'utf8');
  for (const asset of ['css/smart-ink.css', 'js/smart-ink-core.js', 'js/smart-ink.js']) {
    assert.ok(sw.includes(`'${asset}'`), asset + ' im App-Shell-Precache');
    assert.ok(app.includes(asset), asset + ' im App-Einstieg');
  }
  assert.ok(build.includes("'smart-ink'"), 'Smart Ink CSS wird für das Release gebündelt');
});

test('Übungssatz mit ganzen Wörtern, Satzzeichen und Rechnung benötigt keine zerlegten Buchstaben', () => {
  const p = profile({});
  assert.deepEqual(SmartInk.STEPS, ['Mia', 'zählt', 'zwölf', 'süße', 'Äpfel', ':', '7', '+', '5', '=', '1', '2', '.']);
  for (const step of SmartInk.STEPS) {
    const library = step.length === 1 ? p.glyphs : p.words;
    library[step] = [sample(), sample(1.3, 0.1)];
  }
  const r = SmartInk.generate(p, SmartInk.LESSON);
  assert.equal(r.strokes.length, SmartInk.STEPS.length);
  assert.deepEqual(SmartInk.generate(p, SmartInk.LESSON.normalize('NFD')), r);
  assert.throws(() => SmartInk.generate(p, 'Apfel'), /Nicht gelernt: A p f e l/);
  assert.throws(() => SmartInk.generate(p, 'Äpfel!'), /Nicht gelernt: !/);
  assert.throws(() => SmartInk.generate(p, 'constructor'), /Nicht gelernt/);
  const snapshot = require('../js/liveshare.js').buildPageSnapshot({ strokes: r.strokes });
  assert.equal(snapshot.strokes.length, r.strokes.length);
  assert.doesNotMatch(JSON.stringify(snapshot), /profile-1|Meine Schrift|glyphs|words|advance|entry|exit|Äpfel/);
});

test('Einzelpunkte und senkrechte Striche bleiben separat und behalten ihren Druck', () => {
  const dot = SmartInk.normalizeCapture([{ points: [{ x: 8, y: 132, p: 0.4 }] }], 132, 54);
  const line = SmartInk.normalizeCapture([{ points: [{ x: 8, y: 78, p: 0.6 }, { x: 8, y: 132, p: 0.7 }] }], 132, 54);
  const { strokes } = SmartInk.generate(profile({ '.': [dot], '1': [line] }), '1.');
  assert.deepEqual(strokes.map(s => s.points.map(pt => pt.p)), [[0.6, 0.7], [0.4]]);
  assert.ok(strokes[1].points[0].x > strokes[0].points[0].x);
});

test('Umbruch hält passende Wörter zusammen und berücksichtigt die tatsächliche Breite', () => {
  const p = profile({ a: [sample(1)], b: [sample(1)] });
  const result = SmartInk.generate(p, 'a ab    ', { em: 30, maxWidth: 85 });
  const [a, b, c] = result.strokes.map(s => s.points[1]);
  assert.ok(a.y < b.y);
  assert.equal(b.y, c.y);
  assert.equal(b.x > 0, true);
  assert.ok(result.width <= 85);
  assert.throws(() => SmartInk.generate(profile({}, { Mia: [sample(1, 4)] }), 'Mia', { em: 30, maxWidth: 85 }), /zu breit/);
});

test('Unterschiedliche Wortvarianten werden reproduzierbar und ohne zusätzliche Verbindungsstriche gesetzt', () => {
  const p = profile({}, { süße: [sample(1), sample(1.2, 0.4)] });
  const text = Array(30).fill('süße').join('\n');
  const r = SmartInk.generate(p, text, { seed: 'Schule' });
  assert.equal(r.strokes.length, 30);
  assert.equal(new Set(r.strokes.map(s => s.points[0].x === 0)).size, 2);
  assert.deepEqual(SmartInk.generate(p, text, { seed: 'Schule' }), r);
});
