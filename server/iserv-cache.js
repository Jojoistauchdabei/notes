'use strict';
const fs = require('node:fs/promises');
const crypto = require('node:crypto');
const path = require('node:path');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const interval = 10 * 60_000;
const budget = 30 * 1024 ** 3;
const accounts = new Map();
let queue = Promise.resolve();

module.exports = ({file, key, list, download}) => {
  function clear(user) {
    accounts.delete(user);
    const dir = file(user) + '.documents';
    // Rename before asynchronous deletion so a new session cannot lose its files.
    const trash = dir + '.' + crypto.randomUUID();
    try { require('node:fs').renameSync(dir, trash); } catch { return; }
    fs.rm(trash, {recursive:true, force:true}).catch(()=>{});
  }

  async function get(user, name) {
    const state = accounts.get(user);
    const entry = state?.entries.get(name);
    if (!entry || Date.now()-entry.checked > interval*2) return;
    try {
      const buf = await fs.readFile(entry.path);
      const decipher = crypto.createDecipheriv('aes-256-gcm',key(),buf.subarray(0,12));
      decipher.setAAD(Buffer.from(entry.path));
      decipher.setAuthTag(buf.subarray(12,28));
      const bytes = Buffer.concat([decipher.update(buf.subarray(28)),decipher.final()]);
      if (accounts.get(user)===state && state.entries.get(name)===entry) return bytes;
    } catch { state.entries.delete(name); }
  }

  function schedule(user,c) {
    if (!accounts.has(user)) accounts.set(user,{entries:new Map(),last:0});
    const state=accounts.get(user);
    if (state.busy || Date.now()-state.last<interval) return;
    state.busy=true;
    queue=queue.then(async()=>{
      const active=()=>accounts.get(user)===state;
      if (!active()) return;
      const dir=file(user)+'.documents';
      await fs.mkdir(dir,{recursive:true,mode:0o700});
      const keep=new Set();
      let used=0;
      const folders=['Files','Wolke'];
      const visited=new Set();
      for (const folder of folders) {
        if (!active()) return;
        if (visited.has(folder)||folder.length>1200) continue;
        visited.add(folder);
        let rows;
        try { rows=(await list(user,c,folder)).content.data; }
        catch { continue; }
        for (const row of rows) {
          if (!active()) return;
          const part=row.name?.text||row.name;
          if (typeof part!=='string'||!part||/[\\/\0]/.test(part)||part==='.'||part==='..') continue;
          const name=folder+'/'+part;
          if (row.type?.id==='Folder') { folders.push(name); continue; }
          if (Number(row.size)>25*1024**2 || used>=budget) continue;
          const stamp=JSON.stringify([row.etag,row.date,row.size,row.version]);
          const id=hash(JSON.stringify([c.server,c.username,c.updated,name,stamp]));
          const target=path.join(dir,id);
          const old=state.entries.get(name);
          if (old?.path!==target) state.entries.delete(name);
          try {
            let stat=await fs.stat(target).catch(()=>null);
            if (!stat || Date.now()-stat.mtimeMs> (row.etag||row.date ? 86400000 : interval)) {
              const {bytes}=await download(user,name,true);
              if (!active()) return;
              if (used+bytes.length+28>budget) continue;
              const space=await fs.statfs(dir);
              if (space.bavail*space.bsize<2*1024**3) break;
              const iv=crypto.randomBytes(12);
              const cipher=crypto.createCipheriv('aes-256-gcm',key(),iv);
              cipher.setAAD(Buffer.from(target));
              const body=cipher.update(bytes);
              const tail=cipher.final();
              const data=Buffer.concat([iv,cipher.getAuthTag(),body,tail]);
              if (!active()) return;
              await fs.writeFile(target+'.tmp',data,{mode:0o600});
              await fs.rename(target+'.tmp',target);
              stat={size:data.length};
              await new Promise(resolve=>setTimeout(resolve,150));
            }
            used+=stat.size;
            keep.add(id);
            state.entries.set(name,{path:target,checked:Date.now()});
          } catch { /* One unsupported or unavailable file must not stop the scan. */ }
        }
      }
      if (!active()) return;
      for (const [name,entry] of state.entries)
        if (!keep.has(path.basename(entry.path))) state.entries.delete(name);
      for (const id of await fs.readdir(dir)) {
        if (!active()) return;
        if (!keep.has(id)) await fs.rm(path.join(dir,id),{force:true});
      }
    }).catch(()=>{}).finally(()=>{state.busy=false;state.last=Date.now()});
    return queue;
  }
  return {schedule,get,clear};
};
