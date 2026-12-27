// tests/tauri-release.test.js – prüft das Tauri-Releasegerüst:
// Versionssync, Updater-Konfiguration, Datei-Referenzen, Workflow-Trigger.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

function iosJob(wf) {
  const marker = '\n  ios:\n';
  const start = wf.indexOf(marker);
  assert.ok(start >= 0, 'ios-Job vorhanden');
  const job = wf.slice(start + 1);
  const next = job.slice(marker.length - 2).search(/^  [a-z][a-z-]*:\s*$/m);
  return next < 0 ? job : job.slice(0, marker.length - 2 + next);
}

function stepBlock(job, name) {
  const lines = job.split('\n');
  const start = lines.findIndex((line) => line.trim() === `- name: ${name}`);
  assert.ok(start >= 0, `Step fehlt: ${name}`);
  let end = start + 1;
  while (end < lines.length && !/^      - name: /.test(lines[end])) end++;
  return lines.slice(start, end).join('\n');
}

function runScript(step) {
  const lines = step.split('\n');
  const start = lines.findIndex((line) => /^\s+run: \|\s*$/.test(line));
  assert.ok(start >= 0, 'run-Skript vorhanden');
  const indent = lines[start + 1].match(/^(\s*)/)[1].length;
  const out = [];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === '') {
      out.push('');
      continue;
    }
    if (line.match(/^(\s*)/)[1].length < indent) break;
    out.push(line.slice(indent));
  }
  return out.join('\n').replace(/\n+$/, '') + '\n';
}

