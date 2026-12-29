'use strict';
// node --test tests/redo-pages-browser.cjs (Playwright + Chromium; FW_BROWSER=webkit für WebKit).
// Nur synthetische Bücher in einem leeren Profil, kein Server, keine Netzwerkabrufe.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const engine = process.env.FW_BROWSER || 'chromium';
const browserType = require('playwright')[engine];

async function fixture(t, right) {
  const browser = await browserType.launch({ executablePath: engine === 'chromium' ? process.env.CHROMIUM_PATH : undefined });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1366, height: 850 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, []));
  const root = process.env.FW_TEST_APP_DIR || path.resolve(__dirname, '..');
  const origin = 'http://127.0.0.1:48266';
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    const file = path.join(root, url.pathname === '/' ? 'index.html' : url.pathname);
    if (url.origin !== origin || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return route.abort();
    return route.fulfill({ path: file });
  });
  await page.goto(origin);
  const ids = await page.evaluate(async two => {
    await window.federwerkReady;
    if (state.books.length) throw Error('Expected blank profile');
    for (const title of two ? ['Links', 'Rechts'] : ['Links']) {
      const book = newBook(title);
      book.pages.push(newPage(), newPage());
      state.books.push(book);
    }
    persistNow();
    libraryPage('files');
    await lastLibraryWrite;
    return state.books.map(b => b.id);
  }, right === 'anderes Buch');
  await page.locator('#libraryGrid [data-book-id="' + ids[0] + '"]').click();
  if (right) await page.keyboard.press('Control+Shift+b'); // rechts: anderes Buch, sonst dasselbe
  const settle = () => page.waitForTimeout(200); // Nachscrollen kann den Bereich wechseln.
  const focus = async side => {
    await settle();
    if (right) await page.keyboard.press('Control+Alt+Arrow' + side);
  };
  const suffix = side => side === 'Right' ? 'B' : '';
  const open = async (side, nth) => {
    await page.locator('#pageRail' + suffix(side) + ' .page-thumb[data-pid]').nth(nth).click();
    await settle();
  };
  return { open,
    content: () => page.evaluate(() => JSON.stringify(state.books.map(b => b.pages))),
    counts: () => page.evaluate(() => state.books.map(b => b.pages.map(p => p.strokes.length).join(',')).join(' | ')),
    undo: async (side = 'Left') => { await focus(side); await page.locator('.ink-history button').first().click(); },
    redo: async (side = 'Left') => { await focus(side); await page.locator('.ink-history button').last().click(); },
    async draw(side, nth, dy = 0) {
      await open(side, nth);
      const box = await page.locator('#stage' + suffix(side)).boundingBox();
      const y = Math.max(box.y, 0) + 160 + dy;
      await page.mouse.move(box.x + 80, y);
      await page.mouse.down();
      await page.mouse.move(box.x + 220, y + 20, { steps: 6 });
      await page.mouse.up();
    },
    async reload() {
      await page.waitForTimeout(500); // Autosave nach 400 ms
      await page.evaluate(() => lastLibraryWrite);
      await page.reload();
      await page.evaluate(() => window.federwerkReady);
    } };
}

test('Undo und Redo über mehrere Seiten, mehrfach und mit Seitenwechsel dazwischen', async t => {
  const { open, content, counts, draw, undo, redo, reload } = await fixture(t);
  const states = [await content()];
  for (const [nth, dy] of [[0, 0], [1, 0], [0, 80], [2, 0]]) { await draw('Left', nth, dy); states.push(await content()); }
  assert.equal(await counts(), '2,1,1');
  for (let round = 0; round < 2; round++) {
    for (let i = 3; i >= 0; i--) {
      if (round) await open('Left', i % 3);
      await undo();
      assert.equal(await content(), states[i]);
    }
    for (let i = 1; i <= 4; i++) {
      if (round) await open('Left', i % 3);
      await redo();
      assert.equal(await content(), states[i]);
    }
  }
  await undo();
  await reload();
  assert.equal(await content(), states[3]);
});

for (const right of ['dasselbe Buch', 'anderes Buch']) {
  test('Split, rechts ' + right + ': jeder Bereich hat seinen eigenen Verlauf', async t => {
    const { content, counts, draw, undo, redo, reload } = await fixture(t, right);
    const same = right === 'dasselbe Buch';
    await draw('Left', 0);
    await draw('Left', 1);
    await draw('Right', 2);
    await draw('Right', 2, 80);
    const full = await content();
    const want = (l, r) => same ? l + ',' + r : l + ',0 | 0,0,' + r;
    assert.equal(await counts(), want('1,1', 2));
    await undo('Left'); await undo('Left');
    assert.equal(await counts(), want('0,0', 2));
    await undo('Right');
    assert.equal(await counts(), want('0,0', 1));
    await redo('Left'); await redo('Left');
    assert.equal(await counts(), want('1,1', 1));
    await redo('Right');
    assert.equal(await content(), full);
    await undo('Left'); await undo('Left'); await redo('Left'); await redo('Left');
    await reload();
    assert.equal(await content(), full);
  });
}
