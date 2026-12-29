/* Gestellte Uhr fuer Browservergleiche: Zeitgeber, Bildfolge und Zufall laufen nur in advance(ms). */
module.exports = () => {
  let vt = 1000, seq = 0, seed = 5;
  // Beide Fassungen sehen dieselben Zufallszahlen und Zeiten.
  Math.random = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
  performance.now = () => vt; Date.now = () => 1.7e12 + vt;
  const timers = new Map();
  window.setTimeout = (f, ms) => { timers.set(++seq, { f, at: vt + (ms || 0) }); return seq; };
  window.setInterval = (f, ms) => { timers.set(++seq, { f, at: vt + ms, every: ms }); return seq; };
  window.clearTimeout = window.clearInterval = window.cancelAnimationFrame = (i) => { timers.delete(i); };
  window.requestAnimationFrame = (f) => window.setTimeout(f, 16);
  window.advance = (ms) => {
    const end = vt + ms;
    for (let n = 0; n < 5000; n++) {
      const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      vt = Math.max(vt, due[1].at);
      if (due[1].every) due[1].at += due[1].every; else timers.delete(due[0]);
      due[1].f();
    }
    vt = end;
  };
  window.settle = () => new Promise((d) => { const c = new MessageChannel(); let n = 0; c.port1.onmessage = () => (++n > 4 ? d() : c.port2.postMessage(0)); c.port2.postMessage(0); });
};
