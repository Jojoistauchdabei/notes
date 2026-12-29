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

test('Auftraege: eigene Handler, synchrone Antwort, prevent und Fertigmeldung', async () => {
  const log = [], el = document.createElement('div');
  const c = Dom.mount(el, 'palette', null, { 'palette-find': (v) => { log.push(v); return { fold: v, hits: [] }; }, 'palette-scroll'() {} });
  c.send('open', { value: '', docs: [{ id: '1', title: 'Über', fold: 'uber', kind: 'doc' }] });
  assert.deepEqual(log, ['']);
  assert.match(el.html(), /Zuletzt.*Über.*Vorschläge/, 'Antwort ist noch im selben Ereignis da');
  let prevented = 0;
  el.fire('keydown', { key: 'ArrowDown', preventDefault() { prevented++; } });
  el.fire('keydown', { key: 'Tab', preventDefault() { prevented++; } });
  assert.equal(prevented, 1);
  c.close();
  let done = false;
  const d = Dom.start('desktop-update', null, { invoke: () => new Promise((r) => setTimeout(() => { done = true; r({ value: '' }); }, 5)) });
  await d.send('start', { later: '', now: 1 });
  assert.equal(done, true, 'send() wartet auf alle Auftraege');
  d.close();
});

test('Ereignisse waehrend des Anwendens warten, bis der Baum steht', () => {
  const el = document.createElement('div'), c = Dom.mount(el, 'toasts', null, { 'toast-timer'() {} });
  for (const id of ['1', '2', '3']) c.send('show', { id, text: id });
  const cut = el.removeChild;
  // Wie ein Browser: das Entfernen loest mittendrin ein weiteres Ereignis aus.
  el.removeChild = function (n) { el.removeChild = cut; c.send('show', { id: '5', text: '5' }); return cut.call(el, n); };
  c.send('show', { id: '4', text: '4' });
  assert.equal(el.childNodes.map((n) => n.childNodes[0].childNodes[0].nodeValue).join(), '3,4,5');
  c.close();
});

test('Halbe Emoji kippen den Umlauf nicht, Text mit Rueckstrich bleibt', () => {
  const el = document.createElement('div'), c = Dom.mount(el, 'toasts', null, { 'toast-timer'() {} });
  c.send('show', { id: '1', text: 'a\ud83d \\ud83d 😀' });
  assert.match(el.html(), /a\ufffd \\ud83d 😀/);
  c.close();
});
