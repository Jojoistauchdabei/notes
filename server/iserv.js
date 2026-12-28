'use strict';
/* IServ gateway: credentials stay server-side; short per-user cache. */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const dns = require('node:dns').promises;
const STORE = path.join(process.env.FW_DATA_DIR || '/srv/federwerk/data', 'iserv');
const TTL = Number(process.env.FW_ISERV_CACHE_MS || 60_000);
const cache = new Map();
const sessions = new Map();
const cacheEpochs = new Map();
const CACHE_BUDGET = 64 * 1024 * 1024;
function cacheSize(value, seen=new Set()) { if(Buffer.isBuffer(value))return value.length; if(typeof value==='string')return Buffer.byteLength(value); if(!value||typeof value!=='object'||seen.has(value))return 16; seen.add(value); let size=Array.isArray(value)?0:32; for(const [k,v] of Object.entries(value))size+=Buffer.byteLength(k)+cacheSize(v,seen); return size; }
function cacheEpoch(user){return cacheEpochs.get(String(user))||0}
function cachePut(cacheKey, data, epoch) { if(epoch!==undefined){const owner=cacheKey.slice(0,cacheKey.indexOf('|'));if(cacheEpoch(owner)!==epoch)return}const size=cacheSize(data); if(size>CACHE_BUDGET)return; cache.set(cacheKey,{at:Date.now(),data,size}); let total=0; for(const item of cache.values())total+=item.size||0; while(total>CACHE_BUDGET||cache.size>500){const oldest=cache.keys().next().value,item=cache.get(oldest);total-=item?.size||0;cache.delete(oldest);} }
function invalidateCache(user,areas){const owner=String(user),prefix=owner+'|',allowed=areas&&new Set(areas);cacheEpochs.set(owner,cacheEpoch(owner)+1);for(const cacheKey of cache.keys()){if(!cacheKey.startsWith(prefix))continue;const area=cacheKey.slice(prefix.length).split('|',1)[0];if(!allowed||allowed.has(area))cache.delete(cacheKey)}}
async function responseBytes(response,limit,message){const declared=Number(response.headers.get('content-length')||0);if(Number.isFinite(declared)&&declared>limit){try{await response.body?.cancel()}catch{}throw error(413,message)}const reader=response.body?.getReader?.();if(!reader){const bytes=Buffer.from(await response.arrayBuffer());if(bytes.length>limit)throw error(413,message);return bytes}const chunks=[];let size=0;for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>limit){await reader.cancel().catch(()=>{});throw error(413,message)}chunks.push(Buffer.from(value))}return Buffer.concat(chunks,size)}
let keyMemo;
function error(status, message) { const e = new Error(message); e.status = status; return e; }
// Transportfehler als Antwort ohne Status: der Aufrufer behaelt seine eigene
// Meldung, die Ursache (ECONNREFUSED, Zeitlimit, Zertifikat) bleibt erhalten.
function fetchFailure(failure) {
  const code = failure?.cause?.code || (failure?.name === 'TimeoutError' ? 'TIMEOUT' : failure?.code);
  return { ok: false, status: 0, code };
}
// Erwarteter Ausfall des Schulservers: index.js protokolliert ihn einzeilig.
// Ohne bekannte Ursache bleibt der Fehler unmarkiert und behaelt den Stack.
function outage(message, response) {
  const upstream = response.status ? 'HTTP ' + response.status : response.code;
  return Object.assign(error(502, message), upstream ? { expected: true, upstream } : {});
}
function handleFetchFailure(failure) {
  const response = fetchFailure(failure);
  if (['ENOTFOUND', 'ENODATA', 'EAI_AGAIN'].includes(response.code)) {
    throw outage('Die IServ-Adresse konnte nicht aufgelöst werden (DNS). Bitte prüfe die Serveradresse in den Einstellungen oder versuche es später erneut.', response);
  }
  return response;
}
function key() {
  if (keyMemo) return keyMemo;
  const secret = process.env.FW_SESSION_SECRET;
  if (!secret) throw error(503, 'IServ benötigt FW_SESSION_SECRET.');
  keyMemo = crypto.scryptSync(secret, 'federwerk-iserv-v1', 32); return keyMemo;
}
function file(user) { return path.join(STORE, crypto.createHash('sha256').update(String(user)).digest('hex') + '.json'); }
function seal(obj) { const iv=crypto.randomBytes(12), c=crypto.createCipheriv('aes-256-gcm',key(),iv); const body=Buffer.concat([c.update(JSON.stringify(obj)),c.final()]); return {iv:iv.toString('base64'),tag:c.getAuthTag().toString('base64'),body:body.toString('base64')}; }
function unseal(v) { const d=crypto.createDecipheriv('aes-256-gcm',key(),Buffer.from(v.iv,'base64')); d.setAuthTag(Buffer.from(v.tag,'base64')); return JSON.parse(Buffer.concat([d.update(Buffer.from(v.body,'base64')),d.final()]).toString()); }
function read(user) { try { return unseal(JSON.parse(fs.readFileSync(file(user),'utf8'))); } catch { return null; } }
function write(user, value) { fs.mkdirSync(STORE,{recursive:true,mode:0o700}); const tmp=file(user)+'.tmp'; fs.writeFileSync(tmp,JSON.stringify(seal(value)),{mode:0o600}); fs.renameSync(tmp,file(user)); }
function cleanBase(input) { let u; try { u=new URL(String(input||'')); } catch { throw error(400,'IServ-Adresse ist ungültig.'); } if((u.protocol!=='https:'&&!(process.env.FW_ISERV_ALLOW_LOCAL==='1'&&u.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(u.hostname)))||u.username||u.password||u.search||u.hash) throw error(400,'Bitte eine HTTPS-IServ-Adresse ohne Zugangsdaten angeben.'); return u.origin; }
async function validateHost(base) { const h=new URL(base).hostname; if(process.env.FW_ISERV_ALLOW_LOCAL==='1'&&['127.0.0.1','localhost','::1'].includes(h))return; const records=await dns.lookup(h,{all:true}).catch(()=>[]); if(!records.length) throw error(400,'IServ-Server konnte nicht gefunden werden.'); for(const r of records){const a=r.address.toLowerCase(); if(a==='::1'||a==='::'||a.startsWith('127.')||a.startsWith('10.')||a.startsWith('192.168.')||/^172\.(1[6-9]|2\d|3[01])\./.test(a)||a.startsWith('169.254.')||a.startsWith('fc')||a.startsWith('fd')||a.startsWith('fe80:')) throw error(400,'Private IServ-Adressen sind nicht zugelassen.');} }
function config(user) { const c=read(user); return c?{connected:true,messengerConnected:!!c.matrixToken,server:c.server,username:c.username,emailAddress:c.mailAccount||'',smtpHost:c.smtpHost||'',smtpPort:c.smtpPort||465}:{connected:false,messengerConnected:false}; }
async function checkAddress(settings) {
  if (!settings.connected) return settings;
  try {
    await validateHost(settings.server);
    return {...settings, addressAvailable: true};
  } catch {
    return {...settings, addressAvailable: false};
  }
}
function matrixSession(user) { const c=read(user); if(!c||!c.matrixToken||!c.matrixUserId)throw error(409,'IServ-Messenger ist nicht verbunden.'); return {baseUrl:c.server,userId:c.matrixUserId,accessToken:c.matrixToken}; }
// IServ login names may differ from both mailbox addresses and DAV principals.
const identities=new Map();
async function moduleIdentity(c,kind,lookup){
 const key=crypto.createHash('sha256').update(JSON.stringify([kind,c.server,c.username,c.cookie])).digest('hex');
 const old=identities.get(key);
 if(old&&old.until>Date.now())return old.value;
 const value=lookup().catch(()=>null);
 identities.set(key,{value,until:Date.now()+600000});
 if(identities.size>500)identities.delete(identities.keys().next().value);
 return value;
}
async function resolveMail(c){
 const address=await moduleIdentity(c,'mail',async()=>{
   const r=await fetch(c.server+'/iserv/mail',{headers:{cookie:c.cookie,accept:'text/html'},redirect:'manual',signal:AbortSignal.timeout(8000)});
   if(!r.ok)return null;
   const html=(await responseBytes(r,2000000,'Mail-Konfiguration zu groß.')).toString();
   const data=/<script\b[^>]*\bid=["']php-data["'][^>]*>([\s\S]*?)<\/script>/i.exec(html);
   if(!data)return null;
   const addresses=Object.keys(JSON.parse(data[1]).accounts?.valid||{}).filter(x=>/^[^\s@,;/:]+@[^\s@,;/:]+$/.test(x));
   return addresses.find(x=>x.toLowerCase()===mailAccount(c).toLowerCase())||addresses[0];
 });
 if(address)c.mailAccount=address;
}
async function resolveCloud(c,origin){
 const uid=await moduleIdentity(c,'dav',async()=>{
   const r=await fetch(origin+'/remote.php/dav/',{method:'PROPFIND',headers:{authorization:cloudAuth(c),depth:'0','content-type':'application/xml'},body:'<d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>',redirect:'manual',signal:AbortSignal.timeout(8000)});
   if(r.status!==207)return null;
   const xml=(await responseBytes(r,200000,'DAV-Antwort zu groß.')).toString();
   const part=/\/principals\/users\/([^/<>]+)/.exec(xml)?.[1];
   if(!part)return null;
   const id=decodeURIComponent(xmlText(part));
   return id!=='.'&&id!=='..'&&!/[\\/\0]/.test(id)?id:null;
 });
 c.davId=uid||c.username;
}
function mailAccount(c){return c.mailAccount||((String(c.username||'').includes('@'))?c.username:String(c.username||'')+'@'+new URL(c.server).hostname)}
function setCookies(headers, jar) { const list=headers.getSetCookie?headers.getSetCookie():[headers.get('set-cookie')].filter(Boolean);for(const line of list){const pair=line.split(';',1)[0],i=pair.indexOf('=');if(i>0)jar.set(pair.slice(0,i),pair.slice(i+1));} }
function cookieHeader(jar){return [...jar].map(([k,v])=>k+'='+v).join('; ')}
function redirectFromHtml(html,base){const tag=/<meta\b[^>]*http-equiv\s*=\s*["']?refresh["']?[^>]*>/i.exec(html)?.[0];const val=tag&&/content\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];const target=val&&/url\s*=\s*(.+)$/i.exec(val)?.[1];return target?new URL(target.replace(/^['"]|['"]$/g,'').replace(/&amp;/gi,'&'),base).href:null}
function formFields(html){const fields=new URLSearchParams();for(const tag of html.match(/<input\b[^>]*>/gi)||[]){const name=/\bname\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];const value=/\bvalue\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1]||'';if(name)fields.set(name,value);}return fields}
async function connect(user,input) {
 const server=cleanBase(input.server),account=String(input.username||'').trim(),
 username=account.toLowerCase().endsWith('@'+new URL(server).hostname)?account.slice(0,account.lastIndexOf('@')):account,password=String(input.password||''),twoFactorCode=String(input.twoFactorCode||'').replace(/\s/g,''),emailAddress=String(input.emailAddress||'').trim()||(username.includes('@')?username:username+'@'+new URL(server).hostname),smtpPort=Number(input.smtpPort||465);if(!username||username.length>200||!password||password.length>1000)throw error(400,'Benutzername und Passwort fehlen oder sind ungültig.');if(!/^[^\s@,;]+@(?:[^\s@,;]+\.[^\s@,;]+|localhost|(?:\d+\.){3}\d+)$/.test(emailAddress)||emailAddress.length>320)throw error(400,'Bitte die vollständige IServ-E-Mail-Adresse prüfen.');if(smtpPort!==465&&smtpPort!==587)throw error(400,'SMTP-Port muss 465 (SSL) oder 587 (STARTTLS) sein.');if(twoFactorCode&&!/^\d{6}$/.test(twoFactorCode))throw error(400,'Der Zwei-Faktor-Code muss aus sechs Ziffern bestehen.');await validateHost(server);const emailDomain=emailAddress.split('@').pop().toLowerCase(),serverHost=new URL(server).hostname.toLowerCase(),smtpHost=String(input.smtpHost||'').trim().toLowerCase()||((/^\d+(?:\.\d+){3}$/.test(emailDomain)||emailDomain==='localhost')?serverHost:'smtp.'+emailDomain);let smtpUrl;try{smtpUrl=new URL('https://'+smtpHost);if(smtpUrl.hostname!==smtpHost||smtpUrl.pathname!=='/'||smtpUrl.username||smtpUrl.password)throw new Error()}catch{throw error(400,'SMTP-Server muss ein Hostname ohne Port sein.')}
 const jar=new Map();const get=async(url,init={})=>{const target=new URL(url);if(target.origin!==server)throw error(502,'IServ-Weiterleitung auf fremden Server abgelehnt.');const headers={accept:'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',...(jar.size?{cookie:cookieHeader(jar)}:{}),...(init.headers||{})};const res=await fetch(url,{...init,headers,redirect:'manual',signal:AbortSignal.timeout(12000)});setCookies(res.headers,jar);return res;};
 async function follow(initial){let res=initial,html='';for(let i=0;i<12;i++){if(res.status>=300&&res.status<400&&res.headers.get('location')){res=await get(new URL(res.headers.get('location'),res.url).href);continue}html=await res.text();const next=redirectFromHtml(html,res.url);if(next){res=await get(next);continue}return {res,html}}return {res,html}}
 let {res,html}=await follow(await get(server+'/iserv/'));let loginUrl=res.url||server+'/iserv/';let loginForm=/name=["']_username["']|name=["']_password["']/i.test(html);if(!loginForm){({res,html}=await follow(await get(server+'/iserv/auth/login')));loginUrl=res.url||server+'/iserv/auth/login'}
 const fields=formFields(html);fields.set('_username',username);fields.set('_password',password);const formAction=/<form\b[^>]*action\s*=\s*["']([^"']+)["']/i.exec(html)?.[1];if(formAction)loginUrl=new URL(formAction,loginUrl).href;
 ({res,html}=await follow(await get(loginUrl,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:fields})));
 const twoFactorPage=()=>new URL(res.url||server+'/iserv/').pathname==='/iserv/auth/twofactor/confirm'||/name=["'](?:two_factor_login_form\[|_two_factor_token)/.test(html);
 if(twoFactorPage()){if(!twoFactorCode)throw error(401,'IServ verlangt einen 6-stelligen Zwei-Faktor-Code.');const otp=formFields(html);if(/name=["']_two_factor_token["']/i.test(html))otp.set('_two_factor_token',twoFactorCode);else{otp.set('otp',twoFactorCode);for(let i=0;i<6;i++)otp.set('two_factor_login_form[two_factor_code_digit_'+(i+1)+']',twoFactorCode[i])}const otpAction=/<form\b[^>]*action\s*=\s*["']([^"']+)["']/i.exec(html)?.[1],otpUrl=otpAction?new URL(otpAction,res.url).href:res.url;({res,html}=await follow(await get(otpUrl,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:otp})))}
 if(/Anmeldung fehlgeschlagen|Account existiert nicht|two_factor_login_form\[|name=["']_two_factor_token["']/i.test(html)||(/name=["']_username["']/i.test(html)&&/name=["']_password["']/i.test(html))||new URL(res.url||server+'/iserv/').pathname==='/iserv/auth/twofactor/confirm')throw error(401,twoFactorCode?'IServ-Anmeldung oder Zwei-Faktor-Code wurde abgelehnt.':'IServ-Anmeldung fehlgeschlagen.');if(!jar.size)throw error(401,'IServ hat keine Sitzung geliefert.');
 const sessionProbe=await get(server+'/iserv/file/api/list/Files',{headers:{'X-ISERV-CSRF-PROTECTION':'yes pls',accept:'application/json'}}).catch(fetchFailure);if(!sessionProbe.status)throw outage('IServ antwortet nach der Anmeldung nicht auf die Dateianfrage.',sessionProbe);
 if(sessionProbe.status===403)throw error(403,'IServ verweigert den Zugriff auf Dateien. Bitte die Modulrechte prüfen.');
 if(sessionProbe.status===401||sessionProbe.status===302||sessionProbe.status===303)throw error(401,'IServ hat nach dem Login keine gültige Sitzung für Dateien bestätigt. Bitte erneut verbinden.');
 if(!sessionProbe.ok)throw outage('IServ-Dateiprüfung fehlgeschlagen (HTTP '+sessionProbe.status+').',sessionProbe);
 const listing=await sessionProbe.json().catch(()=>null);
 if(!Array.isArray(listing?.data))throw error(502,'IServ hat nach der Anmeldung keine gültige Dateiliste geliefert.');
 let matrix={};try{const modulePage=await get(server+'/iserv/messenger/');if(modulePage.ok){const mr=await get(server+'/iserv/messenger/authenticate',{method:'POST',headers:{accept:'application/json',origin:server}});if(mr.ok)matrix=await mr.json().catch(()=>({}));}}catch{}
 documents.clear(user);write(user,{server,username,password,mailAccount:emailAddress,smtpHost,smtpPort,cookie:cookieHeader(jar),matrixToken:matrix.access_token,matrixUserId:matrix.user_id,updated:Date.now()});sessions.delete(user);invalidateCache(user);return config(user);
}
const documents=require('./iserv-cache')({
 file,home:require('./user-store').home,download:fileContent,
 list:(user,c,folder)=>requestFiles(user,c,{folder:Buffer.from(folder).toString('base64')},folder.split('/')[0]==='Wolke'?'wolke':'folders')
});
function warmDocuments(user){const c=read(user);if(c)documents.schedule(user,c)}
function disconnect(user) { documents.clear(user); try{fs.unlinkSync(file(user));}catch{} sessions.delete(user);invalidateCache(user);return {connected:false}; }

function decodeFolderPath(value){const raw=String(value||'');if(!raw)return 'Files';let decoded='';try{decoded=Buffer.from(raw,'base64').toString('utf8')}catch{};const candidate=/^(?:Files|Groups|Wolke)(?:\/.*)?$/.test(decoded)?decoded:raw;if(candidate.includes('\0')||candidate.split('/').some(s=>s==='..')||candidate.startsWith('/'))throw error(400,'Ungültiger IServ-Ordnerpfad.');return candidate}
function cloudOrigin(c){const u=new URL(c.server);if(process.env.FW_ISERV_ALLOW_LOCAL==='1'&&['127.0.0.1','localhost','[::1]'].includes(u.hostname))return c.server;let host=u.hostname.replace(/^(?:www|iserv)\./i,'');if(!host.startsWith('cloudfiles.'))host='cloudfiles.'+host;return 'https://'+host}
function xmlText(value){return String(value||'').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&apos;/g,"'").replace(/&amp;/g,'&').trim()}
function cloudRelativePath(value){const parts=String(value||'').split('/');if(parts[0]!=='Wolke'||parts.some(x=>x==='..'||x==='.'||x.includes('\\')||x.includes('\0')))throw error(400,'Ungültiger Wolke-Pfad.');return parts.slice(1).filter(Boolean)}
function cloudDavUrl(c,segments=[]){const user=encodeURIComponent(c.davId||c.username),path=segments.map(encodeURIComponent).join('/');return cloudOrigin(c)+'/remote.php/dav/files/'+user+'/'+path}
function cloudAuth(c){return 'Basic '+Buffer.from(c.username+':'+c.password).toString('base64')}
async function requestCloudFiles(user,c,query){if(!c.password)throw error(409,'IServ-Wolke benötigt eine erneute Anmeldung.');const folder=decodeFolderPath(query.folder||Buffer.from('Wolke').toString('base64'));if(!folder.startsWith('Wolke'))throw error(400,'Ungültiger Wolke-Ordner.');const relative=cloudRelativePath(folder),key=user+'|wolke|'+folder,hit=cache.get(key);if(hit&&Date.now()-hit.at<TTL)return {...hit.data,cached:true};const generation=cacheEpoch(user),origin=cloudOrigin(c);await validateHost(origin);await resolveCloud(c,origin);const response=await fetch(cloudDavUrl(c,relative),{method:'PROPFIND',headers:{authorization:cloudAuth(c),depth:'1','content-type':'application/xml; charset=utf-8',accept:'application/xml'},body:'<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:displayname/><d:getcontentlength/><d:getlastmodified/><d:resourcetype/></d:prop></d:propfind>',redirect:'manual'}).catch(handleFetchFailure);if(!response.status)throw outage('IServ-Wolke-Server ist nicht erreichbar. Prüfe, ob das Wolke-Modul dieser Schule verfügbar ist.',response);if(new URL(response.url||origin).origin!==origin)throw error(502,'IServ-Wolke hat auf einen nicht erlaubten Server verwiesen.');if(response.status===401||response.status===403)throw error(401,'IServ-Wolke hat die Anmeldung abgelehnt. Bitte erneut verbinden.');if(response.status===404)throw error(404,'IServ-Wolke ist für diese Schule oder dieses Konto noch nicht verfügbar. Prüfe Modulaktivierung und Kontobereitstellung; die erste Synchronisierung kann bis zu 30 Minuten dauern.');if(response.status!==207)throw outage('IServ-Wolke antwortet mit HTTP '+response.status+'. Prüfe, ob das Wolke-Modul aktiviert ist.',response);const xml=await response.text();if(xml.length>4_000_000)throw error(413,'IServ-Wolke-Ordner ist zu groß.');const username=encodeURIComponent(c.davId||c.username),marker='/remote.php/dav/files/'+decodeURIComponent(username)+'/',current=relative.join('/'),rows=[];for(const match of xml.matchAll(/<(?:[A-Za-z0-9_-]+:)?response\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?response>/gi)){const body=match[1],hrefRaw=/<(?:[A-Za-z0-9_-]+:)?href\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?href>/i.exec(body)?.[1];if(!hrefRaw)continue;let href;try{href=decodeURIComponent(new URL(xmlText(hrefRaw),origin).pathname)}catch{continue}if(!href.startsWith(marker))continue;const rel=href.slice(marker.length).replace(/\/$/,'');if(rel===current)continue;const parent=rel.includes('/')?rel.slice(0,rel.lastIndexOf('/')):'';if(parent!==current)continue;const props=/<(?:[A-Za-z0-9_-]+:)?prop\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?prop>/i.exec(body)?.[1]||'',display=xmlText(/<(?:[A-Za-z0-9_-]+:)?displayname\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?displayname>/i.exec(props)?.[1]),name=display||rel.split('/').pop(),isFolder=/<(?:[A-Za-z0-9_-]+:)?collection\s*\/?\s*>/i.test(/<(?:[A-Za-z0-9_-]+:)?resourcetype\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?resourcetype>/i.exec(props)?.[1]||''),size=Number(/<(?:[A-Za-z0-9_-]+:)?getcontentlength\b[^>]*>(\d+)</i.exec(props)?.[1]||0),date=xmlText(/<(?:[A-Za-z0-9_-]+:)?getlastmodified\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?getlastmodified>/i.exec(props)?.[1]);const full='Wolke/'+rel;rows.push({id:Buffer.from(full).toString('base64'),name:{text:name},type:{id:isFolder?'Folder':'File'},size,path:'Wolke'+(relative.length?'/'+relative.join('/'):'') ,date:{display:date}})}const data={area:'wolke',contentType:'application/json',content:{data:rows,breadcrumbs:[{name:'Wolke',id:Buffer.from('Wolke').toString('base64')},...relative.map((name,i)=>({name,id:Buffer.from('Wolke/'+relative.slice(0,i+1).join('/')).toString('base64')}))]}};cachePut(key,data,generation);return {...data,cached:false}}
async function cloudFileContent(c,segments,expected,limit=25*1024*1024){const origin=cloudOrigin(c);await validateHost(origin);await resolveCloud(c,origin);const response=await fetch(cloudDavUrl(c,segments),{headers:{authorization:cloudAuth(c),accept:expected+',application/octet-stream;q=0.8'},redirect:'manual'}).catch(handleFetchFailure);if(!response.ok||new URL(response.url||origin).origin!==origin)throw outage('IServ-Wolke-Datei konnte nicht geladen werden.',response);const received=(response.headers.get('content-type')||'application/octet-stream').split(';')[0].toLowerCase();if(received==='text/html'||received==='application/xhtml+xml')throw error(502,'IServ-Wolke hat statt der Datei eine Anmeldeseite geliefert.');return responseBytes(response,limit,'IServ-Wolke-Datei ist zu groß.')}
async function requestFiles(user,c,query,area){if(area==='wolke')return requestCloudFiles(user,c,query);const folderPath=decodeFolderPath(query.folder||Buffer.from('Files').toString('base64')),segments=folderPath.split('/').map(encodeURIComponent),pathUrl=c.server+'/iserv/file/api/list/'+segments.join('/'),key=user+'|'+area+'|'+folderPath,hit=cache.get(key);if(hit&&Date.now()-hit.at<TTL)return {...hit.data,cached:true};const generation=cacheEpoch(user),response=await fetch(pathUrl,{headers:{cookie:c.cookie,accept:'application/json','X-ISERV-CSRF-PROTECTION':'yes pls'},redirect:'manual',signal:AbortSignal.timeout(15000)}).catch(handleFetchFailure);if(!response.status)throw outage('IServ-Dateien konnten nicht geladen werden: keine Antwort vom IServ-Server.',response);if([301,302,303,307,308].includes(response.status)||response.status===401||response.status===403)throw error(401,'IServ-Sitzung abgelaufen oder nicht berechtigt (HTTP '+response.status+'). Bitte erneut verbinden.');if(!response.ok)throw outage('IServ-Dateiliste nicht erreichbar (HTTP '+response.status+').',response);let content;try{content=await response.json()}catch{throw error(502,'IServ hat keine Dateiliste im JSON-Format geliefert.')}if(!content||!Array.isArray(content.data))throw error(502,'IServ-Dateiliste hat ein unerwartetes Format.');const data={area,contentType:response.headers.get('content-type')||'application/json',content};cachePut(key,data,generation);return {...data,cached:false}}
async function requestCalendar(user,c,start,end){
 const key=user+'|calendar|'+start+'|'+end,hit=cache.get(key);if(hit&&Date.now()-hit.at<TTL)return {...hit.data,cached:true};const generation=cacheEpoch(user);
 const headers={cookie:c.cookie,accept:'application/json,text/calendar'},base=c.server;let content,contentType='application/json';
 const feed=await fetch(base+'/iserv/calendar/feed/calendar-multi?'+new URLSearchParams({start,end}),{headers,redirect:'manual',signal:AbortSignal.timeout(15000)}).catch(handleFetchFailure);
 if(feed&&feed.ok&&!([301,302,303,307,308].includes(feed.status))){contentType=feed.headers.get('content-type')||'';if(contentType.includes('json'))content=await feed.json().catch(()=>null);else content=(await feed.text()).slice(0,2_000_000);if(!content||(typeof content!=='string'&&!Array.isArray(content)&&typeof content!=='object'))content=null}
 if(content==null){const sourceRes=await fetch(base+'/iserv/calendar/api/eventsources',{headers:{cookie:c.cookie,accept:'application/json'},redirect:'manual',signal:AbortSignal.timeout(15000)}).catch(handleFetchFailure);if(!sourceRes.ok)throw outage('IServ-Kalender konnte nicht geladen werden.',sourceRes);const sources=await sourceRes.json().catch(()=>null);if(!Array.isArray(sources))throw error(502,'IServ-Kalenderquellen haben ein unerwartetes Format.');const entries=await Promise.all(sources.map(async source=>{const id=String(source.id||'');if(!id||id.length>300||id.includes('\\0'))return [id,[]];const plugin=source.type==='plugin',params=plugin?{plugin:id,start:new Date(start+'T00:00:00Z').toISOString(),end:new Date(end+'T23:59:59Z').toISOString()}:{cal:id,start,end},paths=plugin?['/iserv/calendar4/plugin','/iserv/calendar/api/plugin']:['/iserv/calendar/api/calendar-appointments'];for(const path of paths){const r=await fetch(base+path+'?'+new URLSearchParams(params),{headers:{cookie:c.cookie,accept:'application/json'},redirect:'manual',signal:AbortSignal.timeout(15000)}).catch(handleFetchFailure);if(!r||!r.ok||[301,302,303,307,308].includes(r.status))continue;const rows=await r.json().catch(()=>null);if(Array.isArray(rows))return [id,rows]}return [id,[]]}));content=Object.fromEntries(entries);contentType='application/json'}
 const data={area:'calendar',contentType:contentType.includes('calendar')?'text/calendar':contentType||'application/json',content};cachePut(key,data,generation);return {...data,cached:false}
}

async function fetchTaskPage(c,path){let url=new URL(path,c.server);for(let hop=0;hop<6;hop++){const sameOrigin=url.origin===c.server,allowedPath=/^\/iserv\/exercise(?:\/|$)/.test(url.pathname);if(!sameOrigin||!allowedPath)throw error(400,'IServ-Aufgabenpfad abgelehnt (Hostprüfung '+(sameOrigin?'ok':'fehlgeschlagen')+', Pfadprüfung '+(allowedPath?'ok':'fehlgeschlagen')+').');const response=await fetch(url.href,{headers:{cookie:c.cookie,accept:'text/html'},redirect:'manual',signal:AbortSignal.timeout(15000)}).catch(handleFetchFailure);if(!response.status)throw outage('IServ-Aufgabe konnte nicht geladen werden.',response);if([301,302,303,307,308].includes(response.status)){const location=response.headers.get('location');if(!location)throw error(502,'IServ-Aufgabe hat eine unvollständige Weiterleitung geliefert.');url=new URL(location,url);continue}return {response,url}}throw error(502,'Zu viele Weiterleitungen beim Laden der IServ-Aufgabe.')}

async function requestMailFolders(user,c){const account=encodeURIComponent(mailAccount(c)),key=user+'|email-folders';const hit=cache.get(key);if(hit&&Date.now()-hit.at<TTL)return {...hit.data,cached:true};const generation=cacheEpoch(user);let mailboxes=null;for(const path of [`/iserv/mail/api/v2/account/${account}/mailbox`,'/iserv/mail/api/folder/list']){const r=await fetch(c.server+path,{headers:{cookie:c.cookie,accept:'application/json','X-ISERV-CSRF-PROTECTION':'yes pls'},redirect:'manual',signal:AbortSignal.timeout(15000)}).catch(handleFetchFailure);if(!r||!r.ok||[301,302,303,307,308].includes(r.status))continue;const content=await r.json().catch(()=>null);const value=Array.isArray(content)?content:content?.mailboxes??content?.data??content?.folders;const usable=Array.isArray(value)?value.length>0:!!value&&typeof value==='object'&&Object.keys(value).length>0;if(usable){mailboxes=value;break}}if(!mailboxes)mailboxes=[{absolutePath:'INBOX',name:'Posteingang',unreadCount:0}];const data={area:'email-folders',contentType:'application/json',content:{mailboxes}};cachePut(key,data,generation);return {...data,cached:false}}

async function roomEncryptionState(c,roomId){const room=String(roomId||'');if(!/^![^\s:]+:.+$/.test(room)||room.length>200)return 'unknown';const url=c.server+'/_matrix/client/v3/rooms/'+encodeURIComponent(room)+'/state/m.room.encryption',response=await fetch(url,{headers:{authorization:'Bearer '+c.matrixToken,accept:'application/json'},redirect:'manual',signal:AbortSignal.timeout(10000)}).catch(()=>null);if(!response)return 'unknown';if(response.status===404)return 'unencrypted';if(!response.ok)return 'unknown';const state=await response.json().catch(()=>null);return typeof state?.algorithm==='string'?'encrypted':'unknown'}

// Only the /sync fields that collect() and render() in js/iserv.js read; the full snapshot is about 1 MB per poll.
function projectRooms(content,currentUserId){
  const rooms=content.rooms,join=rooms?.join;
  const project=r=>{
    const state=r?.state?.events||[],unread=r?.unread_notifications;
    const name=state.find(e=>e.type==='m.room.name'),other=name?.content?.name?null:state.find(e=>e.type==='m.room.member'&&e.state_key!==currentUserId&&e.content?.membership==='join');
    return {
      state:{events:[...(name?[{type:name.type,content:{name:name.content?.name}}]:[]),...(other?[{type:other.type,state_key:other.state_key,content:{membership:'join',displayname:other.content.displayname}}]:[])]},
      timeline:{events:(r?.timeline?.events||[]).map(e=>({type:e.type,sender:e.sender,event_id:e.event_id,origin_server_ts:e.origin_server_ts,content:{body:e.content?.body}}))},
      // A missing count means "alert" in the client, so it must not become 0.
      ...(unread?{unread_notifications:{notification_count:unread.notification_count}}:{})
    };
  };
  return {...(rooms?{rooms:join?{join:Object.fromEntries(Object.entries(join).map(([id,r])=>[id,project(r)]))}:{}}:{}),currentUserId};
}

async function request(user, area, query={}) {
  const c=read(user); if(!c)throw error(409,'IServ ist noch nicht verbunden.');
  if(area==='email'||area==='email-folders')await resolveMail(c);
  if(area==='messages'&&!c.matrixToken)throw error(409,'Der IServ-Messenger ist für dieses Konto nicht verfügbar. Dateien, E-Mail, Wolke, Aufgaben und Kalender bleiben verbunden.');
  if(area==='folders'||area==='files'||area==='wolke')return requestFiles(user,c,query,area);if(area==='email-folders')return requestMailFolders(user,c);
  const safeInt=(v,d,min,max)=>{const n=Number(v);return Number.isInteger(n)?Math.max(min,Math.min(max,n)):d;};
  const start=/^\d{4}-\d\d-\d\d$/.test(query.start||'')?query.start:new Date().toISOString().slice(0,10);
  const end=/^\d{4}-\d\d-\d\d$/.test(query.end||'')?query.end:new Date(Date.now()+31*86400000).toISOString().slice(0,10);
  const mailbox=String(query.mailbox||'INBOX');if(mailbox.length>300||/[\r\n\0]/.test(mailbox))throw error(400,'Ungültiges IServ-Postfach.');
  const mailboxId=Buffer.from(mailbox).toString('base64url');
  const account=encodeURIComponent(mailAccount(c));
  const defs={
    folders:{path:'/iserv/file/api/list',params:{id:query.folder||Buffer.from('Files').toString('base64')}},
    files:{path:'/iserv/file/api/list',params:{id:query.folder||Buffer.from('Files').toString('base64')}},
    messages:query.room?{path:'/_matrix/client/v3/rooms/'+encodeURIComponent(String(query.room).slice(0,200))+'/messages',params:{dir:'b',limit:safeInt(query.limit,40,1,100),filter:JSON.stringify({lazy_load_members:true})}}:{path:'/_matrix/client/v3/sync',params:{timeout:'0',filter:JSON.stringify({room:{timeline:{limit:1}}})}},
    email:query.uid?{path:`/iserv/mail/api/v2/account/${account}/mailbox/${mailboxId}/message/${encodeURIComponent(String(query.uid))}`,headers:{'X-ISERV-CSRF-PROTECTION':'yes pls'}}:{path:`/iserv/mail/api/v2/account/${account}/message`,params:{'mailbox[]':mailboxId,limit:safeInt(query.limit,30,1,100),offset:safeInt(query.offset,0,0,100000),sort:'date',order:'desc'},headers:{'X-ISERV-CSRF-PROTECTION':'yes pls'}},
    tasks:{path:(()=>{const p=String(query.path||'/iserv/exercise');if(!/^\/iserv\/exercise(?:\/|$)/.test(p)||p.includes('..')||p.includes('\\')||p.startsWith('//'))throw error(400,'Ungültiger Aufgabenpfad.');return p})()},
    calendar:{path:'/iserv/calendar/feed/calendar-multi',params:{start,end}},
  };
  if(area==='calendar')return requestCalendar(user,c,start,end);
  const def=defs[area];if(!def)throw error(400,'Unbekannter IServ-Bereich.');
  const qs=new URLSearchParams(def.params||{});const cacheKey=user+'|'+area+'|'+def.path+'|'+qs.toString()+'|'+String(query.path||query.room||query.uid||'');const hit=cache.get(cacheKey);if(hit&&Date.now()-hit.at<TTL)return {...hit.data,cached:true};const generation=cacheEpoch(user);
  const headers={cookie:c.cookie,accept:'application/json, text/html;q=0.8',...(area==='messages'&&c.matrixToken?{authorization:'Bearer '+c.matrixToken}:{}),...(def.headers||{})};
  const taskPath=area==='tasks'?def.path+(qs.size?'?'+qs:''):null;const taskPage=taskPath?await fetchTaskPage(c,taskPath):null;const r=taskPage?.response||await fetch(c.server+def.path+(qs.size?'?'+qs:''),{headers,redirect:'manual',signal:AbortSignal.timeout(15000)}).catch(handleFetchFailure);
  if(!r.status)throw outage('IServ hat auf die Anfrage nicht geantwortet.',r);if([301,302,303,307,308].includes(r.status)||r.status===401||r.status===403)throw error(401,'IServ-Sitzung abgelaufen oder nicht berechtigt (HTTP '+r.status+'). Bitte erneut verbinden.');if(r.status>=400)throw outage('IServ-Daten nicht erreichbar (HTTP '+r.status+').',r);
  const contentType=r.headers.get('content-type')||'';let content;
  if(contentType.includes('json'))content=await r.json();else content=(await r.text()).slice(0,2_000_000);if(area==='messages'&&!query.room&&content&&typeof content==='object')content=projectRooms(content,c.matrixUserId||null);if(area==='messages'&&query.room&&content&&typeof content==='object')content={...content,roomEncryption:await roomEncryptionState(c,query.room)};
  if(area==='email'&&!query.uid&&content&&typeof content==='object'){const folders=await requestMailFolders(user,c);content={...content,mailboxes:folders.content.mailboxes||folders.content}}const data={area,contentType,content};cachePut(cacheKey,data,generation);return {...data,cached:false};
}
async function decodeAttachment(attachment) {
 if(!attachment)return null;const filename=String(attachment.filename||'seite.png');const mime=String(attachment.mime||'image/png');const encoded=String(attachment.base64||'');if(!/^[\w .()-]{1,200}\.(png|jpg|jpeg|pdf)$/i.test(filename)||!['image/png','image/jpeg','application/pdf'].includes(mime)||!encoded||encoded.length>7_000_000||!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded))throw error(400,'Ungültiger Dokumentanhang.');const data=Buffer.from(encoded,'base64');if(!data.length||data.length>5*1024*1024)throw error(413,'Dokumentanhang ist größer als 5 MB.');return {filename,mime,data};
}
async function sendMessage(user, roomId, text, attachment) {
 const c=read(user);if(!c||!c.matrixToken)throw error(409,'IServ Messenger ist nicht verbunden.');
 const room=String(roomId||''),body=String(text||'').trim();if(!/^![^\s:]+:.+$/.test(room)||room.length>200)throw error(400,'Ungültiger Messenger-Raum.');if(!body&& !attachment)throw error(400,'Nachricht oder Anhang fehlt.');if(body.length>10000)throw error(400,'Nachricht ist zu lang.');
 const encryption=await roomEncryptionState(c,room);if(encryption!=='unencrypted')throw error(409,encryption==='encrypted'?'Dieser Messenger-Raum ist Ende-zu-Ende-verschlüsselt. Federwerk kann ihn derzeit nicht sicher bedienen; die Nachricht wurde nicht übertragen.':'Die Verschlüsselung des Messenger-Raums konnte nicht geprüft werden. Die Nachricht wurde nicht übertragen.');
 let content;if(attachment){const file=await decodeAttachment(attachment);const upload=await fetch(c.server+'/_matrix/media/v3/upload?filename='+encodeURIComponent(file.filename),{method:'POST',headers:{authorization:'Bearer '+c.matrixToken,'content-type':file.mime},body:file.data,redirect:'manual',signal:AbortSignal.timeout(20000)}).catch(fetchFailure);if(!upload.ok||[301,302,303,307,308].includes(upload.status))throw outage('IServ-Anhang konnte nicht hochgeladen werden.',upload);const media=await upload.json().catch(()=>({}));if(!media.content_uri)throw error(502,'IServ hat keine Medienadresse geliefert.');content={msgtype:file.mime==='application/pdf'?'m.file':'m.image',body:file.filename,url:media.content_uri,info:{mimetype:file.mime,size:file.data.length}};if(body)content.body=body+'\n'+file.filename;}
 else content={msgtype:'m.text',body};
 const txn=crypto.randomBytes(12).toString('hex'),url=c.server+'/_matrix/client/v3/rooms/'+encodeURIComponent(room)+'/send/m.room.message/'+txn;
 const r=await fetch(url,{method:'PUT',headers:{authorization:'Bearer '+c.matrixToken,'content-type':'application/json'},body:JSON.stringify(content),signal:AbortSignal.timeout(15000)}).catch(handleFetchFailure);if(!r.ok)throw outage('IServ-Nachricht konnte nicht gesendet werden.',r);invalidateCache(user,['messages']);return await r.json().catch(()=>({sent:true}));
}
function matrixMediaPart(bytes,contentType){const type=String(contentType||'');if(!type.toLowerCase().startsWith('multipart/mixed'))return {bytes,mime:type.split(';')[0].trim().toLowerCase()};const boundary=/\bboundary=(?:"([^"]+)"|([^;\s]+))/i.exec(type)?.slice(1).find(Boolean);if(!boundary||boundary.length>200)throw error(502,'IServ-Messenger hat ein ungültiges Medienformat geliefert.');const marker=Buffer.from('--'+boundary),readPart=at=>{const startAt=bytes.indexOf(marker,at);if(startAt<0)return null;let start=startAt+marker.length;if(bytes.subarray(start,start+2).toString()==='--')return null;if(bytes.subarray(start,start+2).toString()==='\r\n')start+=2;const headerEnd=bytes.indexOf(Buffer.from('\r\n\r\n'),start);if(headerEnd<0||headerEnd-start>8192)return null;const headers=bytes.subarray(start,headerEnd).toString('latin1'),bodyStart=headerEnd+4,next=bytes.indexOf(marker,bodyStart);if(next<0)return null;let end=next;if(end>=2&&bytes.subarray(end-2,end).toString()==='\r\n')end-=2;return {headers,bytes:bytes.subarray(bodyStart,end),next}};const metadata=readPart(0),part=metadata&&readPart(metadata.next);if(!part)throw error(502,'IServ-Messenger hat keinen Medieninhalt geliefert.');return {bytes:part.bytes,mime:/^content-type:\s*([^\r\n]+)/im.exec(part.headers)?.[1]?.split(';')[0].trim().toLowerCase()||''}}
async function messageMedia(user,rawMxc){const c=read(user);if(!c||!c.matrixToken)throw error(409,'IServ-Messenger ist nicht verbunden.');const value=String(rawMxc||''),match=/^mxc:\/\/([A-Za-z0-9.:-]{1,255})\/([A-Za-z0-9_-]{1,255})$/.exec(value);if(!match)throw error(400,'Ungültige Messenger-Mediendatei.');const key=user+'|messages-media|'+value,hit=cache.get(key);if(hit&&Date.now()-hit.at<TTL)return hit.data;const generation=cacheEpoch(user),url=c.server+'/_matrix/client/v1/media/download/'+encodeURIComponent(match[1])+'/'+encodeURIComponent(match[2]),response=await fetch(url,{headers:{authorization:'Bearer '+c.matrixToken,accept:'image/avif,image/webp,image/png,image/jpeg,image/gif,multipart/mixed'},redirect:'manual',signal:AbortSignal.timeout(20000)}).catch(fetchFailure);if(!response.ok||[301,302,303,307,308].includes(response.status))throw outage('Messenger-Bild konnte nicht geladen werden.',response);const declared=Number(response.headers.get('content-length')||0);if(declared>6*1024*1024)throw error(413,'Messenger-Bild ist zu groß.');const raw=await responseBytes(response,6*1024*1024,'Messenger-Bild ist zu groß.');if(raw.length>6*1024*1024)throw error(413,'Messenger-Bild ist zu groß.');const part=matrixMediaPart(raw,response.headers.get('content-type')),mime=part.mime;if(!['image/avif','image/webp','image/png','image/jpeg','image/gif'].includes(mime))throw error(415,'Messenger-Anhang ist kein unterstütztes Bild.');if(!part.bytes.length||part.bytes.length>5*1024*1024)throw error(413,'Messenger-Bild ist leer oder zu groß.');const data={bytes:part.bytes,mime};cachePut(key,data,generation);return data}
async function encryptedMessageMedia(user,rawMxc){const c=read(user);if(!c||!c.matrixToken)throw error(409,'IServ-Messenger ist nicht verbunden.');const value=String(rawMxc||''),match=/^mxc:\/\/([A-Za-z0-9.:-]{1,255})\/([A-Za-z0-9_-]{1,255})$/.exec(value);if(!match)throw error(400,'Ungültige Messenger-Mediendatei.');const key=user+'|messages-encrypted-media|'+value,hit=cache.get(key);if(hit&&Date.now()-hit.at<TTL)return hit.data;const generation=cacheEpoch(user),url=c.server+'/_matrix/client/v1/media/download/'+encodeURIComponent(match[1])+'/'+encodeURIComponent(match[2]),response=await fetch(url,{headers:{authorization:'Bearer '+c.matrixToken,accept:'application/octet-stream'},redirect:'manual',signal:AbortSignal.timeout(20000)}).catch(fetchFailure);if(!response.ok||[301,302,303,307,308].includes(response.status))throw outage('Verschlüsselter Messenger-Anhang konnte nicht geladen werden.',response);const bytes=await responseBytes(response,12*1024*1024,'Verschlüsselter Messenger-Anhang ist zu groß.');if(!bytes.length)throw error(502,'Verschlüsselter Messenger-Anhang ist leer.');const data={bytes,mime:'application/octet-stream'};cachePut(key,data,generation);return data}
async function sendEmail(user,input) {
 const c=read(user);if(!c||!c.password)throw error(409,'IServ-E-Mail ist nicht verbunden.');
 const to=String(input.to||'').trim(),subject=String(input.subject||'').trim(),text=String(input.text||''),file=await decodeAttachment(input.attachment);if(!to||to.length>2000||to.split(/[;,]/).some(x=>!/^\s*[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+\s*$/.test(x)))throw error(400,'Bitte gültige Empfängeradressen angeben.');if(!subject||subject.length>500||text.length>100000)throw error(400,'Betreff fehlt oder Nachricht ist zu lang.');
 await resolveMail(c);
 const host=c.smtpHost||('smtp.'+mailAccount(c).split('@').pop());const port=c.smtpPort===587?587:465;await validateHost('https://'+host);const mailer=require('nodemailer').createTransport({host,port,secure:port===465,requireTLS:true,auth:{user:mailAccount(c),pass:c.password},connectionTimeout:12000,greetingTimeout:12000,socketTimeout:20000});
 try{await mailer.sendMail({from:mailAccount(c),to:to.split(/[;,]/).map(x=>x.trim()).join(', '),subject,text,attachments:file?[{filename:file.filename,content:file.data,contentType:file.mime}]:[]});}catch(failure){throw outage('IServ-E-Mail konnte nicht gesendet werden.',fetchFailure(failure))}finally{mailer.close();}
 invalidateCache(user,['email','email-folders']);return {sent:true};
}

async function emailAttachment(user,mailbox,uid,partId){const c=read(user);if(!c)throw error(409,'IServ ist nicht verbunden.');await resolveMail(c);const folder=String(mailbox||'INBOX'),message=String(uid||''),part=String(partId||'');if(folder.length>300||/[\r\n\0]/.test(folder)||!/^\d{1,20}$/.test(message)||!/^[A-Za-z0-9._-]{1,120}$/.test(part))throw error(400,'Ungültiger E-Mail-Anhang.');const account=encodeURIComponent(mailAccount(c)),mailboxId=Buffer.from(folder).toString('base64url'),url=c.server+`/iserv/mail/api/v2/account/${account}/mailbox/${mailboxId}/message/${message}/part/${encodeURIComponent(part)}`,response=await fetch(url,{headers:{cookie:c.cookie,accept:'application/octet-stream','X-ISERV-CSRF-PROTECTION':'yes pls'},redirect:'manual',signal:AbortSignal.timeout(20000)}).catch(fetchFailure);if(!response.ok||[301,302,303,307,308].includes(response.status))throw outage('IServ-E-Mail-Anhang konnte nicht geladen werden.',response);const declaredSize=Number(response.headers.get('content-length')||0);if(declaredSize>25*1024*1024)throw error(413,'E-Mail-Anhang ist größer als 25 MB.');const mime=(response.headers.get('content-type')||'application/octet-stream').split(';')[0].toLowerCase(),bytes=await responseBytes(response,25*1024*1024,'E-Mail-Anhang ist größer als 25 MB.');if(!bytes.length||bytes.length>25*1024*1024)throw error(413,'E-Mail-Anhang ist leer oder größer als 25 MB.');const disposition=response.headers.get('content-disposition')||'',match=/filename\*?=(?:UTF-8''|\")?([^\";]+)/i.exec(disposition),filename=(()=>{if(!match)return 'IServ-Anhang';try{return decodeURIComponent(match[1].replace(/\"/g,'').trim())}catch{return 'IServ-Anhang'}})();return {bytes,mime,filename:filename.normalize('NFKD').replace(/[^\x20-\x7E]/g,'_').replace(/[\\/\"\r\n]/g,'_').slice(0,200)}}

async function fileContent(user, rawPath, preload=false) {
 const c=read(user);if(!c)throw error(409,'IServ ist noch nicht verbunden.');
 const value=String(rawPath||'');if(!value||value.length>1200||value.includes('\\')||value.includes('\0')||value.split('/').some(x=>x==='..'))throw error(400,'Ungültiger IServ-Dateipfad.');
 const segments=value.replace(/^\/+/, '').split('/').filter(Boolean);if(!segments.length)throw error(400,'Datei fehlt.');
 const filename=segments[segments.length-1],ext=(filename.match(/\.([a-z0-9]+)$/i)||[])[1]?.toLowerCase();
 const documentTypes={pdf:'application/pdf',doc:'application/msword',docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',odt:'application/vnd.oasis.opendocument.text',rtf:'application/rtf',txt:'text/plain',md:'text/markdown',csv:'text/csv',xls:'application/vnd.ms-excel',xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',ppt:'application/vnd.ms-powerpoint',pptx:'application/vnd.openxmlformats-officedocument.presentationml.presentation',png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',gif:'image/gif',webp:'image/webp'};
 const expected=documentTypes[ext];if(!expected)throw error(415,'Dieser Dateityp kann nicht in ein Dokument eingefügt werden.');
 const isCloud=segments[0]==='Wolke',upstream=c.server+'/iserv/file/-/'+segments.map(encodeURIComponent).join('/'),cacheKey=user+'|content|'+value,hit=cache.get(cacheKey);if(!preload&&hit&&Date.now()-hit.at<TTL)return hit.data;const generation=cacheEpoch(user);
 const stored=preload?null:await documents.get(user,segments.join('/'));if(stored)return {mime:expected,filename,bytes:stored};
 let bytes;if(isCloud)bytes=await cloudFileContent(c,cloudRelativePath(segments.join('/')),expected);else{const r=await fetch(upstream,{headers:{cookie:c.cookie,accept:expected+',application/octet-stream;q=0.8'},redirect:'manual'}).catch(handleFetchFailure);if(!r.ok)throw outage('IServ-Datei konnte nicht geladen werden.',r);const received=(r.headers.get('content-type')||'application/octet-stream').split(';')[0].toLowerCase();if(received==='text/html'||received==='application/xhtml+xml')throw error(502,'IServ hat statt der Datei eine Anmeldeseite geliefert.');if(preload&&received!=='application/octet-stream'&&received!==expected&&!(ext==='docx'&&received==='application/zip')&&!(['md','csv'].includes(ext)&&received==='text/plain'))throw error(415,'Unerwartetes Dateiformat.');bytes=await responseBytes(r,25*1024*1024,'Datei ist größer als 25 MB.')}const mime=expected;if(!bytes.length||bytes.length>25*1024*1024)throw error(413,'Datei ist leer oder größer als 25 MB.');const result={mime,filename,bytes};if(!preload)cachePut(cacheKey,result,generation);return result;
}
async function submitExercise(user, taskPath, attachment, comment='') {
 const c=read(user);if(!c)throw error(409,'IServ ist nicht verbunden.');const path=String(taskPath||'');if(!/^\/iserv\/exercise\/(?:show|enter)\/[A-Za-z0-9_-]+$/.test(path))throw error(400,'Ungültige Aufgabe.');const file=await decodeAttachment(attachment);if(!file)throw error(400,'Bitte zuerst eine Dokumentseite anhängen.');
 const taskPage=await fetchTaskPage(c,path),page=taskPage.response;if(!page.ok)throw outage('Aufgabe konnte nicht geladen werden.',page);const html=await page.text();const forms=[...html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)];let form=forms.find(x=>/<input\b[^>]*type=["']?file/i.test(x[2]));if(!form)throw error(409,'Diese Aufgabe nimmt keine Datei über ein Abgabeformular an.');const attrs=form[1],inner=form[2];const action=new URL(/\baction\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1]||path,c.server);if(action.origin!==c.server||!action.pathname.startsWith('/iserv/exercise/'))throw error(502,'IServ-Abgabeformular verweist auf einen nicht erlaubten Pfad.');const fileTag=/<input\b[^>]*type=["']?file[^>]*>/i.exec(inner)?.[0]||'';const fileName=/\bname\s*=\s*["']([^"']+)["']/i.exec(fileTag)?.[1];if(!fileName)throw error(502,'Dateifeld im IServ-Abgabeformular fehlt.');const fields=[];for(const tag of inner.match(/<input\b[^>]*>/gi)||[]){const type=/\btype\s*=\s*["']?([^\s"'>]+)/i.exec(tag)?.[1]?.toLowerCase()||'text',name=/\bname\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1],value=/\bvalue\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1]||'';if(name&&type==='hidden'&&name!==fileName)fields.push([name,value]);}const textareaTag=/<textarea\b[^>]*>/i.exec(inner)?.[0]||'',textareaName=/\bname\s*=\s*["']([^"']+)["']/i.exec(textareaTag)?.[1],commentInput=(inner.match(/<input\b[^>]*>/gi)||[]).find(tag=>! /\btype\s*=\s*["']?file/i.test(tag)&&/\bname\s*=\s*["'][^"']*(?:comment|text|message)[^"']*["']/i.test(tag)),commentInputName=commentInput&&/\bname\s*=\s*["']([^"']+)["']/i.exec(commentInput)?.[1],commentName=textareaName||commentInputName;if(commentName&&String(comment).trim())fields.push([commentName,String(comment).slice(0,10000)]);const boundary='----Federwerk'+crypto.randomBytes(12).toString('hex'),parts=[];const add=(s)=>parts.push(Buffer.from(s));for(const [name,value]of fields){add('--'+boundary+'\r\nContent-Disposition: form-data; name="'+name.replace(/["\r\n]/g,'')+'"\r\n\r\n'+value+'\r\n');}add('--'+boundary+'\r\nContent-Disposition: form-data; name="'+fileName.replace(/["\r\n]/g,'')+'"; filename="'+file.filename+'"\r\nContent-Type: '+file.mime+'\r\n\r\n');parts.push(file.data);add('\r\n--'+boundary+'--\r\n');const response=await fetch(action.href,{method:'POST',headers:{cookie:c.cookie,'content-type':'multipart/form-data; boundary='+boundary,referer:taskPage.url.href},body:Buffer.concat(parts),redirect:'manual',signal:AbortSignal.timeout(20000)}).catch(fetchFailure);if(!response.status||response.status>=400)throw outage('IServ hat die Aufgabenabgabe abgelehnt.',response);const redirect=response.headers.get('location')||'';if(/(?:login|anmeldung|sign[-_]?in)/i.test(redirect))throw error(401,'IServ-Sitzung ist abgelaufen. Bitte erneut verbinden.');if(response.status>=300){if(!redirect)throw error(502,'IServ hat die Aufgabenabgabe nicht bestätigt.');let target;try{target=new URL(redirect,action)}catch{throw error(502,'IServ hat eine ungültige Rückleitung nach der Aufgabenabgabe geliefert.')}if(target.origin!==c.server||!/^\/iserv\/exercise(?:\/|$)/.test(target.pathname))throw error(502,'IServ hat nach der Aufgabenabgabe auf ein fremdes oder sachfremdes Ziel verwiesen.')}else if((response.headers.get('content-type')||'').includes('html')){const resultHtml=(await response.text()).slice(0,1000000);if(/name=["']_username["']/i.test(resultHtml)&&/name=["']_password["']/i.test(resultHtml))throw error(401,'IServ-Sitzung ist abgelaufen. Bitte erneut verbinden.');
 if(/(?:class=["'][^"']*(?:alert-danger|invalid-feedback|has-error)|aria-invalid=["']true)/i.test(resultHtml))throw error(422,'IServ meldet einen Fehler im Abgabeformular. Bitte die Aufgabe und den Anhang prüfen.');
 if(/<input\b[^>]*type=["']?file/i.test(resultHtml)&&!/alert-success/i.test(resultHtml))throw error(409,'IServ hat die Abgabe nicht bestätigt. Bitte vor einem erneuten Versuch den Abgabestatus prüfen.');
 }invalidateCache(user,['tasks']);return {submitted:true};
}

const pendingCovers=new Map();
let coverQueue=Promise.resolve();
function pdfCover(user,name){
  if(!/^(Files|Groups|Wolke)\/.+\.pdf$/i.test(name)||name.length>1200)
    throw error(400,'Ungültiger PDF-Pfad.');
  const id=user+'|thumbnail|pdf:'+name,epoch=cacheEpoch(user);
  const old=cache.get(id);
  if(old&&Date.now()-old.at<TTL)return old.data;
  const jobId=epoch+'|'+id;
  if(pendingCovers.has(jobId))return pendingCovers.get(jobId);
  if(pendingCovers.size>=64)throw error(429,'Zu viele gleichzeitige Vorschauen.');
  const task=coverQueue.then(async()=>{
    if(cacheEpoch(user)!==epoch)throw error(409,'Konto gewechselt.');
    const {bytes}=await fileContent(user,name);
    if(!bytes.subarray(0,1024).includes('%PDF-'))throw error(415,'Keine PDF-Datei.');
    const image=await new Promise((resolve,reject)=>{
      const child=require('node:child_process').execFile('pdftoppm',
        ['-f','1','-l','1','-singlefile','-scale-to','360','-jpeg','-'],
        {encoding:'buffer',timeout:8000,killSignal:'SIGKILL',maxBuffer:1024*1024,
         env:{PATH:'/usr/bin:/bin',LANG:'C.UTF-8'}},
        (err,output)=>{
          if(err||output[0]!==255||output[1]!==216)return reject(error(415,'PDF-Vorschau nicht verfügbar.'));
          resolve(output);
        });
      child.stdin.on('error',()=>{});
      child.stdin.end(bytes);
    });
    if(cacheEpoch(user)!==epoch)throw error(409,'Konto gewechselt.');
    const result={mime:'image/jpeg',bytes:image};
    cachePut(id,result,epoch);
    return result;
  }).finally(()=>pendingCovers.delete(jobId));
  pendingCovers.set(jobId,task);
  coverQueue=task.catch(()=>{});
  return task;
}
async function thumbnail(user,rawRef){if(rawRef?.startsWith('pdf:'))return pdfCover(user,rawRef.slice(4));const c=read(user);if(!c)throw error(409,'IServ ist noch nicht verbunden.');let ref;try{const url=new URL(String(rawRef||''),c.server);if(url.origin!==c.server||!url.pathname.startsWith('/iserv/file/thumbnail/')||url.pathname.includes('..')||url.pathname.includes('\\'))throw new Error();ref=url.pathname+url.search}catch{throw error(400,'Ungültiger IServ-Vorschaubildpfad.')}const key=user+'|thumbnail|'+ref,hit=cache.get(key);if(hit&&Date.now()-hit.at<TTL)return hit.data;const generation=cacheEpoch(user),response=await fetch(c.server+ref,{headers:{cookie:c.cookie,accept:'image/avif,image/webp,image/png,image/jpeg'},redirect:'manual',signal:AbortSignal.timeout(15000)}).catch(handleFetchFailure);if(!response.ok||[301,302,303,307,308].includes(response.status))throw outage('IServ-Vorschaubild konnte nicht geladen werden.',response);const mime=(response.headers.get('content-type')||'').split(';')[0].toLowerCase();if(!['image/avif','image/webp','image/png','image/jpeg'].includes(mime))throw error(415,'IServ hat kein Bild als Vorschau geliefert.');const bytes=await responseBytes(response,2*1024*1024,'Vorschaubild ist zu groß.');if(!bytes.length||bytes.length>2*1024*1024)throw error(413,'Vorschaubild ist zu groß.');const data={mime,bytes};cachePut(key,data,generation);return data}

async function preview(user, rawPath) {
 const c=read(user);if(!c)throw error(409,'IServ ist noch nicht verbunden.');
 const value=String(rawPath||'');if(!value||value.length>1200||value.includes('\\')||value.includes('\0')||value.split('/').some(x=>x==='..'))throw error(400,'Ungültiger IServ-Dateipfad.');
 const segments=value.replace(/^\/+/, '').split('/').filter(Boolean);if(!segments.length)throw error(400,'Datei fehlt.');
 const ext=(segments.at(-1).match(/\.([a-z0-9]+)$/i)||[])[1]?.toLowerCase(),mimes={excalidraw:'application/vnd.excalidraw+json',pdf:'application/pdf',png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',gif:'image/gif',webp:'image/webp',txt:'text/plain',md:'text/plain',csv:'text/plain',docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'},expected=mimes[ext];if(!expected)throw error(415,'Für diesen Dateityp gibt es keine Vorschau.');
 const max=ext==='excalidraw'?25*1024*1024:ext==='docx'?10*1024*1024:5*1024*1024,isCloud=segments[0]==='Wolke',upstream=c.server+'/iserv/file/-/'+segments.map(encodeURIComponent).join('/');
 const k=user+'|preview|'+value,hit=cache.get(k);if(hit&&Date.now()-hit.at<TTL)return {...hit.data,cached:true};const generation=cacheEpoch(user);
 const stored=await documents.get(user,segments.join('/'));
 let bytes;if(stored)bytes=stored;else if(isCloud)bytes=await cloudFileContent(c,cloudRelativePath(segments.join('/')),expected,max);else{const r=await fetch(upstream,{headers:{cookie:c.cookie,accept:expected+',application/octet-stream;q=0.8','X-ISERV-CSRF-PROTECTION':'yes pls',referer:c.server+'/iserv/file/'},redirect:'manual',signal:AbortSignal.timeout(20000)}).catch(fetchFailure);if(!r.ok||[301,302,303,307,308].includes(r.status))throw outage('IServ-Datei konnte nicht geladen werden. Bitte IServ erneut verbinden und die Datei noch einmal öffnen.',r);const received=(r.headers.get('content-type')||'application/octet-stream').split(';')[0].toLowerCase();if(received==='text/html'||received==='application/xhtml+xml')throw error(502,'IServ hat statt der Datei eine Anmeldeseite geliefert. Bitte erneut verbinden.');if(!(ext==='excalidraw'&&['application/json','text/plain','application/x-excalidraw','application/vnd.excalidraw+json'].includes(received))&&received!=='application/octet-stream'&&received!==expected&&!(ext==='docx'&&received==='application/zip'))throw error(415,'Für diesen Dateityp gibt es keine Vorschau.');bytes=await responseBytes(r,max,'Vorschau ist zu groß.')}if(bytes.length>max)throw error(413,'Vorschau ist zu groß.');const data={mime:expected,size:bytes.length,data:bytes.toString('base64')};cachePut(k,data,generation);return {...data,cached:false};
}

module.exports={checkAddress,warmDocuments,config,matrixSession,disconnect,connect,request,preview,thumbnail,fileContent,emailAttachment,sendMessage,messageMedia,encryptedMessageMedia,sendEmail,submitExercise};
