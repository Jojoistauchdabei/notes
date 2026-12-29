/* Huelle um Blood (src/sync_status.blood): haengt die Statusanzeige an `.dash-sync` und
 * `.dash-top-status` und reicht die Fensterereignisse weiter. Verhalten wie js/sync-status.js. */
(function () {
  'use strict';
  const node = typeof module !== 'undefined' && module.exports;
  const Dom = node ? require('./dom.js') : globalThis.FederDom;
  const Blood = node ? require('./bridge.js') : globalThis.FederBlood;

  let state = null;           // Bauteil ohne Ansicht, das den Zustand kennt
  let check = 0;              // nur die juengste Sitzungspruefung zaehlt
  let userId;
  const shown = new Map();    // Element -> Bauteil

  const time = (at) => { try { return new Date(at).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }); } catch { return 'gerade eben'; } };

  // Jedes Mal neu suchen: der Tinteneditor klont die Kopfzeile nachtraeglich.
  function show(status) {
    for (const [el, c] of shown) if (!el.isConnected) { shown.delete(el); c.close(); }
    for (const el of document.querySelectorAll('.dash-sync, .dash-top-status')) {
      if (!shown.has(el)) shown.set(el, Dom.mount(el, 'sync-status', { top: el.classList.contains('dash-top-status') }));
      void shown.get(el).send('show', status);
    }
  }

  async function session() {
    const mine = ++check;
    if (!navigator.onLine) return { skip: true };
    const api = window.FederwerkApi;
    if (!api || typeof api.session !== 'function') return { unavailable: true };
    try {
      const me = await api.session();
      if (mine !== check) return { skip: true };
      const switched = userId !== undefined && userId !== me?.id;
      if (switched) window.FederwerkSyncUI?.boot();
      userId = me?.id;
      return { authed: !!me, switched };
    } catch (e) {
      return mine === check ? { error: e.message || 'Verbindung fehlgeschlagen' } : { skip: true };
    }
  }

  const send = (msg, data) => { if (state) void state.send(msg, data); };
  const net = () => send('net', { online: navigator.onLine });
  const ask = () => send('check');

  Blood.whenReady(() => { state = Dom.start('sync-status', { relay: true }, { session, 'sync-show': show }); });

  window.addEventListener('federwerk:sync-status', (event) => {
    const d = event.detail || {};
    send('sync', { state: String(d.state || ''), error: String(d.error || ''), time: d.at === undefined && d.state !== 'success' ? '' : time(d.at), enabled: !!d.enabled, connected: !!d.connected });
  });
  window.addEventListener('federwerk:local-change', () => send('local-change'));
  window.addEventListener('federwerk:account-change', () => { userId = undefined; send('account'); });
  window.addEventListener('online', () => { net(); ask(); });
  window.addEventListener('offline', net);
  document.addEventListener('DOMContentLoaded', () => Blood.whenReady(() => { net(); ask(); setInterval(ask, 30000); }));
})();
