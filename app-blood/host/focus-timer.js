(function(root,factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.FederwerkFocusTimer = api;
})(typeof window !== 'undefined' ? window : null, function() {
  'use strict';
  // Rechnen und Entscheiden: Blood, siehe src/timer.blood.
  const P = typeof module !== 'undefined' && module.exports ? require('./pack.js') : globalThis.FederPack;
  const STORAGE_KEY = 'fw-focus-timer-v1';
  // A tab-local record, tied to the already resolved library account.
  // Save unrounded state on transitions and once when a countdown expires,
  // not on every repaint. A reload uses the original start time.
  function create(now = Date.now, persistence = null) {
    let mode = 'countdown', duration = 1500, value = duration, started = null;
    const store = persistence?.storage;
    const scope = persistence?.scope;
    function usable() {
      try { return !!store && typeof scope === 'string' && !!scope &&
        (typeof persistence.active !== 'function' || persistence.active()); }
      catch { return false; }
    }
    // Was keine Zahl ist, wird NaN und faellt in Blood durch.
    const n = v => typeof v === 'number' ? v : NaN;
    function valid(saved, time) {
      return !!saved && saved.scope === scope && P.num(431,
        saved.mode === 'countdown' ? 1 : saved.mode === 'stopwatch' ? 0 : -1, n(saved.duration), n(saved.value),
        n(saved.savedAt), saved.started === null ? 0 : 1, n(saved.started), time) === 1;
    }
    function restore() {
      if (!usable()) return;
      try {
        const raw = store.getItem(STORAGE_KEY);
        if (raw === null) return;
        const saved = JSON.parse(raw);
        if (!valid(saved, now())) { store.removeItem(STORAGE_KEY); return; }
        ({mode, duration, value, started} = saved);
      } catch {
        try { store.removeItem(STORAGE_KEY); } catch { /* storage blocked */ }
      }
    }
    function save() {
      if (!usable()) return;
      try {
        store.setItem(STORAGE_KEY,JSON.stringify({scope,mode,duration,value,started,savedAt:now()}));
      } catch { /* in-memory timer remains usable */ }
    }
    restore();
    // [abgelaufen, Anzeige, genauer Wert] zum jetzigen Zeitpunkt.
    const look = () => P.nums(430, [mode === 'countdown' ? 1 : 0, value, started !== null ? 1 : 0,
      started !== null ? started : 0, started !== null ? now() : 0]);
    function snapshot() {
      const [expired, shown] = look();
      if (expired) { started = null; value = 0; save(); }
      return {mode,duration,value:shown,running:started !== null};
    }
    function toggle() {
      snapshot();
      if (started !== null) {
        value = look()[2];
        started = null;
      } else {
        if (mode === 'countdown' && value === 0) value = duration;
        started = now();
      }
      save();
      return snapshot();
    }
    function reset() { started = null; value = mode === 'countdown' ? duration : 0; save(); return snapshot(); }
    function configure(nextMode,seconds) {
      if (!['countdown','stopwatch'].includes(nextMode)) throw new RangeError('Ungültiger Timer-Modus');
      if (nextMode === 'countdown' && !P.num(433, n(seconds))) throw new RangeError('Countdown muss zwischen 1 Sekunde und 24 Stunden liegen.');
      mode = nextMode;
      if (mode === 'countdown') duration = seconds;
      return reset();
    }
    return {snapshot,toggle,reset,configure};
  }
  const format = seconds => P.text(432, Number(seconds));
  return {create,format};
});
