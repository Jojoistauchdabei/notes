const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '../js/autocorrect.js'), 'utf8');

class FakeElement {
  constructor(tagName = 'div') {
    this.tagName = tagName;
    this.children = [];
    this.style = {};
    this.classList = {
      values: new Set(),
      add: value => this.classList.values.add(value),
      remove: value => this.classList.values.delete(value),
      contains: value => this.classList.values.has(value)
    };
    this.selectionStart = 0;
    this.selectionEnd = 0;
    this.value = '';
    this._parts = new Map();
  }

  set innerHTML(value) {
    this._html = value;
    this.children = [];
  }

  get innerHTML() {
    return this._html || '';
  }

  querySelector(selector) {
    if (!this._parts.has(selector)) {
      const part = new FakeElement(selector === 'select' ? 'select' : 'div');
      if (selector === 'select') part.value = 'auto';
      this._parts.set(selector, part);
    }
    return this._parts.get(selector);
  }

  appendChild(child) {
    this.children.push(child);
    return child;
  }

  setAttribute() {}

  matches() {
    return true;
  }

  getBoundingClientRect() {
    if (this.tagName === 'textarea') return { left: 200, top: 400, width: 320, height: 40, bottom: 440 };
    return { left: 0, top: 0, width: 520, height: 106, bottom: 106 };
  }

  setRangeText(text, start, end) {
    this.value = this.value.slice(0, start) + text + this.value.slice(end);
    this.selectionStart = start + text.length;
    this.selectionEnd = this.selectionStart;
  }

  dispatchEvent(event) {
    event.target = this;
    for (const listener of listeners.get(event.type) || []) listener(event);
  }
}

const listeners = new Map();

function createAssistant(scope, storage = new Map()) {
  listeners.clear();
  const input = new FakeElement('textarea');
  const body = new FakeElement('body');
  const document = {
    body,
    createElement: tagName => new FakeElement(tagName),
    getElementById: () => null,
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(listener);
    }
  };
  class FWNSpell {
    constructor(aff) {
      this.language = aff.includes('de.aff') ? 'de' : 'en';
    }
    correct(word) {
      const known = this.language === 'de'
        ? ['einfach', 'tastatur', 'tastatureingaben', 'verbesserungen', 'erkläre', 'mir', 'ein', 'schwieriges', 'thema']
        : ['the', 'and', 'receive', 'because'];
      return known.includes(String(word).toLocaleLowerCase());
    }
    suggest(word) {
      return String(word).toLocaleLowerCase() === 'tastertur' ? ['Tastatur'] : [];
    }
    personal() {}
  }
  const window = {
    FederwerkScope: scope,
    innerWidth: 1363,
    innerHeight: 936,
    addEventListener() {}
  };
  const context = {
    document,
    window,
    FWNSpell,
    Event: class { constructor(type) { this.type = type; } },
    localStorage: {
      getItem: key => storage.get(key) || null,
      setItem: (key, value) => storage.set(key, value)
    },
    fetch: async file => ({ ok: true, text: async () => file.endsWith('chat-words.json') ? '[]' : file }),
    console
  };
  vm.runInNewContext(source, context);
  return new Promise(resolve => {
    window.FWAutoCorrect.whenReady(() => resolve({
      input,
      storage,
      body,
      autocorrect: window.FWAutoCorrect,
      type(value) {
        input.value = value;
        input.selectionStart = value.length;
        input.selectionEnd = value.length;
        for (const listener of listeners.get('input') || []) listener({ target: input });
      },
      key(key, modifiers = {}) {
        const event = { target: input, key, ...modifiers, prevented: false, preventDefault() { this.prevented = true; } };
        for (const listener of listeners.get('keydown') || []) listener(event);
        return event;
      }
    }));
  });
}

test('template text and correctly spelled words do not show irrelevant suggestions', async () => {
  const app = await createAssistant();
  const focus = { target: app.input };
  for (const listener of listeners.get('focusin') || []) listener(focus);
  app.type('Erkläre mir ein schwieriges Thema einfach');
  const bar = app.body.children.find(element => element.id === 'fw-autocorrect-bar');
  assert.ok(bar);
  assert.equal(bar.classList.contains('visible'), false);
  assert.equal(bar.querySelector('.fw-ac-suggestions').children.length, 0);
});

