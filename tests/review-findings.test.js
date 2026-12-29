'use strict';
// Konflikt-Registry des Syncs, ohne DOM testbar.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const S = require('../js/appwrite-sync.js');

function read(p) {
  return fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
}

describe('review/konflikt-registry', () => {
  it('Titel-Erkennung', () => {
    assert.ok(S.isConflictTitle('Buch (Konflikt 20.09.2026)'));
    assert.ok(!S.isConflictTitle('Buch (Kopie)'));
    assert.ok(!S.isConflictTitle(null));
    assert.match(S.makeConflictTitle('Buch', 1700000000000), /\(Konflikt /);
  });
  it('Registry ist ohne DOM gutmütig (leere Liste)', () => {
    assert.deepEqual(S.loadConflicts(), []);
    assert.deepEqual(S.listLiveConflictCopies([]), []);
    assert.deepEqual(S.listLiveConflictCopies(null), []);
  });
  it('record gibt Einträge zurück (persistiert, wo localStorage existiert)', () => {
    const cur = S.recordConflictCopies([{ id: 'k1', title: 'A (Konflikt x)', sourceId: 'b1' }]);
    assert.ok(cur.some(e => e.id === 'k1'));
    // Dedupe: kein Doppel-Eintrag
    const cur2 = S.recordConflictCopies([{ id: 'k1', title: 'A (Konflikt x)' }]);
    assert.equal(cur2.filter(e => e.id === 'k1').length, 1);
    S.resolveConflictCopy('k1');
    S.clearConflictCopies();
  });
  it('listLiveConflictCopies findet Kopien per Titel-Fallback', () => {
    const books = [
      { id: 'a', title: 'Normal' },
      { id: 'k9', title: 'Normal (Konflikt 01.01.2026)' },
    ];
    const live = S.listLiveConflictCopies(books);
    assert.deepEqual(live.map(b => b.id), ['k9']);
  });
  it('Banner zeigt die Zahl der Konflikt-Kopien und verschwindet ohne Kopien', () => {
    assert.ok(read('index.html').includes('id="conflictBanner"'), 'Banner-Element');
    const quelle = read('js/app.js').match(/function renderConflictBanner\(\) \{[\s\S]*?\n\}/)[0];
    const bar = { style: {}, innerHTML: '' };
    let kopien = [{ id: 'k1' }];
    const ui = vm.createContext({
      document: { getElementById: id => id === 'conflictBanner' ? bar : null },
      liveConflictCopies: () => kopien, esc: String, conflictsOnly: true,
    });
    vm.runInContext(quelle + '\nrenderConflictBanner();', ui);
    assert.equal(bar.style.display, 'flex');
    assert.match(bar.innerHTML, /1 Konflikt-Kopie /);
    assert.match(bar.innerHTML, /toggleConflictsOnly[\s\S]*showConflictResolver/);
    kopien = [];
    ui.renderConflictBanner();
    assert.equal(bar.style.display, 'none');
    assert.equal(bar.innerHTML, '');
    assert.equal(ui.conflictsOnly, false);
  });
});
