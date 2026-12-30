const test = require('node:test'), assert = require('node:assert'), path = require('path');
test('Antwortzeit reist mit der naechsten kleinen Anfrage, sonst nie', async () => {
  const seen = [], before = globalThis.fetch;
  globalThis.fetch = async (url, o) => { seen.push([url, o.headers['X-Federwerk-Ping']]); await new Promise(r => setTimeout(r, 15)); return new Response('{"items":[]}', { headers: { 'content-type': 'application/json' } }); };
  try {
    const api = require(path.join(__dirname, '../js/api.js'));
    await api.ping(); await api.shareList?.(); await api.call('GET', '/api/docs'); await api.shareEvents('sabc', 0); await api.guestEvents('t', 0);
    assert.deepEqual(seen.map(s => s[0].split('?')[0]), ['/api/ping', '/api/ping', '/api/docs', '/api/shares/sabc/events', '/api/guest/events']);
    assert.equal(seen[0][1], undefined); assert.equal(seen[2][1], undefined);
    for (const i of [1, 3, 4]) assert.ok(+seen[i][1] >= 10 && +seen[i][1] < 5000, String(seen[i]));
  } finally { globalThis.fetch = before; }
});
