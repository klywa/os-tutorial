import {useEffect,useRef,useState} from 'react';
import {api} from './model';
import {activeWorkspace,cachedEntry,cachedGet,forgetMissingNotes,putCached} from './readerCache';
import {filterLibraryNotes,librarySeasons,mergeLibraryRows,restoreNoteSelection,type NoteModeFilter,type NoteSeasonFilter} from './directoryModel';
import {currentSeason,pathForSeason,type Season} from './seasons';
import {fileNoteCardSeason} from './fileNoteReading';
import type {Note,Options,ReadingDocument} from './types';
export type Catalog={workspace_id:string;format:number;revision:string;ready:boolean;notes:Note[]};
const empty:Options={entities:[],factions:[],sections:{}};
function notePath(id:string,suffix:string,player?:string,season=currentSeason()){
 return pathForSeason('notes/'+encodeURIComponent(id)+suffix+(player?'?player='+encodeURIComponent(player):''),season);
}
export const detailPath=(id:string,player?:string,season?:Season)=>notePath(id,'',player,season);
export const readingPath=(id:string,player?:string,season?:Season)=>notePath(id,'/reading',player,season);
export function useReaderLoader({selected,player,dirty,onSelect,lineupsOnly=false,freshOnly=false,seasonScope=currentSeason(),mode=''}:{selected:string;player?:string;dirty:boolean;onSelect:(id:string)=>void;lineupsOnly?:boolean;freshOnly?:boolean;seasonScope?:NoteSeasonFilter;mode?:NoteModeFilter}){
 const season=currentSeason();
 const preferredSeason=seasonScope==='all'?season:seasonScope;
 const [notes,setNotes]=useState<Note[]>([]),[options,setOptions]=useState<Options>(empty),[detail,setDetail]=useState<Note>(),[reader,setReader]=useState<ReadingDocument|null>(null);
 const [loading,setLoading]=useState(true),[error,setError]=useState(''),[readerError,setReaderError]=useState(''),[verified,setVerified]=useState(false),[checking,setChecking]=useState(true),[ready,setReady]=useState(false),[pending,setPending]=useState(false),[catalogRevision,setCatalogRevision]=useState('');
 const preparedScope=useRef<{scope:string;note:Note;view:ReadingDocument}|null>(null);
 const acceptedScope=useRef<{scope:string;note:Note}|null>(null),acceptedGeneration=useRef(0);
 const catalogKey=useRef('');
 const [catalogEpoch,bumpCatalog]=useState(0),[noteEpoch,bumpNote]=useState(0),[workspace,setWorkspace]=useState(activeWorkspace);
 const [loadedScope,setLoadedScope]=useState<NoteSeasonFilter>();
 const dirtyRef=useRef(dirty),selectedRef=useRef(selected),selectRef=useRef(onSelect),detailRef=useRef(detail),freshCatalog=useRef(false),scopeRef=useRef(''),workspaceRef=useRef(workspace),verifiedRef=useRef(verified);
 dirtyRef.current=dirty;selectedRef.current=selected;selectRef.current=onSelect;detailRef.current=detail;workspaceRef.current=workspace;verifiedRef.current=verified;
 useEffect(()=>{let live=true;let appliedFresh=false;const controller=new AbortController();
  const scopedSeasons=librarySeasons(seasonScope,season);
  const catalogPaths=scopedSeasons.map(value=>pathForSeason('notes/catalog',value));
  const optionsPaths=scopedSeasons.map(value=>pathForSeason('options',value));
  function apply(catalogs:Catalog[],fresh:boolean){if(!live||catalogs.some(cat=>!cat||!Array.isArray(cat.notes)||typeof cat.workspace_id!=='string')||(!fresh&&appliedFresh))return;
   const first=catalogs[0];
   if(catalogs.some(cat=>cat.workspace_id!==first.workspace_id))throw Error('工作区正在更新，请重试');
   const cat={...first,notes:mergeLibraryRows(catalogs.map(cat=>cat.notes),note=>note.id),ready:catalogs.every(cat=>cat.ready),revision:JSON.stringify(catalogs.map(cat=>cat.revision))};
   if(fresh&&workspaceRef.current&&workspaceRef.current!==cat.workspace_id&&dirtyRef.current){setVerified(false);setPending(true);setError('工作区已变化；现有草稿保留，请取消或导出草稿后重试。');return;}if(fresh)freshCatalog.current=true;
   if(fresh)appliedFresh=true;
   setWorkspace(cat.workspace_id);setCatalogRevision(cat.revision);setReady(cat.ready);setLoadedScope(seasonScope);setLoading(false);
   const key=JSON.stringify([seasonScope,cat.workspace_id,cat.revision,cat.ready]);
   if(catalogKey.current!==key){catalogKey.current=key;setNotes(cat.notes);}
   if(fresh)void forgetMissingNotes(new Set(cat.notes.map(n=>n.id)),cat.workspace_id,seasonScope);
  }
  function applyOptions(scoped:Options[]){if(live)setOptions({...scoped[0],entities:mergeLibraryRows(scoped.map(row=>row.entities),entity=>entity.id),factions:mergeLibraryRows(scoped.map(row=>row.factions),entity=>entity.id)});}
  if(!freshOnly&&!freshCatalog.current){
   void Promise.all(catalogPaths.map(path=>cachedEntry<Catalog>(path))).then(rows=>{if(rows.every(row=>row!==null))apply(rows.map(row=>row!.value),false);}).catch(()=>{});
   void Promise.all(optionsPaths.map(path=>cachedEntry<Options>(path))).then(rows=>{if(!appliedFresh&&rows.every(row=>row!==null))applyOptions(rows.map(row=>row!.value));});
  }
  const refresh=async()=>{try{const scoped=await Promise.all(catalogPaths.map(path=>cachedGet<Catalog>(path,{signal:controller.signal})));if(!live)return;apply(scoped,true);setError('');void Promise.all(optionsPaths.map(path=>cachedGet<Options>(path,{workspace:scoped[0].workspace_id,signal:controller.signal}))).then(applyOptions).catch(()=>{});}catch(e){if(live&&!controller.signal.aborted){setError((e as Error).message);setLoading(false);}}};
  void refresh();const timer=setInterval(()=>void refresh(),15000);
  return()=>{live=false;controller.abort();clearInterval(timer);};
 },[catalogEpoch,seasonScope,season,freshOnly]);
 useEffect(()=>{if(!ready&&!loading&&!error){const timer=setTimeout(()=>bumpCatalog(n=>n+1),1000);return()=>clearTimeout(timer);}},[ready,loading,error,catalogEpoch]);
 const inScope=loadedScope===seasonScope;
 const libraryNotes=filterLibraryNotes(notes,seasonScope,mode);
 useEffect(()=>{
  if(!inScope||dirty)return;
  const next=restoreNoteSelection(lineupsOnly?libraryNotes.filter(n=>n.type==='lineup'):libraryNotes,selected,player);
  if(next!==selected)selectRef.current(next);
 },[notes,inScope,seasonScope,mode,lineupsOnly,dirty,selected,player]);
 const selectedRow=inScope?(libraryNotes.find(n=>n.id===selected)??(dirty&&detail?.id===selected?detail:undefined)):undefined;
 const noteSeason=selectedRow?fileNoteCardSeason(selectedRow,preferredSeason):preferredSeason;
 const readable=!!selectedRow||(!freshOnly&&loadedScope===undefined&&seasonScope===season);
 useEffect(()=>{if(!selected||!readable){setDetail(undefined);setReader(null);setChecking(false);return;}let live=true;const controller=new AbortController();const detailUrl=detailPath(selected,player,noteSeason),viewPath=readingPath(selected,player,noteSeason);let networkDone=false;
  const previous=detailRef.current;const scope=workspace+'|'+noteSeason+'|'+selected+'|'+(player??'');const same=previous?.id===selected&&scopeRef.current===scope;scopeRef.current=scope;
  const prepared=preparedScope.current?.scope===scope?preparedScope.current:null;preparedScope.current=null;
  let accepted=acceptedScope.current?.scope===scope?acceptedScope.current:null;acceptedScope.current=null;
  const generation=acceptedGeneration.current;
  if(prepared){setDetail(prepared.note);setReader(prepared.view);setVerified(true);}
  if(!same&&!prepared){setDetail(undefined);setReader(null);setVerified(false);}setChecking(!prepared);setReaderError('');setPending(false);
  if(prepared)networkDone=true;
  if(!prepared&&!accepted)void Promise.all([cachedEntry<Note>(detailUrl,workspace),cachedEntry<ReadingDocument>(viewPath,workspace)]).then(([n,v])=>{if(!live||generation!==acceptedGeneration.current||networkDone||dirtyRef.current)return;if(n?.value?.id&&v?.value?.note_id===n.value.id&&v.value.revision===n.value.revision&&Array.isArray(v.value.sections)){setDetail(n.value);setReader(v.value);setVerified(false);}});
  let inFlight=false;
  const refresh=async()=>{if(inFlight)return;inFlight=true;const saved=accepted;accepted=null;try{let [note,view]=await Promise.all([saved?Promise.resolve(saved.note):cachedGet<Note>(detailUrl,{workspace,signal:controller.signal}),cachedGet<ReadingDocument>(viewPath,{workspace,signal:controller.signal})]);if(note.revision!==view.revision){[note,view]=await Promise.all([cachedGet<Note>(detailUrl,{workspace,signal:controller.signal}),cachedGet<ReadingDocument>(viewPath,{workspace,signal:controller.signal})]);}
   if(!live||generation!==acceptedGeneration.current)return;networkDone=true;if(workspace&&activeWorkspace()&&workspace!==activeWorkspace())throw new Error('工作区已变化，草稿已保留');if(note.revision!==view.revision)throw new Error('笔记正在更新，请重试');
   if(dirtyRef.current){if(note.revision!==detailRef.current?.revision)setPending(true);setVerified(true);return;}
   setDetail(current=>same&&current?.id===note.id&&current.revision===note.revision?current:note);
   setReader(current=>current?.note_id===view.note_id&&current.revision===view.revision&&current.player===view.player?current:view);
   setVerified(true);setReaderError('');
  }catch(e){if(live&&generation===acceptedGeneration.current&&!controller.signal.aborted){networkDone=true;setVerified(false);setReaderError((e as Error).message+'；缓存可继续阅读，确认最新版本后可编辑。');}}finally{inFlight=false;if(live&&generation===acceptedGeneration.current)setChecking(false);}};
  if(!prepared)void refresh();const timer=setInterval(()=>{void api<{revision:string}>(notePath(selected,'/revision',undefined,noteSeason)).then(row=>{if(!live)return;if(row.revision!==detailRef.current?.revision){if(dirtyRef.current)setPending(true);else void refresh();}else if(!verifiedRef.current){void refresh();}else{setReaderError('');}}).catch(()=>{if(live){setVerified(false);setReaderError('连接中断，缓存可继续阅读；请重试后编辑。');}});},3000);
  return()=>{live=false;controller.abort();clearInterval(timer);};
 },[selected,player,workspace,noteEpoch,readable,noteSeason]);
 useEffect(()=>{const saved=(event:Event)=>{const detail=(event as CustomEvent<{noteId:string;revision:string}>).detail;const latest=acceptedScope.current?.note??detailRef.current;if(detail&&detail.noteId===latest?.id&&detail.revision===latest?.revision)return;bumpCatalog(n=>n+1);if(!detail||detail.noteId===selectedRef.current)bumpNote(n=>n+1);};window.addEventListener('wxq:knowledge-saved',saved);return()=>window.removeEventListener('wxq:knowledge-saved',saved);},[]);
 useEffect(()=>{if(!dirty&&pending){bumpCatalog(n=>n+1);bumpNote(n=>n+1);}},[dirty,pending]);
 function accept(note:Note){
  const selectedPlayer=note.id===selected?player:undefined;
  const acceptedSeason=fileNoteCardSeason(note,preferredSeason);
  const scope=workspace+'|'+acceptedSeason+'|'+note.id+'|'+(selectedPlayer??'');
  acceptedGeneration.current++;acceptedScope.current={scope,note};
  if(detailRef.current?.id!==note.id){scopeRef.current=scope;detailRef.current=note;setDetail(note);}
  setVerified(false);setPending(false);
  setNotes(rows=>rows.some(n=>n.id===note.id)?rows.map(n=>n.id===note.id?note:n):[...rows,note]);
  void putCached(detailPath(note.id,selectedPlayer,acceptedSeason),note,workspace);
  bumpNote(n=>n+1);bumpCatalog(n=>n+1);
 }
 function acceptLocation(note:Note,view:ReadingDocument,targetPlayer?:string){
  const acceptedSeason=fileNoteCardSeason(note,preferredSeason);
  const scope=workspace+'|'+acceptedSeason+'|'+note.id+'|'+(targetPlayer??'');
  preparedScope.current={scope,note,view};bumpNote(n=>n+1);
  scopeRef.current=scope;detailRef.current=note;setDetail(note);setReader(view);setVerified(true);setChecking(false);setPending(false);setReaderError('');
  setNotes(rows=>rows.some(n=>n.id===note.id)?rows.map(n=>n.id===note.id?note:n):[...rows,note]);
  void putCached(detailPath(note.id,targetPlayer,acceptedSeason),note,workspace);void putCached(readingPath(note.id,targetPlayer,acceptedSeason),view,workspace);
 }
 return {acceptLocation,notes:inScope?libraryNotes:[],allNotes:notes,setNotes,options,detail:readable?detail:undefined,reader:readable?reader:null,setReader,loading:loading||(!inScope&&!error),error,readerError,verified,checking,ready:ready&&inScope,pending,workspace,catalogRevision,noteSeason,reload:()=>{bumpCatalog(n=>n+1);bumpNote(n=>n+1);},accept};
}
