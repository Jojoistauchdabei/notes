const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '../code/editor.js'), 'utf8');

function editorFixture(handoff = null) {
  const elements = new Map(), workers = [];
  function element() {
    const e = { textContent: '', disabled: false, childNodes: [], style: {},
      setAttribute() {}, querySelectorAll() { return this.childNodes; },
      append(child) { this.childNodes.push(child); if (typeof child === 'string') this.textContent += child; },
      replaceChildren() { this.childNodes = []; }, click() { if (!this.disabled) return this.onclick?.(); } };
    return e;
  }
  const get = id => { if (!elements.has(id)) elements.set(id, element()); return elements.get(id); };
  let model; let modelSelections = 0;
  const editor = { setModel(m) { modelSelections++; model = m; }, getModel() { return model; }, getValue() { return model.source; }, focus() {}, addCommand() {} };
  const amdRequire = (_, ready) => ready(); amdRequire.config = () => {};
  const location = new URL('http://127.0.0.1/code/index.html' + (handoff ? '?handoff=sample' : ''));
  vm.runInNewContext(source, { URL, URLSearchParams, location, window: {}, require: amdRequire,
    document: { getElementById: get, createElement: element }, localStorage: { getItem() { return null; } },
    sessionStorage: { getItem() { return JSON.stringify(handoff); }, removeItem() {} },
    monaco: { editor: { create() { return editor; }, createModel(source, language) { return { source, getLanguageId() { return language; }, onDidChangeContent() {}, dispose() {} }; } }, KeyMod: { CtrlCmd: 1 }, KeyCode: { Enter: 2 } },
    Worker: class { constructor() { workers.push(this); } terminate() { this.terminated = true; } postMessage(data) { this.data = data; } }
  });
  return { get, workers, modelSelections, tab(name) { return get('tabs').childNodes.find(x => x.title === name); } };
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
