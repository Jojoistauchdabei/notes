/* Gezielte IServ-Ablaeufe, in beiden Fassungen mit denselben Erwartungen; danach Zeitmessung. */
const assert = require('node:assert/strict'), T = require('./browser-ui.cjs');
const index = T.read(T.repo, 'index.html'), at = index.indexOf('id="setIserv"');
const body = T.cut(index.slice(index.lastIndexOf('<section', at)), '<section') + '<div id="libraryHeading"></div><div id="folderTrail"></div><div id="libraryGrid"></div>';
const SDK = `window.FederwerkMatrixSdk={createClient:()=>({initRustCrypto:async()=>{},once:(n,f)=>setTimeout(()=>f('PREPARED')),startClient:async()=>{},stopClient(){log.push('stop')},
 getCrypto:()=>({isEncryptionEnabledInRoom:async r=>{await window.hold;return r==='!geheim'}}),decryptEventIfNeeded:async()=>{},
 getRoom:()=>({getLiveTimeline:()=>({getEvents:()=>events.map(c=>({getType:()=>'m.room.message',getSender:()=>'@a:s',getContent:()=>c,getTs:()=>1,getId:()=>c.body}))})}),
 uploadContent:async()=>({content_uri:'mxc://neu/1'}),sendEvent:async(r,t,c)=>log.push('geheim '+r+' '+c.body)})}`;
