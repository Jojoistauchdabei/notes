import Constants from 'expo-constants';
import type { PbNote } from './types';
import { query,run } from './sqlite';

export const API_URL: string = Constants.expoConfig?.extra?.API_URL ?? 'https://federwerk.ponnet.org';

async function request<T>(method:string,path:string,body?:unknown):Promise<T> {
  const res=await fetch(API_URL+'/api/'+path,{
    method,credentials:'include',headers:{'Content-Type':'application/json'},
    body:body===undefined?undefined:JSON.stringify(body)
  });
  const result=await res.json().catch(()=>null);
  if (!res.ok||!result) throw new Error(result?.error||'Federwerk nicht erreichbar.');
  return result as T;
}

export async function connectDevice(code:string) {
  await run('CREATE TABLE IF NOT EXISTS device_owner (slot INTEGER PRIMARY KEY, user_id TEXT NOT NULL)',[]);
  const [owner]=await query<{user_id:string}>('SELECT user_id FROM device_owner WHERE slot=1');
  const {id}=await request<{id:string}>('POST','mobile/redeem',{code,owner:owner?.user_id});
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
