/* Huelle um Blood (src/updater.blood). Schnittstelle wie js/updater.js: window.FederwerkUpdate
 * und das Ereignis `federwerk:chrome-height`. Hier bleibt nur, was der Browser oder Tauri tut. */
(function () {
  'use strict';
  const Dom = globalThis.FederDom, Blood = globalThis.FederBlood;
  const API_URL = 'https://api.github.com/repos/Jojoistauchdabei/notes/releases/latest';
  const CHECK_KEY = 'federwerk-update-last-check', LATER_KEY = 'federwerk-update-later';

  const agent = () => navigator.userAgent || '';
  const isTauri = () => typeof window.__TAURI__ !== 'undefined' || typeof window.__TAURI_INTERNALS__ !== 'undefined' || agent().includes('Tauri');
  const isDesktop = () => isTauri() && !/android/i.test(agent()) && /Windows|Linux/i.test(agent());

  function currentVersion() {
    const m = document.querySelector('.version-tag')?.textContent.match(/v(\d+\.\d+\.\d+)/);
    return m ? m[1] : '0.0.0';
  }

  /* ---------- Hinweisleiste ---------- */
  let banner = null;
  function bar() {
    if (!banner) banner = Dom.mount(document.createElement('div'), 'update', null, {
      'update-visible'({ on, inert }, { root }) {
        if (on && !root.isConnected) document.body.insertBefore(root, document.body.firstChild);
        if (!on) root.remove();
        document.body.inert = inert; // waehrend der Installation nichts Neues eingeben
        // Die Leiste belegt Fluss-Hoehe: dem Seiten-Stack melden, sonst stimmt --stage-h nicht.
        try { window.dispatchEvent(new CustomEvent('federwerk:chrome-height')); } catch { /* alter Browser */ }
      },
      async 'update-release'() {
        const r = await fetch(API_URL, { headers: { Accept: 'application/vnd.github+json' } });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const rel = await r.json();
        try { localStorage.setItem(CHECK_KEY, String(Date.now())); } catch { /* gesperrt */ }
        return {
          tag: String(rel.tag_name || ''), name: String(rel.name || ''), current: currentVersion(),
          assets: (Array.isArray(rel.assets) ? rel.assets : []).map((a) => ({ name: String(a?.name || ''), url: String(a?.browser_download_url || ''), host: httpsHost(a?.browser_download_url) })),
        };
      },
      'update-restart': () => onRestart(),
      'update-later': () => onLater(),
      'update-reload': () => location.reload(),
    });
    return banner;
  }
  // Der Browser zerlegt die Adresse, damit Pruefung und Klick dasselbe Ziel meinen.
  function httpsHost(url) {
    // eslint-disable-next-line no-control-regex
    const raw = String(url || '').replace(/[\u0000-\u0020]/g, '');
    if (!/^https:\/\//i.test(raw)) return '';
    try { return new URL(raw).hostname.toLowerCase(); } catch { return ''; }
  }

  /* ---------- Desktop ----------
   * deps: invoke(cmd), storage, now(), save() -> '' oder Hinderungsgrund,
   * ask(text, onRestart, onLater), busy(text), hide(). */
  function createDesktopUpdate(deps) {
    let version = null;
    const flow = Dom.start('desktop-update', null, {
      async invoke(cmd) { return { value: String((await deps.invoke(cmd)) || '') }; },
      async save() { return { problem: String((await deps.save()) || '') }; },
      version(v) { version = v; },
      ask: (text) => deps.ask(text, () => flow.send('restart'), () => { void flow.send('later', { now: deps.now() }); }),
      busy: (text) => deps.busy(text),
      hide: () => deps.hide(),
      'store-later'(until) { try { deps.storage.setItem(LATER_KEY, String(until)); } catch { /* gesperrt */ } },
    });
    return {
      async start() {
        let later = '';
        try { later = String(deps.storage.getItem(LATER_KEY) || ''); } catch { /* gesperrt */ }
        version = null;
        await flow.send('start', { later, now: deps.now() });
        return version;
      },
    };
  }

  /* '' = alles sicher gespeichert, sonst der Grund, warum kein Neustart geht. Offene Fenster
   * koennen Entwuerfe halten, die nur dort stehen; die schliesst der Nutzer selbst. */
  async function saveEverything() {
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    if (document.querySelector('dialog[open], .editor-overlay.active')) return 'Bitte zuerst das offene Fenster speichern und schließen.';
    const failed = 'Speichern fehlgeschlagen, deshalb kein Neustart.';
    try {
      if (state.openOfficeId && window.FederwerkOfficeWriter) window.FederwerkOfficeWriter.flushSave();
      persistNow();
      // Zweiter Versuch, falls die Synchronisierung dazwischen geschrieben hat.
      return await GrimoireStore.saveVerified(state) || await GrimoireStore.saveVerified(state) ? '' : failed;
    } catch { return failed; }
  }

  let onRestart = () => {}, onLater = () => {}, desktop = null;
  function check() {
    if (!isTauri() || !navigator.onLine) return;
    if (isDesktop()) {
      const say = (text, buttons) => void bar().send('desktop', { text, buttons });
      desktop ||= createDesktopUpdate({
        invoke: (cmd) => window.__TAURI_INTERNALS__.invoke(cmd),
        storage: localStorage, now: Date.now, save: saveEverything,
        ask(text, restart, later) { onRestart = restart; onLater = later; say(text, true); },
        busy: (text) => say(text, false),
        hide: () => void bar().send('close'),
      });
      void desktop.start();
      return;
    }
    let last = '';
    try { last = localStorage.getItem(CHECK_KEY) || '0'; } catch { /* gesperrt: trotzdem fragen */ }
    void bar().send('check', { last, now: Date.now() });
  }

  window.FederwerkUpdate = { _internals: { createDesktopUpdate, saveEverything } };

  /* Service Worker: das verlaesslichere Signal, die GitHub-Abfrage laeuft nur einmal am Tag. */
  if ('serviceWorker' in navigator) {
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadController && isTauri()) Blood.whenReady(() => void bar().send('reload-ready'));
    });
    // Eine wieder geoeffnete PWA laedt nie neu, also hier nach einem Update fragen.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') return;
      navigator.serviceWorker.getRegistration().then((r) => { if (r) void r.update(); }).catch(() => {});
    });
  }

  // Verzoegert, damit der App-Start nicht blockiert.
  setTimeout(() => Blood.whenReady(check), 6000);
})();
