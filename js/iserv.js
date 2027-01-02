/* IServ workspace client and small private response cache. */
(function(root){'use strict';
 const ownerParam=()=>root.FederwerkScope?'&fwAccount='+encodeURIComponent(root.FederwerkScope.id):'';
 const CACHE='federwerkIservCacheV1', PREVIEW_DB='federwerkIservPreviews', PREF='federwerkIservDocumentActions'; let cacheScope='unconnected', serverBase='', viewRequest=0, current='folders', folderId=null, folderName='Meine Dateien', folderTrail=[], roomId=null, emailUid=null, mailFolder='INBOX', emailOffset=0, taskPath=null, pendingAttachment=null, calendarDate=new Date(), matrixClientPromise=null, matrixClientScope='', matrixGeneration=0;
 async function matrixClient(){const config=await FederwerkApi.iservConfig();if(!config.connected||!config.messengerConnected)throw new Error('IServ-Messenger ist nicht verbunden.');const scope=config.server+'|'+config.username;if(matrixClientPromise&&matrixClientScope===scope)return matrixClientPromise;if(matrixClientPromise)throw new Error('Ein anderer Matrix-Account ist in diesem Fenster noch aktiv. Bitte Federwerk neu laden.');matrixClientScope=scope;const generation=matrixGeneration;matrixClientPromise=(async()=>{const url=new URL('js/vendor/iserv-matrix/matrix-sdk.js',document.baseURI).href;await import(url);const sdk=root.FederwerkMatrixSdk;if(!sdk?.createClient)throw new Error('Matrix-SDK konnte nicht geladen werden.');const session=await FederwerkApi.iservMatrixSession(),prefix='federwerk-'+(root.FederwerkScope?.id||'')+'-'+btoa(unescape(encodeURIComponent(scope))).replace(/[^A-Za-z0-9]/g,'').slice(0,80),client=sdk.createClient({baseUrl:session.baseUrl,userId:session.userId,accessToken:session.accessToken,deviceId:undefined});await client.initRustCrypto({cryptoDatabasePrefix:prefix});let resolveReady;const ready=new Promise((resolve,reject)=>{resolveReady=resolve;const timer=setTimeout(()=>reject(new Error('IServ-Messenger-Synchronisierung hat zu lange gedauert.')),120000);client.once('sync',(state)=>{if(state==='SYNCING'||state==='PREPARED'){clearTimeout(timer);resolve()}})});await client.startClient({initialSyncLimit:40});await ready;return client})().catch(error=>{if(generation===matrixGeneration){matrixClientPromise=null;matrixClientScope=''}throw error});return matrixClientPromise}
 function stopMatrixClient(){const active=matrixClientPromise;matrixGeneration++;matrixClientPromise=null;matrixClientScope='';if(active)void active.then(client=>client.stopClient()).catch(()=>{})}
 async function sendMatrixMessage(room,text,attachment){let client,scope,encrypted;try{client=await matrixClient();scope=matrixClientScope;const cryptoApi=client.getCrypto();if(!cryptoApi)return false;encrypted=await cryptoApi.isEncryptionEnabledInRoom(room)}catch{return false}if(!encrypted)return false;const body=String(text||'').trim();if(!body&&!attachment)throw new Error('Nachricht ist leer.');let content;if(attachment){const crypto=root.FederwerkMatrixAttachment;if(!crypto?.encryptAttachment)throw new Error('Matrix-Anhangverschlüsselung konnte nicht geladen werden.');const binary=atob(attachment.base64),plain=new Uint8Array(binary.length);for(let i=0;i<binary.length;i++)plain[i]=binary.charCodeAt(i);const encryptedFile=await crypto.encryptAttachment(plain.buffer),uploaded=await client.uploadContent(encryptedFile.data,{name:attachment.filename,type:'application/octet-stream',includeFilename:false}),file={...encryptedFile.info,url:uploaded.content_uri};content={msgtype:attachment.mime==='image/jpeg'||attachment.mime.startsWith('image/')?'m.image':'m.file',body:body?body+'\n'+attachment.filename:attachment.filename,file,info:{mimetype:attachment.mime,size:plain.length}}}else content={msgtype:'m.text',body};if(scope!==matrixClientScope)throw new Error('IServ-Konto wurde während des Sendens getrennt.');await client.sendEvent(room,'m.room.message',content);return true}
 async function loadEncryptedMatrixImage(img){try{const attachment=root.FederwerkMatrixAttachment;if(!attachment?.decryptAttachment)throw new Error('Matrix-Anhangverschlüsselung konnte nicht geladen werden.');const response=await fetch('/api/iserv/messages/encrypted-media?mxc='+encodeURIComponent(img.dataset.encryptedMedia)+ownerParam(),{signal:root.FederwerkScope?.signal});if(!response.ok)throw new Error('Verschlüsselter Messenger-Anhang konnte nicht geladen werden.');const file=JSON.parse(img.dataset.encryptedFile||'{}'),plain=await attachment.decryptAttachment(await response.arrayBuffer(),file),url=URL.createObjectURL(new Blob([plain],{type:img.dataset.encryptedMime||'application/octet-stream'}));img.addEventListener('load',()=>URL.revokeObjectURL(url),{once:true});img.src=url}catch{img.remove()}}
 async function decryptMatrixRoom(data,roomId){const client=await matrixClient(),room=client.getRoom(roomId);if(!room)throw new Error('Verschlüsselter IServ-Raum konnte nicht synchronisiert werden.');const timeline=room.getLiveTimeline().getEvents();await Promise.all(timeline.map(event=>client.decryptEventIfNeeded(event).catch(()=>{})));const events=timeline.map(event=>({type:event.getType(),sender:event.getSender(),content:event.getContent(),origin_server_ts:event.getTs(),event_id:event.getId()})).filter(event=>event.type==='m.room.message');return {...data,content:{...data.content,chunk:events}}}
 function cacheRead(k,scope=cacheScope){try{const x=JSON.parse((globalThis.FederwerkScope?.storage || localStorage).getItem(CACHE)||'{}')[scope+'|'+k];return x&&Date.now()-x.at<60000?x.data:null}catch{return null}}
 function cacheWrite(k,v,scope=cacheScope){try{const x=JSON.parse((globalThis.FederwerkScope?.storage || localStorage).getItem(CACHE)||'{}'),scoped=scope+'|'+k;x[scoped]={at:Date.now(),data:v};try{(globalThis.FederwerkScope?.storage || localStorage).setItem(CACHE,JSON.stringify(x))}catch{const keys=Object.keys(x).sort((a,b)=>(x[a]?.at||0)-(x[b]?.at||0));for(const old of keys.slice(0,Math.max(1,Math.ceil(keys.length/2))))delete x[old];(globalThis.FederwerkScope?.storage || localStorage).setItem(CACHE,JSON.stringify(x))}}catch{}}
 function previewDb(){return new Promise((resolve,reject)=>{if(!root.indexedDB){reject(new Error('IndexedDB ist nicht verfügbar.'));return}const request=root.indexedDB.open((globalThis.FederwerkScope?.prefix || "") + PREVIEW_DB,1);request.onupgradeneeded=()=>{if(!request.result.objectStoreNames.contains('previews'))request.result.createObjectStore('previews',{keyPath:'key'})};request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error||new Error('Vorschau-Datenbank konnte nicht geöffnet werden.'))})}
 async function previewCacheRead(path,scope=cacheScope){const localKey='preview|'+path,key=scope+'|'+localKey;if(root.indexedDB){let db;try{db=await previewDb();const value=await new Promise((resolve,reject)=>{const req=db.transaction('previews','readonly').objectStore('previews').get(key);req.onsuccess=()=>resolve(req.result||null);req.onerror=()=>reject(req.error)});if(value&&Date.now()-value.at<60000)return value.data;if(value)db.transaction('previews','readwrite').objectStore('previews').delete(key)}catch{}finally{db?.close()}}return cacheRead(localKey,scope)}
 async function previewCacheWrite(path,data,scope=cacheScope){const localKey='preview|'+path,key=scope+'|'+localKey;if(root.indexedDB){let db;try{db=await previewDb();await new Promise((resolve,reject)=>{const tx=db.transaction('previews','readwrite'),store=tx.objectStore('previews');store.put({key,at:Date.now(),data});const all=store.getAll();all.onsuccess=()=>{const rows=all.result.sort((a,b)=>b.at-a.at);let total=0,kept=0;for(const row of rows){const size=JSON.stringify(row.data).length;if(kept>=8||total+size>20_000_000)store.delete(row.key);else{kept++;total+=size}}};tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error||new Error('Vorschau konnte nicht gespeichert werden.'))});return}catch{}finally{db?.close()}}cacheWrite(localKey,data,scope)}
 async function previewCacheClear(){if(root.indexedDB){let db;try{db=await previewDb();await new Promise((resolve,reject)=>{const req=db.transaction('previews','readwrite').objectStore('previews').clear();req.onsuccess=()=>resolve();req.onerror=()=>reject(req.error)})}catch{}finally{db?.close()}}}

 function cacheDrop(area){try{const x=JSON.parse((globalThis.FederwerkScope?.storage || localStorage).getItem(CACHE)||'{}');for(const k of Object.keys(x))if(k.startsWith(cacheScope+'|'+area+'|'))delete x[k];(globalThis.FederwerkScope?.storage || localStorage).setItem(CACHE,JSON.stringify(x))}catch{}}
 function setStatus(s){for(const id of ['iservStatus','iservModalStatus']){const el=document.getElementById(id);if(el)el.textContent=s}}
 function folderToolbar(){const rootName=current==='wolke'?'Wolke':folderId===btoa('Groups')||folderTrail[0]?.id===btoa('Groups')?'Groups':'Meine Dateien';return '<div class=\"iserv-folder-toolbar\">'+(folderId?'<button type=\"button\" class=\"mini-button\" data-folder-up>← Zurück</button>':'')+'<button type=\"button\" class=\"mini-button\" data-folder-root>'+rootName+'</button>'+(folderTrail.length?folderTrail.map(x=>' <span>›</span> '+escape(x.name)).join(''):'')+(folderId?' <span>›</span> <strong>'+escape(folderName)+'</strong>':'')+'</div>'}
 let thumbnailScope='',syncAccount='', generation=0, syncing=false, addressUnavailable=false, lastSync=0, activityRows=[], counts={};
 const roots=[['Home','folders','Files'],['Wolke','wolke','Wolke'],['Groups','folders','Groups']];
 function redraw(){if(typeof renderDashboardRecent==='function')renderDashboardRecent()}
 function setAccount(c){
   const next=c?.connected?c.server+'|'+c.username:'';
   if(next===syncAccount)return;
   generation++;thumbnailScope=Math.random().toString(36).slice(2);syncAccount=next;syncing=false;addressUnavailable=false;lastSync=0;activityRows=[];counts={};
   document.getElementById('iservNotice')?.remove();
   locationTrail=[];
   if(typeof libraryMode!=='undefined'&&libraryMode==='iserv')libraryPage('folders');
   redraw();
   if(next)syncWorkspace();
 }
 // Prepare the entire selection before publishing any library changes.
 async function collectImport(item,area,check,report){
   const folders=[],books=[],seen=new Set();
   let skipped=0,bytesRead=0;
   async function visit(entry,parentId,depth){
     check();
     if(depth>32||folders.length+books.length>=250)throw new Error('Bitte einen kleineren Ordner auswählen (max. 250 Einträge).');
     if(entry.folder){
       if(!entry.id||seen.has(entry.id))throw new Error('Ordnerstruktur ist nicht eindeutig.');
       seen.add(entry.id);
       const id=uid(),now=Date.now();
       folders.push({id,parentId,name:entry.name.slice(0,60),createdAt:now,updatedAt:now});
       const result=await FederwerkApi.iservList(area,{folder:entry.id});
       check();
       const rows=result.content?.data;
       if(!Array.isArray(rows))throw new Error('Ordner konnte nicht gelesen werden.');
       for(const row of rows){
         const name=String(row.name?.text||row.name||'Datei');
         await visit({name,id:row.id,folder:row.type?.id==='Folder',
           path:row.path?filePath(row,name):entry.path+'/'+name},id,depth+1);
       }
       return;
     }
     if(!canImport(entry.name)){skipped++;return}
     report(entry.name);
     const result=await FederwerkApi.iservPreview(entry.path);
     check();
     bytesRead+=result.data.length;
     if(bytesRead>64*1024*1024)throw new Error('Auswahl zu groß. Bitte in kleineren Teilen kopieren.');
     const bytes=Uint8Array.from(atob(result.data),c=>c.charCodeAt(0));
     const kind=PagesImport.documentKind(entry.name,result.mime);
     let book;
     if(kind==='pdf')book=await buildBookFromArchivePdf(bytes,entry.name,parentId);
     else if(kind==='image')book=await buildBookFromArchiveImage(bytes,entry.name,entry.name,parentId);
     else{
       const sections=kind==='docx'
         ? PagesImport.officeSections('docx',await GNZip.readZip(bytes,{maxEntry:PagesImport.DOCUMENT_LIMIT,maxTotal:PagesImport.DOCUMENT_LIMIT}))
         : [{title:'Text',text:new TextDecoder('utf-8',{fatal:true}).decode(bytes)}];
       book={id:uid(),title:entry.name,folderId:parentId,paper:'',updatedAt:Date.now(),
         pages:PagesImport.documentTextPages(sections,entry.name)};
     }
     books.push(book);
   }
   await visit(item,null,0);
   return {folders,books,skipped};
 }
 function canImport(name){return /\.(pdf|png|jpe?g|gif|webp|docx|txt|md|csv|java|py)$/i.test(name)}
 function withCopyAction(card,item,area,scope){
   if(!root.FederwerkMove?.pickImport||!documentActionsEnabled()||(!item.folder&&!canImport(item.name)))return card;
   const wrap=document.createElement('div'),action=document.createElement('button');
   wrap.className='iserv-copy-card';
   action.className='iserv-copy-action';action.type='button';
   action.title=item.name+' kopieren oder einfügen';
   action.setAttribute('aria-label',action.title);
   action.innerHTML='<svg class="ico" aria-hidden="true"><use href="#i-copy"/></svg>';
   action.onclick=()=>root.FederwerkMove.pickImport(item,async report=>{
     const check=()=>{
       if(scope!==syncAccount||!documentActionsEnabled())throw new Error('IServ-Verbindung geändert.');
     };
     const result=await collectImport(item,area,check,report);
     check();return result;
   });
   wrap.append(card,action);
   return wrap;
 }
 let locationTrail=[], folderVersion=0;
 function workspace(path=[]){
   close();
   locationTrail=path;
   libraryPage('iserv');
 }
 function renderWorkspace(grid,trail,query){
   const version=++folderVersion,scope=syncAccount,path=locationTrail;
   const node=path.at(-1),area=path[0]?.area;
   const active=()=>version===folderVersion&&scope===syncAccount&&libraryMode==='iserv';
   document.getElementById('libraryHeading').textContent=node?.name||'IServ';
   const crumb=(name,action)=>{
     const button=document.createElement('button');
     button.textContent=name;button.onclick=action;
     if(trail.childNodes.length)trail.append(' / ');
     trail.append(button);
   };
   crumb('Arbeitsbereiche',()=>libraryPage('folders'));
   crumb('IServ',()=>workspace());
   path.forEach((item,i)=>crumb(item.name,()=>workspace(path.slice(0,i+1))));
   function draw(entries){
     if(!active())return;
     grid.replaceChildren();
     const folders=document.createElement('div');
     folders.className='explorer-folder-grid';
     const files=[];
     for(const item of entries){
       if(!item.name.toLowerCase().includes(query.trim().toLowerCase()))continue;
       const card=document.createElement('button');
       card.type='button';
       if(item.folder){
         card.className='explorer-folder-card';
         card.style.setProperty('--folder-tint',folderTint(item.id));
         card.innerHTML='<span class="explorer-folder-icon"><svg class="ico"><use href="#i-folder"/></svg></span><span class="explorer-folder-name"></span><span class="explorer-folder-count"></span>';
         card.querySelector('.explorer-folder-name').textContent=item.name;
         card.querySelector('.explorer-folder-count').textContent=item.info||'Ordner';
         card.onclick=()=>workspace([...path,item]);
         folders.append(node?withCopyAction(card,item,area,scope):card);
       }else{
         card.className='notebook-cover iserv-document';
         card.innerHTML='<span class="notebook-spine"></span><span class="notebook-body"><span class="notebook-title"></span><span class="notebook-meta"></span><span class="notebook-preview"><svg class="ico"><use href="#i-pages"/></svg></span></span>';
         card.querySelector('.notebook-title').textContent=item.name;
         card.querySelector('.notebook-meta').textContent=item.info||'Vorschau';
         const ref=item.thumb;if(ref){
           const img=new Image();img.loading='lazy';img.alt='';
           img.src=thumbnailUrl(ref);
           img.onerror=()=>img.remove();
           card.querySelector('.notebook-preview').replaceChildren(img);
         }
         card.onclick=async()=>{
           if (/\.(py|java)$/i.test(item.name)) {
             try {
               const result=await FederwerkApi.iservPreview(item.path);
               const source=base64Text(result.data),lang=/\.java$/i.test(item.name)?'java':'python';
               const handoff=crypto.randomUUID();
               sessionStorage.setItem('federwerk-code-open-'+handoff,JSON.stringify({lang,name:item.name,source}));
               location.href=new URL('code/index.html?handoff='+encodeURIComponent(handoff),document.baseURI).href;
             } catch(error) {
               const text='IServ-Datei konnte nicht geöffnet werden: '+error.message;
               // Die Statuszeile steht in den Einstellungen und ist hier nicht zu sehen.
               setStatus(text);root.FederwerkUX?.toast?.(text,{kind:'error',timeout:6500});
             }
             return;
           }
           const host=document.createElement('section');host.className='iserv-inline-preview';
           host.textContent='Vorschau wird geladen …';grid.replaceChildren(host);
           showPreview(item.path,item.name,host,()=>renderLibrary());
         };
         files.push(withCopyAction(card,item,area,scope));
       }
     }
     if(folders.childNodes.length)grid.append(folders);
     if(files.length)grid.append(...files);
     if(!grid.childNodes.length)grid.textContent=query.trim()?'Keine Treffer in diesem Ordner.':'Dieser Ordner ist leer.';
   }
   if(!node){
     draw(roots.map(([name,area,key])=>({name,area,id:btoa(key),folder:true,info:counts[key]==null?'':counts[key]+' Einträge'})));
     return;
   }
   const key=area+'|'+(path.length===1&&node.name!=='Groups'?area+'-root':node.id);
   function display(data){
     draw(data.content.data.map(entry=>{
       const name=String(entry.name?.text||entry.name||'Datei');
       const itemPath=entry.path?filePath(entry,name):[roots.find(r=>btoa(r[2])===path[0].id)?.[2],...path.slice(1).map(x=>x.name),name].join('/');
       return {name,id:entry.id,folder:entry.type?.id==='Folder',path:itemPath,
         info:entry.date?.display,thumb:thumbnailRef(entry,itemPath)};
     }));
   }
   const cached=cacheRead(key,scope);
   if(cached)display(cached);else grid.textContent='Ordner wird geladen …';
   FederwerkApi.iservList(area,{folder:node.id}).then(data=>{
     if(!active()||grid.querySelector('.iserv-inline-preview'))return;
     cacheWrite(key,data,scope);display(data);
   }).catch(e=>{
     if(!active()||grid.querySelector('.iserv-inline-preview'))return;
     if(!cached)grid.replaceChildren();
     const retry=document.createElement('button');retry.className='mini-button';
     retry.textContent=e.status===401?'IServ neu verbinden':'Erneut versuchen';
     retry.onclick=()=>e.status===401?openIservSettings():renderLibrary();
     const message=document.createElement('p');message.textContent=e.message;grid.prepend(message,retry);
   });
 }
 function visit(row){
   if(row.area==='email'){mailFolder='INBOX';emailOffset=0}
   open(row.area,row.target);
 }
 function notify(rows){
   if(!rows.length||(globalThis.FederwerkScope?.storage || localStorage).getItem('iservAlerts')==='0')return;
   document.getElementById('iservNotice')?.remove();
   const box=document.createElement('aside');box.id='iservNotice';box.setAttribute('role','status');
   const b=document.createElement('button'),dismiss=document.createElement('button');
   b.className=dismiss.className='mini-button';
   b.textContent=rows.length===1?rows[0].label:rows.length+' neue IServ-Aktivitäten';
   b.onclick=()=>{box.remove();if(rows.length===1)visit(rows[0]);else libraryPage('activity')};
   dismiss.textContent='×';dismiss.setAttribute('aria-label','Schließen');dismiss.onclick=()=>box.remove();
   box.append(b,dismiss);document.body.append(box);setTimeout(()=>box.remove(),12000);
 }
 function collect(area,raw,c){
   const list=[];
   function add(target,id,title,label,date,alert=true){
     if(!target||!id)return;
     list.push({area,target,key:area+':'+id,title:String(title||label),label,at:Number(new Date(date))||Date.now(),alert});
   }
   if(area==='tasks'){
     const doc=new DOMParser().parseFromString(raw,'text/html');
     for(const a of doc.querySelectorAll('a[href]')){
       const url=new URL(a.getAttribute('href'),c.server);
       if(url.origin!==c.server||!/^\/iserv\/exercise\/(show|enter)\//.test(url.pathname))continue;
       const row=a.closest('tr,li,article')||a.parentElement;
       const status=[row.textContent,...Array.from(row.querySelectorAll('[title],[aria-label]'),x=>x.title||x.getAttribute('aria-label'))].join(' ').toLowerCase();
       if(!/\boffen\b|nicht (?:bearbeitet|erledigt|abgegeben|eingereicht)|ausstehend|unbearbeitet|in bearbeitung|noch abzugeben/.test(status))continue;
       add(url.pathname,url.pathname.replace('/enter/','/show/'),a.textContent.trim(),'Offene Aufgabe');
     }
   }else if(area==='email'){
     for(const m of raw.messages||raw.data||raw.items||raw){
       const uid=m.id?.uid??m.uid;
       add(String(uid),uid,m.subject,'Neue E-Mail',m.date,!(m.seen||m.read||m.flags?.seen||m.flags?.includes?.('\\Seen')));
     }
   }else{
     for(const [id,r] of Object.entries(raw.rooms?.join||{})){
       const e=r.timeline?.events?.at(-1);
       if(!e||!['m.room.message','m.room.encrypted'].includes(e.type)||e.sender?.split(':')[0]==='@'+c.username)continue;
       const name=r.state?.events?.find(x=>x.type==='m.room.name')?.content?.name;
       add(id,e.event_id,name||e.sender,'Neue Nachricht',e.origin_server_ts,r.unread_notifications?.notification_count!==0);
     }
   }
   return [...new Map(list.map(row=>[row.key,row])).values()];
 }
 function showUnavailable(server){
   setStatus('IServ-Adresse nicht erreichbar. Prüfe '+server+' in den Einstellungen. Neuer Versuch in fünf Minuten. ');
   const status=document.getElementById('iservStatus');
   if(!status)return;
   const retry=document.createElement('button');
   retry.type='button';
   retry.className='mini-button';
   retry.textContent='Jetzt erneut prüfen';
   retry.onclick=async()=>{
     if(syncing||!addressUnavailable)return;
     retry.disabled=true;
     try{await syncWorkspace(true)}finally{retry.disabled=false}
   };
   status.append(retry);
 }
 async function syncWorkspace(force=false){
   if(!syncAccount||syncing||document.hidden||(force!==true&&Date.now()-lastSync<(addressUnavailable?300000:60000)))return;
   const epoch=generation,scope=syncAccount;
   syncing=true;lastSync=Date.now();
   try{
     const c=await FederwerkApi.iservConfig(true);
     if(epoch!==generation)return;
     if(!c.connected||c.server+'|'+c.username!==scope){await resetLocalAccount();await refreshConfig();return}
     if(c.addressAvailable===false){
       addressUnavailable=true;
       showUnavailable(c.server);
       return;
     }
     if(addressUnavailable)setStatus('IServ-Adresse wieder erreichbar: '+c.server);
     addressUnavailable=false;
     const alerts=[];
     await Promise.allSettled([
       ...roots.map(async ([name,area,path])=>{
         const data=await FederwerkApi.iservList(area,{folder:btoa(path)});
         if(epoch!==generation)return;
         counts[path]=data.content.data.length;
         cacheWrite(area+'|'+(path==='Groups'?btoa(path):area+'-root'),data,scope);
       }),
       ...(c.messengerConnected?['tasks','email','messages']:['tasks','email']).map(async area=>{
         const data=await FederwerkApi.iservList(area,area==='email'?{mailbox:'INBOX',limit:30,offset:0}:{});
         if(epoch!==generation)return;
         const rows=collect(area,data.content,c);
         const key='fwIservSeen:'+scope+':'+area;
         const previous=JSON.parse((globalThis.FederwerkScope?.storage || localStorage).getItem(key)||'null');
         const seen=new Set(previous||[]);
         const fresh=rows.filter(x=>!seen.has(x.key)&&x.alert&&(previous||area==='tasks'));
         alerts.push(...fresh);
         const old=activityRows.filter(x=>x.area!==area);
         activityRows=old.concat(rows.map(x=>area==='tasks'?activityRows.find(y=>y.key===x.key)||x:x));
         (globalThis.FederwerkScope?.storage || localStorage).setItem(key,JSON.stringify([...new Set([...rows.map(x=>x.key),...seen])].slice(0,1000)));
       })
     ]);
     if(epoch===generation){
       if(typeof libraryMode!=='undefined'&&libraryMode==='iserv'&&!document.querySelector('.iserv-inline-preview'))renderLibrary();
       else redraw();
       if(!document.hidden)notify(alerts);
     }
   }catch(e){if(epoch===generation&&e.status===401)await resetLocalAccount()}finally{if(epoch===generation)syncing=false}
 }
 async function resetLocalAccount(){
   stopMatrixClient();
   viewRequest++;
   folderVersion++;
   serverBase='';cacheScope='unconnected';pendingAttachment=null;
   folderId=roomId=emailUid=taskPath=null;folderTrail=[];mailFolder='INBOX';emailOffset=0;
   close();
   document.getElementById('iservContent')?.replaceChildren();
   document.querySelectorAll('.iserv-picker').forEach(d=>d.close());
   for(const id of ['iservUsername','iservPassword','iservServer','iservTwoFactorCode']){
     const input=document.getElementById(id);if(input)input.value='';
   }
   document.getElementById('iservTwoFactorWrap')?.setAttribute('hidden','');
   setAccount(null);
   setStatus('Noch nicht verbunden.');
   try{(globalThis.FederwerkScope?.storage || localStorage).removeItem(CACHE)}catch{}
   await previewCacheClear();
 }
 root.addEventListener?.('federwerk:account-change',async()=>{
   await resetLocalAccount();
   await refreshConfig();
 });
 async function refreshConfig(){const epoch=matrixGeneration;try{const c=await FederwerkApi.iservConfig();if(epoch!==matrixGeneration)return;cacheScope=c.connected?c.server+'|'+c.username:'unconnected';serverBase=c.connected?c.server:'';setAccount(c);if(addressUnavailable)showUnavailable(c.server);else setStatus(c.connected?'Verbunden mit '+c.server+' · verschlüsselt mit deinem Federwerk-Konto synchronisiert.'+(c.messengerConnected?'':' · Messenger-Modul für dieses Konto nicht verfügbar'):'Noch nicht verbunden.');if(c.server)document.getElementById('iservServer').value=c.server;if(c.username)document.getElementById('iservUsername').value=c.username;}catch(e){setStatus(e.message)}}
 async function connect(){stopMatrixClient();viewRequest++;pendingAttachment=null;document.getElementById('iservOverlay')?.classList.remove('active');document.querySelectorAll('.iserv-picker').forEach(d=>{try{d.close()}catch{d.remove()}});setStatus('Verbinde mit IServ …');const otp=document.getElementById('iservTwoFactorCode');try{const c=await FederwerkApi.iservConnect({server:document.getElementById('iservServer').value.trim().replace(/^(?!https?:[/][/])/i,'https://'),username:document.getElementById('iservUsername').value,password:document.getElementById('iservPassword').value,twoFactorCode:otp?.value||''});globalThis.posthog?.capture('iserv_connected',{messenger_connected:!!c.messengerConnected});document.getElementById('iservPassword').value='';document.getElementById('iservTwoFactorWrap')?.setAttribute('hidden','');(globalThis.FederwerkScope?.storage || localStorage).removeItem(CACHE);await previewCacheClear();cacheScope=c.server+'|'+c.username;serverBase=c.server;setAccount(c);if(addressUnavailable){addressUnavailable=false;syncWorkspace(true)}setStatus('Verbunden mit '+c.server+(c.messengerConnected?'':' · Messenger nicht verfügbar'));open('folders')}catch(e){setStatus(e.message);if(otp&&/Zwei-Faktor|2-Faktor|Bestätigungscode/i.test(e.message)){document.getElementById('iservTwoFactorWrap')?.removeAttribute('hidden');otp.focus()}}finally{if(otp)otp.value=''}}
 async function disconnect(){stopMatrixClient();viewRequest++;serverBase='';pendingAttachment=null;document.getElementById('iservOverlay')?.classList.remove('active');document.getElementById('iservContent')?.replaceChildren();document.querySelectorAll('.iserv-picker').forEach(d=>{try{d.close()}catch{d.remove()}});cacheScope='unconnected';(globalThis.FederwerkScope?.storage || localStorage).removeItem(CACHE);await previewCacheClear();try{await FederwerkApi.iservDisconnect();setAccount(null);setStatus('IServ getrennt.')}catch(e){await refreshConfig();setStatus(e.message)}}
 function syncDocumentActionControls(){const enabled=documentActionsEnabled();document.querySelectorAll('[data-document-action]').forEach(x=>{x.hidden=!enabled;x.disabled=!enabled})}
 function setDocumentActions(v){(globalThis.FederwerkScope?.storage || localStorage).setItem(PREF,v?'1':'0');if(!v){pendingAttachment=null;document.querySelectorAll('[data-attachment-status]').forEach(x=>x.textContent='');document.querySelectorAll('.iserv-picker').forEach(d=>{try{d.close()}catch{d.remove()}})}syncDocumentActionControls()}
 function documentActionsEnabled(){return (globalThis.FederwerkScope?.storage || localStorage).getItem(PREF)!=='0'}
 function activeAttachment(){if(!documentActionsEnabled()){pendingAttachment=null;document.querySelectorAll('[data-attachment-status]').forEach(x=>x.textContent='');return null}return pendingAttachment}
 async function open(area,folder,folderLabel){const requestId=++viewRequest;if(!serverBase){let config=null;try{config=await FederwerkApi.iservConfig()}catch{}if(requestId!==viewRequest)return;if(config?.connected){cacheScope=config.server+'|'+config.username;serverBase=config.server}else{openIservSettings();setStatus('Verbinde zuerst ein IServ-Konto in den Einstellungen.');return}}if(current!==area||((area==='folders'||area==='wolke')&&folder!==undefined&&folder!==folderId)||(area==='messages'&&folder!==undefined&&folder!==(roomId||null))||(area==='tasks'&&folder!==undefined&&folder!==(taskPath||null)))pendingAttachment=null;current=area;if(area==='folders'||area==='wolke'){if(folder===undefined){folderId=null;folderName=area==='wolke'?'Wolke':'Meine Dateien';folderTrail=[]}else if(folder!==folderId){if(folderId!==null)folderTrail.push({id:folderId,name:folderName});folderId=folder;folderName=folderLabel||'Ordner'}}if(area==='messages')roomId=folder||null;if(area==='email')emailUid=folder||null;if(area==='tasks')taskPath=folder||null;let modal=document.getElementById('iservOverlay');if(!modal){modal=document.createElement('div');modal.id='iservOverlay';modal.className='editor-overlay';modal.innerHTML='<div class="editor-modal iserv-modal"><div class="editor-header"><strong id="iservTitle">IServ</strong><button class="mini-button" onclick="FederwerkIserv.close()">Schließen</button></div><div role="group" aria-label="IServ-Bereiche" id="iservTabs"></div><div class="iserv-modal-status" id="iservModalStatus" role="status" aria-live="polite"></div><div id="iservContent" class="iserv-content"></div></div>';document.body.appendChild(modal)}modal.classList.add('active');document.getElementById('iservTabs').innerHTML=['folders','wolke','messages','email','tasks','calendar'].map(a=>'<button type="button" aria-pressed="'+(a===area)+'" onclick="FederwerkIserv.open(\''+a+'\')">'+({folders:'Dateien',wolke:'Wolke',messages:'Messenger',email:'E-Mail',tasks:'Aufgaben',calendar:'Kalender'}[a])+'</button>').join('');document.getElementById('iservTitle').textContent=({folders:'Dateien',wolke:'Wolke',messages:'Messenger',email:'E-Mail',tasks:'Aufgaben',calendar:'Kalender'}[area]);const host=document.getElementById('iservContent'), monthKey=calendarDate.getFullYear()+'-'+calendarDate.getMonth(), key=area+'|'+((area==='folders'||area==='wolke')?(folderId||area+'-root'):area==='calendar'?monthKey:area==='messages'?(roomId||'rooms'):area==='email'?(emailUid?'message:'+mailFolder+':'+emailUid:'list:'+mailFolder+':'+emailOffset):area==='tasks'?(taskPath||'list'):'');host.innerHTML='<p>Lade IServ …</p>';const old=cacheRead(key);let cachedRendered=false;if(old){try{const display=area==='messages'&&roomId&&old.content?.roomEncryption==='encrypted'?await decryptMatrixRoom(old,roomId):old;if(requestId!==viewRequest)return;host.innerHTML=(area==='calendar'?calendarToolbar():'')+render(display);syncDocumentActionControls();wireFileItems(host);cachedRendered=true}catch{}}if(requestId!==viewRequest)return;try{const opts=(area==='folders'||area==='wolke')?(folderId?{folder:folderId}:{folder:btoa(area==='wolke'?'Wolke':'Files')}):area==='calendar'?calendarQuery():area==='messages'&&roomId?{room:roomId}:area==='email'?{mailbox:mailFolder,...(emailUid?{uid:emailUid}:{limit:30,offset:emailOffset})}:area==='tasks'&&taskPath?{path:taskPath}:{};let data=await FederwerkApi.iservList(area,opts);if(requestId!==viewRequest)return;cacheWrite(key,data);if(area==='messages'&&roomId&&data.content?.roomEncryption==='encrypted')data=await decryptMatrixRoom(data,roomId);if(requestId!==viewRequest)return;host.innerHTML=(area==='calendar'?calendarToolbar(): '')+render(data);syncDocumentActionControls();wireFileItems(host)}catch(e){if(requestId===viewRequest&&(!cachedRendered||e?.status===401||e?.status===403)){const reconnect=e?.status===401;host.innerHTML='<p>'+escape(e.message)+'</p>'+(reconnect?'<button type="button" class="mini-button" data-iserv-reconnect>IServ neu verbinden</button>':'');host.querySelector('[data-iserv-reconnect]')?.addEventListener('click',()=>openIservSettings())}}}
 function localDateKey(d){return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0')}
 function calendarQuery(){return {start:localDateKey(new Date(calendarDate.getFullYear(),calendarDate.getMonth(),1)),end:localDateKey(new Date(calendarDate.getFullYear(),calendarDate.getMonth()+1,0))}}
 function calendarToolbar(){return '<div class="iserv-calendar-toolbar"><button class="mini-button" data-cal-shift="-1" aria-label="Vorheriger Monat">←</button><strong>'+escape(calendarDate.toLocaleDateString('de-DE',{month:'long',year:'numeric'}))+'</strong><button class="mini-button" data-cal-shift="1" aria-label="Nächster Monat">→</button><button class="mini-button" data-cal-today="1">Heute</button></div>'}
 function parseIcsDate(value){const raw=String(value||'').trim();if(/^\d{8}$/.test(raw))return new Date(Number(raw.slice(0,4)),Number(raw.slice(4,6))-1,Number(raw.slice(6,8)));const m=/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/.exec(raw);if(!m)return new Date(raw);return m[7]?new Date(Date.UTC(+m[1],+m[2]-1,+m[3],+m[4],+m[5],+(m[6]||0))):new Date(+m[1],+m[2]-1,+m[3],+m[4],+m[5],+(m[6]||0))}
 function parseIcs(raw){const lines=String(raw).replace(/\r?\n[ \t]/g,'').split(/\r?\n/);const events=[];let event=null;for(const line of lines){if(line==='BEGIN:VEVENT'){event={};continue}if(line==='END:VEVENT'){if(event)events.push({title:(event.SUMMARY||'Termin').replace(/\\n/gi,' ').replace(/\\([,;\\])/g,'$1'),start:parseIcsDate(event.DTSTART),end:event.DTEND?parseIcsDate(event.DTEND):null,allDay:/^\d{8}$/.test(String(event.DTSTART||'')),location:event.LOCATION||'',description:event.DESCRIPTION||''});event=null;continue}if(!event)continue;const i=line.indexOf(':');if(i<1)continue;const key=line.slice(0,i).split(';')[0].toUpperCase();if(['SUMMARY','DTSTART','DTEND','LOCATION','DESCRIPTION'].includes(key))event[key]=line.slice(i+1)}return events.filter(e=>!Number.isNaN(e.start?.getTime()))}
 function calendarEvents(raw){if(typeof raw==='string')return parseIcs(raw);if(Array.isArray(raw))return raw;if(!raw||typeof raw!=='object')return [];for(const key of ['events','items','data','results'])if(Array.isArray(raw[key]))return raw[key];const found=[];function visit(value,depth){if(depth>4||found.length>1000)return;if(Array.isArray(value)){for(const x of value)visit(x,depth+1);return}if(!value||typeof value!=='object')return;if(value.start||value.dtstart||value.DTSTART||value.date)found.push(value);else for(const x of Object.values(value))visit(x,depth+1)}visit(raw,0);return found}
 function eventDate(value){if(value instanceof Date)return value;const match=/^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value||''));return match?new Date(Number(match[1]),Number(match[2])-1,Number(match[3])):new Date(value)}
 function calendarGrid(raw){const events=calendarEvents(raw).map(e=>{const start=e.start||e.dtstart||e.DTSTART||e.date,end=e.end||e.dtend||e.DTEND;return {...e,start:eventDate(start),end:end?eventDate(end):null,title:e.title||e.subject||e.summary||e.SUMMARY||'Termin',location:e.location||e.LOCATION||'',description:e.description||e.DESCRIPTION||''}}).filter(e=>!Number.isNaN(e.start.getTime()));const grouped=new Map();for(const e of events){const key=localDateKey(e.start);if(!grouped.has(key))grouped.set(key,[]);grouped.get(key).push(e)}const first=new Date(calendarDate.getFullYear(),calendarDate.getMonth(),1),offset=(first.getDay()+6)%7,gridStart=new Date(first);gridStart.setDate(first.getDate()-offset);const weekdays=['Mo','Di','Mi','Do','Fr','Sa','So'];let html='<div class="iserv-calendar-grid"><div class="iserv-weekdays">'+weekdays.map(x=>'<span>'+x+'</span>').join('')+'</div><div class="iserv-calendar-days">';for(let i=0;i<42;i++){const day=new Date(gridStart);day.setDate(gridStart.getDate()+i);const items=grouped.get(localDateKey(day))||[],outside=day.getMonth()!==calendarDate.getMonth();html+='<section class="iserv-calendar-day'+(outside?' iserv-calendar-outside':'')+(localDateKey(day)===localDateKey(new Date())?' iserv-calendar-today':'')+'"><strong>'+day.getDate()+'</strong><div>'+items.slice(0,3).map(e=>'<article class="iserv-calendar-event" title="'+escape(e.title)+'"><small>'+(e.allDay?'Ganztägig ':(!e.end||e.start.getHours()||e.start.getMinutes()?escape(e.start.toLocaleTimeString('de-DE',{hour:'2-digit',minute:'2-digit'}))+' ':''))+'</small>'+escape(e.title)+'</article>').join('')+(items.length>3?'<small class="iserv-calendar-more">+'+(items.length-3)+' weitere</small>':'')+'</div></section>'}return html+'</div></div>'}
 function wireFileItems(host){host.querySelectorAll('[data-thumb-ref]').forEach(img=>{img.src=thumbnailUrl(img.dataset.thumbRef);img.addEventListener('error',()=>img.remove(),{once:true})});host.querySelectorAll('[data-encrypted-media]').forEach(img=>loadEncryptedMatrixImage(img));host.querySelectorAll('[data-cal-shift]').forEach(b=>b.onclick=()=>{calendarDate.setMonth(calendarDate.getMonth()+Number(b.dataset.calShift));open('calendar')});host.querySelector('[data-cal-today]')?.addEventListener('click',()=>{calendarDate=new Date();open('calendar')});host.querySelectorAll('[data-task]').forEach(b=>b.onclick=()=>open('tasks',b.dataset.task));host.querySelector('[data-submit-task]')?.addEventListener('click',submitTask);host.querySelectorAll('[data-email]').forEach(b=>b.onclick=()=>open('email',b.dataset.email));host.querySelectorAll('[data-mailbox]').forEach(b=>b.onclick=()=>{mailFolder=b.dataset.mailbox;emailOffset=0;emailUid=null;open('email')});host.querySelectorAll('[data-email-page]').forEach(b=>b.onclick=()=>{emailOffset=Math.max(0,emailOffset+Number(b.dataset.emailPage)*30);open('email')});host.querySelector('#iservEmailForm')?.addEventListener('submit',sendEmail);host.querySelectorAll('[data-attach-page]').forEach(b=>b.onclick=attachPage);host.querySelector('[data-compose]')?.addEventListener('click',()=>{host.querySelector('#iservEmailForm').hidden=false});host.querySelectorAll('[data-room]').forEach(b=>b.onclick=()=>open('messages',b.dataset.room));host.querySelector('#iservMessageForm')?.addEventListener('submit',sendMessage);host.querySelectorAll('[data-folder]').forEach(b=>b.onclick=()=>open(b.dataset.area||current,b.dataset.folder,b.dataset.name));host.querySelector('[data-folder-up]')?.addEventListener('click',()=>{const area=current,previous=folderTrail.pop();if(previous){folderId=previous.id;folderName=previous.name;open(area,folderId)}else open(area)});host.querySelector('[data-folder-root]')?.addEventListener('click',()=>open(current));host.querySelectorAll('[data-preview]').forEach(b=>b.onclick=()=>showPreview(b.dataset.preview,b.dataset.name));}
 async function sendEmail(ev){ev.preventDefault();const f=ev.currentTarget;try{await FederwerkApi.iservSendEmail({to:f.elements.to.value,subject:f.elements.subject.value,text:f.elements.text.value,attachment:activeAttachment()});pendingAttachment=null;emailOffset=0;cacheDrop('email');setStatus('E-Mail wurde versendet.');open('email')}catch(e){setStatus(e.message)}}
 async function sendMessage(ev){
   ev.preventDefault();
   const form=ev.currentTarget,input=form.elements.message,attachment=activeAttachment();
   const destination=roomId,text=input.value,epoch=matrixGeneration,view=viewRequest;
   if(!destination||form.dataset.sending)return;
   form.dataset.sending='1';
   try{
     const sentEncrypted=await sendMatrixMessage(destination,text,attachment);
     if(epoch!==matrixGeneration)return;
     if(!sentEncrypted)await FederwerkApi.iservSendMessage(destination,text,attachment);
     if(epoch!==matrixGeneration)return;
     cacheDrop('messages');
     if(view!==viewRequest||roomId!==destination)return;
     if(pendingAttachment===attachment)pendingAttachment=null;
     if(input.value===text){input.value='';open('messages',destination)}
   }catch(e){if(epoch===matrixGeneration)setStatus(e.message)}
   finally{delete form.dataset.sending}
 }
 async function displayPdf(host,data){
   const lib=await gnPdfJs();
   if(!host.isConnected)return;
   const bytes=Uint8Array.from(atob(data),c=>c.charCodeAt(0));
   const task=lib.getDocument({data:bytes,isEvalSupported:false,enableXfa:false});
   const observer=new MutationObserver(()=>{
     if(!host.isConnected){observer.disconnect();task.destroy().catch(()=>{})}
   });
   observer.observe(document.body,{childList:true,subtree:true});
   const pdf=await task.promise;
   if(!host.isConnected)return;
   host.innerHTML='<div class="iserv-pdf-page-controls"><button type="button" class="mini-button" aria-label="Vorherige Seite">←</button><span role="status"></span><button type="button" class="mini-button" aria-label="Nächste Seite">→</button></div><canvas style="display:block;max-width:100%;height:auto;margin:auto"></canvas>';
   const [prev,next]=host.querySelectorAll('button'),status=host.querySelector('span'),canvas=host.querySelector('canvas');
   let number=1;
   async function draw(n){
     prev.disabled=next.disabled=true;
     status.textContent='Lade Seite '+n+' …';
     try{
       const page=await pdf.getPage(n);
       if(!host.isConnected)return;
       const base=page.getViewport({scale:1});
       const viewport=page.getViewport({scale:Math.min(2,2200/Math.max(base.width,base.height))});
       canvas.width=Math.ceil(viewport.width);
       canvas.height=Math.ceil(viewport.height);
       await page.render({canvasContext:canvas.getContext('2d'),viewport,background:'#fff'}).promise;
       page.cleanup();
       number=n;
       status.textContent='Seite '+n+' von '+pdf.numPages;
     }catch(e){status.textContent='Seite konnte nicht geladen werden.'}
     prev.disabled=number===1;
     next.disabled=number===pdf.numPages;
   }
   prev.onclick=()=>draw(number-1);
   next.onclick=()=>draw(number+1);
   await draw(1);
 }
 async function showPreview(path,name,inlineHost,back){const requestId=++viewRequest;
   if (/\.excalidraw$/i.test(path) || /\.excalidraw$/i.test(name)) {
     try {
       const result = await FederwerkApi.iservPreview(path);
       if (requestId !== viewRequest || (inlineHost && !inlineHost.isConnected)) return;
       const bytes = Uint8Array.from(atob(result.data), c => c.charCodeAt(0));
       await createDrawing(new File([bytes], name || path.split('/').pop(), {type: result.mime}));
     } catch (error) { alert('IServ: ' + error.message); }
     finally { if (inlineHost?.isConnected) back(); }
     return;
   }
   const host=inlineHost||document.getElementById('iservContent'),sourceArea=current;try{const cached=await previewCacheRead(path);const r=cached||await FederwerkApi.iservPreview(path);if(requestId!==viewRequest)return;if(!cached)await previewCacheWrite(path,r);if(requestId!==viewRequest)return;const url='data:'+r.mime+';base64,'+r.data;let body;if(r.mime==='application/pdf')body='<div class="iserv-pdf-preview">Lade PDF …</div>';else if(r.mime.startsWith('image/'))body='<img class="iserv-image-preview" src="'+url+'">';else if(r.mime==='application/vnd.openxmlformats-officedocument.wordprocessingml.document'){const binary=atob(r.data),bytes=new Uint8Array(binary.length);for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);const html=await root.FederwerkOfficeWriter?.previewDocxBytes(bytes);body=html?'<article class="iserv-docx-preview">'+html+'</article>':'<p>Word-Vorschau ist nicht verfügbar.</p>'}else body='<pre>'+escape(base64Text(r.data))+'</pre>';if(requestId!==viewRequest)return;host.innerHTML='<div class="iserv-preview-head"><button class="mini-button" id="iservBackFiles">← Zurück zu Dateien</button><strong>'+escape(name)+'</strong></div>'+body;host.querySelector('#iservBackFiles').onclick=back||(()=>open(sourceArea,folderId));if(r.mime==='application/pdf'){
   const container=host.querySelector('.iserv-pdf-preview');
   try{await displayPdf(container,r.data)}catch{container.textContent='Die PDF-Vorschau konnte nicht geladen werden.'}
 }}catch(e){if(inlineHost){host.replaceChildren();const button=document.createElement('button');button.className='mini-button';button.textContent='Zurück zum Ordner';button.onclick=back;host.append(button)}if(requestId===viewRequest)host.insertAdjacentHTML('beforeend','<p>'+escape(e.message)+'</p>')}}
 async function previewLink(path,name){if(!documentActionsEnabled()){setStatus('Dokumentfunktionen sind in den Einstellungen deaktiviert.');return}await open('folders');await showPreview(path,name)}
 function pickerSources(host,select){
   const buttons=[];
   for(const [name,area,key] of roots){
     const b=document.createElement('button');
     b.type='button';b.className='mini-button';b.textContent=name;
     b.setAttribute('aria-pressed',String(key===(current==='wolke'?'Wolke':'Files')));
     b.onclick=()=>{
       for(const item of buttons)item.setAttribute('aria-pressed',String(item===b));
       select(area,key,name);
     };
     buttons.push(b);host.append(b);
   }
 }
 async function pickDocument(){if(!documentActionsEnabled()){setStatus('Dokumentfunktionen sind in den Einstellungen deaktiviert.');return}let sourceArea=current==='wolke'?'wolke':'folders';const d=document.createElement('dialog');d.className='iserv-picker';const box=document.createElement('section'),title=document.createElement('h2'),status=document.createElement('p'),list=document.createElement('div'),areaTabs=document.createElement('div'),closeBtn=document.createElement('button');title.textContent='IServ-Datei in Dokument einfügen';closeBtn.type='button';closeBtn.className='mini-button';closeBtn.textContent='Schließen';closeBtn.onclick=()=>d.close();areaTabs.className='settings-actions';let rootKey=sourceArea==='wolke'?'Wolke':'Files',version=0,parents=[],selected=null;
 pickerSources(areaTabs,(area,key)=>{sourceArea=area;rootKey=key;parents=[];load(null)});
 box.append(title,closeBtn,areaTabs,status,list);d.append(box);document.body.append(d);d.addEventListener('close',()=>d.remove(),{once:true});async function load(id){const token=++version;selected=id;status.textContent='Lade Dateien …';list.replaceChildren();try{const result=await FederwerkApi.iservList(sourceArea,id?{folder:id}:{folder:btoa(rootKey)});if(token!==version||!d.open)return;const rows=result.content?.data||[];status.textContent=rows.length?'Datei auswählen.':'Ordner ist leer.';if(parents.length){const up=document.createElement('button');up.className='mini-button';up.textContent='← Zurück';up.onclick=()=>load(parents.pop());list.append(up)}
 for(const entry of rows){const name=entry.name?.text||entry.name||'IServ-Datei',isFolder=entry.type?.id==='Folder',ext=(name.match(/\.([a-z0-9]+)$/i)||[])[1]?.toLowerCase(),supported=isFolder||['pdf','docx','txt','md','csv'].includes(ext),button=document.createElement('button');button.type='button';button.className='mini-button';button.disabled=!supported;button.title=supported?'':'Einfügen unterstützt PDF, DOCX, TXT und CSV';button.textContent=(isFolder?'📁 ':'📄 ')+name+(supported?'':' · nicht unterstützt');button.onclick=async()=>{if(isFolder){parents.push(selected);load(entry.id);return}try{status.textContent='Lade und bereite Dokumentinhalt vor …';const path=filePath(entry,name),result=await FederwerkApi.iservPreview(path);let html='';if(ext==='docx'){const binary=atob(result.data),bytes=new Uint8Array(binary.length);for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);const rendered=await root.FederwerkOfficeWriter?.previewDocxBytes(bytes);if(!rendered)throw new Error('DOCX konnte nicht gelesen werden.');const parsed=new DOMParser().parseFromString(rendered,'text/html');html=[...parsed.querySelectorAll('.fw-office-block')].map(node=>node.innerHTML).join('<br><br>')||escape(parsed.body.textContent||'')}else if(ext==='pdf'){const binary=atob(result.data),bytes=new Uint8Array(binary.length);for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);const lib=await gnPdfJs(),pdf=await lib.getDocument({data:bytes,isEvalSupported:false,enableXfa:false}).promise,pages=[];try{for(let pageNo=1;pageNo<=pdf.numPages;pageNo++){const page=await pdf.getPage(pageNo),content=await page.getTextContent();pages.push(content.items.map(item=>item.str||'').join(' ').trim())}}finally{pdf.destroy()}html=pages.filter(Boolean).map(escape).join('<br><br>')}else html=escape(base64Text(result.data)).replace(/\r?\n/g,'<br>');if(!html.trim())throw new Error('Das Dokument enthält keinen einfügbaren Text.');if(!documentActionsEnabled()){status.textContent='Dokumentfunktionen sind in den Einstellungen deaktiviert.';return}if(token!==version||!d.open)return;const ok=root.FederwerkOfficeWriter?.insertIservHtml(html);if(ok){d.close();setStatus('Inhalt aus „'+name+'“ in das Dokument eingefügt.')}else status.textContent='Öffne zuerst ein Textdokument und setze den Cursor in den Text.'}catch(e){status.textContent=e.message}};list.append(button);if(!isFolder){const link=document.createElement('button');link.type='button';link.className='mini-button';link.textContent='Link einfügen';link.onclick=()=>{if(!documentActionsEnabled()){status.textContent='Dokumentfunktionen sind in den Einstellungen deaktiviert.';return}const url='/api/iserv/content?path='+encodeURIComponent(filePath(entry,name)),inserted=root.FederwerkOfficeWriter?.insertIservLink(name,url);if(inserted){d.close();setStatus('IServ-Link zu „'+name+'“ in das Dokument eingefügt.')}else status.textContent='Öffne zuerst ein Textdokument und setze den Cursor in den Text.'};list.append(link)}}}catch(e){status.textContent=e.message}}d.showModal();load(null)}
 async function submitTask(ev){ev.preventDefault();if(!documentActionsEnabled()){setStatus('Dokumentfunktionen sind in den Einstellungen deaktiviert.');return}if(!pendingAttachment){setStatus('Bitte zuerst die aktuelle Dokumentseite anhängen.');return}const button=ev.currentTarget,comment=document.getElementById('iservTaskComment')?.value||'',attachment=activeAttachment();if(!attachment){setStatus('Dokumentfunktionen sind deaktiviert oder es ist keine Seite angehängt.');return}button.disabled=true;try{await FederwerkApi.iservSubmitTask(taskPath,attachment,comment);globalThis.posthog?.capture('iserv_task_submitted',{has_comment:!!comment});pendingAttachment=null;cacheDrop('tasks');setStatus('Dokumentseite an IServ-Aufgabe abgegeben.');open('tasks',taskPath)}catch(e){setStatus(e.message)}finally{button.disabled=false}}
 function setPendingAttachment(file){if(!documentActionsEnabled()){pendingAttachment=null;setStatus('Dokumentfunktionen sind in den Einstellungen deaktiviert.');return false}pendingAttachment=file;document.querySelectorAll('[data-attachment-status]').forEach(x=>x.textContent='Angehängt: '+file.filename);setStatus('Dokumentseite angehängt. Sie wird beim Senden mitgeschickt.');return true}
 async function attachPage(){if(!documentActionsEnabled()){setStatus('Dokumentfunktionen sind in den Einstellungen deaktiviert.');return}const d=document.createElement('dialog');d.className='iserv-picker';const box=document.createElement('section'),title=document.createElement('h2'),status=document.createElement('p'),currentBtn=document.createElement('button'),pdfBtn=document.createElement('button'),closeBtn=document.createElement('button');title.textContent='Dokumentseite anhängen';status.textContent='Wähle die aktuelle Federwerk-Seite oder eine Seite aus einer IServ-PDF-Datei.';for(const b of [currentBtn,pdfBtn,closeBtn]){b.type='button';b.className='mini-button'}currentBtn.textContent='Aktuelle Federwerk-Seite';pdfBtn.textContent='Seite aus IServ-PDF wählen';closeBtn.textContent='Schließen';currentBtn.onclick=async()=>{try{if(!root.federwerkPageImageBase64)throw new Error('Seitenexport ist nicht verfügbar.');setPendingAttachment(await root.federwerkPageImageBase64());d.close()}catch(e){status.textContent=e.message}};pdfBtn.onclick=()=>{d.close();pickPdfAttachment()};closeBtn.onclick=()=>d.close();box.append(title,status,currentBtn,pdfBtn,closeBtn);d.append(box);document.body.append(d);d.addEventListener('close',()=>d.remove(),{once:true});d.showModal()}
 async function pickPdfAttachment(){const d=document.createElement('dialog');d.className='iserv-picker iserv-pdf-picker';const box=document.createElement('section'),title=document.createElement('h2'),status=document.createElement('p'),nav=document.createElement('div'),list=document.createElement('div'),preview=document.createElement('div'),closeBtn=document.createElement('button');title.textContent='IServ-PDF-Seite auswählen';nav.className='iserv-pdf-folder-nav';closeBtn.type='button';closeBtn.className='mini-button';closeBtn.textContent='Schließen';closeBtn.onclick=()=>d.close();box.append(title,closeBtn,status,nav,list,preview);d.append(box);document.body.append(d);d.addEventListener('close',()=>{pdfDocument?.destroy();d.remove()},{once:true});d.showModal();let folderId=null,folderName=current==='wolke'?'Wolke':'Meine Dateien',trail=[],pdfDocument=null,selectedName='',sourceArea=current==='wolke'?'wolke':'folders';
  let rootKey=sourceArea==='wolke'?'Wolke':'Files',rootLabel=folderName,version=0;
  const tabs=document.createElement('div');tabs.className='settings-actions';box.insertBefore(tabs,status);
  pickerSources(tabs,(area,key,name)=>{sourceArea=area;rootKey=key;rootLabel=name;trail=[];loadFolder(null,name,false)});
  async function loadFolder(id,label,push){const token=++version;pdfDocument?.destroy();pdfDocument=null;if(push&&folderId!==null)trail.push({id:folderId,name:folderName});folderId=id;folderName=label||'Meine Dateien';nav.replaceChildren();const rootButton=document.createElement('button');rootButton.type='button';rootButton.className='mini-button';rootButton.textContent=rootLabel;rootButton.onclick=()=>{trail=[];loadFolder(null,rootLabel,false)};nav.append(rootButton);for(const item of trail){const sep=document.createElement('span');sep.textContent=' › '+item.name;nav.append(sep)}if(folderId!==null){const sep=document.createElement('span');sep.textContent=' › '+folderName;nav.append(sep);const back=document.createElement('button');back.type='button';back.className='mini-button';back.textContent='← Zurück';back.onclick=()=>{const parent=trail.pop();if(parent)loadFolder(parent.id,parent.name,false);else loadFolder(null,rootLabel,false)};nav.prepend(back)}status.textContent='Lade Dateien …';list.replaceChildren();preview.replaceChildren();try{const result=await FederwerkApi.iservList(sourceArea,folderId?{folder:folderId}:{folder:btoa(rootKey)}),rows=result.content?.data||[];if(token!==version||!d.open)return;status.textContent=rows.length?'Ordner öffnen oder eine PDF-Datei auswählen.':'Dieser Ordner ist leer.';for(const entry of rows){const name=entry.name?.text||entry.name||'IServ-Datei',button=document.createElement('button');button.type='button';button.className='mini-button';if(entry.type?.id==='Folder'){button.textContent='📁 '+name;button.onclick=()=>loadFolder(entry.id,name,true)}else if(/\.pdf$/i.test(name)){button.textContent='📄 '+name;button.onclick=()=>loadPdf(entry,name)}else continue;list.append(button)}}catch(e){if(token===version)status.textContent=e.message}}
  async function loadPdf(entry,name){const token=++version;try{status.textContent='Lade PDF-Vorschau …';preview.replaceChildren();const path=filePath(entry,name),cached=await previewCacheRead(path),data=cached||await FederwerkApi.iservPreview(path);if(token!==version||!d.open)return;if(!cached)await previewCacheWrite(path,data);if(token!==version||!d.open)return;if(data.mime!=='application/pdf')throw new Error('Die Datei ist keine PDF-Datei.');pdfDocument?.destroy();const lib=await gnPdfJs(),binary=atob(data.data),bytes=new Uint8Array(binary.length);for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);const loaded=await lib.getDocument({data:bytes,isEvalSupported:false,enableXfa:false}).promise;if(token!==version||!d.open){loaded.destroy();return}pdfDocument=loaded;selectedName=name;const controls=document.createElement('div'),pageLabel=document.createElement('label'),pageInput=document.createElement('input'),canvas=document.createElement('canvas'),attach=document.createElement('button');controls.className='iserv-pdf-page-controls';pageLabel.textContent='Seite ';pageInput.type='number';pageInput.min='1';pageInput.max=String(pdfDocument.numPages);pageInput.value='1';pageInput.setAttribute('aria-label','PDF-Seitennummer');attach.type='button';attach.className='mini-button';attach.textContent='Diese Seite anhängen';attach.disabled=true;pageLabel.append(pageInput);controls.append(pageLabel,document.createTextNode(' / '+pdfDocument.numPages+' '),attach);preview.className='iserv-pdf-page-preview';preview.replaceChildren(controls,canvas);async function renderPage(){pageInput.disabled=true;attach.disabled=true;status.textContent='Rendere Seite …';try{const page=await pdfDocument.getPage(Math.max(1,Math.min(pdfDocument.numPages,Number(pageInput.value)||1))),base=page.getViewport({scale:1}),scale=Math.min(1.5,1800/Math.max(base.width,base.height)),viewport=page.getViewport({scale});canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);await page.render({canvasContext:canvas.getContext('2d'),viewport,background:'#fff'}).promise;if(token!==version||!d.open)return;pageInput.value=String(page.pageNumber);attach.disabled=false;status.textContent='Seite '+page.pageNumber+' von '+pdfDocument.numPages+''}catch(e){if(token===version)status.textContent='PDF-Seite konnte nicht gerendert werden: '+e.message}finally{pageInput.disabled=false}}pageInput.oninput=()=>{attach.disabled=true};pageInput.onchange=renderPage;attach.onclick=()=>{const baseName=selectedName.replace(/\.pdf$/i,'').replace(/[^\w .()-]/g,'_'),filename=baseName+'_Seite_'+pageInput.value+'.jpg';try{if(!root.federwerkCanvasAttachment)throw new Error('Seitenkomprimierung ist nicht verfügbar.');setPendingAttachment(root.federwerkCanvasAttachment(canvas,filename));d.close()}catch(e){if(token===version)status.textContent=e.message}};await renderPage()}catch(e){if(token===version)status.textContent=e.message}}
  await loadFolder(null,sourceArea==='wolke'?'Wolke':'Meine Dateien',false)}
 function plainDecode(s){return Array.from(s).map(c=>'%'+c.charCodeAt(0).toString(16).padStart(2,'0')).join('')}
 function decodeMailRich(part){const value=typeof part==='string'?part:String(part?.content||'');if(!value)return '';const compact=value.replace(/\s/g,'').replace(/-/g,'+').replace(/_/g,'/'),typed=typeof part==='object'&&/html/i.test(String(part.contentType||'')),encoded=typed||/^[A-Za-z0-9+/]+={0,2}$/.test(compact);if(!encoded||compact.length%4===1)return value;try{return decodeURIComponent(plainDecode(atob(compact.padEnd(Math.ceil(compact.length/4)*4,'='))))}catch{return value}}
 function mailBody(raw){const content=raw?.content||{},plainRows=Array.isArray(content.plain)?content.plain:(content.plain?[content.plain]:[]),richRows=Array.isArray(content.rich)?content.rich:(content.rich?[content.rich]:[]),rich=richRows.map(decodeMailRich).filter(Boolean).join('<br>'),plain=plainRows.map(x=>typeof x==='string'?x:String(x?.content||'')).filter(Boolean).join('\n');return rich||plain}
 function emailAddress(value){const rows=Array.isArray(value)?value:[value];return rows.map(x=>{if(typeof x==='string')return x;if(!x||typeof x!=='object')return '';const addr=x.bare_address||[x.mailbox,x.host].filter(Boolean).join('@');return x.personal?x.personal+' <'+addr+'>':addr}).filter(Boolean).join(', ')}
 function escape(s){return String(s||'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
 function thumbnailRef(entry,path){
   const thumb=entry.thumbnail,ref=typeof thumb==='string'?thumb:thumb?.link||thumb?.url||thumb?.src||entry.thumbnailUrl||entry.thumbnail_url||'';
   if(ref.startsWith('thumbnail/'))return '/iserv/file/'+ref;
   if(ref.startsWith('/iserv/file/thumbnail/'))return ref;
   return /^(Files|Groups|Wolke)\/.+\.pdf$/i.test(path)?'pdf:'+path:'';
 }
 function thumbnailUrl(ref){
   return '/api/iserv/thumbnail?ref='+encodeURIComponent(ref)+'&scope='+thumbnailScope+ownerParam();
 }
 function filePath(entry,name){
   if(entry.id)try{
     const decoded=new TextDecoder().decode(Uint8Array.from(atob(entry.id),c=>c.charCodeAt(0)));
     if(/^(Files|Groups|Wolke)\//.test(decoded)&&decoded.endsWith('/'+name))return decoded;
   }catch{}
 let parent=String(entry.path?.text||entry.path||'').replace(/\\/g,'/').replace(/\/$/,'');const marker='/iserv/file/-/';if(parent.includes(marker))parent=parent.slice(parent.indexOf(marker)+marker.length);parent=parent.replace(/^\/+|\/+$/g,'');if(parent===name||parent.endsWith('/'+name))return parent;return (parent?parent+'/':'')+name}
 function base64Text(encoded){const binary=atob(encoded),bytes=new Uint8Array(binary.length);for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);return new TextDecoder().decode(bytes)}
 function mailboxRows(raw){const mailboxes=raw?.mailboxes||[];if(Array.isArray(mailboxes))return mailboxes.map((x,i)=>({path:x.absolutePath||x.path||x.name||String(i),name:x.name||x.absolutePath||x.path||String(i),unread:x.unreadCount??x.unread_count??0}));if(mailboxes&&typeof mailboxes==='object'){const rows=[];for(const [key,value]of Object.entries(mailboxes)){for(const x of Array.isArray(value)?value:[value])if(x&&typeof x==='object'){const path=x.absolutePath||x.path||x.name||key;rows.push({path,name:x.name||path,unread:x.unreadCount??x.unread_count??0})}}return rows}return [{path:'INBOX',name:'Posteingang',unread:0}]}
 function matrixMessageHtml(event){const encrypted=event.type==='m.room.encrypted',content=event.content||{},body=encrypted?'Verschlüsselte Nachricht':String(content.body||''),mxc=content.msgtype==='m.image'&&typeof content.url==='string'&&content.url.startsWith('mxc://')?content.url:'',encryptedFile=content.msgtype==='m.image'&&content.file&&typeof content.file.url==='string'&&content.file.url.startsWith('mxc://')?content.file:null,image=encryptedFile?'<img class="iserv-chat-image" data-encrypted-media="'+escape(encryptedFile.url)+'" data-encrypted-file="'+escape(JSON.stringify(encryptedFile))+'" data-encrypted-mime="'+escape(content.info?.mimetype||'application/octet-stream')+'" alt="'+escape(body)+'" loading="lazy">':mxc?'<img class="iserv-chat-image" src="/api/iserv/messages/media?mxc='+encodeURIComponent(mxc)+ownerParam()+'" alt="'+escape(body)+'" loading="lazy">':'';return '<article class="iserv-chat-message"><strong>'+escape(event.sender||'')+'</strong><p>'+escape(body)+'</p>'+image+'</article>'}
 function render(d){const raw=d&&d.content||'';if(current==='messages'&&raw&&typeof raw==='object'){if(!roomId&&raw.rooms?.join){const rows=Object.entries(raw.rooms.join).map(([id,r])=>{const stateEvents=r.state?.events||[],named=stateEvents.find(e=>e.type==='m.room.name')?.content?.name,other=stateEvents.find(e=>e.type==='m.room.member'&&e.state_key!==raw.currentUserId&&e.content?.membership==='join'),name=named||other?.content?.displayname||other?.state_key||id,lastEvent=(r.timeline?.events||[]).filter(e=>e.type==='m.room.message'||e.type==='m.room.encrypted').slice(-1)[0],last=lastEvent?.type==='m.room.encrypted'?'Verschlüsselte Nachricht':lastEvent?.content?.body||'';return {id,name,last}});return '<div class="iserv-list">'+(rows.length?rows.map(r=>'<article class="iserv-item iserv-room"><div><strong>'+escape(r.name)+'</strong><p>'+escape(r.last)+'</p></div><button class="mini-button" data-room="'+escape(r.id)+'">Öffnen</button></article>').join(''):'<p>Keine Messenger-Räume vorhanden.</p>')+'</div>'}const rows=raw.chunk||raw.messages||[],encryptedRoom=raw.roomEncryption==='encrypted',canSend=encryptedRoom||raw.roomEncryption==='unencrypted',warning=encryptedRoom?'<p class="iserv-encryption-notice">Ende-zu-Ende-verschlüsselt · Nachrichten werden auf diesem Gerät verschlüsselt.</p>':canSend?'':'<p class="iserv-encryption-notice">Die Raumverschlüsselung konnte nicht geprüft werden. Nachrichten werden hier nicht gesendet. '+(serverBase?'<a href="'+escape(serverBase+'/iserv/messenger/')+'" target="_blank" rel="noopener">Im IServ-Messenger öffnen</a>':'')+'</p>',composer=canSend?'<form id="iservMessageForm" class="iserv-compose"><button type="button" class="mini-button" data-attach-page data-document-action title="Dokumentseite anhängen">Seite +</button><span data-attachment-status></span><input name="message" maxlength="10000" placeholder="Nachricht schreiben …"><button class="mini-button">Senden</button></form>':'';return '<button class="mini-button" data-room="">← Räume</button><div class="iserv-chat">'+rows.filter(e=>e.type==='m.room.message'||e.type==='m.room.encrypted').reverse().map(e=>matrixMessageHtml(e)).join('')+'</div>'+warning+composer}if(current==='tasks'&&typeof raw==='string')return renderTasks(raw);if(current==='email'){if(emailUid&&raw&&typeof raw==='object'){const env=raw.envelope||raw;const body=mailBody(raw);const safe=body&&window.GrimoireSanitize?GrimoireSanitize.sanitizeHtml(body):escape(body),attachments=Array.isArray(raw.attachments)?raw.attachments:[];const attachmentHtml=attachments.length?'<section class="iserv-mail-attachments"><h3>Anhänge</h3>'+attachments.map(a=>{const meta=a.data&&typeof a.data==='object'?a.data:a,part=meta.partId||meta.part||a.partId||a.part||a.id,filename=meta.filename||meta.name||a.filename||a.name||'IServ-Anhang',size=Number(meta.size||a.size);if(!part)return '';const href='/api/iserv/email/attachment?mailbox='+encodeURIComponent(mailFolder)+'&uid='+encodeURIComponent(emailUid)+'&part='+encodeURIComponent(part);return '<a class="mini-button" href="'+href+'">'+escape(filename)+(size?' · '+Math.ceil(size/1024)+' KB':'')+'</a>'}).join('')+'</section>':'';return '<button class="mini-button" data-email="">← Postfach</button><article class="iserv-mail-detail"><h2>'+escape(env.subject||'E-Mail')+'</h2><p><b>Von:</b> '+escape(emailAddress(env.from))+'</p><p><b>Datum:</b> '+escape(env.date||'')+'</p><div>'+safe+'</div>'+attachmentHtml+'</article>'}if(raw&&typeof raw==='object'){const rows=raw.messages||raw.data||raw.items||raw;const list=Array.isArray(rows)?rows:[];const folders=mailboxRows(raw),total=Number(raw.total??raw.meta?.total??0);return '<div class="iserv-mail-folders">'+(folders.length?folders.map(f=>'<button type="button" class="mini-button'+(f.path===mailFolder?' iserv-mail-folder-active':'')+'" data-mailbox="'+escape(f.path)+'">'+escape(f.name)+(Number(f.unread)?' ('+Number(f.unread)+')':'')+'</button>').join(''):'')+'</div><div class="iserv-mail-toolbar"><button class="mini-button" data-compose="1">Neue E-Mail</button><span>Nachrichten '+(list.length?emailOffset+1:0)+'–'+(emailOffset+list.length)+(total?' von '+total:'')+'</span><button type="button" class="mini-button" data-email-page="-1"'+(emailOffset?'':' disabled')+'>← Neuere</button><button type="button" class="mini-button" data-email-page="1"'+(list.length>=30&&(!total||emailOffset+list.length<total)?'':' disabled')+'>Ältere →</button></div><div class="iserv-list">'+(list.length?list.map(m=>'<article class="iserv-item iserv-mail-row"><button data-email="'+escape(m.id?.uid??m.uid??'')+'"><strong>'+escape(m.subject||'(Ohne Betreff)')+'</strong><span>'+escape(emailAddress(m.from))+'</span><small>'+escape(m.date||'')+'</small></button></article>').join(''):'<p>Keine E-Mails in diesem Postfach.</p>')+'</div><form id="iservEmailForm" class="iserv-mail-compose" hidden><label>An</label><input name="to" type="email" multiple required placeholder="name@schule.de, weitere@schule.de"><label>Betreff</label><input name="subject" required maxlength="500"><label>Nachricht</label><textarea name="text" rows="8" maxlength="100000"></textarea><button type="button" class="mini-button" data-attach-page data-document-action>Dokumentseite anhängen</button><span data-attachment-status></span><button class="mini-button">Senden</button></form>'}}if((current==='folders'||current==='wolke')&&raw&&typeof raw==='object'){const rows=raw.data||[];return folderToolbar()+'<div class="iserv-file-list">'+(rows.length?rows.map(x=>{const name=x.name?.text||x.name||'Datei',isFolder=x.type?.id==='Folder',excalidraw=/\.excalidraw$/i.test(name),path=filePath(x,name),thumb=thumbnailRef(x,path);return '<article class="iserv-file-item">'+(!isFolder&&thumb?'<img class="iserv-file-thumbnail" data-thumb-ref="'+escape(thumb)+'" alt="" loading="lazy">':'<span class="iserv-file-icon">'+(isFolder?'📁':'📄')+'</span>')+'<div class="iserv-file-copy"><strong>'+escape(name)+'</strong><small>'+escape(x.date?.display||x.size||'')+'</small></div>'+(isFolder?'<button class="mini-button" data-folder="'+escape(x.id||'')+'" data-area="'+current+'" data-name="'+escape(name)+'">Öffnen</button>':'<button class="mini-button" data-preview="'+escape(path)+'" data-name="'+escape(name)+'">'+(excalidraw?'In Excalidraw öffnen':'Vorschau')+'</button>')+'</article>'}).join(''):'<p>Dieser Ordner ist leer.</p>')+'</div>'}if(current==='calendar')return calendarGrid(raw);if(raw&&typeof raw==='object'){const rows=Array.isArray(raw)?raw:(raw.events||raw.messages||raw.items||[]);if(Array.isArray(rows))return '<div class="iserv-list">'+(rows.length?rows.map((x)=>'<article class="iserv-item"><strong>'+escape(x.subject||x.title||x.name?.text||x.name||x.summary||x.senderName||'IServ-Eintrag')+'</strong><div>'+escape(x.from?.name||x.sender||x.start||x.date?.display||x.path||'')+'</div><p>'+escape(x.body||x.preview||x.description||x.lastMessage?.body||'')+'</p></article>').join(''):'<p>Keine Einträge vorhanden.</p>')+'</div>';return '<pre>'+escape(JSON.stringify(raw,null,2))+'</pre>'}const clean=window.GrimoireSanitize?GrimoireSanitize.sanitizeHtml(raw):escape(raw);return '<article class="iserv-page">'+clean+'</article>'}
 function renderTasks(raw){
   const doc=new DOMParser().parseFromString(raw,'text/html');
   const archive='/iserv/exercise/past/exercise';
   const archived=taskPath?.startsWith(archive);
   const button=(path,label)=>'<button type="button" class="mini-button" data-task="'+escape(path)+'">'+label+'</button>';
   if(taskPath&&taskPath!==archive){
     const content=doc.querySelector('#content,.page-content,main')||doc.body;
     const acceptsFile=!archived&&!!content.querySelector('form input[type="file"]');
     content.querySelectorAll('script,style,nav,form,button,iframe').forEach(el=>el.remove());
     const title=content.querySelector('h1,h2,.panel-heading')?.textContent.trim()||'Aufgabe';
     const sections=[...content.querySelectorAll('.panel-body')];
     const body=(sections.length?sections:[content]).map(el=>'<p style="white-space:pre-wrap">'+escape(el.textContent.trim())+'</p>').join('');
     const form=acceptsFile?'<div data-document-action><label for="iservTaskComment">Kommentar zur Abgabe</label><textarea id="iservTaskComment" rows="3" maxlength="10000"></textarea><button type="button" class="mini-button" data-attach-page data-document-action>Dokumentseite anhängen</button><span data-attachment-status></span><button type="button" class="mini-button" data-submit-task data-document-action>Seite an Aufgabe abgeben</button></div>':'';
     return button(archived?archive:'',archived?'← Archiv':'← Aufgaben')+'<article class="iserv-task-detail"><h2>'+escape(title)+'</h2>'+body+form+'</article>';
   }
   const rows=new Map();
   for(const link of doc.querySelectorAll('a[href]')){
     let url;
     try{url=new URL(link.getAttribute('href'),serverBase)}catch{continue}
     if(url.origin!==serverBase||!/^\/iserv\/exercise\/(?:past\/exercise\/)?(?:show|enter)\/[\w-]+$/.test(url.pathname))continue;
     const name=link.textContent.trim();
     if(!name||rows.has(url.pathname))continue;
     const detail=[...(link.closest('tr')?.querySelectorAll('td')||[])].map(td=>td.textContent.trim()).filter(t=>t&&t!==name).join(' · ');
     rows.set(url.pathname,'<article class="iserv-item"><strong>'+escape(name)+'</strong><p>'+escape(detail)+'</p>'+button(url.pathname,'Öffnen')+'</article>');
   }
   const toggle=archived?button('','← Aktuelle Aufgaben'):button(archive,'Vergangene Aufgaben');
   return toggle+'<div class="iserv-list">'+([...rows.values()].join('')||(archived?'<p>Keine vergangenen Aufgaben.</p>':'<p>Keine aktuellen Aufgaben.</p>'))+'</div>';
 }
 function close(){viewRequest++;document.getElementById('iservOverlay')?.classList.remove('active')}
 document.addEventListener('DOMContentLoaded',()=>{syncDocumentActionControls();refreshConfig();setInterval(syncWorkspace,61000);document.addEventListener('visibilitychange',syncWorkspace);const alerts=document.getElementById('iservAlerts');if(alerts)alerts.checked=(globalThis.FederwerkScope?.storage || localStorage).getItem('iservAlerts')!=='0';const c=document.getElementById('iservDocumentActions');if(c)c.checked=documentActionsEnabled()});
 root.FederwerkIserv={workspace,renderWorkspace,visit,get linked(){return !!syncAccount},get activities(){return activityRows},connect,disconnect,open,close,setDocumentActions,documentActionsEnabled,refreshConfig,pickDocument,previewLink,calendarEvents,calendarGrid,decodeMailRich,mailBody,matrixMessageHtml};
})(typeof window!=='undefined'?window:globalThis);
