/* Huelle um Blood (src/focus_timer.blood). `create`/`format` wie js/focus-timer.js;
 * `bind()` uebernimmt Karte und Einstelldialog, die bisher `bindFocusTimer` in js/app.js baute. */
(function (root, factory) {
  const node = typeof module === 'object' && module.exports;
  const api = node ? factory(require('./bridge.js'), require('./dom.js')) : factory(root.FederBlood, root.FederDom);
  if (node) module.exports = api;
  if (root) root.FederwerkFocusTimer = api;
})(typeof window !== 'undefined' ? window : null, function (B, Dom) {
  'use strict';
  const STEP = 510;
  const STORAGE_KEY = 'fw-focus-timer-v1';

  /* Eintrag nur in diesem Tab und nur fuer das bereits aufgeloeste Konto. */
  function vault(persistence) {
    const store = persistence?.storage, scope = persistence?.scope;
    const usable = () => {
      try { return !!store && typeof scope === 'string' && !!scope && (typeof persistence.active !== 'function' || persistence.active()); }
      catch { return false; }
    };
    return {
      scope: typeof scope === 'string' ? scope : '',
      read() { try { return usable() ? store.getItem(STORAGE_KEY) : null; } catch { this.drop(); return null; } },
      write(record) { if (usable()) try { store.setItem(STORAGE_KEY, record); } catch { /* der Timer laeuft im Speicher weiter */ } },
      drop() { if (usable()) try { store.removeItem(STORAGE_KEY); } catch { /* gesperrt */ } },
    };
  }

  function create(now = Date.now, persistence = null) {
    const box = vault(persistence);
    let timer;
    function run(what, extra) {
      const r = B.callJson(STEP, { do: what, timer, now: now(), scope: box.scope, ...extra });
      if (r.error) throw new RangeError(r.error);
      timer = r.timer;
      if (r.save) box.write(r.save);
      if (r.drop) box.drop();
      return r.snap;
    }
    const raw = box.read();
    if (raw !== null) run('restore', { raw: String(raw) });
    return {
      snapshot: () => run('snapshot'), toggle: () => run('toggle'), reset: () => run('reset'),
      configure: (mode, seconds) => run('configure', { mode: String(mode), seconds }),
    };
  }

  const format = (seconds) => B.callText(511, String(Number(seconds)));

  function bind() {
    const panel = document.querySelector('.dashboard-timer');
    if (!panel) return;
    const scope = window.FederwerkScope;
    // Eine Gasteinladung beginnt mit einem frischen Timer, der nirgends gespeichert wird.
    let persistence = null;
    try {
      if (scope?.active() && !/(?:^|#)guest=/.test(location.hash)) persistence = {
        storage: sessionStorage, scope: scope.prefix, active: () => scope.active() && !window.FederwerkLive?._state?.guestToken,
      };
    } catch { /* ohne Speicher laeuft der Timer nur im Speicher */ }
    const box = vault(persistence);
    const clamp = (v, max) => Math.min(Math.max(0, max), Math.max(0, v));
    let interval = 0, card = null;

    function place(left, top) {
      const r = panel.getBoundingClientRect();
      if (!r.width || !r.height) return;
      panel.style.left = clamp(left === undefined ? r.left : left, innerWidth - r.width) + 'px';
      panel.style.top = clamp(top === undefined ? r.top : top, innerHeight - r.height) + 'px';
      panel.style.right = panel.style.bottom = 'auto';
    }
    function update(msg, data) {
      if (scope && !scope.active()) { void card.send('off'); return; }
      const inside = panel.contains(document.activeElement);
      void card.send(msg, { now: Date.now(), ...data });
      if (!panel.hidden && panel.style.left) place();
      if (panel.hidden && inside && document.getElementById('viewLibrary').classList.contains('active')) document.getElementById('librarySearch').focus();
    }
    // Der Einstelldialog.
    const dialog = document.createElement('dialog');
    document.body.append(dialog);
    let opener = null;
    const settings = Dom.mount(dialog, 'focus-settings', null, {
      'settings-show': () => dialog.showModal(),
      'settings-close': () => dialog.close(),
      'settings-apply': (args) => update('configure', args),
    });
    dialog.addEventListener('close', () => { if (opener?.isConnected && opener.getClientRects().length) opener.focus(); opener = null; });

    card = Dom.mount(panel, 'focus-timer', { now: Date.now(), scope: box.scope, raw: box.read() || '' }, {
      'timer-now': () => ({ now: Date.now() }),
      'timer-save': (record) => box.write(record),
      'timer-drop': () => box.drop(),
      'timer-tick'(on) { clearInterval(interval); interval = on ? setInterval(update, 200, 'tick') : 0; },
      'timer-update'(detail) { document.dispatchEvent(new CustomEvent('federwerk:timer-update', { detail })); },
      'timer-settings': (now) => void settings.send('open', now),
    });
    window.openFocusTimerSettings = (trigger) => {
      if (dialog.open) return;
      opener = trigger || document.activeElement;
      void card.send('settings');
    };

    /* Verschieben: reine Fenstergeometrie, bleibt beim Browser. */
    const handle = panel.querySelector('.dashboard-timer-grip');
    let drag = null;
    handle.addEventListener('pointerdown', (e) => {
      if (e.button) return;
      const r = panel.getBoundingClientRect();
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, left: r.left, top: r.top, moved: false };
      try { handle.setPointerCapture(e.pointerId); } catch { /* nicht ueberall moeglich */ }
    });
    handle.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 3) return;
      drag.moved = true;
      place(drag.left + dx, drag.top + dy);
    });
    const finish = (e) => { if (drag && e.pointerId === drag.id) drag = null; };
    handle.addEventListener('pointerup', finish);
    handle.addEventListener('pointercancel', finish);
    const home = () => { for (const k of ['left', 'top', 'right', 'bottom']) panel.style[k] = ''; };
    handle.addEventListener('dblclick', home);
    handle.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === 'Home') { e.preventDefault(); home(); return; }
      const step = { ArrowLeft: [-16, 0], ArrowRight: [16, 0], ArrowUp: [0, -16], ArrowDown: [0, 16] }[e.key];
      if (!step) return;
      e.preventDefault();
      const r = panel.getBoundingClientRect();
      place(r.left + step[0], r.top + step[1]);
    });

    scope?.signal?.addEventListener('abort', () => void card.send('off'), { once: true });
    const wake = () => { if (!scope || scope.active()) update('tick'); };
    window.addEventListener('pageshow', wake);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) wake(); });
  }

  return { create, format, bind };
});
