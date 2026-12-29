/* Leitet require('…/js/<modul>.js') auf host/<modul>.js um, sofern portiert. So laufen
 * die vorhandenen Tests unveraendert gegen Blood:
 *   node --require ./app-blood/tests/hook.cjs --test tests/ink-index.test.js */
const Module = require('module'), fs = require('fs'), path = require('path');
const repo = fs.existsSync(path.join(__dirname, '../.repo')) ? fs.realpathSync(path.join(__dirname, '../.repo')) : path.join(__dirname, '../..');
const js = path.join(repo, 'js') + path.sep, host = path.join(__dirname, '../host');
const original = Module._resolveFilename;
Module._resolveFilename = function (...args) {
  const file = original.apply(this, args);
  if (process.env.FW_ORIGINAL !== '1' && typeof file === 'string' && file.startsWith(js)) {
    const mine = path.join(host, file.slice(js.length));
    if (fs.existsSync(mine)) return mine;
  }
  return file;
};

/* Manche Tests lesen js/<modul>.js als Text und fuehren ihn in einem eigenen vm-Kontext aus:
 * auch dort die Huelle liefern und ihr die Laufzeit als Globale mitgeben. */
if (process.env.FW_ORIGINAL !== '1') {
  const vm = require('vm'), read = fs.readFileSync, create = vm.createContext;
  fs.readFileSync = function (file, ...rest) {
    const full = typeof file === 'string' ? path.resolve(file) : '';
    const mine = full.startsWith(js) ? path.join(host, full.slice(js.length)) : '';
    return read.call(this, mine && fs.existsSync(mine) ? mine : file, ...rest);
  };
  const inject = (ctx) => {
    for (const [name, file] of [['FederBlood', 'bridge.js'], ['FederDom', 'dom.js'], ['FederPack', 'pack.js']]) {
      if (!(name in ctx) && fs.existsSync(path.join(host, file))) Object.defineProperty(ctx, name, { value: require(path.join(host, file)), configurable: true, writable: true });
    }
    return ctx;
  };
  vm.createContext = function (ctx = {}, ...rest) { return create.call(this, inject(ctx), ...rest); };
  const runNew = vm.runInNewContext;
  vm.runInNewContext = function (code, ctx = {}, ...rest) { return runNew.call(this, code, inject(ctx), ...rest); };
}
