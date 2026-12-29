const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { checkManifest } = require('../scripts/check-updater-manifest');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const minisign = (id, length) => Buffer.from('untrusted comment: test\n'
  + Buffer.concat([Buffer.from('ED'), Buffer.from(id, 'hex'), Buffer.alloc(length, 7)]).toString('base64')
  + '\n').toString('base64');
const ID = '0102030405060708';
const options = { tag: 'v2.3.4', repository: 'example/notes', pubkey: minisign(ID, 32) };
const entry = (file, id = ID) => ({
  url: `https://github.com/example/notes/releases/download/v2.3.4/${file}`, signature: minisign(id, 64),
});
const good = () => ({
  version: '2.3.4',
  platforms: { 'linux-x86_64': entry('a.AppImage'), 'windows-x86_64': entry('a.msi'), 'windows-x86_64-nsis': entry('a.exe') },
});

describe('Desktop-Autoupdate: latest.json', () => {
  it('akzeptiert ein vollständiges Manifest', () => {
    assert.deepEqual(checkManifest(good(), options), []);
  });

  it('meldet fehlende Plattformen, falsche Version, URL und Signatur', () => {
    const cases = [
      [(m) => { delete m.platforms['linux-x86_64']; }, /linux-x86_64 fehlt/],
      [(m) => { delete m.platforms['windows-x86_64']; }, /windows-x86_64 fehlt/],
      [(m) => { m.version = '2.3.3'; }, /Version/],
      [(m) => { m.platforms['linux-x86_64'].url = m.platforms['linux-x86_64'].url.replace('v2.3.4', 'v2.3.3'); }, /URL/],
      [(m) => { m.platforms['windows-x86_64-nsis'].signature = ''; }, /nsis: Signatur fehlt/],
      [(m) => { m.platforms['windows-x86_64'] = entry('a.msi', 'ffffffffffffffff'); }, /anderen Schlüssel/],
    ];
    for (const [change, expected] of cases) {
      const manifest = good();
      change(manifest);
      const errors = checkManifest(manifest, options);
      assert.equal(errors.length, 1, errors.join('; '));
      assert.match(errors[0], expected);
    }
    assert.ok(checkManifest({}, options).length >= 3);
  });

  it('kann den echten Public Key lesen', () => {
    const { pubkey } = JSON.parse(read('src-tauri/tauri.conf.json')).plugins.updater;
    assert.ok(!checkManifest(good(), { ...options, pubkey }).some((e) => /unlesbar/.test(e)));
  });

  it('bricht ohne latest.json mit Fehler ab', () => {
    const res = spawnSync(process.execPath, [path.join(root, 'scripts/check-updater-manifest.js'),
      path.join(os.tmpdir(), 'fw-gibt-es-nicht', 'latest.json')], { encoding: 'utf8' });
    assert.equal(res.status, 1);
    assert.match(res.stderr, /latest\.json fehlt/);
  });

  it('CI erzeugt Updater-Signaturen und prüft das Manifest nach beiden Desktop-Builds', () => {
    const conf = JSON.parse(read('src-tauri/tauri.updater.conf.json'));
    assert.equal(conf.bundle.createUpdaterArtifacts, true);
    const wf = read('.github/workflows/tauri.yml').replace(/\r\n/g, '\n');
    const jobs = wf.split(/^  (?=[a-z][a-z-]*:\s*$)/m);
    const desktop = jobs.find((job) => job.startsWith('desktop:'));
    assert.match(desktop, /args: .*--config src-tauri\/tauri\.updater\.conf\.json/);
    const check = jobs.find((job) => job.startsWith('updater-check:'));
    assert.ok(check, 'updater-check vorhanden');
    assert.match(check, /needs: \[version, desktop\]/);
    assert.match(check, /node scripts\/check-updater-manifest\.js/);
  });
});
