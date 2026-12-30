/* HTML-Editor und abgeschirmte Vorschau im echten Browser gegen das Original. */
const { T, compare } = require('./editor-kit.cjs');
const html = '<!doctype html><body>' + T.cut(T.read(T.repo, 'index.html'), 'id="viewOffice"');
const click = (label) => (p) => p.evaluate((t) => { const b = [...document.querySelectorAll('#officeBlocks button')].find((x) => x.textContent === t && !x.disabled && !x.hidden); if (b) b.click(); }, label);
const TEXTS = ['<p>ä</p>', 'x', '😀', '<b>', '\n', ' ', '&"', '</script>'];
const ANSWERS = ['```html\n<h1>KI</h1>\n```', '<h1>KI 😀</h1>', ' <p>ohne Zaun</p>\n', 'kein HTML', '', '``````', '```HTML <i>x</i>```', '```\n\u00a0<b\n>ä</b>\u00a0```', '<b', '< b>', '\ud83d<p>halb</p>'];
const plan = {
  name: 'web-editor', html, base: ['sanitize.js', 'office-doc.js'], modules: ['web-document.js', 'web-editor.js'],
  selectors: ['#officeBlocks', '#officeStatus'],
  prepare: () => {
    window.state = { books: [], openOfficeId: null };
    window.persistNow = () => note('persistNow'); window.persistSoon = () => note('persistSoon');
    window.download = (...a) => note('download', ...a);
    window.GrimoireSearch = { dropCorpusCache: (b) => note('cache', b.id) };
    window.FederwerkSync = { makeConflictTitle: (t, n) => t + ' (Konflikt ' + n + ')', recordConflictCopies: (l) => note('kopien', l) };
    window.FederwerkDialog = { confirm: answer('confirm', true) };
    window.FederwerkApi = { guestShareList: answer('list', []), shareRevoke: answer('revoke', {}), guestWebCreate: answer('create', { invitationToken: 'T'.repeat(43) }) };
    navigator.clipboard.writeText = answer('clipboard', undefined);
    window.fetch = (url, o) => answer(url.endsWith('status') ? 'status' : 'send', { ok: true, body: {} })(url, o).then((x) => ({ ok: x.ok, json: async () => x.body }));
    window.book = (source) => { const b = FederwerkOfficeDoc.create('web', 'Übung 1/a'); b.id = 'web' + state.books.length; b.office.source = source; state.books.push(b); return b; };
    window.openIt = (id) => { state.openOfficeId = id; return FederwerkWebEditor.open(state.books.find((b) => b.id === id)); };
    window.FederwerkOfficeWriter = { openBook: (id) => { note('openBook', id); openIt(id); } };
  },
  start: () => { document.querySelector('#viewOffice').classList.add('active'); book('<h1>Eins</h1>\n<p>Text</p>'); book('zwei'); book('mit\r\nCR'); openIt('web0'); },
  state: () => ({ books: state.books, open: state.openOfficeId, frames: document.querySelectorAll('iframe').length }),
  step: (r, pick) => pick([
    () => ['type', pick(TEXTS)], () => ['type', pick(TEXTS)], () => ['type', pick(TEXTS)], () => ['type', 'abc'],
    () => ['key', pick(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'Home', 'End', 'Backspace', 'Delete', 'Enter', 'Shift+ArrowLeft', 'Control+z', 'Control+a'])],
    () => ['key', pick(['ArrowLeft', 'ArrowUp', 'Home', 'Backspace'])],
    () => ['focus', r(12)],
    () => ['button', pick(['Speichern', 'Vorschau starten', 'Letzte Änderung rückgängig'])],
    () => ['button', pick(['KI-Vorschlag übernehmen', 'Leselink erzeugen', 'Link kopieren', 'Gastlink widerrufen'])],
    () => ['ai', pick(['Mach das', ' ', '', 'Ä 😀']), pick([{ connected: true, connection: 'c', models: [{ slug: 'm' }] }, { connected: true, connection: 'c', models: [{ slug: 'm' }] }, { connected: true, models: [{}] }, { connected: true, models: [] }, {}, { connected: true, unavailable: true, models: [{ slug: 'm' }] }]), pick(ANSWERS), r(8) === 0],
    () => ['ai', 'Mach das', { connected: true, connection: 'c', models: [{ slug: 'm' }] }, pick(ANSWERS), false],
    () => ['sync', pick(['<p>anderes Gerät</p>', 'neu'])],
    () => ['open', 'web' + r(3)],
    () => ['import', pick(['a.html', 'b.HTM', 'c.txt', 'x.html.bak']), pick(['', 'text/html']), pick(['<h1>neu</h1>', 'a\r\nb', 'groß']), r(4) > 0],
    () => ['export', r(4) > 0],
    () => ['details'],
    () => ['links', pick([[], [{ kind: 'web', bookId: 'web0', shareId: 's1', title: '<b>x</b>', expiresAt: 1.8e12 }, { kind: 'web', bookId: 'web0', shareId: 's2', title: '', expiresAt: '2027-01-02' }, { kind: 'web', bookId: 'web0', shareId: 's3', revoked: true }, { kind: 'live', bookId: 'web0', shareId: 's4' }, { kind: 'web', bookId: 'web1', shareId: 's5', title: 'zwei' }], { __error: 'Netz weg' }])],
    () => ['fail', pick(['revoke', 'create', 'clipboard', 'send', 'status', 'confirm']), r(3) === 0],
    () => ['hold', r(2) === 0], () => ['hold', false],
    () => ['huge'], () => ['leave', r(2) === 0],
  ])(),
  async act(p, [what, a, b, c, d]) {
    switch (what) {
      case 'type': return p.keyboard.insertText(a);
      case 'key': return p.keyboard.press(a);
      case 'focus': return p.evaluate((n) => { const t = document.querySelector('[aria-label="HTML-Quelltext"]'); if (t) { t.focus(); t.setSelectionRange(n, n + (n % 3)); } }, a);
      case 'button': return click(a)(p);
      case 'ai': return p.evaluate(([prompt, provider, text, broken]) => {
        next.status = { ok: true, body: provider }; next.send = { ok: !broken, body: broken ? { error: 'Limit' } : { text } };
        const t = document.querySelector('[aria-label="KI-Änderungsauftrag"]'); if (!t) return; t.value = prompt; t.dispatchEvent(new Event('input', { bubbles: true }));
        [...document.querySelectorAll('#officeBlocks button')].find((x) => x.textContent.startsWith('Quelltext und')).click();
      }, [a, b, c, d]);
      case 'sync': return p.evaluate((s) => { const x = state.books.find((y) => y.id === state.openOfficeId); x.office = { ...x.office, source: s, revision: x.office.revision + 1 }; }, a);
      case 'open': return p.evaluate((id) => { document.querySelector('#viewOffice').classList.add('active'); openIt(id); }, a);
      case 'import': return p.evaluate(async ([name, type, text, ok]) => { next.confirm = ok; const f = new File([text === 'groß' ? 'x'.repeat(524289) : text], name, { type }); FederwerkWebEditor.importHtml(f).catch((e) => note('Fehler', e.message)); await new Promise((x) => setTimeout(x, 30)); }, [a, b, c, d]);
      case 'export': return p.evaluate((ok) => { next.confirm = ok; FederwerkWebEditor.exportHtml().then((v) => note('fertig', String(v)), (e) => note('Fehler', e.message)); }, a);
      case 'details': return p.evaluate(async () => { document.querySelectorAll('#officeBlocks details').forEach((x) => { x.open = !x.open; }); await new Promise((x) => setTimeout(x, 20)); });
      case 'links': return p.evaluate((v) => { next.list = v; }, a);
      case 'fail': return p.evaluate(([name, on]) => { if (on) next[name] = { __error: name + ' kaputt' }; else delete next[name]; }, [a, b]);
      case 'hold': return p.evaluate((on) => { holding = on; if (!on) release(); }, a);
      case 'huge': return p.evaluate(() => { const t = document.querySelector('[aria-label="HTML-Quelltext"]'); if (!t) return; t.value += 'ä'.repeat(262145); t.dispatchEvent(new Event('input', { bubbles: true })); });
      case 'leave': return p.evaluate((close) => { document.querySelector('#viewOffice').classList.remove('active'); if (close) FederwerkWebEditor.close(); document.querySelector('#viewOffice').classList.toggle('active', !close); }, a);
    }
  },
};
compare(plan, { length: Number(process.env.STEPS || 220) }).then((bad) => process.exit(bad ? 1 : 0), (e) => { console.log(e.stack.slice(0, 800)); process.exit(1); });
