'use strict';
// node --test tests/move-browser-smoke.cjs (Playwright + Chromium; FW_BROWSER=webkit für WebKit).
// No server, existing browser profile or network requests.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const engine = process.env.FW_BROWSER || 'chromium';
const browserType = require('playwright')[engine];

async function fixture(t, width, height) {
  const browser = await browserType.launch({ executablePath: engine === 'chromium' ? process.env.CHROMIUM_PATH : undefined });
  t.after(() => browser.close());
  const touch = width < 1000;
  const page = await browser.newPage({ viewport: { width, height }, hasTouch: touch, isMobile: touch,
    serviceWorkers: 'block', reducedMotion: 'reduce' });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, []));
  const root = process.env.FW_TEST_APP_DIR || path.resolve(__dirname, '..');
  const origin = 'http://127.0.0.1:48261';
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    const file = path.join(root, url.pathname === '/' ? 'index.html' : url.pathname);
    if (url.origin !== origin || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return route.abort();
    return route.fulfill({ path: file });
  });
  await page.goto(origin);
  const ids = await page.evaluate(async () => {
    await window.federwerkReady;
    if (state.books.length || state.folders.length) throw Error('Expected blank profile');
    const a = newBook('Feldstudien'), b = newBook('Archiv');
    b.paper = 'blank-square';
    a.pages.push(newPage(), newPage());
    for (const [i,p] of [...a.pages, ...b.pages].entries()) {
      p.title = 'Blatt ' + (i + 1);
      p.texts.push({id:uid(), x:0.14, y:0.12, html:'Notiz ' + (i + 1)});
      p.strokes.push({tool:'pen', color:'#2152ac', id:uid(), size:5,
        points:[{x:130,y:240,p:0.6},{x:285,y:245+i*30,p:0.6},{x:470,y:210,p:0.6}]});
    }
    state.books.push(a,b);
    const f = GrimoireFolders.createFolder(state.folders,'Sommer');
    const g = GrimoireFolders.createFolder(state.folders,'Winter');
    GrimoireFolders.createFolder(state.folders,'Juli', f.id);
    persistNow();
    libraryPage('files');
    await lastLibraryWrite;
    return {a:a.id,b:b.id,f:f.id,g:g.id};
  });
  const el = selector => page.locator(selector).first();
  const click = selector => touch ? el(selector).tap() : el(selector).click();
  async function shot(name) {
    if (process.env.FW_SCREENSHOTS) {
      await page.waitForTimeout(450); // Let the touch highlight fade for the optional screenshot.
      await page.screenshot({path: path.join(process.env.FW_SCREENSHOTS, width + '-' + name + '.png')});
    }
  }
  async function drag(from, to) {
    const point = async selector => {
      const r = await el(selector).boundingBox();
      return { x:r.x + r.width * 0.4, y:r.y + r.height * 0.65 };
    };
    const a = await point(from);
    if (touch && engine !== 'chromium') {
      // Ohne CDP gibt es keine echte Touch-Geste: Zeigerereignisse nachstellen.
      const send = (type, p) => page.evaluate(([type, p]) => {
        const e = new PointerEvent(type, { bubbles: true, cancelable: true, isPrimary: true, pointerId: 7,
          pointerType: 'touch', button: type === 'pointermove' ? -1 : 0, clientX: p.x, clientY: p.y });
        (document.elementFromPoint(p.x, p.y) || document).dispatchEvent(e);
      }, [type, p]);
      await send('pointerdown', a);
      await el('.move-ghost').waitFor();
      const b = await point(to);
      await send('pointermove', b);
      await send('pointerup', b);
    } else if (touch) {
      const session = await page.context().newCDPSession(page);
      const send = (type, ...touchPoints) => session.send('Input.dispatchTouchEvent', {type, touchPoints});
      await send('touchStart', a);
      await el('.move-ghost').waitFor();
      await send('touchMove', await point(to));
      await send('touchEnd');
      await session.detach();
    } else {
      await page.mouse.move(a.x, a.y);
      await page.mouse.down();
      await page.mouse.move(a.x + 12, a.y);
      const b = await point(to);
      await page.mouse.move(b.x, b.y, {steps: 10});
      await page.mouse.up();
    }
    await el(to === '#moveTray' ? '#moveDialog' : '#moveToast button').waitFor();
    await page.waitForFunction(() => !document.querySelector('.move-ghost'));
  }
  const pages = () => page.evaluate(() => state.books.map(b => b.pages.map(p => ({
    title:p.title, text:p.texts.map(t => t.html), strokes:p.strokes, size:pageDimsOf(p,b.paper)
  }))));
  return { page, ids, el, click, shot, drag, pages };
}

