const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname,'..');
const read = f => fs.readFileSync(path.join(root,f),'utf8');

test('offline PDF renderer loads same-origin assets and disallows eval', ()=>{
  const app = read('js/app.js');
  const worker = read('js/gnpdf-worker.js');
  assert.match(app,/js\/vendor\/pdfjs-4\.10\.38\//);
  assert.doesNotMatch(app,/https:\/\/[^'"]+\/pdf(?:js-dist|\.js)/);
  assert.match(app,/isEvalSupported: false/);
  assert.match(worker,/isEvalSupported: false/);
  assert.match(app,/2400 \/ Math\.max/);
  assert.match(worker,/2400 \/ Math\.max/);
  assert.match(app,/maxImageSize: 16000000/);
  assert.match(worker,/maxImageSize: 16000000/);
  assert.match(app,/PDF\.js Worker: .*Hauptthread:/);
  assert.match(app,/pdf-timeout'\)\), 90000/);
  assert.match(app,/renderError/);
  assert.match(app,/replace\(\/\[&<>"'\]\/g/);
  assert.match(read('server/index.js'), /'\.mjs': 'text\/javascript/);
});

test('pinned PDF modules, CMaps and fonts are included in offline cache', ()=>{
  const base = 'js/vendor/pdfjs-4.10.38/';
  const assets = JSON.parse(/const PDF_ASSETS = (\[[^\]]+\]);/.exec(read('sw.js'))[1]);
  assert.match(read('sw.js'),/ASSETS\.concat\(PDF_ASSETS\)/);
  for (const important of ['pdf.min.mjs','pdf.worker.min.mjs','standard_fonts/LiberationSans-Regular.ttf','cmaps/Adobe-Japan1-UCS2.bcmap']) assert(assets.includes(base+important),important);
  const files = [];
  function walk(dir) {
    for (const f of fs.readdirSync(path.join(root,dir),{withFileTypes:true})) {
      if (f.isDirectory()) walk(dir+'/'+f.name);
      else if (!f.name.startsWith('LICENSE') && f.name !== 'README.txt') files.push(dir+'/'+f.name);
    }
  }
  walk(base.slice(0,-1));
  assert.deepEqual(assets.slice().sort(),files.sort());
  for (const license of ['LICENSE','standard_fonts/LICENSE_FOXIT','standard_fonts/LICENSE_LIBERATION','cmaps/LICENSE']) assert(fs.existsSync(path.join(root,base+license)));
});

test('out-of-range PDF import range is clamped before iterating', ()=>{
  const {parsePageRange} = require('../js/pages-import');
  assert.deepEqual(parsePageRange('1-99999999999',3),[1,2,3]);
});
