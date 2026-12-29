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
