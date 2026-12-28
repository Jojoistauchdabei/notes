import Constants from 'expo-constants';
import type { PbNote } from './types';
import { query,run } from './sqlite';

export const API_URL: string = Constants.expoConfig?.extra?.API_URL ?? 'https://federwerk.ponnet.org';

async function deviceOwner() {
  const [owner] = await query<{user_id:string}>('SELECT user_id FROM device_owner WHERE slot=1');
  return owner?.user_id;
}

async function request<T>(method:string,path:string,body?:unknown):Promise<T> {
  const headers: Record<string,string> = {'Content-Type':'application/json'};
  // The native cookie jar may outlive SQLite or change independently of it.
  if (path !== 'mobile/redeem') {
    const owner = await deviceOwner();
    if (!owner) throw new Error('Bitte zuerst das iPad koppeln.');
    headers['X-Federwerk-Account'] = owner;
  }
  const res=await fetch(API_URL+'/api/'+path,{
    method,credentials:'include',headers,cache:'no-store',
    body:body===undefined?undefined:JSON.stringify(body)
  });
  const result=await res.json().catch(()=>null);
  if (!res.ok||!result) throw new Error(result?.error||'Federwerk nicht erreichbar.');
  return result as T;
}

export async function connectDevice(code:string) {
  const owner = await deviceOwner();
  const {id}=await request<{id:string}>('POST','mobile/redeem',{code,owner});
  if (!id || (owner && owner !== id)) throw new Error('Kopplung nicht bestätigt.');
  if (!owner) {
    await run('INSERT INTO sync_queue (op,note_id,payload) SELECT ?,id,json_object(?,title,?,starred,?,image_data,?,created) FROM notes WHERE deleted=0 AND NOT EXISTS (SELECT 1 FROM sync_queue WHERE note_id=notes.id AND op IN (?,?))',
      ['create','title','starred','image_data','created','create','delete']);
    await run('INSERT INTO device_owner VALUES (1,?)',[id]);
  }
}
export const createNote=(note:PbNote)=>request<PbNote>('POST','mobile/notes',note);
export const createCraftImport=(entry:Record<string,unknown>)=>request('POST','mobile/craft_imports',entry);
export const updateNote=(id:string,patch:Partial<PbNote>)=>request<PbNote>('PATCH','mobile/notes/'+encodeURIComponent(id),patch);
export const deleteNote=(id:string)=>request('DELETE','mobile/notes/'+encodeURIComponent(id));
export const listNotes=(perPage=50,page=1)=>request<{items:PbNote[]}>('GET','mobile/notes?per_page='+perPage+'&page='+page);
export async function savePushToken(token:string,deviceName:string) {
  await request('POST','mobile/ios_devices',{id:token,device_name:deviceName,device_token:token});
}
export const saveLearningProgress=(body:Record<string,unknown>)=>request('PUT','learn/progress',body);
export async function listLearningProgress(){
  const {progress}=await request<{progress:Record<string,unknown>|null}>('GET','learn/progress');
  return {items:progress?[progress]:[]};
}

export const currentAccount = () => request<{user:{id:string,email:string}}>('GET','auth/me');
export async function requestAccountDeletion(confirmAccountId:string) {
  const result = await request<{status:string}>('POST','account/deletion-request',{confirmAccountId});
  if (result.status !== 'pending') throw new Error('Löschanfrage nicht bestätigt.');
}
