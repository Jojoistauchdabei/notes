/* host/app.js mit seinen Teilen (host/PARTS.json) als ein Quelltext, ohne die Module davor. */
const fs = require('fs'), path = require('path'), host = path.join(__dirname, '../host');
const names = [...JSON.parse(fs.readFileSync(path.join(host, 'PARTS.json'), 'utf8'))['app.js'], 'app.js'];
// Huellen sind eigene Module und kommen ueber require; uebrig bleibt der Code der App selbst.
const own = names.filter((n) => !fs.readFileSync(path.join(host, n), 'utf8').includes('module.exports'));
module.exports = { names, own, shells: names.filter((n) => !own.includes(n)), read: (read = fs.readFileSync) => own.map((n) => read(path.join(host, n), 'utf8')).join('\n') };
