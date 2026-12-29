// scripts/build.js - Wrapper um scripts/build-dist.js.
//
// Aufgabe hier: office-wasm/dist/ nach dist/ kopieren, wenn es vorhanden ist.
// Das WASM enthaelt die DOCX/XLSX/PPTX-Bridge (WordCraft/GridCraft/DeckCraft).
//
// Fehlt das WASM, bricht der Build NICHT ab: Lokal und in Checkout-Umgebungen
// ohne Rust-Toolchain soll der App-Build weitergehen. In den Release-Workflows
// werden die build-Skripte vorher ausgefuehrt, und dort schlaegt der Build bei
// fehlendem WASM fehl (REQUIRE_OFFICE_WASM=1) - sonst waere ein Release
// stillschweigend ohne Engine.
//
// Zusaetzlich zum Kopieren gibt es einen Download aus dem GitHub-Release. Grund:
// Builds, die kein Rust haben (Cloudflare Workers Builds, fremde CI), konnten
// vorher zwar dist/ erzeugen, aber ohne Engine - und deployten damit eine App,
// deren Import-/Export-Knoepfe ins Leere zeigen, ohne dass der Build rot wurde.
// Die Engine liegt jetzt als Release-Asset vor und wird im Zweifel geholt.

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = process.env.BUILD_ROOT || path.join(__dirname, '..');
const dist = process.env.DIST_DIR || path.join(root, 'dist');

console.log('build: scripts/build-dist.js ...');
execFileSync(process.execPath, [path.join(__dirname, 'build-dist.js')], {
  cwd: root,
  stdio: 'inherit',
  env: process.env,
});

const required = process.env.REQUIRE_OFFICE_WASM === '1';

/* -- Engine aus dem GitHub-Release -------------------------------------- */

