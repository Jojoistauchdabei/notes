/* Die Editoren in der zusammengebauten App: schreiben, neu laden, weiterlesen; Schutz der Vorschau;
 * Gastseite. Nur leeres Profil, kein Netz.  FW_TEST_APP_DIR=.repo prueft das Original. */
const { test } = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), path = require('path');
const T = require('./browser-ui.cjs'), root = path.resolve(process.env.FW_TEST_APP_DIR || path.join(__dirname, '../build/app')), origin = 'http://localhost:48263';
async function open(t, url = '/', init) {
  const browser = await T.launch(); t.after(() => browser.close());
  const page = await (await browser.newContext({ viewport: { width: 1366, height: 850 }, serviceWorkers: 'block' })).newPage(); page.setDefaultTimeout(6000);
  const errors = []; // Playwrights eigener Service-Worker-Riegel scheitert im abgeschirmten Rahmen; das ist kein App-Fehler.
  page.on('pageerror', (e) => { if (!/Service worker is disabled/.test(e.message)) errors.push(e.message); }); t.after(() => assert.deepEqual(errors, []));
  await page.route('**/*', (r) => { const u = new URL(r.request().url()), f = path.join(root, u.pathname === '/' ? 'index.html' : u.pathname); return u.origin === origin && fs.statSync(f, { throwIfNoEntry: false })?.isFile() ? r.fulfill({ path: f }) : r.abort(); });
  if (init) await page.addInitScript(init);
  await page.goto(origin + url); await page.evaluate(() => window.federwerkReady); return page;
}
const saved = (page) => page.evaluate(async () => { persistNow(); await lastLibraryWrite; });
test('Writer: Getipptes ueberlebt Autosave und Neuladen, der Cursor bleibt stehen', async (t) => {
  const page = await open(t); 
  // Textdokumente oeffnet die App in WordCraft; den Writer erreicht man ueber openBook (Sync, IServ).
  await page.evaluate(() => { const b = FederwerkOfficeDoc.create('doc', 'T'); state.books.unshift(b); FederwerkOfficeWriter.openBook(b.id); });
  await page.locator('#officeBlocks .fw-office-block').click();
  await page.keyboard.type('Erste Zeile'); await page.keyboard.press('Enter'); await page.keyboard.type('zweite '); await page.waitForTimeout(700);
  await page.keyboard.press('Control+b'); await page.keyboard.type('fett'); await page.waitForTimeout(700); await page.keyboard.type('er');
  assert.equal(await page.locator('[data-fw-office-cmd=bold]').getAttribute('class'), 'fw-office-btn is-active');
  await page.keyboard.press('Control+s'); await saved(page);
  const id = await page.evaluate(() => state.openOfficeId); await page.reload(); await page.evaluate(() => window.federwerkReady);
  await page.evaluate((x) => FederwerkOfficeWriter.openBook(x), id);
  assert.equal((await page.locator('#officeBlocks').innerText()).replace(/\s+/g, ' ').trim(), 'Erste Zeile zweite fetter');
});
test('HTML-Editor: Quelltext bleibt, die Vorschau ist abgeschirmt', async (t) => {
  const page = await open(t); await page.evaluate(() => createOfficeDoc('web'));
  const area = page.getByRole('textbox', { name: 'HTML-Quelltext' });
  const html = '<output id="o"></output><script>let x;try{parent.document.body;x="offen"}catch(e){x="gesperrt"}document.getElementById("o").textContent=x+"|"+origin</script>';
  await area.fill(html); await area.press('Control+Home'); await page.keyboard.type('<i>'); await page.waitForTimeout(500); await page.keyboard.type('a');
  assert.equal(await area.inputValue(), '<i>a' + html); assert.equal(await area.evaluate((e) => e.selectionStart), 4);
  await page.getByRole('button', { name: 'Vorschau starten' }).click();
  assert.equal(await page.locator('.fw-web-preview > iframe').getAttribute('sandbox'), 'allow-scripts');
  await page.frameLocator('.fw-web-preview > iframe').frameLocator('iframe').getByText('gesperrt|null').waitFor();
  await saved(page); const id = await page.evaluate(() => state.openOfficeId); await page.reload(); await page.evaluate(() => window.federwerkReady); await page.evaluate((x) => openBookView(x), id);
  assert.equal(await area.inputValue(), '<i>a' + html); assert.equal(await page.locator('.fw-web-preview iframe').count(), 0);
});
test('Textbox: Rich, Markdown und zurueck, dann uebernehmen', async (t) => {
  const page = await open(t);
  await page.evaluate(() => { const b = newBook('T'), p = newPage(); p.texts.push({ id: 'x', x: 10, y: 10, w: 200, h: 80, html: '' }); b.pages = [p]; state.books.push(b); openBookView(b.id); openTextEditorForBox('x', 'Straße'); });
  await page.waitForTimeout(120); await page.keyboard.type('Hallo '); await page.keyboard.press('Control+e'); await page.waitForTimeout(120);
  await page.keyboard.press('Control+End'); await page.keyboard.type(' **Welt**'); await page.keyboard.press('Control+e'); await page.waitForTimeout(120); await page.keyboard.press('Control+Enter');
  assert.match(await page.evaluate(() => state.books.flatMap((b) => b.pages).flatMap((q) => q.texts)[0].html), /Hallo.*<(strong|b)>Welt/);
  assert.equal(await page.locator('#editorTargetTitle').textContent(), 'STRASSE');
});
test('Markdown-Seite: erstes Blatt, Aenderung bleibt nach dem Neuladen', async (t) => {
  const page = await open(t, '/md.html'); await page.locator('#mdDocList [data-id]').first().waitFor();
  assert.equal(await page.locator('.md-doc-title').first().textContent(), 'Willkommen im Markdown-Editor');
  await page.locator('#mdModeSource').click(); await page.locator('#mdSource').fill('# Neu\n\nText'); await page.waitForTimeout(1000); await page.reload();
  await page.locator('#mdDocList [data-id]').first().waitFor(); await page.locator('#mdModeSource').click();
  assert.equal(await page.locator('#mdSource').inputValue(), '# Neu\n\nText');
});
test('Gastseiten: ohne gueltigen Link gesperrt, der Token verlaesst die Adresszeile', async (t) => {
  for (const [file, join, status] of [['/guest-web.html', '#guestWebJoin', '#guestWebStatus'], ['/shared-office.html', '#sharedJoin', '#sharedStatus']]) {
    const page = await open(t, file + '#guest=' + 'A'.repeat(43));
    assert.equal(new URL(page.url()).hash, ''); await page.locator(join).click();
    await page.waitForFunction((s) => /nicht erreichbar|Verbindung fehlgeschlagen/.test(document.querySelector(s).textContent), status);
    const other = await open(t, file + '#guest=kurz'); assert.match(await other.locator(status).textContent(), /Kein gültiger/);
  }
});
