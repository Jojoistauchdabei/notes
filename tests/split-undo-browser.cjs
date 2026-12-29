'use strict';
// node --test tests/split-undo-browser.cjs (Playwright + Chromium; FW_BROWSER=webkit für WebKit).
// Nur synthetische Bücher in einem leeren Profil, kein Server, keine Netzwerkabrufe.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const engine = process.env.FW_BROWSER || 'chromium';
const browserType = require('playwright')[engine];

async function fixture(t) {
  const browser = await browserType.launch({ executablePath: engine === 'chromium' ? process.env.CHROMIUM_PATH : undefined });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1366, height: 850 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, []));
  const root = process.env.FW_TEST_APP_DIR || path.resolve(__dirname, '..');
  const origin = 'http://127.0.0.1:48262';
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    const file = path.join(root, url.pathname === '/' ? 'index.html' : url.pathname);
    if (url.origin !== origin || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return route.abort();
    return route.fulfill({ path: file });
  });
  await page.goto(origin);
  const id = await page.evaluate(async () => {
    await window.federwerkReady;
    if (state.books.length) throw Error('Expected blank profile');
    const book = newBook('Synthetisch');
    book.pages.push(newPage(), newPage());
    book.pages.forEach((p, i) => { p.title = 'P' + (i + 1); });
    state.books.push(book);
    persistNow();
    libraryPage('files');
    await lastLibraryWrite;
    return book.id;
  });
  await page.locator('#libraryGrid [data-book-id="' + id + '"]').click();
  await page.keyboard.press('Control+Shift+b'); // einziges Buch: beide Bereiche zeigen es
  const settle = () => page.waitForTimeout(250); // Nachscrollen kann den Bereich wechseln.
  const focus = async side => { await settle(); await page.keyboard.press('Control+Alt+Arrow' + side); };
  const click = async selector => { await page.locator(selector).first().click(); };
  return { page,
    // Titel und Strichzahl je Seite, z.B. "P1:0 P2:1 neu:0"
    pages: () => page.evaluate(() => state.books[0].pages.map(p => (p.title || 'neu') + ':' + p.strokes.length).join(' ')),
    content: () => page.evaluate(() => JSON.stringify(state.books[0].pages)),
    undo: async side => { await focus(side); await click('.ink-history button:first-child'); },
    redo: async side => { await focus(side); await click('.ink-history button:last-child'); },
    async addPage(side) {
      await focus(side);
      await page.getByRole('button', { name: /Seite hinzufügen/ }).filter({ visible: true }).nth(side === 'Left' ? 0 : 1).click();
      await page.getByRole('button', { name: 'Leere Seite hinzufügen' }).click();
    },
    async addTemplate(side) {
      await focus(side);
      await click((side === 'Left' ? '#pageRail' : '#pageRailB') + ' .page-thumb--template');
    },
    async draw(side, nth) {
      const suffix = side === 'Left' ? '' : 'B';
      await page.locator('#pageRail' + suffix + ' .page-thumb[data-pid]').nth(nth).click();
      await settle();
      const box = await page.locator('#stage' + suffix).boundingBox();
      const y = Math.max(box.y, 0) + 160;
      await page.mouse.move(box.x + 80, y);
      await page.mouse.down();
      await page.mouse.move(box.x + 220, y + 30, { steps: 8 });
      await page.mouse.up();
    },
    async reload() {
      await page.waitForTimeout(500); // Autosave nach 400 ms
      await page.evaluate(() => lastLibraryWrite);
      await page.reload();
      await page.evaluate(() => window.federwerkReady);
    } };
}

test('Undo von „Seite hinzufügen“ behält Strich und neue Seite aus dem anderen Bereich', async t => {
  const { pages, content, undo, redo, addPage, addTemplate, draw, reload } = await fixture(t);
  await addPage('Left');
  assert.equal(await pages(), 'P1:0 neu:0 P2:0 P3:0');
  await draw('Right', 3);
  await addTemplate('Right');
  await draw('Right', 4);
  assert.equal(await pages(), 'P1:0 neu:0 P2:0 P3:1 neu:1');
  const full = await content();
  await undo('Left');
  assert.equal(await pages(), 'P1:0 P2:0 P3:1 neu:1');
  await redo('Left');
  assert.equal(await content(), full);
  await undo('Left');
  const kept = await content();
  await reload();
  assert.equal(await content(), kept);
});

test('Eine im anderen Bereich beschriebene neue Seite bleibt beim Undo erhalten', async t => {
  const { page, pages, undo, redo, addPage, draw, reload } = await fixture(t);
  await addPage('Left');
  await draw('Right', 1);
  assert.equal(await pages(), 'P1:0 neu:1 P2:0 P3:0');
  await undo('Left');
  assert.equal(await pages(), 'P1:0 neu:1 P2:0 P3:0');
  await page.getByText('Inzwischen bearbeitete Seiten bleiben erhalten.').waitFor();
  await redo('Left');
  assert.equal(await pages(), 'P1:0 neu:1 P2:0 P3:0');
  await undo('Right');
  assert.equal(await pages(), 'P1:0 neu:0 P2:0 P3:0');
  await redo('Right');
  await reload();
  assert.equal(await pages(), 'P1:0 neu:1 P2:0 P3:0');
});

test('Ohne fremde Änderung arbeitet Undo und Redo wie bisher', async t => {
  const { content, pages, undo, redo, addPage, draw } = await fixture(t);
  const states = [await content()];
  await addPage('Left'); states.push(await content());
  await draw('Left', 1); states.push(await content());
  await draw('Left', 1); states.push(await content());
  assert.equal(await pages(), 'P1:0 neu:2 P2:0 P3:0');
  for (const want of states.slice(0, -1).reverse()) { await undo('Left'); assert.equal(await content(), want); }
  for (const want of states.slice(1)) { await redo('Left'); assert.equal(await content(), want); }
});
