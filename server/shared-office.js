'use strict';
// An explicit WordCraft plain-text COPY, never the owner's original book.
// Multiple invitations, one shared revision; no automatic overwrite on conflict.
const crypto = require('crypto'), db = require('./db.js'), guestShares = require('./guest-shares.js');
const NOT_FOUND = () => Object.assign(new Error('Gemeinsame Textkopie nicht gefunden.'),{status:404});
const denied = () => Object.assign(new Error('Keine Bearbeitungsberechtigung.'),{status:403});
const bad = message => Object.assign(new Error(message),{status:400});
function text(value){
  if(typeof value!=='string'||Buffer.byteLength(value,'utf8')>512*1024)throw bad('Text maximal 512 KB.');
  return value;
}
function read(id){
  if(typeof id!=='string'||!/^ow_[a-f0-9]{32}$/.test(id))throw NOT_FOUND();
  const row=db.social().prepare('SELECT * FROM shared_office_documents WHERE copy_id=?').get(id);
  if(!row)throw NOT_FOUND();return row;
}
function owned(ownerId,id){const r=read(id);if(r.owner_id!==ownerId)throw NOT_FOUND();return r;}
const view=(r,mode)=>({id:r.copy_id,title:r.title,text:r.text_content,revision:r.revision,updatedAt:r.updated_at,mode});
const linkInput=(r,i)=>({bookId:r.book_id,title:r.title,ownerName:i?.ownerName,pageId:'wordcraft-text',mode:i?.mode,expiresAt:i?.expiresAt,snapshot:''});
function create(ownerId,input){
  if(typeof input?.bookId!=='string'||!input.bookId||input.bookId.length>64)throw bad('Dokument erforderlich.');
  const content=text(input?.text),title=String(input?.title||'Gemeinsamer WordCraft-Text').slice(0,160);
  const id='ow_'+crypto.randomBytes(16).toString('hex');
  const invitation=guestShares.create(ownerId,linkInput({book_id:input.bookId,title},input),null,{id,initial:{text:content}});
  return {copy:view(owned(ownerId,id),'edit'),...invitation};
}
function invite(ownerId,id,input){return guestShares.create(ownerId,linkInput(owned(ownerId,id),input),null,{id});}
function list(ownerId,bookId){
  const args=bookId?[ownerId,bookId]:[ownerId];
  return db.social().prepare(`SELECT copy_id,book_id,title,revision,updated_at FROM shared_office_documents
    WHERE owner_id=? ${bookId?'AND book_id=?':''} ORDER BY updated_at DESC LIMIT 100`).all(...args)
   .map(r=>({id:r.copy_id,bookId:r.book_id,title:r.title,revision:r.revision,updatedAt:r.updated_at}));
}
function links(ownerId,id){
  owned(ownerId,id);const now=Date.now();
  return db.social().prepare(`SELECT s.share_id AS shareId,s.mode,i.mode AS invitedMode,s.expires_at AS shareExpires,
    i.expires_at AS inviteExpires,s.revoked FROM shared_office_links l JOIN shares s ON l.share_id=s.share_id
    JOIN guest_invites i ON i.share_id=l.share_id WHERE l.copy_id=? AND s.revoked=0
    AND i.expires_at>? AND (s.expires_at IS NULL OR s.expires_at>?) LIMIT 1000`).all(id,now,now)
    .map(r=>({shareId:r.shareId,mode:r.mode==='edit'&&r.invitedMode==='edit'?'edit':'read',expiresAt:Math.min(r.shareExpires||r.inviteExpires,r.inviteExpires)}));
}
function guestRow(g){if(g.kind!=='office')throw denied();const l=db.social().prepare('SELECT copy_id FROM shared_office_links WHERE share_id=?').get(g.share.shareId);if(!l)throw denied();return read(l.copy_id);}
const getOwner=(ownerId,id)=>view(owned(ownerId,id),'edit');
const getGuest=g=>view(guestRow(g),g.share.mode);
// One statement guards revision and permission (including expiry/revocation)
// so simultaneous writers cannot silently overwrite one another.
const scopeGuest=`EXISTS (SELECT 1 FROM shared_office_links l JOIN shares s ON s.share_id=l.share_id
 JOIN guest_invites i ON i.share_id=l.share_id JOIN guest_sessions gs ON gs.invite_hash=i.token_hash
 WHERE l.copy_id=shared_office_documents.copy_id AND l.share_id=? AND gs.guest_id=? AND s.revoked=0
 AND s.mode='edit' AND i.mode='edit' AND gs.expires_at>? AND i.expires_at>? AND (s.expires_at IS NULL OR s.expires_at>?))`;
function save(row,input,mode,g){
  if(mode!=='edit')throw denied();
  const value=text(input?.text),base=input?.baseRevision;
  if(!Number.isSafeInteger(base)||base<1)throw bad('Basisrevision erforderlich.');
  const d=db.social(),now=Date.now(),scope=g?scopeGuest:'owner_id=?',args=g?[g.share.shareId,g.id,now,now,now]:[row.owner_id];
  const result=d.prepare(`UPDATE shared_office_documents SET text_content=?,revision=revision+1,updated_at=?
     WHERE copy_id=? AND revision=? AND ${scope}`).run(value,now,row.copy_id,base,...args);
  if(result.changes!==1){
    if(g&&!d.prepare(`SELECT 1 FROM shared_office_documents WHERE copy_id=? AND ${scope}`).get(row.copy_id,...args))throw denied();
    throw Object.assign(new Error('Versionskonflikt. Der Text wurde nicht gespeichert.'),{status:409});
  }
  return view(read(row.copy_id),mode);
}
const saveOwner=(ownerId,id,input)=>save(owned(ownerId,id),input,'edit',null);
const saveGuest=(g,input)=>save(guestRow(g),input,g.share.mode,g);
module.exports={create,invite,list,links,getOwner,getGuest,saveOwner,saveGuest};
