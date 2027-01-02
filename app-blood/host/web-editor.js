/* Huelle um Blood (src/web_editor.blood). Schnittstelle wie js/web-editor.js.
 * Hier bleiben Quelltext, Buch, Textfeld und Cursor, Netz, Zwischenablage und die Uhr; Ablauf,
 * Grenzen, Meldungen, Zuschnitt der KI-Antwort und Bedienfeld kommen aus Blood.
 * Quelltext wird nie als Markup in den DOM der App gesetzt. */
(function () {
  'use strict';
  const node = typeof module === 'object' && module.exports;
  const B = node ? require('./bridge.js') : globalThis.FederBlood;
  const Dom = node ? require('./dom.js') : globalThis.FederDom;
  const call = (f, args) => B.callText(803, JSON.stringify({ f, ...args }));
  const MAX_DOCUMENT_BYTES = Number(call('limit'));
  let session = null;
  const el = (id) => document.getElementById(id);

  function validate(s) {
    const error = call('size', { bytes: typeof s === 'string' ? new TextEncoder().encode(s).length : -1 });
    if (error) throw new Error(error);
    return s;
  }
  function change(book, html, checkpoint = true) {
    validate(html);
    if (book.office.source === html) return false;
    if (checkpoint) book.office.previous = book.office.source;
    book.office.source = html;
    book.office.revision = (book.office.revision || 1) + 1;
    book.updatedAt = Math.max(Date.now(), Number(book.updatedAt || 0) + 1);
    return true;
  }
  function status(message) { const s = el('officeStatus'); if (s) s.textContent = message; }
  function persist(book, soon = false) {
    window.GrimoireSearch?.dropCorpusCache?.(book);
    if (soon) persistSoon(); else persistNow();
  }
  function still(s) { return !!s && session === s && s.root.isConnected && !!el('viewOffice')?.classList.contains('active'); }
  const messageOf = (e) => (e && e.message) || String(e);

  function handlers(s) {
    const { book } = s, jobs = s.jobs;
    const facts = (more) => ({ gone: !still(s), rev: Number(book.office.revision), revision: String(book.office.revision), ...more });
    // Ergebnis samt Stand NACH dem Warten: danach entscheidet Blood, ob es noch gilt.
    const later = async (fn, more) => {
      s.waiting++;
      let r; try { r = await fn(); } catch (e) { r = { error: messageOf(e) }; }
      // Erst nach den Folgen dieser Antwort: das Bauteil wartet auf die letzte offene.
      setTimeout(() => { s.waiting--; dispose(s); });
      return facts({ ...more, ...r });
    };
    const post = async (action, body) => {
      const result = await fetch('/api/ai/chatgpt/' + action, { method: 'POST', credentials: 'same-origin', mode: 'same-origin', redirect: 'error', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const json = await result.json(); if (!result.ok) throw new Error(json.error || 'ChatGPT nicht erreichbar.');
      return json;
    };
    const texts = { input: () => s.input.value, previous: () => book.office.previous, proposal: () => s.html, import: (job) => jobs.get(job).text };
    return {
      'web-status': status,
      'web-now': () => facts({ previous: typeof book.office.previous === 'string' }),
      'web-clear': () => s.preview.replaceChildren(),
      'web-persist': () => { persistNow(); return facts(); },
      'web-revert': () => { s.input.value = book.office.source; },
      'web-write'({ from, job, checkpoint, soon }) {
        if (!still(s)) return { gone: true };
        try {
          const html = texts[from](job);
          if (!change(book, html, checkpoint)) return { changed: false };
          // Beim Tippen steht der Text schon im Feld: nicht neu setzen, der Cursor bleibt.
          if (from !== 'input') s.input.value = html;
          s.loaded = html;
          persist(book, soon);
          return facts({ changed: true });
        } catch (e) { return { error: messageOf(e) }; }
      },
      'web-conflict'(note) {
        const { input, loaded } = s, start = input.selectionStart, end = input.selectionEnd;
        try { validate(input.value); } catch (e) { input.value = s.loaded = book.office.source; status(e.message); return; }
        const copy = window.FederwerkOfficeDoc.keepConflictCopy(book, { office: { ...book.office,
          source: input.value, previous: loaded, revision: (book.office.revision || 1) + 1 } });
        persist(copy);
        window.FederwerkOfficeWriter.openBook(copy.id);
        session.input.focus(); session.input.setSelectionRange(start, end);
        status(note);
      },
      'web-preview'() {
        try { s.preview.replaceChildren(FWWebDocument.preview(document, validate(book.office.source), 'Isolierte HTML-Vorschau')); return {}; } catch (e) { return { error: messageOf(e) }; }
      },

      'web-ai-facts'() { s.asked = book.office.source; return facts({ instruction: s.prompt.value, length: s.asked.length }); },
      'web-ai-status': ({ lead }) => later(async () => ({ provider: await post('status', {}) }), { lead }),
      'web-ai-send': ({ connection, model, system, lead }) => later(async () => {
        const response = await post('send', { connection, model, messages: [{ role: 'system', content: system }, { role: 'user', content: lead + s.asked }] });
        return { text: (s.answer = String(response.text || '')) };
      }),
      'web-proposal'({ from, to }) { s.html = s.proposal.value = s.answer.slice(from, to); },

      'web-share': () => later(async () => {
        const source = validate(book.office.source), expiresAt = Date.now() + Number(s.duration.value) * 3600000;
        const result = await FederwerkApi.guestWebCreate({ bookId: book.id, title: book.title, revision: book.office.revision || 1, source, expiresAt });
        globalThis.posthog?.capture('share_link_created', { share_type: 'web_page', mode: 'read' });
        return { origin: location.origin, token: String(result.invitationToken) };
      }),
      'web-links': ({ open, after }) => (open && !s.sharing.open ? { skip: true } : later(async () => ({
        items: (await FederwerkApi.guestShareList()).map((x) => ({ kind: x.kind, bookId: x.bookId, revoked: x.revoked, title: x.title, shareId: String(x.shareId), when: new Date(x.expiresAt).toLocaleString('de-DE') })),
      }), { after, book: book.id })),
      'web-revoke': ({ id }) => later(async () => { await FederwerkApi.shareRevoke(id); return {}; }),
      'web-copy': ({ text }) => later(async () => { try { await navigator.clipboard.writeText(text); return { ok: true }; } catch { s.link.select(); return { ok: false }; } }),

      'web-read': ({ job }) => later(async () => { validate(jobs.get(job).text = await jobs.get(job).file.text()); return {}; }, { job, base: jobs.get(job).rev }),
      'web-confirm': ({ job, text, okLabel }) => later(async () => ({ ok: !!await window.FederwerkDialog.confirm(text, { okLabel }) }), { job, base: jobs.get(job).rev, title: String(book.title || '') }),
      'web-download': ({ job, name }) => { window.download(name, jobs.get(job).text, 'application/octet-stream'); },
    };
  }

  function open(book) {
    close();
    const host = el('officeBlocks'); if (!host) return false;
    host.replaceChildren();
    const root = document.createElement('section');
    const s = session = { book, root, jobs: new Map(), waiting: 0 };
    s.ui = Dom.mount(root, 'web-editor', { revision: String(book.office.revision) }, handlers(s));
    // Reihenfolge wie in `view` von src/web_editor.blood.
    const [, , input, preview, ai, sharing] = root.childNodes;
    Object.assign(s, { input, preview, sharing, prompt: ai.childNodes[2], proposal: ai.childNodes[4], duration: sharing.childNodes[2], link: sharing.childNodes[4] });
    input.value = book.office.source || '';
    s.loaded = input.value;
    input.addEventListener('input', () => { void s.ui.send('typed', { replaced: book.office.source !== s.loaded }); });
    host.append(root);
    return true;
  }
  let nextJob = 0;
  async function start(s, msg, job, data) {
    const id = ++nextJob;
    s.jobs.set(id, { rev: s.book.office.revision, ...job });
    try { await s.ui.send(msg, { job: id, ...data }); } finally { s.jobs.delete(id); }
  }
  async function importHtml(file) {
    const s = session;
    if (still(s)) await start(s, 'import', { file }, { size: file.size, name: String(file.name || ''), type: String(file.type) });
  }
  async function exportHtml() {
    const s = session;
    if (still(s)) await start(s, 'export', { text: validate(s.book.office.source) });
  }
  function dispose(s) { if (session !== s && !s.waiting) s.ui?.close(); }
  function close() {
    if (!session) return;
    const s = session;
    s.preview?.replaceChildren();
    s.root.remove(); session = null;
    dispose(s);
  }
  const api = { open, close, importHtml, exportHtml, change, MAX_DOCUMENT_BYTES };
  if (node) module.exports = api;
  else window.FederwerkWebEditor = api;
})();
