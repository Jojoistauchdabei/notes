const { test } = require('node:test'), assert = require('node:assert/strict');
const { page, settle } = require('./fake-page.cjs');
const CODE = 's0123456789a';

function open(extra = {}, books = [{ id: 'b', title: '<b>Heft', pages: [{ id: 'p', strokes: [{ id: 's1', updatedAt: 1, points: [] }], texts: [] }] }, { id: 'c', title: 'Zwei', pages: [{ id: 'q' }] }]) {
  const calls = [];
  const log = (name, result) => async (...a) => { calls.push([name, ...a]); return typeof result === 'function' ? result(...a) : result; };
  const g = page(['liveOverlay', 'liveBar', 'liveStatus', 'stage'], {
    state: { books }, openBook: () => books[1], currentPage: () => books[1].pages[0],
    navigator: { clipboard: { writeText: log('copy') } },
    FederwerkFiles: { session: async () => ({ id: 'owner', name: 'Jonas' }) },
    FederwerkApi: {
      shareCreate: log('create', { shareId: CODE }), shareRevoke: log('revoke'), sharePatch: log('patch'), shareAppend: log('append'),
      shareEvents: log('events', { items: [] }), subscribe: () => ({ es: { readyState: 1, close() {} } }),
      guestShareList: log('list', () => [
        { shareId: 'g1', title: 'Gast', mode: 'edit', expiresAt: Date.now() + 1e6 }, { shareId: 'g2', expiresAt: 5 }, { shareId: 'g3', revoked: true, expiresAt: Date.now() + 1e6 }]),
      guestShareCreate: log('guestCreate', { share: { shareId: CODE }, invitationToken: 'T'.repeat(43) }),
      ...extra,
    },
  });
  g.run('liveshare');
  g.calls = calls;
  g.of = (name) => calls.filter((c) => c[0] === name);
  return g;
}
const button = (g, text) => [...g.document.body.all()].find((e) => e.tag === 'button' && e.textContent === text);

test('Hosten ueber den Dialog: Buchwahl, Link, Leiste, Modus, Zurueckziehen', async () => {
  const g = open();
  g.FederwerkLive.openDialog('host'); await settle();
  assert.equal(g.$('liveOverlay').className, 'editor-overlay active');
  assert.equal(g.$('liveBookSel').value, 'c', 'offenes Buch ist gewaehlt');
  assert.equal(g.$('liveExpiry').value, '24');
  assert.match(g.$('liveBookSel').html(), /&lt;b>Heft/);
  assert.equal(g.$('liveGuestShares').childNodes.length, 2, 'nur aktive Gastlinks');
  g.$('liveBookSel').value = 'b'; g.$('liveBookSel').emit('change');
  button(g, '🔴 Freigabe starten').emit('click'); await settle();
  assert.equal(g.of('create')[0][1].bookId, 'b');
  assert.equal(g.$('liveLink').value, 'https://test.invalid/#share=' + CODE);
  assert.match(g.$('liveMsg').textContent, /Link kopiert/);
  assert.match(g.$('liveHostMeta').textContent, /^Aktiv: 👁 Lesen · läuft ab /);
  assert.match(g.$('liveBar').html(), /display:flex.*Live · 1.*title="Jonas"/);
  assert.equal(g.$('liveStatus').textContent, '🔴 Live (1 online, realtime)');
  g.$('liveMode').value = 'edit'; g.$('liveMode').emit('change'); await settle();
  assert.deepEqual({ ...g.of('patch')[0][2] }, { mode: 'edit' });
  assert.equal(g.$('liveMsg').textContent, 'Modus: ✎ Edit.');
  button(g, 'Zurückziehen').emit('click'); await settle();
  assert.equal(g.of('revoke').length, 1);
  assert.equal(g.$('liveMsg').textContent, 'Freigabe zurückgezogen.');
  assert.match(g.$('liveBar').html(), /display:none/);
  assert.equal(g.FederwerkLive.activeShare(), null);
});

