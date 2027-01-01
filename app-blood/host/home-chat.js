/* Huelle um Blood (src/home_chat.blood). Stellt wie js/home-chat.js `window.toggleHomeChat` bereit.
 * Hier bleiben Netz, Speicher, Fokus und der Anmeldecode, der nie weitergereicht wird. */
(function () {
  'use strict';
  const Dom = globalThis.FederDom, Blood = globalThis.FederBlood;
  const STORAGE_KEY = 'federwerk.homeChat.v1', PORT_KEY = 'federwerk.chatgpt.loopback.v1';

  const link = location.hash.match(/^#chatgpt-(port|callback|result)=(.+)$/);
  if (link) history.replaceState(null, '', location.pathname + location.search);
  let callback = link?.[1] === 'callback' ? new URLSearchParams(link[2]) : null;

  const vault = () => globalThis.FederwerkScope?.storage || localStorage;
  const readPort = () => { try { return sessionStorage.getItem(PORT_KEY) || ''; } catch { return ''; } };
  // Zu jeder Antwort: gemerkter Port und Uhrzeit, Blood entscheidet ueber die Gueltigkeit.
  const known = (data) => ({ ...data, port: readPort(), now: Date.now() });

  async function api(action, data = {}) {
    const response = await fetch('/api/ai/chatgpt/' + action, {
      method: 'POST', credentials: 'same-origin', mode: 'same-origin', redirect: 'error',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
    });
    const result = await response.json();
    if (response.status === 401 && !result.error) throw new Error('Bitte zuerst bei Federwerk anmelden.');
    if (!response.ok) throw new Error(result.error || 'ChatGPT nicht erreichbar.');
    return result;
  }
  async function guarded(work) {
    try { return known(await work()); }
    catch (e) { return known({ error: e.message || String(e), unreachable: e instanceof SyntaxError || e instanceof TypeError }); }
  }

  let chat = null, root = null, attachments = null, taken = null, savedChats = '';
  const sent = new Map(); // ref -> Nachricht, an der ein Anhang haengt
  const input = () => root.querySelector('[data-chat-input]');

  const handlers = {
    'chat-save'({ chats, rest }) { if (chats !== null) savedChats = chats; try { vault().setItem(STORAGE_KEY, savedChats + rest); return { ok: true }; } catch { return { ok: false }; } },
    'chat-keep-port'(entry) { try { sessionStorage.setItem(PORT_KEY, entry); } catch { /* der Port gilt auf dieser Seite trotzdem */ } },
    'chat-forget-port'() { try { sessionStorage.removeItem(PORT_KEY); } catch { /* gesperrt */ } },
    'chat-port': () => known({}),
    'chat-start': (port) => guarded(async () => { location.assign((await api('start', port ? { port } : {})).url); return {}; }),
    'chat-finish': () => guarded(async () => {
      const fields = Object.fromEntries(callback || []);
      callback = null; // Anmeldecodes gelten genau einmal.
      await api('finish', fields);
      return {};
    }),
    'chat-status': ({ action, connection }) => guarded(async () => ({ provider: await api(action, { connection: connection ?? undefined }) })),
    'chat-value': () => ({ value: String(input().value || '') }),
    'chat-take'({ text, attach }) {
      const base = { now: Date.now(), id: window.crypto?.randomUUID ? window.crypto.randomUUID() : String(Date.now()) };
      if (attachments?.busy()) return { busy: true };
      if (!attach || !attachments) return base;
      return attachments.take(text).then((payload) => { taken = payload; return { ...base, now: Date.now(), files: payload ? payload.files : [] }; });
    },
    async 'chat-send'({ model, connection, messages }) {
      const list = messages.map((m) => {
        const message = sent.get(m.ref) || { role: m.role, text: m.text, files: m.files.length ? m.files : undefined };
        return message;
      });
      if (taken) {
        const last = messages.length - 1;
        sent.set(messages[last].ref, list[last]);
        window.FederwerkAttachments.attach(list[last], taken);
        taken = null;
      }
      const body = window.FederwerkAttachments ? window.FederwerkAttachments.toRequest(list, (m) => m.text) : list.map((m) => ({ role: m.role, content: m.text }));
      const chatId = messages.at(-1).ref.replace(/:\d+$/, '');
      const reply = await window.FederShell.run(JSON.stringify([chatId, connection]), body,
        turns => api('send', { model, messages: turns, connection: connection ?? undefined }));
      return { text: String(reply.text), now: Date.now() };
    },
    'chat-end'() { const area = root.querySelector('[data-chat-conversation]'); area.scrollTop = area.scrollHeight; },
    'chat-input'(how) {
      const field = input();
      if (how?.clear) field.value = '';
      field.style.height = 'auto';
      field.style.height = Math.min(field.scrollHeight, 120) + 'px';
      if (how?.focus) field.focus({ preventScroll: true });
      if (how?.end) { field.focus(); field.setSelectionRange(field.value.length, field.value.length); }
    },
    'chat-open'(on) {
      document.body.classList[on ? 'add' : 'remove']('fw-home-chat-open');
      if (!on) return;
      if (!attachments && window.FederwerkAttachments) {
        attachments = window.FederwerkAttachments.mount(root.querySelector('[data-chat-attach]'), (text) => void chat.send('hint', { text }));
      }
      handlers['chat-input']({ focus: true });
    },
  };

  function build() {
    root = document.createElement('section');
    let saved = '';
    try { saved = vault().getItem(STORAGE_KEY) || ''; } catch { /* gesperrt */ }
    chat = Dom.mount(root, 'home-chat', { origin: location.origin, saved, link: link?.[1] || '', value: link && link[1] !== 'callback' ? link[2] : '', now: Date.now() }, handlers);
    document.body.appendChild(root);
    root.addEventListener('click', (event) => {
      const action = event.target.closest('[data-provider-action]');
      if (action) void chat.send('connect', { action: action.dataset.providerAction });
    });
    // Manche Bildschirmtastaturen verkleinern nur den sichtbaren Ausschnitt.
    const viewport = window.visualViewport;
    if (!viewport) return;
    const fit = () => { root.style.top = viewport.offsetTop + 'px'; root.style.height = viewport.height + 'px'; };
    viewport.addEventListener('resize', fit);
    viewport.addEventListener('scroll', fit);
    fit();
  }

  const send = (msg, data) => { if (chat) void chat.send(msg, data); };
  window.toggleHomeChat = () => Blood.whenReady(() => send('toggle'));
  window.addEventListener('keydown', (event) => { if (event.key === 'Escape') send('close'); });
  window.addEventListener('federwerk:account-change', () => send('account'));
  if (link) window.addEventListener('load', () => Blood.whenReady(() => send('open', { action: callback ? 'finish' : 'status' })));
  Blood.whenReady(build);
})();
