'use strict';
/* Federwerk – KI-Chat.
 *
 * Ein Chat-Fenster, das an das selbst gehostete llama.cpp im LLM-LXC geht
 * (Server-Route /api/ai/chat, OpenAI-kompatibel, SSE-gestreamt). Der Browser
 * spricht nie direkt mit dem Modell: die URL steht nur auf dem Server, und
 * ohne angemeldete Session gibt es keine Antwort.
 *
 * Optional wird die aktuelle Seite als Kontext mitgeschickt (Textboxen der
 * aktiven Seite + Dokumenttitel) – dieselbe Idee wie "frag das Dokument",
 * aber ohne Vektorindex: das Modell bekommt den Text einfach mit.
 */
(() => {
  const doc = document;
  const $ = (id) => doc.getElementById(id);

  /** Verlauf als [{role, content}] – nur im Speicher, kein Server-State. */
  const history = [];
  let busy = false;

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

  /** Kontext: Titel + Text der aktiven Seite (nur wenn angehakt). */
  function contextText() {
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
    return parts.join('\n\n').slice(0, 8000);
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

  async function send() {
    if (busy) return;
    const input = $('aiChatInput');
    if (!input) return;
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    input.style.height = '';
    addMessage('user', text);
    history.push({ role: 'user', content: text });
    const bubble = addMessage('assistant', '');
    bubble.classList.add('is-thinking');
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
      const res = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          messages: history.slice(-16),
          context: contextText(),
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
      history.push({ role: 'assistant', content: acc || reasoning });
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

  window.FederwerkChat = { open, close, send, clear };

  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', bind, { once: true });
  else bind();
})();
