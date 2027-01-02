/* Huelle um Blood (src/text_editor.blood). Texteditor fuer Textboxen wie js/editor.js.
 * In Blood: Ansichtswechsel, Tasten, Formatwahl. Hier: Inhalt, Cursor, execCommand, Stil der
 * Textbox und Speichern. Die Funktionen sind global, index.html ruft sie direkt auf. */
let currentEditorBoxId = null;
let editorEvent = null;

const editorSafeHtml = h => (typeof GrimoireSanitize !== 'undefined'
  ? GrimoireSanitize.sanitizeHtml(h)
  : String(h == null ? '' : h));

/* Textbox einer Seite im Editor öffnen.
   Split-Screen: merkt sich den Pane (editorPaneIdx), damit Speichern auch nach
   Pane-Wechsel während des Editierens in die richtige Seite schreibt. */
function openTextEditorForBox(boxId, title) {
  const paneIdx = activePaneIdx();
  const page = panePage(paneIdx);
  if (!page) return;
  const box = page.texts.find(t => t.id === boxId);
  if (!box) return;
  editorPaneIdx = paneIdx;
  currentEditorBoxId = boxId;
  const overlay = document.getElementById('editorOverlay');
  const titleSpan = document.getElementById('editorTargetTitle');
  const editorContent = document.getElementById('editorContent');
  if (titleSpan) titleSpan.textContent = (title || 'Textbox').toUpperCase();
  resetEditorToRich(); // alte HTML-Textboxen laden unveraendert als Rich
  if (editorContent) {
    editorContent.innerHTML = editorSafeHtml(box.html || '');
    // Textfeld-Upgrade: Box-Stil (bzw. Default-Stil) in den Editor übernehmen,
    // damit computed-Auslese und "Als Standard" darauf aufbauen können.
    let st = GrimoirePencil.getTextDefault();
    if (box.fontSize != null) st.fontSize = box.fontSize;
    if (box.color != null) st.color = box.color;
    if (box.align != null) st.align = box.align;
    st = GrimoirePencil.sanitizeTextStyle(st);
    editorContent.style.fontSize = st.fontSize + 'px';
    editorContent.style.color = st.color;
    editorContent.style.textAlign = st.align;
  }
  if (overlay) {
    overlay.classList.add('active');
    setTimeout(() => { if (editorContent) editorContent.focus(); }, 50);
  }
}

function closeTextEditor() {
  const overlay = document.getElementById('editorOverlay');
  if (overlay) overlay.classList.remove('active');
  currentEditorBoxId = null;
  resetEditorToRich();
}

function saveTextEditor() {
  editorDrive('before-save'); // Source-Ansicht erst nach HTML zurueckwandeln
  const editorContent = document.getElementById('editorContent');
  if (currentEditorBoxId && editorContent) {
    const paneIdx = editorPaneIdx;
    const page = panePage(paneIdx);
    const box = page ? page.texts.find(t => t.id === currentEditorBoxId) : null;
    if (box) {
      const before = JSON.stringify(page);
      box.html = editorSafeHtml(editorContent.innerHTML);
      box.updatedAt = Date.now();
      // Such-Korpus verwerfen: der Stempel fasst Laenge+updatedAt, aber eine
      // Ersetzung gleicher Laenge ohne Stampf wuerde sonst alte Treffer zeigen.
      try { if (typeof GrimoireSearch !== 'undefined' && GrimoireSearch.dropCorpusCache) GrimoireSearch.dropCorpusCache(); } catch { /* Suche optional */ }
      // Box-Stil aus dem Editor-Container übernehmen (Roundtrip zum Default-Stil).
      const st = collectEditorStyle();
      if (st) { box.fontSize = st.fontSize; box.color = st.color; box.align = st.align; }
      if (typeof recordPanePageHistory === 'function' && JSON.stringify(page) !== before)
        recordPanePageHistory(paneIdx, page, before);
      try { if (typeof window !== 'undefined' && window.FederwerkLive) window.FederwerkLive.emitLocalText(box); } catch { /* Liveshare optional */ }
      touchPaneBook(paneIdx); // ohne neuen Stempel am Buch startet kein Sync
      persistSoon();
      if (typeof renderTextChange === 'function') renderTextChange(paneIdx, page);
      else { renderTextLayerFor(paneIdx); redrawPageThumb(page.id, paneIdx); }
    }
  }
  closeTextEditor();
}

/* Nach einem Ausfall von Blood: den offenen Text in seine Box uebernehmen. */
function rescueTextEditor() {
  const rich = document.getElementById('editorContent'), src = document.getElementById('editorSource');
  const box = currentEditorBoxId && rich && panePage(editorPaneIdx)?.texts.find(t => t.id === currentEditorBoxId);
  if (!box) return;
  const html = src && src.style.display !== 'none' && src.value ? FederBlood.rescueText(src.value) : FederBlood.rescueHtml(rich, box.html || '');
  if (html === (box.html || '')) return;
  box.html = html;
  box.updatedAt = Date.now();
  touchPaneBook(editorPaneIdx);
}

