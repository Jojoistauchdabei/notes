/* Federwerk Autoupdate-Banner (Web + Tauri-Android).
 *
 * Desktop (Linux/Windows): Rust lädt das Update (src-tauri/src/update.rs
 * gegen latest.json). Installiert und neu gestartet wird erst, wenn hier
 * „Jetzt neu starten“ gewählt wurde und alles gespeichert ist. Android-APK (GitHub-Releases, kein Play Store) und
 * Web/PWA: Prüfung gegen die GitHub-Releases-API, Banner mit Aktion.
 *
 * Kein Build nötig, keine Dependencies. Intervall: max. 1 Check / 24 h
 * (localStorage), ausgelöst verzögert nach Seitenstart + manuell über
 * window.FederwerkUpdate.check().
 */
(function () {
  'use strict';
  var REPO = 'Jojoistauchdabei/notes';
  var API_URL = 'https://api.github.com/repos/' + REPO + '/releases/latest';
  var CHECK_KEY = 'federwerk-update-last-check';
  var SEEN_KEY = 'federwerk-update-seen';
  var DAY_MS = 24 * 60 * 60 * 1000;
  var LATER_KEY = 'federwerk-update-later';
  var BAR_CSS =
    'position:sticky;top:0;z-index:9999;display:flex;gap:10px;align-items:center;' +
    'justify-content:center;flex-wrap:wrap;padding:8px 12px;font-size:14px;' +
    'background:#3b2b1a;color:#faf6ee;border-bottom:2px solid #8b5a2b;';

  function isTauri() {
    try {
      return (
        typeof window.__TAURI__ !== 'undefined' ||
        typeof window.__TAURI_INTERNALS__ !== 'undefined' ||
        (navigator.userAgent && navigator.userAgent.indexOf('Tauri') !== -1)
      );
    } catch (e) {
      return false;
    }
  }

  function isAndroid() {
    try {
      return /android/i.test(navigator.userAgent || '');
    } catch (e) {
      return false;
    }
  }

  function cmpVersions(a, b) {
    function parts(v) {
      return String(v || '').replace(/^v/, '').split('.').map(function (x) {
        var n = parseInt(x, 10);
        return isNaN(n) ? 0 : n;
      });
    }
    var pa = parts(a), pb = parts(b);
    for (var i = 0; i < Math.max(pa.length, pb.length); i++) {
      var d = (pa[i] || 0) - (pb[i] || 0);
      if (d !== 0) return d < 0 ? -1 : 1;
    }
    return 0;
  }

  function currentVersion() {
    // 1) version-tag im Header ("v1.7.2 · BUILD …"), 2) Manifest, 3) Fallback.
    try {
      var tag = document.querySelector('.version-tag');
      var m = tag && tag.textContent.match(/v(\d+\.\d+\.\d+)/);
      if (m) return m[1];
    } catch (e) {}
    return '0.0.0';
  }

  function escHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function safeTag(release, latest) {
    var tag = String((release && release.tag_name) || '');
    if (/^v?\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(tag)) return tag;
    return 'v' + String(latest || '?');
  }

  function safeDownloadUrl(url) {
    var raw = String(url || '').replace(new RegExp('[\\u0000-\\u0020]', 'g'), '');
    if (!/^https:\/\//i.test(raw)) return '';
    try {
      var host = new URL(raw).hostname.toLowerCase();
      var ok = host === 'github.com' || host === 'www.github.com' ||
        host === 'githubusercontent.com' || /\.githubusercontent\.com$/.test(host);
      return ok ? raw : '';
    } catch (e) { return ''; }
  }

  function showBanner(html) {
    if (!isTauri() || document.getElementById('fw-update-banner')) return;
    var bar = document.createElement('div');
    bar.id = 'fw-update-banner';
    bar.setAttribute('role', 'status');
    bar.style.cssText = BAR_CSS;
    bar.innerHTML = html;
    var close = document.createElement('button');
    close.textContent = '✕';
    close.setAttribute('aria-label', 'Update-Hinweis schließen');
    close.style.cssText =
      'background:transparent;border:1px solid #faf6ee;color:#faf6ee;' +
      'border-radius:6px;padding:2px 8px;cursor:pointer;';
    // Der Hinweis ist sticky und belegt damit Fluss-Hoehe: er schiebt die
    // ganze Oberflaeche nach unten. Ohne Nachricht an den Seiten-Stack
    // bleibt --stage-h auf dem alten Wert stehen und die Seite verliert die
    // eingeraumte Hoehe (gemessen: 464px reserviert, 281px tatsaechlich
    // vorhanden). Wir melden es statt es zu raten – weder Breite noch Hoehe
    // aendern sich hier, nur die Position drumherum.
    close.onclick = function () { bar.remove(); notifyChromeChanged(); };
    bar.appendChild(close);
    document.body.insertBefore(bar, document.body.firstChild);
    notifyChromeChanged();
  }

  /* Layout-Verschiebung ueber dem Dokument melden (siehe showBanner). */
  function notifyChromeChanged() {
    try { window.dispatchEvent(new CustomEvent('federwerk:chrome-height')); } catch (e) { /* alter Browser */ }
  }

  function bannerFor(release, latest, current) {
    var tag = escHtml(safeTag(release, latest));
    var apk = null, apkArm = null, apkUni = null;
    try {
      (release.assets || []).forEach(function (a) {
        if (!/\.apk$/i.test(a.name || '')) return;
        if (!safeDownloadUrl(a.browser_download_url)) return;
        if (!apk) apk = a;
        // Per-ABI-APKs seit --split-per-abi: Telefone laufen fast immer arm64.
        // "universal" bleibt zweite Wahl (alte Releases vor dem Split).
        if (/arm64/i.test(a.name)) apkArm = apkArm || a;
        else if (/universal/i.test(a.name)) apkUni = apkUni || a;
      });
      apk = apkArm || apkUni || apk;
    } catch (e) {}
    if (apk) {
      showBanner(
        '<span>⬆ Federwerk <b>' + tag + '</b> verfügbar (installiert: v' + current + ').</span>' +
        '<a href="' + escHtml(apk.browser_download_url) + '" rel="noopener noreferrer" style="color:#ffd98a;font-weight:bold">APK laden &amp; installieren</a>'
      );
      return;
    }
    if (isTauri()) {
      showBanner('<span>⬆ Federwerk <b>' + tag + '</b> verfügbar – siehe GitHub-Releases.</span>');
      return;
    }
    showBanner(
      '<span>⬆ Federwerk <b>' + tag + '</b> verfügbar (diese Seite: v' + current + ').</span>' +
      '<button id="fw-update-reload" style="background:#8b5a2b;border:none;color:#fff;border-radius:6px;padding:4px 12px;cursor:pointer">Neu laden</button>'
    );
    var btn = document.getElementById('fw-update-reload');
    if (btn) btn.onclick = function () {
      try {
        if ('serviceWorker' in navigator) {
          navigator.serviceWorker.getRegistrations().then(function (rs) {
            rs.forEach(function (r) { r.update(); });
            location.reload();
          }).catch(function () { location.reload(); });
        } else location.reload();
      } catch (e) { location.reload(); }
    };
  }

  /* ---------- Desktop: laden -> fragen -> speichern -> neu starten ---------- */

  function isDesktop() {
    return isTauri() && !isAndroid() && /Windows|Linux/i.test(navigator.userAgent || '');
  }

  /* Ablauf ohne DOM, damit er testbar bleibt. deps:
   * invoke(cmd), storage, now(), save() -> '' oder Hinderungsgrund,
   * ask(text, onRestart, onLater), busy(text), hide(). */
  function createDesktopUpdate(deps) {
    var running = false;

    function ask(version, problem) {
      deps.ask((problem ? problem + ' ' : '') + 'Federwerk v' + version + ' ist bereit.',
        function () { return restart(version); }, later);
    }

    function later() {
      if (running) return;
      try { deps.storage.setItem(LATER_KEY, String(deps.now() + DAY_MS)); } catch (e) {}
      deps.hide();
    }

    async function restart(version) {
      if (running) return;
      running = true;
      var problem = '';
      try {
        problem = await deps.save();
        if (!problem) {
          deps.busy('Federwerk v' + version + ' wird installiert …');
          // Windows beendet die App hier, Linux kommt zurueck.
          await deps.invoke('update_install');
          // Waehrend der Installation kann die Synchronisierung etwas geaendert haben.
          problem = await deps.save();
          if (!problem) {
            await deps.invoke('update_restart');
            return;
          }
        }
      } catch (e) {
        problem = 'Das Update hat nicht geklappt.';
      }
      running = false;
      ask(version, problem);
    }

    async function start() {
      try {
        var wait = parseInt(deps.storage.getItem(LATER_KEY) || '0', 10) - deps.now();
        // > DAY_MS: die Uhr wurde zurueckgestellt, dann nicht ewig warten.
        if (wait > 0 && wait <= DAY_MS) return null;
      } catch (e) {}
      try {
        var version = await deps.invoke('update_prepare');
        if (version) ask(version);
        return version || null;
      } catch (e) { return null; } // offline oder kein Release fuer dieses Paket
    }

    return { start: start };
  }

  /* '' = alles sicher gespeichert, sonst der Grund, warum kein Neustart geht.
   * Offene Fenster koennen Entwuerfe halten, die nur dort stehen (Texteditor,
   * Karteikarte, Nachricht, Office-Apps). Die schliesst der Nutzer selbst. */
  async function saveEverything() {
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    if (document.querySelector('dialog[open], .editor-overlay.active')) {
      return 'Bitte zuerst das offene Fenster speichern und schließen.';
    }
    var failed = 'Speichern fehlgeschlagen, deshalb kein Neustart.';
    try {
      if (state.openOfficeId && window.FederwerkOfficeWriter) window.FederwerkOfficeWriter.flushSave();
      persistNow();
      // Zweiter Versuch, falls die Synchronisierung dazwischen geschrieben hat.
      return await GrimoireStore.saveVerified(state) || await GrimoireStore.saveVerified(state) ? '' : failed;
    } catch (e) { return failed; }
  }

  function desktopBanner(text, buttons) {
    var old = document.getElementById('fw-update-banner');
    if (old) old.remove();
    document.body.inert = !!text && !buttons.length; // waehrend der Installation nichts Neues eingeben
    if (text) {
      var bar = document.createElement('div');
      bar.id = 'fw-update-banner';
      bar.setAttribute('role', 'status');
      bar.style.cssText = BAR_CSS;
      var span = document.createElement('span');
      span.textContent = text;
      bar.appendChild(span);
      buttons.forEach(function (b) {
        var button = document.createElement('button');
        button.type = 'button';
        button.textContent = b[0];
        button.style.cssText = 'background:' + b[2] + ';border:1px solid #faf6ee;color:#fff;border-radius:6px;padding:4px 12px;cursor:pointer';
        button.onclick = b[1];
        bar.appendChild(button);
      });
      document.body.insertBefore(bar, document.body.firstChild);
    }
    notifyChromeChanged();
  }

  var desktopUpdate = null;
  function checkDesktop() {
    if (!desktopUpdate) desktopUpdate = createDesktopUpdate({
      invoke: function (cmd) { return window.__TAURI_INTERNALS__.invoke(cmd); },
      storage: localStorage,
      now: Date.now,
      save: saveEverything,
      ask: function (text, onRestart, onLater) {
        desktopBanner(text, [['Jetzt neu starten', onRestart, '#8b5a2b'], ['Später', onLater, 'transparent']]);
      },
      busy: function (text) { desktopBanner(text, []); },
      hide: function () { desktopBanner('', []); }
    });
    return desktopUpdate.start();
  }

  function check(force) {
    if (!isTauri() || !navigator.onLine) return Promise.resolve(null);
    if (isDesktop()) return checkDesktop();
    try {
      var last = parseInt(localStorage.getItem(CHECK_KEY) || '0', 10);
      if (!force && Date.now() - last < DAY_MS) return Promise.resolve(null);
    } catch (e) {}
    return fetch(API_URL, { headers: { Accept: 'application/vnd.github+json' } })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (rel) {
        try { localStorage.setItem(CHECK_KEY, String(Date.now())); } catch (e) {}
        var latest = String(rel.tag_name || rel.name || '').replace(/^v/, '');
        if (!/^\d+\.\d+\.\d+/.test(latest)) return null;
        var cur = currentVersion();
        if (cmpVersions(cur, latest) >= 0) return null;
        try {
          var seen = localStorage.getItem(SEEN_KEY);
          if (!force && seen === rel.tag_name) return null;
        } catch (e) {}
        bannerFor(rel, latest, cur);
        return rel;
      })
      .catch(function () { return null; });
  }

  window.FederwerkUpdate = {
    check: function () { return check(true); },
    checkAuto: function () { return check(false); },
    _internals: { createDesktopUpdate: createDesktopUpdate, saveEverything: saveEverything }
  };

  /* Service-Worker-Update: Der GitHub-Check laeuft hoechstens 1x/24h – ein
   * frisch installierter Service Worker ist das verlaesslichere Signal.
   * Sobald die neue Version die Seite kontrolliert (skipWaiting +
   * clients.claim in sw.js), gibt es einen sichtbaren Hinweis mit Reload.
   * Ohne das bleibt eine iPad-PWA tagelang auf der alten App-Shell. */
  if ('serviceWorker' in navigator) {
    var hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (!hadController) return; // erster Install: nichts zu aktualisieren
      showBanner(
        '<span>Neue Federwerk-Version geladen.</span>' +
        '<button id="fw-sw-reload" style="background:#8b5a2b;border:none;color:#fff;border-radius:6px;padding:4px 12px;cursor:pointer">Neu laden</button>'
      );
      var btn = document.getElementById('fw-sw-reload');
      if (btn) btn.onclick = function () { location.reload(); };
    });
    // Beim Zurueckkommen in den Vordergrund (PWA-Resume) nach einem Update
    // fragen – sonst passiert das nie, weil die Seite nie neu laedt.
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState !== 'visible') return;
      navigator.serviceWorker.getRegistration()
        .then(function (r) { if (r) r.update(); })
        .catch(function () {});
    });
  }

  // Verzögerter Autocheck, damit der App-Start nicht blockiert.
  if (document.readyState === 'complete' || document.readyState === 'interactive') {
    setTimeout(function () { check(false); }, 6000);
  } else {
    document.addEventListener('DOMContentLoaded', function () {
      setTimeout(function () { check(false); }, 6000);
    });
  }
})();
