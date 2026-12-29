/* Die Vorlage hat keine Schnittstelle fuer ihre Rechnungen. Beide Quelltexte laufen deshalb
 * mit denselben gestellten Rechtecken; verglichen werden die gesetzten style-Werte. */
const fs = require('fs'), path = require('path'), K = require('./fuzzkit.cjs'), { r, f, pick } = K;
const root = path.join(__dirname, '..'), read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
globalThis.FederBlood = require('../host/bridge.js');
const between = (s, a, b) => { const i = s.indexOf(a), j = s.indexOf(b, i); if (i < 0 || j < 0) throw new Error('nicht gefunden: ' + a); return s.slice(i, j); };
const box = (l, t, w, h) => ({ left: l, top: t, width: w, height: h, right: l + w, bottom: t + h });
function make(src) {
  const head = src.includes('const inkFloat') ? between(src, 'const inkFloat', '// Shared') : '';
  return new Function('env', head + `const { innerWidth, innerHeight, window, document, viewport } = env;
    const out = [];
    { const { panel, grip, rotate } = env.drag; ${between(src, '  function place(x,y) {', '  function reset() {').replace(/^/, src.includes('const clamp = (n, max)') ? 'const clamp = (n, max) => Math.min(Math.max(0,n),Math.max(0,max));' : '')} place(env.x, env.y); out.push(panel.style.left, panel.style.top, panel.turned); }
    { const { penOptions, penAnchor, timer } = env.pen; ${between(src, '  function placePenOptions() {', '  function showPenOptions')} placePenOptions(); out.push(penOptions.style.left, penOptions.style.top, penOptions.style.maxWidth, penOptions.style.maxHeight); }
    { const { pageOptions, pageAnchor } = env.page; ${between(src, '  function positionPageOptions() {', "  window.addEventListener('resize',positionPageOptions)")} positionPageOptions(); out.push(pageOptions.style.left, pageOptions.style.top, pageOptions.style.maxHeight); }
    { const el = env.fit; ${between(src, '  function fit(el) {', '  const resize =')} fit(el); out.push(el.style.left, el.style.top); }
    return out;`);
}
const A = make(fs.readFileSync(path.join(root, '.repo/js/ink-editor.js'), 'utf8')), B = make(read('host/ink-editor.js'));
for (let i = 0; i < 12000; i++) {
  const W = pick([320, 800, 1024.5, 1920]), H = pick([480, 768, 1080]), rnd = (n) => pick([Math.floor(f() * n), f() * n]);
  const rects = Array.from({ length: 6 }, () => box(rnd(W * 1.4) - 60, rnd(H * 1.4) - 60, r(9) ? rnd(300) : 0, r(9) ? rnd(200) : 0));
  const sizes = [rnd(400), rnd(500), rnd(900)], x = rnd(W), y = rnd(H), vv = r(2) ? { offsetLeft: r(40), offsetTop: r(40), width: W - r(80), height: H - r(200) } : null, turn = r(2) === 0;
  const env = () => {
    const el = (rect, extra) => Object.assign({ style: { left: '10px', top: '12.5px' }, getBoundingClientRect: () => rect }, extra);
    const panel = el(rects[0], { offsetHeight: 5, parentElement: { style: {} }, turned: null }); panel.classList = { toggle: (n, v) => { panel.turned = v; } };
    return { innerWidth: W, innerHeight: H, x, y, viewport: vv, window: { visualViewport: vv }, document: { querySelector: (s) => (s === '.app-header' ? el(rects[5]) : r.nav ? el(rects[4]) : null) },
      drag: { panel, grip: el(rects[1]), rotate: turn }, pen: { penOptions: el(null, { offsetWidth: sizes[0], offsetHeight: sizes[1] }), penAnchor: el(rects[2]), timer: el(rects[3]) },
      page: { pageOptions: el(null, { scrollHeight: sizes[2], offsetWidth: sizes[0], offsetHeight: sizes[1] }), pageAnchor: el(rects[2]) }, fit: el(rects[4]) };
  };
  // width/height aus getBoundingClientRect gegen right-left: letzte Stelle darf abweichen.
  const round = (v) => v.map((s) => (typeof s === 'string' ? s.replace(/-?[\d.]+(e-?\d+)?/, (n) => String(Math.round(n * 1e6) / 1e6)) : s));
  K.compare('Lage', () => round(A(env())), () => round(B(env())), { rects, sizes, x, y, vv, W, H });
}
K.done('ink-editor (4 Rechnungen je Fall)');
