'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const P = require('../js/p2p-sync.js');
const Folders = require('../js/folders.js');

test('p2p: Signalisierungscode kodiert und dekodiert Offer/Answer', () => {
  const offer = { type: 'offer', sdp: 'v=0\r\na=test ümlaut' };
  const code = P.encodeSignal(offer);
  assert.match(code, /^FWP2P1\./);
  assert.deepEqual(P.decodeSignal(code), offer);
  // Zeilenumbrüche/Whitespace im kopierten Code stören nicht.
  assert.deepEqual(P.decodeSignal('  ' + code.slice(0, 20) + '\n' + code.slice(20) + ' '), offer);
  assert.throws(() => P.decodeSignal(''), /Kein Verbindungscode/);
  assert.throws(() => P.decodeSignal('abc'), /Präfix/);
  assert.throws(() => P.decodeSignal('FWP2P1.!!!!'), /Base64/);
  assert.throws(() => P.decodeSignal('FWP2P1.' + Buffer.from('{"type":"x","sdp":""}').toString('base64')), /SDP|Inhalt/);
});

test('p2p: Manifest ignoriert Gastbücher und portable Bücher entfernen interne Felder', () => {
  const books = [
    { id: 'b1', title: 'Eins', updatedAt: 10, pages: [], _guestSession: true },
    { id: 'b2', title: 'Zwei', updatedAt: 20, pages: [{ strokes: [{ points: [{ x: 1, y: 2 }] }], texts: [] }], cloudRowId: 'row', _tmp: 1 },
  ];
  assert.deepEqual(P.manifestOf(books).map(m => m.id), ['b2']);
  const p = P.portableBook(books[1]);
  assert.equal(p.cloudRowId, undefined);
  assert.equal(p._tmp, undefined);
  assert.equal(p.pages.length, 1);
});

test('p2p: Requests enthalten nur fehlende oder neuere Bücher', () => {
  const local = P.manifestOf([
    { id: 'a', title: 'A', updatedAt: 100, pages: [] },
    { id: 'b', title: 'B', updatedAt: 200, pages: [] },
  ]);
  const remote = P.manifestOf([
    { id: 'a', title: 'A alt', updatedAt: 50, pages: [] },
    { id: 'b', title: 'B neu', updatedAt: 201, pages: [] },
    { id: 'c', title: 'C', updatedAt: 1, pages: [] },
  ]);
  assert.deepEqual(P.planRequests(local, remote).sort(), ['b', 'c']);
  assert.deepEqual(P.planRequests(remote, local).sort(), ['a']);
});

test('p2p: Remote-Ordner werden als verschachtelte Pfade gemergt und IDs gemappt', () => {
  const localFolders = [];
  const remote = [
    { id: 'r1', name: 'Schule', parentId: null },
    { id: 'r2', name: 'Mathe', parentId: 'r1' },
    { id: 'r5', name: 'Schule', parentId: null },
    { id: 'r3', name: 'Zyklus', parentId: 'r4' },
    { id: 'r4', name: 'Kaputt', parentId: 'r4' },
  ];
  remote[3].parentId = 'r4'; // Zyklus r3 <-> r4 darf nicht hängen
  const res = P.ensureRemoteFolders(localFolders, remote, Folders);
  assert.ok(localFolders.some(f => f.name === 'Mathe' && f.parentId === res.map.r1));
  assert.equal(res.map.r1, res.map.r5, 'gleicher Pfadname wird wiederverwendet');
  assert.ok(res.map.r4);
  assert.ok(res.created >= 3);
  const again = P.ensureRemoteFolders(localFolders, remote, Folders);
  assert.equal(again.created, 0, 'zweiter Lauf legt keine Duplikate an');
});

test('p2p: mergeRemoteBook fügt hinzu, aktualisiert nur Neueres und mappt Ordner', () => {
  const state = { folders: [{ id: 'local-mathe', name: 'Mathe', parentId: null }], books: [] };
  const incoming = {
    id: 'b1', title: 'Neu', updatedAt: 200, folderId: 'remote-mathe',
    pages: [{ id: 'p1', strokes: [], texts: [{ html: '<p>x</p>' }], images: [] }],
    _guestSession: true, cloudRowId: 'soll-weg',
  };
  const added = P.mergeRemoteBook(state, { ...incoming, _guestSession: undefined }, { 'remote-mathe': 'local-mathe' });
  assert.equal(added.action, 'added');
  assert.equal(state.books[0].folderId, 'local-mathe');
  assert.equal(state.books[0].cloudRowId, undefined);

  const older = P.mergeRemoteBook(state, { ...incoming, title: 'Alt', updatedAt: 100, _guestSession: undefined }, {});
  assert.equal(older.action, 'skipped');
  assert.equal(state.books[0].title, 'Neu');

  const state2 = { folders: state.folders, books: [{ id: 'b1', title: 'Lokal', updatedAt: 150, cloudRowId: 'cloud-1', pages: [] }] };
  const newer = P.mergeRemoteBook(state2, { ...incoming, title: 'Neuer', updatedAt: 300, _guestSession: undefined }, { 'remote-mathe': 'local-mathe' });
  assert.equal(newer.action, 'updated');
  assert.equal(state2.books[0].title, 'Neuer');
  assert.equal(state2.books[0].cloudRowId, 'cloud-1');
  assert.throws(() => P.mergeRemoteBook(state2, { id: 'x', pages: [], _guestSession: true }, {}), /Gastbücher/);
  assert.throws(() => P.mergeRemoteBook(state2, { id: 'x' }, {}), /ohne Seiten/);
});

test('p2p: UI und Skripte sind in index.html verdrahtet', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  for (const id of ['p2pOverlay', 'p2pHostBtn', 'p2pOfferOut', 'p2pAnswerIn', 'p2pFinishHost', 'p2pOfferIn', 'p2pJoinBtn', 'p2pAnswerOut', 'p2pStatus']) {
    assert.match(html, new RegExp('id="' + id + '"'), id);
  }
  assert.match(html, /<script src="js\/p2p-sync\.js"><\/script>/);
  assert.match(html, /<script src="js\/rag\.js"><\/script>/);
  assert.match(html, /<script src="js\/handwriting-core\.js"><\/script>/);
  assert.match(html, /<script src="js\/handwriting\.js"><\/script>/);
  assert.ok(!/dash-welcome/.test(html), 'Willkommensbereich ist entfernt');
});

test('p2p: Account-Identifikation und -Prüfung (nur gleicher Account)', () => {
  assert.equal(P.accountIdOf({ id: 'u1', email: 'a@b.c' }), 'u1');
  assert.equal(P.accountIdOf({}), null);
  assert.equal(P.accountIdOf(null), null);
  // Gleicher Account erlaubt, unterschiedliche oder gemischte Accounts verbieten.
  assert.equal(P.sameAccount('u1', 'u1'), true);
  assert.equal(P.sameAccount('u1', 'u2'), false);
  assert.equal(P.sameAccount(null, null), true);
  assert.equal(P.sameAccount(null, 'u1'), false);
  assert.equal(P.sameAccount('u1', null), false);
});