const thumb = '#pageRail .page-thumb[data-pid]';
const back = '.ink-nav [aria-label="Zur Bibliothek"]';
const undo = '.ink-history button:first-child', redo = '.ink-history button:last-child';
const overview = '[aria-label="Seitenübersicht umschalten"]';
const transfer = '#moveDialog .move-list button';
const toast = '#moveToast button';

for (const [width, height] of [[320,568], [393,852], [820,1180], [1366,850]]) {
  test('Bibliothek, Seiten und Rückgängig bei ' + width + ' px', async t => {
    const {page, ids, el, click, shot, drag, pages} = await fixture(t,width,height);
    const original = await pages();
    const [[a,b,c],[d]] = original;
    const book = '#libraryGrid [data-book-id="' + ids.a + '"]';
    const target = '#libraryGrid [data-book-id="' + ids.b + '"]';
    const folder = '[data-folder-id="' + ids.f + '"]';
    await click('#viewLibrary [data-nav="folders"]');
    await drag(folder, '[data-folder-id="' + ids.g + '"]');
    assert.equal(await page.evaluate(() => state.folders.find(f => f.name === 'Sommer').parentId), ids.g);
    await shot('ordner');
    await click(toast);
    await click(folder);
    await click('#folderMove');
    assert.doesNotMatch(await el('#moveDialog').innerText(), /Juli/);
    await page.keyboard.press('Escape');
    await click('#viewLibrary [data-nav="files"]');
    const trigger = el(book + ' .notebook-menu-btn');
    await trigger.press('Enter');
    await page.keyboard.press('Escape');
    assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
    assert.equal(await el(book + ' .notebook-menu').isVisible(), false);
    await click(book + ' .notebook-menu-btn');
    await click(book + ' .notebook-menu button');
    await click('#moveDialog .move-list button:enabled');
    assert.match(await el(book).innerText(), /Sommer/);
    await click(toast);
    assert.match(await el(book).innerText(), /Unsortiert/);

    await drag(book, '#moveTray');
    await click('#moveDialog .move-list button:enabled');
    assert.equal(await el('#moveDialog').isVisible(), false, 'Zielauswahl nach Drop');
    assert.match(await el(book).innerText(), /Sommer/);
    await page.reload();
    await page.evaluate(() => window.federwerkReady);
    await click('#viewLibrary [data-nav="files"]');
    assert.match(await el(book).innerText(), /Sommer/);
    assert.deepEqual(await pages(), original);
    await click(target);
    if (!await el(thumb).isVisible()) await click(overview);
    await click('#pageRail .thumb-move');
    assert.match(await el('#moveDialog').innerText(), /nur diese eine Seite/);
    await page.keyboard.press('Escape');
    await click(back);
    await el(book).press('Enter');
    if (!await el(thumb).isVisible()) await click(overview);
    await drag(thumb, thumb + ':nth-child(2)');
    assert.deepEqual(await pages(), [[b,a,c],[d]]);
    await click(toast);
    assert.deepEqual(await pages(), original);
    await el(thumb).press('Alt+ArrowDown');
    assert.deepEqual(await pages(), [[b,a,c],[d]]);
    await page.keyboard.press('Alt+ArrowUp');
    assert.deepEqual(await pages(), original);

    await click('#pageRail .thumb-move');
    const position = el('#moveDialog input[type=number]');
    await position.fill('4');
    await position.press('Enter');
    assert.equal(await position.evaluate(input => input.validity.rangeOverflow), true);
    assert.deepEqual(await pages(), original);
    await click('#moveDialog .move-close');
    await click('#pageRail .thumb-move');
    await shot('dialog');
    await click(transfer);
    assert.deepEqual(await pages(), [[b,c],[d,a]]);
    await click(undo);
    assert.deepEqual(await pages(), original);
    assert.equal(await el(toast).isVisible(), false);
    await click(redo);
    assert.deepEqual(await pages(), [[b,c],[d,a]]);
    await click(undo);
    await click(back);
    await click(target);
    assert.equal(await el(redo).isDisabled(), true);
    await click(back);
    await click(book);
    if (!await el(thumb).isVisible()) await click(overview);
    await click('#pageRail .thumb-move');
    await click(transfer);
    await click(back);
    await click(toast);
    assert.deepEqual(await pages(), original);
    await shot('bibliothek');
    assert.match(await el(book).innerText(), /3 Seiten/);
    assert.match(await el(target).innerText(), /1 Seite /);

    await page.keyboard.press('Control+k');
    await el('#fxPaletteInput').fill('Feldstudien');
    await page.keyboard.press('Enter');
    await el('#viewBook.active').waitFor();
    assert.equal(await el(redo).isEnabled(), true);
    if (!await el(thumb).isVisible()) await click(overview);
    await click('#pageRail .thumb-move');
    await click(transfer);
    await page.reload();
    await page.evaluate(() => window.federwerkReady);
    assert.deepEqual(await pages(), [[b,c],[d,a]]);
    await click('#viewLibrary [data-nav="files"]');
    await click(target);
    assert.equal(await el(undo).isDisabled(), true);
    if (!await el(thumb).isVisible()) await click(overview);
    await click(thumb + ':nth-child(2)');
    await page.waitForFunction(() => currentPage().title === 'Blatt 1');
    await el('#stage').scrollIntoViewIfNeeded();
    await el('#stage').getByText('Notiz 1').waitFor();
    await shot('archiv');
  });
}

