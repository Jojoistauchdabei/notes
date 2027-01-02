/* Huelle um Blood (src/office_writer.blood). Schnittstelle wie js/office-writer.js.
 *
 * In Blood: Werkzeugleiste, Tasten, Aufteilung in Absaetze, Beschriftungen, Pruefung der
 * IServ-Links, Statuszeile, E-Mail-Text und der Dialog der geteilten Textkopie. Hier: die
 * contenteditable-Absaetze, Auswahl und execCommand, Dateien, Uhr und Speichern. Absaetze
 * zeichnet nur `renderBlocks` neu, nie eine Ansicht: so bleiben Cursor und Getipptes stehen.
 * Jeder Block ist { id, type, html }; gespeichert wird nur, was sanitize.js durchlaesst. */
(function () {
  'use strict';

  const node = typeof module !== 'undefined' && module.exports;
  const B = node ? require('./bridge.js') : globalThis.FederBlood;
  const Dom = node ? require('./dom.js') : globalThis.FederDom;
  const call = (f, args) => B.callText(804, JSON.stringify({ f, ...args }));

  const D = () => (typeof window !== 'undefined' ? window.FederwerkOfficeDoc : null);
  const S = () => (typeof window !== 'undefined' ? window.GrimoireSanitize : null);

  const { blocks: BLOCK_TYPES, inline: INLINE } = JSON.parse(call('tables'));

  const SAVE_DEBOUNCE = 600;

  function el(id) { return document.getElementById(id); }

  function currentView() {
    if (typeof state === 'undefined') return null;
    const id = state.openOfficeId;
    if (!id) return null;
    return (state.books || []).find((b) => b && b.id === id) || null;
  }

  function requestSave(book) {
    book.updatedAt = Date.now();
    return typeof persistNow === 'function' ? persistNow('writer') : Promise.resolve(false);
  }

  /* -- Rendern ----------------------------------------------------------- */

function renderBlocks(book, host) {
  // Alte Range verwerfen: sie zeigt auf Knoten, die hier gleich ersetzt werden.
  savedRange = null;
  host.innerHTML = '';
  for (const block of book.office.blocks) {
    host.appendChild(renderBlock(block));
  }
}

function renderBlock(block) {
  const el_ = document.createElement(block.type === 'hr' ? 'hr' : 'div');
  el_.className = 'fw-office-block fw-office-b-' + block.type;
  el_.dataset.blockId = block.id;
  el_.dataset.blockType = block.type;
  el_.contentEditable = block.type === 'hr' ? 'false' : 'true';
  el_.spellcheck = block.type === 'code' ? 'false' : 'true';
  el_.innerHTML = block.type === 'hr' ? '<span class="fw-office-hr" contenteditable="false"></span>' : sanitize(block.html || '');
  return el_;
}

  /* Aktuellen Block aus der Auswahl ermitteln (für Absatztyp-Wechsel). */
  function blockOf(node, host) {
    let n = node;
    while (n && n !== host) {
      if (n.dataset && n.dataset.blockId) return n;
      n = n.parentNode;
    }
    return null;
  }

  function setBlockType(book, block, type) {
    if (!block) return;
    const idx = book.office.blocks.findIndex((b) => b.id === block.dataset.blockId);
    if (idx < 0) return;
    const html = block.dataset.blockType === 'hr' ? '' : block.innerHTML;
    book.office.blocks[idx] = {
      id: block.dataset.blockId,
      type: type,
      html: type === 'hr' ? '' : html,
    };
const host = block.parentNode;
    const neu = renderBlock(book.office.blocks[idx]);
    host.replaceChild(neu, block);
    focusEnd(neu);
    requestSave(book);
    updateToolbar();
  }

  function focusEnd(node) {
    if (!node) return;
    const r = document.createRange();
    r.selectNodeContents(node);
    r.collapse(false);
    const s = window.getSelection();
    s.removeAllRanges();
    s.addRange(r);
  }

  /* -- Speichern aus dem DOM --------------------------------------------- */

  /* Liest die aktuellen Blöcke zurück aus dem DOM. contentEditable-Umbrüche
   * (Div/Enter) erzeugen <div>-Verschachtelung – die wird zu einem Block pro
   * Zeile flachgezogen, damit das Modell wieder Blockform hat. */
  function readBack(book, host) {
    const found = [], rows = [];
    const nodes = host.children;
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (!node.dataset || !node.dataset.blockId) continue;
      const type = node.dataset.blockType || 'p';
      const lines = type === 'hr' ? [] : linesOf(node);
      found.push({ id: node.dataset.blockId, type, rows: lines.length, loose: !!lines[0]?.__fwLooseLine });
      rows.push([node, lines]);
    }
    const out = JSON.parse(call('split', { nodes: found })).map(([id, type, n, line]) => {
      const [node, lines] = rows[n];
      return { id, type, html: type === 'hr' ? '' : sanitize((line < 0 ? node : lines[line]).innerHTML) };
    });
    if (!out.length) out.push({ id: nodeIdFallback(), type: 'p', html: '' });
    book.office.blocks = out;
    return out;
  }

  /* Zeilen eines Absatzes, leer ohne Enter-Umbruch. Gewollte Abweichung vom Original: Chrome
   * laesst die erste Zeile lose vor dem ersten <div> stehen ("eins<div>zwei</div>"). Das Original
   * liest nur die <div> und verliert sie beim Speichern; hier wird Loses eine eigene Zeile. */
  function linesOf(node) {
    const isLine = (c) => c.tagName === 'DIV';
    if (!Array.from(node.children).some(isLine)) return [];
    const lines = []; let loose = null;
    for (const c of node.childNodes || Array.from(node.children).filter(isLine)) {
      if (isLine(c)) { loose = null; lines.push(c); continue; }
      if (!loose) {
        loose = document.createElement('div');
        loose.__fwLooseLine = true;
        lines.push(loose);
      }
      loose.appendChild(c.cloneNode(true));
    }
    return lines.filter((l) => l.isConnected !== false || l.innerHTML.trim());
  }

  let idSeq = 0;
  function nodeIdFallback() {
    idSeq += 1;
    return 'o-split-' + Date.now().toString(36) + '-' + idSeq.toString(36);
  }

  function sanitize(html) {
    const s = S();
    const h = String(html == null ? '' : html);
    return s && s.sanitizeHtml ? s.sanitizeHtml(h) : h;
  }

  /* -- Toolbar ----------------------------------------------------------- */

  /* Auswahl merken und wiederherstellen.
 * Ein Klick auf einen Toolbar-Knopf loescht im Browser die Auswahl im
 * contenteditable (der Button zieht den Fokus). Deshalb erst am mousedown
 * preventDefault – am click ist es zu spaet, dort ist die Auswahl schon weg.
 * Die gespeicherte Range deckt zusaetzlich den Fall ab, dass preventDefault
 * nicht greift (z. B. Touch, wo mousedown nicht ausgeloest wird). */
let savedRange = null;

function rememberSelection() {
    const sel = window.getSelection();
    if (sel && sel.rangeCount && sel.anchorNode) {
      const node = sel.anchorNode;
      const host = el('officeBlocks');
      if (host && (node === host || host.contains(node))) savedRange = sel.getRangeAt(0).cloneRange();
    }
  }

  function restoreSelection() {
    if (!savedRange) return false;
    // Nur verwenden, wenn die Range noch im Dokument haengt. Nach einem
    // Neuaufbau der Bloecke zeigt sie auf abgeraeumte Knoten -- removeAllRanges()
    // wuerde dann die aktuelle Auswahl loeschen und addRange schlaegt fehl, also
    // waere am Ende gar keine Auswahl mehr. Genau das passierte: nach dem
    // Oeffnen eines Dokuments hat der erste Klick auf einen Toolbar-Knopf nichts
    // getan.
    const node = savedRange.commonAncestorContainer;
    const host = el('officeBlocks');
    if (!node || !host || !(node === host || host.contains(node))) {
      savedRange = null;
      return false;
    }
    const sel = window.getSelection();
    try {
      sel.removeAllRanges();
      sel.addRange(savedRange);
      return true;
    } catch {
      savedRange = null;
      return false;
    }
  }

  function insertIservLink(name, url) {
    const book=currentView(),host=el('officeBlocks');if (!book||book.office.kind!=='doc'||!host)return false;
    restoreSelection();const block=blockOf(window.getSelection().anchorNode,host);if (!block)return false;
    const link=call('iserv-link',{name:String(name||''),url:String(url||'')});if (!link)return false;
    host.focus();document.execCommand('insertHTML',false,link);readBack(book,host);scheduleSave();return true;
  }

  function insertIservHtml(html) {
    const book=currentView(),host=el('officeBlocks');if (!book||book.office.kind!=='doc'||!host)return false;
    restoreSelection();const block=blockOf(window.getSelection()?.anchorNode,host);if (!block)return false;
    const safe=sanitize(String(html||''));if (!safe.trim())return false;
    host.focus();document.execCommand('insertHTML',false,safe);readBack(book,host);scheduleSave();return true;
  }

  async function previewDocxBytes(value) {
    const parts=engineUndBridge();if (!parts)throw new Error('Office-Engine fehlt.');
    const bytes=value instanceof Uint8Array?value:new Uint8Array(value);const result=await parts.e.docxToJson(bytes);if (!result.ok)throw new Error(result.error||'DOCX konnte nicht gelesen werden.');
    const converted=parts.b.fromDocJson(result.value),preview=document.createElement('div');preview.className='fw-office-docx-preview';
    for (const block of converted.blocks||[]){const node=renderBlock(block);node.contentEditable='false';preview.appendChild(node)}
    return sanitize(preview.innerHTML);
  }

  function execInline(book, cmd, value) {
    const host = el('officeBlocks');
    if (!host) return;
    restoreSelection();
    const block = blockOf(window.getSelection().anchorNode, host);
    if (!block) return;
    try {
      if (cmd === 'createLink') {
        const url = prompt('Link-Adresse (https://…)', 'https://');
        if (!url) return;
        document.execCommand('createLink', false, url);
      } else {
        document.execCommand(cmd, false, value || null);
      }
    } catch { /* execCommand ist nicht ueberall erlaubt */ }
    const idx = book.office.blocks.findIndex((b) => b.id === block.dataset.blockId);
    if (idx >= 0) {
      book.office.blocks[idx].html = sanitize(block.innerHTML);
      requestSave(book);
    }
    updateToolbar();
  }

  let toolbar = null; // Bauteil in #officeToolbar
  let shownStates = '';
  function updateToolbar() {
    if (!toolbar) return;
    const active = [];
    for (const { cmd } of INLINE) { try { if (document.queryCommandState(cmd)) active.push(cmd); } catch { /* unbekannter Befehl */ } }
    // Laeuft bei jeder Cursorbewegung: nur Aenderungen gehen hinueber.
    if (active.join() !== shownStates) { shownStates = active.join(); void toolbar.send('states', { active }); }
    updateStatusBar();
  }

  function updateStatusBar() {
    const book = currentView();
    const host = el('officeStatus');
    if (!host) return;
    if (!book) { host.textContent = ''; return; }
    const doc = D();
    const s = doc.stats(book);
    host.textContent = call('stats', { words: String(s.words), chars: String(s.chars), unit: String(s.unit) });
  }

  /* -- Autosave ---------------------------------------------------------- */

  function scheduleSave() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { saveTimer = null; flushSave(); }, SAVE_DEBOUNCE);
  }
  let saveTimer = null;

  /* -- Öffnen / Schließen ----------------------------------------------- */

  // The explicitly confirmed preview is visible plain text, never raw rich
  // blocks, hidden metadata, old revisions or the entire document.
  async function openSharedText(book) {
    if (currentView()?.id!==book.id||book.office.kind!=='doc')return;
    if (!await flushSave()) return;
    const dialog=document.createElement('dialog');
    // Ergebnis samt Stand nach dem Warten: ist der Dialog zu, bleibt es folgenlos.
    const later=async (fn,more)=>{let r;try{r=await fn();}catch (e){r={error:String((e&&e.message)||e)};}return {...more,...r,gone:!dialog.isConnected};};
    const ui=Dom.mount(dialog,'office-share',null,{
      'share-say':(text)=>{at(10).textContent=text;},
      'share-close':()=>dialog.close(),
      'share-list':(after)=>later(async ()=>({items:(await FederwerkApi.sharedOfficeList(book.id)).map((r)=>({id:String(r.id),title:String(r.title),revision:String(r.revision)}))}),{after}),
      'share-create':()=>later(async ()=>{const r=await FederwerkApi.sharedOfficeCreate({bookId:book.id,title:book.title,text:at(2).value,mode:at(4).value,expiresAt:Date.now()+Number(at(6).value)*3600000});return {origin:location.origin,token:String(r.invitationToken)};}),
      async 'share-copy'(link){try{await navigator.clipboard.writeText(link);return {ok:true};}catch{at(8).select();return {ok:false};}},
    });
    // Reihenfolge wie in `view` des Bauteils: 2 Vorschau, 4 Rolle, 6 Ablauf, 8 Gastlink, 10 Meldung.
    const at=(i)=>dialog.childNodes[i];
    at(2).value=el('officeBlocks').innerText||'';
    dialog.addEventListener('close',()=>{dialog.remove();ui.close(true);},{once:true});document.body.append(dialog);dialog.showModal();void ui.send('load');
  }
  function sharedTextAction(book){
    const menu=el('viewOffice')?.querySelector('.office-actions-menu');el('officeSharedText')?.remove();
    if (!menu||book.office.kind!=='doc')return;
    const b=document.createElement('button');b.type='button';b.id='officeSharedText';b.textContent='Geteilte Textkopie (WordCraft)';b.addEventListener('click',()=>{menu.closest('details').open=false;openSharedText(book);});menu.append(b);
  }

  function openBook(id) {
    const doc = D();
    const book = (state.books || []).find((b) => b && b.id === id);
    if (!book || !doc.isOfficeBook(book)) return;
    window.FederwerkWebEditor?.close();
    doc.normalize(book);
    sharedTextAction(book);

    if (typeof state !== 'undefined') state.openOfficeId = id;
    el('viewLibrary').classList.remove('active');
    const vp = el('viewBook');
    if (vp) vp.classList.remove('active');
    const vo = el('viewOffice');
    vo.querySelector('.office-actions').open = false;
    vo.dataset.kind = book.office.kind;
    vo.classList.add('active');

    el('officeTitle').textContent = book.title;
    el('officeKind').textContent = doc.kindLabel(book.office.kind);
    const emailButton = el('officeEmailShare');
    if (emailButton) emailButton.hidden = book.office.kind === 'web';
    const labels = JSON.parse(call('labels', { kind: book.office.kind }));
    if (emailButton) emailButton.title = labels.email;
    const dateiFeld2 = el('officeFile');
    if (dateiFeld2) dateiFeld2.accept = labels.accept;
    const importButton = el('officeImport');
    const exportButton = el('officeExport');
    if (importButton) {
      importButton.textContent = labels.import_text;
      importButton.title = labels.import_title;
      importButton.setAttribute('aria-label', labels.import_label);
    }
    if (exportButton) {
      exportButton.textContent = labels.export_text;
      exportButton.title = labels.export_title;
      exportButton.setAttribute('aria-label', labels.export_label);
    }

    if (book.office.kind !== 'doc') {
      // Der Writer-Block ist hier nur der Container für den HTML-Editor.
      // Tabellen und Präsentationen öffnet js/artcraft-host.js.
      el('officeToolbar').hidden = true;
      // Ohne die Papier-Flaeche: Raster und Buehne brauchen den ganzen Raum,
      // ein Blatt mit 78 Zeichen Breite wuerde sie auf eine Spalte
      // zusammenquetschen.
      const view = el('viewOffice');
      if (view) view.classList.add('fw-office-canvas');
      const editor = book.office.kind === 'web' ? window.FederwerkWebEditor : null;
      if (!editor || !editor.open(book)) {
        el('officeBlocks').innerHTML = '';
        const hint = document.createElement('p');
        hint.className = 'fw-office-placeholder';
        hint.textContent = doc.kindLabel(book.office.kind) + ' – der Editor hat nicht geladen. Bitte die Seite neu laden.';
        el('officeBlocks').appendChild(hint);
      }
      updateStatusBar();
      if (typeof renderLibrary === 'function') renderLibrary();
      return;
    }
    // Wieder zum Blatt: sonst bleibt die Tabelle nach einem Blick auf ein
    // Dokument ohne Papier und der Writer passt nicht mehr hinein.
    const view0 = el('viewOffice');
    if (view0) view0.classList.remove('fw-office-canvas');

    el('officeToolbar').hidden = false;
    renderBlocks(book, el('officeBlocks'));
    if (book.office.blocks.length === 1 && !book.office.blocks[0].html) {
      focusEnd(el('officeBlocks').firstElementChild);
    }
    updateStatusBar();
    updateToolbar();
    if (typeof renderLibrary === 'function') renderLibrary();
  }

  async function closeOffice() {
    const book = currentView();
    if (book) {
      if (book.office.kind === 'web') window.FederwerkWebEditor?.close();
      else await flushSave();
      if (typeof state !== 'undefined') state.openOfficeId = null;
      if (typeof renderLibrary === 'function') renderLibrary();
    }
    const vo = el('viewOffice');
    if (vo) vo.classList.remove('active');
    const vl = el('viewLibrary');
    if (vl) vl.classList.add('active');
  }

  /* -- Taste ------------------------------------------------------------- */

  async function onKeydown(ev) {
    const book = currentView();
    if (book?.office?.kind !== 'doc') return;
    const host = el('officeBlocks');
    const sel = window.getSelection();
    const block = host && sel && sel.anchorNode ? blockOf(sel.anchorNode, host) : null;

    // Welche Taste was bewirkt, steht in Blood: Strg+S, Enter, Strg+B/I/U.
    const act = call('key', { key: String(ev.key), mod: ev.ctrlKey || ev.metaKey, shift: ev.shiftKey, alt: ev.altKey, block: block ? block.dataset.blockType : '' });
    if (!act) return;
    if (act === 'enter') {
      // Der Browser legt die Zeile an; danach den Cursor hineinsetzen, damit readBack sie als
      // eigenen Block sieht. Shift+Enter bleibt der weiche Umbruch im selben Block.
      setTimeout(() => {
        if (!block.isConnected) return;
        const rows = Array.from(block.children).filter((c) => c.tagName === 'DIV');
        if (rows.length) focusEnd(rows[rows.length - 1]);
        scheduleSave();
      }, 0);
      return;
    }
    ev.preventDefault();
    if (act === 'save') await flushSave(); else execInline(book, act);
  }

  /* Sofort sichern (Strg+S): Autosave-Timer leeren, nicht den 600-ms-Weg
   * abwarten – sonst schließt der Tab kurz danach und der Stand fehlt. */
  async function flushSave() {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    const book = currentView();
    const host = el('officeBlocks');
    if (!book || !host) return true;
    if (host.querySelector('[data-block-id]')) readBack(book, host);
    const saved = await requestSave(book);
    updateStatusBar();
    return saved !== false;
  }

  /* Nach einem Ausfall von Blood: geaenderte Absaetze als reinen Text uebernehmen. */
  function rescue() {
    const book = currentView(), host = el('officeBlocks');
    if (book?.office?.kind !== 'doc' || !host?.querySelector('[data-block-id]')) return;
    const old = new Map(book.office.blocks.map((b) => [b.id, b]));
    book.office.blocks = Array.from(host.children).filter((c) => c.dataset?.blockId).map((c) => {
      const id = c.dataset.blockId, type = c.dataset.blockType || 'p', html = old.get(id)?.html || '';
      return { ...old.get(id), id, type, html: type === 'hr' ? '' : B.rescueHtml(c, html) };
    });
    book.updatedAt = Date.now();
  }

  /* -- DOCX rein und raus (office-bridge.js + office-engine.js) ----------- */

  const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

  function acceptFuerArt(kind) {
    return call('accept', { kind });
  }

  function sag(text) {
    const s = el('officeStatus');
    if (s) s.textContent = text;
  }

  function engineUndBridge() {
    const e = (typeof window !== 'undefined') ? window.FederwerkOfficeEngine : null;
    const b = (typeof window !== 'undefined') ? window.FederwerkOfficeBridge : null;
    if (!e || !b) sag('Office-Engine fehlt – bitte Seite neu laden.');
    return (e && b) ? { e, b } : null;
  }

  /* Import/Export laufen ueber die Art des geoeffneten Buchs. Die
   * Tabelle- und Folien-Editoren bringen ihre Dateikennung mit, damit hier
   * kein zweites Wissen ueber Endungen steht. */
  async function importDatei(datei) {
    const book = currentView();
    if (!book || !book.office) { sag('Kein Office-Dokument geöffnet.'); return; }
    if (book.office.kind !== 'doc' && book.office.kind !== 'web') return;
    if (book.office.kind === 'web') return window.FederwerkWebEditor?.importHtml(datei);
    const teile = engineUndBridge();
    if (!teile) return;
    let bytes;
    try { bytes = new Uint8Array(await datei.arrayBuffer()); }
    catch (e) { sag('Datei kann nicht gelesen werden: ' + (e && e.message ? e.message : String(e))); return; }
    const erkannt = await teile.e.sniff(bytes);
    if (!erkannt.ok) { sag('Dateityp konnte nicht erkannt werden: ' + erkannt.error); return; }
    const fremd = call('sniff', { found: String(erkannt.value.kind || '') });
    if (fremd) { sag(fremd); return; }
    return importDocx(datei);
  }

  async function exportDatei() {
    const book = currentView();
    if (!book || !book.office) return;
    if (book.office.kind !== 'doc' && book.office.kind !== 'web') return;
    if (book.office.kind === 'web') return window.FederwerkWebEditor?.exportHtml();
    return exportDocx();
  }
  /* Nur der Writer hat eine Flaeche fuer Bloecke. Tabelle und Praesentation
   * laufen ueber ihre eigenen Editoren, nicht ueber exportDocx. */
  function pruefeDokument(book) {
    if (!book) { sag('Kein Dokument geöffnet.'); return false; }
    if (!book.office || book.office.kind !== 'doc') {
      sag('DOCX gibt es nur für Dokumente.');
      return false;
    }
    return true;
  }

  async function importDocx(datei) {
    const book = currentView();
    if (!pruefeDokument(book)) return;
    const teile = engineUndBridge();
    if (!teile) return;

    sag('DOCX wird gelesen …');
    let r;
    try {
      r = await teile.e.docxToJson(new Uint8Array(await datei.arrayBuffer()));
    } catch (e) {
      sag('Import fehlgeschlagen: ' + (e && e.message ? e.message : String(e)));
      return;
    }
    if (!r.ok) { sag('Import fehlgeschlagen: ' + r.error); return; }

    let uebertragen;
    try {
      uebertragen = teile.b.fromDocJson(r.value);
    } catch (e) {
      sag('Import fehlgeschlagen: ' + (e && e.message ? e.message : String(e)));
      return;
    }

    book.office.blocks = uebertragen.blocks;
    if (uebertragen.title) book.title = uebertragen.title;
    requestSave(book);
    renderBlocks(book, el('officeBlocks'));
    const titelFeld = el('officeTitle');
    if (titelFeld) titelFeld.textContent = book.title;
    updateStatusBar();
    sag(call('imported', { count: String(uebertragen.blocks.length), name: String(datei.name), ...(uebertragen.warnungen.length ? { warning: String(uebertragen.warnungen[0]) } : {}) }));
  }

  async function exportDocx() {
    const book = currentView();
    const teile = engineUndBridge();
    if (!teile) return;

    // Ungespeichertes aus dem contenteditable holen, sonst exportiert der
    // Export den Stand von vor dem letzten Tippen.
    readBack(book, el('officeBlocks'));
    sag('DOCX wird erzeugt …');

    const r = await teile.e.jsonToDocx(teile.b.toDocJson(book));
    if (!r.ok) { sag('Export fehlgeschlagen: ' + r.error); return; }

    const name = teile.b.fileName(book, 'docx');
    const blob = new Blob([r.value], { type: DOCX_MIME });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
    sag('Exportiert: ' + name);
  }

  function mailto(subject, body) {
    const url = 'mailto:?subject=' + window.encodeURIComponent(subject) + '&body=' + window.encodeURIComponent(body);
    window.location.href = url;
  }

  async function emailShareOffice() {
    const book = currentView();
    const host = el('officeBlocks');
    if (!book || !host) return;
    if (book.office.kind !== 'doc') {
      const file = await exportDatei();
      if (file) mailto(book.title, 'Bitte die heruntergeladene Datei „' + file + '“ anhängen.');
      return;
    }
    readBack(book, host);
    const text = call('mail', { blocks: book.office.blocks.map((b) => {
      const box = document.createElement('div'); box.innerHTML = b.html || '';
      return { type: b.type, text: box.textContent || '' };
    }) });
    mailto(book.title || 'Federwerk-Dokument', text);
  }

  /* -- Start ------------------------------------------------------------- */

  function boot() {
    if (!el('viewOffice')) return;

    const bar = el('officeToolbar');
    toolbar = Dom.mount(bar, 'office-toolbar', null, {
      'writer-remember': rememberSelection,
      'writer-exec': (cmd) => { const book = currentView(); if (book) execInline(book, cmd); },
      'writer-kind'(kind) {
        const book = currentView();
        const host = el('officeBlocks');
        restoreSelection();
        const block = host && window.getSelection().anchorNode ? blockOf(window.getSelection().anchorNode, host) : null;
        if (book && block) setBlockType(book, block, kind);
      },
    });
    // Passiv wie im Original, damit Wischen ueber die Leiste fluessig bleibt.
    bar.addEventListener('touchstart', (ev) => { if (ev.target.closest('.fw-office-btn')) rememberSelection(); }, { passive: true });

    el('officeBack').onclick = closeOffice;
    el('officeRename').onclick = async () => {
      const book = currentView();
      if (!book) return;
      const title = await window.FederwerkDialog.prompt('Dokumentname', book.title, {maxLength: 180});
      const name = call('rename', { title: String(title ?? ''), current: book.title });
      if (!name) return;
      book.title = name;
      el('officeTitle').textContent = book.title;
      requestSave(book);
    };
    document.addEventListener('click', event => {
      if (!event.target.closest('.office-actions summary')) document.querySelector('.office-actions').open = false;
    });

      const dateiFeld = el('officeFile');
      const importKnopf = el('officeImport');
      const exportKnopf = el('officeExport');
      // Das Dateifeld nimmt alle drei Office-Arten an; welcher Endung der
      // Dialog beim Klick vorschlaegt, richtet sich nach dem geoeffneten Buch.
      if (dateiFeld) dateiFeld.accept = acceptFuerArt('doc');
      if (importKnopf && dateiFeld) {
        importKnopf.onclick = function () {
          const book = currentView();
          dateiFeld.accept = acceptFuerArt(book && book.office ? book.office.kind : 'doc');
          dateiFeld.click();
        };
        dateiFeld.onchange = function () {
          const datei = dateiFeld.files && dateiFeld.files[0];
          dateiFeld.value = '';
          if (datei) importDatei(datei);
        };
      }
      if (exportKnopf) exportKnopf.onclick = exportDatei;
      const emailKnopf = el('officeEmailShare');
      if (emailKnopf) emailKnopf.onclick = emailShareOffice;

      // Aus dem Writer heraus ein weiteres Dokument anlegen. Vorher gab es den
      // Knopf nur in der Bibliothek - wer im Editor war und ein zweites
      // Dokument brauchte, musste erst zurueckklicken.
      const iservInsert = el('officeIservInsert');if (iservInsert) iservInsert.onclick=()=>{el('viewOffice').querySelector('.office-actions').open=false;window.FederwerkIserv?.pickDocument()};
      const neuKnopf = el('officeNew');
      if (neuKnopf) {
        neuKnopf.onclick = function () {
          closeOffice();
          createOfficeDoc('doc');
        };
      }

    el('officeBlocks').addEventListener('input', () => { if (currentView()?.office.kind !== 'doc') return; rememberSelection(); updateToolbar(); scheduleSave(); });
    el('officeBlocks').addEventListener('keyup', () => { rememberSelection(); updateToolbar(); });
    el('officeBlocks').addEventListener('mouseup', () => { rememberSelection(); updateToolbar(); });
    document.addEventListener('selectionchange', () => {
      if (el('viewOffice').classList.contains('active')) { rememberSelection(); updateToolbar(); }
    });

    // Klick auf einen Absatz setzt den Typ-Selektor.
    el('officeBlocks').addEventListener('click', (ev) => {
      const host = el('officeBlocks');
      const iservLink=ev.target.closest?.('a[href^="/api/iserv/content?path="]');
      if (iservLink && host.contains(iservLink)) {ev.preventDefault();const url=new URL(iservLink.getAttribute('href'),location.origin);window.FederwerkIserv?.previewLink(url.searchParams.get('path')||'',iservLink.textContent||'IServ-Datei');return;}
      const block = blockOf(ev.target, host);
      if (block) void toolbar.send('block', { kind: block.dataset.blockType || 'p' });
    });

    document.addEventListener('keydown', onKeydown);
  }

  // document fehlt in Node – ohne diese Abfrage waere das Modul dort nicht
  // einmal ladbar, und die reine Logik (readBack, sanitize) waere nicht testbar.
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();
  }

if (typeof window !== 'undefined') window.FederwerkOfficeWriter = {
      openBook, closeOffice, flushSave, rescue, readBack, sanitize, updateToolbar,
      importDocx, exportDocx, insertIservLink, insertIservHtml, previewDocxBytes, DOCX_MIME,
      BLOCK_TYPES, INLINE,
    };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { readBack, sanitize, BLOCK_TYPES, INLINE };
  }
})();
