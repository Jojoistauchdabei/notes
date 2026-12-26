// Optional: NODE_PATH pointing to Playwright, Chromium installed. No build needed.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'fw-pair-'));
Object.assign(process.env, { FW_DATA_DIR: tmp, FW_FILES_DIR: tmp+'/files', FW_ARCHIVE_DIR: tmp+'/archive',
  FW_HOST: '127.0.0.1', FW_PUBLIC_URL: '', FW_FORCE_SECURE: '0', FW_APP_DIR: tmp });
const { server } = require('../index');
let browser;
async function run() {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ['--disable-background-networking'] });
  async function client(id) {
    const page = await browser.newPage();
    page.setDefaultTimeout(7000);
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== base) return route.abort();
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body:
        '<div id="p2pOverlay"></div><div id="p2pStatus"></div>' +
        ['OfferOut','OfferIn','AnswerIn','AnswerOut'].map(k => '<textarea id="p2p'+k+'"></textarea>').join('') });
      return route.continue();
    });
    await page.goto(base);
    for (const script of ['api','store','p2p-sync']) await page.addScriptTag({path:path.resolve(__dirname,'../../js/'+script+'.js')});
    await page.evaluate(id => {
      window.state = {books:[{id,title:'private-'+id,updatedAt:1,pages:[{handwriting:'ink-'+id}]}],folders:[]};
      window.wire = [];
      const send = RTCDataChannel.prototype.send;
      RTCDataChannel.prototype.send = function(raw) {
        const msg = JSON.parse(raw);
        if (msg.t === 'ready' && window.attack === 'revoked') {
          FederwerkApi.logout().then(() => { wire.push(msg); send.call(this,raw); });
          return;
        }
        if (msg.t === 'challenge') {
          if (window.attack === 'change') {
            window.dispatchEvent(new Event('federwerk:account-change'));
            return;
          }
          window.challenge = msg.value;
          if (window.attack === 'logout') {
            FederwerkApi.logout().then(() => window.dispatchEvent(new Event('federwerk:account-change')));
            return;
          }
          if (window.attack === 'hello') raw = JSON.stringify({t:'hello',account:'forged',manifest:[],folders:[]});
          if (window.attack === 'req') raw = JSON.stringify({t:'req',ids:['A']});
          if (window.attack === 'replay') raw = JSON.stringify({t:'challenge',value:window.old});
        }
        wire.push(JSON.parse(raw));
        return send.call(this,raw);
      };
    },id);
    return page;
  }
  const a = await client('A'), b = await client('B');
  const register = (p,name) => p.evaluate(n => FederwerkApi.register(n+'@example.org','test-password-123',n), name);
  const login = () => b.evaluate(() => FederwerkApi.login('alpha@example.org','test-password-123'));
  await register(a,'alpha');
  const invitation = await a.evaluate(async () => (await FederwerkApi.guestWebCreate({
    bookId:'web1',title:'Test',source:'<b>shared</b>',revision:1,expiresAt:Date.now()+3600000
  })).invitationToken);
  assert.equal(await b.evaluate(async invitationToken => {
    const {token} = await FederwerkApi.call('POST','/api/guest/join',{invitationToken});
    return (await FederwerkApi.guestWebContent(token)).source;
  },invitation),'<b>shared</b>');
  console.log('PASS isolated guest link');
  async function pair(mode) {
    for (const p of [a,b]) await p.evaluate(() => { FederwerkP2P.close(); wire.length=0; p2pStatus.textContent=''; });
    const offer = await a.evaluate(async () => { await FederwerkP2P.hostOffer(); return p2pOfferOut.value; });
    const answer = await b.evaluate(async ([code,mode]) => {
      window.attack=mode; p2pOfferIn.value=code; await FederwerkP2P.join(); return p2pAnswerOut.value;
    },[offer,mode]);
    await a.evaluate(async code => { p2pAnswerIn.value=code; await FederwerkP2P.finishHost(); },answer);
    for (const p of [a,b]) {
      await p.waitForFunction(ok => ok ? p2pStatus.textContent.startsWith('Abgleich abgeschlossen') :
        /beendet|geschlossen/.test(p2pStatus.textContent), mode==='same').catch(async err => {
          throw Error(mode+' '+JSON.stringify(await p.evaluate(()=>[p2pStatus.textContent,wire.map(m=>m.t)]))+err);
        });
      const {frames,books} = await p.evaluate(()=>({frames:wire,books:state.books}));
      if (mode==='same') {
        assert.deepEqual(books.map(x=>x.pages[0].handwriting).sort(),['ink-A','ink-B']);
      } else {
        assert.equal(books.length,1);
        assert.ok(frames.every(m=>m.t==='challenge' || m.t==='ready' || (p===b && m.t===mode)));
        assert.doesNotMatch(JSON.stringify(frames),/private-|ink-/);
      }
    }
    console.log('PASS',mode);
  }
  await b.context().setOffline(true);
  assert.equal(await b.evaluate(async () => {
    await GrimoireStore.init();
    state.books[0].title='private-offline';
    await GrimoireStore.saveNow(state);
    return (await GrimoireStore.init()).books[0].title;
  }), 'private-offline');
  await assert.rejects(b.evaluate(() => FederwerkP2P.hostOffer()), /Online-Anmeldung/);
  console.log('PASS offline edit and reload, P2P disabled');
  await b.context().setOffline(false);
  await pair('anonymous');
  await register(b,'beta');
  await pair('foreign');
  await b.evaluate(()=>{window.old=challenge;});
  await login();
  for (const mode of ['hello','req','replay','change','logout']) await pair(mode);
  await login();
  await pair('revoked');
  await login();
  await pair('same');
}
run().catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{
  await browser?.close();
  server.close();
  require('../db').closeAll();
  fs.rmSync(tmp,{recursive:true,force:true});
});