test('Split: ältere Ziel-Historie darf die verschobene Seite nicht entfernen', async t => {
  const {page, ids, el, click, drag, pages, shot} = await fixture(t,1366,850);
  await click('#libraryGrid [data-book-id="' + ids.a + '"]');
  await page.keyboard.press('Control+Shift+b');
  await page.evaluate(() => addPage());
  const [[a,b,c],[d,e]] = await pages();
  await drag(thumb, '#pageRailB .page-thumb:nth-child(2)');
  await page.keyboard.press('Control+Alt+ArrowRight');
  await shot('split');
  assert.equal(await el(undo).isDisabled(), true);
  assert.deepEqual(await pages(), [[b,c],[d,e,a]]);
  await page.evaluate(() => { openBook().pages.at(-1).texts[0].html = 'Ergänzt'; });
  await click(toast);
  assert.deepEqual(await pages(), [[a,b,c],[d,e,{...a,text:['Ergänzt']}]]);
  assert.match(await el('#moveToast').innerText(), /beibehalten/);
});

test('Split mit demselben Buch: Umsortieren zurücknehmen löscht nichts aus dem anderen Bereich', async t => {
  const {page, ids, el, click, pages} = await fixture(t,1366,850);
  const [[a,b,c],other] = await pages();
  await page.evaluate(id => { openBookView(id); openBookInSplit(id); setActivePane(0, true); }, ids.a);
  const settle = () => page.waitForTimeout(150); // Scroll-Ereignisse des anderen Bereichs abwarten.
  await settle();
  await page.keyboard.press('Control+Alt+ArrowLeft');
  await el(thumb).press('Alt+ArrowDown');
  await settle();
  assert.equal(await page.evaluate(() => activePaneIdx()), 0, 'Nachscrollen wechselt den Bereich nicht');
  await click(toast);
  assert.deepEqual(await pages(), [[a,b,c],other]);
  await settle();
  await el(thumb).press('Alt+ArrowDown');
  assert.deepEqual(await pages(), [[b,a,c],other]);
  // Rechts entstehen ein Strich auf Blatt 2 und eine neue, beschriebene Seite.
  await page.evaluate(() => {
    setActivePane(1, true);
    const stroke = () => { snapshot(); currentPage().strokes.push({tool:'pen', color:'#000000', id:'neu', size:4, points:[{x:9,y:9,p:1}]}); };
    setActivePageId(openBook().pages[0].id); stroke();
    addPage(); currentPage().title = 'Neu'; stroke();
  });
  await settle();
  await page.keyboard.press('Control+Alt+ArrowLeft');
  const edited = await pages();
  const [b2, fresh] = edited[0];
  assert.equal(b2.strokes.length, 2);
  await click(undo);
  assert.deepEqual(await pages(), [[a,b2,fresh,c],other]);
  await settle();
  await click(redo);
  assert.deepEqual(await pages(), edited);
  await settle();
  await click(undo);
  await page.reload();
  await page.evaluate(() => window.federwerkReady);
  assert.deepEqual(await pages(), [[a,b2,fresh,c],other]);
});

