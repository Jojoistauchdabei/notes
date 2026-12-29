/* Boesartig verschachtelte Eingaben duerfen die WASM-Instanz nicht beenden (Stapel: 1 MB). */
const F = require('./fuzzkit-text.cjs'), M = F.port('md-render.js'), L = F.port('markdown.js'), S = F.port('search.js');
const O = F.orig('md-render.js');
let bad = 0;
const ok = (name, f) => { const t = performance.now(); try { f(); if (M.serialize('<p>a</p>') !== 'a') throw new Error('Instanz kaputt'); console.log('ok', name, (performance.now() - t).toFixed(0) + ' ms'); } catch (e) { bad++; console.log('FEHLER', name, String(e).slice(0, 120)); } };
M.ready().then(async () => {
  await O.ready();
  const n = 3000, id = { sanitize: (x) => x };
  for (const t of ['b', 'blockquote', 'div', 'span', 'table', 'a', 'section']) ok('serialize ' + t, () => M.serialize(('<' + t + ' href="x">').repeat(n) + 'x' + ('</' + t + '>').repeat(n)));
  ok('serialize ul/li', () => M.serialize('<ul><li>'.repeat(n) + 'x' + '</li></ul>'.repeat(n)));
  ok('serialize callout', () => M.serialize('<div class="md-callout"><div class="md-callout-body">'.repeat(n) + 'x' + '</div></div>'.repeat(n)));
  ok('render > > >', () => M.render('>'.repeat(n) + ' x', id));
  ok('render [!tip]', () => M.render(Array.from({ length: 400 }, (_, i) => '> '.repeat(i + 1) + '[!tip] t').join('\n'), id));
  ok('render - - -', () => M.render('- '.repeat(n) + 'x', id));
  ok('markdown ul', () => L.htmlToMd('<ul><li>'.repeat(300) + 'x' + '</li></ul>'.repeat(300)));
  ok('viele Sterne', () => L.mdToHtml('*a '.repeat(5000) + '`' + '['.repeat(5000)));
  ok('offene Tags', () => S.stripHtml('<script '.repeat(20000)));
  for (const d of [10, 50, 100]) { const h = '<blockquote><p>a</p>'.repeat(d) + '</blockquote>'.repeat(d); if (O.serialize(h) !== M.serialize(h)) { bad++; console.log('Tiefe ' + d + ' weicht ab'); } }
  process.exitCode = bad ? 1 : 0;
});
