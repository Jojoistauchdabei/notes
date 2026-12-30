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
    { id: 'r4', name: 'Kaputt', parentId: 'r3' },
  ];
  const res = P.ensureRemoteFolders(localFolders, remote, Folders);
  assert.ok(localFolders.some(f => f.name === 'Mathe' && f.parentId === res.map.r1));
  assert.equal(res.map.r1, res.map.r5, 'gleicher Pfadname wird wiederverwendet');
  assert.ok(res.map.r4);
  assert.ok(res.created >= 3);
  const again = P.ensureRemoteFolders(localFolders, remote, Folders);
  assert.equal(again.created, 0, 'zweiter Lauf legt keine Duplikate an');
});

globalThis.FederwerkSync = require('../js/appwrite-sync.js');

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
});

test('p2p: eine neuere Fassung verdrängt nur lokale Stände, die nicht verloren gehen', () => {
  const book = extra => ({ id: 'b1', title: 'Heft', updatedAt: 150, pages: [{ id: 'lokal' }], ...extra });
  const incoming = extra => ({ id: 'b1', title: 'Heft', updatedAt: 300, pages: [{ id: 'fern' }], ...extra });
  const merge = (mine, theirs, meta) => {
    const storage = { federwerkRowMapV1: JSON.stringify(meta ? { b1: meta } : {}) };
    globalThis.FederwerkScope = { storage: { getItem: k => storage[k] ?? null, setItem: (k, v) => { storage[k] = v; } } };
    const had = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', { value: {}, configurable: true });
    try {
      const state = { folders: [], books: [mine] };
      assert.equal(P.mergeRemoteBook(state, theirs, {}).action, 'updated');
      assert.equal(state.books[0].pages[0].id, 'fern');
      assert.equal(state.books[0].serverRev, undefined);
      return state.books.slice(1);
    } finally {
      delete globalThis.FederwerkScope;
      if (had) Object.defineProperty(globalThis, 'localStorage', had); else delete globalThis.localStorage;
    }
  };
  const [copy] = merge(book(), incoming());
  assert.equal(copy.pages[0].id, 'lokal');
  assert.match(copy.title, /^Heft \(Konflikt /);
  assert.notEqual(copy.id, 'b1');
  // Beide kennen denselben Serverstand, lokal ist seither nichts geändert.
  assert.equal(merge(book(), incoming({ serverRev: 200 }), { syncedLocalMs: 150, remoteUpdatedAtMs: 200 }).length, 0);
  // Peer baut auf einem älteren Serverstand auf.
  assert.equal(merge(book(), incoming({ serverRev: 199 }), { syncedLocalMs: 150, remoteUpdatedAtMs: 200 }).length, 1);
  // Lokal nach dem letzten Sync geändert.
  assert.equal(merge(book(), incoming({ serverRev: 200 }), { syncedLocalMs: 140, remoteUpdatedAtMs: 200 }).length, 1);
  // Unverändert von einem Peer übernommen bzw. Grundlage der neuen Fassung.
  assert.equal(merge(book({ p2pBase: 150 }), incoming()).length, 0);
  assert.equal(merge(book(), incoming({ p2pBase: 150 })).length, 0);
});

// Zwei Browser-Kontexte über einen simulierten DataChannel.
function pairedDevices() {
  const vm = require('node:vm'), fs = require('node:fs'), path = require('node:path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'js', 'p2p-sync.js'), 'utf8');
  const print = byte => 'v=0\r\na=fingerprint:sha-256 ' + Array(32).fill(byte).join(':');
  const peers = [], channels = [];
  let challenges = 0;
  class Channel {
    constructor() { this.label = 'federwerk'; this.ordered = true; this.readyState = 'open'; channels.push(this); }
    send(raw) { const other = this.other; setImmediate(() => other.onmessage({ data: raw })); }
    close() { this.readyState = 'closed'; }
  }
  class Peer {
    constructor() { this.iceGatheringState = 'complete'; peers.push(this); }
    addEventListener() {}
    createDataChannel() { return (this.channel = new Channel()); }
    async createOffer() { return { type: 'offer', sdp: print('AA') }; }
    async createAnswer() { return { type: 'answer', sdp: print('BB') }; }
    async setLocalDescription(d) { this.localDescription = d; }
    async setRemoteDescription(d) {
      this.remoteDescription = d;
      if (d.type !== 'answer') return;
      const mine = this.channel, theirs = new Channel();
      mine.other = theirs; theirs.other = mine;
      peers.find(p => p !== this).ondatachannel({ channel: theirs });
      setImmediate(() => { mine.onopen(); theirs.onopen(); });
    }
    close() {}
  }
  const device = id => {
    const fields = {};
    const ctx = vm.createContext({
      console, TextEncoder, TextDecoder, btoa, atob, performance, setTimeout, clearTimeout, setInterval, clearInterval,
      RTCPeerConnection: Peer, navigator: { onLine: true }, location: { origin: 'https://test.invalid' },
      localStorage: { getItem: () => null },
      document: { getElementById: name => (fields[name] ||= { value: '', textContent: '', classList: { remove() {} } }) },
      GrimoireFolders: Folders,
      FederwerkApi: { cfg: () => ({ base: '' }), session: async () => ({ id: 'u1' }) },
      fetch: async (url, opts) => ({ ok: true, json: async () => JSON.parse(opts.body).action === 'issue'
        ? { challenge: String(++challenges).padStart(43, '0') } : { ok: true, userId: 'u1' } }),
      state: { folders: [], books: [{ id, title: 'Heft ' + id, updatedAt: 1, pages: [] }] },
    });
    ctx.window = ctx;
    vm.runInContext(src, ctx);
    return { ctx, fields, p2p: ctx.FederwerkP2P };
  };
  return { a: device('A'), b: device('B'), channels };
}
async function connect(a, b) {
  await a.p2p.hostOffer();
  b.fields.p2pOfferIn = { value: a.fields.p2pOfferOut.value };
  await b.p2p.join();
  a.fields.p2pAnswerIn = { value: b.fields.p2pAnswerOut.value };
  await a.p2p.finishHost();
}

test('p2p: zwei gepaarte Geräte tauschen ihre Bücher in beide Richtungen aus', async () => {
  const { a, b, channels } = pairedDevices();
  await connect(a, b);
  for (let i = 0; i < 200 && ![a, b].every(d => /^Abgleich abgeschlossen|beendet/.test(d.fields.p2pStatus.textContent)); i++) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  try {
    for (const d of [a, b]) {
      assert.match(d.fields.p2pStatus.textContent, /^Abgleich abgeschlossen: 1 neu/);
      assert.deepEqual([...d.ctx.state.books].map(x => x.id).sort(), ['A', 'B']);
    }
    // Der Browser meldet das Schliessen der Gegenseite als Fehler: kein Fehlschlag.
    for (const ch of channels) ch.onerror?.(new Error('User-Initiated Abort'));
    for (const d of [a, b]) assert.match(d.fields.p2pStatus.textContent, /^Abgleich abgeschlossen: 1 neu/);
  } finally { a.p2p.close(); b.p2p.close(); }
});

test('p2p: bricht die Verbindung mitten im Abgleich ab, erfährt es der Nutzer', async () => {
  const { a, b, channels } = pairedDevices();
  await connect(a, b);
  try {
    for (let i = 0; i < 400 && !/^Verbunden|^Vergleiche|^Sende/.test(a.fields.p2pStatus.textContent); i++) await new Promise(resolve => setImmediate(resolve));
    assert.match(a.fields.p2pStatus.textContent, /^Verbunden|^Vergleiche|^Sende/, 'Abgleich läuft');
    channels[0].onerror(new Error('Netz weg'));
    assert.match(a.fields.p2pStatus.textContent, /^P2P beendet/);
  } finally { a.p2p.close(); b.p2p.close(); }
});