const setup = () => {
  const Real = Date; window.now = 1e12; window.Date = class extends Real { constructor(...a) { if (a.length) super(...a); else super(window.now); } static now() { return window.now; } };
  window.log = []; window.timers = []; window.setInterval = (f) => timers.push(f); window.libraryMode = ''; window.libraryPage = () => {}; window.renderLibrary = () => {}; window.openIservSettings = () => {};
  window.reachable = true; window.checks = 0; window.lists = 0;
  window.events = [{ msgtype: 'm.text', body: 'Klartext <b>' }, { msgtype: 'm.image', body: 'gut', info: { mimetype: 'image/gif' }, file: { url: 'mxc://a/gut' } }, { msgtype: 'm.image', body: 'schlecht', file: { url: 'mxc://a/schlecht' } }];
  window.FederwerkMatrixAttachment = { encryptAttachment: async (b) => ({ data: b, info: { v: 'v2' } }), decryptAttachment: async (b, f) => { if (f.url.endsWith('schlecht')) throw new Error('x'); return b; } };
  window.federwerkPageImageBase64 = async () => ({ filename: 'Heft.jpg', mime: 'image/jpeg', base64: 'eA==' });
  window.FederwerkApi = {
    iservConfig: async (c) => { if (c) checks++; return { connected: true, server: 'https://s.de', username: 'anna', messengerConnected: true, addressAvailable: !c || reachable }; },
    iservDisconnect: async () => ({}), iservMatrixSession: async () => ({ baseUrl: 'x', userId: 'u', accessToken: 't' }),
    iservList: async (area, o) => { lists++; if (area === 'messages') return { content: o.room ? { chunk: [], roomEncryption: o.room === '!geheim' ? 'encrypted' : 'unencrypted' } : { rooms: { join: {} } } }; if (area === 'tasks') return { content: '' }; return { content: area === 'email' ? { messages: [] } : { data: window.big || [] } }; },
    iservSendMessage: async (r, t, a) => log.push('offen ' + r + ' ' + t + ' ' + (a ? a.filename : '-')),
  };
};
(async () => {
  const browser = await T.launch(), times = {};
  await Promise.all(['original', 'blood'].map(async (which) => {
    const start = async () => {
      const page = await (await browser.newContext()).newPage();
      page.on('pageerror', (e) => { console.log(which, e.stack); process.exitCode = 1; });
      await page.route('**/*', (r) => { const u = r.request().url(); return u === 'http://fw.test/' ? r.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' + body }) : /matrix-sdk/.test(u) ? r.fulfill({ contentType: 'text/javascript', body: SDK }) : /encrypted-media/.test(u) ? r.fulfill({ contentType: 'image/gif', body: Buffer.from('R0lGODlhAQABAAAAACH5BAEAAAAALAAAAAABAAEAAAIBAAA=', 'base64') }) : r.abort(); });
      await page.goto('http://fw.test/'); await page.evaluate(setup);
      await page.evaluate(() => Object.defineProperty(document, 'readyState', { get: () => 'loading' }));
      if (which === 'original') await page.addScriptTag({ content: T.read(T.repo, 'js/iserv.js') }); else await T.blood(page, 'iserv.js');
      await page.evaluate(() => document.dispatchEvent(new Event('DOMContentLoaded'))); await page.waitForTimeout(60);
      return page;
    };
    const say = (page, text) => page.evaluate((t) => { const f = document.getElementById('iservMessageForm'); f.elements.message.value = t; f.dispatchEvent(new Event('submit', { cancelable: true })); }, text);

    let page = await start();
    await page.evaluate(() => FederwerkIserv.open('messages', '!geheim')); await page.waitForTimeout(150);
    const chat = await page.evaluate(() => [...document.querySelectorAll('.iserv-chat-message')].map((m) => m.querySelector('p').textContent + '|' + (m.querySelector('img')?.src.slice(0, 5) || '')));
    assert.deepEqual(chat, ['schlecht|', 'gut|blob:', 'Klartext <b>|'], which);
    await page.evaluate(() => document.querySelector('[data-attach-page]').click()); await page.evaluate(() => [...document.querySelectorAll('dialog button')].find((b) => /Aktuelle/.test(b.textContent)).click()); await page.waitForTimeout(40);
    await say(page, 'Hallo'); await page.waitForTimeout(100);
    assert.deepEqual(await page.evaluate(() => log), ['geheim !geheim Hallo\nHeft.jpg'], which);
    assert.equal(await page.evaluate(() => document.querySelector('#iservMessageForm input').value), '', which);

    // Raumwechsel, waehrend die Verschluesselung noch geprueft wird: Empfaenger bleibt, neue Ansicht auch.
    page = await start();
    await page.evaluate(() => FederwerkIserv.open('messages', '!eins')); await page.waitForTimeout(80);
    await page.evaluate(() => { window.hold = new Promise((r) => { window.release = r; }); });
    await say(page, 'Erste'); await say(page, 'Doppelt'); await page.evaluate(() => FederwerkIserv.open('messages', '!zwei')); await page.waitForTimeout(80);
    await page.evaluate(() => { document.querySelector('#iservMessageForm input').value = 'Entwurf'; release(); }); await page.waitForTimeout(80);
    assert.deepEqual(await page.evaluate(() => log), ['offen !eins Erste -'], which);
    assert.equal(await page.evaluate(() => document.querySelector('#iservMessageForm input').value), 'Entwurf', which);

    // Kontowechsel beim Senden: nichts geht hinaus.
    page = await start();
    await page.evaluate(() => FederwerkIserv.open('messages', '!eins')); await page.waitForTimeout(80);
    await page.evaluate(() => { window.hold = new Promise((r) => { window.release = r; }); }); await say(page, 'Geheim'); await page.waitForTimeout(60);
    await page.evaluate(() => { FederwerkIserv.disconnect(); release(); }); await page.waitForTimeout(80);
    assert.deepEqual(await page.evaluate(() => log.filter((x) => x !== 'stop')), [], which);

    // Adresse weg: fuenf Minuten Ruhe, "Jetzt erneut pruefen" geht sofort.
    page = await start();
    const tick = (s) => page.evaluate((ms) => { now += ms * 1000; timers.forEach((f) => f()); return new Promise((r) => setTimeout(() => r(checks), 40)); }, s);
    const before = await page.evaluate(() => { reachable = false; return checks; });
    assert.equal(await tick(61), before + 1, which); assert.equal(await tick(61), before + 1, which); assert.equal(await tick(240), before + 2, which);
    assert.match(await page.evaluate(() => iservStatus.textContent), /nicht erreichbar.*Jetzt erneut prüfen/, which);
    await page.evaluate(() => { reachable = true; iservStatus.querySelector('button').click(); }); await page.waitForTimeout(60);
    assert.match(await page.evaluate(() => iservStatus.textContent), /wieder erreichbar/, which);

    times[which] = await page.evaluate(async () => {
      window.big = Array.from({ length: 200 }, (_, i) => ({ id: btoa('Files/a/Heft ' + i + '.pdf'), name: 'Heft ' + i + '.pdf', type: { id: 'File' }, date: { display: '1.1.' } }));
      const all = []; for (let i = 0; i < 12; i++) { localStorage.clear(); const t = performance.now(); await FederwerkIserv.open('folders'); all.push(performance.now() - t); }
      return all.sort((a, b) => a - b)[6].toFixed(1) + ' ms';
    });
  }));
  await browser.close();
  console.log('Ablaeufe gleich; Ordner mit 200 Dateien oeffnen:', JSON.stringify(times));
})().catch((e) => { console.log(String(e.stack).slice(0, 900)); process.exit(1); });
