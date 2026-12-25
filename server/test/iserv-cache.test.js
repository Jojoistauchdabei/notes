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
  const reads=[];
  const cache=require('../iserv-cache')({
    file:u=>path.join(dir,u),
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
  const person=path.join(dir,'documents','alice');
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
