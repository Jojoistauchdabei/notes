/* Honest dashboard status for the Federwerk server sync. */
(function () {
  'use strict';
  const state = { last: null, pending: false, dirty: false, realtimeEnabled: false, realtimeConnected: false, authed: null, serverError: null };

  function set(text, detail, mode) {
    document.querySelectorAll('.dash-sync').forEach((el) => {
      const b = el.querySelector('b'), small = el.querySelector('small'), dot = el.querySelector('span');
      if (b) b.textContent = text;
      if (small) small.textContent = detail || '';
      el.dataset.syncState = mode || '';
      el.setAttribute('aria-label', [text, detail].filter(Boolean).join('. '));
      if (dot) dot.textContent = mode === 'success' || mode === 'live' ? '●' : mode === 'error' ? '!' : '○';
    });
    document.querySelectorAll('.dash-top-status').forEach((el) => {
      const span = el.querySelector('span');
      if (span) span.textContent = mode === 'success' || mode === 'live' ? '●' : mode === 'error' ? '!' : '○';
      el.dataset.syncState = mode || '';
      if (span) el.replaceChildren(span, ' ' + text);
      el.setAttribute('aria-label', [text, detail].filter(Boolean).join('. '));
      el.title = detail || text;
    });
  }

  function render() {
    if (!navigator.onLine) return set('Offline', 'Keine Verbindung zum Server', 'offline');
    if (state.pending) return set('Synchronisierung läuft', 'Änderungen werden übertragen', 'pending');
    if (state.last && state.last.state === 'error') return set('Sync fehlgeschlagen', state.last.error || 'Server-Sync mit Fehlern', 'error');
    if (state.serverError) return set('Server nicht erreichbar', state.serverError, 'error');
    if (state.authed === false) return set('Nur auf diesem Gerät', 'Nicht am Server angemeldet', 'local');
    if (state.authed === null) return set('Sync-Status wird geprüft', 'Noch kein bestätigter Server-Sync', 'checking');
    if (state.dirty) return set('Änderungen ausstehend', 'Wartet auf Synchronisierung', 'pending');
    if (state.realtimeEnabled && state.realtimeConnected && state.last && state.last.state === 'success') {
      return set('Live synchronisiert', 'Live-Kanal verbunden · letzter Sync ' + time(state.last.at), 'live');
    }
    if (state.last && state.last.state === 'success') return set('Synchronisiert', 'Zuletzt: ' + time(state.last.at), 'success');
    set('Am Server angemeldet', 'Noch kein bestätigter Sync', 'ready');
  }
  function time(at) { try { return new Date(at).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }); } catch { return 'gerade eben'; } }
  let sessionCheck = 0;
  async function checkSession() {
    const check = ++sessionCheck;
    if (!navigator.onLine) { render(); return; }
    const api = window.FederwerkApi;
    if (!api || typeof api.session !== 'function') { state.authed = false; render(); return; }
    try {
      const me = await api.session();
      if (check !== sessionCheck) return;
      if (state.userId !== undefined && state.userId !== me?.id) {
        state.last = null;
        window.FederwerkSyncUI?.boot();
      }
      state.userId = me?.id;
      state.authed = !!me;
      state.serverError = null;
      if (!me) state.last = null;
    } catch (e) {
      if (check !== sessionCheck) return;
      state.authed = null;
      state.last = null;
      state.serverError = e.message || 'Verbindung fehlgeschlagen';
    }
    render();
  }
  window.addEventListener('federwerk:sync-status', (event) => {
    const d = event.detail || {};
    if (d.state === 'changed') state.dirty = true;
    if (d.state === 'pending') { state.pending = true; state.dirty = false; }
    else if (d.state === 'success' || d.state === 'error') {
      state.pending = false;
      state.last = d;
      if (d.state === 'success') { state.authed = true; state.serverError = null; }
    } else if (d.state === 'realtime') {
      state.realtimeEnabled = !!d.enabled;
      state.realtimeConnected = !!d.connected;
      if (!d.connected) { state.last = null; state.pending = false; }
    }
    render();
  });
  window.addEventListener('federwerk:local-change', () => { state.dirty = true; render(); });
  window.addEventListener('federwerk:account-change', () => {
    state.userId = undefined; state.last = null; state.pending = false; state.dirty = false;
    state.realtimeConnected = false; state.realtimeEnabled = false; state.authed = null; state.serverError = null;
    render(); checkSession();
  });
  window.addEventListener('online', () => { render(); checkSession(); });
  window.addEventListener('offline', render);
  document.addEventListener('DOMContentLoaded', () => { render(); checkSession(); setInterval(checkSession, 30000); });
})();
