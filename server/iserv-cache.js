'use strict';
const fs = require('node:fs/promises');
const crypto = require('node:crypto');
const path = require('node:path');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const interval = 10 * 60_000;
const budget = 30 * 1024 ** 3;

let queue = Promise.resolve();

module.exports = ({file, home, list, download}) => {
  const accounts = new Map();
  function directory(user) {
    if (home) {
      const dir=path.join(home(user),'IServ');
      const legacy=path.join(path.dirname(file(user)),'documents',String(user));
      const sync=require('node:fs');
      if (!sync.existsSync(dir)&&sync.existsSync(legacy)) sync.renameSync(legacy,dir);
      return dir;
    }
    const id=String(user);
    const safe=/^[a-zA-Z0-9_-]{1,128}$/.test(id)?id:'~'+hash(id);
    return path.join(path.dirname(file(user)), 'documents', safe);
  }

  async function save(target,bytes,active) {
    await fs.mkdir(path.dirname(target),{recursive:true,mode:0o700});
    if (!active()) return;
    const tmp=path.join(path.dirname(target),'.tmp-'+crypto.randomUUID());
    await fs.writeFile(tmp,bytes,{mode:0o600,flag:'wx'});
    try {
      if (active()) await fs.rename(tmp,target);
    } finally { await fs.rm(tmp,{force:true}); }
  }

  async function prune(dir,keep,active,unavailable) {
    if (unavailable.has(dir)) return;
    for (const item of await fs.readdir(dir,{withFileTypes:true})) {
      if (!active()) return;
      const target=path.join(dir,item.name);
      if (item.isDirectory()) {
        await prune(target,keep,active,unavailable);
        if (active() && !keep.has(target)) await fs.rmdir(target).catch(()=>{});
      } else if (!keep.has(target)) await fs.unlink(target);
    }
  }
  function clear(user) {
    accounts.delete(user);
    retire(directory(user));
    retire(file(user)+'.documents');
  }
  function retire(dir) {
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
      const bytes = await fs.readFile(entry.path);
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
      const dir=directory(user);
      await fs.mkdir(dir,{recursive:true,mode:0o700});
      const secret=home?await fs.readFile(path.join(home(user),'.secret')):null;
      const manifest=path.join(dir,'.versions.json');
      const previous=await fs.readFile(manifest,'utf8').then(JSON.parse).catch(()=>({}));
      const versions=Object.create(null);
      const keep=new Set([manifest]);
      const unavailable=new Set();
      let used=0;
      const folders=['Files','Wolke'];
      const visited=new Set();
      for (const folder of folders) {
        if (!active()) return;
        if (visited.has(folder)||folder.length>1200) continue;
        visited.add(folder);
        const localFolder=path.join(dir,folder.replace(/^Files(?=\/|$)/,'Home'));
        keep.add(localFolder);
        await fs.mkdir(localFolder,{recursive:true,mode:0o700});
        if (!active()) return;
        let rows;
        try { rows=(await list(user,c,folder)).content.data; }
        catch {
          unavailable.add(localFolder);
          for (const [name,id] of Object.entries(previous))
            if (name.startsWith(folder+'/')) versions[name]=id;
          continue;
        }
        for (const row of rows) {
          if (!active()) return;
          const part=row.name?.text||row.name;
          if (typeof part!=='string'||!part||/[\\/\0]/.test(part)||part==='.'||part==='..') continue;
          const name=folder+'/'+part;
          if (row.type?.id==='Folder') { folders.push(name); continue; }
          if (Number(row.size)>25*1024**2 || used>=budget) continue;
          const stamp=JSON.stringify([row.etag,row.date,row.size,row.version]);
          const version=JSON.stringify([c.server,c.username,c.updated,name,stamp]);
          const id=secret?crypto.createHmac('sha256',secret).update(version).digest('hex'):hash(version);
          const target=path.join(dir,name.replace(/^Files\//,'Home/'));
          const old=state.entries.get(name);
          if (old?.id!==id) state.entries.delete(name);
          try {
            let stat=previous[name]===id ? await fs.stat(target).catch(()=>null) : null;
            if (!stat || Date.now()-stat.mtimeMs> (row.etag||row.date ? 86400000 : interval)) {
              const {bytes}=await download(user,name,true);
              if (!active()) return;
              if (used+bytes.length>budget) continue;
              const space=await fs.statfs(dir);
              if (space.bavail*space.bsize<2*1024**3) break;
              await save(target,bytes,active);
              if (!active()) return;
              stat={size:bytes.length};
              await new Promise(resolve=>setTimeout(resolve,150));
            }
            if (used+stat.size>budget) continue;
            used+=stat.size;
            keep.add(target);
            versions[name]=id;
            state.entries.set(name,{id,path:target,checked:Date.now()});
          } catch { /* One unsupported or unavailable file must not stop the scan. */ }
        }
      }
      if (!active()) return;
      for (const [name,entry] of state.entries)
        if (!keep.has(entry.path)) state.entries.delete(name);
      await save(manifest,JSON.stringify(versions),active);
      if (!active()) return;
      retire(file(user)+'.documents');
      await prune(dir,keep,active,unavailable);
    }).catch(()=>{}).finally(()=>{state.busy=false;state.last=Date.now()});
    return queue;
  }
  return {schedule,get,clear};
};
