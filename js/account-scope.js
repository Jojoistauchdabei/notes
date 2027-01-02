// One immutable library per page lifetime. Resolve identity before any store opens.
(() => {
  'use strict';
  function read(store, key) {
    try { return JSON.parse(store.getItem(key)); } catch { return null; }
  }
  // Keep the entire login (including the resulting HttpOnly session) on
  // the service origin in this WebView. Never forward a shell URL or ?api.
  const native = !!window.__TAURI_INTERNALS__ || location.protocol === 'tauri:' ||
    location.hostname === 'tauri.localhost';
  globalThis.document?.querySelector?.('.aw-workos-login')?.addEventListener?.('click', () => {
    window.posthog?.capture('sso_login_started', { method: 'workos' });
  });
  if (native) {
    const link = document.querySelector('.aw-workos-login');
    if (link) {
      link.href = 'https://federwerk.ponnet.org/api/auth/workos/login';
      link.referrerPolicy = 'no-referrer';
    }
  }
  const base = native ? '' : String(new URLSearchParams(location.search).get('api') ||
    read(localStorage, 'federwerkApiV1')?.base || '').replace(/\/+$/, '');
  const server = base || location.origin;
  const marker = 'fw-session-v2:' + server;
  const pending = marker + ':logout';
  let revision = localStorage.getItem(marker);
  function rotate(owner) {
    revision = JSON.stringify([owner, ...crypto.getRandomValues(new Uint32Array(4))]);
    localStorage.setItem(marker, revision);
  }
  let id = '';
  if (!localStorage.getItem(pending)) {
    try {
      const req = new XMLHttpRequest();
      req.open('GET', base + '/api/auth/me', false);
      req.setRequestHeader('Cache-Control', 'no-cache');
      req.send();
      if (req.status === 200) id = JSON.parse(req.responseText).user.id;
      // A federated login can also change the cookie outside the JS login flow.
      if ((req.status === 200 || req.status === 401) && revision === localStorage.getItem(marker)
          && read(localStorage, marker)?.[0] !== id) rotate(id);
      if (!req.status) throw Error('offline');
      sessionStorage.setItem(marker, JSON.stringify({id, revision}));
    } catch {
      const prior = read(sessionStorage, marker);
      if (prior && prior.revision === revision) id = prior.id;
    }
  }
  const prefix = 'fw2:' + JSON.stringify([server, id || null]) + ':';
  const controller = new AbortController();
  const storage = {
    getItem: key => localStorage.getItem(prefix + key),
    setItem: (key, value) => localStorage.setItem(prefix + key, value),
    removeItem: key => localStorage.removeItem(prefix + key)
  };
  function active() {
    return !controller.signal.aborted && revision === localStorage.getItem(marker);
  }
  async function leave() {
    if (controller.signal.aborted) return;
    let saveOk = true;
    try {
      const pending = window.flushLibraryBeforeSwitch?.();
      if (pending && typeof pending.then === 'function') await pending;
    }
    catch (error) {
      saveOk = false;
      // A failed local write must not be followed by a reload that discards
      // the only remaining copy in memory. Keep the old account view available
      // for export/retry; scope.active() is already false after an account
      // change, so it cannot make requests with the new identity.
      try {
        window.setSaveStatus?.('⚠ Kontowechsel angehalten: lokal nicht gespeichert. Bitte Speicher freigeben und erneut versuchen.');
      } catch { /* Statusanzeige optional */ }
      document.documentElement.style.visibility = '';
    }
    try { if (window.FederBlood?.callBytes) saveOk = window.FederBlood.callBytes(775, Uint8Array.of(saveOk ? 1 : 0))[0] === 1; } catch { saveOk = false; }
    if (!saveOk) return false;
    document.documentElement.style.visibility = 'hidden';
    controller.abort();
    location.reload();
    return true;
  }
  function change(loggedOut, nextId = '') {
    if (loggedOut) localStorage.setItem(pending, id);
    else localStorage.removeItem(pending);
    rotate(nextId);
    void leave();
  }
  // A local logout remains locked offline. Only revoke the matching cookie on resume.
  async function finishLogout() {
    const owner = localStorage.getItem(pending);
    if (!owner || !active()) return;
    try {
      const r = await fetch(base + '/api/auth/logout', {
        method:'POST', headers:{'X-Federwerk-Account':owner}, signal:controller.signal
      });
      // A bundled shell or a proxy can also return HTTP 200 for an unknown API.
      const revoked = r.ok && (await r.json())?.ok === true;
      if (!active() || localStorage.getItem(pending) !== owner) return;
      if (revoked || r.status === 401) localStorage.removeItem(pending);
      // A federated return may have replaced A's cookie with B's while offline.
      // Never retry without the owner header. Verify B before lifting A's lock.
      if (r.status === 409) {
        const me = await fetch(base + '/api/auth/me', {cache:'no-store', signal:controller.signal});
        const nextId = me.ok && (await me.json()).user?.id;
        if (typeof nextId === 'string' && nextId && nextId !== owner &&
            active() && localStorage.getItem(pending) === owner) change(false, nextId);
      }
    } catch { /* retry when connectivity returns */ }
  }
  addEventListener('online', finishLogout);
  if (navigator.onLine) void finishLogout();
  addEventListener('storage', () => { if (!active()) void leave(); });
  addEventListener('pageshow', e => { if (e.persisted || !active()) void leave(); });
  addEventListener('pagehide', e => { if (e.persisted) document.documentElement.style.visibility = 'hidden'; });
  window.FederwerkScope = {id, base, native, prefix, storage, active, change, leave, signal:controller.signal};
})();
