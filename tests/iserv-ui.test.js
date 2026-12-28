'use strict';
const {describe,it}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

const root=path.join(__dirname,'..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const source=fs.readFileSync(path.join(root,'js/iserv.js'),'utf8');
const app=fs.readFileSync(path.join(root,'js/app.js'),'utf8');
const writer=fs.readFileSync(path.join(root,'js/office-writer.js'),'utf8');

function client(){
  const values=new Map(),statuses=new Map(),controls=[{hidden:false,disabled:false}],attachmentStatus={textContent:'Angehängt: Seite.jpg'},picker={closed:false,close(){this.closed=true}};let created=0;
  const document={
    addEventListener(){},
    getElementById(id){if(!statuses.has(id))statuses.set(id,{textContent:''});return statuses.get(id)},
    querySelectorAll(selector){if(selector==='[data-document-action]')return controls;if(selector==='[data-attachment-status]')return [attachmentStatus];if(selector==='.iserv-picker')return [picker];return []},
    createElement(){created++;throw new Error('dialog should not open while document actions are disabled')}
  };
  const context={atob:globalThis.atob,document,localStorage:{getItem:k=>values.has(k)?values.get(k):null,setItem:(k,v)=>values.set(k,String(v)),removeItem:k=>values.delete(k)},URL,console};
  vm.runInNewContext(source,context,{filename:'js/iserv.js'});
  return {api:context.FederwerkIserv,statuses,controls,attachmentStatus,picker,created:()=>created};
}

function canvasAttachment(filename){
  const match=app.match(/function federwerkCanvasAttachment\(canvas, filename\) \{[\s\S]*?\n\}/);
  assert.ok(match,'canvas attachment helper exists in app.js');
  const make=new Function('document',match[0]+'\nreturn federwerkCanvasAttachment;')({});
  return make({width:100,height:100,toDataURL:()=> 'data:image/jpeg;base64,aGVsbG8='},filename);
}

describe('IServ-Dokumentaktionen',()=>{
  it('hält Seitenanhang-Dateinamen auch bei langen oder fremden Titeln serverkompatibel',()=>{
    const file=canvasAttachment('Ä'.repeat(260)+'.pdf');
    assert.equal(file.mime,'image/jpeg');
    assert.ok(file.filename.length<=200);
    assert.match(file.filename,/\.jpg$/);
    assert.match(file.filename,/^[\w .()-]{1,200}\.(?:png|jpe?g|pdf)$/i);
  });

  it('ist aus Dashboard und Writer-Hauptnavigation direkt erreichbar',()=>{
    assert.equal((html.match(/data-nav="iserv"[^>]*onclick="FederwerkIserv\.open\('folders'\)"/g)||[]).length,2);
    assert.match(source,/if\(!serverBase\)\{let config=null;try\{config=await FederwerkApi\.iservConfig\(\)\}catch\{\}if\(requestId!==viewRequest\)return;[\s\S]{0,180}openIservSettings\(\)/);
    const settingsAction=app.slice(app.indexOf('function openIservSettings'),app.indexOf('function closeSettingsPage'));
    assert.match(settingsAction,/openSettingsPage\(\)/);
    assert.match(settingsAction,/getElementById\('setIserv'\).*?scrollIntoView/s);
    assert.match(settingsAction,/getElementById\('iservServer'\).*?focus/s);
  });

  it('stellt die abschaltbare Funktion in den Einstellungen bereit',()=>{
    assert.match(html,/<input id="iservDocumentActions"[^>]*onchange="FederwerkIserv\.setDocumentActions\(this\.checked\)"/);
    assert.match(html,/Dokumente und Seiten in IServ-Nachrichten, E-Mails und Aufgaben verwenden/);
    assert.match(html,/<input id="iservServer"[^>]*required>/);
    assert.match(html,/<input id="iservUsername"[^>]*required>/);
    assert.match(html,/<input id="iservPassword" type="password"[^>]*required>/);
    assert.match(html,/<div id="iservTwoFactorWrap" hidden>/);
    assert.doesNotMatch(html,/id="iservEmailAddress"|id="iservSmtpHost"|id="iservSmtpPort"/);
    assert.doesNotMatch(source,/iservEmailAddress|iservSmtpHost|iservSmtpPort/);
  });

  it('bietet für IServ-Dateien einen internen, authentifizierten Writer-Link an',()=>{
    assert.match(source,/const url='\/api\/iserv\/content\?path='\+encodeURIComponent\(filePath\(entry,name\)\),inserted=root\.FederwerkOfficeWriter\?\.insertIservLink\(name,url\)/);
    assert.match(source,/if\(!documentActionsEnabled\(\)\)\{status\.textContent='Dokumentfunktionen sind in den Einstellungen deaktiviert\.';return\}const url=/);
    assert.match(writer,/function insertIservLink\(name, url\)/);
    assert.match(writer,/safeUrl\.startsWith\('\/api\/iserv\/content\?path='\)/);
  });

  it('blockiert Datei-Einfügen und Vorschau-Link, wenn die Einstellung aus ist',async()=>{
    const {api,statuses,created}=client();
    assert.equal(api.documentActionsEnabled(),true);
    api.setDocumentActions(false);
    assert.equal(api.documentActionsEnabled(),false);
    await api.pickDocument();
    await api.previewLink('Files/Heft.pdf','Heft.pdf');
    assert.equal(created(),0);
    assert.match(statuses.get('iservStatus').textContent,/deaktiviert/);
  });

  it('synchronisiert Seitenaktionen bei Cache- und frischer Ansicht',()=>{
    assert.equal((source.match(/syncDocumentActionControls\(\);wireFileItems\(host\)/g)||[]).length,2);
  });

  it('blendet laufende Seitenaktionen beim Ausschalten sofort aus',()=>{
    const {api,controls,attachmentStatus,picker}=client();
    api.setDocumentActions(false);
    assert.equal(controls[0].hidden,true);
    assert.equal(controls[0].disabled,true);
    assert.equal(attachmentStatus.textContent,'');
    assert.equal(picker.closed,true);
    api.setDocumentActions(true);
    assert.equal(controls[0].hidden,false);
    assert.equal(controls[0].disabled,false);
  });

  it('dekodiert IServ-HTML-Mailteile einschließlich UTF-8 und gefalteter Base64-Daten',()=>{
    const {api}=client();
    const encoded=Buffer.from('<p>Grüße aus Köln</p>','utf8').toString('base64');
    const folded=encoded.slice(0,12)+'\n'+encoded.slice(12).replace(/\+/g,'-').replace(/\//g,'_');
    assert.equal(api.decodeMailRich({contentType:'html',content:folded}),'<p>Grüße aus Köln</p>');
    assert.equal(api.decodeMailRich('<p>Direktes HTML</p>'),'<p>Direktes HTML</p>');
  });

  it('zeigt alle Rich-Mailteile zuerst und nutzt Klartext als Fallback',()=>{
    const {api}=client();
    const first=Buffer.from('<p>Erster Teil</p>').toString('base64');
    const second=Buffer.from('<p>Zweiter Teil</p>').toString('base64');
    assert.equal(api.mailBody({content:{plain:[{content:'Nur Klartext'}],rich:[{contentType:'html',content:first},{contentType:'html',content:second}]}}),'<p>Erster Teil</p><br><p>Zweiter Teil</p>');
    assert.equal(api.mailBody({content:{plain:[{content:'Nur Klartext'}],rich:[]}}),'Nur Klartext');
  });

  it('rendert gesendete Matrix-Bildanhänge über den authentifizierten Medienproxy',()=>{
    const {api}=client();
    const html=api.matrixMessageHtml({type:'m.room.message',sender:'@student:school',content:{msgtype:'m.image',body:'Seite.jpg',url:'mxc://school/media_1'}});
    assert.match(html,/Seite\.jpg/);
    assert.match(html,/\/api\/iserv\/messages\/media\?mxc=mxc%3A%2F%2Fschool%2Fmedia_1/);
    assert.match(html,/class="iserv-chat-image"/);
    assert.doesNotMatch(api.matrixMessageHtml({type:'m.room.encrypted',content:{url:'mxc://school/media_1'}}),/messages\/media/);
  });

  it('zeigt Kalender-Map-Events und Ganztagstermine ohne UTC-Zeitverschiebung',()=>{
    const {api}=client();
    const today=new Date(),date=[today.getFullYear(),String(today.getMonth()+1).padStart(2,'0'),String(today.getDate()).padStart(2,'0')].join('-');
    const source={'/student/home':[{title:'Ferientag',start:date,end:date,allDay:true}]};
    assert.equal(api.calendarEvents(source).length,1);
    const html=api.calendarGrid(source);
    assert.match(html,/Ganztägig <\/small>Ferientag/);
    assert.doesNotMatch(html,/01:00 Ferientag/);
  });

  it('erkennt Ganztagstermine im iCalendar-Feed des IServ-Adapters',()=>{
    const {api}=client();
    const events=api.calendarEvents('BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nSUMMARY:Schulfest\r\nDTSTART;VALUE=DATE:20261225\r\nDTEND;VALUE=DATE:20261226\r\nEND:VEVENT\r\nEND:VCALENDAR');
    assert.equal(events.length,1);
    assert.equal(events[0].allDay,true);
    assert.equal(events[0].start.getFullYear(),2026);
    assert.equal(events[0].start.getMonth(),11);
  });

  it('hält die Wolke-Navigation in der Wolke und verwirft veraltete Antworten',()=>{
    assert.match(source,/const area=current,previous=folderTrail\.pop\(\);if\(previous\)\{folderId=previous\.id;folderName=previous\.name;open\(area,folderId\)\}else open\(area\)/);
    assert.match(source,/const old=cacheRead\(key\);let cachedRendered=false;if\(old\)\{try\{const display=area==='messages'&&roomId&&old\.content\?\.roomEncryption==='encrypted'\?await decryptMatrixRoom\(old,roomId\):old/);
    assert.match(source,/cachedRendered=true}catch\{\}\}if\(requestId!==viewRequest\)return;try\{const opts/);
    assert.match(source,/if\(requestId===viewRequest&&\(!cachedRendered\|\|e\?\.status===401\|\|e\?\.status===403\)\)\{const reconnect=e\?\.status===401/);
    assert.match(source,/data-iserv-reconnect>IServ neu verbinden/);
    assert.match(source,/addEventListener\('click',\(\)=>openIservSettings\(\)\)/);
    assert.match(source,/cacheWrite\(key,data\);if\(area==='messages'&&roomId&&data\.content\?\.roomEncryption==='encrypted'\)data=await decryptMatrixRoom\(data,roomId\)/);
    assert.match(source,/async function showPreview\(path,name,inlineHost,back\)\{const requestId=\+\+viewRequest/);
  });

  it('bindet Vorschau-Caches an ein Konto und verwirft Ansichten beim Trennen',()=>{
    assert.match(source,/function cacheRead\(k,scope=cacheScope\)/);
    assert.match(source,/function cacheWrite\(k,v,scope=cacheScope\)/);
    assert.match(source,/async function previewCacheWrite\(path,data,scope=cacheScope\)/);
    assert.match(source,/async function disconnect\(\)\{stopMatrixClient\(\);viewRequest\+\+;serverBase='';pendingAttachment=null;[\s\S]*?previewCacheClear\(\)/);
  });

  it('stoppt den Matrix-Client beim Trennen und Kontowechsel',()=>{
    assert.match(source,/function stopMatrixClient\(\)\{const active=matrixClientPromise;matrixGeneration\+\+;matrixClientPromise=null;matrixClientScope='';if\(active\)void active\.then\(client=>client\.stopClient\(\)\)/);
    assert.match(source,/async function connect\(\)\{stopMatrixClient\(\)/);
    assert.match(source,/async function disconnect\(\)\{stopMatrixClient\(\)/);
    assert.match(source,/if\(scope!==matrixClientScope\)throw new Error\('IServ-Konto wurde während des Sendens getrennt\.'\)/);
  });

  it('prüft die Einstellung erneut beim Fertigstellen und beim Versand',()=>{
    assert.match(source,/function activeAttachment\(\)\{if\(!documentActionsEnabled\(\)\)/);
    assert.match(source,/function setPendingAttachment\(file\)\{if\(!documentActionsEnabled\(\)\)/);
    assert.match(source,/iservSendEmail\(\{[^}]*attachment:activeAttachment\(\)/);
    assert.match(source,/sendMatrixMessage\(destination,text,attachment\)/);
    assert.match(source,/async function decryptMatrixRoom\(data,roomId\)/);
    assert.match(source,/data=await decryptMatrixRoom\(data,roomId\)/);
    assert.match(source,/if\(!sentEncrypted\)await FederwerkApi\.iservSendMessage\(destination,text,attachment\)/);
    assert.match(source,/crypto\.encryptAttachment\(plain\.buffer\)/);
    assert.match(source,/includeFilename:false/);
    assert.match(source,/data-encrypted-media/);
    assert.match(source,/decryptAttachment\(await response\.arrayBuffer\(\),file\)/);
    assert.match(source,/iservSubmitTask\(taskPath,attachment,comment\)/);
    assert.match(source,/encryptedRoom=raw\.roomEncryption==='encrypted',canSend=encryptedRoom\|\|raw\.roomEncryption==='unencrypted'/);
    assert.match(source,/Ende-zu-Ende-verschlüsselt · Nachrichten werden auf diesem Gerät verschlüsselt/);
    assert.match(source,/Im IServ-Messenger öffnen/);
  });

  it('fällt bei Matrix-Initialisierungsfehlern vor dem Versand sicher auf den Server zurück',()=>{
    assert.match(source,/async function sendMatrixMessage\(room,text,attachment\)\{let client,scope,encrypted;try\{client=await matrixClient\(\);scope=matrixClientScope;const cryptoApi=client\.getCrypto\(\);if\(!cryptoApi\)return false;encrypted=await cryptoApi\.isEncryptionEnabledInRoom\(room\)\}catch\{return false\}/);
    assert.match(source,/if\(scope!==matrixClientScope\)throw new Error\('IServ-Konto wurde während des Sendens getrennt\.'\);await client\.sendEvent/);
    const server=fs.readFileSync(path.join(root,'server/iserv.js'),'utf8');
    assert.match(server,/const encryption=await roomEncryptionState\(c,room\);if\(encryption!=='unencrypted'\)throw error\(409/);
  });

  it('erlaubt Dokumentseiten auch als verschlüsselte Matrix-Nachricht',()=>{
    assert.match(source,/canSend\?'<form id="iservMessageForm" class="iserv-compose"><button type="button" class="mini-button" data-attach-page data-document-action/);
    assert.doesNotMatch(source,/encryptedRoom\?'':'<button type="button" class="mini-button" data-attach-page/);
    assert.match(source,/crypto\.encryptAttachment\(plain\.buffer\)/);
    assert.match(source,/includeFilename:false/);
  });
});

describe('IServ-Chatwechsel während der Versandvorbereitung',()=>{
  for(const logout of [false,true])it(logout?'bricht beim Kontowechsel ab':'behält Empfänger und Nachricht bei',async()=>{
    const calls=[];
    let release;
    const pending=new Promise(resolve=>{release=resolve});
    const context={
      document:{addEventListener(){}},
      localStorage:{getItem(){return null},removeItem(){},setItem(){}},
      FederwerkApi:{iservSendMessage(...args){calls.push(args)}},
      pending
    };
    vm.runInNewContext(source.replace('root.FederwerkIserv={',`
      roomId='first';
      sendMatrixMessage=()=>pending;
      root.send=sendMessage;
      root.change=()=>{roomId='second';viewRequest++;if(${logout})stopMatrixClient()};
      root.FederwerkIserv={`),context);
    const message={value:'Hallo'};
    const event={preventDefault(){},currentTarget:{elements:{message},dataset:{}}};
    const sending=context.send(event);
    await context.send(event);
    context.change();
    message.value='Neue Nachricht';
    release(false);
    await sending;
    assert.deepEqual(calls,logout?[]:[['first','Hallo',null]]);
    assert.equal(message.value,'Neue Nachricht');
  });
});

it('pauses background requests during DNS failure and resumes after five minutes', async()=>{
  let now=60000,checks=0,lists=0;
  const scope='https://school.example|student';
  const context={
    syncAccount:scope,syncing:false,lastSync:0,addressUnavailable:false,generation:1,
    document:{hidden:false,getElementById:()=>null},Date:{now:()=>now},roots:[],setStatus(){},redraw(){},notify(){},
    FederwerkApi:{
      async iservConfig(check){checks++;return {connected:true,server:'https://school.example',username:'student',addressAvailable:check&&checks>1}},
      async iservList(){lists++;throw new Error('test stops after request')}
    }
  };
  vm.runInNewContext(source.slice(source.indexOf('function showUnavailable(server)'),source.indexOf('async function resetLocalAccount()')),context);
  await context.syncWorkspace();
  now+=61000;
  await context.syncWorkspace();
  assert.equal(checks,1);
  assert.equal(lists,0);
  now+=239000;
  await context.syncWorkspace();
  assert.equal(lists,2);
  assert.equal(context.addressUnavailable,false);
});

it('allows an explicit DNS retry during backoff but visibility events respect the delay',async()=>{
  let retry,checks=0,message='';
  const context={
    syncAccount:'https://school.example|student',syncing:false,lastSync:0,addressUnavailable:false,generation:1,
    document:{hidden:false,getElementById:()=>({append(button){retry=button}}),createElement:()=>({})},
    Date:{now:()=>60000},roots:[],setStatus(text){message=text},redraw(){},notify(){},
    FederwerkApi:{
      async iservConfig(){return {connected:true,server:'https://school.example',username:'student',addressAvailable:++checks>1}},
      async iservList(){throw new Error('test stops after request')}
    }
  };
  vm.runInNewContext(source.slice(source.indexOf('function showUnavailable(server)'),source.indexOf('async function resetLocalAccount()')),context);
  await context.syncWorkspace();
  await context.syncWorkspace({type:'visibilitychange'});
  assert.equal(checks,1);
  assert.match(message,/nicht erreichbar/);
  await retry.onclick();
  assert.equal(checks,2);
  assert.match(message,/wieder erreichbar/);
  assert.equal(context.addressUnavailable,false);
});
