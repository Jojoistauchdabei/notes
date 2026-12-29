'use strict';
// Run after npm run build with an installed Playwright and Chromium.
// No existing browser profile or configured server is used.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {chromium} = require('playwright');

test('two devices resolve divergent edits through the library and converge', {timeout: 60000}, async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-conflict-'));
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
  async function device(method) {
    const page = await browser.newPage({serviceWorkers:'block', viewport:{width:390,height:844}});
    page.setDefaultTimeout(6000);
    await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.goto(origin);
    await page.evaluate(() => window.federwerkReady);
    await Promise.all([page.waitForEvent('load'), page.evaluate(m => {
      void FederwerkApi[m]('merge@example.org','test-password-123','Merge');
    },method)]);
    await page.evaluate(async () => {
      await window.federwerkReady;
      FederwerkSyncUI.toggleRealtime(false);
      showLibrary();
    });
    await page.waitForFunction(() => !FederwerkSyncUI.running);
    return page;
  }
  const a = await device('register'), b = await device('login');
  async function sync(page) {
    const result = await page.evaluate(async () => {
      const result = await FederwerkSync.syncNow();
      renderLibrary();
      return result;
    });
    assert.deepEqual(result.errors, []);
    return result;
  }
  const values = (page,id) => page.evaluate(id => state.books.find(x => x.id === id).pages.map(p => p.title),id);
  for (const [action, expected] of [
    ['Zusammenführen',['Server','Offline']], ['Lokal übernehmen',['Offline']],
    ['Cloud übernehmen',['Server']], ['Beide behalten',['Server']]
  ]) {
    const id = await a.evaluate(() => {
      const book = newBook('Test');
      state.books.unshift(book);
      persistNow();
      return book.id;
    });
    await sync(a);
    await sync(b);
    for (const [page,title] of [[a,'Server'],[b,'Offline']]) {
      await page.evaluate(({id,title}) => {
        const book = state.books.find(x => x.id === id);
        book.pages[0].title = title;
        book.updatedAt = Date.now();
        persistNow();
      },{id,title});
    }
    await sync(a);
    const conflict = await sync(b);
    assert.equal(conflict.conflictCopies.length,1);
    const copyId = conflict.conflictCopies[0].id;
    await sync(a);
    // Resolve from the device that downloaded the copy without a local registry entry.
    await a.getByRole('button',{name:'Vergleichen und lösen'}).click();
    const dialog = a.locator('dialog.conflict-review');
    assert.match(await dialog.innerText(), /Offline/);
    if (action === 'Cloud übernehmen') {
      await a.evaluate(id => { state.books.find(x => x.id === id).title = 'New edit'; },id);
      await dialog.getByText('Lokal übernehmen',{exact:true}).click();
      assert.match(await dialog.locator('[role=alert]').innerText(), /geändert/);
      assert.equal(await a.evaluate(id => state.books.find(x => x.id === id).title,id),'New edit');
      await dialog.getByText('Schließen',{exact:true}).click();
      await a.getByRole('button',{name:'Vergleichen und lösen'}).click();
    }
    if (action === 'Zusammenführen') {
      await dialog.getByText(action,{exact:true}).click();
      assert.match(await dialog.locator('[role=alert]').innerText(), /prüfen/);
      await dialog.locator('fieldset select').selectOption('both');
    }
    await dialog.getByText(action,{exact:true}).click();
    await dialog.waitFor({state:'detached'});
    await a.evaluate(() => flushLibraryBeforeSwitch());
    await a.reload();
    await a.evaluate(async () => { await window.federwerkReady; showLibrary(); });
    await a.waitForFunction(() => !FederwerkSyncUI.running);
    assert.deepEqual(await values(a,id),expected);
    assert.equal(await a.evaluate(() => liveConflictCopies().length),0);
    await sync(a);
    await sync(b);
    for (const page of [a,b]) {
      assert.deepEqual(await values(page,id),expected);
      assert.equal(await page.evaluate(() => liveConflictCopies().length),0);
      assert.equal(await page.evaluate(id => state.books.some(x => x.id === id),copyId),action === 'Beide behalten');
      if (action === 'Beide behalten') assert.deepEqual(await values(page,copyId),['Offline']);
      const idle = await sync(page);
      assert.equal(idle.pushed + idle.pulled + idle.downloaded + idle.deleted,0);
    }
  }
});
