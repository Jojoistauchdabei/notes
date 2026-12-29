'use strict';
/* Federwerk – Anhänge für den KI-Chat. Bedienleiste und Rechnung in Blood
 * (src/chat_attachments.blood), Schnittstelle wie js/chat-attachments.js.
 *
 * In JavaScript bleibt, was PDF.js, Canvas, Bilder und andere Module braucht: Quellen
 * oeffnen, Sammelbilder zeichnen (js/contact-sheet.js), Textauszuege ueber FederwerkRag.
 * Diese Abschnitte sind unveraendert aus dem Original uebernommen. */
(() => {
  const node = typeof module !== 'undefined' && module.exports;
  const B = node ? require('./bridge.js') : globalThis.FederBlood;
  const Dom = node ? require('./dom.js') : globalThis.FederDom;
  const PER_SHEET = 40;
  const MAX_SHEETS = 8;           // entspricht MAX_AI_IMAGES in server/index.js
  const READABLE_TILE = 440;      // Kachelbreite, ab der Fließtext lesbar ist
  const MAX_FILE = 64 * 1024 * 1024;
  const TEXT_KINDS = ['docx', 'xlsx', 'pptx', 'html', 'htm', 'txt', 'csv', 'md'];

  const imageTokens = (w, h) => Number(B.callText(513, JSON.stringify({ w, h })));
  const clampRange = (from, to, total) => B.callJson(512, { from: Number(from), to: Number(to), total });

  /* pages: [{ source, name, number, text }] -> Kontexttext für kleine Kacheln. */
  function textContext(question, pages, rag) {
    const books = new Map();
    for (const p of pages) {
      if (!p.text) continue;
      if (!books.has(p.source)) books.set(p.source, { id: String(p.source), title: p.name, pages: [] });
      const safe = p.text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      books.get(p.source).pages[p.number - 1] = { texts: [{ html: safe }] };
    }
    if (!books.size) return '';
    // Lücken füllen: buildChunks zählt Seiten nach Position.
    for (const b of books.values()) b.pages = Array.from(b.pages, page => page || {});
    const hit = rag ? rag.retrieve(question, [...books.values()], { limit: 4, maxChars: 4000, perChunk: 1000 }) : null;
    if (hit && hit.context) return 'Passende Textauszüge:\n' + hit.context;
    const withText = pages.filter(p => p.text);
    const each = Math.min(300, Math.floor(5000 / withText.length));
    return 'Textanfang der Seiten:\n' + withText.map(p =>
      p.name + ', S. ' + p.number + ': ' + p.text.replace(/\s+/g, ' ').trim().slice(0, each)).join('\n');
  }

  /* ---------- Quellen: { name, total, open() -> { page(n), close() } } ----------
   * page(n) -> { w, h, draw(ctx, w, h), text() } */

  function newCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    return c;
  }

  async function pdfSource(file) {
    const pdfjs = await gnPdfJs();
    const openDoc = async () => {
      const task = pdfjs.getDocument(gnPdfOptions(new Uint8Array(await file.arrayBuffer())));
      return { task, pdf: await task.promise };
    };
    const first = await openDoc();
    const total = first.pdf.numPages;
    await first.task.destroy();
    return {
      name: file.name, total,
      async open() {
        const { task, pdf } = await openDoc();
        return {
          async page(n) {
            const page = await pdf.getPage(n);
            const base = page.getViewport({ scale: 1 });
            return {
              w: base.width, h: base.height,
              async draw(ctx, w, h) {
                const c = newCanvas(w, h);
                await page.render({ canvasContext: c.getContext('2d'), viewport: page.getViewport({ scale: w / base.width }) }).promise;
                ctx.drawImage(c, 0, 0, w, h);
                page.cleanup();
              },
              async text() {
                const content = await page.getTextContent();
                return content.items.map(i => (i.str || '') + (i.hasEOL ? '\n' : ' ')).join('').trim();
              },
            };
          },
          close: () => task.destroy(),
        };
      },
    };
  }

  async function imageSource(file) {
    const probe = await createImageBitmap(file);
    const size = { w: probe.width, h: probe.height };
    probe.close();
    return {
      name: file.name, total: 1,
      open: async () => ({
        page: async () => ({
          ...size,
          async draw(ctx, w, h) {
            const img = await createImageBitmap(file);
            try { ctx.drawImage(img, 0, 0, w, h); } finally { img.close(); }
          },
          text: async () => '',
        }),
        close() {},
      }),
    };
  }

  async function loadRef(ref) {
    const src = typeof GrimoireStore !== 'undefined' ? await GrimoireStore.dataUrl(ref) : ref;
    if (!src) return null;
    return new Promise(resolve => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = src;
    });
  }

  function pagesSource(name, pages, paper) {
    return {
      name, total: pages.length,
      open: async () => ({
        async page(n) {
          const page = pages[n - 1];
          if (!page) throw new Error('Seite ' + n + ' gibt es in „' + name + '“ nicht mehr.');
          const dims = pageDimsOf(page, paper);
          return {
            w: dims.w, h: dims.h,
            async draw(ctx, w, h) {
              const lost = await FederwerkSheets.drawNotebookPage(ctx, page, dims, w, h, {
                loadImage: loadRef, drawStroke: FederwerkInk.drawStroke,
                paper: typeof FederwerkPaper !== 'undefined' ? FederwerkPaper.bgFor(paper) : '#fffdf6',
              });
              if (lost) throw new Error('„' + name + '“, Seite ' + n + ': Bild konnte nicht geladen werden.');
            },
            text: async () => FederwerkRag.pageText(page),
          };
        },
        close() {},
      }),
    };
  }

  async function fileSource(file) {
    if (file.size > MAX_FILE) throw new Error('Datei ist zu groß (max. 64 MB)');
    const kind = PagesImport.documentKind(file.name, file.type);
    if (kind === 'pdf') return pdfSource(file);
    if (kind === 'image') return imageSource(file);
    if (!TEXT_KINDS.includes(kind)) throw new Error('Dateityp nicht unterstützt; bitte als PDF exportieren');
    if (file.size > PagesImport.DOCUMENT_LIMIT) throw new Error('Datei ist zu groß (max. 32 MB)');
    let sections;
    if (['docx', 'xlsx', 'pptx'].includes(kind)) {
      const members = await GNZip.readZip(new Uint8Array(await file.arrayBuffer()), { maxEntry: 256 * 1024 * 1024, maxTotal: 512 * 1024 * 1024 });
      if (PagesImport.archiveKind(members) !== kind) throw new Error('Archivinhalt stimmt nicht mit Dateityp überein');
      sections = PagesImport.officeSections(kind, members);
    } else {
      const text = new TextDecoder('utf-8').decode(await file.arrayBuffer());
      sections = [{ title: 'Text', text: kind === 'html' || kind === 'htm' ? PagesImport.htmlToText(text) : text }];
    }
    return pagesSource(file.name, PagesImport.documentTextPages(sections, file.name), '');
  }

  /* ---------- Sammelbilder bauen ---------- */

  async function render(selection, question) {
    const count = selection.reduce((n, s) => n + s.to - s.from + 1, 0);
    if (count > PER_SHEET * MAX_SHEETS) throw new Error('Höchstens ' + PER_SHEET * MAX_SHEETS + ' Seiten pro Nachricht – bitte Seitenbereich eingrenzen.');
    const opened = [], pages = [];
    try {
      for (let i = 0; i < selection.length; i++) {
        const s = selection[i];
        const doc = await s.source.open();
        opened.push(doc);
        for (let n = s.from; n <= s.to; n++) {
          const page = await doc.page(n);
          pages.push({ ...page, source: i, name: s.source.name, number: n, label: (selection.length > 1 ? String.fromCharCode(65 + i % 26) + (i >= 26 ? Math.floor(i / 26) : '') + ' · ' : '') + 'S. ' + n });
        }
      }
      const images = [], small = [];
      let tokens = 0;
      for (const group of FederwerkSheets.chunk(pages)) {
        const { canvas, layout } = await FederwerkSheets.composeSheet(group, newCanvas);
        images.push(canvas.toDataURL('image/jpeg', FederwerkSheets.JPEG_QUALITY));
        tokens += imageTokens(layout.width, layout.height);
        canvas.width = canvas.height = 1; // iPad: Canvas-Speicher sofort freigeben
        if (layout.cellW < READABLE_TILE) small.push(...group);
      }
      const withText = [];
      for (const p of small) withText.push({ source: p.source, name: p.name, number: p.number, text: await p.text() });
      const legend = selection.map((s, i) => (selection.length > 1 ? String.fromCharCode(65 + i % 26) + (i >= 26 ? Math.floor(i / 26) : '') + ' = ' : '') + '„' + s.source.name + '“, Seite ' + s.from + '–' + s.to + ' von ' + s.source.total).join('; ');
      return {
        images, tokens, pageCount: count,
        note: 'Angehängt: ' + legend + '. Je bis zu 40 Seiten liegen als Raster in einem Bild, die Seitenzahl steht über jeder Seite. ' +
          'Ist etwas zu klein zum Lesen, rate nicht, sondern bitte um einen kleineren Seitenbereich.',
        excerpts: q => textContext(q === undefined ? question : q, withText, window.FederwerkRag),
      };
    } finally {
      for (const doc of opened) try { await doc.close(); } catch { /* schon zu */ }
    }
  }

  /* ---------- Verlauf -> Anfrage ----------
   * Jede Anfrage schickt den Verlauf neu. Bilder gehen nur zur jüngsten
   * Nachricht mit Anhang mit; ältere würden bei jeder Folgefrage erneut
   * Tokens kosten. Bilder bleiben nur im Speicher, nie im localStorage. */
  const payloads = new WeakMap();
  function attach(message, payload) {
    if (payload) payloads.set(message, payload);
  }
  function toRequest(messages, textOf) {
    let latest = -1;
    messages.forEach((m, i) => { if (payloads.has(m)) latest = i; });
    const lastUser = messages.map(m => m.role).lastIndexOf('user');
    const question = lastUser < 0 ? '' : textOf(messages[lastUser]);
    return messages.map((m, i) => {
      const out = { role: m.role, content: textOf(m) };
      if (i === latest) {
        const p = payloads.get(m);
        out.content = [out.content, p.note, p.excerpts(question)].filter(Boolean).join('\n\n');
        out.images = p.images;
      } else if (m.files && m.files.length) {
        out.content += '\n\n[Früherer Anhang, Bilder nicht mehr beigefügt: ' + m.files.join(', ') + ']';
      }
      return out;
    });
  }

  /* ---------- Bedienleiste ---------- */

  function libraryBooks() {
    const books = window.state && Array.isArray(window.state.books) ? window.state.books : [];
    return books.filter(b => b && !b._guestSession && !b.office && !b.drawing && b.kind !== 'flashcards' && Array.isArray(b.pages) && b.pages.length);
  }

  function mount(host, onError) {
    const root = document.createElement('div');
    const sources = new Map(); // key -> Quelle
    let items = [], working = false, nextKey = 0;

    const bar = Dom.mount(root, 'chat-attachments', null, {
      'attach-choose': () => file().click(),
      'attach-files'() { const files = [...file().files]; file().value = ''; void addFiles(files); },
      'attach-books': fillPicker,
      'attach-book'(id) {
        const book = libraryBooks().find((b) => b.id === id);
        root.querySelector('select').value = '';
        if (book) push(pagesSource(book.title || 'Ohne Titel', book.pages, book.paper));
      },
      'attach-items'(list) {
        items = list;
        const used = new Set(list.map((i) => i.key));
        for (const key of sources.keys()) if (!used.has(key)) sources.delete(key);
      },
    });
    const file = () => root.querySelector('input[type=file]');
    const send = (msg, data) => void bar.send(msg, data);
    const work = (on, text) => { working = on; send('working', { on, text: text || '' }); };

    function fillPicker() {
      const open = window.state && window.state.openBookId;
      const books = libraryBooks().sort((a, b) => (b.id === open) - (a.id === open) || String(a.title).localeCompare(String(b.title), 'de'));
      return { list: books.map((b) => ({ id: String(b.id), title: String(b.title || ''), pages: b.pages.length, open: b.id === open })) };
    }
    function push(source) {
      const key = String(++nextKey);
      sources.set(key, source);
      send('add', { key, name: String(source.name), total: source.total });
    }
    async function addFiles(files) {
      if (working) return;
      const failed = [];
      work(true);
      for (const f of files) {
        work(true, f.name + ' wird gelesen …');
        try { push(await fileSource(f)); }
        catch (e) { failed.push(f.name + ': ' + ((e && e.message) || 'nicht lesbar')); }
      }
      work(false);
      if (failed.length) onError('Nicht angehängt – ' + failed.join('; '));
    }

    host.prepend(root);
    send('refresh');
    return {
      root, addFiles,
      busy: () => working,
      /* null ohne Anhänge. Bei Fehlern bleibt die Auswahl stehen. */
      async take(question) {
        if (!items.length) return null;
        const chosen = items.map((i) => ({ source: sources.get(i.key), from: i.from, to: i.to, label: i.label }));
        work(true, 'Seiten werden zusammengefasst …');
        try {
          const payload = await render(chosen, question);
          payload.files = chosen.map((i) => i.label);
          working = false;
          send('taken');
          return payload;
        } finally { if (working) work(false); }
      },
      clear() { send('clear'); },
    };
  }

  const api = { mount, attach, toRequest, render, fileSource, pagesSource, textContext, clampRange, imageTokens };
  if (typeof window !== 'undefined') window.FederwerkAttachments = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
