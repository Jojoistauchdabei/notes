/* Dedicated shared WordCraft plain-text editor. No raw HTML, local storage,
 * notebook state or account cookie on anonymous capability requests. */
(function(){
'use strict';
const $=id=>document.getElementById(id),api=()=>window.FederwerkApi;
const draft=$('sharedText'),save=$('sharedSave'),editor=$('sharedEditor'),manage=$('sharedManage'),join=$('sharedJoin');
let invitation=/^#guest=([A-Za-z0-9_-]{43})$/.exec(location.hash)?.[1]||null, token=null;
const ownerId=/^#owner=(ow_[a-f0-9]{32})$/.exec(location.hash)?.[1]||null;
let copy=null,latest=null,baseText='',dirty=false,busy=false,timer=null,ended=false;
const say=t=>$('sharedStatus').textContent=t;
if(invitation)history.replaceState(null,'',location.pathname);
const get=()=>token?api().guestOfficeGet(token):api().sharedOfficeGet(ownerId);
const put=input=>token?api().guestOfficeSave(token,input):api().sharedOfficeSave(ownerId,input);
const editable=()=>copy?.mode==='edit';
function buttons(){draft.readOnly=!editable();save.disabled=!editable()||!dirty||busy||!!latest;}
function finish(msg){ended=true;clearInterval(timer);invitation=token=null;copy=latest=null;baseText='';dirty=false;draft.value=$('sharedRemote').value=$('sharedOld').value='';editor.hidden=manage.hidden=join.hidden=true;say(msg);}
function accept(next){copy=next;latest=null;baseText=next.text;draft.value=next.text;dirty=false;$('sharedConflict').hidden=true;editor.hidden=false;$('sharedTitle').textContent=next.title+' – Geteilte Textkopie (WordCraft)';buttons();say('Revision '+next.revision+' · '+(editable()?'Bearbeiten':'Nur lesen'));}
function conflict(next){latest=next;copy.mode=next.mode;$('sharedRemote').value=next.text;$('sharedConflict').hidden=false;buttons();say('Versionskonflikt: Entwurf erhalten, aktuelle Revision '+next.revision+'.');}
function failed(e){if([401,403,404].includes(e.status))finish('Freigabe beendet, abgelaufen oder kein Zugriff.');else say('Verbindung fehlgeschlagen: Text nicht gespeichert.');}
async function poll(){if(ended||busy||!copy)return;busy=true;try{const next=await get();if(ended)return;if(next.revision!==copy.revision){if(dirty)conflict(next);else accept(next);}else if(next.mode!==copy.mode){copy.mode=next.mode;say('Rolle geändert. '+(editable()?'Bearbeiten':'Nur lesen'));}}catch(e){failed(e);}finally{busy=false;buttons();}}
async function open(){busy=true;try{if(invitation){const r=await api().guestJoin(invitation);invitation=null;if(r.kind!=='office')return finish('Keine WordCraft-Textkopie.');token=r.token;}accept(await get());join.hidden=true;if(ownerId){manage.hidden=false;refreshLinks();}timer=setInterval(poll,4000);}catch(e){failed(e);}finally{busy=false;buttons();}}
draft.addEventListener('input',()=>{dirty=draft.value!==baseText;buttons();if(dirty&&!latest)say('Entwurf lokal · noch nicht geteilt');});
save.addEventListener('click',async()=>{if(!editable()||!dirty||busy||latest)return;busy=true;buttons();const submitted=draft.value;try{const next=await put({text:submitted,baseRevision:copy.revision});if(draft.value===submitted)accept(next);else{copy=next;baseText=next.text;dirty=true;say('Gespeichert; neuer Entwurf bleibt lokal.');}}catch(e){if(e.status===409){try{conflict(await get());}catch(err){failed(err);}}else failed(e);}finally{busy=false;buttons();}});
$('sharedReload').addEventListener('click',()=>{if(!latest)return;$('sharedOld').value=draft.value;$('sharedDraft').hidden=false;accept(latest);});
$('sharedExport').addEventListener('click',()=>{if(!copy)return;const u=URL.createObjectURL(new Blob([draft.value],{type:'text/plain;charset=utf-8'}));let a=document.createElement('a');a.href=u;a.download='WordCraft-Textkopie.txt';a.click();setTimeout(()=>URL.revokeObjectURL(u),1000);});
async function refreshLinks(){if(!ownerId||ended)return;try{const rows=await api().sharedOfficeLinks(ownerId),host=$('sharedLinks');host.replaceChildren();for(const row of rows){const line=document.createElement('p'),b=document.createElement('button');b.type='button';b.textContent='Einladung widerrufen';line.append(document.createTextNode((row.mode==='edit'?'Bearbeiten':'Lesen')+' · '+new Date(row.expiresAt).toLocaleString('de-DE')+' '),b);b.addEventListener('click',async()=>{try{await api().shareRevoke(row.shareId);$('sharedLink').value='';$('sharedLink').hidden=$('sharedCopy').hidden=true;refreshLinks();}catch(e){say(e.message);}});host.append(line);}}catch{say('Einladungen nicht abrufbar.');}}
$('sharedInvite').addEventListener('click',async()=>{if(!ownerId||ended)return;const b=$('sharedInvite');b.disabled=true;try{const r=await api().sharedOfficeInvite(ownerId,{mode:$('sharedRole').value,expiresAt:Date.now()+Number($('sharedExpiry').value)*3600000});globalThis.posthog?.capture('share_link_created',{share_type:'office',mode:$('sharedRole').value});$('sharedLink').value=location.origin+'/shared-office.html#guest='+r.invitationToken;$('sharedLink').hidden=$('sharedCopy').hidden=false;refreshLinks();}catch(e){say(e.message);}finally{b.disabled=false;}});
$('sharedCopy').addEventListener('click',async()=>{try{await navigator.clipboard.writeText($('sharedLink').value);say('Link kopiert.');}catch{$('sharedLink').select();}});
document.addEventListener('visibilitychange',()=>{if(!document.hidden)poll();});
if(ownerId)open();else if(invitation){join.hidden=false;join.addEventListener('click',()=>{join.disabled=true;open();});}else finish('Kein gültiger Textkopie-Link.');
})();
