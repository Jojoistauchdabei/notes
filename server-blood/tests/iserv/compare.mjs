// Vergleicht den Blood-Server mit dem Node-Server gegen je eine IServ-Attrappe.
// Aufruf: node compare.mjs [/pfad/zum/blood-server] [routes|data|smtp]
// smtp braucht Port 465/587 und ein eigenes CA-Buendel: siehe smtp.sh
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const here=path.dirname(fileURLToPath(import.meta.url));
const BIN=process.argv[2]||'/tmp/iserv-server';
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'fw-iserv-cmp-'));
const MODE=process.argv[3]||'routes';
const SECRET='vergleich-geheim';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const PNG=Buffer.from([137,80,78,71,13,10,26,10]);
const PDF=Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 300]>>endobj\ntrailer<</Root 1 0 R>>');
const defaults=()=>({twoFactor:false,totp:'otp',badLogin:false,foreignRedirect:false,messenger:true,probe:200,probeBody:null,list:200,listType:'application/json',listBody:null,cloud:207,cloudBody:null,cloudFile:'ok',principal:'schüler 1',file:'ok',fileType:null,encrypted:false,encryption:null,sync:null,messages:null,upload:200,uploadBody:'{"content_uri":"mxc://school/up"}',send:'{"event_id":"$ok","n":1.0}',media:'jpeg',mail:200,mailBody:null,mailType:'application/json',mailPage:'ok',folders:'v2',part:'ok',disposition:"attachment; filename*=UTF-8''%C3%9Cbung%20%231.pdf",calendar:'ics',sources:null,task:'form',form:null,submit:302,submitLocation:'/iserv/exercise/show/7',submitBody:'',submitType:'text/html',thumb:'image/png',hang:null,tree:null});

