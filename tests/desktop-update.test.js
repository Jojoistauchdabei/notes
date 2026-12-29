// Desktop-Autoupdate: Installation und Neustart nur nach Zustimmung und erst,
// wenn alles gespeichert ist. Ohne Tauri, alle Aufrufe sind Attrappen.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const DAY = 24 * 60 * 60 * 1000;
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';

function load(globals = {}) {
  const window = { dispatchEvent() {}, ...globals.window };
  const context = vm.createContext({
    navigator: { userAgent: WINDOWS, onLine: true }, setTimeout() {}, CustomEvent: class {},
    document: { readyState: 'complete', querySelector: () => null }, ...globals, window,
  });
  vm.runInContext(read('js/updater.js'), context);
  return window.FederwerkUpdate;
}

function setup({ saves = [], fail = {}, version = '2.0.0', later } = {}) {
  const log = [];
  const store = new Map(later === undefined ? [] : [['federwerk-update-later', String(later)]]);
  const ui = {};
  const flow = load()._internals.createDesktopUpdate({
    invoke: async (cmd) => { log.push(cmd); if (fail[cmd]) throw new Error(fail[cmd]); return cmd === 'update_prepare' ? version : null; },
    storage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
    now: () => 1000 * DAY,
    save: async () => { log.push('save'); return saves.shift() || ''; },
    ask: (text, restart, postpone) => { log.push('ask'); Object.assign(ui, { text, restart, postpone }); },
    busy: () => log.push('busy'),
    hide: () => log.push('hide'),
  });
  return { flow, log, store, ui };
}

describe('Desktop-Autoupdate: Ablauf', () => {
  it('lädt und fragt, installiert aber nichts von selbst', async () => {
    const { flow, log, ui } = setup();
    assert.equal(await flow.start(), '2.0.0');
    assert.deepEqual(log, ['update_prepare', 'ask']);
    assert.match(ui.text, /v2\.0\.0 ist bereit/);
  });

  it('„Jetzt neu starten“ speichert vor der Installation und vor dem Neustart', async () => {
    const { flow, log, ui } = setup();
    await flow.start();
    await ui.restart();
    assert.deepEqual(log.slice(2), ['save', 'busy', 'update_install', 'save', 'update_restart']);
  });

  it('„Später“ schließt den Hinweis und fragt 24 Stunden nicht erneut', async () => {
    const { flow, log, store, ui } = setup();
    await flow.start();
    ui.postpone();
    assert.deepEqual(log, ['update_prepare', 'ask', 'hide']);
    assert.equal(Number(store.get('federwerk-update-later')), 1001 * DAY);
    assert.equal(await flow.start(), null);
    assert.equal(log.length, 3, 'kein Download, keine Frage');
  });

  it('fragt nach Ablauf der Frist und nach einer Uhrumstellung wieder', async () => {
    for (const later of [1000 * DAY, 1000 * DAY - 1, 1002 * DAY, 'kaputt']) {
      const { flow, log } = setup({ later });
      await flow.start();
      assert.deepEqual(log, ['update_prepare', 'ask'], String(later));
    }
  });

  it('ungespeicherte Inhalte: keine Installation, kein Neustart, erneute Frage', async () => {
    const { flow, log, ui } = setup({ saves: ['Bitte zuerst das offene Fenster schließen.'] });
    await flow.start();
    await ui.restart();
    assert.deepEqual(log.slice(2), ['save', 'ask']);
    assert.match(ui.text, /^Bitte zuerst/);
    await ui.restart();
    assert.equal(log.at(-1), 'update_restart', 'zweiter Versuch gelingt');
  });

  it('Speicherproblem nach der Installation verhindert den Neustart', async () => {
    const { flow, log, ui } = setup({ saves: ['', 'Speichern fehlgeschlagen.'] });
    await flow.start();
    await ui.restart();
    assert.ok(log.includes('update_install') && !log.includes('update_restart'));
    assert.equal(log.at(-1), 'ask');
  });

  it('abgebrochene Installation: App läuft weiter und fragt erneut', async () => {
    const { flow, log, ui } = setup({ fail: { update_install: 'pkexec abgebrochen' } });
    await flow.start();
    await ui.restart();
    assert.ok(!log.includes('update_restart'));
    assert.match(ui.text, /nicht geklappt/);
    ui.postpone();
    assert.equal(log.at(-1), 'hide');
  });

  it('Doppelklick installiert nur einmal, „Später“ greift währenddessen nicht', async () => {
    const { flow, log, store, ui } = setup();
    await flow.start();
    const first = ui.restart();
    ui.restart();
    ui.postpone();
    await first;
    assert.equal(log.filter((x) => x === 'update_install').length, 1);
    assert.equal(store.size, 0);
  });

  it('ohne Update oder offline bleibt alles still', async () => {
    const none = setup({ version: null });
    assert.equal(await none.flow.start(), null);
    assert.deepEqual(none.log, ['update_prepare']);
    const offline = setup({ fail: { update_prepare: 'offline' } });
    assert.equal(await offline.flow.start(), null);
    assert.deepEqual(offline.log, ['update_prepare']);
  });
});

