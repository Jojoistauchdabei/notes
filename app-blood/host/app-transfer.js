/* Import und Export. Gehoert zu app.js (siehe PARTS.json).
 * Wege, Grenzen und Meldungen: src/app_import.blood; Dateiformate: gnzip, goodnotes, pages-import. */
function importImage(ev) {
  const files = ev.target.files && Array.from(ev.target.files); if (!files || !files.length) return;
  const p = currentPage(); if (!p) return;
  files.forEach(f => importImageFileAsOverlay(f));
  ev.target.value = '';
}
function importImageFileAsOverlay(f) {
  const p = currentPage(); if (!p || !f) return;
  if (importTooBig(f, 'image')) { importReject(f.name, 'image'); return; }
  const img = new Image();
  img.onload = () => {
    if (importTooManyPixels(img.width, img.height)) {
      try { URL.revokeObjectURL(img.src); } catch { /* ignore */ }
      importReject(f.name, 'image');
      return;
    }
    const c = shrunkCanvas(img, 'overlay');
    URL.revokeObjectURL(img.src);
    // Snapshot passiert in importImageBlob direkt vor dem Push (ein Undo-Schritt)
    c.toBlob(b => importImageBlob(b || c), 'image/jpeg', 0.85);
  };
  img.src = URL.createObjectURL(f);
}
/* Bild in erlaubter Groesse auf einer neuen Leinwand. */
function shrunkCanvas(img, kind) {
  const c = document.createElement('canvas'), size = FederwerkAppCore.pictureSize(kind, img.width, img.height);
  c.width = size.w; c.height = size.h;
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c;
}
function importImageBlob(blob) {
  // Canvas-Blob (oder Datei) in Blob-Store legen -> kurze blob:-Ref statt dataURL
  const p = currentPage(); if (!p) return;
  GrimoireStore.putBlob(blob).then(src => {
    if (!src) return;
    snapshot();
    p.images.push({ id: uid(), x: 0.15, y: 0.25, w: 0.5, src });
    touchBook(); persistSoon(); renderImgLayer();
    setTool('move');
  });
}

