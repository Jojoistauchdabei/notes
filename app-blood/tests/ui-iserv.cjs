/* Zufallsvergleich der IServ-Oberflaeche: gleiche Klicks, gleiche Antworten, gleiches DOM und gleiche Aufrufe. */
const T = require('./browser-ui.cjs');
const index = T.read(T.repo, 'index.html'), app = T.read(T.repo, 'js/app.js');
const at = index.indexOf('id="setIserv"'), section = T.cut(index.slice(index.lastIndexOf('<section', at)), '<section');
const body = section + '<button id="officeIservInsert" data-document-action>x</button><h2 id="libraryHeading"></h2><nav id="folderTrail"></nav><div id="libraryGrid"></div>';
const tint = app.slice(app.indexOf('const FOLDER_TINTS'), app.indexOf('/* Suchfeld:'));
const ROUNDS = Number(process.env.ROUNDS || 40), STEPS = 25;

const setup = (tintSource) => {
  const Real = Date; window.now = Real.UTC(2026, 0, 5, 9, 0, 0);
  window.Date = class extends Real { constructor(...a) { if (a.length) super(...a); else super(window.now); } static now() { return window.now; } };
  Math.random = () => 0.42;
  window.timers = []; window.setInterval = (f, ms) => { timers.push([f, ms]); return timers.length; };
  window.calls = []; window.next = {}; window.libraryMode = 'folders'; window.query = '';
  const s = document.createElement('script'); s.textContent = tintSource; document.head.append(s);
  window.renderLibrary = () => { const g = document.getElementById('libraryGrid'), t = document.getElementById('folderTrail'); if (libraryMode === 'iserv') { t.replaceChildren(); FederwerkIserv.renderWorkspace(g, t, query); } else { g.textContent = 'Bibliothek ' + libraryMode; t.replaceChildren(); document.getElementById('libraryHeading').textContent = ''; } };
  window.libraryPage = (m) => { libraryMode = m; renderLibrary(); };
  window.renderDashboardRecent = () => {};
  window.openIservSettings = () => { calls.push('settings'); document.getElementById('iservOverlay')?.classList.remove('active'); };
  window.alert = (m) => calls.push('alert ' + m);
  window.createDrawing = async (f) => calls.push('drawing ' + f.name);
  const page = (n) => ({ pageNumber: n, getViewport: ({ scale }) => ({ width: 60 * scale, height: 80 * scale }), render: () => ({ promise: next.pageError ? Promise.reject(new Error('kaputt')) : Promise.resolve() }), cleanup() {}, getTextContent: async () => ({ items: [{ str: 'Seite <' + n }, {}] }) });
  window.gnPdfJs = async () => ({ getDocument: () => ({ promise: next.pdfError ? Promise.reject(new Error('kein PDF')) : Promise.resolve({ numPages: 3, getPage: async (n) => page(n), destroy() {} }), destroy: async () => {} }) });
  window.FederwerkOfficeWriter = { previewDocxBytes: async () => next.docx, insertIservHtml: (h) => { calls.push('insert ' + h); return next.insert; }, insertIservLink: (n, u) => { calls.push('link ' + n + ' ' + u); return next.insert; } };
  window.federwerkPageImageBase64 = async () => { if (!next.insert) throw new Error('Kein Heft'); return { filename: 'Heft.jpg', mime: 'image/jpeg', base64: 'eA==' }; };
  window.federwerkCanvasAttachment = (c, filename) => ({ filename, mime: 'image/jpeg', base64: 'eA==' });
  const give = async (name, r, args) => { calls.push(name + ' ' + JSON.stringify(args)); if (name === 'config' && args[0]) await new Promise((d) => setTimeout(d, 5)); /* wie im Netz: spaeter als alles Sofortige */ if (r?.fail) { const e = new Error(r.fail); e.status = r.status; throw e; } return structuredClone(r); };
  window.FederwerkApi = {
    iservConfig: (...a) => give('config', next.config, a), iservConnect: (...a) => give('connect', next.connect, a), iservDisconnect: (...a) => give('disconnect', next.write, a),
    iservList: (area, opts) => give('list', next[area], [area, opts]), iservPreview: (p) => give('preview', next.preview, [p]),
    iservSendMessage: (...a) => give('message', next.write, a), iservSendEmail: (...a) => give('email', next.write, a), iservSubmitTask: (...a) => give('task', next.write, a),
    iservMatrixSession: async () => { throw new Error('keine Sitzung'); },
  };
  window.ignoreAttrs = ['data-iserv-html', 'data-loading'];
  // Blood zeigt eine angehaengte Seite auch nach dem Neuzeichnen noch an.
  window.ignoreInside = '[data-attachment-status], #iservClose, .editor-header button';
};

