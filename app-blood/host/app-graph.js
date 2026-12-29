/* Huelle um Blood (src/app_graph.blood): Graph-Ansicht. Hier wird nur gemalt und gemessen. */
(function (root) {
  'use strict';
  const W = 800, H = 500, $ = (id) => document.getElementById(id);
  let panel = null, tip = null, graph = null, layout = [];

  function paint({ local, labels, notice, size, y }) {
    const canvas = $('graphCanvas'), dpr = Math.min(2, root.devicePixelRatio || 1);
    canvas.width = W * dpr; canvas.height = H * dpr;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    let ink = '#2a1a0e';
    try { ink = getComputedStyle(document.documentElement).getPropertyValue('--text').trim() || ink; } catch { /* Vorgabe bleibt */ }
    layout = [];
    if (graph.nodes.length) {
      const placed = root.FederwerkAppCore.graphLayout(graph, local), pos = {};
      for (const l of placed) if (!Number.isNaN(l.x)) pos[l.node.id] = l;
      // Kanten; ein Selbstlink ist eine kleine Schleife ueber dem Knoten.
      ctx.strokeStyle = '#c9a87c'; ctx.lineWidth = 1.5;
      for (const e of graph.edges) {
        const a = pos[e.from], b = pos[e.to];
        if (!a || !b) continue;
        ctx.beginPath();
        if (e.from === e.to) ctx.arc(a.x, a.y - a.r - 9, 10, 0, 7);
        else { ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); }
        ctx.stroke();
      }
      ctx.textAlign = 'center';
      graph.nodes.forEach((n, i) => {
        const p = pos[n.id];
        if (!p) return;
        layout.push({ x: p.x, y: p.y, r: p.r, node: n });
        ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 7);
        ctx.fillStyle = local && n.id === graph.center ? '#654321' : '#8b5a2b';
        ctx.fill();
        ctx.strokeStyle = '#e5d5c0'; ctx.lineWidth = 2; ctx.stroke();
        ctx.fillStyle = ink; ctx.font = '12px serif';
        ctx.fillText(labels[i], p.x, p.y + p.r + 14);
      });
    }
    if (notice) {
      ctx.fillStyle = ink; ctx.font = size + 'px serif'; ctx.textAlign = 'center';
      ctx.fillText(notice, W / 2, y);
    }
  }

  root.FederwerkAppGraph = (app) => {
    function start() {
      return (panel ||= $('graphOverlay') && root.FederDom.attach(document, 'graph-panel', null, {
        'graph-build'({ local, title, depth }) {
          graph = root.GrimoireGraph.buildGraph(app.books());
          if (local) graph = root.GrimoireGraph.localGraph(graph, title, depth);
          return { titles: graph.nodes.map((n) => n.title), edges: graph.edges.length };
        },
        'graph-paint': paint,
      }));
    }
    const chosen = () => $('graphBookSelect')?.value || '';
    function draw() { if (start() && $('graphCanvas')) void panel.send('draw', { depth: Number($('graphDepth')?.value) || 1, chosen: chosen() }); }
    function nodeAt(ev) {
      const canvas = $('graphCanvas');
      if (!canvas || !layout.length) return null;
      const r = canvas.getBoundingClientRect();
      if (!r.width || !r.height) return null;
      return root.FederwerkAppCore.graphHit(layout, (ev.clientX - r.left) / r.width * W, (ev.clientY - r.top) / r.height * H);
    }
    return {
      open() {
        if (!start()) return;
        const books = app.books(), current = app.current();
        void panel.send('open', { titles: books.map((b) => String(b.title)), chosen: String((current || books[0] || {}).title ?? '') });
        // Der Nutzer kann inzwischen ein anderes Buch gewaehlt haben.
        panel.restore();
        draw();
      },
      close() { if (panel) void panel.send('close'); },
      mode(m) { if (start()) { void panel.send('mode', { mode: m === 'local' ? 'local' : 'global' }); draw(); } },
      draw, nodeAt,
      hover(ev) {
        const n = nodeAt(ev), r = $('graphCanvas')?.getBoundingClientRect();
        if (!r) return;
        if (!tip) {
          tip = root.FederDom.attach(document, 'graph-tip');
          $('graphCanvas').addEventListener('mouseleave', () => void tip.send('leave'));
        }
        void tip.send('hover', { hit: !!n, title: n ? n.title : '', x: ev.clientX - r.left, y: ev.clientY - r.top });
      },
    };
  };
})(typeof window !== 'undefined' ? window : globalThis);