/* ---------- Import als neue Seite(n) (SPEC-32, ohne Cloud) ---------- */
// Bild -> neue Seite mit Bild als Hintergrund (bg, Layer-Trennung: Ink liegt darüber).
// max 1600px lange Kante, JPEG 0.85, danach Sprung auf die neue Seite.
function importImageAsNewPage(file, opts) {
  opts = opts || {};
  const jump = opts.jump !== false;
  return new Promise(resolve => {
    const b = openBook(); if (!b || !file) { resolve(null); return; }
    if (importTooBig(file, 'image')) { importReject(file.name, 'image'); resolve(null); return; }
    if (!currentPage()) { resolve(null); return; }
    const finishWithDataUrl = async (dataUrl, natW, natH) => {
      try {
        let src = dataUrl;
        if (typeof src === 'string' && src.startsWith('data:')) {
          src = await GrimoireStore.putDataUrl(src);
        }
        const book = openBook(); if (!book || (opts.target && opts.target !== book) || liveReadonly()) { resolve(null); return; }
        // Bild-Seite im nativen Seitenverhältnis (Breite 1000, Höhe proportional)
        const page = { ...PagesImport.buildNewPageModel({ bg: src || null, size: PagesImport.sizeForImage(natW, natH) }), id: uid() };
        const idx = book.pages.findIndex(x => x.id === activePageId());
        book.pages.splice(idx + 1, 0, page);
        if (jump) setActivePageId(page.id);
        touchBook(); persistSoon(); renderAll();
        resolve(page.id);
      } catch { resolve(null); }
    };
    // Datei -> Image-Element -> Canvas (1600px-Limit) -> JPEG-dataURL
    let objUrl = null;
    try { objUrl = URL.createObjectURL(file); } catch { resolve(null); return; }
    const img = new Image();
    img.onload = () => {
      try {
        if (importTooManyPixels(img.width, img.height)) { importReject(file.name, 'image'); resolve(null); return; }
        const c = shrunkCanvas(img, 'page');
        try { URL.revokeObjectURL(objUrl); } catch { /* ignore */ }
        if (c.toBlob) c.toBlob(blob => {
          if (!blob) { try { resolve(null); } catch { /* ignore */ } return; }
          const r = new FileReader();
          r.onload = () => finishWithDataUrl(r.result, c.width, c.height);
          r.onerror = () => resolve(null);
          r.readAsDataURL(blob);
        }, 'image/jpeg', 0.85);
        else {
          try { finishWithDataUrl(c.toDataURL('image/jpeg', 0.85), c.width, c.height); } catch { resolve(null); }
        }
      } catch { try { URL.revokeObjectURL(objUrl); } catch { /* ignore */ } resolve(null); }
    };
    img.onerror = () => { try { URL.revokeObjectURL(objUrl); } catch { /* ignore */ } resolve(null); };
    img.src = objUrl;
  });
}
// <input>-Handler (multi-select): pro Bild eine neue Seite, danach Sprung zur ersten neuen Seite.
function importImageAsPage(ev) {
  const files = (ev.target.files && Array.from(ev.target.files)) || [];
  if (!files.length) return;
  ev.target.value = '';
  (async () => {
    const ids = [];
    for (let i = 0; i < files.length; i++) {
      setSaveStatus(FederwerkAppCore.say('picture-step', { i: i + 1, n: files.length }));
      const id = await importImageAsNewPage(files[i], { jump: false });
      if (id) ids.push(id);
    }
    if (ids.length) { setActivePageId(ids[0]); renderAll(); }
    persistSoon();
    setSaveStatus(FederwerkAppCore.say('pictures', { n: ids.length }));
  })().catch(() => setSaveStatus('💾 gespeichert'));
}
// PDF-Seitenzahl via pdf.js (nur Zählen, kein Rendern).
async function gnGetPdfPageCount(pdfBytes) {
  const pdfjs = await gnPdfJs();
  const task = pdfjs.getDocument(gnPdfOptions(pdfBytes.slice()));
  let timer;
  try {
    const pdf = await Promise.race([task.promise, new Promise((_, reject) => {timer = setTimeout(() => reject(new Error('PDF-Zeitlimit')), 30000);})]);
    return pdf.numPages || 0;
  } finally { clearTimeout(timer); try { await task.destroy(); } catch { /* ignore */ } }
}
// PDF -> pro PDF-Seite eine neue Federwerk-Seite mit bg (sequentiell, lazy-freundlich).
// pageRangeStr z. B. „1-3,5", leer = alle. Offline -> Hinweis-Textbox statt bg.
async function importPdfAsNewPages(file, pageRangeStr, opts) {
  opts = opts || {};
  const book = opts.detached || openBook(); if (!book || !file) return [];
  if (importTooBig(file, 'pdf')) { importReject(file.name, 'pdf'); return []; }
  let pdfBytes;
  try { pdfBytes = new Uint8Array(await file.arrayBuffer()); }
  catch { return []; }
  if (!pdfBytes.length) return [];
  let total = 0;
  try { total = await gnGetPdfPageCount(pdfBytes); }
  catch (e) {
    console.warn('PDF-Seitenzahl nicht lesbar (offline?):', e);
    total = 0;
  }
  const createdIds = [];
  const insertAfterIdx = () => book.pages.findIndex(x => x.id === activePageId());
  // Offline-Fallback: pdf.js gar nicht ladbar -> eine Hinweis-Seite statt N Seiten.
  const { offline, pages: wanted } = FederwerkAppCore.pdfPlan(pageRangeStr, total, opts.strict);
  if (offline) {
    const page = newPage();
    page.texts.push({ id: uid(), x: 0.06, y: 0.015, html: PagesImport.offlinePdfFallbackHtml(file.name, null) });
    book.pages.splice(insertAfterIdx() + 1, 0, page);
    createdIds.push(page.id);
    setActivePageId(page.id);
    touchBook(); persistSoon(); renderAll();
    return createdIds;
  }
  if (!wanted.length) return [];
  const staged = [];
  for (let i = 0; i < wanted.length; i++) {
    const pgNo = wanted[i];
    setSaveStatus(PagesImport.pdfImportStatus(i + 1, wanted.length, file.name));
    // UI zwischen Seiten atmen lassen (große PDFs frieren nicht ein)
    await new Promise(r => setTimeout(r, 0));
    let bg = null;
    let bgW = 0, bgH = 0;
    try {
      const url = await gnRenderPdfPage(pdfBytes.slice(), pgNo, 1000);
      bg = await GrimoireStore.putDataUrl(url);
      // Gerenderte PDF-Maße -> natives Seitenformat (statt A4-Streckung)
      try {
        const nat = await naturalSizeOfDataUrl(url);
        if (nat && nat.w > 0 && nat.h > 0) { bgW = nat.w; bgH = nat.h; }
      } catch { /* Default-Format */ }
    } catch (e) {
      console.warn('PDF-Hintergrund Seite ' + pgNo + ':', e);
      bg = null;
    }
    const page = { ...PagesImport.buildNewPageModel({ bg, size: bg ? PagesImport.sizeForImage(bgW, bgH) : null }), id: uid() };
    if (!bg) {
      if (opts.strict) throw new Error('PDF-Seite ' + pgNo + ' konnte nicht gerendert werden');
      page.texts.push({ id: uid(), x: 0.06, y: 0.015, html: PagesImport.offlinePdfFallbackHtml(file.name, pgNo) });
    }
    if (opts.strict) staged.push(page);
    else {
      const at = insertAfterIdx() + 1 + i;
      book.pages.splice(at, 0, page);
    }
    createdIds.push(page.id);
    if (!opts.strict) { touchBook(); persistSoon(); }
    // Kein Rail-Neubau pro Seite: der Lauf am Ende (renderAll) baut die Rail
    // ohnehin einmal komplett neu auf. Bei 200 PDF-Seiten waeren das 200 Volldurchlaeufe.
  }
  if (opts.detached) return staged;
  if (opts.strict) {
    if (openBook() !== book || liveReadonly()) throw new Error('Notizbuch während des Imports gewechselt');
    book.pages.splice(insertAfterIdx() + 1, 0, ...staged);
  }
  setActivePageId(createdIds[0]);
  touchBook(); persistSoon(); renderAll();
  setSaveStatus(FederwerkAppCore.say('pdf-pages', { n: createdIds.length }));
  return createdIds;
}
/* PDF annotation project: create only after all selected PDF pages render. */
let pdfWorkspaceImportRunning = false;
async function importLibraryFiles(input) {
  const files = Array.from(input.files);
  input.value = '';
  const selection = files => ({target:{files, value:''}});
  const json = [], notes = [], pages = [];
  for (const file of files) {
    const kind = FederwerkAppCore.fileKind(file.name);
    if (kind === 'drawing') await createDrawing(file);
    else if (kind === 'json') json.push(file);
    else if (kind === 'goodnotes') notes.push(file);
    else if (kind === 'pdf') await importPdfWorkspace(selection([file]));
    else pages.push(file);
  }
  if (pages.length) {
    const book = newBook(pages[0].name.replace(/\.[^.]+$/, ''));
    const placeholder = book.pages[0];
    state.books.unshift(book);
    openBookView(book.id);
    await importDocumentsAsPages(selection(pages));
    if (book.pages.length > 1 && book.pages[0] === placeholder &&
        !placeholder.strokes?.length && !placeholder.texts?.length && !placeholder.images?.length) {
      book.pages.shift();
      renderAll();
      persistSoon();
    }
  }
  if (notes.length) await importGoodNotes(selection(notes));
  if (json.length) importAllJSON(selection(json));
}

