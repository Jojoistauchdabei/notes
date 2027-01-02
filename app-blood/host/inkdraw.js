/* Federwerk – Strich-Renderer. Huelle um Blood (src/ink.blood), Schnittstelle wie js/inkdraw.js.
 * Glaettung, Druckbreite und Kurvenpunkte rechnet Blood; hier werden nur Punkte gepackt
 * und fertige Zeichenbefehle auf den Canvas uebertragen. */
(function () {
  'use strict';
  const B = typeof module !== 'undefined' && module.exports ? require('./bridge.js') : globalThis.FederBlood;

  /* Arbeitspuffer, waechst nach Bedarf: kein Muell je pointermove. */
  let buf = new Float64Array(1024);
  function room(n) { if (buf.length < n) buf = new Float64Array(n * 2); return buf; }
  const call = (op, n) => new Float64Array(B.callBytes(op, new Uint8Array(buf.buffer, 0, n * 8)).buffer);
  // Ab `at`: x, y, Druck (NaN = keiner). Liefert, ob ein Punkt Druck traegt.
  function pack(pts, from, at) {
    const b = room(at + (pts.length - from) * 3);
    let pressure = false;
    for (let i = from; i < pts.length; i++) {
      const q = pts[i] || {};
      b[at++] = q.x; b[at++] = q.y;
      if (typeof q.p === 'number') { b[at++] = q.p; pressure = true; } else b[at++] = NaN;
    }
    return pressure;
  }

  /* ---------- Laufender Strich ----------
   * Die geglaetteten Punkte liegen in Blood hinter einem Handle; je Aufruf gehen nur neue
   * Rohpunkte hinueber und nur geaenderte Punkte/Segmente zurueck. Hoechstens LIVE_MAX
   * Handles sind offen: das aelteste wird geschlossen und bei Bedarf aus den Rohpunkten neu aufgebaut. */
  const LIVE_MAX = 4;
  const open = [];
  const sessions = new WeakMap(); // geglaettete Liste -> Sitzung
  function close(s) {
    const i = open.indexOf(s);
    if (i >= 0) open.splice(i, 1);
    const h = s.handle; s.handle = null;
    if (h) { try { B.callBytes(205, h); } catch { /* schon frei */ } }
  }
  function openSession(s) {
    while (open.length >= LIVE_MAX) close(open[0]);
    s.handle = B.callBytes(202, '');
    s.rows = 0;
    open.push(s);
  }
  function withHandle(s, n) { new Uint8Array(room(n).buffer, 0, 8).set(s.handle); }

  function liveStroke() {
    let pts = [], n = 0;
    const s = { handle: null, cmd: new Float64Array(640), rows: 0, len: 0 };
    return {
      // Rohe Eingabepunkte -> geglättete Punkte (dieselbe Liste, neu gefuellt).
      update(raw) {
        const src = raw || [], m = src.length;
        if (m < 3) {
          const q = m ? (pack(src, 0, 0), call(201, m * 3)) : [];
          pts.length = 0;
          for (let i = 0; i < m; i++) pts.push({ x: q[i * 3], y: q[i * 3 + 1], p: q[i * 3 + 2] });
          n = 0; s.len = 0; // beim 3. Punkt wird der volle Aufbau einmal erzwungen
          return pts;
        }
        if (!n) pts = [];
        const rebuild = !n || !s.handle;
        if (!s.handle) openSession(s);
        const from = rebuild ? 0 : Math.min(n, m) - 1;
        pack(src, from, 2);
        withHandle(s, 2); buf[1] = rebuild ? 0 : n;
        const out = call(203, 2 + (m - from) * 3);
        let w = out[0];
        for (let i = 1; i < out.length; i += 3) pts[w++] = { x: out[i], y: out[i + 1], p: out[i + 2] };
        pts.length = w;
        n = m; s.len = w;
        sessions.set(pts, s);
        return pts;
      },
      sourceCount: () => n,
    };
  }

  /* Segmente [Breite, cx, cy, x, y]: 0 ist die Gerade vom Start, danach je ein Pfad. */
  function paint(c, d, at, end) {
    let px = d[at + 3], py = d[at + 4];
    c.lineWidth = d[at];
    c.beginPath(); c.moveTo(d[at + 1], d[at + 2]); c.lineTo(px, py); c.stroke();
    for (let i = at + 5; i < end; i += 5) {
      c.lineWidth = d[i];
      c.beginPath(); c.moveTo(px, py);
      px = d[i + 3]; py = d[i + 4];
      c.quadraticCurveTo(d[i + 1], d[i + 2], px, py);
      c.stroke();
    }
  }
  function paintLive(c, s, size) {
    withHandle(s, 2); buf[1] = size;
    const out = call(204, 2), at = out[0] * 5, end = at + out.length - 1;
    if (s.cmd.length < end) { const more = new Float64Array(end * 2); more.set(s.cmd); s.cmd = more; }
    s.cmd.set(out.subarray(1), at);
    paint(c, s.cmd, 0, end);
  }

  function dot(c, color, x, y, r) { c.fillStyle = color; c.beginPath(); c.arc(x, y, r, 0, 7); c.fill(); }

  // Offener Strich ohne Strichelung. false = zu kurz fuer eine Kurve, die Huelle zeichnet ihn selbst.
  function curve(c, s) {
    const pts = s.points, live = s.presmoothed && sessions.get(pts);
    if (live && live.handle && live.len === pts.length) { paintLive(c, live, s.size); return true; }
    const smooth = !s.presmoothed && typeof GrimoirePencil !== 'undefined' && GrimoirePencil.chaikinSmooth;
    const pressure = pack(pts, 0, 2);
    buf[0] = (smooth ? 1 : 0) + (pressure ? 2 : 0) + (s.tool === 'marker' ? 4 : 0); buf[1] = s.size;
    return B.callFloats(200, new Uint8Array(buf.buffer, 0, (2 + pts.length * 3) * 8), (d) => replay(c, s, d));
  }
  function replay(c, s, d) {
    switch (d[0]) {
      case 0: dot(c, s.color, d[1], d[2], d[3]); return true;
      case 1:
        c.lineWidth = d[1];
        c.beginPath(); c.moveTo(d[2], d[3]); c.lineTo(d[4], d[5]); c.stroke();
        return true;
      case 2: paint(c, d, 1, d.length); return true;
      case 3: {
        c.beginPath(); c.moveTo(d[1], d[2]); c.lineTo(d[3], d[4]);
        const end = d.length - 2;
        for (let i = 5; i < end; i += 4) c.quadraticCurveTo(d[i], d[i + 1], d[i + 2], d[i + 3]);
        c.lineTo(d[end], d[end + 1]); c.stroke();
        return true;
      }
      default: return false;
    }
  }

  // Formen, Fuellungen, Strichelung und kurze Striche ohne Druck: Punkte unveraendert.
  function polygon(c, s, closed) {
    const pts = s.points;
    c.beginPath();
    c.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) c.lineTo(pts[i].x, pts[i].y);
    if (pts.length === 1) { dot(c, s.color, pts[0].x, pts[0].y, s.size / 2); return; }
    if (closed) c.closePath();
    if (s.fill) {
      c.fillStyle = s.fill;
      const ga = c.globalAlpha;
      c.globalAlpha = ga * (s.fillAlpha == null ? 1 : s.fillAlpha);
      c.fill();
      c.globalAlpha = ga;
    }
    c.stroke();
  }

  function drawStroke(c, s) {
    if (!s.points.length) return;
    c.save();
    c.strokeStyle = s.color;
    c.lineWidth = s.size;
    c.lineCap = 'round'; c.lineJoin = 'round';
    if (s.tool === 'marker') { c.globalAlpha = 0.24; c.globalCompositeOperation = 'multiply'; }
    if (s.alpha != null && s.alpha < 1) c.globalAlpha *= s.alpha;
    const dash = !!(s.dash && s.dash.length);
    if (dash) { try { c.setLineDash(s.dash); } catch { /* ignore */ } }
    const closed = !!s.closed || (!!s.fill && s.points.length > 2);
    if (closed || dash || !curve(c, s)) polygon(c, s, closed);
    c.restore();
  }

  const api = { drawStroke, liveStroke };
  if (typeof window !== 'undefined') window.FederwerkInk = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