class School{
  constructor(){this.s=defaults();this.log=[];this.server=http.createServer((q,r)=>{const c=[];q.on('data',x=>c.push(x));q.on('end',()=>{try{this.handle(q,r,Buffer.concat(c))}catch(e){console.error('Attrappe',e);r.destroy()}})})}
  async start(){await new Promise(r=>this.server.listen(0,'127.0.0.1',r));this.url='http://127.0.0.1:'+this.server.address().port}
  handle(q,r,body){
    const s=this.s,u=q.url,h=q.headers,cookie=h.cookie||'';
    const keep={};for(const k of ['cookie','accept','authorization','depth','content-type','x-iserv-csrf-protection','referer','origin','content-length','user-agent'])if(h[k]!==undefined)keep[k]=h[k];
    const norm=x=>String(x).replaceAll(this.url,'SCHOOL').replace(/----Federwerk[0-9a-f]{24}/g,'BOUNDARY').replace(/(m\.room\.message\/)[0-9a-f]{24}/,'$1TXN');
    for(const k in keep)keep[k]=norm(keep[k]);
    this.log.push({m:q.method,u:norm(u),h:keep,b:norm(body.toString('latin1'))});
    if(s.hang&&u.includes(s.hang))return; // antwortet nie
    const send=(st,b,hd={})=>{r.writeHead(st,hd);r.end(b)},html=(b,hd={})=>send(200,b,{'content-type':'text/html; charset=utf-8',...hd}),json=(b,st=200)=>send(st,typeof b==='string'?b:JSON.stringify(b),{'content-type':'application/json'});
    if(u.startsWith('/remote.php/dav/files/')){
      if(q.method==='PROPFIND'){
        if(s.cloud!==207)return send(s.cloud,'');
        const base=decodeURIComponent(u);
        const tree=s.tree?.[ 'Wolke'+(base.replace(/^\/remote.php\/dav\/files\/[^/]*\//,'').replace(/\/$/,'')?'/'+base.replace(/^\/remote.php\/dav\/files\/[^/]*\//,'').replace(/\/$/,''):'')];
        const rows=tree||[{name:'Heft & Co.pdf',size:14,date:'Wed, 25 Dec 2026 10:00:00 GMT'},{name:'Größe',folder:true},{name:'17 a.txt',size:0,noname:true}];
        const enc=x=>encodeURI(x).replaceAll('&','&amp;').replaceAll('#','%23');
        const b=s.cloudBody??'<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"><d:response><d:href>'+enc(base)+'</d:href><d:propstat><d:prop><d:displayname>x</d:displayname><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response>'+rows.map(f=>'<d:response><d:href>'+enc(base+(base.endsWith('/')?'':'/')+f.name)+(f.folder?'/':'')+'</d:href><d:propstat><d:prop>'+(f.noname?'':'<d:displayname>'+f.name.replaceAll('&','&amp;')+'</d:displayname>')+(f.folder?'':'<d:getcontentlength>'+f.size+'</d:getcontentlength>')+'<d:getlastmodified>'+(f.date||'')+'</d:getlastmodified><d:resourcetype>'+(f.folder?'<d:collection />':'')+'</d:resourcetype></d:prop></d:propstat></d:response>').join('')+'</d:multistatus>';
        return send(207,b,{'content-type':'application/xml'});
      }
      if(s.cloudFile==='big'){r.writeHead(200,{'content-type':'application/pdf','content-length':String(26*1024*1024)});r.write('x');return}
      if(s.cloudFile==='html')return html('login');
      if(s.cloudFile===404)return send(404,'x');
      return send(200,PDF,{'content-type':'application/pdf'});
    }
    if(u==='/remote.php/dav/'&&q.method==='PROPFIND')return s.principal===null?send(500,''):send(207,'<d:multistatus xmlns:d="DAV:"><d:response><d:propstat><d:prop><d:current-user-principal><d:href>/remote.php/dav/principals/users/'+encodeURIComponent(s.principal)+'/</d:href></d:current-user-principal></d:prop></d:propstat></d:response></d:multistatus>');
    const good=cookie.includes('IServSession=good');
    if(u==='/iserv/'&&good)return html('home');
    if(u==='/iserv/')return html('<form action="/iserv/auth/login?_target_path=%2Fiserv%2F"><input type="hidden" name="_csrf" value="to k&uuml;"><input name="_username" value="vor"><input name="_password"></form>',{'set-cookie':['SID=pre; Path=/','x=1; HttpOnly']});
    if(u.startsWith('/iserv/auth/login?')){
      if(s.foreignRedirect)return send(302,'',{location:'//evil.example/x'});
      if(s.badLogin)return html('<p>Anmeldung fehlgeschlagen!</p>');
      if(s.twoFactor)return send(302,'',{location:'twofactor/confirm'});
      return html('<META HTTP-EQUIV="refresh" content="0; URL=/iserv/app/authentication/redirect?state=ok&amp;code=ok">');
    }
    if(u==='/iserv/auth/twofactor/confirm'&&q.method==='GET')return html(s.totp==='otp'?'<form method="post"><input name="two_factor_login_form[_token]" value="q"></form>':'<form method=post action="/iserv/auth/twofactor/confirm"><input type=text name="_two_factor_token"></form>');
    if(u==='/iserv/auth/twofactor/confirm')return body.toString().includes('123456')?send(302,'',{location:'/iserv/','set-cookie':'IServSession=good; Path=/'}):html('<input name="_two_factor_token">');
    if(u.startsWith('/iserv/app/authentication/redirect?'))return send(302,'',{location:'/iserv/','set-cookie':'IServSession=good; Path=/'});
    if(u==='/iserv/messenger/')return s.messenger?html('m'):send(404,'');
    if(u==='/iserv/messenger/authenticate')return json({access_token:'matrix-secret',user_id:'@student:school'});
    if(u==='/iserv/mail')return s.mailPage==='ok'?html('<script id="php-data" type="application/json">{"accounts":{"valid":{"x y":1,"andere@school.example":{},"Student@School.example":{}}}}</script>'):s.mailPage==='none'?send(404,''):html(s.mailPage);
    if(u.startsWith('/iserv/file/api/list/')){
      const folder=decodeURIComponent(u.slice(21));
      if(!good)return send(302,'',{location:'/iserv/auth/login'});
      if(s.connecting){if(s.probe!==200)return send(s.probe,'');if(s.probeBody!==null)return json(s.probeBody)}
      if(s.list!==200)return send(s.list,'kaputt',{location:'/x'});
      return send(200,s.listBody??JSON.stringify(s.tree?{data:s.tree[folder]||[]}:{data:[{name:{text:'Heft.pdf',"2":1,"1":2},type:{id:'File'},size:1.0,x:1e21,u:'\u2028é"\\\/\b'},{name:{text:'Ordner'},type:{id:'Folder'}}],"9":[],"b":null,"3":0.10}),{'content-type':s.listType});
    }
    if(u.startsWith('/iserv/file/-/')){
      if(s.file==='big'){r.writeHead(200,{'content-type':'application/pdf','content-length':String(26*1024*1024)});r.write('x');return}
      if(s.file==='html')return html('<form>');if(typeof s.file==='number')return send(s.file,'',{location:'/y'});
      if(s.file==='empty')return send(200,'',{'content-type':'application/pdf'});
      if(s.file==='toolarge5'){return send(200,Buffer.alloc(5*1024*1024+1,65),{'content-type':'application/pdf','transfer-encoding':'chunked'})}
      const t=s.fileType??(u.toLowerCase().endsWith('.pdf')?'application/pdf':'application/octet-stream');
      return send(200,s.file==='nopdf'?'hallo':PDF,t?{'content-type':t}:{});
    }
    if(u.startsWith('/iserv/file/thumbnail/')){if(s.thumb==='big')return send(200,Buffer.alloc(2*1024*1024+1),{'content-type':'image/png'});if(s.thumb===500)return send(500,'');return send(200,PNG,{'content-type':s.thumb})}
    if(u.includes('/part/')){if(s.part==='big'){r.writeHead(200,{'content-length':String(26*1024*1024)});r.write('x');return}if(s.part==='empty')return send(200,'',{});if(s.part!=='ok')return send(s.part,'');return send(200,'%PDF-1.7 mail',{...(s.disposition===null?{}:{'content-disposition':s.disposition}),'content-type':'Application/PDF; x=1'})}
    if(u.endsWith('/mailbox')||u==='/iserv/mail/api/folder/list'){const v2=u.endsWith('/mailbox');if(s.folders==='none'||(s.folders==='old'&&v2))return send(404,'');return json(s.folders==='old'?[{name:'Alt'}]:s.folders==='empty'?{data:[]}:{mailboxes:{"10":{name:'Zehn'},"INBOX":{name:'Eingang',unreadCount:3.0}}})}
    if(u.includes('/iserv/mail/api/v2/')){if(s.mail!==200)return send(s.mail,'');return send(200,s.mailBody??(/\/message\/[^?]/.test(u)?'{"envelope":{"subject":"T\\u00e4st"}}':'{"messages":[{"uid":42}],"mailboxes":"alt","total":1}'),{'content-type':s.mailType})}
    if(u.startsWith('/_matrix/client/v1/media/')){
      if(s.media==='multi')return send(200,Buffer.concat([Buffer.from('--b-1\r\nContent-Type: application/json\r\n\r\n{}\r\n--b-1\r\nX: 1\r\nContent-Type: IMAGE/png; q\r\n\r\n'),PNG,Buffer.from('\r\n--b-1--\r\n')]),{'content-type':'multipart/mixed; boundary="b-1"'});
      if(s.media==='multibad')return send(200,'--b\r\n',{'content-type':'multipart/mixed; boundary=b'});
      if(s.media==='nobound')return send(200,'--b\r\n',{'content-type':'multipart/mixed'});
      if(s.media==='text')return send(200,'x',{'content-type':'text/plain'});if(s.media==='empty')return send(200,'',{'content-type':'image/png'});
      if(s.media==='big'){r.writeHead(200,{'content-type':'image/png','content-length':String(13*1024*1024)});r.write('x');return}
      if(s.media===307)return send(307,'',{location:'https://evil.example/'});
      return send(200,Buffer.from([255,216,255,217]),{'content-type':'image/jpeg'});
    }
    if(u.startsWith('/_matrix/media/v3/upload')){return s.upload===200?json(s.uploadBody):send(s.upload,'',{location:'https://evil.example/'})}
    if(u.includes('/state/m.room.encryption'))return s.encryption!==null?json(s.encryption):s.encrypted?json({algorithm:'m.megolm'}):send(404,'{}');
    if(u.includes('/messages?'))return json(s.messages??{chunk:[{type:'m.room.message',content:{body:'Morgen Test'}}],"1":2});
    if(u.includes('/send/m.room.message/'))return s.send===500?send(500,''):json(s.send);
    if(u.startsWith('/_matrix/client/v3/sync'))return typeof s.sync==='number'?send(s.sync,''):typeof s.sync==='string'?html(s.sync):json(s.sync??{rooms:{join:{}}});
    if(u.startsWith('/iserv/calendar/feed/')){if(s.calendar==='ics')return send(200,'BEGIN:VCALENDAR\r\nSUMMARY:Klausur\r\nEND:VCALENDAR\r\n',{'content-type':'text/calendar; charset=utf-8'});if(s.calendar==='none')return send(404,'');return json(s.calendar)}
    if(u==='/iserv/calendar/api/eventsources')return s.sources===500?send(500,''):json(s.sources??[{id:'c2',type:'cal'},{id:7},{id:'p',type:'plugin'},{id:''}]);
    if(u.startsWith('/iserv/calendar4/plugin'))return send(404,'');
    if(u.startsWith('/iserv/calendar/api/'))return json([{q:u.split('?')[1]}]);
    if(u.startsWith('/iserv/exercise/submit/'))return send(s.submit,s.submitBody,{...(s.submitLocation?{location:s.submitLocation}:{}),'content-type':s.submitType});
    if(u==='/iserv/exercise/loop')return send(302,'',{location:'/iserv/exercise/loop'});
    if(u==='/iserv/exercise/out')return send(302,'',{location:'/iserv/settings'});
    if(u==='/iserv/exercise/evil')return send(302,'',{location:'https://evil.example/iserv/exercise'});
    if(u==='/iserv/exercise/hop')return send(302,'',{location:'show/7?a=ü&b=\'x\''});
    if(u==='/iserv/exercise/noloc')return send(302,'');
    if(u.startsWith('/iserv/exercise/show/')||u.startsWith('/iserv/exercise/enter/'))return html(s.form??'<h1>Bio</h1><form><input name=q></form><form action="/iserv/exercise/submit/7" method="post"><input type="hidden" name="_token" value="ab c"><input type=\'hidden\' name="x&quot;y"><input name="offen" value="1"><input type="file" name="submission[file]"><textarea class=a name="submission[comment]"></textarea></form>');
    if(u.startsWith('/iserv/exercise'))return typeof s.task==='number'?send(s.task,''):html('<h1>Aufgaben ü</h1>');
    send(404,'');
  }
}

async function port(){const s=http.createServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));const p=s.address().port;await new Promise(r=>s.close(r));return p}
class App{
  constructor(kind,data){this.kind=kind;this.data=data}
  async start(extra={}){
    this.port=await port();this.out='';
    const env={PATH:process.env.PATH,HOME:tmp,FW_DATA_DIR:this.data,FW_FILES_DIR:path.join(this.data,'files'),FW_APP_DIR:tmp,FW_HOST:'127.0.0.1',FW_PORT:String(this.port),FW_SESSION_SECRET:SECRET,FW_ISERV_ALLOW_LOCAL:'1',...(process.env.NODE_EXTRA_CA_CERTS?{NODE_EXTRA_CA_CERTS:process.env.NODE_EXTRA_CA_CERTS}:{}),...extra};
    this.p=this.kind==='node'?spawn('node',[path.join(here,'../../.ref/server/index.js')],{env}):spawn(BIN,[],{env});
    this.p.stdout.on('data',d=>this.out+=d);this.p.stderr.on('data',d=>this.out+=d);
    for(let i=0;i<200;i++){try{await fetch('http://127.0.0.1:'+this.port+'/api/health');return}catch{await sleep(25)}}
    throw new Error(this.kind+' startet nicht: '+this.out);
  }
  async stop(){const t=Date.now();const done=new Promise(r=>this.p.on('exit',(c,s)=>r([c,s])));this.p.kill('SIGTERM');const r=await Promise.race([done,sleep(9000).then(()=>{this.p.kill('SIGKILL');return ['haengt']})]);return {code:r,ms:Date.now()-t}}
  async call(m,p,b,h={}){
    const r=await fetch('http://127.0.0.1:'+this.port+p,{method:m,headers:{...(this.cookie?{cookie:this.cookie}:{}),...(b!==undefined?{'content-type':'application/json'}:{}),...h},body:b===undefined?undefined:typeof b==='string'?b:JSON.stringify(b)});
    if(r.headers.get('set-cookie'))this.cookie=r.headers.get('set-cookie').split(';')[0];
    const bytes=Buffer.from(await r.arrayBuffer());
    const hd={};for(const k of ['content-type','content-disposition','cache-control','vary','x-content-type-options'])hd[k]=r.headers.get(k);
    return {status:r.status,hd,body:bytes.toString('latin1'),bytes};
  }
}
const school={node:new School(),blood:new School()};
const app={node:new App('node',path.join(tmp,'node')),blood:new App('blood',path.join(tmp,'blood'))};
const codes={};let total=0,failed=0,maySkip=[];
const norm=(k,x)=>x.replaceAll(school[k].url,'SCHOOL');
async function both(f){return Promise.all(['node','blood'].map(k=>f(app[k],school[k],k)))}
function diff(name,a,b,what){total++;const x=JSON.stringify(a),y=JSON.stringify(b);if(x!==y){failed++;let i=0;while(x[i]===y[i])i++;console.log('ABWEICHUNG '+name+' ['+what+']\n  node  …'+x.slice(Math.max(0,i-60),i+200)+'\n  blood …'+y.slice(Math.max(0,i-60),i+200))}}
// Eine Anfrage an beide; vergleicht Antwort und Abrufe beim Schulserver.
async function step(name,m,p,b,{set,h,log=true,loose}={}){
  if(set)for(const k in school)Object.assign(school[k].s,set);
  for(const k in school)school[k].log=[];
  const [n,d]=await both((a,s)=>a.call(m,p,typeof b==='function'?b(s):b,h));
  const view=(k,r)=>({status:r.status,hd:r.hd,body:norm(k,r.body)});
  codes[n.status]=(codes[n.status]||0)+1;
  const vn=view('node',n),vb=view('blood',d);
  if(loose){vn.body=vb.body='';}
  diff(name,vn,vb,'Antwort');
  if(log)diff(name,school.node.log,school.blood.log,'Abrufe');
  return [n,d];
}
const reset=()=>{for(const k in school)school[k].s=defaults()};
const creds=(s,x={})=>({server:s.url,username:'student',password:'p"w ü',emailAddress:'student@school.example',smtpHost:'127.0.0.1',smtpPort:587,...x});
const connect=(name='verbinden',x,o)=>step(name,'POST','/api/iserv/connect',s=>creds(s,x),o);
const get=(name,p,o)=>step(name,'GET','/api/iserv/'+p,undefined,o);
const post=(name,p,b,o)=>step(name,'POST','/api/iserv/'+p,b,o);
const b64=x=>encodeURIComponent(Buffer.from(x).toString('base64'));
const fresh=async()=>{const r=await connect();if(r[0].status!==200)throw new Error('Verbinden scheitert: '+r[0].body)};

async function main(){
  await Promise.all([...Object.values(school).map(s=>s.start())]);
  await both(a=>a.start());
  await both(async a=>{const r=await a.call('POST','/api/auth/register',{email:'a@b.de',password:'passwort1',name:'A'});a.id=JSON.parse(r.body).user.id});

  // --- nicht verbunden
  for(const p of ['config','config?checkAddress=1','folders','files','wolke','messages','email','email-folders','tasks','calendar','matrix-session','content?path=Files/a.pdf','preview?path=Files/a.pdf','thumbnail?ref=/iserv/file/thumbnail/1','messages/media?mxc=mxc://a/b','messages/encrypted-media?mxc=x','email/attachment?uid=1&part=1','unbekannt','config?fwAccount=falsch'])await get('getrennt '+p,p);
  for(const p of ['tasks/submit','email/send','messages/send'])await post('getrennt '+p,p,{path:'/iserv/exercise/show/7',roomId:'!a:b',text:'x'});
  await post('kein JSON-Typ','connect','x=1',{h:{'content-type':'text/plain'}});
  await post('Bereich per POST','folders','{}');await post('Bereich ohne Typ','files','x',{h:{'content-type':'text/plain'}});
  await post('kaputtes JSON','connect','{');{const r=await app.blood.call('POST','/api/iserv/connect','{"a":"'+'x'.repeat(17000)+'"}');diff('zu gross (Node trennt die Verbindung)',[413,'{"error":"Payload zu gross."}'],[r.status,r.body],'Antwort')}
  await step('PUT','PUT','/api/iserv/config',{});

  // --- Eingaben beim Verbinden
  for(const [n,x] of Object.entries({leer:{server:''},ftp:{server:'ftp://a.de'},kaputt:{server:'https://a b'},http:{server:'http://school.example'},query:{server:'https://school.example/?a'},queryb:{server:'https://school.example/?a=1'},hash:{server:'https://school.example/#x'},zugang:{server:'https://u:p@school.example'},ohneName:{username:' '},ohnePw:{password:''},langName:{username:'x'.repeat(201)},mail:{emailAddress:'a@b'},mail2:{emailAddress:'a b@c.de'},port:{smtpPort:25},portText:{smtpPort:'abc'},code:{twoFactorCode:'12 34'},privat:{server:'https://10.0.0.1'},privat2:{server:'https://192.168.1.1:444'},loopback:{server:'https://127.0.0.2'},dezimal:{server:'https://2130706434'},v6:{server:'https://[::1]'},smtp:{smtpHost:'mail.de:465'},smtp2:{smtpHost:'a/b'},nichts:{server:'https://gibt-es-nicht.invalid'},zahl:{username:5,password:7,smtpPort:'587',server:7}}))await connect('Eingabe '+n,x);
  await connect('falsches Passwort',{},{set:{badLogin:true}});await connect('fremde Weiterleitung',{},{set:{badLogin:false,foreignRedirect:true}});
  reset();await connect('2FA fehlt',{},{set:{twoFactor:true}});await connect('2FA falsch',{twoFactorCode:'999999'});await connect('2FA Ziffernfelder',{twoFactorCode:'123 456'});
  await connect('2FA einzelnes Feld',{twoFactorCode:'123456'},{set:{totp:'single'}});await connect('2FA falsch einzeln',{twoFactorCode:'111111'});
  reset();for(const p of [403,401,302,303,500])await connect('Probe '+p,{},{set:{connecting:true,probe:p}});
  for(const b of ['{"data":{}}','null','kein json'])await connect('Probe '+b,{},{set:{probe:200,probeBody:b}});
  reset();await connect('ohne Messenger',{username:'Student@127.0.0.1',emailAddress:undefined,smtpHost:undefined,smtpPort:undefined},{set:{messenger:false}});
  await get('Einstellungen ohne Messenger','config');await get('Nachrichten ohne Messenger','messages');await get('Matrix-Sitzung ohne','matrix-session');
  reset();await fresh();await get('Einstellungen','config');await get('Adresse pruefen','config?checkAddress=1');await get('Matrix-Sitzung','matrix-session');

  // --- Dateien. Listen stossen den Abgleich im Hintergrund an: Abrufe hier nicht vergleichen.
  const q={log:false};
  await get('Ordner','folders',q);await get('Ordner gemerkt','folders',q);await get('Dateien','files?folder='+b64('Files/Class A/Ü#1'),q);await get('Klartextpfad','files?folder=Groups/x',q);
  for(const f of [b64('Files/../x'),'..%2Fx','%2Fx',b64('Files/a')+'&folder='+b64('Files/b')])await get('Pfad '+f,'files?folder='+f,q);
  for(const l of [500,503,302,401,403,404])await get('Liste '+l,'files?folder='+b64('Files/s'+l),{...q,set:{list:l}});
  reset();for(const b of ['{"falsch":1}','[]','null','{'])await get('Listenformat '+b,'files?folder='+b64('Files/f'+b.length),{...q,set:{listBody:b}});
  reset();await get('Listentyp','files?folder='+b64('Files/typ'),{...q,set:{listType:'text/plain'}});reset();
  await get('Wolke','wolke',q);await get('Wolke gemerkt','wolke',q);await get('Wolke Unterordner','wolke?folder='+b64('Wolke/Größe'),q);await get('Wolke tief','wolke?folder='+b64('Wolke/a/b c'),q);
  for(const f of [b64('Files/x'),b64('Wolke/./x'),b64('Wolke\\x'),'Wolkex'])await get('Wolkenpfad '+f,'wolke?folder='+f,q);
  for(const c of [401,403,404,500,302])await get('Wolke '+c,'wolke?folder='+b64('Wolke/c'+c),{...q,set:{cloud:c}});
  reset();for(const [i,b] of ['','<x/>','<d:response><d:href>http://[</d:href></d:response>','<RESPONSE><HREF>/remote.php/dav/files/sch%C3%BCler%201/Wx/%zz</HREF></RESPONSE>','<a:response><a:href> /remote.php/dav/files/sch%C3%BCler%201/W5/a&amp;b.txt </a:href><a:prop><a:displayname>  </a:displayname><a:getcontentlength>12345678901234567890</a:getcontentlength><a:getlastmodified>&lt;x&gt;</a:getlastmodified></a:prop></a:response>'].entries())await get('Wolken-XML '+i,'wolke?folder='+b64(['Wolke/x0','Wolke/x1','Wolke/x2','Wolke/x3','Wolke/W5'][i]),{...q,set:{cloudBody:b}});
  reset();await sleep(300);

  // --- Inhalte (neu verbinden: Abgleich beendet, Cache leer)
  await fresh();
  for(const p of ['','../x','a\\b','Files','/','Files/a.exe','Files/a','x'.repeat(1201)])for(const r of ['content','preview'])await get(r+' '+p.slice(0,20),r+'?path='+encodeURIComponent(p));
  await get('Inhalt','content?path='+encodeURIComponent('Files/Mathé Ü "1".pdf'));await get('Inhalt gemerkt','content?path='+encodeURIComponent('Files/Mathé Ü "1".pdf'));
  await get('Emoji','content?path='+encodeURIComponent("Files//a/😀%('*).PDF"));await get('Inhalt Wolke','content?path=Wolke/Heft.pdf');await get('Vorschau Wolke','preview?path=Wolke/Heft.pdf');await get('Vorschau gemerkt','preview?path=Wolke/Heft.pdf');
  await get('Vorschau','preview?path=Files/a.pdf');await get('Vorschau docx','preview?path=Files/a.docx');await get('Wolke ..','content?path=Wolke/./a.pdf');
  for(const f of ['big','html','empty',404,302,503])for(const r of ['content','preview'])await get(r+' '+f,r+'?path=Files/x'+f+'.pdf',{set:{file:f}});
  await get('Vorschau > 5 MB','preview?path=Files/g.pdf',{set:{file:'toolarge5'}});reset();
  for(const f of ['big','html',404])for(const r of ['content','preview'])await get('Wolke '+r+' '+f,r+'?path=Wolke/x'+f+'.pdf',{set:{cloudFile:f}});reset();
  for(const t of ['text/plain','application/zip','application/json','image/png'])for(const e of ['docx','excalidraw','txt','md','java','py'])await get('Typ '+t+' '+e,'preview?path=Files/t'+t.length+'.'+e,{set:{fileType:t}});reset();
  await get('Vorschaubild','thumbnail?ref=/iserv/file/thumbnail/abc%3Fx=1');await get('Vorschaubild gemerkt','thumbnail?ref=/iserv/file/thumbnail/abc%3Fx=1');
  for(const r of ['https://evil.example/iserv/file/thumbnail/a','/iserv/file/thumbnail/../secret','/iserv/file/thumbnail/%2e%2e/x','//evil.example/iserv/file/thumbnail/a','','/iserv/file/thumbnail/a..b','pdf:x.pdf','pdf:Files/a.png'])await get('Bildpfad '+r,'thumbnail?ref='+encodeURIComponent(r));
  await get('Bild ohne ref','thumbnail');for(const t of ['big',500,'text/html','image/gif','IMAGE/JPEG'])await get('Bild '+t,'thumbnail?ref=/iserv/file/thumbnail/t'+t.length+t,{set:{thumb:t}});reset();
  const cover=await get('PDF-Vorschaubild','thumbnail?ref=pdf:Files/a%20b.pdf');if(cover[0].status!==200)console.log('Hinweis: Vorschaubild ist kein Bild',cover[0].status,cover[0].body.slice(0,100));
  await get('PDF-Vorschaubild gemerkt','thumbnail?ref=pdf:Files/a%20b.pdf');await get('keine PDF','thumbnail?ref=pdf:Files/n.pdf',{set:{file:'nopdf'}});reset();

  // --- Mail
  await get('Mail','email');await get('Mail gemerkt','email');await get('Mail Seite','email?mailbox=Entw%C3%BCrfe&limit=500&offset=-3');await get('Mail Grenzen','email?limit=&offset=abc');await get('Nachricht','email?uid=42&mailbox=INBOX');await get('Postfaecher','email-folders');
  await get('Postfach mit Umbruch','email?mailbox=a%0Ab');await get('Postfach lang','email?mailbox='+'x'.repeat(301));
  for(const m of [500,401,302,404])await get('Mail '+m,'email?uid='+m,{set:{mail:m}});reset();
  await get('Mail Text','email?uid=t1',{set:{mailType:'text/plain',mailBody:'roh "x"'}});await get('Mail Liste','email?offset=5',{set:{mailType:'application/json',mailBody:'[1,{"a":1}]'}});await get('Mail null','email?offset=6',{set:{mailBody:'null'}});reset();
  for(const f of ['old','none','empty']){await fresh();await get('Postfaecher '+f,'email-folders',{set:{folders:f}})}reset();
  for(const [i,m] of ['none','<script id="php-data">{kaputt</script>','<script id=\'php-data\'>{"accounts":{"valid":{"nur@andere.de":1}}}</script>'].entries()){await step('andere Adresse '+i,'POST','/api/iserv/connect',s=>creds(s,{username:'person'+i}));await get('Mailseite '+i,'email-folders',{set:{mailPage:m}})}reset();await fresh();
  await get('Anhang','email/attachment?mailbox=INBOX&uid=42&part=1.2');
  for(const [i,d] of [null,'attachment; filename="a b.pdf"','inline; filename=x%zz','attachment; filename=\'q\\\\/.pdf\'; y',"attachment; filename*=UTF-8''"+encodeURIComponent('ﬁ ½ Å 한 😀.pdf'),'attachment; filename*=UTF-8\'\'','FileName="; x"'].entries())await get('Anhangname '+i,'email/attachment?uid=1&part=p',{set:{disposition:d}});reset();
  for(const p of ['uid=x&part=1','uid=1','uid=1&part=a/b','uid='+'1'.repeat(21)+'&part=1','uid=1&part=1&mailbox=a%0D'])await get('Anhang '+p,'email/attachment?'+p);
  for(const p of ['big','empty',404,302])await get('Anhang '+p,'email/attachment?uid=1&part=1',{set:{part:p}});reset();
  for(const [i,b] of [{to:'invalid',subject:'x',text:'y'},{to:'a@b.de',subject:''},{},{to:'a@b.de; c@localhost',subject:'x'},{to:'a@b.de',subject:'x'.repeat(501)},{to:'a@b.de',subject:'x',text:'y'.repeat(100001)},{to:'a@b.de',subject:'x',attachment:{filename:'a.exe',base64:'aGk='}}].entries())await post('Versand '+i,'email/send',b);
  await post('Versand ohne Typ','email/send','{}',{h:{'content-type':'application/jsonx'}});
  const sent=await post('Versand ohne SMTP-Server','email/send',{to:'a@b.de',subject:'x',text:'y'});if(sent[0].status!==502)console.log('Hinweis: SMTP unerwartet',sent[0].body);

  // --- Messenger
  const ev=(type,content,x={})=>({type,content,sender:'@t:s',event_id:'$1',origin_server_ts:1700000000000,unsigned:{a:1},...x});
  const syncs=[{rooms:{join:{}}},{next:1},{rooms:null},{rooms:{invite:{}}},null,[],'<p>Wartung</p>',
   {rooms:{join:{'!b:s':{state:{events:[ev('m.room.create',{}),ev('m.room.member',{membership:'join',displayname:'Ich'},{state_key:'@student:school'}),ev('m.room.member',{membership:'leave'},{state_key:'@x:s'}),ev('m.room.member',{membership:'join',displayname:'Ada'},{state_key:'@a:s'})]},timeline:{events:[ev('m.room.message',{body:'Hi <b>',x:1}),ev('m.room.encrypted',{ciphertext:'geheim'}),{}]},unread_notifications:{notification_count:0,highlight_count:1}},'17':{state:{events:[ev('m.room.name',{name:'Klasse'}),ev('m.room.member',{membership:'join'},{state_key:'@z:s'})]}},'!a:s':{state:{events:[ev('m.room.name',{name:''}),ev('m.room.member',{membership:'join'},{state_key:'@z:s'})]},unread_notifications:{}},'!c:s':{state:{events:[ev('m.room.name',{})]},unread_notifications:null},'!d:s':{}}}}];
  for(const [i,s] of syncs.entries()){await fresh();await get('Raumliste '+i,'messages',{set:{sync:s===null?'null-json':s}});for(const k in school)school[k].s.sync=null}
  await get('Raum','messages?room=!class:school');await get('Raum gemerkt','messages?room=!class:school');await get('Raum verschluesselt','messages?room=!v:school&limit=7',{set:{encrypted:true}});await get('Raum unklar','messages?room=ohne',{set:{encryption:{x:1}}});reset();
  await get('Nachrichten 500','messages?room=!f:s',{set:{messages:null}});await fresh();for(const c of [500,401,302]){await get('Sync '+c,'messages',{set:{sync:c}})}reset();
  await post('Senden','messages/send',{roomId:'!r:s',text:' Hallo "Ü" '});for(const [i,b] of [{roomId:'x',text:'a'},{roomId:'!r:s',text:'  '},{roomId:'!r:s',text:'x'.repeat(10001)},{roomId:'!r:s',attachment:{filename:'ä.png',base64:'aGk='}},{roomId:'!r:s',attachment:{base64:'aGk'}},{roomId:'!r:s',text:'T',attachment:{filename:'s (1).PDF',mime:'application/pdf',base64:'aGVsbG8='}},{roomId:'!r:s',attachment:{base64:'a b='}},{roomId:'!r:s',attachment:{base64:'QUFB'.repeat(1.75e6)}},[]].entries())await post('Senden '+i,'messages/send',b);
  await post('Raum verschluesselt senden','messages/send',{roomId:'!r:s',text:'x'},{set:{encrypted:true}});await post('Pruefung unklar','messages/send',{roomId:'!r:s',text:'x'},{set:{encryption:{}}});reset();
  await post('Upload 307','messages/send',{roomId:'!r:s',attachment:{base64:'aGk='}},{set:{upload:307}});await post('Upload ohne Adresse','messages/send',{roomId:'!r:s',attachment:{base64:'aGk='}},{set:{upload:200,uploadBody:'{}'}});reset();
  await post('Senden 500','messages/send',{roomId:'!r:s',text:'x'},{set:{send:500}});await post('Antwort kein JSON','messages/send',{roomId:'!r:s',text:'x'},{set:{send:'{'}});reset();
  for(const m of ['jpeg','multi','multibad','nobound','text','empty','big',307])for(const r of ['media','encrypted-media'])await get(r+' '+m,'messages/'+r+'?mxc=mxc://school:80/'+m,{set:{media:m}});reset();
  await get('Medium gemerkt','messages/media?mxc=mxc://school:80/jpeg');for(const x of ['https://evil.example/x','mxc://a/b/c','mxc://a b/c'])await get('mxc '+x,'messages/media?mxc='+encodeURIComponent(x));

  // --- Aufgaben
  await get('Aufgaben','tasks');for(const p of ['/iserv/exercise/show/7','/iserv/exercise/hop','/iserv/exercise/out','/iserv/exercise/evil','/iserv/exercise/loop','/iserv/exercise/noloc','/iserv/exercise/../secret','/iserv/exercises','//evil.example/iserv/exercise','/iserv/exercise/a\\b','/iserv/exercise?tab=1','/iserv/exercise/a?b=1'])await get('Aufgabe '+p,'tasks?path='+encodeURIComponent(p));
  await get('falscher Pfad bei Mail','email?path=/x');for(const t of [500,401,404]){await get('Aufgaben '+t,'tasks?path=/iserv/exercise/x'+t,{set:{task:t}})}reset();
  const file={filename:'page.png',mime:'image/png',base64:'aGVsbG8='},sub={path:'/iserv/exercise/show/7',attachment:file,comment:' Abgabe ü '};
  await post('Abgabe','tasks/submit',sub);await get('Aufgaben danach frisch','tasks');await post('Abgabe ohne Kommentar','tasks/submit',{...sub,comment:undefined});await post('Kommentar null','tasks/submit',{...sub,comment:null});await post('Kommentar Zahl','tasks/submit',{...sub,comment:5});
  for(const [n,x] of Object.entries({pfad:{path:'/iserv/exercise/x/7'},ohne:{attachment:null},kaputt:{attachment:{filename:'x'}}}))await post('Abgabe '+n,'tasks/submit',{...sub,...x});
  for(const l of ['https://evil.example/steal','/iserv/auth/login','/iserv/settings','http://[','','/iserv/exercise?ok'])await post('Abgabe Ziel '+l,'tasks/submit',sub,{set:{submitLocation:l}});
  for(const b of ['<input name="_username"><input name="_password">','<div class="x alert-danger">','<i aria-invalid="true">','<input type="file">','<p class="alert-success"></p><input type="file">','ok'])await post('Abgabe Seite '+b,'tasks/submit',sub,{set:{submit:200,submitLocation:'',submitBody:b}});
  await post('Abgabe 500','tasks/submit',sub,{set:{submit:500}});await post('Abgabe JSON','tasks/submit',sub,{set:{submit:200,submitType:'application/json',submitBody:'{}'}});reset();
  for(const f of ['<form></form>','<form action="https://evil.example/x"><input type=file name="f"></form>','<form><input type=file></form>','<form><input type="file" name="f"><input type="text" name="my_message"></form>','<FORM ACTION="/iserv/exercise/submit/9"><INPUT NAME="a&quot;b" TYPE=\'FILE\'><input type=hidden name="t" value="é"></FORM>'])await post('Formular '+f.slice(0,60),'tasks/submit',sub,{set:{form:f}});reset();

  // --- Kalender
  await get('Kalender','calendar?start=2027-01-01&end=2027-01-31');await get('Kalender gemerkt','calendar?start=2027-01-01&end=2027-01-31');await get('Kalender heute','calendar?start=x');
  let day=10;const cal=(n,set,q)=>get('Kalender '+n,'calendar?start=2027-01-'+(++day)+'&end='+(q||'2027-02-31'),{set});
  await cal('JSON',{calendar:{"b":1,"1":2}});await cal('Liste',{calendar:[1]});
  // Parallele Abrufe in Node, nacheinander in Blood: Reihenfolge ist egal.
  const sorted=async f=>{const o=diff;await f()};
  for(const [n,set] of [['null',{calendar:'null'}],['Zahl',{calendar:'5'}],['alt',{calendar:'none'}]]){for(const k in school)Object.assign(school[k].s,set);for(const k in school)school[k].log=[];const p='/api/iserv/calendar?start=2027-01-'+(++day)+'&end=2027-02-31';const [a,b]=await both(x=>x.call('GET',p));diff('Kalender '+n,[a.status,a.hd,a.body],[b.status,b.hd,b.body],'Antwort');const so=l=>l.map(x=>JSON.stringify(x)).sort();diff('Kalender '+n,so(school.node.log),so(school.blood.log),'Abrufe')}
  await cal('ungueltiges Datum',{sources:[{id:'p',type:'plugin'}]},'2027-13-01');await cal('Quellen 500',{sources:500});await cal('Quellen Objekt',{sources:{}});reset();

  // --- Ausfaelle
  const mark=()=>both(a=>a.out.length);const [n0,b0]=await mark();
  for(const s of Object.values(school)){s.server.close();s.server.closeAllConnections()}
  for(const p of ['files?folder='+b64('Files/weg'),'wolke?folder='+b64('Wolke/weg'),'tasks?path=/iserv/exercise/weg','messages?room=!weg:s','email?uid=weg','calendar?start=2026-01-01','content?path=Files/weg.pdf','preview?path=Files/weg.pdf','content?path=Wolke/weg.pdf','thumbnail?ref=/iserv/file/thumbnail/weg','messages/media?mxc=mxc://a/weg','email/attachment?uid=1&part=weg'])await get('Ausfall '+p,p,{log:false});
  await post('Ausfall Abgabe','tasks/submit',sub,{log:false});await post('Ausfall Senden','messages/send',{roomId:'!r:s',text:'x'},{log:false});await connect('Ausfall verbinden',{},{log:false});
  await sleep(200);
  const lines=(a,from)=>a.out.slice(from).split('\n').filter(l=>l.includes('AUSFALL'));
  diff('Ausfall-Protokoll',lines(app.node,n0),lines(app.blood,b0),'Protokoll');
  await post('trennen','disconnect',{},{log:false});await get('nach dem Trennen','config');
  // Fremde Ziele duerfen nie angesprochen worden sein: die Attrappe kennt nur ihren eigenen Host.
  const [sn,sb]=await both(a=>a.stop());console.log('Beenden: node '+JSON.stringify(sn)+' blood '+JSON.stringify(sb));
  if(sb.code[0]!==0){failed++;console.log('ABWEICHUNG Blood beendet sich nicht sauber',app.blood.out.slice(-500))}
}
// --- Bestandsdaten, Offline-Kopien, Kontowechsel, Beenden
const DAYMS=86400000;
const walk=(d,b=d)=>fs.existsSync(d)?fs.readdirSync(d,{withFileTypes:true}).flatMap(e=>e.isDirectory()?[path.relative(b,path.join(d,e.name))+'/',...walk(path.join(d,e.name),b)]:[path.relative(b,path.join(d,e.name))]).sort():[];
async function data(){
  // Beide Server sprechen mit derselben Schule: Kennungen enthalten deren Adresse.
  const S=school.node;await S.start();S.s.tree={Files:[{name:{text:'Schule'},type:{id:'Folder'}},{name:'a.pdf',date:{display:'01.02.2026'},size:2},{name:'ohne.txt'},{name:'../b\u00f6se.pdf'},{name:'..'},{name:'gross.pdf',size:27e6},{name:'x.exe'}],'Files/Schule':[{name:'\u00dcbung & 1.pdf',date:'01.02.2026',size:'2',etag:'e"1',version:1.50}],Wolke:[{name:'c.pdf',size:14,date:'Mon, 02 Feb 2026 10:00:00 GMT'},{name:'Leer',folder:true}],'Wolke/Leer':[]};
  const reads=()=>S.log.filter(x=>x.m==='GET'&&(x.u.startsWith('/iserv/file/-/')||x.u.startsWith('/remote.php/dav/files/'))).map(x=>decodeURIComponent(x.u)).sort();
  const cross=async(from,to)=>{
    const dir=path.join(tmp,from+'-'+to),A=new App(from,dir),n=from+' -> '+to+': ';
    await A.start();const id=JSON.parse((await A.call('POST','/api/auth/register',{email:'x@y.de',password:'passwort1',name:'X'})).body).user.id;
    const c=await A.call('POST','/api/iserv/connect',creds(S));diff(n+'verbinden',200,c.status,'Status');
    const tree=path.join(dir,'users',id,'IServ'),stamp=path.join(tree,'.versions.json');
    const scan=async(app,wait=9000)=>{S.log=[];const old=fs.existsSync(stamp)?fs.statSync(stamp).ino:0;const r=await app.call('GET','/api/iserv/folders');for(let i=0;i<wait/50;i++){if(fs.existsSync(stamp)&&fs.statSync(stamp).ino!==old)break;await sleep(50)}await sleep(150);return [r.status,reads()]};
    const first=await scan(A);
    diff(n+'erster Abgleich',[200,['/iserv/file/-/Files/Schule/\u00dcbung & 1.pdf','/iserv/file/-/Files/a.pdf','/iserv/file/-/Files/ohne.txt','/iserv/file/-/Files/x.exe','/remote.php/dav/files/sch\u00fcler 1/c.pdf'].filter(x=>!x.endsWith('.exe'))],first,'Abrufe');
    diff(n+'Baum',['.versions.json','Home/','Home/Schule/','Home/Schule/\u00dcbung & 1.pdf','Home/a.pdf','Home/ohne.txt','Wolke/','Wolke/Leer/','Wolke/c.pdf'],walk(tree),'Dateien');
    const mode=f=>(fs.statSync(f).mode&0o777).toString(8);
    const conf=path.join(dir,'iserv',fs.readdirSync(path.join(dir,'iserv')).find(x=>x.endsWith('.json')));
    diff(n+'Rechte',['600','600','700','600'],[conf,path.join(tree,'Home/a.pdf'),path.join(tree,'Home'),stamp].map(mode),'Rechte');
    const raw=fs.readFileSync(conf,'utf8');for(const s of ['matrix-secret','student','IServSession'])diff(n+'verschluesselt '+s,false,raw.includes(s),'Ablage');
    S.log=[];const own=await A.call('GET','/api/iserv/content?path=Files/a.pdf');diff(n+'Kopie statt Abruf',[200,0],[own.status,S.log.length],'Abrufe');
    const versions=JSON.parse(fs.readFileSync(stamp));const conf1=(await A.call('GET','/api/iserv/config')).body;await A.stop();
    // Der andere Server uebernimmt: gleiche Sitzung, kein neuer Abruf unveraenderter Dateien.
    const B=new App(to,dir);B.cookie=A.cookie;await B.start();
    diff(n+'Einstellungen',conf1,(await B.call('GET','/api/iserv/config')).body,'Kreuztest');
    diff(n+'Matrix-Token','matrix-secret',JSON.parse((await B.call('GET','/api/iserv/matrix-session')).body).accessToken,'Kreuztest');
    diff(n+'uebernommene Kopien',[200,[]],await scan(B),'Abrufe');diff(n+'Kennungen',versions,JSON.parse(fs.readFileSync(stamp)),'versions');await B.stop();
    // Acht Tage spaeter: alles faellig; geaendert, entfernt, Fehler.
    const old=new Date(Date.now()-8*DAYMS),age=()=>{for(const f of walk(tree))if(!f.endsWith('/')&&f!=='.versions.json')fs.utimesSync(path.join(tree,f),old,old)};
    for(const kind of [to,from]){
      const C=new App(kind,dir);C.cookie=A.cookie;age();fs.writeFileSync(path.join(tree,'Home','fremd.txt'),'x');await C.start();
      diff(n+kind+' nach 8 Tagen',first,await scan(C),'Abrufe');diff(n+kind+' raeumt auf',false,fs.existsSync(path.join(tree,'Home','fremd.txt')),'Dateien');await C.stop();
      age();S.s.file=500;const D=new App(kind,dir);D.cookie=A.cookie;const before=S.s.tree.Files;S.s.tree.Files=[before[0],before[1]];await D.start();await scan(D);
      diff(n+kind+' Abruf scheitert',['Home/Schule/\u00dcbung & 1.pdf','Home/a.pdf','Wolke/c.pdf'],walk(tree).filter(f=>/pdf|txt/.test(f)),'Dateien');await D.stop();S.s.tree.Files=before;S.s.file='ok';
      // Ausfall einer Ordnerliste loescht nichts.
      S.s.list=500;const E=new App(kind,dir);E.cookie=A.cookie;await E.start();S.log=[];await E.call('GET','/api/iserv/wolke');await sleep(700);
      diff(n+kind+' Liste faellt aus',true,fs.existsSync(path.join(tree,'Home/a.pdf')),'Dateien');S.s.list=200;
      const bye=await E.call('POST','/api/iserv/disconnect',{});await sleep(500);
      if(kind===to){await E.call('POST','/api/iserv/connect',creds(S));await E.stop();const F=new App(from,dir);F.cookie=A.cookie;await F.start();await scan(F);await F.stop()}
      else{diff(n+'getrennt',['{"connected":false}',[],[]],[bye.body,walk(tree),fs.readdirSync(path.join(dir,'users',id)).filter(x=>x.startsWith('IServ'))],'Dateien');await E.stop()}
    }
  };
  await cross('node','blood');await cross('blood','node');
  // Kontowechsel waehrend eines Abrufs: die alte Antwort darf nicht im Cache landen.
  const X=app.blood;await X.start();await X.call('POST','/api/auth/register',{email:'x@y.de',password:'passwort1',name:'X'});await X.call('POST','/api/iserv/connect',creds(S));
  S.s.tree=null;S.s.calendar='ics';const real=S.handle;S.handle=function(q,r,b){if(q.url.includes('calendar-multi'))setTimeout(()=>real.call(this,q,r,b),400);else real.call(this,q,r,b)};
  const slow=X.call('GET','/api/iserv/calendar?start=2027-01-01');await sleep(100);await X.call('POST','/api/iserv/connect',creds(S));await slow;S.handle=real;
  diff('Kontowechsel',false,JSON.parse((await X.call('GET','/api/iserv/calendar?start=2027-01-01')).body).cached,'Cache');
  // Zeitlimit der Adresssuche: Mailseite haengt, nach 8 s geht es weiter.
  S.s.hang='/iserv/mail';const t0=Date.now();const slowMail=X.call('GET','/api/iserv/email-folders');
  // Waehrenddessen bleibt der Server bedienbar.
  await sleep(300);const t1=Date.now();await X.call('GET','/api/iserv/config');diff('bedienbar bei haengender Schule',true,Date.now()-t1<300,'Zeit');
  S.s.hang='/iserv/mail?';const sm=await slowMail;const took=Date.now()-t0;console.log('haengende Mailseite: '+sm.status+' '+sm.body.slice(0,160));diff('Zeitlimit 8 s',true,took>7500&&took<9500,'Zeit '+took);
  // Viele Vorschauen zugleich.
  S.s.hang=null;const many=await Promise.all(Array.from({length:12},(_,i)=>X.call('GET','/api/iserv/thumbnail?ref=pdf:Files/m'+i+'.pdf')));diff('12 Vorschaubilder',Array(12).fill(200),many.map(r=>r.status),'Status');
  const rss=()=>Number(/VmRSS:\s+(\d+)/.exec(fs.readFileSync('/proc/'+X.p.pid+'/status','utf8'))[1]);
  S.s.file='ok';const big=Buffer.alloc(4e6,65);const h2=S.handle;S.handle=function(q,r,b){if(q.url.includes('/file/-/'))return r.end(big);return h2.call(this,q,r,b)};
  for(let i=0;i<40;i++)await X.call('GET','/api/iserv/content?path=Files/r'+i+'.pdf');console.log('RSS nach 40 x 4 MB: '+Math.round(rss()/1024)+' MB');diff('Speicher begrenzt',true,rss()<120*1024,'RSS '+rss());S.handle=h2;
  // Haengender Abruf im Hintergrund und im Vordergrund haelt das Beenden nicht auf.
  S.s.hang='/iserv/file/-/';X.call('GET','/api/iserv/content?path=Files/haengt.pdf').catch(()=>{});await sleep(200);
  const bye=await X.stop();console.log('Beenden bei haengendem Abruf: '+JSON.stringify(bye));diff('Beenden',0,bye.code[0],'Status');
}
// --- Versand: ein SMTP-Server fuer 465 (TLS) und 587 (STARTTLS)
const unfold=h=>Object.fromEntries(h.replace(/\r\n[ \t]+/g,' ').split('\r\n').map(l=>[l.slice(0,l.indexOf(':')).toLowerCase(),l.slice(l.indexOf(':')+1).trim()]));
const words=v=>v?.replace(/\?=\s+=\?/g,'?==?').replace(/=\?utf-8\?(b|q)\?(.*?)\?=/gi,(_,k,x)=>(/b/i.test(k)?Buffer.from(x,'base64'):Buffer.from(x.replace(/_/g,' ').replace(/=([0-9A-F]{2})/gi,(_,h)=>String.fromCharCode(parseInt(h,16))),'latin1')).toString('latin1'));
const text8=v=>v===undefined?v:Buffer.from(v,'latin1').toString('utf8');
function part(raw){const at=raw.indexOf('\r\n\r\n'),h=unfold(raw.slice(0,at)),b=raw.slice(at+4),e=(h['content-transfer-encoding']||'7bit').toLowerCase(),t=h['content-type']||'';
  const m=/boundary="?([^";]+)/.exec(t);if(m)return {h,parts:b.split('--'+m[1]).slice(1,-1).map(x=>part(x.replace(/^\r\n/,'').replace(/\r\n$/,'')))};
  const body=e==='base64'?Buffer.from(b,'base64'):e==='quoted-printable'?Buffer.from(b.replace(/=\r\n/g,'').replace(/=([0-9A-F]{2})/gi,(_,x)=>String.fromCharCode(parseInt(x,16))),'latin1'):Buffer.from(b,'latin1');
  return {h,type:t.split(';')[0],charset:/charset=("?)([^";]+)/.exec(t)?.[2],name:/filename="?([^";]+)/.exec(h['content-disposition']||'')?.[1],body:body.toString('utf8').replace(/\r\n$/,'')}}