let rnd = Number(process.env.SEED || 11); const r = (n) => (rnd = (rnd * 48271) % 2147483647) % n, pick = (a) => a[r(a.length)], many = (f, k) => Array.from({ length: r(k) }, f);
const b64 = (s) => Buffer.from(s).toString('base64');
let serial = 0;
const names = ['Heft.pdf', 'Übung <b>.docx', 'a.txt', 'Bild.png', 'Skizze.excalidraw', 'Musik.mp3', 'Mathe'];
const entry = () => { const folder = r(3) === 0, name = folder ? 'Ordner ' + r(9) : pick(names); return { id: b64('Files/x' + serial++ + '/' + name), name: pick([name, { text: name }]), type: { id: folder ? 'Folder' : 'File' }, date: pick([{ display: '1.2.' }, undefined]), path: '/Files/x' }; };
const files = () => ({ content: { data: many(entry, 6) } });
const mail = () => ({ uid: 100 + serial++, subject: pick(['Hallo', '', 'Ä <i>']), from: 'a@b.de', date: '2026-01-0' + (1 + r(5)), seen: r(2) === 0 });
const email = () => ({ content: { messages: Array.from({ length: pick([2, 30]) }, mail), total: pick([undefined, 64]), mailboxes: [{ path: 'INBOX', name: 'Eingang', unreadCount: r(3) }, { path: 'Alt', name: 'Alt' }], envelope: { subject: 'Brief', from: 'x@y' }, content: { rich: [{ contentType: 'html', content: b64('<p onclick="x()">Grüße <img src=x onerror=alert(1)></p>') }], plain: 'p' }, attachments: [{ id: 2, filename: 'a.pdf', size: 3000 }] } });
const event = () => ({ type: pick(['m.room.message', 'm.room.encrypted']), sender: '@a:s', event_id: 'e' + serial++, origin_server_ts: 1767600000000 - r(1e8), content: { body: pick(['Hi <b>', 'Na?']) } });
const messages = () => { const e = many(event, 4); return { content: { currentUserId: '@anna:s', rooms: { join: { '!r1': { state: { events: [{ type: 'm.room.name', content: { name: 'Klasse' } }] }, timeline: { events: e } }, '!r2': { timeline: { events: many(event, 3) } } } }, chunk: e, roomEncryption: pick(['unencrypted', 'unencrypted', 'encrypted', undefined]) } }; };
const link = () => { const n = r(6); return `<tr title="${pick(['offen', 'erledigt'])}"><td><a href="${pick(['', '', 'https://boese.de'])}/iserv/exercise/${pick(['show', 'enter', 'past/exercise/show', 'edit'])}/t${n}">Aufgabe ${n}</a></td><td>${pick(['bis morgen', 'nicht abgegeben'])}</td></tr>`; };
const tasks = () => ({ content: `<main><h1>Titel &amp; so</h1><table>${many(link, 6).join('')}</table>${pick(['', '<div class="panel-body"> Text\n zwei <script>x</script></div>'])}${pick(['', '<form><input type="file"></form>'])}</main>` });
const calendar = () => ({ content: pick([{ events: many(() => ({ title: pick(['Test', 'Ä']), start: '2026-01-' + (10 + r(9)) + pick(['', 'T09:30:00']), end: pick([undefined, '2026-01-20']), allDay: r(2) === 0 }), 8) }, 'BEGIN:VEVENT\r\nSUMMARY:Fest\r\nDTSTART:20260107T081500Z\r\nEND:VEVENT']) });
const config = () => ({ connected: r(12) > 0, server: 'https://s.de', username: pick(['anna', 'anna', 'anna', 'anna', 'anna', 'ben']), messengerConnected: r(4) > 0, ...(r(12) ? {} : { addressAvailable: false }) });
const preview = () => pick([{ mime: 'application/pdf', data: 'eA==' }, { mime: 'image/png', data: 'eA==' }, { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', data: 'eA==' }, { mime: 'text/plain', data: b64('Zeile <1>\nzwei ä') }]);
const maybe = (make) => (r(9) === 0 ? { fail: pick(['Zwei-Faktor nötig', 'Netz <weg>']), status: pick([401, 403, 500]) } : make());
const answers = () => ({ config: maybe(config), connect: maybe(() => ({ ...config(), connected: true })), write: maybe(() => ({ ok: true })), folders: maybe(files), wolke: maybe(files), messages: maybe(messages), email: maybe(email), tasks: maybe(tasks), calendar: maybe(calendar), preview: maybe(preview), docx: pick(['<div class="fw-office-block"><b>Doc</b></div>', '']), insert: r(3) > 0, pdfError: r(8) === 0, pageError: r(8) === 0 });
function step() {
  const [fn, ...args] = pick([['#open', pick(['folders', 'wolke', 'messages', 'email', 'tasks', 'calendar'])], ['#open', pick(['email', 'tasks', 'messages'])], ['close'], ['visit', { area: 'email', target: '101' }], ['visit', { area: 'messages', target: '!r1' }], ['workspace'], ['workspace'],
    ['connect'], ['disconnect'], ['setDocumentActions', r(4) > 0], ['pickDocument'], ['previewLink', 'Files/a/Heft.pdf', 'Heft.pdf'], ['refreshConfig'], ['#sync', 61], ['#sync', 301], ['#account'], ['#query', pick(['', 'ordner', 'zzz'])],
    ...Array.from({ length: 9 }, () => ['#click', '#iservOverlay.active #iservContent button', r(1e6)]), ...Array.from({ length: 5 }, () => ['#click', '#libraryGrid button, #folderTrail button', r(1e6)]), ...Array.from({ length: 5 }, () => ['#click', 'dialog button', r(1e6)]),
    ['#click', '#iservOverlay.active #iservTabs button', r(1e6)], ['#click', '#iservNotice button', r(1e6)], ['#click', '#iservStatus button', 0], ['#submit', 'Text ä'], ['#submit', ''], ['#page', pick(['2', '9', 'x'])]]);
  return { next: answers(), fn: fn === '#open' ? 'open' : fn, args };
}
const act = async ({ next, fn, args }) => {
  window.next = next; calls.length = 0;
  const F = FederwerkIserv;
  if (fn === '#sync') { window.now += args[0] * 1000; for (const [f, ms] of timers) if (ms === 61000) f(); }
  else if (fn === '#account') window.dispatchEvent(new Event('federwerk:account-change'));
  else if (fn === '#query') { window.query = args[0]; renderLibrary(); }
  else if (fn === '#click') { const all = [...document.querySelectorAll(args[0])].filter((b) => !b.disabled && b.checkVisibility()); if (all.length) { calls.push('klick ' + all[args[1] % all.length].textContent); all[args[1] % all.length].click(); } }
  else if (fn === '#submit') { const f = document.querySelector('#iservOverlay.active form:not([hidden])'); if (f) { for (const x of f.elements) if (x.name) x.value = x.type === 'email' ? 'a@b.de' : args[0]; f.requestSubmit ? f.dispatchEvent(new Event('submit', { cancelable: true })) : 0; } }
  else if (fn === '#page') { const i = document.querySelector('dialog input:not([disabled])'); if (i) { i.value = args[0]; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); } }
  else { if (fn === 'connect') { iservUsername.value = 'anna'; iservPassword.value = 'geheim'; iservServer.value = ' s.de '; } if (fn === 'setDocumentActions') iservDocumentActions.checked = args[0]; F[fn](...args); }
  await new Promise((d) => setTimeout(d, 45));
  const list = F.activities.map((x) => JSON.stringify([x.area, String(x.target), x.key, x.title, x.label, x.at])).sort();
  // Zwei gleiche Fehlerzeilen untereinander (Original) zaehlen wie eine.
  return [calls.slice().sort().join('\n'), snapshot(['#iservOverlay.active', 'dialog', '#libraryHeading', '#folderTrail', '#libraryGrid', '#iservNotice', '#officeIservInsert']).replace(/(<p >[^\n]*?<\/p>)\1+(?=<\/div><\/div><\/div>)/g, '$1'), snapshot(['.settings-section']), [F.linked, ...list].join('\n'), localStorage.getItem('fwIservSeen:https://s.de|anna:email') || ''];
};

(async () => {
  const browser = await T.launch(); let bad = 0, steps = 0; const seen = {};
  const runs = Array.from({ length: ROUNDS }, () => Array.from({ length: STEPS }, step));
  async function worker() {
    for (let run; (run = runs.pop());) {
      const pages = [], contexts = [];
      for (const which of ['original', 'blood']) {
        const context = await browser.newContext({ timezoneId: 'Europe/Berlin' }), page = await context.newPage(); pages.push(page); contexts.push(context);
        await page.route('**/*', (route) => (route.request().url() === 'http://fw.test/' ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' + body }) : /thumbnail|media/.test(route.request().url()) ? route.fulfill({ contentType: 'image/gif', body: Buffer.from('R0lGODlhAQABAAAAACH5BAEAAAAALAAAAAABAAEAAAIBAAA=', 'base64') }) : route.abort()));
        // Fehler des Originals: Vorschau-Link, bevor das Fenster je offen war.
        page.on('pageerror', (e) => { if (which === 'original' && /insertAdjacentHTML/.test(e.message)) return; if (bad++ < 5) console.log(which, String(e.stack).slice(0, 500)); });
        await page.goto('http://fw.test/'); await page.evaluate(setup, tint); await page.evaluate(T.snapshot);
        await page.evaluate((n) => { window.next = n; }, run[0].next);
        await page.addScriptTag({ content: T.read(T.repo, 'js/sanitize.js') });
        // Beide Fassungen warten auf dasselbe Startereignis.
        await page.evaluate(() => Object.defineProperty(document, 'readyState', { get: () => 'loading' }));
        if (which === 'original') await page.addScriptTag({ content: T.read(T.repo, 'js/iserv.js') }); else await T.blood(page, 'iserv.js');
        await page.evaluate(() => { document.dispatchEvent(new Event('DOMContentLoaded')); renderLibrary(); });
      }
      const trace = [];
      await new Promise((d) => setTimeout(d, 60));
      for (const s of run) {
        trace.push(s.fn + JSON.stringify(s.args)); steps++; seen[s.fn] = (seen[s.fn] || 0) + 1;
        const [a, b] = await Promise.race([Promise.all(pages.map((p) => p.evaluate(act, s))), new Promise((_, no) => setTimeout(no, 6000, new Error('haengt: ' + trace.slice(-4).join(' '))).unref())]);
        const i = a.findIndex((x, k) => x !== b[k]);
        if (i >= 0) { if (bad++ < 5) console.log(['Aufrufe', 'DOM', 'Einstellungen', 'Aktivitaeten', 'Gesehen'][i], trace.slice(-5).join(' '), '\n', a[0].slice(0, 300), T.diff(a[i], b[i])); break; }
      }
      for (const c of contexts) await c.close();
    }
  }
  await Promise.all([1, 2, 3, 4, 5].map(worker));
  async function importScenario(which, changeScope) {
    const context = await browser.newContext({ timezoneId: 'Europe/Berlin' }), page = await context.newPage();
    await page.route('**/*', (route) => route.request().url() === 'http://fw.test/' ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' + body }) : route.abort());
    await page.goto('http://fw.test/'); await page.evaluate(setup, tint);
    await page.addScriptTag({ content: T.read(T.repo, 'js/sanitize.js') });
    await page.evaluate(() => Object.defineProperty(document, 'readyState', { get: () => 'loading' }));
    if (which === 'original') await page.addScriptTag({ content: T.read(T.repo, 'js/iserv.js') }); else await T.blood(page, 'iserv.js');
    await page.evaluate(({ nestedId, subId }) => {
      let generated = 0;
      window.uid = () => 'new' + generated++;
      window.PagesImport = {
        DOCUMENT_LIMIT: 1024,
        documentKind(name) { return /\.txt$/i.test(name) ? 'text' : null; },
        documentTextPages(sections) { return sections.map((s, i) => ({ id: 'page' + i, text: s.text })); },
      };
      const b64 = (s) => btoa(s);
      const roots = [{ name: 'Nested', id: nestedId, type: { id: 'Folder' }, path: 'Files' }];
      const children = [
        { name: 'Sub', id: subId, type: { id: 'Folder' }, path: 'Files/Nested' },
        { name: 'alpha.txt', id: b64('Files/Nested/alpha.txt'), type: { id: 'File' }, path: 'Files/Nested' },
        { name: 'skip.mp3', id: b64('Files/Nested/skip.mp3'), type: { id: 'File' }, path: 'Files/Nested' },
      ];
      const leaves = [{ name: 'beta.txt', id: b64('Files/Nested/Sub/beta.txt'), type: { id: 'File' }, path: 'Files/Nested/Sub' }];
      window.importCalls = []; window.importListCalls = []; window.importPending = []; window.holdNested = false; window.releaseNested = null; window.holdPreview = false; window.releasePreview = null;
      window.next.config = { connected: true, server: 'https://s.de', username: 'anna', messengerConnected: false };
      window.FederwerkApi.iservConfig = async () => structuredClone(window.next.config);
      window.FederwerkApi.iservList = async (area, opts) => {
        window.importListCalls.push([area, opts]);
        if (window.holdNested && opts.folder === nestedId) return new Promise((resolve) => { window.releaseNested = () => resolve({ content: { data: children } }); });
        if (opts.folder === b64('Files')) return { content: { data: roots } };
        if (opts.folder === nestedId) return { content: { data: children } };
        if (opts.folder === subId) return { content: { data: leaves } };
        return { content: { data: [] } };
      };
      window.FederwerkApi.iservPreview = async (path) => {
        window.importCalls.push(path);
        if (window.holdPreview) return new Promise((resolve) => { window.releasePreview = () => resolve({ data: btoa('text from ' + path), mime: 'text/plain' }); });
        return { data: btoa('text from ' + path), mime: 'text/plain' };
      };
      window.FederwerkMove = { pickImport(item, prepare) {
        const run = Promise.resolve().then(() => prepare((name) => window.importCalls.push('report:' + name)))
          .then((result) => window.importCalls.push({ item, result }), (error) => window.importCalls.push({ item, error: error.message }));
        window.importPending.push(run);
      } };
      localStorage.setItem('federwerkIservDocumentActions', '1');
    }, { nestedId: b64('Files/Nested'), subId: b64('Files/Nested/Sub') });
    await page.evaluate(() => document.dispatchEvent(new Event('DOMContentLoaded')));
    await new Promise((d) => setTimeout(d, 40));
    await page.evaluate(() => FederwerkIserv.refreshConfig());
    await new Promise((d) => setTimeout(d, 40));
    await page.evaluate(() => FederwerkIserv.workspace([{ name: 'Home', area: 'folders', id: btoa('Files') }]));
    await new Promise((d) => setTimeout(d, 35));
    const affordance = await page.locator('#libraryGrid .iserv-copy-action').count();
    if (!affordance) throw new Error(which + ' IServ copy action missing: ' + JSON.stringify(await page.evaluate(() => ({ grid: document.querySelector('#libraryGrid')?.innerHTML, mode: window.libraryMode, storage: localStorage.getItem('federwerkIservDocumentActions') }))));
    if (changeScope === 'list') await page.evaluate(() => { window.holdNested = true; });
    if (changeScope === 'preview') await page.evaluate(() => { window.holdPreview = true; });
    await page.locator('#libraryGrid .iserv-copy-action').first().click();
    if (changeScope) {
      const releaseKey = changeScope === 'list' ? 'releaseNested' : 'releasePreview';
      try { await page.waitForFunction((key) => !!window[key], releaseKey, { timeout: 3000 }); }
      catch {
        const detail = await page.evaluate(() => ({ calls: window.importListCalls, pending: window.importPending.length, buttons: [...document.querySelectorAll('#libraryGrid button')].map((x) => x.className) }));
        throw new Error(which + ' nested list was not requested: ' + JSON.stringify(detail));
      }
      await page.evaluate(() => { window.next.config.username = 'ben'; });
      await page.evaluate(() => FederwerkIserv.refreshConfig());
      await new Promise((d) => setTimeout(d, 40));
      await page.evaluate((key) => window[key](), releaseKey);
    }
    try { await page.waitForFunction(() => window.importPending.length > 0, null, { timeout: 3000 }); }
    catch {
      const detail = await page.evaluate(() => ({ calls: window.importListCalls, previews: window.importCalls, pending: window.importPending.length, buttons: [...document.querySelectorAll('#libraryGrid button')].map((x) => x.className) }));
      throw new Error(which + ' copy callback did not run: ' + JSON.stringify(detail));
    }
    await page.evaluate(() => Promise.all(window.importPending));
    const out = await page.evaluate(() => window.importCalls);
    await context.close();
    return out;
  }
  for (const changeScope of [false, 'list', 'preview']) {
    const [original, blood] = await Promise.all([importScenario('original', changeScope), importScenario('blood', changeScope)]);
    const normalize = rows => rows.map(x => x && typeof x === 'object' && x.item ? { ...x, item: (({ name, id, folder, path }) => ({ name, id, folder, path }))(x.item) } : x);
    const left = JSON.stringify(normalize(original)), right = JSON.stringify(normalize(blood));
    if (left !== right) {
      if (bad++ < 5) console.log('IServ-Import', changeScope ? 'scope-change' : 'nested', T.diff(left, right));
    }
    const outcome = rows => rows.find(x => x && typeof x === 'object' && (x.result || x.error));
    if (changeScope) {
      const stale = outcome(blood);
      const previews = blood.filter(x => typeof x === 'string' && x.startsWith('Files/') && /alpha\.txt|beta\.txt/.test(x));
      if (!stale?.error || previews.length > (changeScope === 'preview' ? 1 : 0)) {
        if (bad++ < 5) console.log('IServ-Import scope guard did not reject during ' + changeScope, JSON.stringify(blood));
      }
    } else {
      const copied = outcome(blood)?.result;
      if (!copied || copied.folders.length !== 2 || copied.books.length !== 2 || copied.skipped !== 1) {
        if (bad++ < 5) console.log('IServ-Import nested copy result is incomplete', JSON.stringify(blood));
      }
    }
  }
  await browser.close();
  console.log(bad ? 'ABWEICHUNGEN ' + bad : 'identisch', steps + ' Schritte', JSON.stringify(seen));
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.log(String(e).slice(0, 400)); process.exit(1); });
