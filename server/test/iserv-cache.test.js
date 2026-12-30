const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
test('IServ document cache walks Home and Wolke, updates, expires and clears',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'fw-cache-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  let now=Date.now(),version=1;
  t.mock.method(Date,'now',()=>now);
  const home=u=>path.join(dir,'home',u);
  await fs.mkdir(home('alice'),{recursive:true});
  await fs.writeFile(path.join(home('alice'),'.secret'),'test secret');
  const reads=[];
  const cache=require('../iserv-cache')({
    file:u=>path.join(dir,u),home,
    list:async(u,c,folder)=>({content:{data:{
      Files:[{name:{text:'Schule'},type:{id:'Folder'}}],
      'Files/Schule':[{name:'Blatt.pdf',date:version}],
      Wolke:version===1?[{name:'Mail.txt',date:1}]:[]
    }[folder]}}),
    download:async(u,name)=>{reads.push(name);return {bytes:Buffer.from('private data '+version)}}
  });
  const c={server:'https://example.org',username:'a'};
  await cache.schedule('alice',c);
  assert.deepEqual(reads,['Wolke/Mail.txt','Files/Schule/Blatt.pdf']);
  assert.equal(String(await cache.get('alice','Wolke/Mail.txt')),'private data 1');
  assert.equal(await cache.get('bob','Wolke/Mail.txt'),undefined);
  const person=path.join(home('alice'),'IServ');
  assert.equal(await fs.readFile(path.join(person,'Home','Schule','Blatt.pdf'),'utf8'),'private data 1');
  assert.equal(await fs.readFile(path.join(person,'Wolke','Mail.txt'),'utf8'),'private data 1');
  now+=610000;
  await cache.schedule('alice',c);
  assert.equal(reads.length,2);
  now+=610000;version++;
  await cache.schedule('alice',c);
  assert.equal(await cache.get('alice','Wolke/Mail.txt'),undefined);
  assert.equal(String(await cache.get('alice','Files/Schule/Blatt.pdf')),'private data 2');
  await assert.rejects(fs.stat(path.join(person,'Wolke','Mail.txt')),{code:'ENOENT'});
  cache.clear('alice');
  assert.equal(await cache.get('alice','Files/Schule/Blatt.pdf'),undefined);
});

const HOUR=3600000,DAY=24*HOUR;
const c={server:'https://example.org',username:'a',updated:1};
async function setup(t) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'fw-cache-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const s={now:Date.now(),reads:[],fail:false,content:'v1',person:path.join(dir,'documents','alice'),
    data:{
      Files:[{name:{text:'Schule'},type:{id:'Folder'}},{name:'a.pdf',date:{display:'01.02.2026'},size:2}],
      'Files/Schule':[{name:'b.pdf',date:'01.02.2026',size:2}],
      Wolke:[{name:'c.pdf',date:{display:'Mon, 02 Feb 2026 10:00:00 GMT'},size:2},{name:'d.pdf',etag:'x',size:2}]
    }};
  s.all=['Files/Schule/b.pdf','Files/a.pdf','Wolke/c.pdf','Wolke/d.pdf'];
  t.mock.method(Date,'now',()=>s.now);
  const create=()=>require('../iserv-cache')({
    file:u=>path.join(dir,u),
    list:async(u,_,folder)=>({content:{data:s.data[folder]}}),
    download:async(u,name)=>{s.reads.push(name);if(s.fail)throw new Error('offline');return {bytes:Buffer.from(s.content)}}
  });
  s.cache=create();
  s.restart=()=>{s.cache=create()};
  s.scan=async(after=0)=>{s.now+=after;s.reads=[];await s.cache.schedule('alice',c);return s.reads.sort()};
  s.read=name=>fs.readFile(path.join(s.person,name.replace(/^Files/,'Home')),'utf8').catch(()=>null);
  s.stored=async()=>{const found=[];for(const name of s.all)if(await s.read(name)!==null)found.push(name);return found};
  return s;
}

test('IServ document cache keeps unchanged files for days and refreshes them within a week',async t=>{
  const s=await setup(t);
  assert.deepEqual(await s.scan(),s.all);
  assert.deepEqual(await s.scan(25*HOUR),[]);
  assert.equal(String(await s.cache.get('alice','Wolke/c.pdf')),'v1');
  s.content='v2';
  assert.deepEqual(await s.scan(6*DAY),s.all);
  assert.equal(String(await s.cache.get('alice','Wolke/c.pdf')),'v2');
});