function choosePdfWorkspace() {
  const input = $('pdfWorkspaceFile'); if (input) input.click();
}
async function importPdfWorkspace(ev) {
  const file = ev.target.files && ev.target.files[0]; ev.target.value = '';
  if (!file || pdfWorkspaceImportRunning || openBook()?._guestSession) return;
  pdfWorkspaceImportRunning = true;
  const book = newBook(file.name.replace(/\.pdf$/i, '') || 'PDF');
  book.kind = 'pdf';
  try {
    const range = await FederwerkDialog.prompt('Seitenbereich (z. B. 1–3,5; leer = alle Seiten). Seiten werden als annotierbare Bilder importiert.', '', {title:'PDF-Notizbuch'});
    if (range === null) return;
    const pages = await importPdfAsNewPages(file, range.replace(/–/g, '-'), {strict:true,detached:book});
    if (!pages.length) throw new Error('Keine PDF-Seiten ausgewählt');
    if (openBook()?._guestSession) throw new Error('Import in Gastansicht nicht verfügbar');
    if (book.folderId && !(state.folders || []).some(f=>f.id===book.folderId)) throw new Error('Zielordner nicht mehr vorhanden');
    book.pages = pages; book.updatedAt = Date.now();
    state.books.unshift(book);
    persistNow(); renderLibrary(); openBookView(book.id);
    setSaveStatus('💾 PDF-Notizbuch gespeichert');
  } catch(e) { alert('PDF-Notizbuch konnte nicht importiert werden: '+e.message); }
  finally { pdfWorkspaceImportRunning = false; }
}

/* Eine Seite in Originalgröße zeichnen (PDF-, PNG- und IServ-Ausgabe).
 * strictImages: fehlende Bilder brechen ab, statt still ausgelassen zu werden. */
async function renderPageToCanvas(page, book, { background = FederwerkPaper.bgFor(book.paper), strictImages = false } = {}) {
  const dims = pageDimsOf(page, book.paper);
  const canvas = document.createElement('canvas');
  canvas.width = dims.w; canvas.height = dims.h;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = background; ctx.fillRect(0, 0, dims.w, dims.h);
  const drawImage = async (ref, place) => {
    try {
      const src = await GrimoireStore.dataUrl(ref);
      if (!src) throw new Error('Ein Bild fehlt – bitte synchronisieren und erneut versuchen');
      place(await new Promise((ok, fail) => {
        const img = new Image();
        img.onload = () => ok(img);
        img.onerror = () => fail(new Error('Bild konnte nicht geladen werden'));
        img.src = src;
      }));
    } catch (e) { if (strictImages) throw e; }
  };
  if (page.bg) await drawImage(page.bg, img => ctx.drawImage(img, 0, 0, dims.w, dims.h));
  for (const im of page.images || []) {
    const w = im.w * dims.w;
    await drawImage(im.src, img => ctx.drawImage(img, im.x * dims.w, im.y * dims.h, w, img.height * w / img.width));
  }
  for (const stroke of page.strokes || []) drawStroke(ctx, stroke);
  ctx.fillStyle = '#2a1a0e'; ctx.font = '22px serif';
  for (const t of page.texts || []) {
    let y = t.y * dims.h + 24;
    const x = t.x * dims.w + 8, maxWidth = Math.max(1, dims.w - x - 8);
    for (const paragraph of stripHtml(t.html).split('\n')) {
      let line = '';
      for (const token of paragraph.split(/\s+/)) {
        const next = line ? line + ' ' + token : token;
        if (line && ctx.measureText(next).width > maxWidth) { ctx.fillText(line, x, y, maxWidth); y += 26; line = token; }
        else line = next;
      }
      if (line) ctx.fillText(line, x, y, maxWidth);
      y += 26;
    }
  }
  return canvas;
}
let pdfWorkspaceExportRunning = false;
async function exportPdfWorkspace() {
  const book=openBook();
  if (!book || guestExportDenied(book) || pdfWorkspaceExportRunning) return;
  if (!book.pages || !book.pages.length) return;
  pdfWorkspaceExportRunning=true;
  const snapshot=JSON.parse(JSON.stringify(book));
  try {
    if (snapshot.pages.length>200) throw new Error('Maximal 200 PDF-Seiten pro Export');
    const pages=[];let totalBytes=0;
    for(const page of snapshot.pages) {
      const canvas=await renderPageToCanvas(page,snapshot,{background:'#fff',strictImages:true});
      const blob=await new Promise((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(new Error('Seitenbild nicht exportierbar')), 'image/jpeg',.9));
      const jpeg=new Uint8Array(await blob.arrayBuffer());totalBytes+=jpeg.length;
      if(totalBytes>64*1024*1024) throw new Error('PDF-Export über 64 MB');
      pages.push({width:canvas.width,height:canvas.height,jpeg}); canvas.width=1;canvas.height=1;
    }
    const bytes=FederwerkPdfWorkspace.buildPdf(pages);
    download(FederwerkAppCore.pdfName(snapshot.title || 'Notizbuch')+'.pdf', bytes, 'application/pdf');
    setSaveStatus('✅ PDF mit Anmerkungen exportiert');
  } catch(e) { alert('PDF-Export fehlgeschlagen: '+e.message); }
  finally { pdfWorkspaceExportRunning=false; }
}

// <input>-Handler für PDF-Import als neue Seiten (Bereich per Dialog wählbar).
async function importPdfAsPages(ev) {
  const files = (ev.target.files && Array.from(ev.target.files)) || [];
  if (!files.length) return;
  ev.target.value = '';
  const range = await FederwerkDialog.prompt('Seitenbereich (z. B. 1-3,5 – leer = alle Seiten):', '', { title: 'PDF-Import' }).catch(() => null);
  if (range === null) return;
  try {
    for (const f of files) await importPdfAsNewPages(f, range);
  } catch (e) {
    setSaveStatus('💾 gespeichert');
    alert('PDF-Import fehlgeschlagen: ' + e.message);
  }
}
/* ---------- Export / Import ---------- */
/* KI-lesbares Format: Exporte tragen $schema/formatVersion/formatDoc/_ai
 * (js/format-doc.js). */
