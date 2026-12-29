// scripts/sync-version.js – hält package.json, manifest.webmanifest,
// src-tauri/tauri.conf.json und src-tauri/Cargo.toml auf derselben Version.
// Nutzung: VERSION=1.7.3 npm run sync-version  (oder ohne Env: nimmt package.json)
// Die CI (tauri.yml) macht dasselbe pro Release-Tag automatisch.
const fs = require('fs');

const version = (process.env.VERSION || JSON.parse(fs.readFileSync('package.json', 'utf8')).version).replace(/^v/, '');
if (!/^\d+\.\d+\.\d+$/.test(version)) {
  console.error(`Ungültige Version '${version}' (erwartet MAJOR.MINOR.PATCH).`);
  process.exit(1);
}

// Formatierung erhalten: nur die Versionsstelle ersetzen statt neu zu serialisieren.
function patch(file, re) {
  const raw = fs.readFileSync(file, 'utf8');
  if (file.endsWith('.json') || file.endsWith('.webmanifest')) JSON.parse(raw);
  if (!re.test(raw)) {
    console.error(`${file}: keine Versionsangabe gefunden.`);
    process.exit(1);
  }
  fs.writeFileSync(file, raw.replace(re, `$1${version}$2`));
}

for (const file of ['package.json', 'manifest.webmanifest', 'src-tauri/tauri.conf.json']) {
  patch(file, /("version"\s*:\s*")[^"]*(")/);
}
// Sichtbarer Versions-Tag in index.html (nur Versionsnummer, BUILD-Datum bleibt)
patch('index.html', /(<span class="version-tag"[^>]*>v)\d+\.\d+\.\d+()/);
patch('src-tauri/Cargo.toml', /^(version = ").*(")$/m);
console.log(`Version auf ${version} synchronisiert.`);
