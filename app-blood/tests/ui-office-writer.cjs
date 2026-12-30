/* Office-Writer im echten Browser gegen das Original: tippen, markieren, formatieren, teilen,
 * importieren, Dokument wechseln. Der Autosave feuert auf Befehl statt nach 600 ms. */
const { T, compare } = require('./editor-kit.cjs');
const index = T.read(T.repo, 'index.html');
const html = '<!doctype html><style>[hidden]{display:none}.view{display:none}.view.active{display:block}.fw-office-block{min-height:20px}</style><body><div id="viewLibrary" class="view active"></div><div id="viewBook" class="view"></div>' + T.cut(index, 'id="viewOffice"');
const doc = (r, pick, id) => ({ id, title: pick(['Aufsatz', 'Ä <b>', 'x']), updatedAt: 1, pages: [], office: { kind: 'doc', blocks: Array.from({ length: 1 + r(4) }, (_, i) => ({ id: id + '-' + i, type: pick(['p', 'p', 'h1', 'h2', 'quote', 'code', 'hr', 'ul']), html: pick(['', 'Hallo Welt', 'eins <b>zwei</b> drei', '<i>Ä</i> 😀', 'mit <a href="https://x.de">Link</a>', '<ul><li>a</li><li>b</li></ul>', 'a<script>1</script>']) })) } });
const plan = {
  name: 'office-writer', html, base: ['sanitize.js', 'office-doc.js'], modules: ['web-document.js', 'web-editor.js', 'office-writer.js'],
  selectors: ['#officeBlocks', '#officeStatus', '#officeToolbar', '.fw-office-bar', 'dialog'],
  // Das Original verliert beim Speichern die lose erste Zeile vor einem <div> (siehe linesOf in der
  // Huelle). Verglichen wird mit dem Original samt genau dieser Korrektur; FW_RAW=1 laesst sie weg.
  patch(file, source) {
    if (file !== 'office-writer.js' || process.env.FW_RAW) return source;
    const fix = /  function linesOf\(node\) \{[\s\S]*?\n  \}\n/.exec(T.read(T.root, 'host/office-writer.js'))[0], old = "Array.from(node.children).filter((c) => c.tagName === 'DIV')";
    if (source.split(old).length !== 2) throw new Error('readBack im Original geaendert');
    return source.replace(old, 'linesOf(node)').replace('  let idSeq = 0;', fix + '  let idSeq = 0;');
  },
  prepare: () => {
    // Unabhaengig vom Vergleich: ist nichts mehr zu speichern, steht jeder sichtbare Text im Buch.
    window.lost = () => {
      const b = state.books.find((x) => x.id === state.openOfficeId); if (!b || b.office.kind !== 'doc' || pending() || !window.flushed) return '';
      const box = document.createElement('div'); box.innerHTML = b.office.blocks.map((x) => x.html).join('');
      const bare = (n) => n.textContent.replace(/\s+/g, ''), seen = bare(document.querySelector('#officeBlocks')), kept = bare(box);
      return seen === kept ? '' : seen + ' <> ' + kept;
    };
    const plain = window.setTimeout, stop = window.clearTimeout; let id = 1e6; const waits = new Map();
    window.setTimeout = (f, ms, ...a) => { if (ms !== 600) return plain(f, ms, ...a); waits.set(++id, f); return id; };
    window.clearTimeout = (n) => (waits.delete(n) ? undefined : stop(n));
    window.autosave = () => { const all = [...waits.values()]; waits.clear(); all.forEach((f) => f()); window.flushed = all.length > 0; };
    window.pending = () => waits.size;
    window.state = { books: [], openOfficeId: null };
    window.persistNow = () => note('persistNow'); window.persistSoon = () => note('persistSoon'); window.renderLibrary = () => note('renderLibrary');
    window.createOfficeDoc = (k) => { note('neu', k); const b = FederwerkOfficeDoc.create(k, 'Neu'); b.id = 'neu' + state.books.length; state.books.push(b); FederwerkOfficeWriter.openBook(b.id); };
    window.download = (...a) => note('download', ...a);
    window.prompt = (...a) => { note('prompt', a); return 'url' in next ? next.url : 'https://a.de'; };
    window.FederwerkDialog = { prompt: answer('titel', 'Neuer Name'), confirm: answer('confirm', true) };
    window.FederwerkIserv = { pickDocument: () => note('iserv'), previewLink: (...a) => note('previewLink', a) };
    window.FederwerkApi = { sharedOfficeList: answer('list', []), sharedOfficeCreate: answer('create', { invitationToken: 'T'.repeat(43) }) };
    navigator.clipboard.writeText = answer('clipboard', undefined);
    window.FederwerkOfficeEngine = { sniff: answer('sniff', { ok: true, value: { kind: 'docx' } }), docxToJson: answer('docx', { ok: true, value: { n: 2 } }), jsonToDocx: answer('export', { ok: true, value: new Uint8Array([1]) }) };
    window.FederwerkOfficeBridge = { toDocJson: (b) => { note('toDocJson', b.office.blocks); return {}; }, fileName: (b, e) => b.title + '.' + e,
      fromDocJson: (v) => { if (v.kaputt) throw new Error('kaputt'); return { title: v.title, warnungen: v.w || [], blocks: Array.from({ length: v.n }, (_, i) => ({ id: 'i' + i, type: i ? 'p' : 'h1', html: 'Import ' + i + '<b>x</b>' })) }; } };
    HTMLAnchorElement.prototype.click = function () { note('Datei', this.download); };
    navigation.addEventListener('navigate', (e) => { note('gehe', e.destination.url); if (e.cancelable) e.preventDefault(); });
  },
  start: () => {},
  state: () => ({ books: state.books, open: state.openOfficeId, wartet: pending(), views: [...document.querySelectorAll('.view')].map((v) => v.className) }),
  step: (r, pick) => pick([
    () => ['type', pick(['a', 'Wort ', 'ä', '😀', '<b>', ' '])], () => ['type', pick(['neu', 'xyz '])], () => ['type', 'mehr Text '],
    () => ['key', pick(['Enter', 'Enter', 'Shift+Enter', 'Backspace', 'Delete', 'Tab', 'Escape'])],
    () => ['key', pick(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'])],
    () => ['key', pick(['Shift+ArrowLeft', 'Shift+Home', 'Control+Shift+ArrowLeft', 'Control+a', 'Shift+ArrowDown'])],
    () => ['key', pick(['Control+b', 'Control+i', 'Control+u', 'Control+s', 'Control+z', 'Control+Shift+z', 'Control+B', 'Control+Alt+b'])],
    () => ['click', r(6), r(100)], () => ['click', r(6), r(100)], () => ['double', r(6), r(60)],
    () => ['tool', r(8)], () => ['tool', r(8)], () => ['tool', r(5)], () => ['touch', r(8)],
    () => ['more'], () => ['kind', pick(['p', 'h1', 'h2', 'h3', 'quote', 'code', 'hr'])],
    () => ['autosave'], () => ['autosave'],
    () => ['open', r(8) === 0 ? 'web' : 'd' + r(3), doc(r, pick, 'd' + r(3))], () => ['close'],
    () => ['link', pick(['Heft.pdf', '', '<b>a&b</b>', 'x'.repeat(230)]), pick(['/api/iserv/content?path=a%2Fb', '/api/iserv/content?path=a&x="y"', 'https://boese/api/iserv/content?path=', 'javascript:alert(1)', ''])],
    () => ['insert', pick(['<p>IServ</p>', '<script>1</script>', '', '<b>f</b><i>k</i>'])],
    () => ['iservklick'],
    () => ['import', pick([{ ok: true, value: { kind: 'docx' } }, { ok: true, value: { kind: 'docx' } }, { ok: true, value: { kind: 'xlsx' } }, { ok: true, value: {} }, { ok: false, error: 'leer' }]), pick([{ ok: true, value: { n: 2, title: 'Titel' } }, { ok: true, value: { n: 1, w: ['Bild fehlt'] } }, { ok: true, value: { kaputt: 1 } }, { ok: false, error: 'defekt' }])],
    () => ['button', pick(['#officeExport', '#officeEmailShare', '#officeNew', '#officeRename', '#officeIservInsert', '#officeBack'])],
    () => ['answers', { titel: pick(['', ' ', ' Anders ', null, 'Aufsatz']), url: pick(['https://b.de', '', null, 'javascript:1']) }],
    () => ['share'], () => ['share'], () => ['dialog', r(4)], () => ['dialog', r(4)], () => ['shareset', pick([[], [{ id: 'ow/ä 1', title: '<b>', revision: 3 }, { id: 'b', title: 'B', revision: 1 }], { __error: 'x' }]), pick([{ invitationToken: 'K' }, { __error: 'voll' }])],
    () => ['hold', r(3) === 0], () => ['hold', false],
  ])(),
  async act(p, [what, a, b]) {
    if (what !== 'autosave') await p.evaluate(() => { window.flushed = false; });
    const visible = (sel, n) => p.evaluate(([s, i]) => { const e = document.querySelectorAll(s)[i]; if (!e || !e.checkVisibility()) return null; e.scrollIntoView({ block: 'center' }); const q = e.getBoundingClientRect(), top = document.elementFromPoint(q.x + q.width / 2, q.y + q.height / 2); return top && (top === e || e.contains(top)) ? [q.x, q.y, q.width, q.height] : null; }, [sel, n]);
    switch (what) {
      case 'type': return p.keyboard.insertText(a);
      case 'key': return p.keyboard.press(a);
      case 'click': case 'double': { const q = await visible('.fw-office-block', a); if (q) await p.mouse.click(q[0] + Math.min(b, q[2] - 2), q[1] + q[3] / 2, { clickCount: what === 'double' ? 2 : 1, delay: 0 }); return; }
      case 'tool': { const q = await visible('.fw-office-btn', a); if (q) await p.mouse.click(q[0] + q[2] / 2, q[1] + q[3] / 2); return; }
      case 'touch': return p.evaluate((i) => { const x = document.querySelectorAll('.fw-office-btn')[i]; x.dispatchEvent(new Event('touchstart', { bubbles: true })); x.click(); }, a);
      case 'more': { const q = await visible('.fw-office-overflow summary', 0); if (q) await p.mouse.click(q[0] + 5, q[1] + 5); return; }
      case 'kind': return p.evaluate((k) => { const s = document.querySelector('#officeType'); if (!s.checkVisibility()) return; s.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); s.focus(); s.value = k; s.dispatchEvent(new Event('change', { bubbles: true })); }, a);
      case 'autosave': return p.evaluate(() => autosave());
      case 'open': return p.evaluate(([id, d]) => { if (id === 'web') { if (!state.books.some((x) => x.id === 'web')) { const w = FederwerkOfficeDoc.create('web', 'W'); w.id = 'web'; state.books.push(w); } } else { const i = state.books.findIndex((x) => x.id === d.id); if (i < 0) state.books.push(d); else state.books[i] = d; id = d.id; } FederwerkOfficeWriter.openBook(id); }, [a, b]);
      case 'close': return p.evaluate(() => FederwerkOfficeWriter.closeOffice());
      case 'link': return p.evaluate(([n, u]) => note('Link', String(FederwerkOfficeWriter.insertIservLink(n, u))), [a, b]);
      case 'insert': return p.evaluate((h) => note('HTML', String(FederwerkOfficeWriter.insertIservHtml(h))), a);
      case 'iservklick': { const q = await visible('a[href^="/api/iserv"]', 0); if (q) await p.mouse.click(q[0] + q[2] / 2, q[1] + q[3] / 2); return; }
      case 'import': return p.evaluate(async ([s, d]) => { next.sniff = s; next.docx = d; const f = document.querySelector('#officeFile'), t = new DataTransfer(); t.items.add(new File(['x'], 'Datei.docx')); if (!f.accept.includes('docx')) return; f.files = t.files; f.dispatchEvent(new Event('change')); await new Promise((x) => setTimeout(x, 20)); }, [a, b]);
      case 'button': return p.evaluate(async (s) => { if (document.querySelector('dialog')) return; document.querySelector(s).click(); await new Promise((x) => setTimeout(x, 10)); }, a);
      case 'answers': return p.evaluate((x) => Object.assign(next, x), a);
      case 'share': return p.evaluate(() => { if (!document.querySelector('dialog')) document.querySelector('#officeSharedText')?.click(); });
      case 'dialog': return p.evaluate(async (i) => { const all = [...document.querySelectorAll('dialog button')].filter((x) => !x.hidden && !x.disabled); all[i % (all.length || 1)]?.click(); await new Promise((x) => setTimeout(x, 10)); }, a);
      case 'shareset': return p.evaluate(([l, c]) => { next.list = l; next.create = c; }, [a, b]);
      case 'hold': return p.evaluate((on) => { holding = on; if (!on) release(); }, a);
    }
  },
};
// Nur schreiben und formatieren in einem Dokument, das offen bleibt.
const writing = { ...plan, name: 'office-writer schreiben',
  start: () => { state.books.push({ id: 'd0', title: 'T', updatedAt: 1, pages: [], office: { kind: 'doc', blocks: [{ id: 'b0', type: 'p', html: '' }] } }); FederwerkOfficeWriter.openBook('d0'); },
  step(r, pick) {
    for (;;) { const s = plan.step(r, pick); if (['type', 'key', 'click', 'double', 'tool', 'touch', 'more', 'kind', 'autosave', 'link', 'insert'].includes(s[0]) || (s[0] === 'open' && s[1] !== 'web' && r(2))) return s; }
  } };
const run = { runs: 4, length: Number(process.env.STEPS || 200) };
Promise.all([compare(plan, run), compare(writing, run)]).then(([a, b]) => process.exit(a || b ? 1 : 0), (e) => { console.log(e.stack.slice(0, 800)); process.exit(1); });