function withFormatMeta(obj) { return GrimoireFormat.attachFormatMeta(obj); }
function download(filename, text, type) {
  const blob = new Blob([text], { type: type || 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
function exportAllJSON() {
  (async () => {
    const owned = permanentBooks(state.books);
    const books = await Promise.all(owned.map(b => GrimoireStore.inlineBook(b)));
    const selected = owned.some(b => b.id === state.openBookId);
    ensureFoldersLocal();
    download('grimoire-export.json', JSON.stringify(withFormatMeta({ books, folders: state.folders || [], openBookId: selected ? state.openBookId : null, openPageId: selected ? state.openPageId : null }), null, 2));
  })().catch(e => alert('Export fehlgeschlagen: ' + e.message));
}
function exportBookJSON(id, ev) {
  if (ev) ev.stopPropagation();
  const b = state.books.find(x => x.id === id); if (!b || guestExportDenied(b)) return;
  (async () => {
    const out = await GrimoireStore.inlineBook(b);
    download('grimoire-' + FederwerkAppCore.fileName(b.title || 'buch') + '.json', JSON.stringify(withFormatMeta(out), null, 2));
  })().catch(e => alert('Export fehlgeschlagen: ' + e.message));
}
function exportGoodNotes(id, ev) {
  if (ev) ev.stopPropagation();
  const b = state.books.find(x => x.id === id); if (!b || guestExportDenied(b)) return;
  (async () => {
    try {
      const out = await GrimoireStore.inlineBook(b);
      download(FederwerkAppCore.fileName(b.title || 'grimoire') + '.goodnotes', GoodNotes.exportGoodNotes(out), 'application/zip');
      setSaveStatus('✅ .goodnotes exportiert');
    } catch (e) {
      alert('GoodNotes-Export fehlgeschlagen: ' + e.message);
    }
  })();
}
function normalizeBook(obj) {
  if (!obj || typeof obj !== 'object') return null;
  if (Array.isArray(obj.books)) return obj.books.map(normalizeBook).filter(Boolean);
  if (!Array.isArray(obj.pages)) return null;
  // Was uebernommen, geleert oder ergaenzt wird, entscheidet src/app_model.blood anhand von
  // Merkmalen je Seite; die Inhalte selbst bleiben hier.
  const b = JSON.parse(JSON.stringify(obj)), plan = FederwerkAppCore.adoptBook(b, obj.kind, isOfficeDoc(b), PagesImport.PAGE_FORMATS);
  b.id = uid();
  b.title = String(b.title || 'Importiertes Buch');
  // Papier-ID normalisieren (Legacy '' | 'lined' | 'grid' -> Katalog-ID; Unbekanntes -> Default)
  b.paper = FederwerkPaper.normalizeId(b.paper);
  b.updatedAt = Date.now();
  // Ordner-Referenz aus Alt-Exporten verwerfen (IDs sind neu) – landet in Unsortiert/aktivem Ordner
  b.folderId = currentFolderId();
  b.pages.forEach((p, i) => {
    const { clear, bg, size } = plan.pages[i];
    p.id = uid();
    for (const k of clear) p[k] = [];
    if (!bg) p.bg = null;
    if (size) p.size = size; else delete p.size;
  });
  if (plan.addPage) b.pages.push(newPage());
  b.kind = plan.kind;
  // Importierte Karten-IDs sind gerätefremd -> frische IDs, Lernstand bleibt
  if (plan.cards === 'renew') b.cards.forEach(c => { if (c && typeof c === 'object') c.id = uid(); });
  if (plan.kind === 'flashcards') FederwerkFlashcards.ensureDeck(b);
  if (plan.cards === 'drop') delete b.cards;
  return b;
}
// Zusammenführen nach Name (IDs aus Export sind gerätefremd)
function normalizeFoldersImported(raw) {
  for (const f of raw) {
    const name = String(f && f.name || '').trim().slice(0, 60);
    if (!name) continue;
    if (!state.folders.some(x => String(x.name || '').toLowerCase() === name.toLowerCase())) {
      GrimoireFolders.createFolder(state.folders, name);
    }
  }
}
function importAllJSON(ev) {
  const files = ev.target.files; if (!files || !files.length) return;
  let pending = files.length;
  const added = [];
  const skipped = [];
  Array.from(files).forEach(f => {
    const r = new FileReader();
    r.onload = async () => {
      if (importTooBig(f, 'json')) {
        skipped.push('• ' + (f.name || 'JSON') + ' (zu groß)');
      } else {
      try {
        const p = JSON.parse(r.result);
        // Ordner aus Gesamt-Export übernehmen (nach Name gemergt)
        try {
          if (p && Array.isArray(p.folders) && p.folders.length) {
            ensureFoldersLocal();
            normalizeFoldersImported(p.folders);
          }
        } catch { /* Ordner optional */ }
        const books = [].concat(normalizeBook(Array.isArray(p) ? { books: p } : p) || []);
        // Importierte dataURLs in Blob-Store auslagern (kleiner State)
        for (const b of books) await GrimoireStore.extractBook(b);
        books.forEach(b => { state.books.unshift(b); added.push(b.title); });
      } catch { /* einzelne defekte Datei ignorieren, Rest zählt */ }
      }
      if (--pending === 0) {
        ev.target.value = '';
        if (skipped.length) importReject(skipped.join('\n'), 'json');
        if (!added.length) { if (!skipped.length) alert('Keine gültige Federwerk-JSON-Datei dabei.'); return; }
        persistNow(); renderLibrary(); showLibrary();
        alert(FederwerkAppCore.say('books', { titles: added }));
      }
    };
    r.readAsText(f);
  });
}
/* ---------- GoodNotes-Import (.goodnotes, mehrere Dateien) ---------- */
// Same-origin pinned renderer. Asset URLs are absolute so module imports work
// from source, hashed app bundle and the dedicated render worker alike.
function gnPdfBase() { return new URL('js/vendor/pdfjs-4.10.38/', document.baseURI).href; }
function gnPdfModules() { const base = gnPdfBase(); return { lib: base + 'pdf.min.mjs', worker: base + 'pdf.worker.min.mjs' }; }
function gnPdfOptions(data) {
  return { data, isEvalSupported: false, enableXfa: false, cMapUrl: gnPdfBase() + 'cmaps/',
    cMapPacked: true, standardFontDataUrl: gnPdfBase() + 'standard_fonts/',
    maxImageSize: 16000000, canvasMaxAreaInBytes: 64000000 };
}
let gnPdfJsPromise = null;
function gnPdfJs() {
  if (!gnPdfJsPromise) {
    const modules = gnPdfModules();
    gnPdfJsPromise = import(modules.lib).then(lib => {
      lib.GlobalWorkerOptions.workerSrc = modules.worker;
      return lib;
    }).catch(err => { gnPdfJsPromise = null; throw err; });
  }
  return gnPdfJsPromise;
}
async function gnRenderPdfWorker(pdfBytes, pageNo, targetW, cdn, timeoutMs) {
  // Worker-Pfad mit harter Timeout-Garantie (terminate blockiert nie den Main-Thread)
  return new Promise((resolve, reject) => {
    let worker = null;
    const timer = setTimeout(() => {
      try { worker && worker.terminate(); } catch { /* ignore */ }
      reject(new Error('pdf-timeout'));
    }, timeoutMs || 30000);
    try {
      worker = new Worker('js/gnpdf-worker.js', { type: 'module' });
    } catch (e) { clearTimeout(timer); reject(e); return; }
    worker.onmessage = (ev) => {
      const d = ev.data || {};
      // Fremd-Messages (z.B. Browser-Infra) ignorieren, nur eigene Antworten werten
      if (d.ok !== true && !d.error) return;
      clearTimeout(timer);
      try { worker.terminate(); } catch { /* ignore */ }
      if (d.ok && d.url) resolve(d.url);
      else reject(new Error(d.error || 'pdf-worker'));
    };
    worker.onerror = (ev) => {
      clearTimeout(timer);
      try { worker.terminate(); } catch { /* ignore */ }
      reject(new Error((ev && ev.message) || 'worker-fehler'));
    };
    try {
      worker.postMessage({ libUrl: cdn.lib, workerUrl: cdn.worker, baseUrl: gnPdfBase(), pdf: pdfBytes, pageNo, targetW });
    } catch (e) { clearTimeout(timer); try { worker.terminate(); } catch { /* ignore */ } reject(e); }
  });
}
async function gnPdfPageToJpeg(page, targetW, withTimeout) {
  const base = page.getViewport({ scale: 1 });
  if (!(base.width > 0) || !(base.height > 0) || !Number.isFinite(base.width) || !Number.isFinite(base.height))
    throw new Error('Ungültige PDF-Seitengröße');
  const viewport = page.getViewport({ scale: Math.min(targetW / base.width, 2400 / Math.max(base.width, base.height)) });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));
  await withTimeout(page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise);
  return canvas.toDataURL('image/jpeg', 0.85);
}
async function gnRenderPdfPageMain(pdfBytes, pageNo, targetW, timeoutMs) {
  // Fallback nur für Browser ohne Worker/OffscreenCanvas (kann hängen -> kurzes Timeout)
  const pdfjs = await gnPdfJs();
  // PDF.js may transfer/detach the ArrayBuffer to its worker. Each page render
  // gets an isolated copy so later pages can reuse the archive's PDF bytes.
  const task = pdfjs.getDocument(gnPdfOptions(pdfBytes.slice()));
  let timer;
  const deadline = new Promise((_, reject) => {timer = setTimeout(() => reject(new Error('pdf-timeout')), timeoutMs || 20000);});
  try {
    const pdf = await Promise.race([task.promise, deadline]);
    const page = await Promise.race([pdf.getPage(Math.max(1, Math.min(pageNo, pdf.numPages))), deadline]);
    return await gnPdfPageToJpeg(page, targetW, promise => Promise.race([promise, deadline]));
  } finally {
    clearTimeout(timer);
    try { await task.destroy(); } catch { /* ignore */ }
  }
}
async function gnRenderPdfDocumentPages(pdfBytes, pageCount, onPage, timeoutMs) {
  const pdfjs = await gnPdfJs();
  const task = pdfjs.getDocument(gnPdfOptions(pdfBytes.slice()));
  const withTimeout = promise => {
    let timer;
    return Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('pdf-timeout')), timeoutMs || 90000);
    })]).finally(() => clearTimeout(timer));
  };
  try {
    const pdf = await withTimeout(task.promise);
    for (let pi = 0; pi < pageCount; pi++) {
      const page = await withTimeout(pdf.getPage(Math.max(1, Math.min(pi + 1, pdf.numPages))));
      await onPage(pi, await gnPdfPageToJpeg(page, 1000, withTimeout));
      try { page.cleanup(); } catch { /* ignore */ }
    }
  } finally {
    try { await task.destroy(); } catch { /* ignore */ }
  }
}
async function gnRenderPdfPage(pdfBytes, pageNo, targetW, timeoutMs) {
  const canWorker = (typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined');
  // The custom worker clones the full PDF for every page. Keep large files on
  // the PDF.js path, which already has its own worker, to bound peak memory.
  if (canWorker && pdfBytes.byteLength <= 64 * 1024 * 1024) {
    try { return await gnRenderPdfWorker(pdfBytes.slice(), pageNo, targetW, gnPdfModules(), timeoutMs || 30000); }
    catch (err) {
      // Some browsers can load PDF.js but fail in the module worker (canvas,
      // font or worker policy). Retry on the main thread; malformed documents
      // fail there too and the caller reports both causes.
      try { return await gnRenderPdfPageMain(pdfBytes, pageNo, targetW, 30000); }
      catch (fallbackError) {
        throw new Error('PDF.js Worker: ' + String(err.message || err) + '; Hauptthread: ' + String(fallbackError.message || fallbackError));
      }
    }
  }
  return gnRenderPdfPageMain(pdfBytes, pageNo, targetW, timeoutMs || 30000);
}
function gnImageToDataURL(bytes, mime) {
  return new Promise(res => {
    let url = null;
    try {
      url = URL.createObjectURL(new Blob([bytes], { type: mime }));
    } catch { res(null); return; }
    const img = new Image();
    img.onload = () => {
      try {
        const c = shrunkCanvas(img, 'goodnotes');
        URL.revokeObjectURL(url);
        res(c.toDataURL(mime === 'image/png' ? 'image/png' : 'image/jpeg', 0.85));
      } catch { URL.revokeObjectURL(url); res(null); }
    };
    img.onerror = () => { URL.revokeObjectURL(url); res(null); };
    img.src = url;
  });
}
async function buildBookFromGN(doc, fileName, members, options) {
  options = options || {};
  const book = { id: uid(), title: doc.title || fileName.replace(/\.goodnotes$/i, ''), paper: '', updatedAt: Date.now(), folderId: currentFolderId(), pages: [] };
  let pdfBytes = null;
  if (members) {
    for (const k of Object.keys(members)) {
      const b = members[k];
      if (k.startsWith('attachments/') && b.length > 5 && b[0] === 0x25 && b[1] === 0x50) { pdfBytes = b; break; }
    }
  }
  for (let pi = 0; pi < doc.pages.length; pi++) {
    const pg = doc.pages[pi];
    const m = GoodNotes.mapPage(pg);
    // Bewusst KEIN page.size: mapPage rechnet alles in den fixen A4-Raum
    // (1000×1414, inkl. offY) – natives GN-Format käme erst mit Re-Mapping.
    const page = { id: uid(), strokes: m.strokes, texts: [], images: [], bg: null };
    // Fehlende Seitenabmessungen (aeltere Exporte) gelten als Standard-A4.
    const place = FederwerkAppCore.goodnotesPlace(pg.dim, pg.images.map(im => im.ie), m.texts);
    m.texts.forEach((t, i) => page.texts.push({ id: uid(), ...place.texts[i], html: t.html }));
    for (const [i, im] of pg.images.entries()) {
      const dataUrl = await gnImageToDataURL(im.bytes, im.mime);
      if (dataUrl) page.images.push({ id: uid(), ...place.images[i], src: dataUrl });
    }
    book.pages.push(page);
  }
  if (!book.pages.length) book.pages.push(newPage());
  // Bilder/bg in Blob-Store auslagern (kleiner State, kein localStorage-Overflow)
  await GrimoireStore.extractBook(book);
  // PDF-Hintergrund LAZY: Import bleibt schnell & offline-fähig, Rendering läuft nach.
  let pdfPending = 0;
  if (pdfBytes && doc.stats.pdfBg && !options.deferPdfBackground) {
    pdfPending = book.pages.length;
    book.pages.forEach((page, pi) => {
      gnRenderPdfPageLazy(pdfBytes, pi + 1, book.id, page.id);
    });
  }
  return { book, pdfPending, pdfBytes: options.deferPdfBackground ? pdfBytes : null };
}
// PDF-Render mit Timeout; Erfolg -> bg setzen, Fehlschlag -> Hinweis-Box
async function gnStorePdfBackground(ok, url, bookId, pageId, renderError) {
  const b = state.books.find(x => x.id === bookId);
  const p = b && b.pages.find(x => x.id === pageId);
  if (!p) return;
  if (ok && url) {
    p.bg = await GrimoireStore.putDataUrl(url);
    p.texts = p.texts.filter(t => !stripHtml(t.html).includes('PDF-Hintergrund des Originals'));
  } else if (!p.bg) {
    p.texts.push({ id: uid(), x: 0.06, y: 0.015, html: FederwerkAppCore.say('no-background', { reason: String(renderError || '') }) });
  }
  // Ein nachgereichter Hintergrund ist keine Bearbeitung durch den Nutzer.
  const untouched = b.archiveImportedAt === b.updatedAt;
  b.updatedAt = Date.now();
  if (untouched) b.archiveImportedAt = b.updatedAt;
  persistSoon();
  const inBook = [0, 1].some(i => paneBookId(i) === bookId);
  if (inBook) renderAll();
}
async function gnRenderPdfPageLazy(pdfBytes, pageNo, bookId, pageId) {
  const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error('pdf-timeout')), 90000));
  try {
    const url = await Promise.race([gnRenderPdfPage(pdfBytes, pageNo, 1000), timeout]);
    await gnStorePdfBackground(true, url, bookId, pageId);
  } catch (e) {
    console.warn('PDF-Hintergrund Seite ' + pageNo + ':', e);
    await gnStorePdfBackground(false, '', bookId, pageId, e && e.message || e);
  }
}
/* Ordner-Export (ZIP): GoodNotes legt die Ordnerstruktur als Pfade an. Jede
 * enthaltene .goodnotes-Datei wird erneut entpackt (der Container steckt im
 * Ordner-ZIP), PDFs/Bilder werden zu eigenen Notizbüchern. Die Ordnerpfade
 * werden als verschachtelte Federwerk-Ordner übernommen (gleiche Namen
 * wiederverwendet). */