async function smtp(){
  const net=await import('node:net'),tls=await import('node:tls'),dir=process.env.SMTP_DIR,cert={key:fs.readFileSync(dir+'/srv.key'),cert:fs.readFileSync(dir+'/srv.pem')};
  let mails=[],mode={};
  const talk=(sock,secure)=>{let buf='',data=false,step='',mail={secure,rcpt:[],long:false};const say=x=>sock.write(x+'\r\n');say('220 test');
    const on=d=>{buf+=d.toString('latin1');for(;;){
      if(data){const e=buf.indexOf('\r\n.\r\n');if(e<0)return;mail.raw=buf.slice(0,e+2).replace(/^\.\./gm,'.');mail.long=mail.raw.split('\r\n').some(l=>l.length>998);buf=buf.slice(e+5);data=false;mails.push(mail);say(mode.reject?'554 nein':'250 ok');continue}
      const e=buf.indexOf('\r\n');if(e<0)return;const l=buf.slice(0,e),u=l.toUpperCase();buf=buf.slice(e+2);
      if(step==='plain'){mail.auth=l;step='';say(mode.badAuth?'535 falsch':'235 ok');continue}
      if(u.startsWith('EHLO'))sock.write('250-test\r\n'+(mail.secure||mode.noTls?'':'250-STARTTLS\r\n')+'250 AUTH PLAIN\r\n');
      else if(u==='STARTTLS'&&mode.noTls)say('502 nein');else if(u==='STARTTLS'){say('220 los');sock.removeListener('data',on);const s=new tls.TLSSocket(sock,{isServer:true,...cert});s.on('error',()=>{});sock=s;mail.secure=true;s.on('data',on);return}
      else if(u.startsWith('AUTH PLAIN')){const x=l.slice(11);if(!x){step='plain';say('334 ')}else{mail.auth=x;say(mode.badAuth?'535 falsch':'235 ok')}}
      else if(u.startsWith('MAIL')){mail.from=/<(.*?)>/.exec(l)[1];say('250 ok')}else if(u.startsWith('RCPT')){mail.rcpt.push(/<(.*?)>/.exec(l)[1]);say('250 ok')}
      else if(u==='DATA'){data=true;say('354 los')}else if(u==='QUIT'){say('221 tschuess');sock.end()}else say('250 ok')}};
    sock.on('data',on);sock.on('error',()=>{})};
  const implicit=tls.createServer(cert,s=>talk(s,true)).on('tlsClientError',()=>{}),start=net.createServer(s=>talk(s,false));
  await new Promise(r=>implicit.listen(465,'127.0.0.1',r));await new Promise(r=>start.listen(587,'127.0.0.1',r));
  await Promise.all(Object.values(school).map(s=>s.start()));await both(a=>a.start());await both(a=>a.call('POST','/api/auth/register',{email:'a@b.de',password:'passwort1',name:'A'}));
  const send=async(name,b)=>{const got=[];for(const k of ['node','blood']){mails=[];const r=await app[k].call('POST','/api/iserv/email/send',b);got.push({status:r.status,body:r.body,mails:mails.map(m=>{const p=part(m.raw);return {secure:m.secure,auth:Buffer.from(m.auth||'','base64').toString(),from:m.from,rcpt:m.rcpt,long:m.long,hfrom:words(p.h.from),to:text8(words(p.h.to)),subject:text8(words(p.h.subject)),bcc:p.h.bcc,mime:p.h['mime-version'],date:!isNaN(new Date(p.h.date))&&Math.abs(new Date(p.h.date)-Date.now())<60000,id:/^<[^\s<>@]+@[^\s<>@]+>$/.test(p.h['message-id']),parts:(p.parts||[p]).map(x=>({type:x.type,charset:x.body?x.charset:'',name:x.name,body:x.body}))}})})}
    diff(name,got[0],got[1],'Mail');return got};
  for(const port of [587,465]){await connect('verbinden '+port,{smtpPort:port});
    const g=await send('einfach '+port,{to:'eins@example.org',subject:'Hallo',text:'Zeile 1\nZeile 2'});if(g[0].status!==200)console.log('Hinweis: Node versendet nicht',g[0].body,app.node.out.slice(-600));
    await send('Umlaute '+port,{to:'eins@example.org; zwei@example.org',subject:'Übung für 😀 '+'ä'.repeat(120),text:'Grüße\r\n.\r\n..Punkt\n= '+'lang '.repeat(400)+'\n\tEnde '});
    await send('Anhang '+port,{to:'a@example.org',subject:'Seite',text:'',attachment:{filename:'seite (1).png',mime:'image/png',base64:Buffer.alloc(300000,'aB1').toString('base64')}});
  }
  await send('leerer Text',{to:'a@example.org',subject:'x'});
  await send('Umbruch im Betreff',{to:'a@example.org',subject:'x\r\nBcc: opfer@example.org',text:'t'});
  await send('Name im Empfaenger',{to:'Ada<ada@example.org>',subject:'x',text:'t'});await send('IDN',{to:'a@b\u00fccher.example',subject:'x',text:'t'});
  mode={reject:true};await send('abgelehnt',{to:'a@example.org',subject:'x',text:'t'});mode={badAuth:true};await send('Anmeldung falsch',{to:'a@example.org',subject:'x',text:'t'});
  mode={noTls:true};await connect('verbinden ohne TLS',{smtpPort:587});const g=await send('kein STARTTLS',{to:'a@example.org',subject:'x',text:'t'});diff('nie unverschluesselt',[0,0],g.map(x=>x.mails.length),'Mail');
  mode={};await connect('verbinden falscher Name',{smtpHost:'localhost.'.slice(0,9),smtpPort:465});await send('Name im Zertifikat',{to:'a@example.org',subject:'x',text:'t'});
  // --- HTTPS auf eine oeffentliche Adresse: Zertifikat, gepruefte IP, eigener Wolken-Host
  const https=await import('node:https'),hosts=fs.readFileSync('/etc/hosts','utf8');
  const S=school.node;S.s=defaults();S.url='https://school.example';let seen=[];
  const web=https.createServer(cert,(q,r)=>{seen.push(q.headers.host+' '+q.socket.localAddress);const c=[];q.on('data',x=>c.push(x));q.on('end',()=>S.handle(q,r,Buffer.concat(c)))}).on('tlsClientError',()=>{});
  await new Promise(r=>web.listen(443,'0.0.0.0',r));
  const same=async(name,m,p,b)=>{const out=[];for(const k of ['node','blood']){seen=[];const r=await app[k].call(m,p,b);out.push([r.status,r.body,[...new Set(seen)].sort()])}diff(name,out[0],out[1],'HTTPS');return out[1]};
  const ok=await same('HTTPS verbinden','POST','/api/iserv/connect',creds(S,{username:'u@School.example',server:'https://SCHOOL.example:443/iserv/'}));if(ok[0]!==200)console.log('Hinweis',ok);
  const cloud=await same('HTTPS Wolke','GET','/api/iserv/preview?path=Wolke/a.pdf');diff('eigener Wolken-Host',['cloudfiles.school.example 93.184.216.34'],cloud[2],'HTTPS');
  await same('HTTPS Adresse','GET','/api/iserv/config?checkAddress=1');
  await same('falscher Name im Zertifikat','POST','/api/iserv/connect',creds(S,{server:'https://falsch.example'}));
  await same('interner Name','POST','/api/iserv/connect',creds(S,{server:'https://intern.example'}));
  // Nach dem Verbinden zeigt der Name ploetzlich ins interne Netz: Blood darf nicht hin.
  fs.writeFileSync('/etc/hosts',hosts.replace('93.184.216.34','10.0.0.7'));seen=[];
  const moved=await app.blood.call('GET','/api/iserv/files?folder='+b64('Files/neu'));diff('Umzug ins interne Netz',[502,[]],[moved.status,seen],'HTTPS');
  await same('Adresse nach Umzug','GET','/api/iserv/config?checkAddress=1');
  await both(a=>a.stop());
}
let crash;try{await ({routes:main,data,smtp})[MODE]()}catch(e){crash=e;console.log(e);console.log('--- blood\n'+app.blood.out.slice(-1500))}
for(const a of Object.values(app))a.p?.kill('SIGKILL');
console.log('Statuscodes '+JSON.stringify(codes));console.log(`${total} Vergleiche, ${failed} Abweichungen`);
fs.rmSync(tmp,{recursive:true,force:true});
process.exit(crash||failed?1:0);
