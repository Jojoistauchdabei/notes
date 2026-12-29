'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ux = require('../js/ux.js');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('palette scoring prefers word starts and requires every query word', () => {
  const start = ux.score('mat', 'Mathe – Analysis');
  const inside = ux.score('the', 'Mathe – Analysis');
  assert.deepEqual(start.ranges, [[0, 3]]);
  assert.ok(start.score > inside.score);
  assert.deepEqual(ux.score('ana ma', 'Mathe – Analysis').ranges, [[0, 2], [8, 11]]);
  assert.equal(ux.score('mathe chemie', 'Mathe – Analysis'), null);
  assert.equal(ux.score('x', ''), null);
  assert.deepEqual(ux.score('  ', 'Mathe'), { score: 0, ranges: [] });
});

test('palette scoring folds umlauts and keeps loose matches out', () => {
  assert.ok(ux.score('uber', 'Über'));
  assert.ok(ux.score('PRÄS', 'Neue Präsentation'));
  assert.ok(ux.score('prs', 'Neue Präsentation'), 'letter sequence from a word start');
  assert.equal(ux.score('neu', 'Einstellungen'), null, 'sequence must start a word');
  assert.equal(ux.score('ab', 'a x b'), null, 'short words never match as a sequence');
  assert.equal(ux.score('mat', 'auto automatisch', true), null, 'keywords match at word starts only');
  assert.ok(ux.score('auto', 'auto automatisch', true));
});

test('highlighting escapes text and skips ranges after a length-changing fold', () => {
  assert.equal(ux.mark('<b>Mathe', [[3, 6]]), '&lt;b&gt;<mark>Mat</mark>he');
  assert.equal(ux.mark('Straße', [[0, 3]]), 'Straße');
  assert.equal(ux.mark('A & B', []), 'A &amp; B');
});

test('greeting follows the time of day and never says good night on arrival', () => {
  const at = h => ux.greeting(new Date(2026, 0, 5, h));
  assert.equal(at(7), 'Guten Morgen');
  assert.equal(at(13), 'Guten Tag');
  assert.equal(at(19), 'Guten Abend');
  assert.equal(at(2), 'Guten Abend');
  assert.equal(ux.plural(1, 'Karte', 'Karten'), '1 Karte');
  assert.equal(ux.plural(3, 'Karte', 'Karten'), '3 Karten');
});

test('ux layer ships with the page, the bundle and the offline cache', () => {
  const html = read('index.html');
  assert.match(html, /<link rel="stylesheet" href="css\/epic\.css">/);
  assert.ok(html.indexOf('js/ux.js') > html.indexOf('js/app.js'), 'ux.js needs app.js globals');
  assert.match(read('sw.js'), /'css\/epic\.css'[\s\S]*'js\/ux\.js'/);
  const build = read('scripts/build-dist.js');
  assert.match(build, /'dark', 'epic'\]/);
  assert.match(build, /\|dark\|epic\)\\\.css/);
});

test('every document kind has a cover, a label and an icon that exists', () => {
  const app = read('js/app.js');
  const html = read('index.html');
  const icons = app.match(/const BOOK_KIND_ICONS = \{([^}]+)\}/)[1];
  for (const kind of ['doc', 'sheet', 'slides', 'web', 'deck', 'drawing', 'notebook']) {
    assert.match(app.match(/const BOOK_KIND_LABELS = \{([^}]+)\}/)[1], new RegExp('\\b' + kind + ':'));
    const icon = icons.match(new RegExp('\\b' + kind + ": '([^']+)'"))[1];
    assert.ok(html.includes('id="' + icon + '"'), icon + ' is in the sprite');
  }
  for (const id of [...read('js/ux.js').matchAll(/icon: '(i-[a-z-]+)'/g)].map(m => m[1])) {
    assert.ok(html.includes('id="' + id + '"'), id + ' is in the sprite');
  }
  assert.doesNotMatch(html.match(/<dialog id="creationWheel"[\s\S]*?<\/dialog>/)[0], /\p{Extended_Pictographic}/u);
});

test('library sorting is stable per mode and never mutates the search ranking input', () => {
  const app = read('js/app.js');
  const source = app.slice(app.indexOf('const BOOK_KIND_PLURALS'), app.indexOf('function renderLibraryTools('));
  const ctx = { localStorage: { getItem: () => 'kind', setItem() {} }, renderLibrary() {},
    bookKind: b => b.kind };
  require('node:vm').runInNewContext(source + '\nthis.sort = sortLibraryMatches; this.initial = librarySort;', ctx);
  assert.equal(ctx.initial, 'kind', 'saved sort is restored');
  const rows = [
    { book: { title: 'Zebra', kind: 'notebook', updatedAt: 1 } },
    { book: { title: 'apfel 10', kind: 'deck', updatedAt: 3 } },
    { book: { title: 'Apfel 2', kind: 'doc', updatedAt: 2 } },
  ];
  const titles = sort => ctx.sort(rows, sort).map(m => m.book.title);
  assert.deepEqual(titles('recent'), ['apfel 10', 'Apfel 2', 'Zebra']);
  assert.deepEqual(titles('name'), ['Apfel 2', 'apfel 10', 'Zebra']);
  assert.deepEqual(titles('kind'), ['Zebra', 'Apfel 2', 'apfel 10']);
  assert.equal(rows[0].book.title, 'Zebra', 'input order untouched');
});
