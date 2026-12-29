const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

test('Release-Stempel bewahrt den gesamten Cache-Suffix und lehnt ungültige Namen ab', t => {
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-cache-'));
  t.after(() => fs.rmSync(dist, { recursive: true, force: true }));
  fs.copyFileSync(path.join(__dirname, '../index.html'), path.join(dist, 'index.html'));
  fs.writeFileSync(path.join(dist, 'manifest.webmanifest'), '{"version":"0.0.0"}');
  const sw = path.join(dist, 'sw.js');
  const declaration = name => "const CACHE = 'federwerk-v" + name + "';";
  function stamp(line, version = 'v1.9.95') {
    fs.writeFileSync(sw, line);
    const result = spawnSync(process.execPath, [path.join(__dirname, '../scripts/inject-version.js')], {
      env: { ...process.env, DIST_DIR: dist, VERSION: version }, encoding: 'utf8',
    });
    if (result.status !== 0) assert.equal(fs.readFileSync(sw, 'utf8'), line);
    return result;
  }

  for (const suffix of ['', '-scope12', '-scope3-icons1', '-scope10-icons22',
    '-scope3-icons5-move1', '-scope3-icons5-sync1-move1-ux1-sync2', '-scope3-ux1']) {
    const result = stamp(declaration('1.9.2' + suffix));
    assert.equal(result.status, 0, result.stderr);
    assert.equal(fs.readFileSync(sw, 'utf8'), declaration('1.9.95' + suffix));
  }
  const real = fs.readFileSync(path.join(__dirname, '../sw.js'), 'utf8');
  const stamped = stamp(real);
  assert.equal(stamped.status, 0, stamped.stderr);
  assert.equal(fs.readFileSync(sw, 'utf8'), real.replace(/(federwerk-v)\d+\.\d+\.\d+/, '$11.9.95'));
  for (const name of ['1..2', '1.2', '1.2.3.4', '01.2.3', '1.02.3', '1.2.03',
    '1.2.3-icons1', '1.2.3-scope', '1.2.3-scope3-icons', '1.2.3-scope3-icons1-extra',
    '1.2.3-scope3-scope4', '1.2.3-scope3-icons1-move1-icons2', '1.2.3-move1', '1.2.3-scope3-move', '1.2.3-scope3-icons1x']) {
    assert.match(stamp(declaration(name)).stderr, /Muster für sw-cache nicht gefunden/, name);
  }
  const valid = declaration('1.2.3');
  for (const line of ['// ' + valid, valid + ' extra']) {
    assert.match(stamp(line).stderr, /Muster für sw-cache nicht gefunden/);
  }
  for (const version of ['v01.2.3', '1.2.', 'v1.2.3-icons1']) {
    assert.match(stamp(valid, version).stderr, /Ungültige Version/);
  }
});