test('IServ-Ordner kopieren und eine Datei als Notizseiten einfügen', async t => {
  const { page, ids } = await fixture(t, 1366, 800);
  await page.evaluate(() => {
    const file = {name:'Buch.java',id:btoa('Files/Informatik/Buch.java'),type:{id:'File'}};
    FederwerkApi.iservList = async (_, {folder}) => ({content:{data:folder === btoa('Files')
      ? [{name:'Informatik',id:btoa('Files/Informatik'),type:{id:'Folder'}},file] : [file]}});
    FederwerkApi.iservPreview = async () => ({mime:'text/plain',data:btoa('class Buch {}')});
    FederwerkIserv.workspace([{name:'Home',id:btoa('Files'),area:'folders'}]);
  });
  await page.getByRole('button',{name:'Informatik kopieren oder einfügen'}).click();
  await page.locator('#moveDialog button').filter({hasText:'Sommer'}).click();
  await page.waitForFunction(id => state.folders.some(f => f.parentId === id && f.name === 'Informatik'), ids.f);
  await page.getByRole('button',{name:'Buch.java kopieren oder einfügen'}).click();
  await page.locator('#moveDialog button').filter({hasText:'Archiv'}).click();
  await page.waitForFunction(id => state.books.find(b=>b.id===id).pages.length === 2, ids.b);
  await page.evaluate(() => lastLibraryWrite);
  await page.reload();
  await page.evaluate(() => window.federwerkReady);
  assert.equal(await page.evaluate(() => state.books.filter(b => b.pages.some(p => p.texts.some(x=>x.html.includes('class Buch')))).length), 2);
});

test('Chat fragt beim Senden nach OpenRouter und speichert keinen Schlüssel', async t => {
  const {page} = await fixture(t,1366,800);
  await page.route('**/api/ai/chatgpt/status',route=>route.fulfill({json:{disabled:true,reason:'Fehlende Freigabe'}}));
  let sent;
  await page.route('https://openrouter.ai/**',route=>{
    sent=route.request().postDataJSON();
    return route.fulfill({json:{choices:[{message:{content:'Testantwort'}}]}});
  });
  await page.evaluate(()=>toggleHomeChat());
  const input=page.locator('[data-chat-input]');
  await page.locator('[data-chat-form] button[type=submit]:enabled').waitFor();
  await input.fill('Hallo Test');
  await input.press('Enter');
  await page.locator('.fw-router-setup input').fill('sk-or-synthetic');
  await page.getByText('Verbinden und senden').click();
  await page.getByText('Testantwort').waitFor();
  assert.deepEqual(sent,{model:'openrouter/free',messages:[{role:'user',content:'Hallo Test'}]});
  assert.equal(await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage]).includes('sk-or-synthetic')),false);
});

