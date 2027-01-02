/* Huelle um Blood (src/iserv*.blood). Schnittstelle wie js/iserv.js.
 *
 * Hier bleibt, was nur der Browser kann oder nicht hinueber soll: Zugangsdaten, Anhaenge,
 * Matrix-Verschluesselung, Zwischenspeicher (localStorage, IndexedDB), DOMParser, PDF.js,
 * Ortszeit und das Einsetzen von bereinigtem HTML. */
(function(root){'use strict';
 const node=typeof module!=='undefined'&&module.exports;
 const B=node?require('./bridge.js'):root.FederBlood,Dom=node?require('./dom.js'):root.FederDom;
 const pure=(fn,args)=>B.callText(541,JSON.stringify({fn,...args}));
 const ownerParam=()=>root.FederwerkScope?'&fwAccount='+encodeURIComponent(root.FederwerkScope.id):'';
 const storage=()=>globalThis.FederwerkScope?.storage||localStorage;
 const $=id=>document.getElementById(id);
 const CACHE='federwerkIservCacheV1',PREVIEW_DB='federwerkIservPreviews',PREF='federwerkIservDocumentActions';
 let cacheScope='unconnected',matrixClientPromise=null,matrixClientScope='',matrixGeneration=0;

 /* Matrix und Zwischenspeicher wie im Original */
 async function matrixClient(){const config=await FederwerkApi.iservConfig();if(!config.connected||!config.messengerConnected)throw new Error('IServ-Messenger ist nicht verbunden.');const scope=config.server+'|'+config.username;if(matrixClientPromise&&matrixClientScope===scope)return matrixClientPromise;if(matrixClientPromise)throw new Error('Ein anderer Matrix-Account ist in diesem Fenster noch aktiv. Bitte Federwerk neu laden.');matrixClientScope=scope;const generation=matrixGeneration;matrixClientPromise=(async()=>{const url=new URL('js/vendor/iserv-matrix/matrix-sdk.js',document.baseURI).href;await import(url);const sdk=root.FederwerkMatrixSdk;if(!sdk?.createClient)throw new Error('Matrix-SDK konnte nicht geladen werden.');const session=await FederwerkApi.iservMatrixSession(),prefix='federwerk-'+(root.FederwerkScope?.id||'')+'-'+btoa(unescape(encodeURIComponent(scope))).replace(/[^A-Za-z0-9]/g,'').slice(0,80),client=sdk.createClient({baseUrl:session.baseUrl,userId:session.userId,accessToken:session.accessToken,deviceId:undefined});await client.initRustCrypto({cryptoDatabasePrefix:prefix});let resolveReady;const ready=new Promise((resolve,reject)=>{resolveReady=resolve;const timer=setTimeout(()=>reject(new Error('IServ-Messenger-Synchronisierung hat zu lange gedauert.')),120000);client.once('sync',(state)=>{if(state==='SYNCING'||state==='PREPARED'){clearTimeout(timer);resolve()}})});await client.startClient({initialSyncLimit:40});await ready;return client})().catch(error=>{if(generation===matrixGeneration){matrixClientPromise=null;matrixClientScope=''}throw error});return matrixClientPromise}
 function stopMatrixClient(){const active=matrixClientPromise;matrixGeneration++;matrixClientPromise=null;matrixClientScope='';if(active)void active.then(client=>client.stopClient()).catch(()=>{})}
 async function sendMatrixMessage(room,text,attachment){let client,scope,encrypted;try{client=await matrixClient();scope=matrixClientScope;const cryptoApi=client.getCrypto();if(!cryptoApi)return false;encrypted=await cryptoApi.isEncryptionEnabledInRoom(room)}catch{return false}if(!encrypted)return false;const body=String(text||'').trim();if(!body&&!attachment)throw new Error('Nachricht ist leer.');let content;if(attachment){const crypto=root.FederwerkMatrixAttachment;if(!crypto?.encryptAttachment)throw new Error('Matrix-Anhangverschlüsselung konnte nicht geladen werden.');const binary=atob(attachment.base64),plain=new Uint8Array(binary.length);for(let i=0;i<binary.length;i++)plain[i]=binary.charCodeAt(i);const encryptedFile=await crypto.encryptAttachment(plain.buffer),uploaded=await client.uploadContent(encryptedFile.data,{name:attachment.filename,type:'application/octet-stream',includeFilename:false}),file={...encryptedFile.info,url:uploaded.content_uri};content={msgtype:attachment.mime==='image/jpeg'||attachment.mime.startsWith('image/')?'m.image':'m.file',body:body?body+'\n'+attachment.filename:attachment.filename,file,info:{mimetype:attachment.mime,size:plain.length}}}else content={msgtype:'m.text',body};if(scope!==matrixClientScope)throw new Error('IServ-Konto wurde während des Sendens getrennt.');await client.sendEvent(room,'m.room.message',content);return true}
 async function loadEncryptedMatrixImage(img){try{const attachment=root.FederwerkMatrixAttachment;if(!attachment?.decryptAttachment)throw new Error('Matrix-Anhangverschlüsselung konnte nicht geladen werden.');const response=await fetch('/api/iserv/messages/encrypted-media?mxc='+encodeURIComponent(img.dataset.encryptedMedia)+ownerParam(),{signal:root.FederwerkScope?.signal});if(!response.ok)throw new Error('Verschlüsselter Messenger-Anhang konnte nicht geladen werden.');const file=JSON.parse(img.dataset.encryptedFile||'{}'),plain=await attachment.decryptAttachment(await response.arrayBuffer(),file),url=URL.createObjectURL(new Blob([plain],{type:img.dataset.encryptedMime||'application/octet-stream'}));img.addEventListener('load',()=>URL.revokeObjectURL(url),{once:true});img.src=url}catch{ui.send('bad:'+img.dataset.encryptedMedia,env())}}
 async function decryptMatrixRoom(data,roomId){const client=await matrixClient(),room=client.getRoom(roomId);if(!room)throw new Error('Verschlüsselter IServ-Raum konnte nicht synchronisiert werden.');const timeline=room.getLiveTimeline().getEvents();await Promise.all(timeline.map(event=>client.decryptEventIfNeeded(event).catch(()=>{})));const events=timeline.map(event=>({type:event.getType(),sender:event.getSender(),content:event.getContent(),origin_server_ts:event.getTs(),event_id:event.getId()})).filter(event=>event.type==='m.room.message');return {...data,content:{...data.content,chunk:events}}}
 function cacheRead(k,scope=cacheScope){try{const x=JSON.parse(storage().getItem(CACHE)||'{}')[scope+'|'+k];return x&&Date.now()-x.at<60000?x.data:null}catch{return null}}
 function cacheWrite(k,v,scope=cacheScope){try{const x=JSON.parse(storage().getItem(CACHE)||'{}'),scoped=scope+'|'+k;x[scoped]={at:Date.now(),data:v};try{storage().setItem(CACHE,JSON.stringify(x))}catch{const keys=Object.keys(x).sort((a,b)=>(x[a]?.at||0)-(x[b]?.at||0));for(const old of keys.slice(0,Math.max(1,Math.ceil(keys.length/2))))delete x[old];storage().setItem(CACHE,JSON.stringify(x))}}catch{}}
 function previewDb(){return new Promise((resolve,reject)=>{if(!root.indexedDB){reject(new Error('IndexedDB ist nicht verfügbar.'));return}const request=root.indexedDB.open((globalThis.FederwerkScope?.prefix || "") + PREVIEW_DB,1);request.onupgradeneeded=()=>{if(!request.result.objectStoreNames.contains('previews'))request.result.createObjectStore('previews',{keyPath:'key'})};request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error||new Error('Vorschau-Datenbank konnte nicht geöffnet werden.'))})}
 async function previewCacheRead(path,scope=cacheScope){const localKey='preview|'+path,key=scope+'|'+localKey;if(root.indexedDB){let db;try{db=await previewDb();const value=await new Promise((resolve,reject)=>{const req=db.transaction('previews','readonly').objectStore('previews').get(key);req.onsuccess=()=>resolve(req.result||null);req.onerror=()=>reject(req.error)});if(value&&Date.now()-value.at<60000)return value.data;if(value)db.transaction('previews','readwrite').objectStore('previews').delete(key)}catch{}finally{db?.close()}}return cacheRead(localKey,scope)}
 async function previewCacheWrite(path,data,scope=cacheScope){const localKey='preview|'+path,key=scope+'|'+localKey;if(root.indexedDB){let db;try{db=await previewDb();await new Promise((resolve,reject)=>{const tx=db.transaction('previews','readwrite'),store=tx.objectStore('previews');store.put({key,at:Date.now(),data});const all=store.getAll();all.onsuccess=()=>{const rows=all.result.sort((a,b)=>b.at-a.at);let total=0,kept=0;for(const row of rows){const size=JSON.stringify(row.data).length;if(kept>=8||total+size>20_000_000)store.delete(row.key);else{kept++;total+=size}}};tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error||new Error('Vorschau konnte nicht gespeichert werden.'))});return}catch{}finally{db?.close()}}cacheWrite(localKey,data,scope)}
 async function previewCacheClear(){if(root.indexedDB){let db;try{db=await previewDb();await new Promise((resolve,reject)=>{const req=db.transaction('previews','readwrite').objectStore('previews').clear();req.onsuccess=()=>resolve();req.onerror=()=>reject(req.error)})}catch{}finally{db?.close()}}}
 function cacheDrop(area){try{const x=JSON.parse(storage().getItem(CACHE)||'{}');for(const k of Object.keys(x))if(k.startsWith(cacheScope+'|'+area+'|'))delete x[k];storage().setItem(CACHE,JSON.stringify(x))}catch{}}

 let ui=null,account='',thumbnailScope='',activities=[],counts={},attachment=null,notice=null,cacheEpoch=0;
 const day=d=>d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');
 const env=()=>({now:Date.now(),hidden:!!document.hidden,today:day(new Date()),owner:ownerParam()});
 const enabled=()=>storage().getItem(PREF)!=='0';
 const fail=e=>({ok:false,error:String(e?.message||''),status:e?.status||0});
 const bytesOf=data=>Uint8Array.from(atob(data),c=>c.charCodeAt(0));
 const decodeText=data=>new TextDecoder().decode(bytesOf(data));
 const escape=s=>String(s||'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const closePickers=()=>document.querySelectorAll('.iserv-picker').forEach(d=>{try{d.close()}catch{d.remove()}});
 const save=(key,data,scope,epoch)=>{if(epoch===cacheEpoch)cacheWrite(key,data,scope)};
 async function clearCaches(){cacheEpoch++;try{storage().removeItem(CACHE)}catch{}await previewCacheClear()}
 function libraryIs(mode){return typeof libraryMode!=='undefined'&&libraryMode===mode}
 function redraw(){if(typeof renderDashboardRecent==='function')renderDashboardRecent()}
 function syncControls(on){document.querySelectorAll('[data-document-action]').forEach(x=>{if(!x.closest?.('#iservOverlay')){x.hidden=!on;x.disabled=!on}})}

 /* Kalender: Ortszeit kennt nur der Browser */
 function eventDate(value){if(value instanceof Date)return value;const m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value||''));return m?new Date(+m[1],+m[2]-1,+m[3]):new Date(value)}
 function calendarEvents(raw){
  if(typeof raw==='string')return JSON.parse(pure('ics',{data:raw})).map(e=>({...e,start:eventDate(e.start),end:e.end?eventDate(e.end):null})).filter(e=>!Number.isNaN(e.start.getTime()));
  if(Array.isArray(raw))return raw;
  if(!raw||typeof raw!=='object')return [];
  for(const key of ['events','items','data','results'])if(Array.isArray(raw[key]))return raw[key];
  const found=[];
  (function visit(value,depth){
   if(depth>4||found.length>1000)return;
   if(Array.isArray(value)){for(const x of value)visit(x,depth+1);return}
   if(!value||typeof value!=='object')return;
   if(value.start||value.dtstart||value.DTSTART||value.date)found.push(value);else for(const x of Object.values(value))visit(x,depth+1);
  })(raw,0);
  return found;
 }
 function localEvents(raw){
  return {fw_events:calendarEvents(raw).map(e=>{
   const start=eventDate(e.start||e.dtstart||e.DTSTART||e.date);
   if(Number.isNaN(start.getTime()))return null;
   return {raw:e,key:day(start),time:start.toLocaleTimeString('de-DE',{hour:'2-digit',minute:'2-digit'}),end:!!(e.end||e.dtend||e.DTEND)};
  }).filter(Boolean)};
 }

 /* Aufgabenseiten: nur der Text geht hinueber */
 function readTasks(html,server){
  const doc=new DOMParser().parseFromString(html,'text/html'),trimmed=x=>x.textContent.trim();
  const links=[...doc.querySelectorAll('a[href]')].map(a=>{
   let url;try{url=new URL(a.getAttribute('href'),server)}catch{return null}
   const row=a.closest('tr,li,article')||a.parentElement;
   return {origin:url.origin,path:url.pathname,name:trimmed(a),cells:[...(a.closest('tr')?.querySelectorAll('td')||[])].map(trimmed),
    status:[row.textContent,...Array.from(row.querySelectorAll('[title],[aria-label]'),x=>x.title||x.getAttribute('aria-label'))].join(' ').toLowerCase()};
  }).filter(Boolean);
  const content=doc.querySelector('#content,.page-content,main')||doc.body,file=!!content.querySelector('form input[type="file"]');
  content.querySelectorAll('script,style,nav,form,button,iframe').forEach(el=>el.remove());
  const sections=[...content.querySelectorAll('.panel-body')];
  return {links,file,title:content.querySelector('h1,h2,.panel-heading')?.textContent.trim()||'',sections:(sections.length?sections:[content]).map(trimmed)};
 }
 function prepare(area,data,server){
  const raw=data?.content||'';
  if(area==='tasks'&&typeof raw==='string')return {fw_tasks:readTasks(raw,server)};
  return area==='calendar'?localEvents(raw):raw;
 }

 /* Auftraege von Fenster, Bibliothek und Dialogen. Antworten tragen immer die Uhrzeit. */
 const locked=(room,data)=>!!room&&data?.content?.roomEncryption==='encrypted';
 const loading={
  'iserv-cache'({req,area,key,scope,room,server}){
   const old=cacheRead(key,scope);
   if(!old)return {req,hit:false};
   const hit=data=>{try{return {req,hit:true,content:prepare(area,data,server)}}catch{return {req,hit:false}}};
   return locked(room,old)?decryptMatrixRoom(old,room).then(hit,()=>({req,hit:false})):hit(old);
  },
  async 'iserv-fetch'({req,area,key,scope,room,server,opts}){
   const epoch=cacheEpoch;
   try{
    let data=await FederwerkApi.iservList(area,opts);
    save(key,data,scope,epoch);
    if(locked(room,data))data=await decryptMatrixRoom(data,room);
    return {req,ok:true,content:prepare(area,data,server)};
   }catch(e){return {req,...fail(e)}}
  },
  'iserv-settings'(){openIservSettings();send('hide')},
  'iserv-library'({mode}){if(mode==='render')renderLibrary();else libraryPage(mode)},
 };

 /* Dateivorschau in `host()`; jede Einhaengung haelt ihre eigene Datei. */
 function previews(host){
  let file=null,pdf=null;
  const at=s=>host()?.querySelector(s);
  return {
   async 'iserv-preview'({req,path,name,scope,drawing}){
    const epoch=cacheEpoch,base={req,path,name};
    try{
     if(drawing){
      let error=null,r=null;try{r=await FederwerkApi.iservPreview(path)}catch(e){error=e}
      file={r,path,name,error};
      return {...base,ok:true,kind:'drawing'};
     }
     const cached=await previewCacheRead(path,scope),r=cached||await FederwerkApi.iservPreview(path);
     if(!cached&&epoch===cacheEpoch)await previewCacheWrite(path,r,scope);
     let kind='text',html='';
     if(r.mime==='application/pdf')kind='pdf';
     else if(r.mime.startsWith('image/'))kind='image';
     else if(r.mime==='application/vnd.openxmlformats-officedocument.wordprocessingml.document'){html=await root.FederwerkOfficeWriter?.previewDocxBytes(bytesOf(r.data));kind=html?'docx':'none'}
     // Nur die Datei der juengsten Anfrage behalten.
     if(!file||!file.req||file.req<=req)file={req,r,html,kind};
     return {...base,ok:true,kind};
    }catch(e){return {...base,...fail(e)}}
   },
   'iserv-fill'({req}){
    if(!file||file.req!==req)return {};
    const {r,kind,html}=file;
    if(kind==='image')at('.iserv-image-preview').src='data:'+r.mime+';base64,'+r.data;
    else if(kind==='docx')at('.iserv-docx-preview').innerHTML=html;
    else if(kind==='text')at('pre').textContent=decodeText(r.data);
    return {};
   },
   async 'iserv-pdf-open'({req}){
    const box=at('.iserv-pdf-preview');
    try{
     const lib=await gnPdfJs();
     if(!box?.isConnected)return {req,pages:0};
     const task=lib.getDocument({data:bytesOf(file.r.data),isEvalSupported:false,enableXfa:false});
     const watch=new MutationObserver(()=>{if(!box.isConnected){watch.disconnect();task.destroy().catch(()=>{})}});
     watch.observe(document.body,{childList:true,subtree:true});
     pdf=await task.promise;
     return {req,pages:pdf.numPages};
    }catch{return {req,pages:0}}
   },
   async 'iserv-pdf-draw'({req,page:n}){
    const canvas=at('.iserv-pdf-preview canvas');
    try{
     const page=await pdf.getPage(n),base=page.getViewport({scale:1}),viewport=page.getViewport({scale:Math.min(2,2200/Math.max(base.width,base.height))});
     canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);
     await page.render({canvasContext:canvas.getContext('2d'),viewport,background:'#fff'}).promise;
     page.cleanup();
     return {req,ok:true,page:n};
    }catch{return {req,ok:false}}
   },
   async 'iserv-drawing'(){
    const {r,path,name,error}=file;
    try{if(error)throw error;await createDrawing(new File([bytesOf(r.data)],name||path.split('/').pop(),{type:r.mime}))}
    catch(e){alert('IServ: '+e.message)}
    return {};
   },
  };
 }

 const windowJobs={
  ...loading,...previews(()=>$('iservContent')),
  // Ab dem ersten Oeffnen gilt dieses Konto, auch bevor der Abgleich es bestaetigt.
  'iserv-cache'(a){cacheScope=a.scope;return loading['iserv-cache'](a)},
  async 'iserv-config'({check,...rest}){try{return {...rest,ok:true,data:await(check?FederwerkApi.iservConfig(true):FederwerkApi.iservConfig())}}catch(e){return {...rest,...fail(e)}}},
  'iserv-account'(a){
   account=a.account;cacheScope=account||'unconnected';
   thumbnailScope=Math.random().toString(36).slice(2);activities=[];counts={};locationTrail=[];
   closeNotice();
   if(libraryIs('iserv'))libraryPage('folders');
   redraw();
   return {thumb:'&scope='+thumbnailScope+ownerParam()};
  },
  async 'iserv-reset'(){
   stopMatrixClient();folderVersion++;attachment=null;closePickers();
   for(const id of ['iservUsername','iservPassword','iservServer','iservTwoFactorCode'])if($(id))$(id).value='';
   await clearCaches();
  },
  'iserv-login'({server,username}){if(server&&$('iservServer'))$('iservServer').value=server;if(username&&$('iservUsername'))$('iservUsername').value=username},
  'iserv-code-focus'(){$('iservTwoFactorCode')?.focus()},
  async 'iserv-connect'({server,epoch}){
   stopMatrixClient();attachment=null;closePickers();
   const otp=$('iservTwoFactorCode');
   try{
    const data=await FederwerkApi.iservConnect({server,username:$('iservUsername').value,password:$('iservPassword').value,twoFactorCode:otp?.value||''});
    $('iservPassword').value='';
    await clearCaches();
    return {epoch,ok:true,data};
   }catch(e){return {epoch,...fail(e)}}finally{if(otp)otp.value=''}
  },
  async 'iserv-disconnect'(){
   stopMatrixClient();attachment=null;closePickers();
   await clearCaches();
   try{await FederwerkApi.iservDisconnect();return {ok:true}}catch(e){return fail(e)}
  },
  'iserv-html'({html}){
   const host=$('iservContent').querySelector('[data-iserv-html]');
   if(host)host.innerHTML=html&&root.GrimoireSanitize?root.GrimoireSanitize.sanitizeHtml(html):escape(html);
  },
  'iserv-media'(){$('iservContent').querySelectorAll('[data-encrypted-media]').forEach(img=>{if(!img.dataset.loading){img.dataset.loading='1';loadEncryptedMatrixImage(img)}})},
  'iserv-detach'(){attachment=null},
  'iserv-actions'({on}){if(!on){attachment=null;closePickers()}syncControls(on)},
  'iserv-picker'({mode,area}){openPicker(mode,area)},
  async 'iserv-email'(mail){
   try{await FederwerkApi.iservSendEmail({...mail,attachment:enabled()?attachment:null});attachment=null;cacheDrop('email');return {ok:true}}catch(e){return fail(e)}
  },
  async 'iserv-send'({room,text,req,epoch}){
   const file=enabled()?attachment:null,generation=matrixGeneration,back={req,epoch,room};
   try{
    const encrypted=await sendMatrixMessage(room,text,file);
    if(generation!==matrixGeneration)return {...back,stale:true};
    if(!encrypted)await FederwerkApi.iservSendMessage(room,text,file);
    if(generation!==matrixGeneration)return {...back,stale:true};
    cacheDrop('messages');
    const input=$('iservMessageForm')?.elements.message,used=attachment===file;
    if(used)attachment=null;
    return {...back,ok:true,used,same:input?.value===text};
   }catch(e){return {...back,stale:generation!==matrixGeneration,...fail(e)}}
  },
  async 'iserv-submit'({path,comment}){
   const file=enabled()?attachment:null;
   if(!file)return {path,ok:false,error:'Dokumentfunktionen sind deaktiviert oder es ist keine Seite angehängt.'};
   try{await FederwerkApi.iservSubmitTask(path,file,comment);attachment=null;cacheDrop('tasks');return {path,ok:true}}catch(e){return {path,...fail(e)}}
  },
  async 'iserv-pull'({gen,area,key,root:top,scope,server,opts}){
   const back={gen,area,root:top},epoch=cacheEpoch;
   try{
    const data=await FederwerkApi.iservList(area,opts);
    if(top){const count=data.content.data.length;save(key,data,scope,epoch);return {...back,ok:true,count}}
    const content=area==='tasks'?readTasks(String(data.content),server):data.content;
    return {...back,ok:true,content,seen:JSON.parse(storage().getItem('fwIservSeen:'+scope+':'+area)||'null')};
   }catch(e){return {...back,...fail(e)}}
  },
  'iserv-seen'({area,scope,keys}){storage().setItem('fwIservSeen:'+scope+':'+area,JSON.stringify(keys))},
  'iserv-activities'(a){
   counts=a.counts;
   // Aufgaben haben kein Datum: es bleibt der Zeitpunkt, zu dem sie zuerst auftauchten.
   activities=a.rows.map(({date,...x})=>activities.find(y=>x.area==='tasks'&&y.key===x.key)||{...x,at:Number(new Date(date))||Date.now()});
  },
  'iserv-synced'({alerts}){
   if(libraryIs('iserv')&&!document.querySelector('.iserv-inline-preview'))renderLibrary();else redraw();
   if(!document.hidden)notify(alerts);
  },
 };
 // Jede Antwort bringt Uhr und Sichtbarkeit mit.
 const timed=jobs=>Object.fromEntries(Object.entries(jobs).map(([name,fn])=>[name,args=>{const r=fn(args);return r?.then?r.then(x=>({...env(),...x})):{...env(),...r}}]));

 /* Hinweis am Rand */
 function closeNotice(){if(!notice)return;clearTimeout(notice.timer);notice.ui.close(true);notice.box.remove();notice=null}
 function notify(rows){
  if(!rows.length||storage().getItem('iservAlerts')==='0')return;
  closeNotice();
  const box=document.createElement('aside');box.id='iservNotice';box.setAttribute('role','status');
  document.body.append(box);
  const jobs={...loading,'iserv-notice-close':closeNotice,'iserv-visit':visit};
  notice={box,ui:Dom.mount(box,'iserv-notice',{rows},jobs),timer:setTimeout(closeNotice,12000)};
 }

 /* Ordner in der Bibliothek */
 let locationTrail=[],folderVersion=0,shelf=null;
 function workspace(path=[]){close();locationTrail=path;libraryPage('iserv')}
 function importPath(entry,name){
  if(entry.id)try{const decoded=new TextDecoder().decode(Uint8Array.from(atob(entry.id),c=>c.charCodeAt(0)));if(/^(Files|Groups|Wolke)\//.test(decoded)&&decoded.endsWith('/'+name))return decoded}catch{}
  let parent=String(entry.path?.text||entry.path||'').replace(/\\/g,'/').replace(/\/$/,'');
  const marker='/iserv/file/-/';if(parent.includes(marker))parent=parent.slice(parent.indexOf(marker)+marker.length);
  parent=parent.replace(/^\/+|\/+$/g,'');return parent===name||parent.endsWith('/'+name)?parent:(parent?parent+'/':'')+name;
 }
 function canImport(name){return /\.(pdf|png|jpe?g|gif|webp|docx|txt|md|csv|java|py)$/i.test(name)}
 async function collectImport(item,area,check,report){
  const folders=[],books=[],seen=new Set();let skipped=0,bytesRead=0;
  async function visit(entry,parentId,depth){
   check();if(depth>32||folders.length+books.length>=250)throw new Error('Bitte einen kleineren Ordner auswählen (max. 250 Einträge).');
   if(entry.folder){
    if(!entry.id||seen.has(entry.id))throw new Error('Ordnerstruktur ist nicht eindeutig.');seen.add(entry.id);
    const id=uid(),now=Date.now();folders.push({id,parentId,name:entry.name.slice(0,60),createdAt:now,updatedAt:now});
    const result=await FederwerkApi.iservList(area,{folder:entry.id});check();
    const rows=result.content?.data;if(!Array.isArray(rows))throw new Error('Ordner konnte nicht gelesen werden.');
    for(const row of rows){const name=String(row.name?.text||row.name||'Datei');await visit({name,id:row.id,folder:row.type?.id==='Folder',path:row.path?importPath(row,name):entry.path+'/'+name},id,depth+1)}
    return;
   }
   if(!canImport(entry.name)){skipped++;return}report(entry.name);
   const result=await FederwerkApi.iservPreview(entry.path);check();bytesRead+=result.data.length;
   if(bytesRead>64*1024*1024)throw new Error('Auswahl zu groß. Bitte in kleineren Teilen kopieren.');
   const bytes=Uint8Array.from(atob(result.data),c=>c.charCodeAt(0)),kind=PagesImport.documentKind(entry.name,result.mime);let book;
   if(kind==='pdf')book=await buildBookFromArchivePdf(bytes,entry.name,parentId);
   else if(kind==='image')book=await buildBookFromArchiveImage(bytes,entry.name,entry.name,parentId);
   else {const sections=kind==='docx'?PagesImport.officeSections('docx',await GNZip.readZip(bytes,{maxEntry:PagesImport.DOCUMENT_LIMIT,maxTotal:PagesImport.DOCUMENT_LIMIT})):[{title:'Text',text:new TextDecoder('utf-8',{fatal:true}).decode(bytes)}];book={id:uid(),title:entry.name,folderId:parentId,paper:'',updatedAt:Date.now(),pages:PagesImport.documentTextPages(sections,entry.name)}}
   books.push(book);
  }
  await visit(item,null,0);return {folders,books,skipped};
 }
 function renderWorkspace(grid,trail,query){
  const version=++folderVersion,scope=account;
  shelf?.close(true);
  const active=()=>version===folderVersion&&scope===account&&libraryIs('iserv');
  const own={...loading,...previews(()=>$('libraryGrid')?.querySelector('.iserv-inline-preview')),
   'iserv-goto'({path}){workspace(path)},
   'iserv-copy'({area,scope,item}){
    if(!root.FederwerkMove?.pickImport||!enabled())return;
    root.FederwerkMove.pickImport(item,async report=>{
     const check=()=>{if(scope!==account||!enabled())throw new Error('IServ-Verbindung geändert.')};
     const result=await collectImport(item,area,check,report);check();return result;
    });
   },
   async 'iserv-code'({path,name,lang}){
    try{
     const source=decodeText((await FederwerkApi.iservPreview(path)).data),handoff=crypto.randomUUID();
     sessionStorage.setItem('federwerk-code-open-'+handoff,JSON.stringify({lang,name,source}));
     location.href=new URL('code/index.html?handoff='+encodeURIComponent(handoff),document.baseURI).href;
    }catch(e){
     const text='IServ-Datei konnte nicht geöffnet werden: '+e.message;
     // Die Statuszeile steht in den Einstellungen und ist hier nicht zu sehen.
     status(text);globalThis.FederwerkUX?.toast?.(text,{kind:'error',timeout:6500});
    }
   }};
  // Zeigt die Bibliothek inzwischen etwas anderes, darf die Antwort nichts mehr malen.
  const jobs=Object.fromEntries(Object.entries(own).map(([name,fn])=>[name,args=>{const r=fn(args);return r?.then?r.then(x=>active()?x:{stale:true}):r}]));
  shelf=Dom.attach(document,'iserv-workspace',{path:locationTrail,query,counts,scope,thumb:'&scope='+thumbnailScope+ownerParam(),actions:enabled(),copyEnabled:!!root.FederwerkMove?.pickImport},jobs);
 }

 /* Dialoge */
 function setPendingAttachment(file){
  const ok=enabled();attachment=ok?file:null;
  ui.send('attached',{...env(),name:file.filename});
  return ok;
 }
 function openPicker(mode,area){
  const d=document.createElement('dialog');
  let html='',pdf=null,alive=true;
  const dropPdf=()=>{pdf?.destroy();pdf=null};
  const jobs={
   'iserv-picker-close'(){d.close()},
   'iserv-picker'(a){d.close();openPicker(a.mode,area)},
   async 'iserv-attach-current'(){
    try{if(!root.federwerkPageImageBase64)throw new Error('Seitenexport ist nicht verfügbar.');setPendingAttachment(await root.federwerkPageImageBase64());d.close();return {}}catch(e){return fail(e)}
   },
   'iserv-attach-canvas'({filename}){
    try{if(!root.federwerkCanvasAttachment)throw new Error('Seitenkomprimierung ist nicht verfügbar.');setPendingAttachment(root.federwerkCanvasAttachment(d.querySelector('canvas'),filename));d.close();return {}}catch(e){return fail(e)}
   },
   async 'iserv-picker-list'({req,area:from,opts}){try{return {req,ok:true,content:(await FederwerkApi.iservList(from,opts)).content}}catch(e){return {req,...fail(e)}}},
   'iserv-picker-pdf-close':dropPdf,
   async 'iserv-picker-pdf'({req,path,name}){
    try{
     const scope=cacheScope,epoch=cacheEpoch,cached=await previewCacheRead(path,scope),data=cached||await FederwerkApi.iservPreview(path);
     if(!cached&&epoch===cacheEpoch)await previewCacheWrite(path,data,scope);
     if(data.mime!=='application/pdf')throw new Error('Die Datei ist keine PDF-Datei.');
     const lib=await gnPdfJs(),next=await lib.getDocument({data:bytesOf(data.data),isEvalSupported:false,enableXfa:false}).promise;
     if(!alive||req<newest){next.destroy();return {req}}
     dropPdf();pdf=next;newest=req;
     return {req,ok:true,name,pages:pdf.numPages};
    }catch(e){return {req,...fail(e)}}
   },
   async 'iserv-picker-page'({req,page:n}){
    try{
     const canvas=d.querySelector('canvas'),page=await pdf.getPage(n),base=page.getViewport({scale:1}),viewport=page.getViewport({scale:Math.min(1.5,1800/Math.max(base.width,base.height))});
     canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);
     await page.render({canvasContext:canvas.getContext('2d'),viewport,background:'#fff'}).promise;
     return {req,ok:true,page:page.pageNumber};
    }catch(e){return {req,...fail(e)}}
   },
   async 'iserv-prepare'({req,path,name,ext}){
    try{
     const result=await FederwerkApi.iservPreview(path);let out='';
     if(ext==='docx'){
      const rendered=await root.FederwerkOfficeWriter?.previewDocxBytes(bytesOf(result.data));
      if(!rendered)throw new Error('DOCX konnte nicht gelesen werden.');
      const parsed=new DOMParser().parseFromString(rendered,'text/html');
      out=[...parsed.querySelectorAll('.fw-office-block')].map(x=>x.innerHTML).join('<br><br>')||escape(parsed.body.textContent||'');
     }else if(ext==='pdf'){
      const lib=await gnPdfJs(),doc=await lib.getDocument({data:bytesOf(result.data),isEvalSupported:false,enableXfa:false}).promise,pages=[];
      try{for(let i=1;i<=doc.numPages;i++)pages.push((await(await doc.getPage(i)).getTextContent()).items.map(x=>x.str||'').join(' ').trim())}finally{doc.destroy()}
      out=pages.filter(Boolean).map(escape).join('<br><br>');
     }else out=escape(decodeText(result.data)).replace(/\r?\n/g,'<br>');
     if(!out.trim())throw new Error('Das Dokument enthält keinen einfügbaren Text.');
     html=out;
     return {req,ok:true,name,enabled:enabled()};
    }catch(e){return {req,...fail(e)}}
   },
   'iserv-insert'({name}){
    if(!root.FederwerkOfficeWriter?.insertIservHtml(html))return {done:false};
    d.close();status('Inhalt aus „'+name+'“ in das Dokument eingefügt.');return {done:true};
   },
   'iserv-insert-link'({name,url}){
    if(!enabled())return {done:false,disabled:true};
    if(!root.FederwerkOfficeWriter?.insertIservLink(name,url))return {done:false};
    d.close();status('IServ-Link zu „'+name+'“ in das Dokument eingefügt.');return {done:true};
   },
  };
  let newest=0;
  document.body.append(d);
  const picker=Dom.mount(d,'iserv-picker',{mode,area},jobs);
  d.addEventListener('close',()=>{alive=false;picker.close(true);dropPdf();d.remove()},{once:true});
  d.showModal();
 }

 /* Schnittstelle nach aussen */
 const send=(msg,data)=>ui?ui.send(msg,{...env(),...data}):Promise.resolve();
 const status=text=>send('status',{text});
 const open=(area,folder,label)=>send('open',{area,...(folder===undefined?{}:{folder:String(folder||'')}),label:label||''});
 const close=()=>{send('close')};
 const visit=row=>{send('visit',{area:row.area,target:String(row.target)})};
 function setDocumentActions(v){storage().setItem(PREF,v?'1':'0');send('set-actions',{on:!!v})}
 async function previewLink(path,name){
  if(!enabled()){status('Dokumentfunktionen sind in den Einstellungen deaktiviert.');return}
  await open('folders');await send('preview-link',{path,name});
 }
 function calendarGrid(raw){return pure('calendar',{data:localEvents(raw),today:day(new Date())})}

 const SHELL='<div class="editor-modal iserv-modal"><div class="editor-header"><strong id="iservTitle">IServ</strong><button class="mini-button" id="iservClose">Schließen</button></div><div id="iservTabs"></div><div class="iserv-modal-status" id="iservModalStatus" role="status" aria-live="polite"></div><div id="iservContent" class="iserv-content"></div></div>';
 function init(){
  const modal=document.createElement('div');modal.id='iservOverlay';modal.className='editor-overlay';modal.innerHTML=SHELL;document.body.append(modal);
  ui=Dom.attach(document,'iserv',null,timed(windowJobs));
  syncControls(enabled());
  send('init',{actions:enabled()});
  const tick=()=>{send('sync')};
  setInterval(tick,61000);document.addEventListener('visibilitychange',tick);
  root.addEventListener?.('federwerk:account-change',()=>{send('account-change')});
  const alerts=$('iservAlerts');if(alerts)alerts.checked=storage().getItem('iservAlerts')!=='0';
 }
 if(typeof document!=='undefined'){if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init);else init()}

 root.FederwerkIserv={workspace,renderWorkspace,visit,get linked(){return !!account},get activities(){return activities},
  connect:()=>send('connect',{server:$('iservServer').value}),disconnect:()=>send('disconnect'),open,close,setDocumentActions,documentActionsEnabled:enabled,
  refreshConfig:()=>send('refresh-config'),pickDocument:()=>send('pick-document'),previewLink,calendarEvents,calendarGrid,
  decodeMailRich:part=>pure('rich',{data:part??''}),mailBody:raw=>pure('body',{data:raw??{}}),matrixMessageHtml:event=>pure('message',{data:event,owner:ownerParam()})};
 if(node)module.exports=root.FederwerkIserv;
})(typeof window!=='undefined'?window:globalThis);
