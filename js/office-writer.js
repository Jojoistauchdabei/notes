/* Federwerk Office Writer – Blöcke, Inline-Formatierung, Toolbar.
 *
 * Bewusst contenteditable statt contenteditable-freiem Zeilenmodell: Federwerk
 * speichert Textboxen bereits als sanitiztes HTML über GrimoireSanitize
 * (js/sanitize.js), und dieses Sicherheitsmodell wird hier übernommen statt ein
 * eigenes erfunden. Jeder Block ist { id, type, html } – der Typ kommt aus
 * FederwerkOfficeDoc.BLOCK_TYPES.
 *
 * Formatierung läuft über execCommand: es ist die einzige API, die in allen
 * Browsern Auswahl-Formatierung über die Blockgrenze hinweg kann. Was danach
 * gespeichert wird, wird sanitiziert – execCommand erzeugt keine Tags, die das
 * sanitizeHtml nicht kennt.
 *
 * Autosave: zeitversetzt (600 ms) in den Federwerk-Speicher über den von
 * app.js gesetzten Hook OfficeDoc = { save(book) }.
 */
(function () {
  'use strict';

  const D = () => (typeof window !== 'undefined' ? window.FederwerkOfficeDoc : null);
  const S = () => (typeof window !== 'undefined' ? window.GrimoireSanitize : null);

  const BLOCK_TYPES = [
    { type: 'p', label: 'Absatz' },
    { type: 'h1', label: 'Überschrift 1' },
    { type: 'h2', label: 'Überschrift 2' },
    { type: 'h3', label: 'Überschrift 3' },
    { type: 'quote', label: 'Zitat' },
    { type: 'code', label: 'Code' },
    { type: 'hr', label: 'Trennlinie' },
  ];

  const INLINE = [
    { cmd: 'bold', label: 'Fett', key: 'Mod+B' },
    { cmd: 'italic', label: 'Kursiv', key: 'Mod+I' },
    { cmd: 'underline', label: 'Unterstrichen', key: 'Mod+U' },
    { cmd: 'strikeThrough', label: 'Durchgestrichen', key: null },
    { cmd: 'insertUnorderedList', label: 'Aufzählung', key: null },
    { cmd: 'insertOrderedList', label: 'Nummerierung', key: null },
    { cmd: 'createLink', label: 'Link', key: null },
    { cmd: 'removeFormat', label: 'Format zurücksetzen', key: null },
  ];

  const SAVE_DEBOUNCE = 600;

  function el(id) { return document.getElementById(id); }

  function currentView() {
    if (typeof state === 'undefined') return null;
    const id = state.openOfficeId;
    if (!id) return null;
    return (state.books || []).find((b) => b && b.id === id) || null;
  }

  function officeContext() {
    return (typeof state !== 'undefined' && state.office) ? state.office : null;
  }

  function requestSave(book) {
    book.updatedAt = Date.now();
    const ctx = officeContext();
    if (ctx && typeof ctx.save === 'function') { ctx.save(book); return; }
    if (typeof persistNow === 'function') persistNow();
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
    const out = [];
    const nodes = host.children;
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (!node.dataset || !node.dataset.blockId) continue;
      const type = node.dataset.blockType || 'p';
      if (type === 'hr') {
        out.push({ id: node.dataset.blockId, type: 'hr', html: '' });
        continue;
      }
      const rows = Array.from(node.children).filter((c) => c.tagName === 'DIV');
      if (rows.length) {
        for (const row of rows) {
          out.push({
            id: node.dataset.blockId + ':' + out.length,
            type: /^[h][1-3]$/.test(type) ? 'p' : type,
            html: sanitize(row.innerHTML),
          });
        }
      } else {
        out.push({ id: node.dataset.blockId, type, html: sanitize(node.innerHTML) });
      }
    }
    if (!out.length) out.push({ id: nodeIdFallback(), type: 'p', html: '' });
    book.office.blocks = out;
    return out;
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
    const safeName=String(name||'IServ-Datei').replace(/[<>]/g,'').slice(0,200),safeUrl=String(url||'');if (!safeUrl.startsWith('/api/iserv/content?path='))return false;
    host.focus();document.execCommand('insertHTML',false,'<a href="'+safeUrl.replace(/&/g,'&amp;').replace(/"/g,'&quot;')+'">'+safeName+'</a>');readBack(book,host);scheduleSave();return true;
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
      const s = S();
      book.office.blocks[idx].html = s && s.sanitizeHtml
        ? s.sanitizeHtml(block.innerHTML)
        : sanitize(block.innerHTML);
      requestSave(book);
    }
    updateToolbar();
  }

  function updateToolbar() {
    if (!document.querySelector('.fw-office-toolbar')) return;
    for (const btn of document.querySelectorAll('[data-fw-office-cmd]')) {
      const cmd = btn.dataset.fwOfficeCmd;
      let active = false;
      try { active = !!document.queryCommandState(cmd); } catch { active = false; }
      btn.classList.toggle('is-active', active);
    }
    const host = el('officeBlocks');
    const sel = window.getSelection();
    const block = host && sel && sel.anchorNode ? blockOf(sel.anchorNode, host) : null;
    const type = block ? block.dataset.blockType : '';
    for (const sel2 of document.querySelectorAll('[data-fw-office-type]')) {
      sel2.classList.toggle('is-active', sel2.dataset.fwOfficeType === type);
    }
    updateStatusBar();
  }

  function updateStatusBar() {
    const book = currentView();
    const host = el('officeStatus');
    if (!host) return;
    if (!book) { host.textContent = ''; return; }
    const doc = D();
    const s = doc.stats(book);
    host.textContent = s.words + ' Wörter · ' + s.chars + ' Zeichen · ' + s.unit;
  }

  /* -- Autosave ---------------------------------------------------------- */

  function scheduleSave() {
    const ctx = officeContext();
    if (ctx && typeof ctx.dirty === 'function') ctx.dirty();
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { saveTimer = null; flushSave(); }, SAVE_DEBOUNCE);
  }
  let saveTimer = null;

  /* -- Öffnen / Schließen ----------------------------------------------- */

  // The explicitly confirmed preview is visible plain text, never raw rich
  // blocks, hidden metadata, old revisions or the entire document.
  function openSharedText(book) {
    if (currentView()?.id!==book.id||book.office.kind!=='doc')return;
    flushSave();
    const dialog=document.createElement('dialog');dialog.setAttribute('aria-label','Geteilte Textkopie (WordCraft)');
    Object.assign(dialog.style,{maxWidth:'min(92vw,42rem)',width:'100%'});
    const make=(tag,text)=>{const x=document.createElement(tag);if (text)x.textContent=text;return x;};
    const button=(text,fn)=>{const b=make('button',text);b.type='button';b.addEventListener('click',fn);return b;};
    const role=make('select');role.setAttribute('aria-label','Gastrolle');
    for (const [v,t] of [['read','Nur lesen'],['edit','Bearbeiten']]){const o=make('option',t);o.value=v;role.append(o);}
    const expiry=make('select');expiry.setAttribute('aria-label','Gültigkeit');
    for (const [v,t] of [['1','1 Stunde'],['24','24 Stunden'],['168','7 Tage']]){const o=make('option',t);o.value=v;expiry.append(o);}
    const preview=make('textarea');preview.value=el('officeBlocks').innerText||'';preview.setAttribute('aria-label','Vorschau der freizugebenden Textkopie');Object.assign(preview.style,{display:'block',width:'100%',minHeight:'10rem',boxSizing:'border-box'});
    const msg=make('p');msg.setAttribute('role','status');const links=make('div'),invitation=make('input');invitation.type='text';invitation.readOnly=true;invitation.hidden=true;invitation.setAttribute('aria-label','Textkopie-Gastlink');invitation.style.width='100%';
    const copy=button('Gastlink kopieren',async ()=>{if (!invitation.value)return;try{await navigator.clipboard.writeText(invitation.value);msg.textContent='Link kopiert.';}catch{invitation.select();}});copy.hidden=true;
    async function refresh(){try{const items=await FederwerkApi.sharedOfficeList(book.id);if (!dialog.isConnected)return;links.replaceChildren(make('h3','Vorhandene gemeinsame Kopien'));for (const row of items){const a=make('a',row.title+' · Revision '+row.revision);a.href='/shared-office.html#owner='+window.encodeURIComponent(row.id);a.target='_blank';a.rel='noopener';const p=make('p');p.append(a);links.append(p);}}catch{if (dialog.isConnected)msg.textContent='Konto-Anmeldung erforderlich.';}}
    const create=button('Textkopie und Gastlink erstellen',async ()=>{create.disabled=true;try{const r=await FederwerkApi.sharedOfficeCreate({bookId:book.id,title:book.title,text:preview.value,mode:role.value,expiresAt:Date.now()+Number(expiry.value)*3600000});if (!dialog.isConnected)return;invitation.value=location.origin+'/shared-office.html#guest='+r.invitationToken;invitation.hidden=copy.hidden=false;msg.textContent='Geteilte Textkopie erstellt; das Original wurde nicht geändert.';await refresh();}catch (e){if (dialog.isConnected)msg.textContent=e.message;}finally{create.disabled=false;}});
    dialog.append(make('h2','Geteilte Textkopie (WordCraft)'),make('p','Nur der unten sichtbare Klartext wird in eine neue gemeinsame Kopie übertragen. Das Original mit Formatierung, Bildern und übrigen Inhalten bleibt unverändert. Änderungen werden per Revision gemeinsam gespeichert. Jeder mit dem Gastlink erhält die ausgewählten Rechte bis Ablauf/Widerruf.'),preview,make('span',' Gastrolle '),role,make('span',' Ablauf '),expiry,create,invitation,copy,msg,links,button('Schließen',()=>dialog.close()));
    dialog.addEventListener('close',()=>dialog.remove(),{once:true});document.body.append(dialog);dialog.showModal();refresh();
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
    vo.classList.remove('reference-preview');
    vo.dataset.kind = book.office.kind;
    vo.classList.add('active');
    const referenceSubtitle = el('referenceOfficeSubtitle');
    if (referenceSubtitle) referenceSubtitle.remove();
    const officeHost = el('officeBlocks');
    if (officeHost) officeHost.removeAttribute('contenteditable');

    el('officeTitle').textContent = book.title;
    el('officeKind').textContent = doc.kindLabel(book.office.kind);
    const emailButton = el('officeEmailShare');
    if (emailButton) emailButton.hidden = book.office.kind === 'web';
    if (emailButton) emailButton.title = book.office.kind === 'doc' ? 'Text in eine E-Mail übernehmen' : 'Datei herunterladen und E-Mail vorbereiten';
    const dateiFeld2 = el('officeFile');
    if (dateiFeld2) dateiFeld2.accept = acceptFuerArt(book.office.kind);
    const importButton = el('officeImport');
    const exportButton = el('officeExport');
    const label = book.office.kind === 'doc' ? 'DOCX' : book.office.kind === 'sheet' ? 'XLSX' : book.office.kind === 'web' ? 'HTML' : 'PPTX';
    if (importButton) {
      importButton.textContent = '📥 ' + label + ' importieren';
      importButton.title = label + ' importieren und den Inhalt dieses Dokuments ersetzen';
      importButton.setAttribute('aria-label', label + ' importieren');
    }
    if (exportButton) {
      exportButton.textContent = '📤 ' + label + ' exportieren';
      exportButton.title = 'Als ' + label + ' speichern';
      exportButton.setAttribute('aria-label', label + ' exportieren');
    }

    if (book.office.kind !== 'doc') {
      // Tabelle und Präsentation haben eigene Editoren. Der Writer-Block ist
      // nur der Container; Toolbar und Import/Export belong dem jeweiligen
      // Editor (siehe js/office-sheet.js und js/office-slides.js).
      el('officeToolbar').hidden = true;
      // Ohne die Papier-Flaeche: Raster und Buehne brauchen den ganzen Raum,
      // ein Blatt mit 78 Zeichen Breite wuerde sie auf eine Spalte
      // zusammenquetschen.
      const view = el('viewOffice');
      if (view) view.classList.add('fw-office-canvas');
      if (typeof localStorage !== 'undefined' && book.office.kind === 'sheet') {
        // Das zuletzt benutzte Blatt gilt fuer alle Tabellen.
        state.officeBlatt = Number(localStorage.getItem('fw-sheet-active') || 0);
      }
      const editor = book.office.kind === 'sheet'
        ? window.FederwerkOfficeSheet
        : book.office.kind === 'web' ? window.FederwerkWebEditor : window.FederwerkOfficeSlides;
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
    if (window.FederwerkOfficeSheet) window.FederwerkOfficeSheet.close();
    if (window.FederwerkOfficeSlides) window.FederwerkOfficeSlides.close();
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

  function closeOffice() {
    const book = currentView();
    if (book) {
      if (book.office.kind === 'sheet') window.FederwerkOfficeSheet?.close();
      else if (book.office.kind === 'slides') window.FederwerkOfficeSlides?.close();
      else if (book.office.kind === 'web') window.FederwerkWebEditor?.close();
      else if (saveTimer) flushSave();
      if (typeof state !== 'undefined') state.openOfficeId = null;
      if (typeof renderLibrary === 'function') renderLibrary();
    }
    const vo = el('viewOffice');
    if (vo) vo.classList.remove('active');
    const vl = el('viewLibrary');
    if (vl) vl.classList.add('active');
  }

  /* -- Taste ------------------------------------------------------------- */

  function onKeydown(ev) {
    const book = currentView();
    if (book?.office?.kind !== 'doc') return;
    const host = el('officeBlocks');
    const sel = window.getSelection();
    const block = host && sel && sel.anchorNode ? blockOf(sel.anchorNode, host) : null;

    // Strg+S: sofort sichern statt den Browsern "Seite speichern" zu ueberlassen.
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 's') {
      ev.preventDefault();
      flushSave();
      return;
    }

    // Enter: neue Zeile anhaengen, damit readBack sie als eigenen Block sieht.
    // Shift+Enter bleibt der weiche Umbruch im selben Block.
    if (ev.key === 'Enter' && block && block.dataset.blockType !== 'hr') {
      setTimeout(() => {
        if (!block.isConnected) return;
        const rows = Array.from(block.children).filter((c) => c.tagName === 'DIV');
        if (rows.length) focusEnd(rows[rows.length - 1]);
        scheduleSave();
      }, 0);
      return;
    }

    // Inline-Kuerzel (Strg+B/I/U).
    const mod = ev.ctrlKey || ev.metaKey;
    if (mod && !ev.shiftKey && !ev.altKey) {
      const key = ev.key.toLowerCase();
      const map = { b: 'bold', i: 'italic', u: 'underline' };
      if (map[key]) {
        ev.preventDefault();
        execInline(book, map[key]);
      }
    }
  }

  /* Sofort sichern (Strg+S): Autosave-Timer leeren, nicht den 600-ms-Weg
   * abwarten – sonst schließt der Tab kurz danach und der Stand fehlt. */
  function flushSave() {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    const book = currentView();
    const host = el('officeBlocks');
    if (!book || !host) return;
    if (host.querySelector('[data-block-id]')) readBack(book, host);
    requestSave(book);
    updateStatusBar();
  }

  function stripTags(html) {
    return String(html == null ? '' : html).replace(/<[^>]*>/g, '');
  }

  /* -- DOCX rein und raus (office-bridge.js + office-engine.js) ----------- */

  const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const PPTX_MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

  /* Welche Dateiart zu welcher Art gehoert. Der Import laeuft ueber sniff(),
   * damit eine falsch benannte Datei nicht am Namen scheitert. */
  const ARTEN = {
    doc: { endung: '.docx', mime: DOCX_MIME, editor: null },
    sheet: { endung: '.xlsx', mime: XLSX_MIME, editor: 'FederwerkOfficeSheet' },
    slides: { endung: '.pptx', mime: PPTX_MIME, editor: 'FederwerkOfficeSlides' },
    web: { endung: '.html', mime: 'text/html', editor: 'FederwerkWebEditor' },
  };

  function acceptFuerArt(kind) {
    const art = ARTEN[kind] || ARTEN.doc;
    return art.endung + ',' + art.mime;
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
    const art = ARTEN[book.office.kind];
    if (!art) return;
    if (book.office.kind === 'web') return window.FederwerkWebEditor?.importHtml(datei);
    const teile = engineUndBridge();
    if (!teile) return;
    let bytes;
    try { bytes = new Uint8Array(await datei.arrayBuffer()); }
    catch (e) { sag('Datei kann nicht gelesen werden: ' + (e && e.message ? e.message : String(e))); return; }
    const erkannt = await teile.e.sniff(bytes);
    if (!erkannt.ok) { sag('Dateityp konnte nicht erkannt werden: ' + erkannt.error); return; }
    if ('.' + erkannt.value.kind !== art.endung) {
      sag('Diese Datei ist ' + (erkannt.value.kind || 'kein unterstütztes Office-Format') + '. Geöffnet ist ein ' + art.endung.slice(1).toUpperCase() + '-Dokument.');
      return;
    }
    if (art.editor) {
      const e = window[art.editor];
      const method = book.office.kind === 'sheet' ? 'importXlsx' : 'importPptx';
      if (!e || typeof e[method] !== 'function') { sag(art.endung.slice(1).toUpperCase() + '-Editor fehlt – bitte Seite neu laden.'); return; }
      try { return await e[method](datei); }
      catch (err) { sag('Import fehlgeschlagen: ' + (err && err.message ? err.message : String(err))); return; }
    }
    return importDocx(datei);
  }

  async function exportDatei() {
    const book = currentView();
    if (!book || !book.office) return;
    const art = ARTEN[book.office.kind];
    if (!art) return;
    if (book.office.kind === 'web') return window.FederwerkWebEditor?.exportHtml();
    if (art.editor) {
      const e = window[art.editor];
      const method = book.office.kind === 'sheet' ? 'exportXlsx' : 'exportPptx';
      if (!e || typeof e[method] !== 'function') { sag(art.endung.slice(1).toUpperCase() + '-Editor fehlt – bitte Seite neu laden.'); return; }
      try { return await e[method](); }
      catch (err) { sag('Export fehlgeschlagen: ' + (err && err.message ? err.message : String(err))); return; }
    }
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
    sag('Importiert: ' + uebertragen.blocks.length + ' Blöcke aus ' + datei.name +
        (uebertragen.warnungen.length ? ' – ' + uebertragen.warnungen[0] : ''));
  }

  async function exportDocx() {
    const book = currentView();
    if (!pruefeDokument(book)) return;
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
    const text = book.office.blocks.map((b) => {
      const box = document.createElement('div'); box.innerHTML = b.html || '';
      return b.type === 'hr' ? '────────' : (box.textContent || '').trim();
    }).filter(Boolean).join('\n\n');
    mailto(book.title || 'Federwerk-Dokument', text || '(Leeres Dokument)');
  }

  function emailShareCanvas(pane) {
    const i = pane === 1 ? 1 : 0;
    const id = typeof paneBookId === 'function' ? window.paneBookId(i) : (typeof state !== 'undefined' ? state.openBookId : null);
    const book = typeof state !== 'undefined' && (state.books || []).find((b) => b && b.id === id);
    if (!book) return;
    if (typeof exportPagePNGInPane === 'function') window.exportPagePNGInPane(i);
    mailto((book.title || 'Federwerk-Notiz') + ' – Seite', 'Ich teile eine Seite aus „' + (book.title || 'Federwerk-Notiz') + '“.\n\nBitte hänge die soeben heruntergeladene PNG-Datei an diese E-Mail an.');
  }

  /* -- Start ------------------------------------------------------------- */

  function boot() {
    if (!el('viewOffice')) return;

    const toolbar = el('officeToolbar');
    for (const item of INLINE) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'fw-office-btn';
      b.dataset.fwOfficeCmd = item.cmd;
      b.textContent = item.label;
      b.title = item.key ? item.key + ' – ' + item.label : item.label;
      // Siehe Kommentar an savedRange: am mousedown verhindern, sonst ist die
      // Textauswahl weg, bevor der Befehl laeuft.
      b.addEventListener('mousedown', (ev) => ev.preventDefault());
      b.addEventListener('touchstart', () => rememberSelection(), { passive: true });
      b.onclick = (ev) => { ev.preventDefault(); const book = currentView(); if (book) execInline(book, item.cmd); };
      toolbar.appendChild(b);
    }
    const typeSel = document.createElement('select');
    typeSel.className = 'fw-office-type';
    typeSel.id = 'officeType';
    for (const t of BLOCK_TYPES) {
      const o = document.createElement('option');
      o.value = t.type;
      o.textContent = t.label;
      typeSel.appendChild(o);
    }
    typeSel.addEventListener('mousedown', () => rememberSelection());
    typeSel.addEventListener('focus', () => rememberSelection());
    typeSel.onchange = () => {
      const book = currentView();
      const host = el('officeBlocks');
      restoreSelection();
      const block = host && window.getSelection().anchorNode ? blockOf(window.getSelection().anchorNode, host) : null;
      if (book && block) setBlockType(book, block, typeSel.value);
    };
    toolbar.appendChild(typeSel);

    // Die schmale Werkzeugleiste zeigt die wichtigsten Formataktionen direkt.
    // Seltenere Aktionen liegen in einem zugänglichen Mehr-Menü, statt am
    // Rand abgeschnitten zu werden.
    const formatButtons = Array.from(toolbar.querySelectorAll('.fw-office-btn'));
    const directlyVisible = new Set([formatButtons[0], formatButtons[1], formatButtons[2], formatButtons[4]]);
    const more = document.createElement('details');
    more.className = 'fw-office-overflow';
    const moreSummary = document.createElement('summary');
    moreSummary.textContent = '•••';
    moreSummary.setAttribute('aria-label', 'Weitere Formatwerkzeuge');
    const moreMenu = document.createElement('div');
    moreMenu.className = 'fw-office-overflow-menu';
    for (const button of formatButtons) if (!directlyVisible.has(button)) moreMenu.appendChild(button);
    moreMenu.appendChild(typeSel);
    more.append(moreSummary, moreMenu);
    toolbar.appendChild(more);

    el('officeBack').onclick = closeOffice;
    el('officeRename').onclick = async () => {
      const book = currentView();
      if (!book) return;
      const title = await window.FederwerkDialog.prompt('Dokumentname', book.title, {maxLength: 180});
      if (!title?.trim() || title.trim() === book.title) return;
      book.title = title.trim();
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
      const typeSel2 = el('officeType');
      if (block && typeSel2) typeSel2.value = block.dataset.blockType || 'p';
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
      openBook, closeOffice, flushSave, readBack, sanitize, stripTags, updateToolbar,
      importDocx, exportDocx, emailShareCanvas, insertIservLink, insertIservHtml, previewDocxBytes, DOCX_MIME,
      BLOCK_TYPES, INLINE, SAVE_DEBOUNCE,
    };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { readBack, sanitize, stripTags, BLOCK_TYPES, INLINE, SAVE_DEBOUNCE };
  }
})();
