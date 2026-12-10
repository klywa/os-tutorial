import type {BrowserDirectory} from './fileNotes';
import type {KnowledgeBundleDirectory,KnowledgeBundleHandle} from './knowledgeNoteBundle';

export type NoteDirectorySource={kind:'workspace'}|{kind:'bundle';handle:KnowledgeBundleDirectory}|{kind:'repository';handle:BrowserDirectory};
export type OpenedNote={id:string;name:string;title:string;noteId:string;directory?:NoteDirectorySource;handle?:KnowledgeBundleHandle};
type FilePreferences={directory?:NoteDirectorySource;history:OpenedNote[]};

let database:Promise<IDBDatabase|null>|undefined;
let writes=Promise.resolve();
const memory=new Map<string,FilePreferences>();
const storeName='preferences';

function db(){
 return database??=new Promise(resolve=>{
  try{
   const request=indexedDB.open('wxq.file-notes',1);
   request.onupgradeneeded=()=>request.result.createObjectStore(storeName);
   request.onsuccess=()=>resolve(request.result);
   request.onerror=request.onblocked=()=>resolve(null);
  }catch{resolve(null);}
 });
}

type Comparable={isSameEntry?(other:object):Promise<boolean>};
export async function sameFileHandle(a:object|undefined,b:object|undefined){
 if(!a||!b)return false;
 if(a===b)return true;
 try{return await (a as Comparable).isSameEntry?.(b)??false;}catch{return false;}
}

async function sameDirectory(a:NoteDirectorySource|undefined,b:NoteDirectorySource|undefined){
 if(!a||!b||a.kind!==b.kind)return false;
 return a.kind==='workspace'||(b.kind!=='workspace'&&await sameFileHandle(a.handle,b.handle));
}

export async function addOpenedNote(history:OpenedNote[],opened:OpenedNote){
 const known=await Promise.all(history.map(async row=>row.id===opened.id||row.noteId===opened.noteId&&row.name===opened.name&&
  (await sameFileHandle(row.handle,opened.handle)||await sameDirectory(row.directory,opened.directory)||
   (!row.directory&&!opened.directory&&!row.handle&&!opened.handle))));
 const previous=history[known.indexOf(true)];
 return [{...opened,id:previous?.id??opened.id,directory:opened.directory??previous?.directory,handle:opened.handle??previous?.handle},
  ...history.filter((_,index)=>!known[index])];
}

export async function fileNotePreferences(key:string):Promise<FilePreferences>{
 if(memory.has(key))return memory.get(key)!;
 const database=await db();
 if(!database)return {history:[]};
 return new Promise(resolve=>{
  try{
   const request=database.transaction(storeName).objectStore(storeName).get(key);
   request.onsuccess=()=>resolve(request.result??{history:[]});
   request.onerror=()=>resolve({history:[]});
  }catch{resolve({history:[]});}
 });
}

function update(key:string,change:(current:FilePreferences)=>FilePreferences|Promise<FilePreferences>){
 async function commit(){
  const next=await change(await fileNotePreferences(key));
  const database=await db();
  const saved=database&&await new Promise<boolean>(resolve=>{
   try{
    const transaction=database.transaction(storeName,'readwrite');
    transaction.oncomplete=()=>resolve(true);
    transaction.onerror=transaction.onabort=()=>resolve(false);
    transaction.objectStore(storeName).put(next,key);
   }catch{resolve(false);}
  });
  if(saved)memory.delete(key);else memory.set(key,next);
  return next;
 }
 const result=writes.then(async()=>{
  if(globalThis.navigator?.locks)return await navigator.locks.request('wxq-file-notes:'+key,commit);
  return commit();
 });
 writes=result.then(()=>undefined,()=>undefined);
 return result;
}

export const rememberNoteDirectory=(key:string,directory:NoteDirectorySource)=>
 update(key,current=>({...current,directory}));
export const rememberOpenedNote=(key:string,note:OpenedNote)=>
 update(key,async current=>({...current,history:await addOpenedNote(current.history,note)}));
export const renameOpenedNote=(key:string,previousName:string,note:OpenedNote)=>
 update(key,async current=>{
  const matches=await Promise.all(current.history.map(async row=>row.name===previousName&&
   row.noteId===note.noteId&&await sameDirectory(row.directory,note.directory)));
  const previous=current.history[matches.indexOf(true)];
  const history=await addOpenedNote(current.history.filter((_,index)=>!matches[index]),
   {...note,id:previous?.id??note.id});
  return {...current,history};
 });