describe('Desktop-Autoupdate: Speichern vor dem Neustart', () => {
  function page({ open = null, results = [true], officeId = null, persist } = {}) {
    const log = [];
    const update = load({
      document: {
        readyState: 'complete', activeElement: { blur: () => log.push('blur') },
        querySelector: (selector) => { log.push(selector); return open; },
      },
      window: { FederwerkOfficeWriter: { flushSave: () => log.push('office') } },
      state: { openOfficeId: officeId },
      persistNow: persist || (() => log.push('persist')),
      GrimoireStore: { saveVerified: async () => { log.push('verify'); return results.shift() ?? false; } },
    });
    return { log, save: update._internals.saveEverything };
  }

  it('offene Fenster mit möglichen Entwürfen blockieren den Neustart', async () => {
    const { log, save } = page({ open: {} });
    assert.match(await save(), /offene Fenster/);
    assert.deepEqual(log, ['blur', 'dialog[open], .editor-overlay.active']);
  });

  it('schreibt Office-Text und Bibliothek und prüft das Ergebnis', async () => {
    const { log, save } = page({ officeId: 'b1' });
    assert.equal(await save(), '');
    assert.deepEqual(log.slice(2), ['office', 'persist', 'verify']);
  });

  it('meldet fehlgeschlagenes Speichern statt neu zu starten', async () => {
    assert.equal(await page({ results: [false, true] }).save(), '', 'zweiter Versuch zählt');
    assert.match(await page({ results: [false, false] }).save(), /fehlgeschlagen/);
    assert.match(await page({ persist: () => { throw new Error('x'); } }).save(), /fehlgeschlagen/);
  });
});

describe('GrimoireStore.saveVerified', () => {
  it('bestätigt nur, was sich wieder lesen lässt', async (t) => {
    const Store = require('../js/store.js');
    const before = globalThis.localStorage;
    t.after(() => { globalThis.localStorage = before; });
    const data = new Map();
    let full = false;
    globalThis.localStorage = {
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => { if (full) throw new Error('Quota'); data.set(k, v); },
    };
    const book = { id: 'b', title: 'Alt', pages: [] };
    assert.equal(await Store.saveVerified({ books: [book], folders: [] }), true);
    full = true;
    assert.equal(await Store.saveVerified({ books: [{ ...book, title: 'Neu' }], folders: [] }), false);
  });
});

describe('Desktop-Autoupdate: Rust-Seite', () => {
  it('installiert und startet nur über die drei Befehle neu', () => {
    const lib = read('src-tauri/src/lib.rs');
    const update = read('src-tauri/src/update.rs');
    assert.doesNotMatch(lib, /download_and_install|request_restart|\.restart\(/);
    assert.doesNotMatch(update, /download_and_install/);
    assert.equal(update.match(/\.install\(/g).length, 1);
    assert.equal(update.match(/request_restart\(/g).length, 1);
    const prepare = update.slice(update.indexOf('fn update_prepare'), update.indexOf('fn update_install'));
    assert.doesNotMatch(prepare, /\.install\(|request_restart/);
  });
});
