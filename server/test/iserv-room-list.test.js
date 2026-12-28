'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const vm=require('node:vm');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'fw-iserv-rooms-'));
process.env.FW_DATA_DIR=tmp;process.env.FW_SESSION_SECRET='test-iserv-secret';process.env.FW_ISERV_ALLOW_LOCAL='1';
const iserv=require('../iserv.js');
const ME='@student:school',server='http://127.0.0.1:9';

/* The real client functions; only the export line gains the closure-private ones. */
const marker='root.FederwerkIserv={';
const source=fs.readFileSync(path.join(__dirname,'../../js/iserv.js'),'utf8');
assert.equal(source.split(marker).length,2);
const context={document:{addEventListener(){}},localStorage:{getItem:()=>null,setItem(){}},URL,console,Date:class extends Date{static now(){return 1}}};
vm.runInNewContext(source.replace(marker,"current='messages';"+marker+'collect,render,'),context,{filename:'js/iserv.js'});
const plain=value=>JSON.parse(JSON.stringify(value));
const collect=raw=>plain(context.FederwerkIserv.collect('messages',raw,{username:'student',server}));
const render=raw=>context.FederwerkIserv.render({content:raw});

/* Upstream IServ: login pages plus one configurable Matrix answer. */
let upstream={type:'application/json',body:'{}'};
const originalFetch=globalThis.fetch;
globalThis.fetch=async(target,options={})=>{
  const url=new URL(target);
  const reply=(body,status=200,headers={})=>{const r=new Response(body,{status,headers});Object.defineProperty(r,'url',{value:url.href});return r};
  if(url.pathname==='/_matrix/client/v3/sync'||url.pathname.endsWith('/messages'))return reply(upstream.body,200,{'content-type':upstream.type});
  if(url.pathname.endsWith('/state/m.room.encryption'))return reply('{}',404);
  if(url.pathname==='/iserv/messenger/authenticate')return reply(JSON.stringify({access_token:'matrix-secret',user_id:ME}),200,{'content-type':'application/json'});
  if(url.pathname==='/iserv/auth/login'&&options.method==='POST')return reply('<meta http-equiv="refresh" content="0; url=/iserv/app/authentication/redirect?state=ok&amp;code=ok">');
  if(url.pathname==='/iserv/app/authentication/redirect')return reply(null,302,{location:'/iserv/','set-cookie':'IServSession=good; Path=/'});
  if(url.pathname==='/iserv/'&&!new Headers(options.headers).get('cookie')?.includes('IServSession=good'))return reply('<form action="/iserv/auth/login"><input type="hidden" name="_csrf" value="tok"><input name="_username"><input name="_password"></form>',200,{'set-cookie':'SID=pre; Path=/'});
  if(url.pathname.startsWith('/iserv/file/api/list'))return reply('{"data":[]}',200,{'content-type':'application/json'});
  return reply('home');
};
test.after(()=>{globalThis.fetch=originalFetch;fs.rmSync(tmp,{recursive:true,force:true})});

