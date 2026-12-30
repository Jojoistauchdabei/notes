'use strict';
// node --test tests/two-tabs-browser.cjs (Playwright + Chromium; FW_BROWSER=webkit für WebKit).
// Normale App, zwei echte Tabs, leeres Profil, nur erfundene Dokumente, kein Netz.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const engine = process.env.FW_BROWSER || 'chromium';
const root = process.env.FW_TEST_APP_DIR || path.resolve(__dirname, '..');
const origin = 'http://127.0.0.1:48271';

async function profile(t) {
  const browser = await require('playwright')[engine].launch({ executablePath: engine === 'chromium' ? process.env.CHROMIUM_PATH : undefined });
  t.after(() => browser.close());
  const context = await browser.newContext({ serviceWorkers: 'block', reducedMotion: 'reduce' }), errors = [];
  t.after(() => assert.deepEqual(errors, []));
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    const file = path.join(root, url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname));
    if (url.origin !== origin || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return route.abort();
    return route.fulfill({ path: file });
  });
  return async () => {
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(origin);
    await page.evaluate(() => window.federwerkReady);
    return page;
  };
}
const seed = page => page.evaluate(async () => {
  state.books = ['Heft', 'Archiv'].map((title, i) => ({ id: 'b' + i, title, kind: 'notebook', paper: '', updatedAt: 1, folderId: null, pages: [{ id: 'p' + i, strokes: [], texts: [], images: [], bg: null }] }));
  state.folders = [];
  persistNow(); await flushLibraryBeforeSwitch();
});
// Beide Tabs warten auf dieselbe Uhrzeit, damit sie wirklich gleichzeitig speichern.
const write = (page, id, text, at, stamp) => page.evaluate(async ([id, text, at, stamp]) => {
  while (Date.now() < at) await new Promise(r => setTimeout(r, Math.max(0, at - Date.now() - 2)));
  const b = state.books.find(k => k.id === id);
  b.pages[0].texts.push({ id: text, x: .1, y: .1, html: text });
  b.updatedAt = stamp || Date.now();
  persistNow(); await flushLibraryBeforeSwitch();
}, [id, text, at, stamp]);
const texts = page => page.evaluate(() => state.books.map(b => [/\(Konflikt /.test(b.title) ? 'Kopie' : b.title, b.pages[0].texts.map(t => t.html).join()].join(':')).sort());
const settled = () => new Promise(r => setTimeout(r, 700));

for (const same of [false, true]) test('dasselbe Dokument gleichzeitig in zwei Tabs, ' + (same ? 'gleicher' : 'eigener') + ' Zeitstempel', async t => {
  const open = await profile(t), a = await open();
  await seed(a);
  const b = await open();
  for (let round = 0; round < 6; round++) {
    const at = Date.now() + 120, stamp = same ? at : 0;
    await Promise.all([write(a, 'b0', 'a' + round, at, stamp), write(b, 'b0', 'b' + round, at, stamp)]);
    await settled();
  }
  const [x, y] = [await texts(a), await texts(b)];
  assert.deepEqual(x, y, 'beide Tabs zeigen denselben Stand');
  assert.ok(x.some(k => k.startsWith('Kopie:')), 'Konflikt ist als Kopie sichtbar');
  assert.equal(x.length, 2 + 6, 'eine Kopie je Konflikt');
  await a.evaluate(() => showLibrary());
  assert.match(await a.locator('body').innerText(), /Konflikt-Kopie/, 'Hinweis in der Bibliothek');
  await a.close(); await b.close();
  const after = await texts(await open());
  assert.deepEqual(after, x, 'nach Neuladen unverändert');
  const all = after.join();
  for (let i = 0; i < 6; i++) for (const k of ['a', 'b']) assert.ok(all.includes(k + i), k + i + ' fehlt: ' + all);
});

test('verschiedene Dokumente gleichzeitig: keine Kopie, nichts verloren', async t => {
  const open = await profile(t), a = await open();
  await seed(a);
  const b = await open();
  for (let i = 0; i < 6; i++) { const at = Date.now() + 120; await Promise.all([write(a, 'b0', 'a' + i, at), write(b, 'b1', 'b' + i, at)]); }
  await a.close(); await b.close();
  assert.deepEqual(await texts(await open()), ['Archiv:b0,b1,b2,b3,b4,b5', 'Heft:a0,a1,a2,a3,a4,a5']);
});

test('gleichzeitig gespeichert, danach laden beide Tabs neu', async t => {
  const open = await profile(t), a = await open();
  await seed(a);
  const b = await open(), at = Date.now() + 150;
  await Promise.all([write(a, 'b0', 'aa', at).then(() => a.reload()), write(b, 'b0', 'bb', at).then(() => b.reload())]);
  for (const page of [a, b]) await page.evaluate(() => window.federwerkReady);
  await settled();
  for (const page of [a, b, await open()]) assert.deepEqual((await texts(page)).map(k => k.replace(/aa|bb/, '*')), ['Archiv:', 'Heft:*', 'Kopie:*']);
});

test('ein Tab lädt sofort nach dem Ändern neu, der andere ist offen', async t => {
  const open = await profile(t), a = await open();
  await seed(a);
  const b = await open();
  await write(b, 'b1', 'bb', 0); await settled();
  await a.evaluate(() => { const k = state.books.find(x => x.id === 'b0'); k.pages[0].texts.push({ id: 'aa', x: .1, y: .1, html: 'aa' }); k.updatedAt = Date.now(); persistNow(); window.vorher = true; setTimeout(() => location.reload()); });
  await a.waitForFunction(() => !window.vorher && window.federwerkReady); await a.evaluate(() => window.federwerkReady); await settled();
  await b.evaluate(() => persistNow()); await settled();
  await a.close(); await b.close();
  assert.deepEqual(await texts(await open()), ['Archiv:bb', 'Heft:aa']);
});

test('Office: jede getippte Zeile übersteht Autospeichern und Neuladen', async t => {
  const open = await profile(t), page = await open();
  const id = await page.evaluate(async () => {
    const b = newBook('Aufsatz');
    b.office = { kind: 'doc', blocks: [{ id: 'h', type: 'h1', html: '' }, { id: 'p', type: 'p', html: '' }] };
    state.books.push(b); FederwerkOfficeWriter.openBook(b.id);
    return b.id;
  });
  for (const [block, lines] of [['h', ['Titel', 'Unterzeile']], ['p', ['Erste <Zeile> & mehr', 'Zweite', 'Dritte']]]) {
    await page.locator(`#officeBlocks [data-block-id="${block}"]`).click();
    for (const [i, line] of lines.entries()) { if (i) await page.keyboard.press('Enter'); await page.keyboard.type(line); }
    await page.waitForTimeout(900);
  }
  const read = p => p.evaluate(id => state.books.find(b => b.id === id).office.blocks.map(b => {
    const d = document.createElement('div'); d.innerHTML = b.html; return b.type + ':' + d.textContent;
  }), id);
  const want = ['h1:Titel', 'p:Unterzeile', 'p:Erste <Zeile> & mehr', 'p:Zweite', 'p:Dritte'];
  assert.deepEqual(await read(page), want);
  const ids = await page.evaluate(id => state.books.find(b => b.id === id).office.blocks.map(b => b.id), id);
  assert.equal(new Set(ids).size, ids.length, 'eindeutige Block-IDs');
  await page.reload(); await page.evaluate(() => window.federwerkReady);
  assert.deepEqual(await read(page), want);
});
