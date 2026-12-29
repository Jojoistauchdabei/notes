const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const source = read('js/autocorrect.js');
const nspell = read('js/vendor/nspell.bundle.js');

function start({ enabled, fetch } = {}) {
  const fetched = [];
  const status = {};
  const context = {
    document: { addEventListener() {}, getElementById: id => id === 'settingsAutocorrectStatus' ? status : null },
    window: { addEventListener() {} },
    localStorage: { getItem: () => JSON.stringify({ enabled }), setItem() {} },
    fetch: async file => { fetched.push(file); return fetch ? fetch(file) : { ok: true, text: async () => small(file) }; },
    MessageChannel,
    console: { warn() {} }
  };
  vm.createContext(context);
  vm.runInContext(nspell, context);
  vm.runInContext(source, context);
  const app = context.window.FWAutoCorrect;
  return { app, context, fetched, status, ready: () => new Promise(resolve => app.whenReady(resolve)) };
}

function small(file) {
  if (file.endsWith('.json')) return '[]';
  if (file.endsWith('.aff')) return 'SET UTF-8\nSFX S Y 1\nSFX S 0 s .\n';
  return '1\nHaus/S\n';
}

const settle = () => new Promise(resolve => setTimeout(resolve, 20));

test('loading in chunks gives the same dictionaries as loading the files whole', async () => {
  const { app, context, ready } = start({ enabled: true, fetch: file => ({ ok: true, text: async () => read(file) }) });
  assert.equal(app.dictionary('de'), null);
  assert.equal(await ready(), true);
  const probes = {
    de: ['Häuser', 'häusern', 'unschön', 'Lehrerinnen', 'Tastertur', 'Xqzvw', 'Donaudampf'],
    en: ['walked', 'unhappily', '1st', '11th', '112th', '1th', '21th', 'recieve', 'xqzvw', 'teh']
  };
  for (const lang of ['de', 'en']) {
    const actual = app.dictionary(lang);
    const whole = new context.FWNSpell(read(`js/dictionaries/${lang}.aff`), read(`js/dictionaries/${lang}.dic`));
    const entries = model => Object.keys(model.data).map(word => word + '/' + model.data[word].join());
    const expected = entries(whole);
    assert.ok(expected.length > 100000);
    // A plain comparison keeps a failure from printing half a million lines.
    assert.ok(entries(actual).join('\n') === expected.join('\n'), `${lang}: entries, flags or affix forms differ`);
    assert.equal(actual.compoundRules.map(String).join('\n'), whole.compoundRules.map(String).join('\n'));
    for (const word of probes[lang]) {
      assert.equal(actual.correct(word), whole.correct(word), word);
    }
    const typo = lang === 'de' ? 'Tastertur' : 'recieve';
    assert.equal(actual.suggest(typo).join(), whole.suggest(typo).join());
  }
  assert.equal(app.dictionary('de').correct('Lehrerinnen'), true);
  assert.equal(app.dictionary('en').correct('11th'), true);
  assert.equal(app.dictionary('en').correct('xqzvw'), false);
});

test('nothing is fetched while autocorrect is off, whenReady() loads once', async () => {
  const { app, fetched, ready } = start({ enabled: false });
  await settle();
  assert.equal(fetched.length, 0);
  assert.deepEqual(await Promise.all([ready(), ready()]), [true, true]);
  assert.equal(await ready(), true);
  assert.equal(fetched.length, 5);
  assert.equal(app.dictionary('de').correct('Hauss'), true);
});

test('switching autocorrect on loads once', async () => {
  const { app, fetched, ready } = start({ enabled: false });
  app.setEnabled(false);
  assert.equal(fetched.length, 0);
  app.setEnabled(true);
  app.setEnabled(true);
  assert.equal(fetched.length, 5);
  await ready();
  app.setEnabled(false);
  app.setEnabled(true);
  assert.equal(fetched.length, 5);
});

test('opening the settings loads the dictionaries and updates the status text', async () => {
  const { app, fetched, status, ready } = start({ enabled: false });
  app.syncSettings();
  assert.match(status.textContent, /werden geladen/);
  await ready();
  assert.match(status.textContent, /^Deutsch \+ English geladen/);
  app.syncSettings();
  assert.equal(fetched.length, 5);
});

test('a failed load is reported and can be retried', async () => {
  let online = false;
  const { app, fetched, status, ready } = start({
    enabled: true,
    fetch: file => ({ ok: online, text: async () => small(file) })
  });
  assert.equal(await ready(), false);
  assert.equal(app.dictionary('de'), null);
  assert.match(status.textContent, /konnten nicht geladen werden/);
  await settle();
  assert.equal(fetched.length, 5);
  online = true;
  assert.equal(await ready(), true);
  assert.equal(fetched.length, 10);
  assert.equal(app.dictionary('de').correct('Haus'), true);
});