test('IServ document cache spreads refreshes of equally old files over the week',async t=>{
  const s=await setup(t),names=Array.from({length:40},(_,i)=>'f'+i+'.pdf');
  t.mock.method(global,'setTimeout',setImmediate);
  s.data={Files:[],Wolke:names.map(name=>({name,date:{display:'x'}}))};
  s.now=Date.UTC(2026,0,1,12,0,0);
  await s.scan();
  const start=s.now;
  for(const name of names) await fs.utimes(path.join(s.person,'Wolke',name),start/1000,start/1000);
  const days=[];
  for(let day=1;day<=7;day++){
    const reads=await s.scan(start+day*DAY-s.now);
    days.push(reads.length);
    for(const name of reads)await fs.utimes(path.join(s.person,name),s.now/1000,s.now/1000);
  }
  assert.equal(days[0],0);
  assert.equal(days.reduce((a,b)=>a+b),names.length);
  assert.ok(Math.max(...days)<names.length*.6,'bunched: '+days);
});

test('IServ document cache downloads exactly the changed files',async t=>{
  const s=await setup(t);
  await s.scan();
  s.data.Wolke[0].date={display:'Tue, 03 Feb 2026 10:00:00 GMT'};s.data['Files/Schule'][0].size=3;s.content='new';
  assert.deepEqual(await s.scan(HOUR),['Files/Schule/b.pdf','Wolke/c.pdf']);
  assert.equal(String(await s.cache.get('alice','Wolke/c.pdf')),'new');
  assert.equal(String(await s.cache.get('alice','Files/Schule/b.pdf')),'new');
  assert.equal(String(await s.cache.get('alice','Files/a.pdf')),'v1');
});

test('IServ document cache refreshes files without a usable date sooner',async t=>{
  const s=await setup(t);
  s.data={Files:[{name:'none.pdf'}],Wolke:[{name:'empty.pdf',date:{display:''}},{name:'dated.pdf',date:{display:'x'}}]};
  await s.scan();
  assert.deepEqual(await s.scan(HOUR),['Files/none.pdf']);
  assert.deepEqual(await s.scan(24*HOUR),['Files/none.pdf','Wolke/empty.pdf']);
});

test('IServ document cache keeps unchanged copies when a refresh fails, but not outdated or removed ones',async t=>{
  const s=await setup(t);
  await s.scan();
  s.fail=true;
  assert.deepEqual(await s.scan(8*DAY),s.all);
  assert.deepEqual(await s.stored(),s.all);
  // The manifest entries survive too: every copy is still known after a restart.
  s.restart();s.data.Wolke[0].size=9;s.data.Files.pop();
  assert.deepEqual(await s.scan(HOUR),['Files/Schule/b.pdf','Wolke/c.pdf','Wolke/d.pdf']);
  assert.deepEqual(await s.stored(),['Files/Schule/b.pdf','Wolke/d.pdf']);
  assert.equal(await s.cache.get('alice','Wolke/c.pdf'),undefined);
  s.fail=false;
  assert.deepEqual(await s.scan(HOUR),['Files/Schule/b.pdf','Wolke/c.pdf','Wolke/d.pdf']);
});

test('IServ document cache keeps unchanged copies when the disk is nearly full',async t=>{
  const s=await setup(t);
  await s.scan();
  const statfs=t.mock.method(fs,'statfs',async()=>({bavail:1,bsize:4096}));
  assert.deepEqual(await s.scan(8*DAY),[]);
  assert.deepEqual(await s.stored(),s.all);
  s.data.Wolke.pop();
  await s.scan(HOUR);
  assert.deepEqual(await s.stored(),s.all.slice(0,3));
  statfs.mock.restore();
  assert.deepEqual(await s.scan(HOUR),s.all.slice(0,3));
});

test('IServ document cache keeps unchanged copies when its budget is used up',async t=>{
  const s=await setup(t);
  await s.scan();
  const stat=fs.stat;
  t.mock.method(fs,'stat',async file=>{const found=await stat(file);return file.endsWith('a.pdf')?{size:30*1024**3,mtimeMs:found.mtimeMs}:found});
  s.data.Wolke.push({name:'e.pdf',date:'x'});
  assert.deepEqual(await s.scan(8*DAY),[]);
  assert.deepEqual(await s.stored(),s.all);
});

test('IServ document cache accepts a cache written by earlier versions',async t=>{
  const s=await setup(t),versions={};
  for(const name of s.all){
    const row=s.data[path.dirname(name)].find(row=>row.name===path.basename(name));
    const stamp=JSON.stringify([row.etag,row.date,row.size,row.version]);
    versions[name]=require('node:crypto').createHash('sha256').update(JSON.stringify([c.server,c.username,c.updated,name,stamp])).digest('hex');
    const target=path.join(s.person,name.replace(/^Files/,'Home'));
    await fs.mkdir(path.dirname(target),{recursive:true});
    await fs.writeFile(target,'old');
  }
  await fs.writeFile(path.join(s.person,'.versions.json'),JSON.stringify(versions));
  assert.deepEqual(await s.scan(25*HOUR),[]);
  assert.deepEqual(await s.stored(),s.all);
  assert.equal(String(await s.cache.get('alice','Files/a.pdf')),'old');
});
