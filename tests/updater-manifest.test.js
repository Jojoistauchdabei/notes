const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { buildManifest, PACKAGES } = require('../scripts/updater-manifest');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8').replace(/\r\n/g, '\n');
const minisign = (id, length) => Buffer.from('untrusted comment: test\n'
  + Buffer.concat([Buffer.from('ED'), Buffer.from(id, 'hex'), Buffer.alloc(length, 7)]).toString('base64')
  + '\n').toString('base64');
const ID = '0102030405060708';
const FILES = ['Federwerk_2.3.4_amd64.AppImage', 'Federwerk_2.3.4_amd64.deb', 'Federwerk-2.3.4-1.x86_64.rpm',
  'Federwerk_2.3.4_x64_en-US.msi', 'Federwerk_2.3.4_x64-setup.exe'];
const input = () => ({
  tag: 'v2.3.4', repository: 'example/notes', pubkey: minisign(ID, 32), date: '2026-12-29T00:00:00Z',
  assets: [...FILES, 'apps.json'],
  signatures: Object.fromEntries(FILES.map((file) => [file + '.sig', minisign(ID, 64) + '\n'])),
});

describe('Desktop-Autoupdate: latest.json', () => {
  it('beschreibt alle fünf Pakete mit Version, URL und Signatur', () => {
    const manifest = buildManifest(input());
    assert.equal(manifest.version, '2.3.4');
    assert.deepEqual(Object.keys(manifest.platforms), Object.keys(PACKAGES));
    assert.deepEqual(manifest.platforms['confirm-windows-x86_64-nsis'], {
      signature: minisign(ID, 64),
      url: 'https://github.com/example/notes/releases/download/v2.3.4/Federwerk_2.3.4_x64-setup.exe',
    });
  });

  it('bietet alten Versionen ohne Rückfrage nichts an', () => {
    // Bis 1.9.104 sucht die App `{os}-{arch}-{paket}` und `{os}-{arch}`.
    for (const key of Object.keys(buildManifest(input()).platforms)) assert.match(key, /^confirm-/);
  });

  it('bricht bei fehlenden, doppelten oder falschen Angaben ab', () => {
    const cases = [
      [(i) => { delete i.signatures[FILES[1] + '.sig']; }, /linux-x86_64-deb: 0 passende/],
      [(i) => { i.signatures = {}; }, /0 passende/],
      [(i) => { i.signatures['Federwerk_2.3.4_arm64.deb.sig'] = minisign(ID, 64); }, /2 passende/],
      [(i) => { i.signatures[FILES[3] + '.sig'] = 'kaputt'; }, /msi: Signatur ist unlesbar/],
      [(i) => { i.signatures[FILES[4] + '.sig'] = minisign('ffffffffffffffff', 64); }, /anderen Schlüssel/],
      [(i) => { i.assets = i.assets.filter((name) => name !== FILES[0]); }, /AppImage fehlt am Release/],
      [(i) => { i.tag = 'v2.3.5'; }, /0 passende/],
      [(i) => { i.tag = 'latest'; }, /Ungültiger Tag/],
      [(i) => { i.pubkey = ''; }, /Public Key/],
    ];
    for (const [change, expected] of cases) {
      const broken = input();
      change(broken);
      assert.throws(() => buildManifest(broken), expected);
    }
  });

  it('Aufruf in der CI: fehlende Signaturen färben den Lauf rot', (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-sig-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.writeFileSync(path.join(dir, 'assets.txt'), FILES.join('\n'));
    const run = () => spawnSync(process.execPath, [path.join(root, 'scripts/updater-manifest.js'), dir, path.join(dir, 'assets.txt')],
      { encoding: 'utf8', env: { ...process.env, TAG: 'v2.3.4', GITHUB_REPOSITORY: 'example/notes' } });
    const empty = run();
    assert.equal(empty.status, 1);
    assert.match(empty.stderr, /::error::latest\.json/);
    // Mit der Schlüssel-ID des echten Public Keys, in Unterordnern wie im Artefakt.
    const { pubkey } = JSON.parse(read('src-tauri/tauri.conf.json')).plugins.updater;
    const id = Buffer.from(Buffer.from(pubkey, 'base64').toString().split('\n')[1], 'base64').subarray(2, 10).toString('hex');
    fs.mkdirSync(path.join(dir, 'bundle', 'deb'), { recursive: true });
    for (const file of FILES) fs.writeFileSync(path.join(dir, 'bundle', 'deb', file + '.sig'), minisign(id, 64));
    const ok = run();
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(Object.keys(JSON.parse(ok.stdout).platforms).length, 5);
  });

  it('App und Manifest benutzen dieselben Schlüssel', () => {
    const rust = [...read('src-tauri/src/update.rs').matchAll(/Some\("(confirm-[^"]+)"\)/g)].map((m) => m[1]);
    assert.deepEqual(rust.sort(), Object.keys(PACKAGES).sort());
  });

  it('CI signiert die Pakete und baut das Manifest nach beiden Desktop-Builds', () => {
    assert.equal(JSON.parse(read('src-tauri/tauri.updater.conf.json')).bundle.createUpdaterArtifacts, true);
    const jobs = read('.github/workflows/tauri.yml').split(/^  (?=[a-z][a-z-]*:\s*$)/m);
    const desktop = jobs.find((job) => job.startsWith('desktop:'));
    assert.match(desktop, /args: .*--config src-tauri\/tauri\.updater\.conf\.json/);
    assert.match(desktop, /includeUpdaterJson: false/);
    assert.match(desktop, /if-no-files-found: error/);
    const manifest = jobs.find((job) => job.startsWith('updater-manifest:'));
    assert.ok(manifest, 'updater-manifest vorhanden');
    assert.match(manifest, /needs: \[version, desktop\]/);
    assert.match(manifest, /gh release upload "\$TAG" latest\.json --clobber/);
  });
});