describe('Tauri-Releasegerüst', () => {
  it('Versionen sind synchron (package.json, Manifest, tauri.conf.json, Cargo.toml)', () => {
    const pkg = JSON.parse(read('package.json'));
    const manifest = JSON.parse(read('manifest.webmanifest'));
    const conf = JSON.parse(read('src-tauri/tauri.conf.json'));
    const cargo = read('src-tauri/Cargo.toml');
    const m = cargo.match(/^version = "([^"]+)"/m);
    assert.match(pkg.version, /^\d+\.\d+\.\d+$/, 'package.json-Version');
    assert.equal(manifest.version, pkg.version, 'manifest.webmanifest');
    assert.equal(conf.version, pkg.version, 'tauri.conf.json');
    assert.ok(m, 'Cargo.toml enthält version');
    assert.equal(m[1], pkg.version, 'Cargo.toml');
  });

  it('Updater zeigt auf GitHub-Releases + Public Key ist gesetzt', () => {
    const conf = JSON.parse(read('src-tauri/tauri.conf.json'));
    const updater = conf.plugins && conf.plugins.updater;
    assert.ok(updater && updater.active, 'updater.active');
    assert.ok(
      (updater.endpoints || []).some((u) => u.includes('releases/latest/download/latest.json')),
      'Updater-Endpoint latest.json'
    );
    assert.ok(updater.pubkey && updater.pubkey.length > 50, 'Updater-Public-Key gesetzt');
  });

  it('Bundle-Icons existieren, Identifier ist gesetzt', () => {
    const conf = JSON.parse(read('src-tauri/tauri.conf.json'));
    assert.match(conf.identifier || '', /\./, 'identifier');
    for (const icon of conf.bundle.icon || []) {
      assert.ok(fs.existsSync(path.join(root, 'src-tauri', icon)), `Icon fehlt: ${icon}`);
    }
    assert.ok(fs.existsSync(path.join(root, 'src-tauri/src/lib.rs')), 'src/lib.rs');
    assert.ok(fs.existsSync(path.join(root, 'src-tauri/src/main.rs')), 'src/main.rs');
    assert.ok(fs.existsSync(path.join(root, 'src-tauri/capabilities/default.json')), 'capabilities');
  });

  it('Linux-Bundle nutzt gültigen appimage-Key', () => {
    const conf = JSON.parse(read('src-tauri/tauri.conf.json'));
    const linux = (conf.bundle && conf.bundle.linux) || {};
    assert.ok(linux.appimage && typeof linux.appimage === 'object', 'linux.appimage gesetzt');
    assert.equal('appImage' in linux, false, 'kein ungültiger linux.appImage-Key');
  });

  it('js/updater.js ist eingebunden (index.html + sw.js offline)', () => {
    assert.ok(fs.existsSync(path.join(root, 'js/updater.js')), 'js/updater.js');
    assert.ok(read('index.html').includes('js/updater.js'), 'index.html referenziert updater.js');
    assert.ok(read('sw.js').includes('js/updater.js'), 'sw.js cacht updater.js');
  });

  it('tauri.yml: Release-Trigger + alle Paketformate (deb/AppImage/rpm/Windows/APK)', () => {
    const wf = read('.github/workflows/tauri.yml');
    assert.ok(wf.includes('published'), 'läuft bei published Releases');
    assert.ok(!/^  push:/m.test(wf), 'kein Push-Trigger (kein Release pro Commit)');
    assert.ok(wf.includes('workflow_call'), 'wiederverwendbar für auto-release.yml');
    assert.ok(wf.includes('inputs.tag'), 'Tag-Auflösung nutzt inputs.tag (Call-Pfad)');
    assert.ok(wf.includes('tauri-action@v0'), 'existierende tauri-action-Version (v0)');
    assert.ok(!wf.includes('tauri-action@v2'), 'keine nichtexistente tauri-action@v2');
    for (const needle of ['deb', 'AppImage', 'rpm', 'windows', 'apk', 'latest.json', 'TAURI_SIGNING_PRIVATE_KEY', 'minisign']) {
      assert.ok(wf.toLowerCase().includes(needle.toLowerCase()), `Workflow enthält ${needle}`);
    }
  });

  it('Desktop-, Android- und iOS-Release installieren Build-Abhängigkeiten vor dem Frontend-Build', () => {
    const wf = read('.github/workflows/tauri.yml');
    const jobs = wf.split(/^  (?=[a-z][a-z-]*:\s*$)/m);
    for (const platform of ['desktop', 'android', 'ios']) {
      const job = jobs.find((block) => block.startsWith(platform + ':'));
      assert.ok(job, `${platform}: Job vorhanden`);
      const setup = job.indexOf('uses: actions/setup-node@');
      const install = job.indexOf('run: npm ci --include=dev');
      const build = job.indexOf('run: npm run release-web');
      assert.ok(setup >= 0 && install > setup && build > install,
        `${platform}: lockfile-gebundene Build-Abhängigkeiten vor release-web installieren`);
    }
  });

  it('dist/ ist Build-Artefakt: ignoriert, nicht eingecheckt, Web-ZIP im Release', () => {
    const ignore = read('.gitignore');
    assert.ok(/^dist\/$/m.test(ignore), '.gitignore ignoriert dist/');
    const release = read('.github/workflows/release.yml');
    assert.ok(release.includes('npm run release-web'), 'release.yml baut + stempelt dist/ frisch');
    assert.ok(release.includes('-web.zip'), 'release.yml hängt Web-ZIP ans Release');
    assert.ok(release.includes('gh release upload'), 'release.yml lädt ZIP hoch');
    const auto = read('.github/workflows/auto-release.yml');
    assert.ok(auto.includes('npm run release-web'), 'auto-release.yml baut + stempelt dist/ frisch');
    assert.ok(auto.includes('-web.zip'), 'auto-release.yml lädt Web-ZIP hoch');
    assert.ok(auto.includes('uses: ./.github/workflows/tauri.yml'), 'auto-release.yml ruft Tauri-Workflow auf');
  });

  it('auto-release.yml: jeder Main-Push legt ein Release an (Auto-Patch-Bump, Opt-out)', () => {
    const auto = read('.github/workflows/auto-release.yml');
    assert.ok(/^  push:/m.test(auto), 'Push-Trigger vorhanden');
    assert.ok(!auto.includes('[release]'), 'kein [release]-Marker mehr nötig');
    assert.ok(auto.includes('[skip release]'), 'Opt-out per [skip release]');
    assert.ok(auto.includes('hochzählen') || auto.includes('v[2]++') || auto.includes('v[2]++;'), 'Auto-Patch-Bump bei belegtem Tag');
  });

  it('Versions-Injektion: release-web stempelt dist/ (Anzeige, Manifest, SW-Cache)', () => {
    const pkg = JSON.parse(read('package.json'));
    assert.ok(pkg.scripts['release-web'].includes('inject-version'), 'release-web nutzt inject-version.js');
    const conf = JSON.parse(read('src-tauri/tauri.conf.json'));
    assert.equal(conf.build.beforeBuildCommand, 'npm run release-web', 'Tauri baut mit Stempelung');
    const { execFileSync } = require('node:child_process');
    const os = require('node:os');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-inject-'));
    const d = path.join(tmp, 'dist');
    fs.mkdirSync(d);
    fs.writeFileSync(path.join(d, 'index.html'), read('index.html'));
    fs.writeFileSync(path.join(d, 'manifest.webmanifest'), '{"version": "0.0.0"}');
    fs.writeFileSync(path.join(d, 'sw.js'), "const CACHE = 'federwerk-v0.0.0';");
    execFileSync('node', [path.join(root, 'scripts/inject-version.js')], {
      env: { ...process.env, VERSION: '9.9.9', DIST_DIR: d },
    });
    assert.ok(fs.readFileSync(path.join(d, 'index.html'), 'utf8').includes('>v9.9.9 · BUILD '), 'version-tag gestempelt');
    assert.ok(fs.readFileSync(path.join(d, 'index.html'), 'utf8').includes('id="settingsBuild">v9.9.9</span>'));
    assert.equal(JSON.parse(fs.readFileSync(path.join(d, 'manifest.webmanifest'), 'utf8')).version, '9.9.9', 'manifest gestempelt');
    assert.ok(fs.readFileSync(path.join(d, 'sw.js'), 'utf8').includes("'federwerk-v9.9.9'"), 'sw-cache gestempelt');
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('Build-Skript ist plattformübergreifend (kein rm/cp/mkdir/find-Shell-Mix)', () => {
    const pkg = JSON.parse(read('package.json'));
    // Nicht auf einen festen Dateinamen festnageln: "build" ist inzwischen ein
    // Wrapper (scripts/build.js), der scripts/build-dist.js aufruft und danach
    // das Office-WASM nach dist/ kopiert. Geprueft wird die Absicht des Tests:
    // ein Node-Skript, kein Shell-Mix -- und dass der Wrapper wirklich den
    // eigentlichen Build aufruft.
    assert.match(pkg.scripts.build, /^node scripts\/build[\w-]*\.js$/,
      'build nutzt ein node-basiertes Skript');
    assert.ok(!/\b(rm|cp|mkdir|find|cat|sed|awk)\b/.test(pkg.scripts.build),
      'kein Shell-Werkzeug im build-Skript');
    // Der Wrapper muss build-dist.js einbinden, sonst baut er nichts.
    const wrapper = read('scripts/build.js');
    assert.ok(wrapper.includes('build-dist.js'), 'build.js ruft scripts/build-dist.js auf');
  });

  it('tauri.yml: Windows-sicher + Android ohne Fremd-Action', () => {
    const wf = read('.github/workflows/tauri.yml');
    assert.ok(wf.includes('shell: bash'), 'Bash-Shell gegen PowerShell-Quoting');
    assert.ok(wf.includes('npm run sync-version'), 'Versionssync über Skript');
    assert.ok(!wf.includes('setup-android'), 'kein setup-android (vorinstalliertes SDK)');
    assert.ok(wf.includes('ANDROID_SDK_ROOT'), 'nutzt vorinstalliertes Android-SDK');
    assert.ok(wf.includes('npm run release-web'), 'Frontend mit Versionsstempel');
  });

  it('Größe/Speed: Release-Profil gestrippt, Split-APKs, Rust-Cache', () => {
    const cargo = read('src-tauri/Cargo.toml');
    assert.ok(/\[profile\.release\]/m.test(cargo), 'Release-Profil vorhanden');
    assert.ok(/^\s*strip\s*=\s*true/m.test(cargo), 'Symbole gestrippt (kleinere Binaries)');
    assert.ok(/^\s*panic\s*=\s*"abort"/m.test(cargo), 'panic=abort (kleiner)');
    const wf = read('.github/workflows/tauri.yml');
    assert.ok(wf.includes('--split-per-abi'), 'pro-ABI-APKs statt Universal-Fett-APK');
    assert.ok(wf.includes('Swatinem/rust-cache'), 'Rust-Cache für schnelle CI-Builds');
    assert.ok(!wf.includes('rustup toolchain install'), 'kein manueller Toolchain-Reinstall');
  });

  it('Mobil schlank: Updater/Prozess nur auf Desktop, eigene Capabilities', () => {
    const lib = read('src-tauri/src/lib.rs');
    assert.ok(lib.includes('#[cfg(desktop)]'), 'Desktop-Gating in lib.rs');
    assert.ok(/cfg\(desktop\)\][\s\S]{0,160}\.plugin\(tauri_plugin_updater/.test(lib), 'Updater nur Desktop');
    assert.ok(/cfg\(desktop\)\][\s\S]{0,160}\.plugin\(tauri_plugin_process/.test(lib), 'Prozess nur Desktop');
    assert.ok(fs.existsSync(path.join(root, 'src-tauri/capabilities/mobile.json')), 'mobile.json');
    const mobile = JSON.parse(read('src-tauri/capabilities/mobile.json'));
    const perms = (mobile.permissions || []).join(' ');
    assert.ok(!perms.includes('updater:'), 'keine Updater-Rechte mobil');
    assert.ok(!perms.includes('process:'), 'keine Prozess-Rechte mobil');
    const def = JSON.parse(read('src-tauri/capabilities/default.json'));
    assert.ok((def.platforms || []).includes('linux'), 'default.json auf Desktop begrenzt');
  });

  it('iOS-Cache: Toolchain-/Image-Probe partitioniert vor dem rust-cache', () => {
    const wf = read('.github/workflows/tauri.yml');
    const job = iosJob(wf);
    const probeName = 'Xcode- und iOS-SDK-Probe (Cache-Partition)';
    const probe = stepBlock(job, probeName);
    const cache = stepBlock(job, 'Rust-Build-Cache (iOS)');
    assert.ok(job.indexOf(probe) < job.indexOf(cache), 'Probe läuft vor dem Cache-Restore');
    assert.ok(job.indexOf(probe) < job.indexOf('uses: Swatinem/rust-cache@v2'));
    assert.ok(probe.includes('xcodebuild -version'), 'fragt den aktiven Xcode ab');
    assert.ok(probe.includes('xcode-select -p'), 'erfasst das aktive Developer-Verzeichnis');
    assert.ok(probe.includes('xcrun --sdk iphoneos --show-sdk-version'), 'fragt das aktive SDK ab');
    assert.ok(probe.includes('xcrun --sdk iphoneos --show-sdk-build-version'));
    assert.ok(probe.includes('xcrun --sdk iphoneos --show-sdk-path'));
    assert.ok(probe.includes('ImageOS') && probe.includes('ImageVersion'), 'erfasst das Runner-Image');
    assert.ok(probe.includes('test "${sdk%%.*}" -ge 26'), 'behält die SDK-Mindestversion');
    assert.ok(!probe.includes('/Applications/Xcode'), 'keine fest verdrahteten Xcode-Pfade');

    const envLine = cache.match(/^\s+env-vars:\s*(.+)$/m);
    assert.ok(envLine, 'rust-cache erhält env-vars');
    assert.ok(cache.includes('prefix-key: v0-rust-ios-toolchain'), 'neuer Cache-Namensraum ohne Alt-Fallback');
    assert.ok(cache.includes('shared-key: ios'));
    const names = envLine[1].trim().split(/\s+/);
    for (const key of [
      'IOS_CACHE_XCODE_VERSION',
      'IOS_CACHE_XCODE_BUILD',
      'IOS_CACHE_XCODE_DEVELOPER_DIR',
      'IOS_CACHE_SDK_VERSION',
      'IOS_CACHE_SDK_BUILD',
      'IOS_CACHE_SDK_PATH',
      'IOS_CACHE_RUNNER_IMAGE',
    ]) {
      assert.ok(names.includes(key), `env-vars enthält ${key}`);
      assert.ok(probe.includes(`echo "${key}=`), `Probe exportiert ${key}`);
    }
  });

  it('iOS-Cache-Probe erzeugt je Toolchain/Image eigene Schlüsselwerte', () => {
    const job = iosJob(read('.github/workflows/tauri.yml'));
    const probe = runScript(stepBlock(job, 'Xcode- und iOS-SDK-Probe (Cache-Partition)'));
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-ios-probe-'));
    try {
      const bin = path.join(tmp, 'bin');
      fs.mkdirSync(bin);
      const stub = (name, script) => {
        const file = path.join(bin, name);
        fs.writeFileSync(file, script, { mode: 0o755 });
      };
      stub('xcodebuild', '#!/bin/sh\nprintf \'%s\\n\' "$STUB_XCODE_VERSION"\n');
      stub('xcode-select', '#!/bin/sh\necho "$STUB_XCODE_DEVELOPER_DIR"\n');
      stub('sw_vers', '#!/bin/sh\ncase "$1" in -productName) echo macOS ;; -buildVersion) echo 99Z1 ;; esac\n');
      stub('xcrun', [
        '#!/bin/sh',
        'case "$*" in',
        '  *--show-sdk-build-version*) printf \'%s\\n\' "$STUB_SDK_BUILD" ;;',
        '  *--show-sdk-version*) printf \'%s\\n\' "$STUB_SDK_VERSION" ;;',
        '  *--show-sdk-path*) printf \'%s\\n\' "$STUB_SDK_PATH" ;;',
        '  *) echo "unerwartete xcrun-Argumente: $*" >&2; exit 2 ;;',
        'esac',
      ].join('\n') + '\n');
      const baseEnv = {
        STUB_XCODE_VERSION: 'Xcode 26.6\nBuild version 17F100',
        STUB_XCODE_DEVELOPER_DIR: '/Applications/Xcode_26.6.app/Contents/Developer',
        STUB_SDK_VERSION: '26.5',
        STUB_SDK_BUILD: '23F79',
        STUB_SDK_PATH: '/Applications/Xcode_26.6.app/Contents/Developer/Platforms/iPhoneOS.platform/Developer/SDKs/iPhoneOS26.5.sdk',
        ImageOS: 'macos26',
        ImageVersion: '20261201.1',
      };
      const probeRun = (overrides = {}) => {
        const envFile = path.join(tmp, `gh-env-${Math.random().toString(16).slice(2)}`);
        const res = spawnSync('bash', ['-c', probe], {
          cwd: tmp,
          env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, GITHUB_ENV: envFile, ...baseEnv, ...overrides },
          encoding: 'utf8',
        });
        const written = fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf8') : '';
        return { ...res, written };
      };
      const first = probeRun();
      assert.equal(first.status, 0, first.stderr);
      assert.match(first.stdout, /iPhoneOS SDK 26\.5 \(23F79\)/);
      assert.match(first.stderr || '', /^$/);
      for (const expected of [
        'IOS_CACHE_XCODE_VERSION=Xcode 26.6',
        'IOS_CACHE_XCODE_BUILD=17F100',
        'IOS_CACHE_XCODE_DEVELOPER_DIR=/Applications/Xcode_26.6.app/Contents/Developer',
        'IOS_CACHE_SDK_VERSION=26.5',
        'IOS_CACHE_SDK_BUILD=23F79',
        `IOS_CACHE_SDK_PATH=${baseEnv.STUB_SDK_PATH}`,
        'IOS_CACHE_RUNNER_IMAGE=macos26-20261201.1',
      ]) {
        assert.ok(first.written.split('\n').includes(expected), `exportiert ${expected}`);
      }
      const second = probeRun({
        STUB_XCODE_VERSION: 'Xcode 26.7\nBuild version 17G200',
        STUB_SDK_VERSION: '26.6',
        STUB_SDK_BUILD: '23G90',
        ImageVersion: '20261215.2',
      });
      assert.equal(second.status, 0, second.stderr);
      assert.notEqual(second.written, first.written, 'andere Toolchain erzeugt andere Cache-Partition');
      const oldSdk = probeRun({ STUB_SDK_VERSION: '25.4' });
      assert.notEqual(oldSdk.status, 0, 'SDK < 26 wird weiterhin abgelehnt');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('iOS-Artefaktsuche ist bei fehlendem Build-Verzeichnis sicher', () => {
    const job = iosJob(read('.github/workflows/tauri.yml'));
    const collect = stepBlock(job, 'Unsigned-iOS-Artefakte einsammeln');
    const upload = stepBlock(job, 'Unsigned-iOS-Artefakte hochladen');
    const publish = stepBlock(job, 'IPA und passendes Update-Manifest veröffentlichen');
    assert.match(upload, /if-no-files-found:\s*warn/, 'Upload warnt statt abzubrechen');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-ios-artifacts-'));
    try {
      fs.mkdirSync(path.join(tmp, 'runner-temp'));
      const run = (step) => spawnSync('bash', ['-c', runScript(step)], {
        cwd: tmp,
        env: { ...process.env, RUNNER_TEMP: path.join(tmp, 'runner-temp'), TAG: 'v1.2.3' },
        encoding: 'utf8',
      });
      const collectRes = run(collect);
      assert.equal(collectRes.status, 0, collectRes.stderr);
      assert.match(collectRes.stdout, /Kein iOS-Buildverzeichnis vorhanden/);
      const publishRes = run(publish);
      assert.equal(publishRes.status, 0, publishRes.stderr);
      assert.match(publishRes.stdout + publishRes.stderr, /::warning::.*Kein IPA/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Android trägt Federwerk-Logo (kein Tauri-Standard im APK)', () => {
    // Regressionstest: `android init` erzeugt ein frisches gen-Projekt mit
    // Tauri-Standard-Icons – die CI muss danach `tauri icon` laufen lassen,
    // sonst zeigt das APK das Tauri-Logo statt unseres Logos.
    const wf = read('.github/workflows/tauri.yml');
    assert.ok(wf.includes('android init'), 'Android-Init vorhanden');
    const initPos = wf.indexOf('android init');
    const iconPos = wf.indexOf('tauri-apps/cli icon');
    assert.ok(iconPos > initPos, '`tauri icon` läuft nach `android init` (gen-Icons überschreiben)');
    assert.ok(wf.includes('src-tauri/icons/icon.png'), 'Icon-Quelle ist unser Federwerk-Icon');
    // Adaptive-Icon-Hintergrund: Ecken des Foregrounds sind transparent –
    // Marken-Dunkelbraun statt Weiß (sonst weiße Ecken ums dunkle Icon).
    const bg = read('src-tauri/icons/android/values/ic_launcher_background.xml');
    assert.ok(bg.includes('#2a1a0e'), 'Launcher-Hintergrund ist Marken-Dunkelbraun');
    assert.ok(!bg.includes('#fff'), 'kein Weiß-Hintergrund');
  });
});

describe('iOS release manifest', () => {
  const { manifestForRelease } = require('../scripts/ios-manifest');
  const template = require('../apps.json');
  it('uses the uploaded IPA size, tag and repository in both version formats', () => {
    const tag = 'v2.3.4';
    const result = manifestForRelease(template, tag, 'example/notes', 12345, '2026-12-27T00:00:00Z');
    const app = result.apps[0];
    for (const entry of [app, app.versions[0]]) {
      assert.equal(entry.version, '2.3.4');
      assert.equal(entry.size, 12345);
      assert.equal(entry.downloadURL, 'https://github.com/example/notes/releases/download/v2.3.4/Federwerk.ipa');
    }
    assert.equal(result.news[0].url, 'https://github.com/example/notes/releases/tag/v2.3.4');
    assert.throws(() => manifestForRelease(template, tag, 'example/notes', 0));
    assert.throws(() => manifestForRelease(template, 'latest', 'example/notes', 1));
  });
});
