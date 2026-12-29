// scripts/check-updater-manifest.js – prüft latest.json eines Releases.
// tauri-action überspringt das Manifest ohne Signaturen nur mit einer Warnung;
// der Lauf bleibt grün und die Desktop-Apps finden nie ein Update. Dieses
// Skript macht daraus einen roten Release-Lauf.
// Nutzung: TAG=v1.2.3 GITHUB_REPOSITORY=owner/repo node scripts/check-updater-manifest.js latest.json
const fs = require('node:fs');

const PLATFORMS = ['linux-x86_64', 'windows-x86_64'];

// Minisign (Tauri verpackt die ganze Datei nochmals als Base64): Zeile 2 ist
// Algorithmus (2 Byte) + Schlüssel-ID (8 Byte) + Nutzdaten.
function keyId(encoded, payloadLength) {
  const line = Buffer.from(String(encoded || ''), 'base64').toString('utf8').split(/\r?\n/)[1] || '';
  const raw = Buffer.from(line, 'base64');
  return raw.length === 10 + payloadLength ? raw.subarray(2, 10).toString('hex') : null;
}

function checkManifest(manifest, { tag, repository, pubkey }) {
  const errors = [];
  const expected = keyId(pubkey, 32);
  if (!expected) errors.push('Public Key in tauri.conf.json ist unlesbar');
  const version = String((manifest && manifest.version) || '').replace(/^v/, '');
  if (version !== tag.replace(/^v/, '')) errors.push(`Version '${version}' passt nicht zu ${tag}`);
  const platforms = (manifest && manifest.platforms) || {};
  for (const name of PLATFORMS) {
    if (!platforms[name]) errors.push(`${name} fehlt`);
  }
  const base = `https://github.com/${repository}/releases/download/${tag}/`;
  for (const [name, entry] of Object.entries(platforms)) {
    if (!String((entry && entry.url) || '').startsWith(base)) errors.push(`${name}: URL gehört nicht zu ${tag}`);
    const id = keyId(entry && entry.signature, 64);
    if (!id) errors.push(`${name}: Signatur fehlt oder ist unlesbar`);
    else if (expected && id !== expected) errors.push(`${name}: Signatur stammt von einem anderen Schlüssel`);
  }
  return errors;
}

if (require.main === module) {
  const file = process.argv[2];
  if (!file || !fs.existsSync(file)) {
    console.error('::error::latest.json fehlt am Release – Desktop-Autoupdate findet keine Updates.');
    process.exit(1);
  }
  const conf = require('../src-tauri/tauri.conf.json');
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  const errors = checkManifest(manifest, {
    tag: process.env.TAG, repository: process.env.GITHUB_REPOSITORY, pubkey: conf.plugins.updater.pubkey,
  });
  for (const error of errors) console.error(`::error::latest.json: ${error}`);
  if (errors.length) process.exit(1);
  console.log(`latest.json OK: ${Object.keys(manifest.platforms).join(', ')}`);
}
module.exports = { checkManifest };
