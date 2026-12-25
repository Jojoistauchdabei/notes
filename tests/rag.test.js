'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const R = require('../js/rag.js');
const H = require('../js/handwriting-core.js');

test('rag: Textbereinigung und Suchbegriffe', () => {
  assert.equal(R.stripHtml('<p>Hallo <b>Welt</b></p><script>boese()</script>'), 'Hallo Welt');
  assert.deepEqual(R.terms('Was ist die Photosynthese und der Zellkern?'), ['photosynthese', 'zellkern']);
});

test('rag: findet getippte Notizen und gültige OCR-Transkripte, ignoriert veraltete', () => {
  const strokes = [{ points: [{ x: 1, y: 1 }, { x: 2, y: 2 }] }];
  const pageOcr = { id: 'p1', strokes: JSON.parse(JSON.stringify(strokes)), texts: [] };
  pageOcr.handwriting = { source: H.signature(pageOcr), text: 'Mitochondrien sind die Kraftwerke der Zelle.' };
  const stale = { id: 'p2', strokes: JSON.parse(JSON.stringify(strokes)), texts: [],
    handwriting: { source: 'falsch', text: 'Photosynthese Chlorophyll Geheim' } };
  const typed = { id: 'p3', strokes: [], texts: [{ html: '<p>Photosynthese in Pflanzen</p>' }] };
  const books = [
    { id: 'b1', title: 'Biologie', pages: [pageOcr, stale] },
    { id: 'b2', title: 'Chemie', pages: [typed, { id: 'p4', strokes: [], texts: [] }] },
  ];
  const res = R.retrieve('Photosynthese Zelle', books, { limit: 5 });
  assert.equal(res.sources.length, 2);
  assert.ok(res.sources.some(s => s.bookId === 'b2' && s.pageId === 'p3'));
  assert.ok(res.sources.some(s => /Mitochondrien/.test(s.excerpt)));
  assert.ok(!res.sources.some(s => /Geheim/.test(s.excerpt)), 'veraltetes OCR-Transkript darf nicht indexiert werden');
  assert.match(res.context, /\[Quelle 1 \| Buch: .* \| Seite \d\]/);
});

test('rag: leere Anfrage liefert keinen Kontext, Limit und Zeichenbudget greifen', () => {
  assert.deepEqual(R.retrieve('', [{ id: 'b', title: 'T', pages: [{ texts: [{ html: 'Text' }] }] }]).sources, []);
  const pages = [];
  for (let i = 0; i < 20; i++) pages.push({ id: 'p' + i, texts: [{ html: 'Apfel ' + 'x'.repeat(600) }] });
  const books = [{ id: 'b', title: 'Obst', pages }];
  const limited = R.retrieve('Apfel', books, { limit: 3, maxChars: 1200, perChunk: 500 });
  assert.ok(limited.sources.length <= 3);
  assert.ok(limited.context.length <= 1200);
  assert.match(limited.sources[0].excerpt, /Apfel/);
});

test('rag: Buchsuche erfasst auch GoodNotes-OCR über inkTranscript', () => {
  const p = { id: 'p', strokes: [{ points: [{ x: 0, y: 0 }] }], texts: [] };
  p.handwriting = { source: H.signature(p), text: 'Euler Formel e hoch i pi' };
  const res = R.retrieve('Euler', [{ id: 'm', title: 'Mathe', pages: [p] }]);
  assert.equal(res.sources.length, 1);
  assert.match(res.context, /Euler Formel/);
});
