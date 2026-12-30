import Constants from 'expo-constants';
import type { PbNote } from './types';
import { activate, check, confirmLogout, lock, pendingLogout, session } from './sqlite';

export const API_URL: string = Constants.expoConfig?.extra?.API_URL ?? 'https://federwerk.ponnet.org';

// Antwortzeit der letzten Messung; sie reist mit der naechsten nach /admin.
let lastPing = 0;

async function request<T>(method:string,path:string,body?:unknown,owner = session().owner):Promise<T> {
  const expected = session();
  const headers: Record<string,string> = {'Content-Type':'application/json'};
  // The native cookie jar may outlive SQLite or change independently of it.
  if (path !== 'mobile/redeem') {
    if (!owner) throw new Error('Bitte zuerst das iPad koppeln.');
    headers['X-Federwerk-Account'] = owner;
  }
  const measured = path === 'ping';
  if (measured && lastPing) headers['X-Federwerk-Ping'] = String(lastPing);
  const started = Date.now();
  const res=await fetch(API_URL+'/api/'+path,{
    method,credentials:'include',headers,cache:'no-store',
    body:body===undefined?undefined:JSON.stringify(body)
  });
  if (measured) lastPing = Math.max(1, Date.now() - started);
  const result=await res.json().catch(()=>null);
  check(expected);
  if (!res.ok||!result) throw new Error(result?.error||'Federwerk nicht erreichbar.');
  return result as T;
}

// Serialize cookie-changing requests. An old logout must never clear a new cookie.
let redeeming: Promise<{id:string}> | undefined;
let revoking: Promise<void> | undefined;
export function finishLogout() {
  const pending = pendingLogout();
  if (!pending) return;
  if (!revoking) {
    revoking = (async () => {
      // A pairing response can still set a cookie after the local lock.
      await redeeming?.catch(() => undefined);
      const res = await fetch(API_URL+'/api/auth/logout',{
        method:'POST', credentials:'include', cache:'no-store', headers:{'X-Federwerk-Account':pending}
      });
      // Expired or already replaced cookie. Never retry without the account header.
      if (res.status !== 401 && res.status !== 409 && !(res.ok && (await res.json()).ok === true))
        throw new Error('Abmeldung nicht bestätigt.');
      confirmLogout(pending);
    })().finally(() => { revoking = undefined; });
  }
  return revoking;
}

export async function logout() {
  lock();
  try { await finishLogout(); } catch { /* Retry on launch or before pairing. */ }
}

let pairing = false;
export async function connectDevice(code:string) {
  if (pairing) throw new Error('Kopplung läuft bereits.');
  pairing = true;
  const expected = session();
  try {
    await finishLogout();
    check(expected);
    const {owner} = expected;
    redeeming = request<{id:string}>('POST','mobile/redeem',{code,owner});
    const {id} = await redeeming;
    check(expected);
    if (!id || (owner && owner !== id)) throw new Error('Kopplung nicht bestätigt.');
    const {user} = await request<{user:{id:string}}>('GET','auth/me',undefined,id);
    check(expected);
    if (user?.id !== id) throw new Error('Kopplung nicht bestätigt.');
    activate(id);
  } finally { redeeming = undefined; pairing = false; }
}

export const createNote=(note:PbNote)=>request<PbNote>('POST','mobile/notes',note);
export const createCraftImport=(entry:Record<string,unknown>)=>request('POST','mobile/craft_imports',entry);
export const listNotes=(perPage=50,page=1)=>request<{items:PbNote[]}>('GET','mobile/notes?per_page='+perPage+'&page='+page);
export async function savePushToken(token:string,deviceName:string) {
  await request('POST','mobile/ios_devices',{id:token,device_name:deviceName,device_token:token});
}
export const saveLearningProgress=(body:Record<string,unknown>)=>request('PUT','learn/progress',body);
export async function loadLearningProgress(){
  const {progress}=await request<{progress:Record<string,unknown>|null}>('GET','learn/progress');
  return progress;
}

// Zweimal: die erste Anfrage misst, die zweite liefert den Wert ab.
export async function ping() {
  await request('GET','ping');
  await request('GET','ping');
}

export const currentAccount = () => request<{user:{id:string,email:string}}>('GET','auth/me');
export async function requestAccountDeletion(confirmAccountId:string) {
  const result = await request<{status:string}>('POST','account/deletion-request',{confirmAccountId});
  if (result.status !== 'pending') throw new Error('Löschanfrage nicht bestätigt.');
}
