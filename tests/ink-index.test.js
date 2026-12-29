'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const IDX = require('../js/ink-index.js');

describe('ink-index/buildPageText', () => {
  it('strippt HTML ohne DOM, <br>/<p> werden Zeilen', () => {
    const page = { texts: [{ html: '<h2>Strahd</h2><p>Zeile1<br>Zeile2</p>' }] };
    const t = IDX.buildPageText(page);
    assert.ok(t.includes('Strahd'), t);
    assert.ok(t.includes('Zeile1'), t);
    assert.ok(t.includes('Zeile2'), t);
    assert.ok(!t.includes('<'), 'keine Tags übrig: ' + t);
  });
  it('dekodiert Entities, robust bei kaputten/leeren Eingaben', () => {
    assert.equal(IDX.buildPageText({ texts: [{ html: '<p>a &lt; b &amp; c</p>' }] }), 'a < b & c');
    assert.equal(IDX.buildPageText(null), '');
    assert.equal(IDX.buildPageText({}), '');
    assert.equal(IDX.buildPageText({ texts: null }), '');
    assert.equal(IDX.buildPageText({ texts: [{ html: null }, { html: '' }] }), '');
  });
});

describe('ink-index/stripHtml', () => {
  it('Listenpunkte und Aufgaben-Kästchen bleiben im Suchtext', () => {
    const t = IDX.stripHtml('<ul><li><input type="checkbox" data-marker="X">Kerzen</li><li><input type="checkbox">Wein</li></ul>');
    assert.equal(t, '- [x] Kerzen\n- [ ] Wein\n\n');
  });
});

describe('ink-index/extractTags', () => {
  it('findet einfache Tags kleingeschrieben', () => {
    assert.deepEqual(IDX.extractTags('heute #Strahd gespielt'), ['strahd']);
  });
  it('nested a/b bleibt ein Pfad-Tag', () => {
    assert.deepEqual(IDX.extractTags('#Quest/Haupt erledigt'), ['quest/haupt']);
    assert.deepEqual(IDX.extractTags('#a/b/c tief'), ['a/b/c']);
  });
  it('Duplikate + Case werden zusammengeführt', () => {
    assert.deepEqual(IDX.extractTags('#DnD und #dnd und #DND'), ['dnd']);
  });
  it('Satzzeichen am Ende gehört nicht zum Tag, kein a#b', () => {
    assert.deepEqual(IDX.extractTags('siehe #tag, und #tag2. ok'), ['tag', 'tag2']);
    assert.deepEqual(IDX.extractTags('mail a#b ist kein Tag'), []);
  });
  it('robust bei leer/kaputt', () => {
    assert.deepEqual(IDX.extractTags(''), []);
    assert.deepEqual(IDX.extractTags(null), []);
    assert.deepEqual(IDX.extractTags('# allein'), []);
  });
});

describe('ink-index/sprache', () => {
  it('default ist de ohne navigator, gespeicherte Sprache pro Buch gilt', () => {
    // „ohne navigator" deterministisch simulieren: Node ≥22 kennt global
    // navigator (CI-Runner: language en-US → 'en'), Container hier: de-DE.
    const hadNav = ('navigator' in globalThis);
    const saved = globalThis.navigator;
    try {
      assert.equal(delete globalThis.navigator, true, 'navigator muss ausblendbar sein');
      assert.equal(typeof globalThis.navigator, 'undefined');
      assert.equal(IDX.defaultLang(), 'de');
      assert.equal(IDX.getBookLang({}), 'de');
      assert.equal(IDX.getBookLang({ lang: 'en' }), 'en');
    } finally {
      if (hadNav) Object.defineProperty(globalThis, 'navigator', { value: saved, configurable: true, writable: true });
    }
  });
});

describe('ink-index/suche', () => {
  const books = [
    { id: '1', title: 'Strahd Kampagne', pages: [{ texts: [{ html: '<p>Barovia #dnd</p>' }], strokes: [] }] },
    { id: '2', title: 'Einkaufsliste', pages: [{ texts: [{ html: '<p>Wein und Brot</p>' }], strokes: [] }] },
  ];
  it('Titel-Treffer (Badge Titel)', () => {
    const res = IDX.searchBooks(books, 'strahd');
    assert.equal(res.length, 1);
    assert.equal(res[0].book.id, '1');
    assert.equal(res[0].match, 'title');
  });
  it('Text-Treffer (Badge Text, nur getippt)', () => {
    const res = IDX.searchBooks(books, 'brot');
    assert.equal(res.length, 1);
    assert.equal(res[0].book.id, '2');
    assert.equal(res[0].match, 'text');
  });
  it('Tag-Treffer auch mit #-Präfix', () => {
    const res = IDX.searchBooks(books, '#dnd');
    assert.equal(res.length, 1);
    assert.equal(res[0].match, 'tag');
    const res2 = IDX.searchBooks(books, 'dnd');
    assert.ok(res2.some((r) => r.book.id === '1' && r.match === 'tag'));
  });
  it('leere Query liefert alle (ohne Filter), Handschrift allein matcht nie', () => {
    const all = IDX.searchBooks(books, '');
    assert.equal(all.length, 2);
    const strokesOnly = [{ id: '9', title: 'Kritzel', pages: [{ texts: [], strokes: [{}, {}] }] }];
    assert.deepEqual(IDX.searchBooks(strokesOnly, 'strahd'), []);
  });
});
