/* Huelle um Blood (src/app_settings.blood): Einstellungsseite. */
(function (root) {
  'use strict';
  let page = null;
  const optional = (run) => { try { run(); } catch { /* Modul fehlt oder ist noch nicht bereit */ } };
  const scheme = () => document.documentElement.getAttribute('data-scheme') || 'auto';
  function send(msg, data) {
    if (!document.getElementById('settingsOverlay')) return;
    page ||= root.FederDom.attach(document, 'app-settings', null, {
      'settings-shown': () => optional(() => root.FWAutoCorrect?.syncSettings()),
      'settings-opened'() {
        optional(() => root.FederwerkTimetable?.onSettingsOpen());
        optional(() => root.FederwerkFilesUI?.refresh(true));
      },
    });
    void page.send(msg, data);
  }
  root.FederwerkAppSettings = {
    open: () => send('open', { scheme: scheme() }),
    sync: () => send('sync', { scheme: scheme() }),
    close: () => send('close'),
    // Vor dem ersten Oeffnen gibt es nichts zu schliessen.
    key: (e) => { if (page) void page.send('key', { key: e.key }); },
  };
})(typeof window !== 'undefined' ? window : globalThis);
