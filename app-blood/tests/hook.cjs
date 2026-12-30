/* Leitet require('…/js/<modul>.js') auf host/<modul>.js um, sofern portiert. So laufen
 * die vorhandenen Tests unveraendert gegen Blood:
 *   node --require ./app-blood/tests/hook.cjs --test tests/ink-index.test.js */
const Module = require('module'), fs = require('fs'), path = require('path');
const repo = fs.existsSync(path.join(__dirname, '../.repo')) ? fs.realpathSync(path.join(__dirname, '../.repo')) : path.join(__dirname, '../..');
const js = path.join(repo, 'js') + path.sep, host = path.join(__dirname, '../host');
const original = Module._resolveFilename;
Module._resolveFilename = function (...args) {
  const file = original.apply(this, args);
  // account-scope.test.js haengt Code an learn.js an, um dessen Speicher zu lesen.
  const patched = /account-scope\.test\.js$/.test(args[1]?.filename || '') && file === js + 'learn.js';
  if (process.env.FW_ORIGINAL !== '1' && !patched && typeof file === 'string' && file.startsWith(js)) {
    const mine = path.join(host, file.slice(js.length));
    if (fs.existsSync(mine)) return mine;
  }
  return file;
};

/* Tests, die ein Modul als Quelltext in einer vm ausfuehren: auch dort host/<modul>.js
 * nehmen und die Laufzeit (FederBlood, FederDom) in den Kontext legen. */
if (process.env.FW_ORIGINAL !== '1') {
  const vm = require('vm'), read = fs.readFileSync, create = vm.createContext, runIn = vm.runInContext, runNew = vm.runInNewContext;
  const { document: fake, enrich } = require('./fake-dom.cjs');
  // Nur ausgefuehrten Quelltext tauschen; Tests, die im Original nach Zeilen suchen, sehen es weiter.
  const ported = new Map();
  // Diese Tests suchen im Quelltext, haengen Code an oder lesen innerHTML: sie gelten nur fuer
  // das Original. Die Huellen pruefen stattdessen tests/ui-{iserv,timetable,learn,flash}.cjs.
  const whitebox = new Set(['iserv.js', 'timetable.js', 'learn.js', 'flash-ui.js']);
  for (const f of fs.readdirSync(host)) if (!whitebox.has(f) && fs.existsSync(js + f)) ported.set(read(js + f, 'utf8'), path.join(host, f));
  const swap = (code) => (ported.has(code) ? read(ported.get(code), 'utf8') : code);
  // review-findings prueft das innerHTML der Konfliktleiste, die Huelle vergleicht tests/browser/steps-parts.js.
  // save-failure schneidet Stellen aus js/app.js, die es hier nicht gibt: tests/save-failure.test.cjs.
  // app.js wird in Ausschnitten ausgefuehrt: dort gleich beim Lesen die Huelle liefern und
  // ihre Hilfe in jeden Kontext legen (auch global, fuer new Function).
  if (fs.existsSync(path.join(host, 'app.js'))) {
    const app = require('./app-source.cjs');
    fs.readFileSync = function (file, ...rest) { return typeof file === 'string' && path.resolve(file) === js + 'app.js' && !/(review-findings|save-failure)\.test\.js$/.test(process.argv[1] || '') ? app.read(read) : read.call(this, file, ...rest); };
    globalThis.FederwerkAppCore = require('../host/app-core.js');
    // Bauteile der App haengen sich ueber dom.js selbst ein: Attrappen ohne Baum bekommen Ersatz.
    const Dom = require('../host/dom.js'), { mount, attach } = Dom;
    Dom.mount = (el, ...a) => mount(!el || typeof el.replaceChildren === 'function' ? el : fake.createElement('div'), ...a);
    Dom.attach = (doc, ...a) => attach(typeof doc.querySelector === 'function' ? doc : Object.assign(fake.createElement('div'), { createElement: (t) => fake.createElement(t), createTextNode: (t) => fake.createTextNode(t), querySelector: () => null, ownerDocument: null }), ...a);
    for (const part of ['settings', 'split', 'folders', 'conflicts', 'graph']) require('../host/app-' + part + '.js');
  }
  const runtime = (ctx) => {
    if (ctx && globalThis.FederwerkAppCore && !('FederwerkAppCore' in ctx)) for (const name of Object.keys(globalThis)) if (/^FederwerkApp[A-Z]/.test(name)) Object.defineProperty(ctx, name, { value: globalThis[name], configurable: true, writable: true });
    if (!ctx || ctx.FederDom) return ctx;
    const Dom = require('../host/dom.js');
    // Attrappen ohne echte Kindknoten bekommen den Baum in ein Ersatz-Element.
    const mount = (el, ...a) => Dom.mount(typeof el.replaceChildren === 'function' ? el : fake.createElement('div'), ...a);
    ctx.FederBlood = require('../host/bridge.js');
    ctx.FederDom = { ...Dom, mount };
    for (const [name, file] of [['FederPack', 'pack.js'], ['FederImport', 'import-pack.js']]) if (fs.existsSync(path.join(host, file))) ctx[name] = require(path.join(host, file));
    return ctx;
  };
  vm.createContext = (ctx, ...rest) => create(runtime(ctx), ...rest);
  vm.runInContext = (code, ...rest) => runIn(swap(code), ...rest);
  vm.runInNewContext = (code, ctx, ...rest) => runNew(swap(code), runtime(ctx), ...rest);
  // dialog.test.js legt seine Attrappe vor dem require an: fehlende DOM-Methoden ergaenzen.
  const resolve = Module._resolveFilename;
  Module._resolveFilename = function (request, ...rest) {
    if (/dialog\.js$/.test(request) && globalThis.document) enrich(globalThis.document);
    return resolve.call(this, request, ...rest);
  };
  // web-editor.test.js und shared-office brauchen echte Kindknoten; ihre Elemente kennen nur append().
  const Dom = require('../host/dom.js'), plain = Dom.mount;
  Dom.mount = (el, ...a) => {
    if (el && !el.ownerDocument && !el.insertBefore && globalThis.document) {
      const doc = globalThis.document, make = doc.createElement, grow = (e) => {
        e.ownerDocument = doc;
        Object.defineProperty(e, 'childNodes', { get: () => e.children });
        e.appendChild = (c) => { e.children.push(c); return c; };
        e.insertBefore = (c, ref) => { e.children.splice(ref ? e.children.indexOf(ref) : e.children.length, 0, c); return c; };
        e.removeChild = (c) => { e.children.splice(e.children.indexOf(c), 1); return c; };
        e.removeAttribute = () => {};
        return e;
      };
      if (!doc.createTextNode) { doc.createTextNode = (s) => ({ nodeValue: s }); doc.createElement = (t) => grow(make(t)); }
      grow(el);
    }
    return plain(el, ...a);
  };
}
