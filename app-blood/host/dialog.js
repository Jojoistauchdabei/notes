/* Huelle um Blood (src/dialog.blood). Schnittstelle wie js/dialog.js:
 * confirm(text, opts) -> Promise<boolean>, prompt(text, vorgabe, opts) -> Promise<string|null>. */
(function () {
  'use strict';
  const node = typeof module !== 'undefined' && module.exports;
  const Dom = node ? require('./dom.js') : globalThis.FederDom;
  const Blood = node ? require('./bridge.js') : globalThis.FederBlood;

  let ui = null;     // { c, root, doc }
  let nextId = 0;
  let host = null;   // offener <dialog>, in dem das Overlay gerade liegt
  const jobs = new Map(); // id -> { resolve, reject }

  const onKey = (e) => { void ui.c.send('key', { key: e.key, onCancel: e.target === ui.doc.getElementById('fwDlgCancel') }, e); };
  const onHostClose = () => { void ui.c.send('cancel'); };

  const handlers = {
    'dialog-show'({ prompt }) {
      const { root, doc } = ui;
      try {
        // Ein modales <dialog> liegt im Top-Layer ueber jedem z-index und macht den Rest
        // der Seite inert: das Overlay muss dann im Dialog selbst liegen.
        const open = doc.querySelectorAll('dialog[open]');
        const parent = open[open.length - 1] || doc.body;
        if (root.parentNode !== parent) parent.appendChild(root);
        if (parent !== doc.body) { host = parent; host.addEventListener('close', onHostClose); }
        doc.addEventListener('keydown', onKey);
        const field = doc.getElementById(prompt ? 'fwDlgInput' : 'fwDlgOk');
        field.focus();
        if (prompt) field.select();
      } catch (e) {
        release();
        for (const j of jobs.values()) j.reject(e);
        jobs.clear();
        void ui.c.send('reset');
      }
    },
    'dialog-done'({ id, ok, prompt }) {
      release();
      const job = jobs.get(id);
      jobs.delete(id);
      if (job) job.resolve(!prompt ? ok : ok ? ui.doc.getElementById('fwDlgInput').value : null);
    },
  };
  function release() {
    if (host) host.removeEventListener('close', onHostClose);
    host = null;
    ui.doc.removeEventListener('keydown', onKey);
  }

  function ensure(doc) {
    if (ui && ui.doc === doc) return;
    const root = doc.createElement('div');
    ui = { doc, root, c: null };
    ui.c = Dom.mount(root, 'dialog', null, handlers);
    doc.body.appendChild(root);
  }

  const text = (v) => String(v == null ? '' : v);
  function ask(mode, message, def, opts) {
    if (typeof document === 'undefined' || !document) return Promise.reject(new Error('FederwerkDialog: kein DOM verfügbar'));
    const o = opts && typeof opts === 'object' ? opts : {};
    return new Promise((resolve, reject) => {
      const id = String(++nextId);
      jobs.set(id, { resolve, reject });
      Blood.whenReady(() => {
        try {
          ensure(document);
          ui.c.send('ask', {
            id, mode, message: text(message), def: text(def), danger: !!o.danger, maxLength: Number(o.maxLength) || 0,
            title: String(o.title || ''), okLabel: String(o.okLabel || ''), cancelLabel: String(o.cancelLabel || ''), placeholder: String(o.placeholder || ''),
          }).catch((e) => { jobs.delete(id); reject(e); });
        } catch (e) { jobs.delete(id); reject(e); }
      });
    });
  }

  const api = { confirm: (message, opts) => ask('confirm', message, '', opts), prompt: (message, def, opts) => ask('prompt', message, def, opts) };
  if (typeof window !== 'undefined') window.FederwerkDialog = api;
  if (node) module.exports = api;
})();
