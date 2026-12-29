'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const M = require('../js/move.js');
const F = require('../js/folders.js');
const pages = () => ['a', 'b', 'c', 'd'].map(id => ({ id }));
const ids = list => list.map(p => p.id).join('');

test('reorder verschiebt vor eine Seite oder ans Ende', () => {
  for (const [id, before, want] of [['a', 'c', 'bacd'], ['d', 'a', 'dabc'], ['a', null, 'bcda'], ['c', 'b', 'acbd']]) {
    const p = pages();
    assert.equal(M.reorder(p, id, before), true);
    assert.equal(ids(p), want);
  }
});
test('reorder meldet wirkungslose oder ungültige Züge und ändert nichts', () => {
  for (const [id, before] of [['a', 'b'], ['a', 'a'], ['d', null], ['x', 'a'], ['a', 'x']]) {
    const p = pages();
    assert.equal(M.reorder(p, id, before), false);
    assert.equal(ids(p), 'abcd');
  }
});
test('beforeIdFor bringt eine Seite genau auf den gewünschten Platz', () => {
  for (let pos = 1; pos <= 4; pos++) for (const id of ['a', 'b', 'c', 'd']) {
    const p = pages();
    M.reorder(p, id, M.beforeIdFor(p, id, pos));
    assert.equal(p.findIndex(x => x.id === id), pos - 1);
    assert.equal(p.length, 4);
  }
});
test('applyOrder stellt nur die Reihenfolge her und behält jede Seite', () => {
  for (const [now, order, want] of [['bcda', 'abcd', 'abcd'], ['bcxda', 'abcd', 'abcxd'], ['xyba', 'ab', 'xyab'],
    ['bda', 'abcd', 'abd'], ['baa', 'ab', 'aab'], ['ab', '', 'ab']]) {
    const list = [...now].map((id, n) => ({ id, n }));
    const out = M.applyOrder(list, [...order]);
    assert.equal(ids(out), want);
    assert.equal(new Set(out).size, list.length);
    assert.ok(out.every(p => list.includes(p)), 'dieselben Seitenobjekte, keine alten Kopien');
  }
});
test('Ordner landen nie in sich selbst, in Nachfahren oder am alten Platz', () => {
  const folders = [{ id: 'a', parentId: null }, { id: 'b', parentId: 'a' }, { id: 'c', parentId: 'b' }, { id: 'd', parentId: null }];
  const ok = (id, to) => M.canDropFolder(F, folders, id, to);
  assert.equal(ok('a', 'a'), false);
  assert.equal(ok('a', 'c'), false);
  assert.equal(ok('b', 'a'), false);
  assert.equal(ok('a', null), false);
  assert.equal(ok('a', 'weg'), false);
  assert.equal(ok('a', 'd'), true);
  assert.equal(ok('c', null), true);
});
test('Seiten passen nur in Notizbücher', () => {
  assert.equal(M.takesPages({ pages: [] }), true);
  for (const extra of [{ office: {} }, { drawing: '{}' }, { kind: 'flashcards' }, { _guestSession: true }]) {
    assert.equal(M.takesPages({ pages: [], ...extra }), false);
  }
});
