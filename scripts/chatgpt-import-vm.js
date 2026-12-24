'use strict';
// Run as the Federwerk service account on your own personal VM, after
// stopping the service. Import only a protected registration file created
// by the local Federwerk client after successful authorization.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const db = require('../server/db');
const auth = require('../server/auth');
function fail(message) { console.error(message); process.exitCode = 1; }
function main() {
  const [file, replace] = process.argv.slice(2);
  const ownerId = process.env.FW_CHATGPT_OWNER_ID;
  if (process.env.FW_CHATGPT_MODE !== 'personal-vm' || !ownerId ||
      !auth.getUser(ownerId) || !file || (replace && replace !== '--replace')) {
    return fail('Nur persönliche VM: FW_CHATGPT_MODE=personal-vm, vorhandene FW_CHATGPT_OWNER_ID und geschützte Quelldatei erforderlich.');
  }
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || (stat.mode & 0o077) || stat.size > 256 * 1024) return fail('Quelldatei muss regulär, geschützt (0600) und klein sein.');
  const source = JSON.parse(fs.readFileSync(file, 'utf8'));
  const {client_id, sub, grant} = source;
  if (source.importedForVm || !/^oaiapp_[A-Za-z0-9_-]+$/.test(client_id || '') ||
      typeof sub !== 'string' || !sub || !grant ||
      !String(grant.scope).split(' ').includes('chatgpt.tokens.use.direct') ||
      ![grant.access_token, grant.refresh_token, grant.id_token].every(v => typeof v === 'string' && v.length) ||
      !Number.isFinite(grant.expires)) return fail('Keine validierte, lokal erstellte ChatGPT-Plannutzungsregistrierung.');
  const dir = path.join(db.DATA_DIR,'chatgpt');
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  if ((fs.statSync(dir).mode & 0o077) !== 0) return fail('Zielverzeichnis muss Modus 0700 haben.');
  const destination = path.join(dir,crypto.createHash('sha256').update(ownerId).digest('base64url'));
  if (fs.existsSync(destination)) {
    const current=JSON.parse(fs.readFileSync(destination,'utf8'));
    if (replace !== '--replace') return fail('Zielregistrierung existiert. Kein Überschreiben ohne --replace.');
    if (current.client_id !== client_id || current.sub !== sub) return fail('Abweichende Registrierung oder Identität – kein Überschreiben.');
  }
  const host=path.join(dir,'host');
  if (!fs.existsSync(host)) fs.writeFileSync(host,JSON.stringify('urn:uuid:'+crypto.randomUUID()),{mode:0o600,flag:'wx'});
  const tmp=destination+'.'+crypto.randomBytes(16).toString('hex');
  fs.writeFileSync(tmp,JSON.stringify({client_id,sub,connection:crypto.randomBytes(32).toString('base64url'),grant,importedForVm:true}),{mode:0o600,flag:'wx'});
  fs.renameSync(tmp,destination);
  console.log('Registrierung für das konfigurierte Besitzer-Konto importiert. Lokale Quelle nicht weiter verwenden und VM allein erneuern lassen.');
}
try { main(); } catch { fail('Import fehlgeschlagen. Prüfe Dateirechte und Konfiguration. Keine Zugangsdaten ausgegeben.'); }