/* Textfeld-Upgrade: aktuellen Editor-Stil auslesen (computed des contenteditable)
   bzw. als Default-Stil (grimoireTextDefault, localStorage) speichern. */
function collectEditorStyle() {
  const editorContent = document.getElementById('editorContent');
  if (!editorContent) return null;
  const cs = window.getComputedStyle(editorContent);
  return GrimoirePencil.editorStyleFromComputed({ fontSize: cs.fontSize, color: cs.color, textAlign: cs.textAlign });
}

function saveEditorStyleAsDefault() {
  const st = collectEditorStyle();
  if (!st) { alert('Kein Stil auslesbar.'); return; }
  try { GrimoirePencil.setTextDefault(st); } catch { /* ignore */ }
  setSaveStatus('★ Standardstil gespeichert');
}

/* Markdown-Source-Toggle (SPEC-06 light, OFM-Subset SPEC-13):
   "MD"-Button schaltet zwischen Rich (contenteditable) und Source (Textarea).
   Alte HTML-Textboxen laden unveraendert (immer Rich); konvertiert wird nur
   beim Umschalten bzw. beim Speichern aus der Source-Ansicht. */
function grimoireMarkdownLib() {
  return (typeof GrimoireMarkdown !== 'undefined') ? GrimoireMarkdown : null;
}

/* Auftraege des Automaten; `rich` und `source` sind zwei Felder fuer denselben Text. */
const editorDrive = FederDom.automat('text-editor', {
  paint({ source, text, title }) {
    const toggle = document.getElementById('editorModeToggle');
    if (toggle) {
      toggle.textContent = text;
      toggle.classList.toggle('picked', source);
      toggle.title = title;
    }
    const overlay = document.getElementById('editorOverlay');
    if (overlay) overlay.classList.toggle('md-source', source);
    // Rich-Werkzeuge (execCommand) sind in der Source-Ansicht sinnlos -> sperren
    try {
      const tools = overlay ? overlay.querySelectorAll('.editor-toolbar button, .editor-toolbar select') : [];
      tools.forEach((el) => { if (el.id !== 'editorModeToggle') el.disabled = source; });
    } catch { /* ignore */ }
  },
  'show-rich'() {
    const rich = document.getElementById('editorContent');
    const src = document.getElementById('editorSource');
    if (rich) rich.style.display = 'block';
    if (src) { src.style.display = 'none'; src.value = ''; }
  },
  convert(source) {
    const rich = document.getElementById('editorContent');
    const src = document.getElementById('editorSource');
    if (!rich || !src) return { missing: true };
    const lib = grimoireMarkdownLib();
    if (source) {
      let mdText = rich.innerHTML || '';
      if (lib) { try { mdText = lib.htmlToMd(mdText); } catch { /* Fallback: Roh-HTML */ } }
      src.value = mdText;
    } else {
      let html = src.value || '';
      if (lib) { try { html = lib.mdToHtml(html); } catch { html = ''; } }
      rich.innerHTML = editorSafeHtml(html);
    }
    rich.style.display = source ? 'none' : 'block';
    src.style.display = source ? 'block' : 'none';
    return { source };
  },
  focus(source) {
    const field = document.getElementById(source ? 'editorSource' : 'editorContent');
    setTimeout(() => { try { field.focus(); } catch { /* ignore */ } }, 50);
  },
  sync: () => syncSourceToRich(),
  exec: ({ cmd, value }) => { document.execCommand(cmd, false, value); },
  prevent: () => editorEvent.preventDefault(),
  close: () => closeTextEditor(),
  save: () => saveTextEditor(),
});

function resetEditorToRich() { editorDrive('reset'); }
function toggleEditorMode() { editorDrive('toggle'); }
function setEditorMode(mode) { editorDrive('set', { mode: mode === 'source' ? 'source' : 'rich' }); }

/* Source-Ansicht vor dem Speichern nach HTML zurueckwandeln, damit der
   bestehende Speicher-Flow (box.html) unveraendert bleibt. */
function syncSourceToRich() {
  const rich = document.getElementById('editorContent');
  const src = document.getElementById('editorSource');
  if (!rich || !src) return;
  const lib = grimoireMarkdownLib();
  if (lib) { try { rich.innerHTML = editorSafeHtml(lib.mdToHtml(src.value || '')); } catch { /* ignore */ } }
}

function applyEditorFormat(val) { if (val) editorDrive('format', { value: String(val) }); }

document.addEventListener('keydown', (e) => {
  const overlay = document.getElementById('editorOverlay');
  if (!overlay || !overlay.classList.contains('active')) return;
  editorEvent = e;
  editorDrive('key', { key: String(e.key), mod: !!(e.ctrlKey || e.metaKey) });
});