async function request(body,query,type='application/json'){
  upstream={type,body:typeof body==='string'?body:JSON.stringify(body)};
  await iserv.connect('alice',{server,username:'student',password:'pw'}); // also empties the cache
  const first=await iserv.request('alice','messages',query),second=await iserv.request('alice','messages',query);
  assert.equal(first.cached,false);assert.equal(second.cached,true);
  assert.deepEqual(plain(second.content),plain(first.content));
  return plain(first.content);
}
/* Full snapshot, as the server returned it before, against the projected answer. */
async function compare(sync){
  const full={...sync,currentUserId:ME},slim=await request(sync);
  assert.equal(slim.currentUserId,ME);
  assert.deepEqual(collect(slim),collect(full));
  assert.equal(render(slim),render(full));
  return {slim,rows:collect(full),html:render(full)};
}
const event=(type,content,extra={})=>({type,content,sender:'@teacher:school',event_id:'$last',origin_server_ts:1700000000000,unsigned:{age:5},...extra});
const text=event('m.room.message',{msgtype:'m.text',body:'Morgen <Test>',format:'org.matrix.custom.html',formatted_body:'x'});
const member=(id,membership,displayname)=>event('m.room.member',{membership,displayname,avatar_url:'mxc://school/a'},{state_key:id});
const name=value=>event('m.room.name',{name:value},{state_key:''});
const mine=member(ME,'join','Ich');
const room=(state,events=[text],unread={notification_count:1,highlight_count:0})=>({state:{events:state},timeline:{events,limited:true,prev_batch:'p'},ephemeral:{events:[]},account_data:{events:[]},summary:{},...(unread?{unread_notifications:unread}:{})});
const sync=(...rooms)=>({next_batch:'s1',device_one_time_keys_count:{},account_data:{events:[]},rooms:{join:Object.fromEntries(rooms.map((r,i)=>['!r'+(9-i)+':school',r])),invite:{},leave:{}}});

test('room names survive: named, DM, unnamed group, departed member, nobody else',async()=>{
  const {slim,html}=await compare(sync(
    room([event('m.room.create',{}),mine,member('@a:school','join','Ada'),name('Klasse 9')]),
    room([mine,member('@b:school','join','Berta')]),
    room([mine,member('@c:school','join','Cem'),member('@d:school','join','Dora')]),
    room([member('@e:school','leave','Weg'),mine,member('@f:school','join','Finn')]),
    room([mine,member('@g:school','join')]),
    room([mine]),
    room([name(''),mine,member('@h:school','join','Hana')])
  ));
  assert.deepEqual([...html.matchAll(/<strong>(.*?)<\/strong>/g)].map(x=>x[1]),['Klasse 9','Berta','Cem','Finn','@g:school','!r4:school','Hana']);
  assert.deepEqual(Object.keys(slim.rooms.join),['!r9:school','!r8:school','!r7:school','!r6:school','!r5:school','!r4:school','!r3:school']);
  assert.ok(!JSON.stringify(slim).includes('avatar_url'));
});

test('last event decides rows and preview: encrypted, reaction, own message, none',async()=>{
  const reaction=event('m.reaction',{'m.relates_to':{key:'👍'}},{event_id:'$reaction'});
  const {rows,html}=await compare(sync(
    room([name('A')],[event('m.room.encrypted',{ciphertext:'secret'})]),
    room([name('B')],[reaction]),
    room([name('C')],[text,reaction]),
    room([name('D')],[{...text,sender:ME}]),
    room([name('E')],[]),
    {}
  ));
  assert.deepEqual(rows.map(r=>r.title),['A']);
  assert.match(html,/Verschlüsselte Nachricht/);
  assert.match(html,/Morgen &lt;Test&gt;/);
});

test('an absent unread count still alerts, 0 does not',async()=>{
  const {rows,slim}=await compare(sync(...[{notification_count:0},{notification_count:1},{},null].map((unread,i)=>room([name('R')],[{...text,event_id:'$'+i}],unread))));
  assert.deepEqual(rows.map(r=>r.alert),[false,true,true,true]);
  assert.equal('unread_notifications' in slim.rooms.join['!r6:school'],false);
});

test('missing rooms, empty join and non-JSON answers keep their shape',async()=>{
  assert.deepEqual((await compare({next_batch:'s1'})).slim,{currentUserId:ME});
  assert.deepEqual((await compare({rooms:{invite:{}}})).slim.rooms,{});
  assert.deepEqual((await compare({rooms:{join:{}}})).slim.rooms,{join:{}});
  assert.equal(await request('<p>Wartung</p>',{},'text/html'),'<p>Wartung</p>');
  assert.equal(await request('null'),null);
});

test('the per-room answer is not projected',async()=>{
  const body={chunk:[text],start:'a',end:'b',state:[mine]};
  assert.deepEqual(await request(body,{room:'!r1:school'}),{...body,roomEncryption:'unencrypted'});
});
