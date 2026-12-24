(function(root,factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.FederwerkFocusTimer = api;
})(typeof window !== 'undefined' ? window : null, function() {
  'use strict';
  function create(now = Date.now) {
    let mode = 'countdown', duration = 1500, value = duration, started = null;
    function snapshot() {
      if (started !== null) {
        const elapsed = Math.max(0, (now()-started)/1000);
        const current = mode === 'countdown' ? Math.max(0,value-elapsed) : value+elapsed;
        if (mode === 'countdown' && current === 0) { started = null; value = 0; }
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
      return snapshot();
    }
    function reset() { started = null; value = mode === 'countdown' ? duration : 0; return snapshot(); }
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
