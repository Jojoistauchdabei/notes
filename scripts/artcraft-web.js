// Official, unmodified web distributions, including notices and fonts.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const versions = {
  wordcraft: ['0.22.0','ea3eeb3b4239964de05b27264e46fe0b2722f68b3bcffb3a2e7425ce5f416b40'],
  gridcraft: ['0.20.0','0ae1cc078775c692fcdb1f034367024d56f41cd143d9e47086f1b63796f07e4e'],
  deckcraft: ['0.20.0','43df09982a8472b7abf3519b9018c049f3b5024e77f7983ed7fd9644860e0551']
};
module.exports = function install(dist) {
  const cache = path.resolve(__dirname, '../node_modules/.cache/artcraft');
  fs.mkdirSync(cache, { recursive:true });
  for (const [app,[version,digest]] of Object.entries(versions)) {
    const name = app + '-web-' + version;
    const archive = path.join(cache, name + '.zip');
    if (!fs.existsSync(archive)) {
      execFileSync('curl', ['-fsSL','--retry','3','-o',archive+'.part',
        'https://github.com/storytold/' + app + '/releases/download/v' + version + '/' + name + '.zip']);
      fs.renameSync(archive+'.part', archive);
    }
    if (crypto.createHash('sha256').update(fs.readFileSync(archive)).digest('hex') !== digest) {
      fs.unlinkSync(archive);
      throw new Error('ArtCraft checksum mismatch: ' + name);
    }
    const target = path.join(dist,'artcraft');
    fs.mkdirSync(target,{recursive:true});
    if (process.platform === 'win32') execFileSync('tar',['-xf', archive,'-C',target]);
    else execFileSync('unzip',['-oq', archive,'-d',target]);
    fs.renameSync(path.join(target,name),path.join(target,app));
  }
};
