'use strict';
/* Federwerk – KI-Chat.
 *
 * Ein Chat-Fenster, das ueber die Server-Route /api/ai/chat mit dem
 * konfigurierten KI-Backend (OpenRouter) spricht (SSE-gestreamt). Der Browser
 * spricht nie direkt mit dem Modell: Key und URL stehen nur auf dem Server,
 * und ohne angemeldete Session gibt es keine Antwort.
 *
 * RAG: Vor jeder Anfrage durchsucht FederwerkRag alle Notizbuecher (getippte
 * Texte + gueltige OCR-Transkripte) und schickt die besten Seiten mit
 * Quellenangabe als Kontext mit. Optional kommt die aktive Seite dazu.
 */
(() => {
  const doc = document;
  const $ = (id) => doc.getElementById(id);

  /** Verlauf als [{role, content}] – nur im Speicher, kein Server-State. */
  const history = [];
  /** Gruppiert die Turns eines Verlaufs in PostHog AI Observability. */
  const newChatId = () => globalThis.crypto?.randomUUID?.() || String(Date.now());
  let chatId = newChatId();
  let busy = false;
  let attachments = null;

  const esc = (s) => String(s == null ? '' : s);

  function open() {
    const overlay = $('aiChatOverlay');
    if (!overlay) return;
    overlay.classList.add('active');
    const input = $('aiChatInput');
    if (input) {
      setTimeout(() => {
        try { input.focus(); } catch { /* optional */ }
      }, 30);
    }
  }

  function close() {
    const overlay = $('aiChatOverlay');
    if (overlay) overlay.classList.remove('active');
  }

  function clear() {
    history.length = 0;
    window.FederShell.reset('notes');
    chatId = newChatId();
    if (attachments) attachments.clear();
    const box = $('aiChatMessages');
    if (box) box.innerHTML = '<div class="ai-chat-empty" id="aiChatEmpty">Frag etwas zu deinen Notizen – oder einfach drauflos.</div>';
  }

  function scrollToEnd() {
    const box = $('aiChatMessages');
    if (box) box.scrollTop = box.scrollHeight;
  }

  /** Eine Nachricht anlegen und die Blase zurückgeben. */
  function addMessage(role, text) {
    const box = $('aiChatMessages');
    const empty = $('aiChatEmpty');
    if (empty) empty.remove();
    const row = doc.createElement('div');
    row.className = 'ai-chat-msg ai-chat-msg--' + role;
    const bubble = doc.createElement('div');
    bubble.className = 'ai-chat-bubble';
    bubble.textContent = esc(text);
    row.appendChild(bubble);
    box.appendChild(row);
    scrollToEnd();
    return bubble;
  }

  /** Aktuelle Seite als zusaetzlicher Kontext (nur wenn angehakt). */
  function currentPageText() {
    const cb = $('aiChatContext');
    if (cb && !cb.checked) return '';
    const parts = [];
    const title = $('bookTitle');
    if (title && title.value) parts.push('Dokument: ' + title.value);
    const stage =
      doc.querySelector('#stageStack .page-slot[data-active="1"]') || $('stage');
    if (stage) {
      const text = (stage.innerText || '').trim();
      if (text) parts.push(text);
    }
    return parts.join('\n\n').slice(0, 5000);
  }

  /** RAG ueber alle Notizen + optionale aktive Seite. */
  function buildContext(query) {
    const books = (typeof window !== 'undefined' && window.state && Array.isArray(window.state.books))
      ? window.state.books.filter(b => b && !b._guestSession) : [];
    let rag = { sources: [], context: '' };
    try {
      if (window.FederwerkRag && typeof window.FederwerkRag.retrieve === 'function') {
        rag = window.FederwerkRag.retrieve(query, books, { limit: 5, maxChars: 9000, perChunk: 1400 });
      }
    } catch { rag = { sources: [], context: '' }; }
    const current = currentPageText();
    const parts = [];
    if (rag.context) parts.push(rag.context);
    if (current) parts.push('[Aktuelle Seite]\n' + current);
    return { context: parts.join('\n\n').slice(0, 16000), sources: rag.sources || [] };
  }

  function showSources(bubble, sources) {
    if (!Array.isArray(sources) || !sources.length) return;
    const row = bubble && bubble.parentElement;
    if (!row) return;
    row.style.flexWrap = 'wrap';
    const box = doc.createElement('div');
    box.className = 'ai-chat-sources';
    box.setAttribute('aria-label', 'Verwendete Quellen');
    for (const src of sources) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'ai-chat-source';
      btn.textContent = '📖 ' + (src.bookTitle || 'Notiz') + ' · S. ' + (src.pageNumber || '?');
      btn.title = 'Quelle im Notizbuch oeffnen' + (src.excerpt ? ': ' + src.excerpt.slice(0, 160) : '');
      btn.addEventListener('click', () => {
        try {
          if (typeof window.openBookView === 'function') {
            close();
            window.openBookView(src.bookId, src.pageId || undefined);
          }
        } catch { /* Navigation optional */ }
      });
      box.appendChild(btn);
    }
    row.appendChild(box);
  }

  function setBusy(v) {
    busy = !!v;
    const btn = $('aiChatSend');
    if (btn) {
      btn.disabled = busy;
      btn.textContent = busy ? '…' : 'Senden';
    }
    const status = $('aiChatStatus');
    if (status) status.textContent = busy ? 'Das Modell denkt …' : '';
  }

  function showStatus(text) {
    const status = $('aiChatStatus');
    if (status) status.textContent = text;
  }

  async function send() {
    if (busy || (attachments && attachments.busy())) return;
    const input = $('aiChatInput');
    if (!input) return;
    const text = input.value.trim();
    if (!text) return;
    let payload = null;
    if (attachments) {
      setBusy(true);
      try { payload = await attachments.take(text); }
      catch (e) { setBusy(false); showStatus('⚠ Anhang nicht lesbar: ' + ((e && e.message) || 'Unbekannter Fehler')); return; }
    }
    input.value = '';
    input.style.height = '';
    addMessage('user', text + (payload ? '\n\nAnhang: ' + payload.files.join(', ') : ''));
    const message = { role: 'user', content: text };
    if (payload) { message.files = payload.files; window.FederwerkAttachments.attach(message, payload); }
    history.push(message);
    const bubble = addMessage('assistant', '');
    bubble.classList.add('is-thinking');
    const retrieved = buildContext(text);
    showSources(bubble, retrieved.sources);
    setBusy(true);

    let acc = '';
    let reasoning = '';
    const render = () => {
      // Solange das Modell nur "denkt", zeigen wir das dezent an; sobald
      // Text kommt, ersetzt er den Denk-Hinweis.
      if (acc) {
        bubble.classList.remove('is-thinking');
        bubble.textContent = acc;
      } else if (reasoning) {
        bubble.textContent = 'denkt …';
      }
      scrollToEnd();
    };

    try {
      const res = await window.FederShell.notes('notes', '/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          messages: window.FederwerkAttachments
            ? window.FederwerkAttachments.toRequest(history.slice(-16), m => m.content) : history.slice(-16),
          context: retrieved.context,
          chatId,
        }),
      });
      if (!res.ok || !res.body) {
        let msg = 'Fehler ' + res.status;
        try {
          const j = await res.json();
          if (j && j.error) msg = j.error;
        } catch { /* kein JSON */ }
        if (res.status === 401) msg = 'Nicht angemeldet. Bitte zuerst über ⚙ Server anmelden.';
        if (res.status === 404) msg = 'Der KI-Chat braucht den Federwerk-Server – diese Seite läuft offenbar ohne. Bitte die App über die Server-Adresse öffnen (⚙ Server).';
        if (res.status === 403) msg = 'Diese Herkunft darf nicht auf den Server zugreifen.';
        throw new Error(msg);
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() || '';
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) continue;
          const data = trimmed.slice(5).trim();
          if (!data || data === '[DONE]') continue;
          let chunk;
          try { chunk = JSON.parse(data); } catch { continue; }
          const delta = chunk.choices && chunk.choices[0] && chunk.choices[0].delta;
          if (!delta) continue;
          if (delta.content) acc += delta.content;
          if (delta.reasoning_content) reasoning += delta.reasoning_content;
          render();
        }
      }
      if (!acc && reasoning) {
        // Modell hat nur gedacht: wenigstens den Gedanken zeigen, sonst
        // steht da eine leere Blase.
        bubble.classList.remove('is-thinking');
        bubble.textContent = reasoning;
      } else if (!acc) {
        bubble.classList.remove('is-thinking');
        bubble.textContent = '(keine Antwort)';
      }
      if (acc && window.smartInkChatButton) bubble.appendChild(window.smartInkChatButton(acc));
      history.push({ role: 'assistant', content: acc || reasoning });
      globalThis.posthog?.capture('ai_chat_message_sent', { surface: 'notes', has_attachment: !!payload });
    } catch (e) {
      bubble.classList.remove('is-thinking');
      bubble.classList.add('is-error');
      bubble.textContent = '⚠ ' + ((e && e.message) || 'Unbekannter Fehler');
    } finally {
      setBusy(false);
    }
  }

  /* Enter sendet, Shift+Enter macht einen Zeilenumbruch; Höhe wächst mit. */
  function bind() {
    const input = $('aiChatInput');
    if (!input || input._aiBound) return;
    input._aiBound = true;
    const bar = input.parentElement;
    if (bar && window.FederwerkAttachments) {
      const host = doc.createElement('div');
      host.className = 'ai-chat-attach';
      bar.before(host);
      attachments = window.FederwerkAttachments.mount(host, showStatus);
    }
    input.addEventListener('input', () => {
      input.style.height = 'auto';
      input.style.height = Math.min(input.scrollHeight, 160) + 'px';
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        void send();
      } else if (e.key === 'Escape') {
        close();
      }
    });
  }

  function latestAnswer() {
    const last = history.slice().reverse().find(message => message.role === 'assistant' && typeof message.content === 'string');
    return last ? last.content : '';
  }

  window.FederwerkChat = { open, close, send, clear, latestAnswer };

  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', bind, { once: true });
  else bind();
})();
