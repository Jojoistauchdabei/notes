(function () {
  'use strict';

  const STORAGE_KEY = 'federwerk.homeChat.v1';
  let state = { chats: [], activeId: null, draft: '' };
  let root, attachments = null;
  let provider = {}, waiting = false, hint = '', selected = '';
  const setupLink = location.hash.match(/^#chatgpt-(port|callback|result)=(.+)$/);
  const PORT_KEY = 'federwerk.chatgpt.loopback.v1';
  const PORT_TTL = 10 * 60 * 1000;
  // Only remember the helper's port, not authorization codes or tokens. This
  // lets a desktop user sign into Federwerk/reload before starting ChatGPT.
  function rememberPort(port) {
    try { sessionStorage.setItem(PORT_KEY, JSON.stringify({ port, until: Date.now() + PORT_TTL })); } catch (_) {}
  }
  function forgetPort() {
    try { sessionStorage.removeItem(PORT_KEY); } catch (_) {}
  }
  function readPort() {
    try {
      const entry = JSON.parse(sessionStorage.getItem(PORT_KEY) || 'null');
      if (entry && Number.isInteger(entry.port) && entry.port >= 1024 && entry.port <= 65535 &&
          entry.until > Date.now()) return entry.port;
    } catch (_) {}
    forgetPort();
    return null;
  }
  let setupPort = null, setupUntil = 0;
  let callback = null, webResult = null;
  if (setupLink) history.replaceState(null, '', location.pathname + location.search);
  if (setupLink?.[1] === 'result') {
    webResult = setupLink[2]; forgetPort();
  } else if (setupLink?.[1] === 'callback') {
    callback = new URLSearchParams(setupLink[2]);
    forgetPort();
  } else if (setupLink?.[1] === 'port') {
    const port = Number(setupLink[2]);
    if (Number.isInteger(port) && port >= 1024 && port <= 65535 && /^\d+$/.test(setupLink[2])) {
      setupPort = port;
      setupUntil = Date.now() + PORT_TTL;
      rememberPort(port);
    } else forgetPort();
  }
  function activePort() {
    // When storage is unavailable, the initial link still works on this page.
    return readPort() || (Date.now() < setupUntil ? setupPort : null);
  }
  async function api(action, data = {}) {
    const response = await fetch('/api/ai/chatgpt/' + action, {
      method: 'POST', credentials: 'same-origin', mode: 'same-origin', redirect: 'error',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data)
    });
    const result = await response.json();
    if (response.status === 401 && !result.error) throw new Error('Bitte zuerst bei Federwerk anmelden.');
    if (!response.ok) throw new Error(result.error || 'ChatGPT nicht erreichbar.');
    return result;
  }
  let routerKey = '', routerSession = '', accountVersion = 0;
  function configureRouter(send) {
    const dlg = document.createElement('dialog');
    dlg.className = 'fw-router-setup';
    dlg.innerHTML = `<form method="dialog">
      <strong>Mit OpenRouter chatten</strong>
      <p>Deine neuen Nachrichten und der zugehörige Verlauf gehen an OpenRouter und den ausgewählten Modellanbieter. Der Schlüssel bleibt nur bis zum Neuladen im Arbeitsspeicher.</p>
      <label>OpenRouter API-Key<input type="password" autocomplete="off" required placeholder="sk-or-…" spellcheck="false"></label>
      <a href="https://openrouter.ai/keys" target="_blank" rel="noopener noreferrer">Schlüssel erstellen ↗</a>
      <div><button class="mini-button" value="cancel" formnovalidate>Abbrechen</button>
      <button class="mini-button" value="connect">${send ? 'Verbinden und senden' : 'Verbinden'}</button></div></form>`;
    document.body.append(dlg);
    const version = accountVersion;
    dlg.onclose = () => {
      const key = dlg.querySelector('input').value.trim();
      dlg.remove();
      if (version !== accountVersion || !key || dlg.returnValue !== 'connect') return;
      routerKey = key;
      routerSession = 'openrouter-' + crypto.randomUUID();
      hint = ''; render();
      if (send) root.querySelector('[data-chat-form]').requestSubmit();
    };
    dlg.showModal();
  }
  // PostHog AI Observability: der Aufruf geht direkt vom Browser an OpenRouter.
  // Bewusst ohne Inhalte: $ai_input und $ai_output_choices bleiben weg.
  function captureGeneration(chatId, startedAt, status, data, error) {
    try {
      globalThis.posthog?.capture('$ai_generation', {
        $ai_trace_id: crypto.randomUUID(),
        $ai_session_id: chatId,
        $ai_span_name: 'home_chat',
        $ai_provider: 'openrouter',
        $ai_model: data?.model || 'openrouter/free',
        $ai_base_url: 'https://openrouter.ai/api/v1',
        $ai_input_tokens: data?.usage?.prompt_tokens,
        $ai_output_tokens: data?.usage?.completion_tokens,
        $ai_latency: (Date.now() - startedAt) / 1000,
        $ai_http_status: status,
        $ai_is_error: !!error,
        $ai_error: error
      });
    } catch (_) { /* Analytics darf den Chat nie stoeren. */ }
  }
  async function routerReply(messages, chatId) {
    const startedAt = Date.now();
    const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST', credentials: 'omit', redirect: 'error',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + routerKey },
      body: JSON.stringify({ model: 'openrouter/free', messages }),
      signal: AbortSignal.timeout(90000)
    }).catch(error => {
      captureGeneration(chatId, startedAt, undefined, null, 'OpenRouter nicht erreichbar');
      throw error;
    });
    if (!response.ok) captureGeneration(chatId, startedAt, response.status, null, 'HTTP ' + response.status);
    if (response.status === 401) {
      routerKey = '';
      throw new Error('Bitte OpenRouter-Schlüssel prüfen.');
    }
    if (!response.ok) throw new Error(response.status === 429 ? 'OpenRouter-Limit erreicht. Bitte später erneut versuchen.' : 'OpenRouter ist nicht verfügbar.');
    const data = await response.json();
    captureGeneration(chatId, startedAt, response.status, data);
    const text = data.choices?.[0]?.message?.content;
    if (typeof text !== 'string' || !text.trim()) throw new Error('Leere Antwort von OpenRouter.');
    return { text };
  }
  function providerBar() {
    const bar = root.querySelector('[data-provider]');
    bar.innerHTML = routerKey ? '' : provider.connected ?
      '<span>ChatGPT-Abo · Nachrichten gehen an OpenAI</span><select aria-label="ChatGPT-Modell">' +
      provider.models.map(m => '<option value="' + esc(m.slug) + '">' + esc(m.display_name) + '</option>').join('') +
      '</select><button data-provider-action="disconnect">Trennen</button>' :
      (!routerKey && provider.canStart === true && !provider.disabled ? '<button data-provider-action="start" data-oai-siwc-button>Mit ChatGPT fortfahren</button>' : '');
    root.querySelector('[data-router]').textContent = routerKey ? 'OpenRouter · Trennen' : 'OpenRouter verbinden';
    root.querySelector('[data-router]').disabled = waiting;
    const select = bar.querySelector('select');
    if (select) {
      if (provider.models.some(m => m.slug === selected)) select.value = selected;
      selected = select.value;
      select.onchange = () => { selected = select.value; };
    }
    const note = document.createElement('span');
    note.textContent = waiting ? 'Bitte warten …' : hint;
    bar.append(note);
    bar.hidden = !note.textContent && !bar.querySelector("button,select");
    bar.querySelectorAll('button,select').forEach(el => { el.disabled = waiting; });
    root.querySelector('[type=submit]').disabled = waiting || (!routerKey && provider.connected && !selected);
    // Ohne Verbindung gäbe es niemanden, der die Seiten ansieht.
    if (attachments) attachments.root.hidden = !!routerKey || !provider.connected;
  }
  async function connect(action) {
    if (waiting || (routerKey && action === 'status')) return;
    const version = accountVersion;
    waiting = true; hint = ''; providerBar();
    try {
      if (action === 'start') {
        if (provider.disabled || provider.canStart === false) { hint = provider.reason || 'ChatGPT-Verbindung nicht verfügbar.'; return; }
        if (provider.mode === 'approved') {
          const result = await api('start', {});
          location.assign(result.url); return;
        }
        const port = activePort();
        if (!port) {
          hint = 'Diese Verbindung wird am PC eingerichtet. Starte im Projektordner: node scripts/chatgpt-login.js ' + location.origin + ' — öffne den ausgegebenen Link im selben, bei Federwerk angemeldeten Browser innerhalb von 10 Minuten. Diese lokale Verbindung kann nicht über einen öffentlichen Webserver eingerichtet werden.';
          return;
        }
        const result = await api('start', { port });
        location.assign(result.url);
        return;
      }
      if (action === 'finish') {
        const fields = Object.fromEntries(callback);
        callback = null; // OAuth authorization codes must never be reused.
        await api('finish', fields);
      }
      const next = await api(action === 'disconnect' ? action : 'status', { connection: provider.connection });
      if (version !== accountVersion) return;
      provider = next;
      if (provider.reason && action !== "status") hint = provider.reason;
      else if (provider.unavailable) hint = 'Verbindung fehlgeschlagen. Chat erneut öffnen oder Verbindung trennen.';
      else if (provider.connected && !provider.models.length) hint = 'Kein Modell verfügbar.';
      if (!provider.connected && !provider.disabled && provider.canStart !== false && provider.mode !== 'approved' && activePort()) hint = 'Bereit zur Anmeldung. Klicke auf „Mit ChatGPT fortfahren“.';
      if (webResult) {
        if (webResult === 'failed') hint = 'ChatGPT-Anmeldung fehlgeschlagen oder abgelaufen. Bitte erneut versuchen.';
        if (webResult === 'declined') hint = 'ChatGPT-Plannutzung nicht freigegeben.';
        webResult = null;
      }
    } catch (error) {
      if (action === 'status') provider = {};
      hint = error instanceof SyntaxError || error instanceof TypeError ? 'ChatGPT-Dienst nicht erreichbar.' : error.message;
      if (action === 'finish') hint += ' Bitte starte die Anmeldung am PC neu.';
    } finally { waiting = false; render(); }
  }


  const icon = (name) => {
    const paths = {
      plus: '<path d="M12 5v14M5 12h14"/>',
      close: '<path d="m18 6-12 12M6 6l12 12"/>',
      chat: '<path d="M21 11.5a8.4 8.4 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.4 8.4 0 0 1 3.8-.9h.5a8.5 8.5 0 0 1 8 8v.5Z"/>',
      send: '<path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/>',
      spark: '<path d="m12 3 1.9 5.8L20 11l-6.1 2.2L12 19l-2-5.8L4 11l6-2.2L12 3Z"/><path d="m19 14 1 2.5 2.5 1-2.5 1L19 21l-1-2.5-2.5-1 2.5-1L19 14Z"/>',
      alert: '<circle cx="12" cy="12" r="10"/><path d="M12 8v4m0 4h.01"/>'
    };
    return '<svg viewBox="0 0 24 24" aria-hidden="true">' + paths[name] + '</svg>';
  };

  function load() {
    try {
      const saved = JSON.parse((globalThis.FederwerkScope?.storage || localStorage).getItem(STORAGE_KEY) || '{}');
      if (saved && Array.isArray(saved.chats)) state = saved;
    } catch (_) { /* Ignore damaged local drafts. */ }
  }

  function save() {
    try { (globalThis.FederwerkScope?.storage || localStorage).setItem(STORAGE_KEY, JSON.stringify(state)); return true; }
    catch (_) { return false; }
  }

  function activeChat() { return state.chats.find(chat => chat.id === state.activeId) || null; }
  function esc(value) {
    return String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  }

  function mount() {
    if (root) return;
    root = document.createElement('section');
    root.className = 'fw-home-chat';
    root.id = 'fwHomeChat';
    // Some mobile keyboards shrink only the visual viewport.
    const viewport = window.visualViewport;
    if (viewport) {
      const fitChat = () => {
        root.style.top = viewport.offsetTop + 'px';
        root.style.height = viewport.height + 'px';
      };
      viewport.addEventListener('resize', fitChat);
      viewport.addEventListener('scroll', fitChat);
      fitChat();
    }
    root.setAttribute('aria-label', 'Federwerk KI-Chat');
    root.innerHTML = `
      <button class="fw-home-chat__scrim" type="button" data-chat-close aria-label="Chat schließen"></button>
      <aside class="fw-home-chat__panel" role="dialog" aria-modal="true" aria-labelledby="fwChatTitle">
        <header class="fw-home-chat__header">
          <div class="fw-home-chat__brand">${icon('spark')}<div><strong id="fwChatTitle">Federwerk KI</strong><span>Dein Lernbegleiter</span></div></div>
          <button class="fw-home-chat__icon-btn" type="button" data-chat-close aria-label="Chat schließen">${icon('close')}</button>
        </header>
        <div class="fw-home-chat__layout">
          <nav class="fw-home-chat__rail" aria-label="Chatverlauf">
            <button type="button" class="fw-home-chat__new" data-chat-new>${icon('plus')}<span>Neuer Chat</span></button>
            <div class="fw-home-chat__rail-label">Deine Chats</div>
            <div class="fw-home-chat__history" data-chat-history></div>
            <div class="fw-home-chat__local-note">${icon('alert')}<span>Chats werden nur auf diesem Gerät gespeichert.</span></div>
          </nav>
          <main class="fw-home-chat__main">
            <div class="fw-home-chat__provider" aria-live="polite" data-provider></div>
            <div class="fw-home-chat__conversation" data-chat-conversation></div>
            <form class="fw-home-chat__composer" data-chat-form>
              <label class="fw-home-chat__input-wrap"><span class="fw-home-chat__sr-only">Nachricht schreiben</span><textarea rows="1" maxlength="4000" placeholder="Frag etwas oder nutze /shell für die Browser-Shell …" data-chat-input></textarea><button type="submit" aria-label="Nachricht senden" title="Nachricht senden">${icon('send')}</button></label>
              <div class="fw-home-chat__composer-foot"><button type="button" data-router>OpenRouter verbinden</button><span class="fw-home-chat__draft-state" data-chat-state>Entwurf lokal</span></div>
            </form>
          </main>
        </div>
      </aside>`;
    document.body.appendChild(root);
    root.addEventListener('click', onClick);
    if (window.smartInkChatButton) root.querySelector('.fw-home-chat__header').insertBefore(
      window.smartInkChatButton(), root.querySelector('.fw-home-chat__header [data-chat-close]'));
    if (window.FederwerkAttachments) attachments = window.FederwerkAttachments.mount(
      root.querySelector('[data-chat-form]'), message => { hint = message; providerBar(); });
    root.querySelector('[data-chat-form]').addEventListener('submit', onSubmit);
    root.querySelector('[data-chat-input]').addEventListener('keydown', onKeydown);
    root.querySelector('[data-chat-input]').addEventListener('input', event => {
      const input = event.target;
      state.draft = input.value;
      input.style.height = 'auto';
      input.style.height = Math.min(input.scrollHeight, 120) + 'px';
      root.querySelector('[data-chat-state]').textContent = save() ? 'Entwurf lokal' : 'Speichern fehlgeschlagen';
    });
    root.querySelector('[data-chat-input]').value = state.draft || '';
    const input = root.querySelector('[data-chat-input]');
    if (input.dispatchEvent) input.dispatchEvent(new Event('input', { bubbles: true }));
    render();
  }

  function onClick(event) {
    if (event.target.closest('[data-router]')) {
      if (waiting) return;
      if (routerKey) { routerKey = routerSession = hint = ''; render(); }
      else configureRouter(false);
      return;
    }
    const action = event.target.closest('[data-provider-action]');
    if (action) return connect(action.dataset.providerAction);
    if (event.target.closest('[data-chat-close]')) close();
    if (event.target.closest('[data-chat-new]')) newChat();
    const item = event.target.closest('[data-chat-id]');
    if (item) { state.activeId = item.dataset.chatId; save(); render(); }
  }

  function onKeydown(event) {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault(); root.querySelector('[data-chat-form]').requestSubmit();
    }
  }

  async function onSubmit(event) {
    event.preventDefault();
    const input = root.querySelector('[data-chat-input]');
    const text = input.value.trim();
    if (!text || waiting || attachments?.busy() || (!routerKey && provider.connected && !selected)) return;
    if (!routerKey && !provider.connected) return configureRouter(true);
    const version = accountVersion;
    let chat = activeChat(), payload = null;
    if (!routerKey && provider.connected && attachments) {
      waiting = true; hint = ''; providerBar();
      try { payload = await attachments.take(text); }
      catch (error) { hint = 'Anhang nicht lesbar: ' + error.message; return; }
      finally { waiting = false; providerBar(); }
    }
    if (version !== accountVersion) return;
    if (!chat) {
      chat = { id: (window.crypto && crypto.randomUUID ? crypto.randomUUID() : String(Date.now())), title: text.slice(0, 42), updated: Date.now(), messages: [] };
      state.chats.unshift(chat); state.activeId = chat.id;
    }
    const connection = routerKey ? routerSession : provider.connection;
    const message = { role: 'user', text, at: Date.now(), connection };
    if (payload) { message.files = payload.files; window.FederwerkAttachments.attach(message, payload); }
    chat.messages.push(message);
    chat.title = chat.messages.length === 1 ? text.slice(0, 42) : chat.title;
    chat.updated = Date.now();
    input.value = '';
    input.dispatchEvent?.(new Event('input', { bubbles: true }));
    input.focus({ preventScroll: true });
    state.draft = '';
    const stored = save(); render();
    root.querySelector('[data-chat-state]').textContent = stored ? 'Lokal gespeichert' : 'Speichern fehlgeschlagen';

    waiting = true; hint = ''; providerBar();

    try {
      const recent = chat.messages.filter(m => m.connection === connection).slice(-24);
      const messages = !routerKey && window.FederwerkAttachments ? window.FederwerkAttachments.toRequest(recent, m => m.text)
        : recent.map(m => ({ role: m.role, content: m.text }));
      const model = selected, viaRouter = !!routerKey;
      const reply = await window.FederShell.run(JSON.stringify([chat.id, connection]), messages, turns => {
        if (version !== accountVersion || (viaRouter && routerSession !== connection)) throw new Error('Verbindung gewechselt.');
        return viaRouter ? routerReply(turns, chat.id) : api('send', { model, messages: turns, connection, chatId: chat.id });
      });
      if (version !== accountVersion) return;
      chat.messages.push({ role: 'assistant', text: reply.text, at: Date.now(), connection });
      globalThis.posthog?.capture('ai_chat_message_sent', { surface: 'home', provider: routerKey ? 'openrouter' : 'chatgpt', has_attachment: !!payload });
      if (!save()) hint = 'Antwort konnte nicht lokal gespeichert werden.';
    } catch (error) { hint = 'Keine Antwort. ' + error.message; }
    finally { waiting = false; render();
      const area = root.querySelector('[data-chat-conversation]');
      area.scrollTop = area.scrollHeight;
    }
  }

  function newChat() {
    state.activeId = null; state.draft = ''; root.querySelector('[data-chat-input]').value = ''; save(); render();
    root.querySelector('[data-chat-input]').focus();
  }

  function render() {
    if (!root) return;
    providerBar();
    const history = root.querySelector('[data-chat-history]');
    const chat = activeChat();
    history.innerHTML = state.chats.length ? state.chats.slice().sort((a, b) => b.updated - a.updated).map(item =>
      `<button type="button" class="fw-home-chat__history-item${item.id === state.activeId ? ' is-active' : ''}" data-chat-id="${esc(item.id)}">${icon('chat')}<span>${esc(item.title || 'Neuer Chat')}</span></button>`
    ).join('') : '<p class="fw-home-chat__empty-history">Noch keine Chats</p>';
    const conversation = root.querySelector('[data-chat-conversation]');
    if (!chat || !chat.messages.length) {
      conversation.innerHTML = `<div class="fw-home-chat__welcome"><div class="fw-home-chat__orb">${icon('spark')}</div><p class="fw-home-chat__eyebrow">Lernen beginnt mit einer Frage</p><h2>Wobei kann ich dir helfen?</h2><p class="fw-home-chat__welcome-copy">${routerKey ? 'OpenRouter · Kostenlose Modelle' : provider.connected ? 'Beim Senden wird der verbundene Chatverlauf an OpenAI übermittelt.' : 'Zum Senden kannst du deinen OpenRouter-Schlüssel eingeben.'}</p><div class="fw-home-chat__suggestions"><button type="button" data-suggestion="Erkläre mir ein schwieriges Thema einfach">${icon('spark')}Ein Thema einfach erklären</button><button type="button" data-suggestion="Hilf mir, einen Lernplan zu erstellen">${icon('chat')}Lernplan erstellen</button></div></div>`;
      conversation.querySelectorAll('[data-suggestion]').forEach(button => button.addEventListener('click', () => {
        const input = root.querySelector('[data-chat-input]'); input.value = button.dataset.suggestion; input.dispatchEvent(new Event('input', { bubbles: true })); input.focus(); input.setSelectionRange(input.value.length, input.value.length);
      }));
    } else {
      conversation.innerHTML = `<div class="fw-home-chat__message-list">${chat.messages.map(message => `<article class="fw-home-chat__message fw-home-chat__message--${message.role}"><div class="fw-home-chat__message-avatar">${message.role === 'user' ? 'Du' : icon('spark')}</div><div class="fw-home-chat__message-body"><span class="fw-home-chat__message-author">${message.role === 'user' ? 'Du' : 'Federwerk KI'}</span><p>${esc(message.text).replace(/\n/g, '<br>')}</p>${message.files ? `<p class="fw-attach__sent">${esc('Anhang: ' + message.files.join(', '))}</p>` : ''}</div></article>`).join('')}</div>`;
      if (window.smartInkChatButton) conversation.querySelectorAll('.fw-home-chat__message-body').forEach((body, index) => {
        const message = chat.messages[index];
        if (message.role === 'assistant' && message.text) body.appendChild(window.smartInkChatButton(message.text));
      });
    }
  }

  function open(action = "status") {
    mount(); root.inert = false; root.classList.add('is-open'); document.body.classList.add('fw-home-chat-open');
    connect(action);
    root.querySelector('[data-chat-input]').focus({ preventScroll: true });
  }
  function close() {
    if (!root) return;
    root.inert = true; root.classList.remove('is-open'); document.body.classList.remove('fw-home-chat-open');
  }
  window.toggleHomeChat = function () {
    if (!root || !root.classList.contains('is-open')) open(); else close();
  };
  window.addEventListener('keydown', event => { if (event.key === 'Escape' && !document.querySelector('.fw-router-setup[open], #smartInkDialog[open]')) close(); });
  load();
  window.addEventListener('federwerk:account-change', () => {
    accountVersion++;
    routerKey = routerSession = hint = selected = '';
    provider = {};
    state = { chats: [], activeId: null, draft: '' };
    load();
    if (root) { root.querySelector('[data-chat-input]').value = state.draft; render(); }
    if (root?.classList.contains('is-open')) connect('status');
  });
  if (setupLink) window.addEventListener('load', () => open(callback ? 'finish' : 'status'));
})();
