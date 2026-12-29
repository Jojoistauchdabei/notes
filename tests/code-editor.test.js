const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '../code/editor.js'), 'utf8');

function editorFixture(handoff = null, prefix = 'guest:', store = new Map(), showDirectoryPicker, confirm) {
  const elements = new Map(), workers = [];
  function element() {
    const e = { textContent: '', disabled: false, childNodes: [], style: {},
      setAttribute() {}, querySelectorAll() { return this.childNodes; },
      append(child) { if (typeof child === 'object') child.remove = () => { this.childNodes = this.childNodes.filter(x => x !== child); }; this.childNodes.push(child); if (typeof child === 'string') this.textContent += child; },
      replaceChildren() { this.childNodes = []; }, click() { if (!this.disabled) return this.onclick?.(); } };
    return e;
  }
  const get = id => { if (!elements.has(id)) elements.set(id, element()); return elements.get(id); };
  let model; let modelSelections = 0;
  const editor = { setModel(m) { modelSelections++; model = m; }, getModel() { return model; }, getValue() { return model.source; }, focus() {}, addCommand() {} };
  const amdRequire = (_, ready) => ready(); amdRequire.config = () => {};
  const location = new URL('http://127.0.0.1/code/index.html' + (handoff ? '?handoff=sample' : ''));
  vm.runInNewContext(source, { URL, URLSearchParams, location, showDirectoryPicker, FederwerkDialog: { confirm }, window: { ...(showDirectoryPicker ? { showDirectoryPicker } : {}), FederwerkScope: {prefix, active: () => true}, addEventListener(type, fn) { if (type === 'beforeunload') editor.leave = fn; } }, require: amdRequire,
    document: { getElementById: get, createElement: element }, localStorage: { getItem() { return null; } },
    sessionStorage: { getItem(key) { return key.startsWith('federwerk-code-open-') ? JSON.stringify(handoff) : store.get(key); },
      setItem(key, value) { store.set(key, value); }, removeItem(key) { store.delete(key); } },
    monaco: { editor: { create() { return editor; }, createModel(source, language) { return { source, getLanguageId() { return language; }, getValue() { return this.source; }, setValue(value) { this.source = value; this.changed(); },
      onDidChangeContent(fn) { this.changed = fn; }, dispose() {} }; } }, KeyMod: { CtrlCmd: 1 }, KeyCode: { Enter: 2 } },
    Worker: class { constructor() { workers.push(this); } terminate() { this.terminated = true; } postMessage(data) { this.data = data; } }
  });
  return { editor, get, workers, modelSelections, tab(name) { return get('tabs').childNodes.find(x => x.title === name); } };
}

test('Code editor activates one startup model and opening files never automatically executes source', async () => {
  const initial = editorFixture();
  assert.equal(initial.modelSelections, 1);
  const { get, workers, tab } = editorFixture({ lang: 'python', name: 'handoff.py', source: 'print(1)' });
  assert.equal(get('status').textContent, 'Editor bereit');
  assert.ok(tab('handoff.py'));
  await get('filePicker').onchange({ target: { files: [{ name: 'import.py', size: 8, async text() { return 'print(2)'; } }] } });
  assert.ok(tab('import.py'));
  assert.equal(workers.length, 0);
  get('run').click();
  assert.equal(workers.length, 1);
  assert.equal(workers[0].data.source, 'print(2)');
});

test('switching files keeps one active worker; stale events cannot terminate a replacement run', () => {
  const { get, workers, tab } = editorFixture();
  tab('main.py').click();
  get('run').click();
  tab('Main.java').click();
  assert.equal(get('run').disabled, true);
  get('run').onclick();
  assert.equal(workers.length, 1);
  get('stop').click();
  assert.equal(workers[0].terminated, true);
  get('run').click();
  assert.equal(workers.length, 2);
  workers[0].onmessage({ data: { done: true } });
  assert.equal(workers[1].terminated, undefined);
  assert.equal(get('stop').disabled, false);
  workers[1].onmessage({ data: { done: true } });
  assert.equal(get('status').textContent, 'Fertig');
  assert.equal(workers[1].terminated, true);
});

test('drafts survive reload within the tab and account, without running code', () => {
  const store = new Map();
  for (const owner of ['guest:', 'A:', 'B:']) {
    const page = editorFixture(null, owner, store);
    page.tab('main.py').click();
    assert.match(page.editor.getValue(), /Hallo aus Python/);
    page.editor.getModel().setValue('print("' + owner + '")');
    page.tab('Main.java').click();
    assert.match(page.get('storage').textContent, /Entwürfe.*1/);
  }
  for (const owner of ['guest:', 'A:', 'B:']) {
    const page = editorFixture(null, owner, store);
    assert.equal(page.editor.getValue(), 'print("' + owner + '")');
    assert.equal(page.workers.length, 0);
    page.editor.getModel().setValue('print("Hallo aus Python!")\n');
    assert.equal(store.has(owner + 'code-drafts-v1'), false);
  }
});

