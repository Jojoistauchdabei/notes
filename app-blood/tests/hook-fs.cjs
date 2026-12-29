/* Wie hook.cjs, aber fuer Tests, die js/<modul>.js als Text lesen und in vm ausfuehren:
 * liefert die Huelle und stellt jedem Kontext FederBlood und FederDom bereit. */
require('./hook.cjs');
const fs = require('fs'), path = require('path'), vm = require('vm');
const repo = fs.realpathSync(path.join(__dirname, '../.repo')), js = path.join(repo, 'js') + path.sep, host = path.join(__dirname, '../host');
if (process.env.FW_ORIGINAL !== '1') {
  const read = fs.readFileSync;
  fs.readFileSync = function (file, ...a) {
    const full = typeof file === 'string' ? path.resolve(file) : '', mine = full.startsWith(js) && path.join(host, full.slice(js.length));
    return read.call(this, mine && fs.existsSync(mine) ? mine : file, ...a);
  };
  const B = require('../host/bridge.js'), Dom = require('../host/dom.js');
  const give = (c) => { if (c && !c.FederBlood) { c.FederBlood = B; c.FederDom = Dom; } return c; };
  for (const [name, at] of [['createContext', 0], ['runInNewContext', 1]]) { const f = vm[name]; vm[name] = (...a) => { a[at] = give(a[at] || {}); return f.apply(vm, a); }; }
}