test('misspellings show a relevant proposal and valid words are not auto-corrected on Space', async () => {
  const app = await createAssistant();
  app.type('Tastertur');
  const bar = app.body.children.find(element => element.id === 'fw-autocorrect-bar');
  assert.equal(bar.classList.contains('visible'), true);
  assert.deepEqual(bar.querySelector('.fw-ac-suggestions').children.map(button => button.textContent), ['Tastatur']);

  app.type('einfach');
  const event = app.key(' ');
  assert.equal(event.prevented, false);
  assert.equal(app.input.value, 'einfach');
});

test('English suggestions are language-specific and do not replace valid words', async () => {
  const app = await createAssistant();
  app.autocorrect.setLanguage('en');
  app.type('the');
  assert.equal(app.key(' ').prevented, false);
  assert.equal(app.input.value, 'the');

  app.type('teh');
  const bar = app.body.children.find(element => element.id === 'fw-autocorrect-bar');
  assert.deepEqual(bar.querySelector('.fw-ac-suggestions').children.map(button => button.textContent), ['the']);
  assert.equal(app.key(' ').prevented, true);
  assert.equal(app.input.value, 'the ');
});

test('Space correction supports undo and increments the rejection count', async () => {
  const app = await createAssistant();
  app.type('Tastertur');
  const event = app.key(' ');
  assert.equal(event.prevented, true);
  assert.equal(app.input.value, 'Tastatur ');
  assert.equal(app.key('Backspace').prevented, true);
  assert.equal(app.input.value, 'Tastertur');
  const state = JSON.parse(app.storage.get('fw-autocorrect-v1'));
  assert.equal(state.rejected.tastertur, 1);
});

test('manually accepted correction supports undo and increments the rejection count', async () => {
  const app = await createAssistant();
  app.type('Tastertur');
  const bar = app.body.children.find(element => element.id === 'fw-autocorrect-bar');
  bar.querySelector('.fw-ac-suggestions').children[0].onclick();
  assert.equal(app.input.value, 'Tastatur');
  app.key('Control');
  assert.equal(app.key('z', { ctrlKey: true }).prevented, true);
  assert.equal(app.input.value, 'Tastertur');
  const state = JSON.parse(app.storage.get('fw-autocorrect-v1'));
  assert.equal(state.rejected.tastertur, 1);
});

test('clearing a sent draft dismisses suggestions even after switching languages', async () => {
  const app = await createAssistant();
  app.type('Tastertur');
  const bar = app.body.children[0];
  assert.ok(bar.classList.contains('visible'));
  app.type('');
  app.autocorrect.setLanguage('de');
  assert.equal(bar.classList.contains('visible'), false);
});

test('moving the caret before Backspace leaves native deletion alone', async () => {
  const app = await createAssistant();
  app.type('Tastertur');
  app.key(' ');
  app.input.selectionStart = app.input.selectionEnd = 2;
  assert.equal(app.key('Backspace').prevented, false);
  assert.equal(JSON.parse(app.storage.get('fw-autocorrect-v1')).rejected.tastertur, undefined);
});

test('personal corrections do not leak through the device-wide dictionary', async () => {
  const shared = new Map();
  const scope = owner => ({storage: {
    getItem: key => shared.get(owner + key) || null,
    setItem: (key, value) => shared.set(owner + key,value)
  }});
  const a = await createAssistant(scope('A'), shared);
  a.type('Tastertur');
  a.body.children.find(e => e.id === 'fw-autocorrect-bar').querySelector('.fw-ac-suggestions').children[0].onclick();
  const key = 'fw-autocorrect-v1';
  assert.equal(shared.has(key), false);
  assert.equal(JSON.parse(scope('A').storage.getItem(key)).learned.tastertur.good, 'Tastatur');
  (await createAssistant(scope('B'), shared)).autocorrect.setLanguage('de');
  assert.deepEqual(JSON.parse(scope('B').storage.getItem(key)).learned, {});
});