test('blocked storage guards reload and import cannot overwrite dirty main.py', async () => {
  const page = editorFixture(null, 'A:', {get() {}, set() { throw Error('quota'); }});
  page.tab('main.py').click();
  page.editor.getModel().setValue('draft');
  let guarded = false;
  page.editor.leave({preventDefault() { guarded = true; }});
  assert.ok(guarded);
  await page.get('filePicker').onchange({target:{files:[{name:'main.py',size:5,text:async ()=>'other'}]}});
  assert.equal(page.editor.getValue(), 'other');
  page.tab('main.py').click();
  assert.equal(page.editor.getValue(), 'draft');
  assert.equal(page.workers.length, 0);
});

test('closing a tab warns while a session draft has unsaved changes', () => {
  const page = editorFixture();
  const model = page.editor.getModel(), original = model.getValue();
  let warnings = 0;
  const event = { preventDefault() { warnings++; } };
  model.setValue('draft');
  assert.match(page.get('storage').textContent, /Entwürfe/);
  page.editor.leave(event);
  assert.equal(warnings, 1);
  model.setValue(original);
  page.editor.leave(event);
  assert.equal(warnings, 1);
});

test('opening a folder resets controls and selects a supported file even without Python or Java', async () => {
  let names = [];
  const page = editorFixture(null, 'guest:', new Map(), async () => ({
    name: 'Demo',
    async *entries() {
      for (const name of names) {
        yield [name, { kind: 'file', getFile: async () => ({ size: 8, text: async () => name }) }];
      }
    }
  }));
  await page.get('openFolder').click();
  assert.equal(page.editor.getModel(), null);
  assert.equal(page.get('storage').textContent, '');
  assert.equal(page.get('run').disabled, true);
  assert.equal(page.get('save').disabled, true);
  assert.equal(page.get('discard').disabled, true);
  names = ['demo.js'];
  await page.get('openFolder').click();
  assert.equal(page.editor.getValue(), 'demo.js');
  assert.equal(page.get('storage').textContent, 'demo.js');
  assert.equal(page.get('run').disabled, true);
  assert.equal(page.get('save').disabled, false);
  names.push('demo.py');
  await page.get('openFolder').click();
  assert.equal(page.editor.getValue(), 'demo.py');
  assert.equal(page.get('run').disabled, false);
});

test('a late folder read cannot replace the newer folder or its file handles', async () => {
  let resume;
  const delayed = new Promise(resolve => { resume = resolve; });
  let started;
  const reading = new Promise(resolve => { started = resolve; });
  const folders = ['Old', 'New'];
  const page = editorFixture(null, 'guest:', new Map(), async () => {
    const name = folders.shift();
    return { name, async *entries() {
      yield ['demo.py', { kind: 'file', getFile: async () => ({ size: 3, text() {
        if (name === 'New') return name;
        started();
        return delayed;
      } }) }];
    } };
  });
  const old = page.get('openFolder').click();
  await reading;
  await page.get('openFolder').click();
  resume('Old');
  await old;
  assert.equal(page.editor.getValue(), 'New');
  assert.equal(page.get('status').textContent, 'New geöffnet');
});

test('fallback folder picker shows unsupported files even when none can open', async () => {
  const page = editorFixture();
  await page.get('folderPicker').onchange({target:{files:[
    {webkitRelativePath:'demo/data.xyz', size:3, text:async ()=>'abc'}
  ]}});
  const entry = page.get('tree').childNodes.find(item => item.title === 'demo/data.xyz');
  assert.equal(entry?.disabled, true);
});

test('discard and opening another folder wait for the answer and keep the draft on cancel', async () => {
  const answers = [];
  const folder = { name: 'Demo', async *entries() {} };
  const page = editorFixture(null, 'guest:', new Map(), async () => folder,
    () => new Promise(resolve => answers.push(resolve)));
  const model = page.editor.getModel(), original = model.getValue();
  const settle = () => new Promise(resolve => setImmediate(resolve));
  model.setValue('draft');

  let action = page.get('discard').click();
  assert.equal(model.getValue(), 'draft');
  answers.shift()(false);
  await action;
  assert.equal(model.getValue(), 'draft');

  action = page.get('openFolder').click();
  await settle();
  answers.shift()(false);
  await action;
  assert.equal(page.editor.getModel(), model);

  action = page.get('discard').click();
  answers.shift()(true);
  await action;
  assert.equal(model.getValue(), original);

  model.setValue('draft');
  action = page.get('openFolder').click();
  await settle();
  answers.shift()(true);
  await action;
  assert.equal(page.editor.getModel(), null);
});