async function buildBookFromArchivePdf(bytes, title, folderId) {
  if (bytes.length > IMPORT_LIMITS.pdf) throw new Error('PDF zu groß');
  const book = { id: uid(), title: title || 'PDF', paper: '', updatedAt: Date.now(), folderId: folderId || null, pages: [] };
  const file = new File([bytes], (title || 'Scan') + '.pdf', { type: 'application/pdf' });
  const pages = await importPdfAsNewPages(file, '', { detached: book, strict: true });
  if (!pages.length) throw new Error('PDF enthält keine Seiten');
  book.pages = pages;
  return book;
}
async function buildBookFromArchiveImage(bytes, name, title, folderId) {
  if (bytes.length > IMPORT_LIMITS.image) throw new Error('Bild zu groß');
  const dataUrl = await gnImageToDataURL(bytes, FederwerkAppCore.pictureType(name));
  if (!dataUrl) throw new Error('Bild konnte nicht gelesen werden');
  const page = newPage();
  page.bg = await GrimoireStore.putDataUrl(dataUrl);
  return { id: uid(), title: title || 'Scan', paper: '', updatedAt: Date.now(), folderId: folderId || null, pages: [page] };
}
async function importGoodNotesFolderArchive(file, members) {
  const plan = GNFolder.planArchive(members.entries, { maxFiles: 500 });
  if (!plan.files.length) throw new Error('keine unterstützten Dateien im Ordner (GoodNotes/PDF/Bild)');
  ensureFoldersLocal();
  const failures = [], details = [];
  let imported = 0, totalPages = 0;
  // Ein erneuter Import darf nur das Ergebnis genau derselben Datei ersetzen, und
  // das nur, solange es seitdem niemand bearbeitet hat. Sonst kommt ein neues Buch dazu.
  const placeBook = (book, item) => {
    const { crc, uSize } = members.entries[item.path];
    const key = JSON.stringify([file.name, item.path, crc, uSize]);
    const oldAt = state.books.findIndex(b => b && b.archiveImportKey === key && b.archiveImportedAt === b.updatedAt);
    book.archiveImportKey = key;
    book.archiveImportedAt = book.updatedAt;
    if (oldAt >= 0) { book.id = state.books[oldAt].id; state.books[oldAt] = book; }
    else state.books.unshift(book);
  };
  for (const item of plan.files) {
    try {
      setSaveStatus(FederwerkAppCore.say('step', { i: imported + 1, n: plan.files.length, name: item.name }));
      const itemBytes = await members.readEntry(item.path, { maxEntry: 1024 * 1024 * 1024 });
      if (totalPages >= 20000) throw new Error('zu viele Seiten im Ordner (max. 20000)');
      const folderId = GNFolder.ensureFolderPath(GrimoireFolders, state.folders, item.folderPath);
      let book;
      if (item.kind === 'goodnotes') {
        if (itemBytes.length > IMPORT_LIMITS.goodnotes) throw new Error('GoodNotes-Datei zu groß');
        const sub = await GNZip.readZip(itemBytes, { maxEntry: 1024 * 1024 * 1024, maxTotal: 1536 * 1024 * 1024 });
        const doc = GoodNotes.parseDocument(sub, item.title);
        if (doc.pages.length > 1200) throw new Error('zu viele Seiten (max. 1200)');
        const built = await buildBookFromGN(doc, item.name, sub, { deferPdfBackground: true });
        book = built.book;
        book.folderId = folderId || null;
        placeBook(book, item);
        // Save annotations and page order before rendering any PDF backgrounds.
        persistNow();
        if (built.pdfBytes && doc.stats.pdfBg) {
          let renderedPages = 0;
          try {
            await gnRenderPdfDocumentPages(built.pdfBytes, book.pages.length, async (pi, url) => {
              setSaveStatus(FederwerkAppCore.say('step', { i: imported + 1, n: plan.files.length, page: pi + 1, pages: book.pages.length }));
              await gnStorePdfBackground(true, url, book.id, book.pages[pi].id);
              renderedPages++;
            });
          } catch (renderError) {
            const reason = String(renderError && renderError.message || renderError);
            console.warn('PDF-Hintergrund für ' + item.name + ':', renderError);
            for (let pi = renderedPages; pi < book.pages.length; pi++) {
              await gnStorePdfBackground(false, '', book.id, book.pages[pi].id, reason);
            }
            failures.push(item.path + ': PDF-Hintergrund konnte nicht vollständig gerendert werden (' + reason + ')');
          }
        }
      } else {
        book = item.kind === 'pdf'
          ? await buildBookFromArchivePdf(itemBytes, item.title, folderId)
          : await buildBookFromArchiveImage(itemBytes, item.name, item.title, folderId);
        placeBook(book, item);
      }
      imported++;
      totalPages += book.pages.length;
      details.push(item.path + ' → ' + book.title + ' (' + book.pages.length + ' S.)');
      persistNow();
      await new Promise(resolve => setTimeout(resolve, 0));
    } catch (err) {
      failures.push(item.path + ': ' + (err && err.message || 'Importfehler'));
    }
  }
  return { imported, totalPages, failures, details, unsupported: plan.unsupported };
}
async function importGoodNotes(ev) {
  const list = ev.target.files ? Array.from(ev.target.files) : [];
  if (!list.length) return;
  ev.target.value = '';
  const ok = [], fail = [];
  for (let i = 0; i < list.length; i++) {
    const f = list[i];
    setSaveStatus(FederwerkAppCore.say('step', { i: i + 1, n: list.length }));
    if (!/\.zip$/i.test(f.name) && importTooBig(f, 'goodnotes')) { fail.push('• ' + f.name + ' (zu groß)'); continue; }
    try {
      const members = /\.zip$/i.test(f.name)
        ? await GNZip.readZipFile(f)
        : await GNZip.readZip(new Uint8Array(await f.arrayBuffer()), { maxEntry: 1024 * 1024 * 1024, maxTotal: 1536 * 1024 * 1024 });
      const keys = members.entries ? Object.keys(members.entries) : Object.keys(members);
      const archiveKind = PagesImport.archiveKind(Object.fromEntries(keys.map(k => [k, new Uint8Array(0)])));
      if (/\.zip$/i.test(f.name) && archiveKind === 'zip') {
        const result = await importGoodNotesFolderArchive(f, members);
        if (result.imported) ok.push(FederwerkAppCore.say('goodnotes-folder', { name: f.name, imported: result.imported, pages: result.totalPages, unsupported: result.unsupported }));
        if (result.failures.length) fail.push(...result.failures.map(x => '• ' + f.name + ' → ' + x));
        if (!result.imported && !result.failures.length) fail.push('• ' + f.name + ' (keine Dokumente im Ordner)');
        continue;
      }
      const doc = GoodNotes.parseDocument(members, f.name.replace(/\.goodnotes$/i, ''));
      if (!doc.pages.length) throw new Error('keine Seiten');
      const { book, pdfPending } = await buildBookFromGN(doc, f.name, members);
      const count = key => book.pages.reduce((n, p) => n + p[key].length, 0);
      state.books.unshift(book);
      persistNow();
      ok.push(FederwerkAppCore.say('goodnotes-book', { title: book.title, pages: book.pages.length, strokes: count('strokes'), images: count('images'), texts: count('texts'),
        pending: pdfPending, boxes: doc.stats.texts, shapes: doc.stats.shapes }));
    } catch (err) {
      console.warn('GoodNotes-Import fehlgeschlagen:', f.name, err);
      fail.push('• ' + f.name + ' (' + (err && err.message || 'unbekannt') + ')');
    }
  }
  renderLibrary(); showLibrary();
  alert(FederwerkAppCore.say('goodnotes', { ok, fail }));
}
// Gemeinsamer Seitenimport: Dateien bleiben lokal. Office/HTML werden als
// editierbarer Text importiert; für visuelle Layouttreue vorher PDF exportieren.
let documentImportRunning = false;
async function importDocumentsAsPages(ev) {
  const files = ev.target.files ? Array.from(ev.target.files) : [];
  ev.target.value = '';
  const book = openBook();
  if (!book || !files.length || liveReadonly()) return;
  if (documentImportRunning) { alert('Ein Import läuft bereits.'); return; }
  documentImportRunning = true;
  const failed = [], imported = [], craftNotes = [];
  let textOnly = false;
  const verifyTarget = () => {
    if (openBook() !== book || liveReadonly()) throw new Error('Notizbuch während des Imports gewechselt');
  };
  const append = (pages) => {
    verifyTarget();
    if (!pages.length) throw new Error('Keine Seiten gefunden');
    const at = Math.max(0, book.pages.findIndex(p => p.id === activePageId()) + 1);
    book.pages.splice(at, 0, ...pages);
    setActivePageId(pages[pages.length-1].id);
    touchBook(); persistSoon(); renderAll();
    return pages.map(p => p.id);
  };
  const importOne = async (file, nested) => {
    verifyTarget();
    const craftKind = typeof CraftNotebookImport !== 'undefined' && CraftNotebookImport.kind(file.name);
    if (craftKind) {
      const converted = await CraftNotebookImport.convert(file);
      verifyTarget();
      const pageIds = converted.image
        ? [await importImageAsNewPage(converted.image, {target:book})].filter(Boolean)
        : append(PagesImport.documentTextPages(converted.sections, file.name));
      if (!pageIds.length) throw new Error('Grafik konnte nicht eingefügt werden');
      craftNotes.push(file.name + ': ' + converted.note);
      return pageIds;
    }
    const kind = PagesImport.documentKind(file.name, file.type);
    // Weg, Grenzen und Begruendungen: src/app_import.blood.
    const go = FederwerkAppCore.route('kind', { kind: kind || '', size: file.size, archive: IMPORT_LIMITS.goodnotes, limit: PagesImport.DOCUMENT_LIMIT });
    if (go === 'image') {
      const id = await importImageAsNewPage(file, {target:book});
      if (!id) throw new Error('Bild konnte nicht geladen werden');
      return [id];
    }
    if (go === 'pdf') {
      const ids = await importPdfAsNewPages(file, '', {strict:true});
      if (!ids.length) throw new Error('PDF konnte nicht geladen werden');
      setActivePageId(ids[ids.length-1]); return ids;
    }
    if (go === 'archive') {
      const members = await GNZip.readZip(new Uint8Array(await file.arrayBuffer()), { maxEntry: 1024 * 1024 * 1024, maxTotal: 1536 * 1024 * 1024 });
      const actual = PagesImport.archiveKind(members);
      const inside = FederwerkAppCore.route('content', { kind, actual, nested });
      if (inside === 'goodnotes') {
        const doc = GoodNotes.parseDocument(members,file.name.replace(/\.(goodnotes|zip)$/i,''));
        if (!doc.pages.length || doc.pages.length > 1200) throw new Error('Keine oder zu viele GoodNotes-Seiten');
        const built = await buildBookFromGN(doc,file.name,members,{deferPdfBackground:true});
        const ids = append(built.book.pages);
        if (built.pdfBytes && doc.stats.pdfBg) built.book.pages.forEach((p,i) => gnRenderPdfPageLazy(built.pdfBytes,i+1,book.id,p.id));
        return ids;
      }
      if (inside === 'office') {
        const pages = PagesImport.documentTextPages(PagesImport.officeSections(actual,members),file.name);
        textOnly = true; return append(pages);
      }
      const names = Object.keys(members), craft = typeof CraftNotebookImport === 'undefined' ? [] : names.flatMap((k, i) => (CraftNotebookImport.kind(k) ? [i] : []));
      const keys = FederwerkAppCore.route('members', { names, craft }).map(i => names[i]);
      const ids = [];
      for (const key of keys) {
        try { ids.push(...await importOne(new File([members[key]],key.split('/').pop()),true)); }
        catch (e) { failed.push(key + ': ' + (e.message || 'Importfehler')); }
      }
      return ids;
    }
    let value = new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());
    if (go === 'html') value = PagesImport.htmlToText(value);
    textOnly = true;
    return append(PagesImport.documentTextPages([{title:'Text',text:value}],file.name));
  };
  try {
    const track = trackPages();
    for (const f of files) {
      setSaveStatus('Importiere ' + f.name + ' …');
      try { imported.push(...await importOne(f,false)); }
      catch (e) { failed.push(f.name + ': ' + (e.message || 'Importfehler')); }
    }
    track(imported); // Während des Imports kann im anderen Bereich gezeichnet werden.
    if (openBook() === book && imported.length) { setActivePageId(imported[0]); renderAll(); }
    persistSoon();
    setSaveStatus('💾 ' + imported.length + ' Seite(n) importiert');
    if (failed.length || textOnly || craftNotes.length) alert(FederwerkAppCore.say('documents', { n: imported.length, craft: craftNotes, text: textOnly, failed }));
  } finally { documentImportRunning = false; }
}

