'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function home(id) {
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error('Invalid user ID');
  const dir = path.join(process.env.FW_DATA_DIR || '/srv/federwerk/data', 'users', id);
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const secret = path.join(dir,'.secret');
  if (!fs.existsSync(secret)) {
    try { fs.writeFileSync(secret,crypto.randomBytes(32),{mode:0o600,flag:'wx'}); }
    catch (e) { if (e.code!=='EEXIST') throw e; }
  }
  return dir;
}
module.exports={home};
