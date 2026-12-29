'use strict';
/* deploy-app.sh und auto-update.sh gegen Wegwerf-Verzeichnisse. npm, systemctl,
 * curl, runuser, install, chown und journalctl sind Attrappen im PATH: es wird
 * nichts installiert und kein Dienst angefasst. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const LXC = path.join(__dirname, '..', '..', 'deploy', 'lxc');

/* npm und systemctl schreiben nach $EVENTS, was der laufende Stand gerade zeigt. */
const STUBS = {
  npm: `case "$1" in
  run) if [ "$2" = build ]; then rm -rf dist; mkdir dist; cp ui.txt dist/index.html; cp ui.txt "dist/$(cat ui.txt).js"; fi ;;
  ci)
    while [ "$1" != --prefix ]; do shift; done
    echo "npm ci dist=$(cat "$LIVE/dist/index.html") deps=$(cat "$LIVE/node_modules/v")" >>"$EVENTS"
    rm -rf "$2/node_modules"
    [ ! -e "$ROOT/npm-kaputt" ] || exit 1
    mkdir -p "$2/node_modules"; cp "$2/package-lock.json" "$2/node_modules/.package-lock.json"
    node -p 'require(process.argv[1]).packages["node_modules/a"].version' "$2/package-lock.json" >"$2/node_modules/v" ;;
esac`,
  systemctl: 'echo "$1 dist=$(cat "$LIVE/dist/index.html") deps=$(cat "$LIVE/node_modules/v") code=$(cat "$LIVE/server/index.js")" >>"$EVENTS"',
  // Gesund, solange nicht die ausgelieferte Fassung als kaputt gilt.
  curl: '[ ! -e "$ROOT/health-kaputt" ] || ! grep -q "$(cat "$ROOT/health-kaputt")" "$LIVE/dist/index.html"',
  runuser: 'while [ "$1" != -- ]; do shift; done; shift; exec "$@"',
  install: 'args=(); while [ $# -gt 0 ]; do case "$1" in -o|-g) shift ;; *) args+=("$1") ;; esac; shift; done; exec /usr/bin/install "${args[@]}"',
  chown: 'exit 0',
  journalctl: 'exit 0',
  sleep: 'exit 0',
};

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'federwerk-deploy-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const live = path.join(root, 'srv', 'app');
  const origin = path.join(root, 'origin');
  const events = path.join(root, 'events');
  const bin = path.join(root, 'bin');
  for (const dir of [bin, origin, path.dirname(live)]) fs.mkdirSync(dir, { recursive: true });
  for (const [name, body] of Object.entries(STUBS)) {
    fs.writeFileSync(path.join(bin, name), '#!/usr/bin/env bash\n' + body + '\n', { mode: 0o755 });
  }
  const env = {
    HOME: root, TMPDIR: root, PATH: bin + ':' + process.env.PATH, ROOT: root, LIVE: live, EVENTS: events,
    FW_REPO: path.join(root, 'repo'), FW_APP_DIR: live, FW_PREV_DIR: path.join(root, 'previous'),
    FW_STATE_FILE: path.join(root, 'deployed.json'), FW_LOCK_FILE: path.join(root, 'lock'),
    FW_GIT_URL: origin, FW_BRANCH: 'main', GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.org', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.org',
  };
  const sh = (command, args, cwd) => {
    const r = spawnSync(command, args, { cwd, env, encoding: 'utf8', timeout: 30000 });
    return { status: r.status, output: r.stdout + r.stderr };
  };
  const git = (...args) => { const r = sh('git', args, origin); assert.equal(r.status, 0, r.output); };
  const put = (name, text) => {
    fs.mkdirSync(path.dirname(path.join(origin, name)), { recursive: true });
    fs.writeFileSync(path.join(origin, name), text);
  };
  git('init', '-q', '-b', 'main');
  put('deploy/lxc/deploy-app.sh', fs.readFileSync(path.join(LXC, 'deploy-app.sh')));
  for (const f of ['server/gc.js', 'server/schema.sql', 'mcpserver/index.js',
    ...['pencil', 'inkdraw', 'paper-templates', 'contact-sheet'].map((n) => `js/${n}.js`)]) put(f, '');
  put('.gitignore', 'dist/\n');
  return {
    root,
    /* Neuer Commit: Oberflaeche und Code heissen version, die Abhaengigkeit deps. */
    commit(version, deps) {
      put('ui.txt', version);
      put('server/index.js', version);
      put('package.json', JSON.stringify({ name: 'x', version, dependencies: { a: deps } }));
      put('package-lock.json', JSON.stringify({ version, packages: { '': { version, dependencies: { a: deps } }, 'node_modules/a': { version: deps } } }));
      git('add', '-A');
      git('commit', '-q', '-m', version);
    },
    update() {
      fs.writeFileSync(events, '');
      const r = sh('bash', [path.join(LXC, 'auto-update.sh'), '--skip-tests'], root);
      return { ...r, events: fs.readFileSync(events, 'utf8').trim().split('\n') };
    },
    state: () => ({
      ui: fs.readFileSync(path.join(live, 'dist/index.html'), 'utf8'),
      files: fs.readdirSync(path.join(live, 'dist')).sort(),
      deps: fs.readFileSync(path.join(live, 'node_modules/v'), 'utf8').trim(),
      code: fs.readFileSync(path.join(live, 'server/index.js'), 'utf8'),
      besideApp: fs.readdirSync(path.dirname(live)),
    }),
  };
}

