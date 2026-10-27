/* Federwerk – Karteikarten aus Bildern erzeugen (ChatGPT-Plan).
 *
 * Dieser Teil ist nur die Browser-Hälfte und kennt bewusst kein Geheimnis:
 * Tokens bleiben im lokalen Host (chatgpt-host.js), der einziges Zitat ist.
 * Gesprochen wird ausschließlich mit 127.0.0.1 – Browser behandeln
 * http://127.0.0.1 als sichere Herkunft, ein Aufruf aus der HTTPS-App ist also
 * erlaubt und braucht keine CORS-Ausnahme in der App.
 *
 * Warum ein eigener Prozess nötig ist: Der OAuth-Flow verlangt einen Redirect
 * auf http://127.0.0.1:<port>/auth/callback. Eine Web-Seite kann keinen Port
 * belegen – das ist der einzige Grund für den Host.
 *
 * Ablauf im Deck:
 *   1. Status abfragen (läuft der Host? angemeldet? Plan freigegeben?)
 *   2. „Mit ChatGPT verbinden" -> Browser-Tab mit der Autorisierungsseite,
 *     /pollen bis der Host verbunden ist
 *   3. Bild wählen (wird clientseitig verkleinert) -> Host -> Vorschau
 *   4. Karten prüfen, abwählen, übernehmen
 *
 * Alles other als der reine Textzugriff ist tolerant: Fehler landen als
 * Meldung im Panel, nie als Ausnahme im Overlay.
 */
