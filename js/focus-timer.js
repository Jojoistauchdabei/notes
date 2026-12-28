(function(root,factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.FederwerkFocusTimer = api;
})(typeof window !== 'undefined' ? window : null, function() {
  'use strict';
  const STORAGE_KEY = 'fw-focus-timer-v1';
  const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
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
    function valid(saved, time) {
      return !!saved && saved.scope === scope &&
        ['countdown','stopwatch'].includes(saved.mode) &&
        Number.isInteger(saved.duration) && saved.duration >= 1 && saved.duration <= 86400 &&
        Number.isFinite(saved.value) && saved.value >= 0 &&
        saved.value <= (saved.mode === 'countdown' ? saved.duration : MAX_AGE_MS / 1000) &&
        Number.isFinite(saved.savedAt) && saved.savedAt >= 0 &&
        saved.savedAt <= time && time - saved.savedAt <= MAX_AGE_MS &&
        (saved.started === null || (Number.isFinite(saved.started) && saved.started >= 0 &&
          saved.started <= saved.savedAt && time - saved.started <= MAX_AGE_MS &&
          (saved.mode !== 'countdown' || saved.value > 0)));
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
    function snapshot() {
      if (started !== null) {
        const elapsed = Math.max(0, (now()-started)/1000);
        const current = mode === 'countdown' ? Math.max(0,value-elapsed) : value+elapsed;
        if (mode === 'countdown' && current === 0) { started = null; value = 0; save(); }
        return {mode,duration,value: mode === 'countdown' ? Math.ceil(current) : Math.floor(current),running:started !== null};
      }
      return {mode,duration,value:mode === 'countdown' ? Math.ceil(value) : Math.floor(value),running:false};
    }
    function toggle() {
      snapshot();
      if (started !== null) {
        const elapsed = Math.max(0,(now()-started)/1000);
        value = mode === 'countdown' ? Math.max(0,value-elapsed) : value+elapsed;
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
      if (nextMode === 'countdown' && (!Number.isInteger(seconds) || seconds<1 || seconds>86400)) throw new RangeError('Countdown muss zwischen 1 Sekunde und 24 Stunden liegen.');
      mode = nextMode;
      if (mode === 'countdown') duration = seconds;
      return reset();
    }
    return {snapshot,toggle,reset,configure};
  }
  function format(seconds) {
    const s = Math.max(0,Math.floor(seconds));
    const pad = n => String(n).padStart(2,'0');
    return (s >= 3600 ? pad(Math.floor(s/3600))+':' : '')+pad(Math.floor(s/60)%60)+':'+pad(s%60);
  }
  return {create,format};
});
