// One immutable library per page lifetime. Resolve identity before any store opens.
(() => {
  'use strict';
  function read(store, key) {
    try { return JSON.parse(store.getItem(key)); } catch { return null; }
  }
  const base = String(new URLSearchParams(location.search).get('api') ||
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
    document.documentElement.style.visibility = 'hidden';
    controller.abort();
    try {
      await window.flushLibraryBeforeSwitch?.();
    } finally { location.reload(); }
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
      if (active() && (r.ok || r.status === 401)) localStorage.removeItem(pending);
    } catch { /* retry when connectivity returns */ }
  }
  addEventListener('online', finishLogout);
  if (navigator.onLine) void finishLogout();
  addEventListener('storage', () => { if (!active()) void leave(); });
  addEventListener('pageshow', e => { if (e.persisted || !active()) void leave(); });
  addEventListener('pagehide', e => { if (e.persisted) document.documentElement.style.visibility = 'hidden'; });
  window.FederwerkScope = {id, base, prefix, storage, active, change, leave, signal:controller.signal};
})();