/* Ohne Umgebungsvariable (lokal, fremde CI) kommt das Repo aus dem Remote. */
function repoSlug() {
  if (process.env.FEDERWERK_REPO) return process.env.FEDERWERK_REPO;
  if (process.env.GITHUB_REPOSITORY) return process.env.GITHUB_REPOSITORY;
  try {
    const remote = execFileSync('git', ['remote', 'get-url', 'origin'], {
      cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    const m = remote.match(/github\.com[:/]([^/]+\/[^/.]+)/);
    if (m) return m[1];
  } catch (e) { /* ohne git-remote gibt es eben keinen Download */ }
  return null;
}

/* Bei einem Tag-Build gehoert zum Tag; sonst das juengste Release, weil
 * Auto-Release bei jedem Push auf main eines erzeugt. */
async function releaseTag(slug) {
  if (process.env.FEDERWERK_WASM_RELEASE) return process.env.FEDERWERK_WASM_RELEASE;
  const ref = process.env.GITHUB_REF || '';
  const ausRef = ref.match(/^refs\/tags\/(.+)$/);
  // FETCH_BASE nur fuer die Tests: damit laesst sich der ganze Pfad gegen einen
  // lokalen Server fahren, ohne GitHub zu brauchen.
  const basis = process.env.FETCH_BASE || 'https://api.github.com';
  const url = ausRef
    ? basis + '/repos/' + slug + '/releases/tags/' + ausRef[1]
    : basis + '/repos/' + slug + '/releases/latest';
  const json = await fetch(url, {
    headers: {
      accept: 'application/vnd.github+json',
      'user-agent': 'federwerk-build',
      ...(process.env.GITHUB_TOKEN ? { authorization: 'Bearer ' + process.env.GITHUB_TOKEN } : {}),
    },
  });
  if (!json.ok) return null;
  const body = await json.json();
  return body && body.tag_name ? body.tag_name : null;
}

async function lade(url) {
  const res = await fetch(url, {
    headers: { 'user-agent': 'federwerk-build' },
    redirect: 'follow',
  });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return Buffer.from(await res.arrayBuffer());
}

/* Eine WebAssembly-Datei beginnt mit 00 61 73 6D. Das wird geprueft, weil der
 * Worker bei fehlender Datei mit not_found_handling die App-Shell liefert: die
 * ist HTML, 200, und damit kein Fehler - nur kaputtes WASM im Download. */
function istWasm(bytes) {
  return bytes.subarray(0, 4).equals(Buffer.from([0x00, 0x61, 0x73, 0x6d]));
}

async function holeEngine(base) {
  const slug = repoSlug();
  if (!slug) return null;
  let tag = null;
  try { tag = await releaseTag(slug); } catch (e) { tag = null; }
  if (!tag) return null;

  // FETCH_BASE ist nur fuer die Tests gedacht und zeigt im Normalfall auf
  // objects.githubusercontent.com, wo die Weiterleitung des Browsers landet.
  const downloadBasis = process.env.FETCH_BASE
    ? process.env.FETCH_BASE
    : 'https://github.com/' + slug + '/releases/download';
  const dateien = {};
  for (const name of [base + '.js', base + '_bg.wasm']) {
    const url = downloadBasis + '/' + tag + '/' + name;
    try {
      dateien[name] = await lade(url);
    } catch (e) {
      console.warn('build: Download fehlgeschlagen (' + name + ' aus ' + tag + '): ' + e.message);
      return null;
    }
    if (name.endsWith('.wasm') && !istWasm(dateien[name])) {
      console.warn('build: ' + url + ' lieferte kein WebAssembly (Magic falsch) - vermutlich die App-Shell.');
      return null;
    }
  }
  return { tag, dateien };
}

/* Die Office-Engine (DOCX/XLSX/PPTX) nach dist/ kopieren.
 *
 * Reihenfolge: lokal gebaute Engine schlaegt Download. Ein Release baut immer
 * selbst, damit das Release-Asset exakt die Engine dieses Commits traegt. */
async function copyOfficeWasm() {
  const base = 'office_wasm';
  const srcDir = process.env.OFFICE_WASM_DIR
    || path.join(root, 'office-wasm', 'dist');
  const files = [base + '.js', base + '_bg.wasm'];

  let heruntergeladen = null;

  if (!fs.existsSync(srcDir) || files.some((name) => !fs.existsSync(path.join(srcDir, name)))) {
    if (fs.existsSync(srcDir)) {
      if (required) {
        console.error('build: ' + srcDir + ' ist unvollstaendig.');
        process.exit(1);
      }
      console.warn('build: ' + srcDir + ' ist unvollstaendig.');
    }
    if (process.env.FEDERWERK_NO_WASM_DOWNLOAD !== '1') {
      heruntergeladen = await holeEngine(base);
    }
    if (!heruntergeladen) {
      if (required) {
        console.error('build: Office-Engine fehlt und liess sich nicht aus dem Release holen.');
        console.error('build: erwartet Build-Schritt: office-wasm/build.sh');
        process.exit(1);
      }
      console.warn('build: Office-Engine fehlt (' + srcDir + '), wird nicht ausgeliefert.');
      return;
    }
  }

  for (const name of files) {
    const bytes = heruntergeladen ? heruntergeladen.dateien[name] : fs.readFileSync(path.join(srcDir, name));
    fs.writeFileSync(path.join(dist, name), bytes);
    console.log('dist/' + name + ' (' + Math.round(bytes.length / 1024) + 'K)' + (heruntergeladen ? ' aus Release ' + heruntergeladen.tag : ''));
  }
  // Der MIME-Typ fuer .wasm ist Pflicht: sonst faellt der Browser auf
  // instantiate() mit ArrayBuffer zurueck (deutlich langsameres Starten).
  const add = [
    '/' + base + '_bg.wasm',
    '  Content-Type: application/wasm',
    '/' + base + '.js',
    '  Content-Type: text/javascript',
  ].join('\n');
  const target = path.join(dist, '_headers');
  const existing = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : '';
  if (!existing.includes('/' + base + '_bg.wasm')) {
    fs.writeFileSync(target, existing.replace(/\s*$/, '\n\n') + add + '\n', 'utf8');
    console.log('dist/_headers: ' + base + '-MIME ergaenzt');
  }
}

(async function main() {
  // The Matrix Rust crypto WASM must be emitted as a separate asset: esbuild
  // cannot inline the SDK's import.meta.url based WASM fetch reliably across
  // all supported static hosts. Keep the SDK bundle lazy-loaded by the UI.
  const matrixOut = path.join(dist, 'js', 'vendor', 'iserv-matrix');
  fs.mkdirSync(matrixOut, { recursive: true });
  require('esbuild').buildSync({
    absWorkingDir: root,
    entryPoints: [path.join(root, 'js', 'iserv-matrix-entry.js')],
    bundle: true, format: 'esm', platform: 'browser', target: 'es2022',
    outfile: path.join(matrixOut, 'matrix-sdk.js'),
    loader: { '.wasm': 'file' },
  });
  const cryptoPkg = path.join(root, 'node_modules', '@matrix-org', 'matrix-sdk-crypto-wasm');
  fs.mkdirSync(path.join(matrixOut, 'pkg'), { recursive: true });
  fs.copyFileSync(path.join(cryptoPkg, 'pkg', 'matrix_sdk_crypto_wasm_bg.wasm'),
    path.join(matrixOut, 'pkg', 'matrix_sdk_crypto_wasm_bg.wasm'));
  const matrixHeaders = path.join(dist, '_headers');
  const matrixRule = '/js/vendor/iserv-matrix/pkg/matrix_sdk_crypto_wasm_bg.wasm\n  Content-Type: application/wasm';
  const currentHeaders = fs.existsSync(matrixHeaders) ? fs.readFileSync(matrixHeaders, 'utf8') : '';
  if (!currentHeaders.includes(matrixRule.split('\n')[0])) fs.writeFileSync(matrixHeaders, currentHeaders.replace(/\s*$/, '\n\n') + matrixRule + '\n', 'utf8');
  await copyOfficeWasm();
  require('./artcraft-web')(dist);
  console.log('build: fertig.');
})().catch((e) => {
  console.error('build: ' + (e && e.stack ? e.stack : String(e)));
  process.exit(1);
});
