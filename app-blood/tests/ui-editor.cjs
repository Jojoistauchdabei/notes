/* Textbox-Editor (Overlay mit Rich- und Markdown-Ansicht) im echten Browser gegen das Original. */
const { T, compare } = require('./editor-kit.cjs');
const html = '<!doctype html><style>.editor-overlay{display:none}.editor-overlay.active{display:block}</style><body>' + T.cut(T.read(T.repo, 'index.html'), 'id="editorOverlay"');
const HTMLS = ['', 'Hallo <b>Welt</b>', '<h1>Ä</h1><p>Text 😀</p>', '<ul><li>a</li><li>b</li></ul>', '<script>1</script>x', 'a<br>b'];
const plan = {
  name: 'editor', html, base: ['sanitize.js', 'pencil.js', 'markdown.js'], modules: ['editor.js'],
  selectors: ['#editorOverlay'],
  prepare: () => {
    window.editorPaneIdx = 0; window.pages = [0, 1].map((i) => ({ id: 'p' + i, texts: [{ id: 'box', html: 'Hallo <b>Welt</b>' }, { id: 'zwei', html: '', fontSize: 30, color: '#ff0000', align: 'center' }] }));
    window.pane = 0; window.activePaneIdx = () => pane; window.panePage = (i) => pages[i];
    for (const f of ['touchPaneBook', 'persistSoon', 'renderTextLayerFor', 'redrawPageThumb', 'setSaveStatus']) window[f] = (...a) => note(f, a);
    window.GrimoireSearch = { dropCorpusCache: () => note('cache') }; window.FederwerkLive = { emitLocalText: (b) => note('live', b) };
  },
  start: async () => { openTextEditorForBox('box', 'Textbox'); await new Promise((f) => setTimeout(f, 80)); },
  state: () => ({ pages, stil: localStorage.getItem('grimoireTextDefault'), offen: document.querySelector('#editorOverlay').className }),
  step: (r, pick) => pick([
    () => ['type', pick(['a', 'Wort ', 'ä😀', '**fett** ', '# ', '- ', '<b>'])], () => ['type', pick(['neu', 'xyz '])], () => ['type', 'mehr '],
    () => ['key', pick(['Enter', 'Shift+Enter', 'Backspace', 'ArrowLeft', 'ArrowUp', 'Home', 'End', 'Shift+Home', 'Control+a', 'Control+b', 'Control+z'])],
    () => ['key', pick(['Enter', 'ArrowLeft', 'Shift+ArrowLeft', 'Shift+ArrowLeft'])],
    () => ['key', 'Control+e'], () => ['key', pick(['Control+E', 'Control+Shift+E'])], () => ['key', pick(['Escape', 'Control+Enter', 'Control+Enter'])],
    () => ['tool', r(16)], () => ['tool', r(16)], () => ['format', pick(['p', 'h1', 'h2', 'h3', 'font-2', 'font-5', 'font-6', '', 'font-', 'h4'])],
    () => ['open', pick(['box', 'zwei', 'fehlt']), pick([undefined, 'Straße', 'x']), r(2), pick([null, ...HTMLS])], () => ['open', 'box', 'Textbox', 0, null],
    () => ['mode', pick(['source', 'rich', 'quatsch'])], () => ['button', pick(['Übernehmen', 'Abbrechen', 'Stil als Standard speichern'])], () => ['wait'],
  ])(),
  async act(p, [what, a, b, c, d]) {
    switch (what) {
      case 'type': return p.keyboard.insertText(a);
      case 'key': return p.keyboard.press(a);
      case 'tool': { const q = await p.evaluate((i) => { const x = document.querySelectorAll('.editor-toolbar button')[i]; if (!x || !x.checkVisibility()) return null; const k = x.getBoundingClientRect(); return [k.x + k.width / 2, k.y + k.height / 2]; }, a); if (q) await p.mouse.click(q[0], q[1]); return; }
      case 'format': return p.evaluate((v) => applyEditorFormat(v), a);
      case 'open': return p.evaluate(([id, title, i, h]) => { pane = i; const x = pages[i].texts.find((t) => t.id === id); if (x && h !== null) x.html = h; openTextEditorForBox(id, title); }, [a, b, c, d]);
      case 'mode': return p.evaluate((m) => setEditorMode(m), a);
      case 'button': return p.evaluate((l) => document.querySelector('#editorOverlay .editor-footer [aria-label="' + l + '"]').click(), a);
      case 'wait': return;
    }
  },
};
// Der Fokus wandert nach 50 ms: jeden Schritt so lange warten.
const act = plan.act; plan.act = async (p, s) => { await act(p, s); if (['open', 'mode', 'wait', 'tool'].includes(s[0]) || /^Control\+(Shift\+)?[eE]$/.test(s[1])) await p.waitForTimeout(70); };
compare(plan, { runs: 4, length: Number(process.env.STEPS || 250) }).then((bad) => process.exit(bad ? 1 : 0), (e) => { console.log(e.stack.slice(0, 800)); process.exit(1); });
