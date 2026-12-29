// scripts/updater-manifest.js – baut latest.json für das Desktop-Autoupdate
// aus den .sig-Dateien beider Desktop-Builds und bricht ab, wenn etwas fehlt.
// Bewusst nicht über tauri-action: dort schreiben Linux und Windows
// gleichzeitig in dieselbe Datei, und fehlende Signaturen sind nur eine Warnung.
//
// Die Schlüssel tragen das Präfix `confirm-` (siehe src-tauri/src/update.rs):
// Versionen bis 1.9.104 würden sonst ungefragt installieren und neu starten.
// Nutzung: TAG=v1.2.3 GITHUB_REPOSITORY=owner/repo \
//   node scripts/updater-manifest.js <Ordner mit .sig> <Assetnamen, je Zeile> > latest.json
const fs = require('node:fs');
const path = require('node:path');

const PACKAGES = {
  'confirm-linux-x86_64-appimage': '.AppImage',
  'confirm-linux-x86_64-deb': '.deb',
  'confirm-linux-x86_64-rpm': '.rpm',
  'confirm-windows-x86_64-msi': '.msi',
  'confirm-windows-x86_64-nsis': '-setup.exe',
};

// Minisign (Tauri verpackt die ganze Datei nochmals als Base64): Zeile 2 ist
// Algorithmus (2 Byte) + Schlüssel-ID (8 Byte) + Nutzdaten.
function keyId(encoded, payloadLength) {
  const line = Buffer.from(String(encoded || ''), 'base64').toString('utf8').split(/\r?\n/)[1] || '';
  const raw = Buffer.from(line, 'base64');
  return raw.length === 10 + payloadLength ? raw.subarray(2, 10).toString('hex') : null;
}

/* signatures: { 'Datei.deb.sig': Inhalt }, assets: Dateinamen am Release. */
function buildManifest({ tag, repository, pubkey, signatures, assets, date }) {
  if (!/^v\d+\.\d+\.\d+$/.test(tag)) throw new Error(`Ungültiger Tag '${tag}'`);
  const expected = keyId(pubkey, 32);
  if (!expected) throw new Error('Public Key in tauri.conf.json ist unlesbar');
  const version = tag.slice(1);
  const platforms = {};
  for (const [key, ending] of Object.entries(PACKAGES)) {
    const found = Object.keys(signatures).filter((name) => name.includes(version) && name.endsWith(ending + '.sig'));
    if (found.length !== 1) throw new Error(`${key}: ${found.length} passende Signaturen statt einer`);
    const file = found[0].slice(0, -'.sig'.length);
    const signature = signatures[found[0]].trim();
    const id = keyId(signature, 64);
    if (!id) throw new Error(`${key}: Signatur ist unlesbar`);
    if (id !== expected) throw new Error(`${key}: Signatur stammt von einem anderen Schlüssel`);
    if (!assets.includes(file)) throw new Error(`${key}: ${file} fehlt am Release`);
    platforms[key] = { signature, url: `https://github.com/${repository}/releases/download/${tag}/${encodeURIComponent(file)}` };
  }
  return { version, notes: `Federwerk ${version}`, pub_date: date, platforms };
}

if (require.main === module) {
  try {
    const [dir, assetList] = process.argv.slice(2);
    const signatures = {};
    for (const entry of fs.readdirSync(dir, { recursive: true })) {
      if (String(entry).endsWith('.sig')) signatures[path.basename(entry)] = fs.readFileSync(path.join(dir, entry), 'utf8');
    }
    const manifest = buildManifest({
      tag: process.env.TAG,
      repository: process.env.GITHUB_REPOSITORY,
      pubkey: require('../src-tauri/tauri.conf.json').plugins.updater.pubkey,
      signatures,
      assets: fs.readFileSync(assetList, 'utf8').split(/\r?\n/),
      date: new Date().toISOString(),
    });
    process.stdout.write(JSON.stringify(manifest, null, 2) + '\n');
  } catch (error) {
    console.error(`::error::latest.json: ${error.message}`);
    process.exit(1);
  }
}
module.exports = { buildManifest, PACKAGES };
