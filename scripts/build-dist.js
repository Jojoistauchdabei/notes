// scripts/build-dist.js – baut ein frisches dist/ plattformübergreifend
// (Linux/macOS/Windows) für Web-Release und Tauri beforeBuildCommand.
//
// CDN-Optimierung (Cloudflare Workers Static Assets):
// - altes_Papier.png (2,5 MB) bleibt Quell-Asset, kommt NICHT ins dist/.
//   Stattdessen WebP + JPEG-Fallback, beide inhalts-gehasht (cachebar mit immutable).
// - Alle Seiten-Skripte aus index.html werden in EIN minifiziertes Bundle gelegt.
// - css/styles.css wird minifiziert und gehasht.
// - dist/index.html lädt genau ein Bundle (defer) + ein gehashtes Stylesheet.
// - dist/sw.js precacht nur noch die App-Shell statt aller Einzeldateien.
// - dist/_headers: immutable für gehashte Assets, must-revalidate für HTML/SW.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const esbuild = require('esbuild');

const root = process.env.BUILD_ROOT || process.cwd();
const dist = process.env.DIST_DIR || path.join(root, 'dist');

/* Optionales Verzeichnis? Dann ist sein Fehlen kein Fehler – sonst bricht der
 * Build, sobald jemand in einem Checkout oder Test-Fixture ohne z.B. docs/
 * baut (das hat tests/build-dist.test.js mit einem Minimal-Fixture erwischt).
 * Pflichtdateien wie index.html bleiben hart: fehlen sie, muss der Build
 * abbrechen, statt still ein halbes dist/ zu erzeugen. */
function copy(relativePath, options = undefined) {
  const src = path.join(root, relativePath);
  if (options && !fs.existsSync(src)) return;
  fs.cpSync(src, path.join(dist, relativePath), options);
}

function hash10(content) {
  return crypto.createHash('sha256').update(content).digest('hex').slice(0, 10);
}

function minify(kind, source) {
  return esbuild.transformSync(source, { loader: kind, minify: true, target: 'es2020' }).code;
}

fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(path.join(dist, 'css'), { recursive: true });
fs.mkdirSync(path.join(dist, 'js'), { recursive: true });
fs.mkdirSync(path.join(dist, 'assets'), { recursive: true });

