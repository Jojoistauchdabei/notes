/* PostHog: freiwillige Nutzungsstatistik.
 *
 * Vor der Zustimmung wird nichts geladen, gespeichert oder gesendet. `window.posthog`
 * gibt es erst danach; Aufrufe wie `globalThis.posthog?.capture(...)` in den anderen
 * Modulen laufen bis dahin ins Leere.
 *
 * Ereignisse duerfen nie Inhalte, Titel, Namen, Adressen oder Freigabecodes tragen.
 * Autocapture und Sitzungsaufzeichnung bleiben aus, weil beide Notizen mitlesen.
 * Zuordnung nur ueber die Konto-ID. Gastseiten binden dieses Skript nicht ein. */
(function () {
  'use strict';

  const KEY = 'phc_siKLFSZWXQroq8nbUp9n24FXdg8pzeAGsAUNqKdTHdYH'; // oeffentlicher Projektschluessel, kein Geheimnis
  const HOST = 'https://eu.i.posthog.com';
  const CHOICE = 'fw-analytics';

  /* ---- Bereinigung (rein, in Node getestet) ---- */

  // Adressen ohne Query und Fragment: dort stehen Freigabe- und Anmeldecodes.
  const cleanText = text => text.replace(/(\bhttps?:\/\/[^\s"'?#]+)[?#][^\s"']*/g, '$1');
  function clean(value) {
    if (typeof value === 'string') return cleanText(value);
    if (Array.isArray(value)) return value.map(clean);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clean(item)]));
    }
    return value;
  }
  // Fehlertexte zitieren oft Daten ("Unexpected token in "Liebe Oma..."): ab dem ersten Zitat kappen.
  const cleanMessage = text => cleanText(String(text || '')).split(/["'`“”„‚‘’«»:]/)[0].trim().slice(0, 120);
  // Diese Felder verraten Dokumenttitel oder Codes.
  const DROP = /title|referrer|(^|_)(search|hash)$|^\$el_|^\$elements/i;

  function sanitize(event) {
    if (!event) return event;
    for (const part of ['properties', '$set', '$set_once']) {
      if (!event[part]) continue;
      event[part] = clean(event[part]);
      for (const name of Object.keys(event[part])) if (DROP.test(name)) delete event[part][name];
    }
    const errors = event.properties?.$exception_list;
    if (Array.isArray(errors)) for (const e of errors) e.value = cleanMessage(e.value);
    for (const name of ['$exception_message', '$exception_values']) if (event.properties) delete event.properties[name];
    return event;
  }

  if (typeof module !== 'undefined' && module.exports) { module.exports = { sanitize }; return; }

  /* ---- Zustimmung ---- */

  const scope = window.FederwerkScope;
  let loading = false, client = null;
  const choice = () => { try { return localStorage.getItem(CHOICE); } catch { return 'no'; } };

  function identify() {
    // Jede An- und Abmeldung laedt die Seite neu, deshalb genuegt diese eine Stelle.
    const known = client.get_property('$user_id');
    if (known && known !== scope?.id) client.reset();
    if (scope?.id) client.identify(scope.id);
  }

  function start() {
    if (client) { client.opt_in_capturing({ captureEventName: false }); window.posthog = client; identify(); return; }
    if (loading) return;
    loading = true;
    const script = document.createElement('script');
    script.src = 'js/vendor/posthog.js';
    script.onerror = () => { loading = false; };
    script.onload = () => {
      client = window.posthog;
      client.init(KEY, {
        api_host: HOST, ui_host: 'https://eu.posthog.com', defaults: '2026-08-30',
        persistence: 'localStorage', person_profiles: 'identified_only',
        autocapture: false, capture_pageview: false, capture_pageleave: false,
        capture_heatmaps: false, capture_dead_clicks: false, rageclick: false,
        disable_session_recording: true, disable_surveys: true,
        // Sonst liesse sich beides in PostHog aus der Ferne wieder einschalten.
        advanced_disable_flags: true, disable_external_dependency_loading: true,
        capture_exceptions: { capture_unhandled_errors: true, capture_unhandled_rejections: true, capture_console_errors: false },
        capture_performance: { web_vitals: true, network_timing: false },
        before_send: sanitize,
      });
      if (choice() !== 'yes') { stop(); return; }
      // Kein Ort aus der IP-Adresse ableiten; vor dem ersten Ereignis setzen.
      client.register({ $geoip_disable: true, app_version: document.getElementById('settingsBuild')?.textContent?.slice(0, 40) || 'dev', platform: scope?.native ? 'desktop' : 'web' });
      identify();
      client.capture('$pageview');
    };
    document.head.appendChild(script);
  }

  function stop() {
    if (!client) return;
    client.reset();
    client.opt_out_capturing();
    window.posthog = undefined;
    // Die Widerspruchsmarke braucht es nicht: ohne Zustimmung wird PostHog nie geladen.
    try {
      for (const key of Object.keys(localStorage)) if (key.startsWith('ph_') || key.startsWith('__ph_opt')) localStorage.removeItem(key);
      for (const key of Object.keys(sessionStorage)) if (key.startsWith('ph_')) sessionStorage.removeItem(key);
    } catch { /* Speicher gesperrt */ }
  }

  function set(allowed) {
    try { localStorage.setItem(CHOICE, allowed ? 'yes' : 'no'); } catch { return; }
    document.getElementById('analyticsAsk')?.remove();
    sync();
    if (allowed) start(); else stop();
  }
  function sync() {
    const box = document.getElementById('analyticsChoice');
    if (box) box.checked = choice() === 'yes';
    const required = document.getElementById('consentRequired');
    if (required) required.checked = choice() === 'yes';
  }

  /* Einmalige Frage, nur in der App und nur angemeldet. Ablehnen ist so leicht wie Zustimmen. */
  function ask() {
    if (choice() || !scope?.id || !document.getElementById('analyticsChoice')) return;
    const card = document.createElement('section');
    card.id = 'analyticsAsk';
    card.className = 'analytics-ask';
    card.setAttribute('aria-label', 'Nutzungsstatistik');
    const text = document.createElement('p');
    text.append('Darf Federwerk Nutzungsstatistiken und Fehlerberichte an PostHog (EU) senden? Notizen, Titel und Namen sind nie dabei. ');
    const more = document.createElement('a');
    more.href = 'datenschutz.html#statistik';
    more.textContent = 'Mehr dazu';
    text.append(more);
    card.append(text);
    for (const [label, allowed] of [['Ablehnen', false], ['Erlauben', true]]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'mini-button';
      button.textContent = label;
      button.addEventListener('click', () => set(allowed));
      card.append(button);
    }
    document.body.append(card);
  }

  /* Nur ein neues Konto braucht die Zustimmung, Anmelden geht ohne. Der Server legt ueber
   * die normale Anmeldung kein Konto an und schickt dann mit #konto-fehlt hierher. */
  function requireConsent() {
    const required = document.getElementById('consentRequired'), hint = document.getElementById('consentHint');
    if (!required) return;
    const say = text => { hint.textContent = text; hint.hidden = !text; };
    required.addEventListener('change', () => { say(''); set(required.checked); });
    document.getElementById('workosSignup')?.addEventListener('click', e => {
      if (required.checked) return;
      e.preventDefault();
      say('Bitte stimme zuerst zu. Ohne Zustimmung ist kein neues Konto möglich.');
      required.focus();
    });
    if (location.hash === '#konto-fehlt') {
      history.replaceState(null, '', location.pathname + location.search);
      say('Zu dieser Anmeldung gibt es noch kein Konto. Stimme zu und wähle „Konto erstellen“.');
      addEventListener('load', () => window.FederwerkFilesUI?.openSettings());
    }
  }

  window.FederwerkAnalytics = { set };
  requireConsent();
  addEventListener('storage', e => { if (e.key === CHOICE) { sync(); if (choice() === 'yes') start(); else stop(); } });
  sync();
  if (choice() === 'yes') start(); else ask();
})();