function federwerkCanvasAttachment(canvas, filename) {
  const maxBytes=5*1024*1024;
  const safeFilename=FederwerkAppCore.attachmentName(filename||'');
  let target=canvas;
  for(const {w,h,quality} of FederwerkAppCore.attachmentSteps(canvas.width,canvas.height)){
    if(w===w&&(target===canvas||target.width!==w||target.height!==h)){target=document.createElement('canvas');target.width=w;target.height=h;target.getContext('2d').drawImage(canvas,0,0,w,h)}
    const base64=target.toDataURL('image/jpeg',quality).split(',')[1],padding=(base64.match(/=*$/)||[''])[0].length,bytes=Math.floor(base64.length*3/4)-padding;
    if(bytes<=maxBytes)return {filename:safeFilename,mime:'image/jpeg',base64};
  }
  throw new Error('Die Dokumentseite bleibt nach der Komprimierung größer als 5 MB.');
}

async function federwerkPageImageBase64() {
  const book=openBook(), page=currentPage();if(!book||!page)throw new Error('Kein geöffnetes Dokument.');
  const canvas=await renderPageToCanvas(page,book);
  return federwerkCanvasAttachment(canvas,(book.title||'Federwerk-Seite')+'.jpg');
}

function exportPagePNG() {
  const _book = openBook(); if (guestExportDenied(_book)) return;
  const p = currentPage(); if (!p) return;
  (async () => {
    const c = await renderPageToCanvas(p, _book);
    const a = document.createElement('a');
    a.href = c.toDataURL('image/png');
    a.download = 'seite.png';
    a.click();
  })().catch(e => alert('PNG-Export fehlgeschlagen: ' + e.message));
}