test('Gastlink: Ablaufzeit wird verlangt, Token steht im Fragment, Widerruf je Zeile', async () => {
  const g = open();
  g.FederwerkLive.openDialog('host'); await settle();
  g.$('liveAllowGuest').checked = true; g.$('liveAllowGuest').emit('change');
  g.$('liveExpiry').value = '720'; g.$('liveExpiry').emit('change');
  await g.FederwerkLive.host();
  assert.equal(g.$('liveMsg').textContent, 'Fehler: Gastfreigaben benötigen eine Ablaufzeit bis 7 Tage.');
  assert.equal(g.of('guestCreate').length, 0);
  g.$('liveExpiry').value = '168'; g.$('liveExpiry').emit('change');
  await g.FederwerkLive.host();
  assert.equal(g.$('liveLink').value, 'https://test.invalid/#guest=' + 'T'.repeat(43));
  assert.equal(g.of('create').length, 0);
  button(g, 'Widerrufen').emit('click'); await settle();
  assert.equal(g.of('revoke')[0][1], 'g1');
});

test('Reiter, Hintergrundklick und Code-Feld', async () => {
  const g = open();
  g.FederwerkLive.openDialog('join'); await settle();
  assert.equal(g.$('liveHostPane').attrs.get('style'), 'display:none');
  assert.equal(g.$('liveTabJoin').className, 'mini-button picked');
  g.$('liveCode').value = 'quatsch'; g.$('liveCode').emit('input');
  button(g, '➕ Beitreten'); await g.FederwerkLive.join();
  assert.match(g.$('liveMsg').textContent, /gültigen Share-Code/);
  g.$('liveCode').emit('click');
  assert.match(g.$('liveOverlay').className, /active/, 'Klick im Dialog schliesst nicht');
  g.$('liveOverlay').emit('click');
  assert.doesNotMatch(g.$('liveOverlay').className, /active/);
});

test('Cursor anderer erscheinen als Text, fremde Farben ohne CSS-Einschleusung', async () => {
  const ev = (seq, name, color, payload) => ({ seq, shareId: CODE, userId: 'u' + seq, userName: name, userColor: color, kind: 'cursor', payload: JSON.stringify(payload), createdAt: 1 });
  const g = open({ shareEvents: async (c, after) => ({ items: after ? [] : [ev(1, '<img>', 'red;position:fixed', { nx: 0.25, ny: 2, pageId: 'q' }), ev(2, 'Zoe', '#123456', { nx: 0.5, ny: 0, pageId: 'andere' })] }) });
  await g.FederwerkLive.host(); await g.FederwerkLive._pollOnce();
  const layer = g.$('stage').childNodes[0];
  assert.equal(layer.childNodes.length, 1, 'nur Cursor der gezeigten Seite');
  assert.match(layer.html(), /left:25.0%;top:100.0%.*&lt;img>/);
  assert.doesNotMatch(layer.html() + g.$('liveBar').html(), /position:fixed/);
  assert.match(g.$('liveBar').html(), /Live · 3/);
});

test('direkte SSE-Zeile schiebt den Delta-Cursor nicht an verpassten Events vorbei', async () => {
  let onChange;
  const g = open({
    subscribe: (_channels, _code, fn) => {
      onChange = fn;
      return { es: { readyState: 1, close() {} } };
    },
    shareEvents: async (code, after, limit) => {
      g.calls.push(['events', code, after, limit]);
      return { items: [] };
    },
  });
  await g.FederwerkLive.host();
  onChange({ shareEvent: {
    seq: 11, shareId: CODE, userId: 'remote', userName: 'Ada', userColor: '#123456',
    kind: 'cursor', payload: JSON.stringify({ pageId: 'p', nx: 0.25, ny: 0.5 }), createdAt: 1,
  } });
  await g.FederwerkLive._pollOnce();
  assert.equal(g.of('events').length, 1);
  assert.equal(g.of('events')[0][2], null, 'der Poll holt kleinere Sequenzen weiterhin ab');
});
