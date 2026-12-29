const { test } = require('node:test'), assert = require('node:assert/strict');
const { page, settle } = require('./fake-page.cjs');
const print = 'v=0\r\na=fingerprint:sha-256 ' + Array(32).fill('AA').join(':');

test('P2P-Dialog: Code erzeugen, kopieren, Fehler melden, schliessen trennt', async () => {
  const copied = [], closed = [];
  const g = page(['p2pOverlay'], {
    navigator: { onLine: true, clipboard: { writeText: async (t) => { copied.push(t); } } },
    RTCPeerConnection: class { constructor() { this.iceGatheringState = 'complete'; } addEventListener() {} createDataChannel() { return { label: 'federwerk', ordered: true, readyState: 'open', close() { closed.push('kanal'); } }; } async createOffer() { return { type: 'offer', sdp: print }; } async setLocalDescription(d) { this.localDescription = d; } close() { closed.push('pc'); } },
  });
  g.run('p2p-sync');
  g.FederwerkP2P.open();
  assert.equal(g.$('p2pOverlay').className, 'editor-overlay active');
  assert.equal(g.$('p2pStatus').textContent, 'Bereit.');
  g.$('p2pCopyOffer').emit('click'); await settle();
  assert.equal(g.$('p2pStatus').textContent, 'Zuerst einen Code erzeugen.');
  g.$('p2pHostBtn').emit('click'); await settle();
  assert.equal(g.FederwerkP2P.decodeSignal(g.$('p2pOfferOut').value).sdp, print);
  g.$('p2pCopyOffer').emit('click'); await settle();
  assert.deepEqual(copied, [g.$('p2pOfferOut').value]);
  g.$('p2pAnswerIn').value = 'quatsch'; g.$('p2pAnswerIn').emit('input');
  g.$('p2pFinishHost').emit('click'); await settle();
  assert.match(g.$('p2pStatus').textContent, /Präfix fehlt/);
  g.$('p2pStatus').emit('click');
  assert.match(g.$('p2pOverlay').className, /active/);
  g.$('p2pOverlay').emit('click'); await settle();
  assert.equal(g.$('p2pOverlay').className, 'editor-overlay');
  assert.deepEqual(closed, ['kanal', 'pc']);
});