const running = (version, deps) => ({
  ui: version, files: [version + '.js', 'index.html'].sort(), deps, code: version, besideApp: ['app'],
});

test('auto-update: npm ci laeuft neben dem laufenden Stand, getauscht wird erst vor dem Neustart', (t) => {
  const d = setup(t);
  d.commit('eins', '1.0.0');
  let r = d.update();
  assert.equal(r.status, 0, r.output);
  assert.deepEqual(d.state(), running('eins', '1.0.0'));

  d.commit('zwei', '2.0.0');
  r = d.update();
  assert.equal(r.status, 0, r.output);
  assert.deepEqual(r.events, ['npm ci dist=eins deps=1.0.0', 'restart dist=zwei deps=2.0.0 code=zwei']);
  assert.deepEqual(d.state(), running('zwei', '2.0.0'));

  d.commit('drei', '2.0.0');
  r = d.update();
  assert.equal(r.status, 0, r.output);
  assert.deepEqual(r.events, ['restart dist=drei deps=2.0.0 code=drei'], 'gleiche Abhaengigkeiten: kein npm');
});

test('auto-update: scheitert npm ci, laeuft der alte Stand ohne Neustart weiter, auch beim naechsten Versuch', (t) => {
  const d = setup(t);
  d.commit('eins', '1.0.0');
  assert.equal(d.update().status, 0);
  d.commit('zwei', '2.0.0');
  fs.writeFileSync(path.join(d.root, 'npm-kaputt'), '');
  for (let i = 0; i < 2; i++) {
    const r = d.update();
    assert.equal(r.status, 1, r.output);
    assert.match(r.output, /alter Stand bleibt aktiv/);
    assert.deepEqual(r.events, ['npm ci dist=eins deps=1.0.0']);
    assert.deepEqual(d.state(), running('eins', '1.0.0'));
  }
  fs.rmSync(path.join(d.root, 'npm-kaputt'));
  assert.equal(d.update().status, 0);
  assert.deepEqual(d.state(), running('zwei', '2.0.0'));
});

test('auto-update: wird der neue Stand nicht gesund, kommen Code, Oberflaeche und Abhaengigkeiten zurueck', (t) => {
  const d = setup(t);
  d.commit('eins', '1.0.0');
  assert.equal(d.update().status, 0);
  d.commit('zwei', '2.0.0');
  fs.writeFileSync(path.join(d.root, 'health-kaputt'), 'zwei');
  const r = d.update();
  assert.equal(r.status, 1, r.output);
  assert.match(r.output, /Rollback erfolgreich/);
  assert.equal(r.events.at(-1), 'start dist=eins deps=1.0.0 code=eins');
  assert.deepEqual(d.state(), running('eins', '1.0.0'));
});