// 1) Unveränderte Dateien (Papier-PNG bewusst ausgelassen: 2,5 MB)
// agent.html = /agent (KI-Agent-Seite), MCP_AI.md = /mcp (Anleitung fuer KI-Modelle)
// present.html = Empfängerseite des Präsentationsmodus (SPEC-38), wird unten
// wie index.html gebündelt – fehlt sie (alte Checkout/Fixture), kein Fehler.
const infoAssets = ['datenschutz.html', 'support.html', 'css/info.css'];
for (const file of ['index.html', 'agent.html', ...infoAssets, 'manifest.webmanifest', 'sw.js', 'llms.txt', 'FEDERWERK_FORMAT.md', 'MCP_AI.md', 'federwerk.schema.json']) {
  copy(file);
}
if (fs.existsSync(path.join(root, "code/index.html"))) {
  copy("js/account-scope.js");
  copy("js/dialog.js");
  copy("code", { recursive: true });
  execFileSync(process.execPath, [path.join(__dirname, "build-code.mjs"), path.join(dist, "code")], { stdio: "inherit" });
  // Give each editor revision its own URL, including behind a caching proxy.
  const editorPath = path.join(dist, 'code/editor.js');
  const editorName = 'editor.' + hash10(fs.readFileSync(editorPath)) + '.js';
  const codePage = path.join(dist, 'code/index.html');
  fs.copyFileSync(editorPath, path.join(dist, 'code', editorName));
  fs.writeFileSync(codePage, fs.readFileSync(codePage, 'utf8').replace('src="editor.js"', 'src="' + editorName + '"'));
}
// md.html = Markdown-Editor (SPEC-39), ebenfalls gebündelt.
for (const page of ['present.html', 'md.html', 'guest-web.html', 'shared-office.html']) copy(page, {});
// Excalidraw is embedded as a locally bundled React component. Keep its editor
// bundle, stylesheet and fonts on the same static host; no room/server service
// or third-party CDN is needed at runtime.
if (fs.existsSync(path.join(root, 'js/excalidraw-entry.jsx'))) {
  copy('css/excalidraw-app.css');
  esbuild.buildSync({
    entryPoints: [path.join(root, 'js/excalidraw-entry.jsx')],
    bundle: true, minify: true, platform: 'browser', format: 'iife', target: ['es2020'],
    outfile: path.join(dist, 'js/excalidraw.bundle.js'),
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const excalidrawPkg = path.join(root, 'node_modules/@excalidraw/excalidraw/dist/prod');
  const excalidrawCss = fs.readFileSync(path.join(excalidrawPkg, 'index.css'), 'utf8')
    .replaceAll('./fonts/', '../excalidraw-assets/fonts/');
  fs.writeFileSync(path.join(dist, 'css/excalidraw.css'), excalidrawCss);
  fs.cpSync(path.join(excalidrawPkg, 'fonts'), path.join(dist, 'excalidraw-assets/fonts'), { recursive: true });
} else {
  console.warn('build: Excalidraw-Quellen fehlen.');
}
for (const dir of ['icons', 'screenshots', 'docs']) {
  // docs/ ist optional (Nutzer-Doku) – ein fehlender Ordner darf den Build
  // nicht abbrechen.
  if (!fs.existsSync(path.join(root, dir))) {
    console.warn(`build: Verzeichnis ${dir}/ fehlt – wird übersprungen.`);
    continue;
  }
  copy(dir, { recursive: true });
}

// 2) Papier-Textur gehasht ablegen und im CSS umschreiben
const paperFiles = {};
for (const ext of ['webp', 'jpg']) {
  const bytes = fs.readFileSync(path.join(root, `altes_Papier.${ext}`));
  const name = `papier.${hash10(bytes)}.${ext}`;
  fs.writeFileSync(path.join(dist, 'assets', name), bytes);
  paperFiles[ext] = `assets/${name}`;
}

// 3) CSS: Quell-URLs auf gehashte Bilder, dann minifizieren + hashen
const cssSource = ['styles', 'dashboard', 'home-chat', 'web-editor', 'ink-editor', 'smart-ink', 'dark', 'epic']
  .map(name => path.join(root, 'css', name + '.css'))
  .filter(file => fs.existsSync(file))
  .map(file => fs.readFileSync(file, 'utf8')).join('\n')
  .replace(/url\(['"]\.\.\/altes_Papier\.(webp|jpg)['"]\)/g, (_, ext) => `url('../${paperFiles[ext]}')`);
const cssMin = minify('css', cssSource);
const cssName = `styles.${hash10(cssMin)}.css`;
fs.writeFileSync(path.join(dist, 'css', cssName), cssMin);

// 4+6) HTML-Seiten: Skripte in Reihenfolge laden -> je ein Bundle, dann ein
//      Stylesheet und genau ein Bundle mit defer pro Seite verlinken.
//      Zeilenumbruch-agnostisch: Windows-Checkouts (core.autocrlf) liefern CRLF,
//      darum wird nie auf einen exakten \n-Block gepatcht.
//      `required=false` -> fehlende Seite (oder Seite ohne Skripte) wird
//      übersprungen, statt den Build abzubrechen.
function bundlePage(htmlRel, prefix, required) {
  const p = path.join(dist, htmlRel);
  if (!fs.existsSync(p)) {
    if (required) {
      console.error(`build: ${htmlRel} fehlt im dist.`);
      process.exit(1);
    }
    return null;
  }
  let h = fs.readFileSync(p, 'utf8');
  const scriptSrcs = [...h.matchAll(/<script\s+src="(js\/[^"]+\.js)"><\/script>/g)].map((m) => m[1]);
  if (!scriptSrcs.length) {
    if (required) {
      console.error(`build: Keine <script src="js/..."> in ${htmlRel} gefunden.`);
      process.exit(1);
    }
    return null;
  }
  const bundleSource = scriptSrcs
    .map((rel) => {
      const f = path.join(root, rel);
      if (!fs.existsSync(f)) {
        console.error(`build: Skript fehlt: ${rel}`);
        process.exit(1);
      }
      return fs.readFileSync(f, 'utf8');
    })
    .join('\n;\n');
  const bundle = minify('js', bundleSource);
  const bundleName = `${prefix}.${hash10(bundle)}.js`;
  fs.writeFileSync(path.join(dist, 'js', bundleName), bundle);

  const eol = h.includes('\r\n') ? '\r\n' : '\n';
  h = h.replace(/<link\b[^>]*href="css\/styles\.css"[^>]*>/, `<link rel="stylesheet" href="css/${cssName}">`);
  h = h.replace(/<link\b[^>]*href="css\/(dashboard|home-chat|web-editor|ink-editor|smart-ink|dark|epic)\.css"[^>]*>/g, '');
  const scriptTag = /[ \t]*<script src="js\/[^"]+\.js"><\/script>[ \t]*\r?\n?/g;
  const found = (h.match(scriptTag) || []).length;
  if (found !== scriptSrcs.length) {
    console.error(`build: Skript-Block in ${htmlRel} unvollständig (${found}/${scriptSrcs.length} gefunden).`);
    process.exit(1);
  }
  h = h.replace(scriptTag, '');
  const bundleTag = `  <script src="js/${bundleName}" defer></script>`;
  h = /<\/body>/i.test(h)
    ? h.replace(/[ \t]*<\/body>/i, `${bundleTag}${eol}</body>`)
    : `${h.replace(/\s*$/, '')}${eol}${bundleTag}${eol}`;
  // Auf das <link>-Tag pruefen, nicht auf den blossen Substring: present.html
  // erwaehnt "css/styles.css" in einem Kommentar ("damit Schirm und Notizbuch
  // gleich aussehen"), und der Substring-Check hat den Build daran
  // abgebrochen – die Seite blieb unausgepackt und im Release waere sie
  // komplett funktionsunfaehig gewesen (Skripte und CSS existieren dort
  // nicht einzeln, nur als Bundle).
  if (/<link\b[^>]*href="css\/styles\.css"/.test(h)) {
    console.error(`build: CSS-Referenz in ${htmlRel} nicht gefunden.`);
    process.exit(1);
  }
  if (htmlRel === 'index.html') {
    let build = '';
    try {
      build = execFileSync('git', ['describe', '--tags', '--always', '--match', 'v[0-9]*', '--dirty'], {
        cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']
      }).trim();
    } catch { /* ohne git kein Build-Label */ }
    if (/^[0-9A-Za-z.+-]+$/.test(build)) {
      const label = /^v?\d+\.\d+\.\d+$/.test(build) ? 'v' + build.replace(/^v/, '') : 'Build ' + build;
      h = h.replace(/(<span id="settingsBuild">)[^<]*/, '$1' + label);
    }
  }
  fs.writeFileSync(p, h);
  return { bundleName, count: scriptSrcs.length };
}

const appPage = bundlePage('index.html', 'app.bundle', true);
copy('js/dictionaries', { recursive: true });
// Empfängerseite der Präsentation (SPEC-38). Eigenes, schlankes Bundle: sie
// braucht weder app.js noch die Cloud-Sync-Skripte – nur Renderer, Bleistift,
// Laser und die Präsentationslogik.
const presentPage = bundlePage('present.html', 'present.bundle', false);
// Markdown-Editor (SPEC-39): Parser (md-render), Dokument-Store und die
// Seitenlogik. js/vendor/markdown.js bleibt draußen (muss sein Skript-URL
// für den Pfad zur .wasm behalten), darum das data-wasm-Attribut im HTML.
const mdPage = bundlePage('md.html', 'md.bundle', false);
const guestWebPage = bundlePage('guest-web.html', 'guest-web.bundle', false);
const sharedOfficePage=bundlePage('shared-office.html','shared-office.bundle',false);

// 5) Eigenständig geladene Dateien behalten ihre Namen
//    gnpdf-worker.js: new Worker('js/gnpdf-worker.js', { type: 'module' })
//    themes.js: lädt synchron im <head> und hängt die Theme-Stylesheets erst
//    zur Laufzeit an den Dokumentanfang. Es darf deshalb nicht im Bundle
//    landen (das wäre defer am Seitenende = sichtbarer Theme-Wechsel) und
//    muss eigenständig kopiert werden.
for (const rel of ['js/gnpdf-worker.js', 'js/vendor/handwriting-worker.js', 'js/themes.js']) {
  const p = path.join(root, rel);
  if (!fs.existsSync(p)) continue;
  const out = path.join(dist, rel);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, minify('js', fs.readFileSync(p, 'utf8')));
}

// 5a) Markdown-Editor: eigenes Stylesheet und der WASM-Parser.
//   - css/md-editor.css wird minifiziert, aber NICHT gehasht: md.html laedt es
//     ueber <link>, und das Bundle-Skript-Patchen fasst nur styles.css an.
//   - js/vendor/markdown.js + markdown.wasm bleiben byteweise unveraendert:
//     der WASM-Pfad wird zur Laufzeit relativ zum Skript aufgeloest, und die
//     Dateien sollen 1:1 dem npm-Paket entsprechen (MIT, siehe LICENSE).
{
  const css = path.join(root, 'css', 'md-editor.css');
  if (fs.existsSync(css)) {
    fs.writeFileSync(path.join(dist, 'css', 'md-editor.css'), minify('css', fs.readFileSync(css, 'utf8')));
  } else {
    console.warn('build: css/md-editor.css fehlt – der Markdown-Editor sieht im dist unformatiert aus.');
  }
  const vendor = path.join(root, 'js', 'vendor');
  if (fs.existsSync(vendor)) {
    const dst = path.join(dist, 'js', 'vendor');
    fs.mkdirSync(dst, { recursive: true });
    for (const name of fs.readdirSync(vendor)) {
      fs.cpSync(path.join(vendor, name), path.join(dst, name), { recursive: true });
    }
  } else {
    console.warn('build: js/vendor/ fehlt – der Markdown-Editor laeuft ohne Parser.');
  }
}

// PostHog kommt vom eigenen Server und wird erst nach Zustimmung geladen (js/analytics.js).
{
  const src = path.join(root, 'node_modules/posthog-js/dist/array.full.no-external.js');
  if (fs.existsSync(src)) {
    fs.mkdirSync(path.join(dist, 'js/vendor'), { recursive: true });
    fs.writeFileSync(path.join(dist, 'js/vendor/posthog.js'), fs.readFileSync(src, 'utf8').replace(/\n\/\/# sourceMappingURL=.*\s*$/, '\n'));
  } else {
    console.warn('build: posthog-js fehlt – Nutzungsstatistik bleibt aus.');
  }
}

// 5b) Theme-Stylesheets mitnehmen (js/themes.js lädt sie zur Laufzeit nach).
//     Ungehasht und unminifiziert: sie sind additiv gegenüber styles.css
//     (_shared.css + <thema>.css) und werden nach dem Start nur geladen,
//     wenn ein Design-Thema gewählt wurde – der Standard lädt gar nichts.
//     Ausnahme papier.css: es referenziert dasselbe Papierbild wie
//     styles.css und muss daher genauso auf die gehashten Dateien zeigen.
{
  const src = path.join(root, 'css', 'themes');
  if (fs.existsSync(src)) {
    const dst = path.join(dist, 'css', 'themes');
    fs.mkdirSync(dst, { recursive: true });
    for (const name of fs.readdirSync(src).filter((f) => f.endsWith('.css'))) {
      let body = fs.readFileSync(path.join(src, name), 'utf8');
      body = body.replace(/url\(['"]\.\.\/\.\.\/altes_Papier\.(webp|jpg)['"]\)/g, (_, ext) => `url('../../${paperFiles[ext]}')`);
      fs.writeFileSync(path.join(dst, name), body);
    }
  } else {
    console.warn('build: css/themes/ fehlt – Design-Themen fehlen im dist.');
  }
}

// 7) sw.js: nur App-Shell precachen, kein Screenshot-/Doku-Ballast
{
  const p = path.join(dist, 'sw.js');
  let s = fs.readFileSync(p, 'utf8');
  const shell = [
    './',
    'index.html',
    'agent.html',
    ...infoAssets,
    `css/${cssName}`,
    `js/${appPage.bundleName}`,
    'js/gnpdf-worker.js',
    'js/vendor/handwriting-worker.js',
    'manifest.webmanifest',
    paperFiles.webp,
    paperFiles.jpg,
    'icons/logo.svg',
    'icons/icon-192.png',
    'icons/icon-512.png',
  ];
  // The head loads these before the app bundle, even on the first offline reload.
  for (const asset of ['js/themes.js', 'css/themes/papier.css', 'css/excalidraw.css', 'css/excalidraw-app.css']) {
    if (fs.existsSync(path.join(dist, asset))) shell.push(asset);
  }
  // Die Empfängerseite gehört zur Shell: eine Präsentation muss auch ohne Netz
  // starten können, sonst ist ausgerechnet beim Zeigen alles weg. Dasselbe gilt
  // für den Markdown-Editor – inklusive Parser und .wasm.
  if (presentPage) {
    shell.splice(3, 0, 'present.html');
    shell.splice(5, 0, `js/${presentPage.bundleName}`);
  }
  if (mdPage) {
    shell.splice(3, 0, 'md.html');
    shell.splice(5, 0, `js/${mdPage.bundleName}`);
    shell.splice(6, 0, 'css/md-editor.css', 'js/vendor/markdown.js', 'js/vendor/markdown.wasm');
  }
  const arr = `const ASSETS = ${JSON.stringify(shell).replace(/","/g, '", "')};`;
  if (!/const ASSETS = \[[^\]]*\];/.test(s)) {
    console.error('build: ASSETS-Liste in sw.js nicht gefunden.');
    process.exit(1);
  }
  s = s.replace(/const ASSETS = \[[^\]]*\];/, arr);
  fs.writeFileSync(p, s);
}

// 8) _headers: lange Cache-TTL für gehashte/unveränderte Dateien
{
  const immutable = [
    `/js/${appPage.bundleName}`,
    `/css/${cssName}`,
    `/${paperFiles.webp}`,
    `/${paperFiles.jpg}`,
    '/icons/*',
  ];
  const revalidate = [
    '/index.html',
    '/agent.html',
    ...infoAssets.map(file => '/' + file),
    '/MCP_AI.md',
    '/sw.js',
    '/manifest.webmanifest',
  ];
  for (const [html, page] of [['present', presentPage], ['shared-office', sharedOfficePage], ['guest-web', guestWebPage], ['md', mdPage]]) {
    if (!page) continue;
    immutable.push(`/js/${page.bundleName}`);
    revalidate.push(`/${html}.html`);
  }
  // Ungehashte Editor-Dateien: müssen bei einem Release zuverlässig ankommen.
  if (mdPage) revalidate.push('/css/md-editor.css', '/js/vendor/markdown.js', '/js/vendor/markdown.wasm');
  const headers = [
    ...immutable.map((route) => `${route}\n  Cache-Control: public, max-age=31536000, immutable`),
    '/screenshots/*\n  Cache-Control: public, max-age=604800',
    '/docs/*\n  Cache-Control: public, max-age=0, must-revalidate',
    ...revalidate.map((route) => `${route}\n  Cache-Control: public, max-age=0, must-revalidate`),
    '/*\n  X-Content-Type-Options: nosniff\n  X-Frame-Options: DENY\n  Referrer-Policy: strict-origin-when-cross-origin\n  Permissions-Policy: camera=(), microphone=(self), geolocation=(), interest-cohort=()\n  Content-Security-Policy: frame-ancestors \'none\'',
  ].join('\n\n') + '\n';
  fs.writeFileSync(path.join(dist, '_headers'), headers);
}

function listFiles(dir, base = dist, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) listFiles(full, base, out);
    else out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out;
}

let total = 0;
for (const file of listFiles(dist, dist).sort()) {
  const size = fs.statSync(path.join(dist, file)).size;
  total += size;
  console.log(`dist/${file} (${(size / 1024).toFixed(1)}K)`);
}
console.log(`dist gesamt: ${(total / 1024).toFixed(0)}K`);
