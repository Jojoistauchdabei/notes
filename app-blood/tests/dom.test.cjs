const { test } = require('node:test'), assert = require('node:assert/strict');
const { document } = require('./fake-dom.cjs'), Dom = require('../host/dom.js');

test('Bauteil haengt sich ein, aendert nur Noetiges und fuehrt Auftraege aus', async () => {
  let asked = 0;
  Dom.handle('session', async () => { asked++; return { authed: true }; });
  const el = document.createElement('div'), c = Dom.mount(el, 'sync-status');
  assert.match(el.html(), /data-sync-state="checking".*<span>○<\/span><b>Sync-Status wird geprüft<\/b>/);
  const bold = el.childNodes[1];
  c.send('account', null);
  await new Promise((r) => setTimeout(r));
  assert.equal(asked, 1);
  assert.match(el.html(), /ready.*Am Server angemeldet/);
  assert.equal(el.childNodes[1], bold, 'Knoten bleibt erhalten');
  c.send('sync', { state: 'error', error: '<img onerror=x>' });
  assert.match(el.html(), /<small>&lt;img onerror=x><\/small>/, 'fremder Text bleibt Text');
  c.send('sync', { state: 'success', time: '10:15' });
  assert.match(el.html(), /Zuletzt: 10:15/);
  c.send('net', { online: false });
  assert.match(el.html(), /Offline/);
  c.close();
  assert.equal(el.childNodes.length, 0);
  assert.throws(() => Dom.mount(el, 'gibt-es-nicht'));
});
