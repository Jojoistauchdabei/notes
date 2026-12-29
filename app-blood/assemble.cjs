/* Baut die App mit Blood-Modulen, ohne die Quellen anzufassen:
 *   node assemble.cjs        -> build/app   (Einzeldateien, fuer die Browser-Tests)
 *   node assemble.cjs dist   -> build/dist  (wie `npm run build`, auslieferbar)
 * Module mit Huelle in host/ ersetzen js/<modul>.js, alle anderen bleiben Original. */
const fs = require('fs'), path = require('path'), crypto = require('crypto'), { execFileSync } = require('child_process');
const here = __dirname, repo = fs.existsSync(path.join(here, '.repo')) ? fs.realpathSync(path.join(here, '.repo')) : path.join(here, '..'), out = path.join(here, 'build');
const release = process.argv[2] === 'dist';
const src = path.join(out, release ? 'dist-src' : 'app'), dist = path.join(out, 'dist');
const RUNTIME = ['bridge.js', 'pack.js', 'import-pack.js', 'dom.js', 'boot.js'];
const SKIP = new Set(['.git', 'node_modules', 'dist', 'ios', 'src-tauri', 'server', 'server-blood', 'app-blood', 'mcpserver', 'tmp', 'tests', 'specs', 'deploy', 'functions', 'craft-wasm', 'office-wasm']);
const hash = (b) => crypto.createHash('sha256').update(b).digest('hex').slice(0, 10);

fs.rmSync(src, { recursive: true, force: true });
fs.mkdirSync(src, { recursive: true });
for (const name of fs.readdirSync(repo)) if (!SKIP.has(name)) fs.cpSync(path.join(repo, name), path.join(src, name), { recursive: true });
fs.symlinkSync(path.join(repo, 'node_modules'), path.join(src, 'node_modules'));
for (const crate of ['craft-wasm', 'office-wasm']) if (fs.existsSync(path.join(repo, crate, 'dist'))) fs.cpSync(path.join(repo, crate, 'dist'), path.join(src, crate, 'dist'), { recursive: true });

// Huellen ohne eigenes Original: laufen direkt nach dem genannten Modul.
const AFTER = { 'learn.js': 'learn-ui.js' };
// Hilfsteil, das vor der Huelle laufen muss.
const BEFORE = { 'app.js': ['app-core.js', 'app-settings.js', 'app-split.js', 'app-folders.js', 'app-conflicts.js', 'app-graph.js'] };
/* Stand der Originale beim Portieren. Aendert sich js/<modul>.js, bricht der Bau ab, statt
 * die Aenderung in der Blood-App still zu verlieren. Nach dem Nachziehen:
 *   node assemble.cjs --accept <modul.js> */
const originsFile = path.join(here, 'host', 'ORIGINS.json'), origins = JSON.parse(fs.readFileSync(originsFile, 'utf8'));
const original = (name) => hash(fs.readFileSync(path.join(repo, 'js', name)));
if (process.argv[2] === '--accept') {
  for (const name of process.argv.slice(3)) origins[name] = original(name);
  fs.writeFileSync(originsFile, JSON.stringify(Object.fromEntries(Object.entries(origins).sort()), null, 2) + '\n');
  process.exit(0);
}
const drifted = [];
const ported = [];
for (const name of fs.readdirSync(path.join(here, 'host'))) {
  if (!name.endsWith('.js') || RUNTIME.includes(name) || Object.values(AFTER).includes(name) || Object.values(BEFORE).flat().includes(name)) continue;
  if (!fs.existsSync(path.join(repo, 'js', name))) throw new Error('host/' + name + ' hat kein Original in js/');
  const parts = [...(BEFORE[name] || []), name, AFTER[name]].filter(Boolean).map((f) => fs.readFileSync(path.join(here, 'host', f), 'utf8'));
  fs.writeFileSync(path.join(src, 'js', name), parts.join('\n;\n'));
  if (origins[name] !== original(name)) drifted.push(name);
  ported.push(name);
}
if (drifted.length && !process.env.FW_ALLOW_DRIFT) {
  console.error('Seit dem Portieren im Original geaendert: ' + drifted.join(', ') + '\nErst in host/ und src/ nachziehen, dann: node assemble.cjs --accept ' + drifted.join(' '));
  process.exit(1);
}

/* Laufzeit und WASM daneben legen und die Skripte einer Seite ueber boot.js starten. */
const wasm = fs.readFileSync(path.join(out, 'federapp.wasm')), wasmName = `federapp.${hash(wasm)}.wasm`;
const boot = RUNTIME.map((f) => fs.readFileSync(path.join(here, 'host', f), 'utf8')).join('\n;\n'), bootName = `blood.${hash(boot)}.js`;
function wire(root, page) {
  const file = path.join(root, page);
  if (!fs.existsSync(file)) return false;
  let h = fs.readFileSync(file, 'utf8');
  const tag = /[ \t]*<script\s+src="(js\/[^"]+\.js)"(?:\s+defer)?><\/script>[ \t]*\r?\n?/g;
  const scripts = [...h.matchAll(tag)].map((m) => m[1]).filter((s) => s !== 'js/vendor/markdown.js');
  if (!scripts.length) return false;
  h = h.replace(tag, (all, s) => (s === 'js/vendor/markdown.js' ? all : ''));
  const start = `  <script src="js/${bootName}" data-wasm="${wasmName}" data-scripts="${scripts.join(' ')}"></script>\n`;
  fs.writeFileSync(file, h.replace(/[ \t]*<\/body>/i, start + '</body>'));
  return true;
}
function install(root) {
  fs.writeFileSync(path.join(root, 'js', wasmName), wasm);
  fs.writeFileSync(path.join(root, 'js', bootName), boot);
  return ['index.html', 'present.html', 'md.html', 'guest-web.html', 'shared-office.html'].filter((p) => wire(root, p));
}

if (release) {
  execFileSync(process.execPath, [path.join(repo, 'scripts/build-dist.js')], { cwd: src, env: { ...process.env, BUILD_ROOT: src, DIST_DIR: dist }, stdio: ['ignore', 'ignore', 'inherit'] });
  const pages = install(dist);
  // Ohne diese beiden startet die App offline nicht.
  const sw = path.join(dist, 'sw.js'), s = fs.readFileSync(sw, 'utf8');
  const next = s.replace(/const ASSETS = \[/, `const ASSETS = ["js/${bootName}", "js/${wasmName}", `).replace(/const CACHE = '([^']+)'/, `const CACHE = '$1-blood${hash(wasm)}'`);
  if (next === s) throw new Error('sw.js: ASSETS nicht gefunden.');
  fs.writeFileSync(sw, next);
  const headers = path.join(dist, '_headers');
  fs.writeFileSync(headers, `/js/${bootName}\n  Cache-Control: public, max-age=31536000, immutable\n\n/js/${wasmName}\n  Cache-Control: public, max-age=31536000, immutable\n\n` + fs.readFileSync(headers, 'utf8'));
  console.log(`dist: ${pages.join(', ')}`);
} else console.log(`app: ${install(src).join(', ')}`);
console.log(`${ported.length} Module aus Blood, WASM ${(wasm.length / 1024).toFixed(0)} KB`);
