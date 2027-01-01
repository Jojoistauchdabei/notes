/* Huelle um Blood (src/ai_chat.blood). Schnittstelle wie js/ai-chat.js: window.FederwerkChat.
 * Hier bleiben Netz (Datenstrom), Zugriff auf Seite und Bibliothek, Fokus und Scrollen. */
(() => {
  'use strict';
  const Dom = globalThis.FederDom, Blood = globalThis.FederBlood;
  let chat = null, root = null, attachments = null, latest = '';
  const sent = new Map(); // ref -> Nachricht, an der ein Anhang haengt
  let taken = null;
  const input = () => root.querySelector('#aiChatInput');
  const send = (msg, data) => { if (chat) void chat.send(msg, data); };

  function gather({ query, page }) {
    const books = Array.isArray(window.state?.books) ? window.state.books.filter((b) => b && !b._guestSession) : [];
    let rag = { sources: [], context: '' };
    try { if (typeof window.FederwerkRag?.retrieve === 'function') rag = window.FederwerkRag.retrieve(query, books, { limit: 5, maxChars: 9000, perChunk: 1400 }); }
    catch { rag = { sources: [], context: '' }; }
    const stage = page && (document.querySelector('#stageStack .page-slot[data-active="1"]') || document.getElementById('stage'));
    const text = (v) => (v == null ? '' : String(v));
    return {
      rag: text(rag.context),
      sources: (Array.isArray(rag.sources) ? rag.sources : []).map((s) => ({ bookId: s.bookId, pageId: s.pageId, bookTitle: text(s.bookTitle), pageNumber: text(s.pageNumber || ''), excerpt: text(s.excerpt) })),
      title: page ? text(document.getElementById('bookTitle')?.value) : '',
      stage: stage ? text(stage.innerText).trim().slice(0, 5000) : '',
    };
  }

  async function ask({ messages, context }) {
    const list = messages.map((m) => sent.get(m.ref) || { role: m.role, content: m.content, files: m.files.length ? m.files : undefined });
    if (taken) {
      sent.set(messages.at(-1).ref, list.at(-1));
      window.FederwerkAttachments.attach(list.at(-1), taken);
      taken = null;
    }
    const res = await window.FederShell.notes('notes', '/api/ai/chat', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
      body: JSON.stringify({ messages: window.FederwerkAttachments ? window.FederwerkAttachments.toRequest(list, (m) => m.content) : list.map(({ role, content }) => ({ role, content })), context }),
    });
    if (!res.ok || !res.body) {
      const answer = await res.json().catch(() => null);
      return { status: res.status, error: String(answer?.error || 'Fehler ' + res.status) };
    }
    const reader = res.body.getReader(), decoder = new TextDecoder();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return {};
      send('chunk', { text: decoder.decode(value, { stream: true }) });
    }
  }

  const handlers = {
    'ai-value': () => ({ value: String(input().value || ''), attaching: !!attachments?.busy() }),
    'ai-take'(text) {
      if (!attachments) return { files: [] };
      return attachments.take(text).then((payload) => { taken = payload; return { files: payload ? payload.files : [] }; });
    },
    'ai-gather': gather,
    'ai-send': ask,
    'ai-latest'(text) { latest = text; },
    'ai-cleared'() { window.FederShell.reset('notes'); latest = ''; sent.clear(); attachments?.clear(); },
    'ai-end'() { const box = root.querySelector('#aiChatMessages'); box.scrollTop = box.scrollHeight; },
    'ai-input'(how) {
      const field = input();
      if (how === 'focus') { setTimeout(() => field.focus(), 30); return; }
      if (how === 'clear') { field.value = ''; field.style.height = ''; return; }
      field.style.height = 'auto';
      field.style.height = Math.min(field.scrollHeight, 160) + 'px';
    },
    'ai-open'({ book, page }) {
      if (typeof window.openBookView !== 'function') return;
      send('close');
      window.openBookView(book, page || undefined);
    },
  };

  function bind() {
    root = document.getElementById('aiChatOverlay');
    if (!root) return;
    root.removeAttribute('onclick'); // Schliessen per Klick daneben entscheidet Blood
    chat = Dom.mount(root, 'ai-chat', null, handlers);
    if (window.FederwerkAttachments) attachments = window.FederwerkAttachments.mount(root.querySelector('.ai-chat-attach'), (text) => send('status', { text }));
  }

  window.FederwerkChat = { open: () => send('open'), close: () => send('close'), send: () => send('send'), clear: () => send('clear'), latestAnswer: () => latest };
  const start = () => Blood.whenReady(bind);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