test('Kompakte Werkzeugleiste, Finger, Marker und Hinweise', async t => {
  const {page,ids} = await fixture(t,647,900);
  await page.evaluate(id=>openBookView(id),ids.a);
  await page.locator('#stage').waitFor();
  const hand = page.locator('#fingerDrawToggle');
  const marker = page.locator('#toolbar [data-tool=marker]');
  await page.waitForFunction(()=>document.querySelector('.ink-nav #toolbar')?.offsetWidth);
  const layout = await page.evaluate(()=>['.ink-nav','#toolbar','#fingerDrawToggle','#toolButtons button:last-child','.ink-mobile-timer'].map(s=>{
    const {x,y,width,height}=document.querySelector(s).getBoundingClientRect();
    return {x,y,width,height};
  }));
  const [nav,dock,first,last,timer]=layout;
  assert.ok(dock.y>=nav.y && dock.y+dock.height<=nav.y+nav.height && first.x>=dock.x && last.x+last.width<=timer.x+1 && timer.x+timer.width<=648,JSON.stringify(layout));
  await marker.focus();
  await page.locator('#inkToolTip').waitFor();
  assert.equal(await page.locator('#inkToolTip').textContent(),'Marker');
  await marker.tap();
  await hand.tap();
  assert.equal(await hand.getAttribute('aria-pressed'),'true');
  const strokeCount=()=>page.evaluate(()=>currentPage().strokes.length);
  const n=await strokeCount();
  const box=await page.locator('#stage').boundingBox();
  await page.touchscreen.tap(box.x+box.width/2,box.y+120);
  assert.equal(await strokeCount(),n+1);
  assert.equal(await page.evaluate(()=>currentPage().strokes.at(-1).tool),'marker');
  await hand.tap();
  assert.equal(await hand.getAttribute('aria-pressed'),'false');
  await page.touchscreen.tap(box.x+box.width/2,box.y+155);
  assert.equal(await strokeCount(),n+1);
  assert.match(await page.locator('#stage').evaluate(el=>getComputedStyle(el).touchAction),/pan-y|manipulation/);
});

test('Konflikt ohne Original bleibt als Kopie erhalten, mit Original ist Übernahme bestätigt', async t => {
  const {page,ids} = await fixture(t,393,850);
  await page.evaluate(()=>{
    const b = newBook('Biologie (Konflikt 26.12.2026)');
    b.conflictSource = 'fehlend';
    state.books.push(b);
    showConflictResolver(b);
  });
  const dialog=page.locator('.conflict-review');
  await dialog.waitFor();
  assert.equal(await dialog.locator('select').count(),0);
  assert.ok(await dialog.evaluate(el=>el.getBoundingClientRect().top>20 && el.scrollWidth<=el.clientWidth));
  await dialog.getByText('Als eigene Datei behalten').click();
  assert.ok(await page.evaluate(()=>state.books.some(b=>b.title==='Biologie (Kopie)'&&!b.conflictSource)));
  await page.evaluate(id=>{
    const b=newBook('Archiv (Konflikt 26.12.2026)');
    b.conflictSource=id;
    state.books.push(b);
    showConflictResolver(b);
  },ids.b);
  await dialog.getByText('Cloud übernehmen').click();
  await dialog.getByText('Abbrechen').click();
  assert.equal(await page.evaluate(()=>liveConflictCopies().length),1);
  await dialog.getByText('Cloud übernehmen').click();
  await dialog.getByText('Bestätigen').click();
  assert.equal(await page.evaluate(()=>liveConflictCopies().length),0);
});

for (const reload of [true, false]) {
  test('Split-Zeichnen auf derselben Seite: ' + (reload ? 'Undo und Neuladen' : 'verschränktes Undo und Redo'), async t => {
    const { page, ids, click, el } = await fixture(t, 1366, 850);
    await page.evaluate(id => {
      openBookView(id);
      openBookInSplit(id);
      setActivePane(0, true);
    }, ids.a);
    const strokes = () => page.evaluate(id => state.books.find(b => b.id === id).pages[0].strokes, ids.a);
    const original = await strokes();
    const draw = async (side, y) => {
      const box = await el(side ? '#stageB' : '#stage').boundingBox();
      const x = box.x + box.width * .35;
      await page.mouse.move(x, box.y + y);
      await page.mouse.down();
      await page.mouse.move(x + 75, box.y + y + 20, { steps: 8 });
      await page.mouse.up();
      assert.equal(await page.evaluate(() => activePaneIdx()), side);
      return (await strokes()).at(-1);
    };
    const history = async (side, action) => {
      await page.keyboard.press('Control+Alt+Arrow' + (side ? 'Right' : 'Left'));
      await click(action);
    };
    const left = await draw(0, 170);
    const right = await draw(1, 220);
    assert.deepEqual(await strokes(), [...original, left, right]);
    await history(0, undo);
    assert.deepEqual(await strokes(), [...original, right]);
    if (reload) {
      await page.waitForFunction(() => !saveTimer);
      await page.evaluate(() => lastLibraryWrite);
      await page.reload();
      await page.evaluate(() => window.federwerkReady);
      assert.deepEqual(await strokes(), [...original, right]);
      return;
    }
    await history(0, redo);
    assert.deepEqual(await strokes(), [...original, left, right]);
    await history(0, undo);
    const fresh = await draw(0, 270);
    assert.equal(await el(redo).isDisabled(), true);
    await history(1, undo);
    assert.deepEqual(await strokes(), [...original, fresh]);
    await history(1, redo);
    assert.deepEqual(await strokes(), [...original, right, fresh]);
  });
}

