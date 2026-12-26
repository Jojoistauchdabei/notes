'use strict';
// Run after scripts/build-dist.js with an installed Playwright and Chromium.
// No existing browser profile or configured server is used.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {chromium} = require('playwright');

test('legacy import is explicit, isolated, atomic and repeatable', {timeout: 35000}, async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-legacy-'));
  Object.assign(process.env, {
    FW_APP_DIR:process.env.FW_TEST_APP_DIR || path.resolve(__dirname,'../..'),
    FW_DATA_DIR:tmp, FW_FILES_DIR:path.join(tmp,'files'), FW_ARCHIVE_DIR:path.join(tmp,'archive'),
    FW_SESSION_SECRET:'test-only'
  });
  const {server} = require('../index.js');
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  t.after(async () => {
    await browser.close();
    server.close();
    server.closeAllConnections();
    require('../db.js').closeAll();
    fs.rmSync(tmp,{recursive:true,force:true});
  });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const page = await browser.newPage({viewport:{width:820,height:1180}, hasTouch:true, serviceWorkers:'block'});
  page.setDefaultTimeout(5000);
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.goto(origin);
  const ready = () => page.evaluate(async () => {
    await window.federwerkReady;
    FederwerkSyncUI.toggleRealtime(false);
  });
  const register = async name => {
    await Promise.all([page.waitForEvent('load'), page.evaluate(n => {
      void FederwerkApi.register(n+'@example.org','test-password-123',n);
    },name)]);
    await ready();
  };
  const button = id => page.locator('#legacy'+id).tap();
  const next = async () => {
    await button('Next');
    await page.waitForFunction(() => !document.getElementById('legacyStatus').textContent.includes('geprüft'));
  };
  const boxes = page.locator('#legacyList input');
  const titles = () => page.evaluate(() => state.books.map(b => b.title));
  const preview = async () => {
    await page.evaluate(() => openSettingsPage());
    await button('Open');
    await next();
  };
  await ready();
  await page.evaluate(() => {
    const bad = newBook('Missing');
    bad.pages[0].bg = 'blob:missing';
    localStorage.setItem('grimoire-dnd-v1', JSON.stringify({books:[newBook('Private'),bad]}));
  });
  await preview();
  assert.equal(await boxes.count(),2);
  await boxes.first().check();
  assert.equal(await page.isDisabled('#legacyNext'),true);
  await button('Cancel');
  assert.deepEqual(await titles(),[]);
  await preview();
  await boxes.first().check();
  await boxes.last().check();
  await page.check('#legacyCheck');
  await next();
  assert.deepEqual(await titles(),[]);
  assert.match(await page.innerText('#legacyStatus'),/Bild fehlt/);
  await boxes.last().uncheck();
  assert.equal(await page.isChecked('#legacyCheck'),false);
  await page.check('#legacyCheck');
  await next();
  await page.reload();
  await ready();
  await preview();
  await boxes.first().check();
  await page.check('#legacyCheck');
  await next();
  assert.deepEqual(await titles(),['Private']);
  await register('alice');
  await preview();
  assert.equal(await boxes.count(),0);
  await button('Cancel');
  await page.evaluate(() => localStorage.setItem('federwerkSyncOwnerV1',
    JSON.stringify(JSON.stringify([location.origin,FederwerkScope.id]))));
  await preview();
  assert.equal(await boxes.count(),2);
  await register('bob');
  await preview();
  assert.equal(await boxes.count(),0);
  assert.deepEqual(await titles(),[]);
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('grimoire-dnd-v1')).books.length),2);
});
