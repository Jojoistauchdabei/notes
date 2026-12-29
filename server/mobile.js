'use strict';
const crypto=require('node:crypto');
const db=require('./db');
const codes=new Map();
function pair(user) {
  for (const [k,v] of codes) if (v.until<Date.now() || v.user===user) codes.delete(k);
  const code=crypto.randomBytes(9).toString('hex');
  codes.set(code,{user,until:Date.now()+300000});
  return {code};
}
function dropCodes(user) {
  for (const [k,v] of codes) if (v.user===user) codes.delete(k);
}
function redeem(input) {
  const code=String(input||'').trim().toLowerCase();
  const entry=codes.get(code);
  codes.delete(code);
  if (!entry || entry.until<Date.now()) throw Object.assign(new Error('Code ungültig oder abgelaufen.'),{status:401});
  return entry.user;
}
function records(user,kind,id,method,query,body) {
  const sql=db.docs(user);
  sql.exec('CREATE TABLE IF NOT EXISTS mobile_records(kind TEXT, id TEXT, body TEXT NOT NULL, PRIMARY KEY(kind,id)) STRICT');
  if (method==='GET') {
    const limit=Math.min(100,Math.max(1,parseInt(query.get('per_page'),10)||50));
    const offset=Math.max(0,(parseInt(query.get('page'),10)||1)-1)*limit;
    return {items:sql.prepare('SELECT body FROM mobile_records WHERE kind=? ORDER BY rowid DESC LIMIT ? OFFSET ?').all(kind,limit,offset).map(r=>JSON.parse(r.body))};
  }
  if (method==='DELETE' && id) {
    sql.prepare('DELETE FROM mobile_records WHERE kind=? AND id=?').run(kind,id);
    return {ok:true};
  }
  if (!['POST','PATCH','PUT'].includes(method)||!body||typeof body!=='object'||Array.isArray(body))
    throw Object.assign(new Error('Ungültige Daten.'),{status:400});
  id=id||String(body.id||crypto.randomUUID());
  if (id.length>200) throw Object.assign(new Error('Ungültige ID.'),{status:400});
  const old=sql.prepare('SELECT body FROM mobile_records WHERE kind=? AND id=?').get(kind,id);
  if (!old&&method==='PATCH') throw Object.assign(new Error('Notiz fehlt.'),{status:404});
  const previous=old?JSON.parse(old.body):{};
  const now=new Date().toISOString();
  const item={...previous,...body,id,created:previous.created||body.created||now,updated:now};
  sql.prepare('INSERT INTO mobile_records VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET body=excluded.body').run(kind,id,JSON.stringify(item));
  return item;
}
module.exports={pair,redeem,dropCodes,records};
