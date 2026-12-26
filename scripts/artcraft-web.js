// Official, unmodified web distributions, including notices and fonts.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const versions = {
  wordcraft: ['0.22.0','ea3eeb3b4239964de05b27264e46fe0b2722f68b3bcffb3a2e7425ce5f416b40'],
  gridcraft: ['0.20.0','0ae1cc078775c692fcdb1f034367024d56f41cd143d9e47086f1b63796f07e4e'],
  deckcraft: ['0.20.0','43df09982a8472b7abf3519b9018c049f3b5024e77f7983ed7fd9644860e0551'],
  anicraft: ['0.3.0','a101150295ba83cb66e5c15d1d6a4161489a92210bae57b191287d66bc2152b0','vendor/artcraft/anicraft-web-0.3.0.zip'],
  stencilcraft: ['0.1.1','3f7d7999ef861be2a96aed1205e139a37df770f9593882e2c2f43daff36a254c','vendor/artcraft/stencilcraft-web-0.1.1.zip'],
  photocraft: ['0.24.6','70021a1f6c209a2aed6f408faa65baafe6c84981c2ad9200513ebeefaa9348d8'],
  vectorcraft: ['0.27.0','81f4c83d5f81a8db4a306624039a87a02093dea60cdbd9a9368bf2dafefe2c37'],
  pdfcraft: ['0.23.2','b5e754838b000e4ad1633cfe9f73b268a3a1dc905ffcfbfdbadd530c9358dedb'],
  filmcraft: ['0.21.1','76ac2218397c3a1452dd3b9c7f434be1040820e9d4eff0d6c25f272276200854'],
  lightcraft: ['0.23.0','faacfa9880e271130ddb2fa7f732a0fa5c9a10ce9cabe1b9aa8b193b4e60ed27'],
  designcraft: ['0.23.0','3d00ca5335d5caba4a801e899c62714db619f210a7c3eb3e38bdf6de5a4a1b55'],
  effectcraft: ['0.27.0','1ab5e26e1aee316f7bb7e8a2cdadcdec8cbf7f2d6f1f1f273c57b89e9d1b2cce'],
  figcraft: ['0.21.0','d67f3efca648206a0c986edb2a23f1fecb8cab4ec7539682abadf1acdad20be9'],
  texturecraft: ['0.7.4','a3e9927b5a2dd6300a9a847c2fddf391c42ce369cb29d1bd953a4c3f77eb7d58'],
  materialcraft: ['0.5.0','fe7f3c7295f7ab709702c5c8f23beee7b68eafdf06e73d55208fc29d7fa57120'],
  soundcraft: ['0.21.0','ab702786b24d2fcfde729825b606500f7ff602bd5c41552599e052a82eadd4e7'],
  cadcraft: ['0.22.1','822b417c3f4b176cdff55dbd35748d801ac70863cdfaf99ae61c6c3df490267c'],
  'craft-anything': ['0.7.0','3138e0beded43946368a98e5d270c4201b67fbc0a61f4312cd0782fba27e91c3']
};
module.exports = function install(dist) {
  const cache = path.resolve(__dirname, '../node_modules/.cache/artcraft');
  fs.mkdirSync(cache, { recursive:true });
  for (const [app,[version,digest,sourceArchive]] of Object.entries(versions)) {
    const name = app + '-web-' + version;
    const archive = path.join(cache, name + '.zip');
    if (!fs.existsSync(archive)) {
      if (sourceArchive) {
        fs.copyFileSync(path.resolve(__dirname,'..',sourceArchive),archive);
      } else {
        execFileSync('curl', ['-fsSL','--retry','3','-o',archive+'.part',
          'https://github.com/storytold/' + app + '/releases/download/v' + version + '/' + name + '.zip']);
        fs.renameSync(archive+'.part', archive);
      }
    }
    if (crypto.createHash('sha256').update(fs.readFileSync(archive)).digest('hex') !== digest) {
      fs.unlinkSync(archive);
      throw new Error('ArtCraft checksum mismatch: ' + name);
    }
    const target = path.join(dist,'artcraft');
    fs.mkdirSync(target,{recursive:true});
    if (process.platform === 'win32') execFileSync('tar',['-xf', archive,'-C',target]);
    else execFileSync('unzip',['-oq', archive,'-d',target]);
    const appDir = path.join(target,app);
    fs.renameSync(path.join(target,name),appDir);
    // PhotoCraft 0.24.6's split WASM loader imports its wasm-bindgen
    // snippet relative to app/, but the pinned upstream ZIP ships it only
    // alongside the boot loader. Reuse the exact release's same-hash module.
    if (app === 'photocraft' && version === '0.24.6') {
      const snippet = 'snippets/eframe-d31a8450ea12dfc1/inline0.js';
      const nestedSnippet = path.join(appDir, 'app', snippet);
      if (!fs.existsSync(nestedSnippet)) {
        fs.mkdirSync(path.dirname(nestedSnippet), {recursive:true});
        fs.copyFileSync(path.join(appDir,snippet), nestedSnippet);
      }
    }
  }
};