(function () {
  'use strict';

  var HOST = 'http://127.0.0.1:1455';
  var POLL_MS = 1500;
  var POLL_MAX = 180;      // ~4,5 min – danach aufhören
  // Obergrenze für das hochgeladene Bild (Host prüft dieselbe Grenze).
  var MAX_BYTES = 4 * 1024 * 1024;
  var MAX_EDGE = 1800;     // längste Kante nach dem Verkleinern

  var status = { state: 'unknown', detail: '', connected: false, sharing: false, email: '', model: '' };
  var busy = false;
  var error = '';
  var pollTimer = null;
  var picked = null;       // { name, dataUrl, bytes }
  var preview = [];        // [{ front, back, keep: true }]

  function FC() {
    try { return (typeof window !== 'undefined' && window.FederwerkFlashcards) ? window.FederwerkFlashcards : null; }
    catch (e) { return null; }
  }
  function $(id) {
    try { return document.getElementById(id); } catch (e) { return null; }
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  // Re-Render des Panels anstoßen (die Deck-Ansicht besitzt den Zustand).
  function redraw() {
    try { if (typeof renderFlashAI === 'function') renderFlashAI(); } catch (e) { /* ignore */ }
  }

  /* ---------- Host ansprechen ---------- */

  function request(path, opts) {
    var o = opts || {};
    var init = {
      method: o.method || 'GET',
      headers: { 'content-type': 'application/json' },
    };
    if (o.body != null) init.body = JSON.stringify(o.body);
    // Kurzes Zeitfenster: der Host ist lokal, langes Warten hilft nur bei
    // Netzproblemen und lässt die UI hängen.
    var ctl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    if (ctl) init.signal = ctl.signal;
    var timer = setTimeout(function () { if (ctl) ctl.abort(); }, o.timeoutMs || (o.body ? 120000 : 8000));
    return fetch(HOST + path, init).then(function (res) {
      clearTimeout(timer);
      return res.text().then(function (t) {
        var j = null;
        try { j = t ? JSON.parse(t) : null; } catch (e) { j = null; }
        return { status: res.status, body: j, text: t };
      });
    }).catch(function (err) {
      clearTimeout(timer);
      var e = new Error(err && err.name === 'AbortError' ? 'Zeitüberschreitung' : 'Host nicht erreichbar');
      e.offline = true;
      throw e;
    });
  }

  /* Status neu einlesen. Setzt `status` und meldet sich beim Aufrufer. */
  function refresh() {
    return request('/federwerk/status').then(function (r) {
      var b = r.body || {};
      status = {
        state: b.ready ? 'ready' : (b.connected ? 'identified' : 'signedout'),
        detail: '',
        connected: !!b.connected,
        sharing: !!b.sharing,
        email: b.email || '',
        model: b.model || '',
      };
      if (b.connected && !b.sharing) {
        status.detail = 'angemeldet, aber ChatGPT-Plan nicht freigegeben';
      }
      return status;
    }).catch(function () {
      status = { state: 'offline', detail: 'Host läuft nicht', connected: false, sharing: false, email: '', model: '' };
      return status;
    });
  }

  function stopPolling() {
    if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
  }

  /* Anmeldung starten: Autorisierungsseite im Tab öffnen und pollen. */
  function signIn() {
    error = '';
    busy = true;
    redraw();
    return request('/federwerk/signin', { method: 'POST' }).then(function (r) {
      if (r.status !== 200 || !r.body || !r.body.authorizeUrl) {
        throw new Error((r.body && r.body.error) || 'Anmeldung konnte nicht gestartet werden');
      }
      // Neuer Tab/Window – der Redirect landet beim Host, nicht hier.
      var w = null;
      try { w = window.open(r.body.authorizeUrl, '_blank', 'noopener'); } catch (e) { /* Popup blockiert */ }
      if (!w) error = 'Popup blockiert – bitte die Adresse unten im neuen Tab öffnen.';
      busy = false;
      redraw();
      var n = 0;
      stopPolling();
      (function poll() {
        n++;
        if (n > POLL_MAX) { stopPolling(); error = 'Anmeldung nicht abgeschlossen.'; redraw(); return; }
        refresh().then(function (s) {
          if (s.connected) {
            stopPolling();
            busy = false;
            error = '';
            redraw();
            return;
          }
          redraw();
          pollTimer = setTimeout(poll, POLL_MS);
        });
      })();
      return { opened: !!w, url: r.body.authorizeUrl };
    }).catch(function (err) {
      busy = false;
      error = err.offline
        ? 'Kein Host. Starte ihn mit: node chatgpt-host.js'
        : (err.message || 'Anmeldung fehlgeschlagen');
      redraw();
      throw err;
    });
  }

  function signOut() {
    error = '';
    busy = true;
    redraw();
    return request('/federwerk/signout', { method: 'POST' }).then(function () {
      busy = false;
      status = { state: 'signedout', detail: '', connected: false, sharing: false, email: '', model: '' };
      redraw();
    }).catch(function (err) {
      busy = false;
      error = err.message;
      redraw();
    });
  }

  /* ---------- Bild einlesen und verkleinern ---------- */

  /* Fotos von Handyfotos sind oft 4–12 MB. Für Texterkennung reichen deutlich
   * kleinere Bilder; verkleinern spart Tokens, Bandbreite und Wartezeit. */
  function shrink(dataUrl) {
    return new Promise(function (resolve) {
      var img = new Image();
      img.onload = function () {
        try {
          var w = img.naturalWidth || img.width;
          var h = img.naturalHeight || img.height;
          if (!w || !h) return resolve(dataUrl);
          var f = Math.min(1, MAX_EDGE / Math.max(w, h));
          // Schon klein, aber als JPEG/PNG verdaechtig? Unverändert senden.
          if (f >= 1 && dataUrl.length < MAX_BYTES * 1.3) return resolve(dataUrl);
          var cw = Math.max(1, Math.round(w * f));
          var ch = Math.max(1, Math.round(h * f));
          var c = document.createElement('canvas');
          c.width = cw; c.height = ch;
          var ctx = c.getContext('2d');
          ctx.drawImage(img, 0, 0, cw, ch);
          var out = c.toDataURL('image/jpeg', 0.9);
          resolve(out.length < dataUrl.length ? out : dataUrl);
        } catch (e) { resolve(dataUrl); }
      };
      img.onerror = function () { resolve(dataUrl); };
      img.src = dataUrl;
    });
  }

  function readFile(file) {
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () { resolve(String(r.result || '')); };
      r.onerror = function () { reject(new Error('Datei konnte nicht gelesen werden')); };
      r.readAsDataURL(file);
    });
  }

  function pickImage() {
    var inp = $('flashAiFile');
    if (inp) inp.click();
  }

  function imagePicked(ev) {
    var files = ev && ev.target && ev.target.files;
    if (!files || !files.length) return;
    var file = files[0];
    ev.target.value = '';
    error = '';
    if (file.size > 24 * 1024 * 1024) {
      error = 'Bild ist sehr groß (' + Math.round(file.size / 1024 / 1024) + ' MB). Bitte verkleinern.';
      redraw();
      return;
    }
    busy = true;
    redraw();
    readFile(file)
      .then(shrink)
      .then(function (dataUrl) {
        var approx = Math.round((dataUrl.length - (dataUrl.indexOf(',') + 1)) * 0.75);
        if (approx > MAX_BYTES) throw new Error('Bild ist trotz Verkleinern zu groß für den Import.');
        picked = { name: file.name || 'bild', dataUrl: dataUrl, bytes: approx };
        busy = false;
        redraw();
      })
      .catch(function (err) {
        busy = false;
        error = err.message || 'Bild konnte nicht geladen werden';
        redraw();
      });
  }

  /* ---------- Karten erzeugen ---------- */

  function generate() {
    error = '';
    if (!picked) { error = 'Bitte zuerst ein Bild wählen.'; redraw(); return Promise.resolve(); }
    if (!status.sharing) {
      error = 'Ohne freigegebenen ChatGPT-Plan geht der Import nicht.';
      redraw();
      return Promise.resolve();
    }
    busy = true;
    redraw();
    return request('/federwerk/cards', {
      method: 'POST',
      body: { image: picked.dataUrl, maxCards: 20 },
    }).then(function (r) {
      busy = false;
      var b = r.body || {};
      if (!b || b.ok === false || !Array.isArray(b.cards) || !b.cards.length) {
        error = (b && (b.error || b.hint)) || 'Keine Karten erhalten';
        redraw();
        return;
      }
      // Vorhandene Vorschau nicht wegwerfen – der Nutzer sammelt gern erst.
      preview = preview.concat(b.cards.map(function (c) {
        return { front: String(c.front || ''), back: String(c.back || ''), keep: true };
      }));
      picked = null;
      error = '';
      redraw();
    }).catch(function (err) {
      busy = false;
      error = err.offline ? 'Kein Host. Starte ihn mit: node chatgpt-host.js' : (err.message || 'Fehler');
      redraw();
    });
  }

  function toggle(i) {
    var c = preview[i];
    if (c) c.keep = !c.keep;
    redraw();
  }
  function removeOne(i) {
    preview.splice(i, 1);
    redraw();
  }
  /* Bearbeiten ruft bewusst KEIN redraw(): der Re-Render würde mitten im
   * Tippen den Fokus aus dem Feld nehmen. Geht ein Inhalt verloren, fällt die
   * Karte beim nächsten Re-Render (Toggle/Import) automatisch weg. */
  function editSide(i, side, value) {
    var c = preview[i];
    if (!c) return;
    c[side] = String(value == null ? '' : value);
    if (!c.front.trim() || !c.back.trim()) c.keep = false;
  }
  function clearPreview() {
    preview = [];
    error = '';
    redraw();
  }

  /* ---------- Karten ins Deck übernehmen ---------- */

  function importSelected() {
    var FCa = FC();
    if (!FCa) { error = 'Kartenmodul fehlt.'; redraw(); return 0; }
    var deck = null;
    try { deck = (window.FlashUI && typeof window.FlashUI.getDeck === 'function') ? window.FlashUI.getDeck() : null; }
    catch (e) { deck = null; }
    if (!deck) { error = 'Deck nicht gefunden.'; redraw(); return 0; }

    var take = preview.filter(function (c) {
      return c.keep && String(c.front || '').trim() && String(c.back || '').trim();
    });
    if (!take.length) { error = 'Keine Karte ausgewählt.'; redraw(); return 0; }

    // newest first – wie beim manuellen Anlegen
    for (var i = take.length - 1; i >= 0; i--) {
      var nc = FCa.newCard(take[i].front.trim(), take[i].back.trim());
      deck.cards.unshift(nc);
    }
    if (FCa.ensureDeck) FCa.ensureDeck(deck);
    deck.updatedAt = Date.now();
    preview = [];
    error = '';
    try {
      if (typeof persistSoon === 'function') persistSoon();
      if (typeof renderLibrary === 'function') renderLibrary();
    } catch (e) { /* ignore */ }
    redraw();
    return take.length;
  }

  /* ---------- Darstellung ---------- */

  function panelHtml() {
    var h = '<div class="flash-ai box">';
    h += '<div class="section-title">Karten aus einem Bild erstellen <span class="flash-ai-tag">ChatGPT</span></div>';

    if (status.state === 'offline') {
      h += '<p class="flash-ai-msg warn">Der lokale Host läuft nicht. Im Projektordner starten:'
        + ' <code>node chatgpt-host.js</code><br>Er hält die Anmeldung – Tokens bleiben auf diesem Rechner.</p>';
      h += '<button type="button" class="mini-button" onclick="aiProbe()">↻ Erneut prüfen</button>';
    } else if (status.state === 'signedout') {
      h += '<p class="flash-ai-msg">Mit deinem ChatGPT-Konto anmelden – ohne API-Key, über deinen Plan.</p>'
        + '<div style="display:flex;gap:8px;flex-wrap:wrap">'
        + '<button type="button" onclick="aiSignIn()">🔗 Mit ChatGPT verbinden</button>'
        + '<button type="button" class="mini-button" onclick="aiProbe()">↻ Status</button>'
        + '</div>';
    } else if (status.state === 'identified') {
      h += '<p class="flash-ai-msg warn">Angemeldet als <b>' + esc(status.email || 'ChatGPT') + '</b>,'
        + ' aber die Nutzung des ChatGPT-Plans wurde nicht freigegeben. Ohne sie gibt es keine KI-Karten.</p>'
        + '<div style="display:flex;gap:8px;flex-wrap:wrap">'
        + '<button type="button" onclick="aiSignIn()">🔁 Freigabe erteilen</button>'
        + '<button type="button" class="mini-button" onclick="aiSignOut()">Abmelden</button>'
        + '</div>';
    } else {
      h += '<p class="flash-ai-msg ok">Verbunden' + (status.email ? ' als <b>' + esc(status.email) + '</b>' : '')
        + ' · ChatGPT-Plan freigegeben'
        + (status.model ? ' · Modell <code>' + esc(status.model) + '</code>' : '') + '</p>';
    }

    // Bild + Erzeugen
    if (status.state === 'ready') {
      h += '<div class="flash-ai-row">'
        + '<input type="file" id="flashAiFile" accept="image/*" onchange="aiImagePicked(event)" hidden>'
        + '<button type="button" onclick="aiPickImage()">🖼 Bild wählen</button>';
      if (picked) {
        h += '<span class="flash-ai-file">' + esc(picked.name) + ' · ' + Math.round(picked.bytes / 1024) + ' KB</span>'
          + '<button type="button" class="flash-ai-go" onclick="aiGenerate()"' + (busy ? ' disabled' : '') + '>'
          + (busy ? '⏳ läuft …' : '✨ Karten erzeugen') + '</button>';
      }
      h += '</div>';
    }

    if (busy && status.state === 'ready' && !picked) h += '<p class="flash-ai-msg">wird verarbeitet …</p>';
    if (error) h += '<p class="flash-ai-msg bad">' + esc(error) + '</p>';

    // Vorschau
    if (preview.length) {
      var on = preview.filter(function (c) { return c.keep; }).length;
      h += '<div class="flash-ai-preview">'
        + '<div class="flash-listhead"><div class="section-title" style="margin:0">Vorschau '
        + preview.length + ' Karten · ' + on + ' übernommen</div>'
        + '<div class="flash-listcontrols">'
        + '<button type="button" class="mini-button" onclick="aiSelectAll()">Alle / keine</button>'
        + '<button type="button" class="mini-button" onclick="aiClearPreview()">Verwerfen</button>'
        + '</div></div>';
      for (var i = 0; i < preview.length; i++) {
        var c = preview[i];
        h += '<div class="flash-ai-card' + (c.keep ? '' : ' off') + '">'
          + '<input type="checkbox" ' + (c.keep ? 'checked ' : '') + 'onclick="aiToggle(' + i + ')" aria-label="Karte übernehmen">'
          + '<div class="flash-ai-fields">'
          + '<input type="text" value="' + esc(c.front) + '" oninput="aiEdit(' + i + ',\'front\',this.value)" placeholder="Vorderseite" aria-label="Vorderseite">'
          + '<input type="text" value="' + esc(c.back) + '" oninput="aiEdit(' + i + ',\'back\',this.value)" placeholder="Rückseite" aria-label="Rückseite">'
          + '</div>'
          + '<button type="button" class="mini-button" onclick="aiRemove(' + i + ')" aria-label="Karte verwerfen">✕</button>'
          + '</div>';
      }
      h += '<button type="button" onclick="aiImport()">➕ ' + on + ' Karten ins Deck übernehmen</button>'
        + '</div>';
    }

    h += '</div>';
    return h;
  }

  function selectAll() {
    var all = preview.every(function (c) { return c.keep; });
    preview.forEach(function (c) { c.keep = !all; });
    redraw();
  }

  function probe() {
    busy = true;
    redraw();
    return refresh().then(function (s) { busy = false; redraw(); return s; });
  }

  var api = {
    HOST: HOST,
    MAX_BYTES: MAX_BYTES,
    refresh: refresh,
    probe: probe,
    signIn: signIn,
    signOut: signOut,
    pickImage: pickImage,
    imagePicked: imagePicked,
    generate: generate,
    toggle: toggle,
    removeOne: removeOne,
    editSide: editSide,
    selectAll: selectAll,
    clearPreview: clearPreview,
    importSelected: importSelected,
    panelHtml: panelHtml,
    shrink: shrink,
    status: function () { return status; },
    preview: function () { return preview; },
    picked: function () { return picked; },
  };

  if (typeof window !== 'undefined') {
    window.FederwerkFlashAI = api;
    window.aiProbe = probe;
    window.aiSignIn = signIn;
    window.aiSignOut = signOut;
    window.aiPickImage = pickImage;
    window.aiImagePicked = imagePicked;
    window.aiGenerate = generate;
    window.aiToggle = toggle;
    window.aiRemove = removeOne;
    window.aiEdit = editSide;
    window.aiSelectAll = selectAll;
    window.aiClearPreview = clearPreview;
    window.aiImport = importSelected;
  }
})();