test('Split-Ansicht zeigt den neuen Strich sofort in beiden Fenstern', async t => {
  const { page, ids, el } = await fixture(t, 1366, 850);
  await page.evaluate(id => { openBookView(id); openBookInSplit(id); setActivePane(0, true); }, ids.a);
  const box = await el('#stage').boundingBox();
  const x = box.x + box.width / 2, y = box.y + 180;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 60, y, {steps: 6});
  await page.mouse.up();
  const painted = await page.evaluate(() => {
    const point = currentPage().strokes.at(-1).points[0];
    return [0,1].map(i => {
      const canvas = stagePartOf(stageForPageId(i, currentPage().id), 'drawCanvas');
      const ctx = canvas.getContext('2d');
      const {x,y} = ctx.getTransform().transformPoint(point);
      return ctx.getImageData(Math.floor(x),Math.floor(y),1,1).data[3] > 0;
    });
  });
  assert.deepEqual(painted, [true,true]);
});

test('Split-Textfeld: Verschieben rechts bleibt nach Undo links erhalten', async t => {
  const { page, ids, click, el } = await fixture(t,1366,850);
  await page.evaluate(id=>{ openBookView(id); openBookInSplit(id); setActivePane(0,true); },ids.a);
  const x = () => page.evaluate(()=>currentPage().texts[0].x);
  const before = await x();
  const box = await el('#stage').boundingBox();
  await page.mouse.click(box.x+120,box.y+190);
  await page.evaluate(()=>setTool('move'));
  const r = await el('#stageB .text-box').boundingBox();
  await page.mouse.move(r.x+5,r.y+5);
  await page.mouse.down();
  await page.mouse.move(r.x+65,r.y+8,{steps:5});
  await page.mouse.up();
  const moved = await x();
  assert.ok(moved>before);
  assert.equal(await page.evaluate(()=>activePaneIdx()),1);
  await page.keyboard.press('Control+Alt+ArrowLeft');
  await click(undo);
  assert.equal(await x(),moved);
  await page.keyboard.press('Control+Alt+ArrowRight');
  await click(undo);
  assert.equal(await x(),before);
});

test('Split-Textfeld: Neue und gespeicherte Texte erscheinen direkt in beiden Bereichen', async t => {
  const { page, ids, el, click } = await fixture(t,1366,850);
  await page.evaluate(id => { openBookView(id); openBookInSplit(id); setActivePane(0,true); setTool('text'); }, ids.a);
  const box = await el('#stage').boundingBox();
  await page.mouse.click(box.x+120,box.y+190);
  const texts = () => page.locator('#stage .text-box, #stageB .text-box').allTextContents();
  const added = await texts();
  assert.equal(added.length,4);
  assert.equal(added[1],added[3]);
  await page.evaluate(()=>openTextEditorForBox(currentPage().texts.at(-1).id));
  await page.locator('#editorContent').fill('Gemeinsame Notiz');
  await click('#editorOverlay [aria-label="Übernehmen"]');
  assert.equal((await texts()).filter(s=>s==='Gemeinsame Notiz').length,2);
  await click(undo);
  assert.deepEqual(await texts(),added);
});
