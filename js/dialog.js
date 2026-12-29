/* Federwerk – eigene Dialoge (Bestätigen/Eingabe) statt nativer Blockier-Dialoge.
 *
 * Warum: `confirm()`/`prompt()` sind synchron blockierend, auf Mobilgeräten
 * und in der PWA unzuverlässig gestylt und lassen sich nicht automatisiert
 * testen. Dieses Modul zeigt stattdessen ein gestyltes Overlay (gleiche
 * Optik wie Texteditor/Graph) und löst per Promise auf:
 * - confirm(message, opts) -> Promise<boolean> (true = OK, false = Abbruch)
 * - prompt(message, def, opts)  -> Promise<string|null> (null = Abbruch)
 * Tastatur: Enter = OK, Escape = Abbruch. Gleichzeitige Aufrufe werden in
 * einer FIFO-Queue nacheinander gezeigt (kein Überlappen).
 *
 * - Kein Build, plain <script> (global `FederwerkDialog`) + Node-export.
 * - DOM wird erst beim Aufruf angefasst (lazy); ohne DOM rejecten die
 *   Aufrufe mit Fehler statt zu crashen (testbar in tests/dialog.test.js
 *   mit gefälschtem document).
 */
(function () {
  'use strict';

  var queue = [];
  var current = null;

  function getDoc() {
    if (typeof document !== 'undefined' && document) return document;
    throw new Error('FederwerkDialog: kein DOM verfügbar');
  }

  function mk(doc, tag, cls, text) {
    var el = doc.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  }

  // Baut das Overlay einmalig (wird wiederverwendet). Gibt Referenzen zurück.
  function ensureOverlay(doc) {
    var ov = doc.getElementById('fwDlgOverlay');
    if (ov && ov._fwDlg) return ov._fwDlg;
    ov = doc.createElement('div');
    ov.id = 'fwDlgOverlay';
    ov.className = 'editor-overlay fw-dlg-overlay';
    var modal = mk(doc, 'div', 'editor-modal fw-dlg-modal');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    var head = mk(doc, 'div', 'editor-header');
    var title = mk(doc, 'div', 'editor-header-title');
    title.id = 'fwDlgTitle';
    head.appendChild(title);
    var body = mk(doc, 'div', 'fw-dlg-body');
    var msg = doc.createElement('p');
    msg.id = 'fwDlgMsg';
    msg.className = 'fw-dlg-msg';
    var input = doc.createElement('input');
    input.id = 'fwDlgInput';
    input.type = 'text';
    input.className = 'fw-dlg-input';
    input.style.display = 'none';
    body.appendChild(msg);
    body.appendChild(input);
    var foot = mk(doc, 'div', 'editor-footer fw-dlg-foot');
    var cancel = mk(doc, 'button', 'inactive', 'Abbrechen');
    cancel.type = 'button';
    cancel.id = 'fwDlgCancel';
    var ok = mk(doc, 'button', '', 'OK');
    ok.type = 'button';
    ok.id = 'fwDlgOk';
    foot.appendChild(cancel);
    foot.appendChild(ok);
    modal.appendChild(head);
    modal.appendChild(body);
    modal.appendChild(foot);
    ov.appendChild(modal);
    // Klick auf die Abdunklung = Abbrechen (wie Editor-/Graph-Overlay).
    ov.addEventListener('click', function (e) {
      if (e && e.target === ov) cancelTop();
    });
    doc.body.appendChild(ov);
    var refs = { ov: ov, title: title, msg: msg, input: input, cancel: cancel, ok: ok };
    ov._fwDlg = refs;
    cancel.addEventListener('click', function () { cancelTop(); });
    ok.addEventListener('click', function () { okTop(); });
    return refs;
  }

  function onKey(e) {
    if (!current) return;
    try {
      if (e.key === 'Escape') { e.preventDefault(); cancelTop(); }
      else if (e.key === 'Enter') {
        // In der Eingabe bestätigt Enter immer; sonst nur, wenn der Fokus
        // nicht auf Abbrechen liegt (Barrierearmut: kein Doppel-Feuer).
        if (current.mode !== 'prompt' && e.target === current.refs.cancel) return;
        e.preventDefault();
        okTop();
      }
    } catch (err) { /* ignore */ }
  }

  function showCurrent(doc) {
    var refs = ensureOverlay(doc);
    current.refs = refs;
    // Ein modales <dialog> liegt im Top-Layer über jedem z-index und macht den
    // Rest der Seite inert: Das Overlay muss dann im Dialog selbst liegen.
    var open = doc.querySelectorAll('dialog[open]');
    var host = open[open.length - 1] || doc.body;
    if (refs.ov.parentNode !== host) host.appendChild(refs.ov);
    if (host !== doc.body) {
      current.host = host;
      host.addEventListener('close', cancelTop);
    }
    refs.title.textContent = current.title;
    refs.msg.textContent = current.message;
    refs.cancel.textContent = current.cancelLabel;
    refs.ok.textContent = current.okLabel;
    refs.ok.className = current.danger ? 'fw-dlg-danger' : '';
    if (current.mode === 'prompt') {
      refs.input.style.display = '';
      refs.input.value = current.def;
      refs.input.placeholder = current.placeholder || '';
      refs.input.maxLength = current.maxLength > 0 ? current.maxLength : 524288;
      try { refs.input.focus(); refs.input.select(); } catch (err) { /* ignore */ }
    } else {
      refs.input.style.display = 'none';
      try { refs.ok.focus(); } catch (err) { /* ignore */ }
    }
    refs.ov.classList.add('active');
    try { doc.addEventListener('keydown', onKey); } catch (err) { /* ignore */ }
  }

  function closeCurrent(doc, result) {
    var job = current;
    current = null;
    if (job.host) job.host.removeEventListener('close', cancelTop);
    job.refs.ov.classList.remove('active');
    doc.removeEventListener('keydown', onKey);
    job.resolve(result);
    var next = queue.shift();
    if (next) {
      current = next;
      try { showCurrent(doc); }
      catch (err) {
        // DOM ging verloren (z. B. Navigation): Queue ehrlich ablehnen.
        current = null;
        try { next.reject(err); } catch (e2) { /* ignore */ }
        queue.forEach(function (j) { try { j.reject(err); } catch (e3) { /* ignore */ } });
        queue = [];
      }
    }
  }

  function cancelTop() {
    if (current) closeCurrent(document, current.mode === 'prompt' ? null : false);
  }

  function okTop() {
    if (current) closeCurrent(document, current.mode === 'prompt' ? current.refs.input.value : true);
  }

  function enqueue(mode, message, a, b) {
    var doc;
    try { doc = getDoc(); }
    catch (err) { return Promise.reject(err); }
    var opts = (mode === 'prompt' && b && typeof b === 'object') ? b
      : (mode === 'confirm' && a && typeof a === 'object') ? a : {};
    var job = {
      mode: mode,
      message: String(message == null ? '' : message),
      title: String(opts.title || (mode === 'prompt' ? 'Eingabe' : 'Bitte bestätigen')),
      okLabel: String(opts.okLabel || (mode === 'prompt' ? 'Übernehmen'
        : (opts.danger ? 'Löschen' : 'OK'))),
      cancelLabel: String(opts.cancelLabel || 'Abbrechen'),
      danger: !!opts.danger,
      def: mode === 'prompt' ? String(a == null ? '' : a) : '',
      placeholder: String(opts.placeholder || ''),
      maxLength: Math.max(0, Math.floor(Number(opts.maxLength) || 0)),
      refs: null,
      resolve: null,
      reject: null,
    };
    var p = new Promise(function (res, rej) { job.resolve = res; job.reject = rej; });
    // Synchronen Throw-Schutz: resolve nie werfen lassen (Promise fängt).
    if (current) {
      queue.push(job);
    } else {
      current = job;
      try { showCurrent(doc); }
      catch (err) {
        current = null;
        job.reject(err);
      }
    }
    return p;
  }

  function confirmDlg(message, opts) {
    return enqueue('confirm', message, opts);
  }

  function promptDlg(message, def, opts) {
    return enqueue('prompt', message, def, opts);
  }

  var api = {
    confirm: confirmDlg,
    prompt: promptDlg,
  };

  if (typeof window !== 'undefined') window.FederwerkDialog = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
