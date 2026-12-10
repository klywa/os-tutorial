import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {CardProvider,ReadingCards,EntityScope,useCards} from './EntityCards';
import {FileNotesRepository,fileNoteView,type BrowserDirectory,type FileNote,type FileNoteDraft} from './fileNotes';
import JsonReading,{type JsonReadingOptions} from './JsonReading';
import {fileNoteCardSeason,fileNoteReading} from './fileNoteReading';
import LineupOverview from './LineupOverview';
import NoteSubtitle from './NoteSubtitle';
import NoteQuickPanel,{NotePhaseNavigation,quickSections} from './NoteNavigation';
import Reading from './ReadingBody';
import FloatingDocumentNote from './FloatingDocumentNote';
import NoteDirectory from './NoteDirectory';
import {filterLibraryNotes,mergeLibraryRows,type NoteModeFilter,type NoteSeasonFilter} from './directoryModel';
import {StructuredFields} from './StructuredEditor';
import {FileReviewProvider} from './NoteReview';
import {KnowledgeTraceDialog} from './KnowledgeTraceDialog';
import {LocalFileFeedback} from './TemplateFeedback';
import {useAuth} from './auth';
import {bundleNoteEntry,downloadDirectoryNoteCopy,downloadKnowledgeJson,isFileWriteDenied,KnowledgeNoteBundle,knowledgeDirectoryPicker,knowledgeNodeTrace,knowledgeOverviewTrace,readKnowledgeDirectoryFile,submitKnowledgeBundle,workspaceWorkflowDirectory,type BundleNote,type BundleProposalResult,type KnowledgeBundleDirectory,type KnowledgeBundleHandle} from './knowledgeNoteBundle';
import type {Season} from './seasons';
import type {Entity,KnowledgeDocument,KnowledgeNode,Note,ReadingDocument} from './types';
import {fileNotePreferences,rememberNoteDirectory,rememberOpenedNote,renameOpenedNote,sameFileHandle,type NoteDirectorySource,type OpenedNote} from './fileNoteHistory';
import './fileNotes.css';

type Position={selected:string;query:string;scroll:Record<string,number>};
type BundleDirectorySource=Exclude<NoteDirectorySource,{kind:'repository'}>;
type BundleFolder={source:BundleDirectorySource;directory:KnowledgeBundleDirectory;files:KnowledgeBundleHandle[]};
export type FileNotesState={repo?:FileNotesRepository;bundle?:KnowledgeNoteBundle;
 activeDirectory?:NoteDirectorySource;activeHandle?:KnowledgeBundleHandle;positions:Partial<Record<NoteSeasonFilter,Position>>};
type Props={season:Season;seasonScope:NoteSeasonFilter;gameMode:NoteModeFilter;state:FileNotesState;entities:Entity[];canPropose:boolean;openProposals:(ids:string[])=>void;mobile:boolean;directoryOpen:boolean;closeDirectory:()=>void;onDirty:(value:boolean)=>void;onDocumentNoteDirty:(value:boolean)=>void;onBusy:(value:boolean)=>void;allowLeave:()=>boolean};

function FileQuickPanel({note,entries,entities,reading,section,onSection,opponent,onOpponent}:{note:Note;entries:Pick<Note,'type'|'title'|'id'>[];entities:Entity[];reading:ReadingDocument['sections'];section:string;onSection:(section:string)=>void;opponent:string;onOpponent:(id:string)=>void}){
 const cards=useCards();
 const opponents=useMemo(()=>{
  const choices=new Map(entities.filter(entity=>entity.category==='heroes'||entity.category==='lineup').map(entity=>[entity.id,entity]));
  for(const card of cards)if(card.category==='heroes'&&!choices.has(card.id))choices.set(card.id,{id:card.id,name:card.name,properties:{type:card.awakened?9:undefined}});
  for(const row of entries)if(row.type==='lineup')choices.set(row.id,{id:row.id,name:row.title});
  for(const matchup of note.meta?.matchups??[])if(!choices.has(matchup.target))choices.set(matchup.target,{id:matchup.target,name:matchup.target.replace(/^pending:/,'')});
  return [...choices.values()];
 },[cards,entities,entries,note]);
 const generalSection=['克制手段','制敌手段','对局威胁与应对'].find(title=>reading.some(chapter=>chapter.title===title));
 return <EntityScope references={note.entities}><NoteQuickPanel sections={quickSections(reading)} section={section} onSection={onSection} opponent={opponents.some(entity=>entity.id===opponent)?opponent:''} onOpponent={onOpponent} opponents={opponents} matchups={note.meta?.matchups} generalSection={generalSection}/></EntityScope>;
}

async function listBundleFolder(source:BundleDirectorySource,directory:KnowledgeBundleDirectory):Promise<BundleFolder>{
 const files:KnowledgeBundleHandle[]=[];
 for await(const entry of directory.values()){
  if('getFile' in entry&&/\.json$/i.test(entry.name)&&!/(?:-detail|\.meta)\.json$/i.test(entry.name)&&entry.name!=='pending-browser-note-save.json')files.push(entry);
 }
 files.sort((a,b)=>a.name.localeCompare(b.name,'zh-CN',{numeric:true}));
 return {source,directory,files};
}

export default function FileNotes({season,seasonScope,gameMode,state,entities,canPropose,openProposals,mobile,directoryOpen,closeDirectory,onDirty,onDocumentNoteDirty,onBusy,allowLeave}:Props){
 const position=state.positions[seasonScope]??={selected:'',query:'',scroll:{}};
 const [selected,setSelected]=useState(position.selected),[query,setQuery]=useState(position.query);
 const [sectionSelection,setSectionSelection]=useState<{id:string;title:string}>(),[opponent,setOpponent]=useState('');
 const [loaded,setLoaded]=useState<FileNote|BundleNote>(),[editing,setEditing]=useState(false),[working,setWorking]=useState(false);
 const [error,setError]=useState(''),[notice,setNotice]=useState(''),[revision,invalidate]=useState(0);
 const [traceNode,setTraceNode]=useState<Extract<KnowledgeNode,{type:'entry'}>>();
 const [overviewTraceOpen,setOverviewTraceOpen]=useState(false);
 const [commentNode,setCommentNode]=useState<Extract<KnowledgeNode,{type:'entry'}>>();
 const [openVersion,bumpOpenVersion]=useState(0);
 const [folder,setFolder]=useState<BundleFolder>();
 const [listing,setListing]=useState(false);
 const [history,setHistory]=useState<OpenedNote[]>([]);
 const [preferred,setPreferred]=useState<NoteDirectorySource>();
 const [preferredRepo,setPreferredRepo]=useState<{source:NoteDirectorySource&{kind:'repository'};repo:FileNotesRepository}>();
 const [preferencesReady,setPreferencesReady]=useState(false);
 const [needsPermission,setNeedsPermission]=useState(false);
 const folderRequest=useRef(0);
 const [submission,setSubmission]=useState<BundleProposalResult>();
 const [documentNoteDirty,setDocumentNoteDirty]=useState(false);
 const keepDraft=useRef(false);
 const content=useRef<HTMLDivElement>(null);
 const {repo,bundle}=state;
 const {session}=useAuth();
 const historyKey=session.mode+':'+(session.username??session.role);
 const localFolder=session.mode==='local'&&session.role==='admin';
 const pickBundleDirectory=knowledgeDirectoryPicker();
 useEffect(()=>{
  const current=++folderRequest.current;
  setPreferencesReady(false);
  setListing(true);
  setFolder(undefined);setPreferred(undefined);setPreferredRepo(undefined);setHistory([]);setNeedsPermission(false);
  void fileNotePreferences(historyKey).then(async preferences=>{
   if(folderRequest.current!==current)return;
   const directory=preferences.directory??(localFolder?{kind:'workspace'} as const:undefined);
   setHistory(preferences.history);setPreferred(directory);setPreferencesReady(true);
   if(!directory)return;
   if(directory.kind==='repository'){
    const repo=await FileNotesRepository.open(directory.handle);
    if(folderRequest.current!==current)return;
    const active=state.activeDirectory;
    const same=active?.kind==='repository'&&await sameFileHandle(active.handle,directory.handle);
    if(folderRequest.current!==current)return;
    setPreferredRepo({source:same?active:directory,repo:same&&state.repo?state.repo:repo});
    if(!state.bundle&&!state.repo){state.repo=repo;state.activeDirectory=directory;invalidate(n=>n+1);}
   }else{
    const active=state.activeDirectory;
    const same=active?.kind==='bundle'&&directory.kind==='bundle'&&await sameFileHandle(active.handle,directory.handle);
    if(folderRequest.current!==current)return;
    const loaded=await loadFolder(same?active:directory);
    if(folderRequest.current===current)setFolder(loaded);
   }
  }).catch(reason=>{
   if(folderRequest.current===current){setError(reason.message);setNeedsPermission(isFileWriteDenied(reason));}
  }).finally(()=>{
   if(folderRequest.current===current)setListing(false);
  });
  return()=>{++folderRequest.current;};
 },[state,historyKey,localFolder]);
 const allEntries=useMemo(()=>mergeLibraryRows([bundle?.entries??repo?.entries??[]],row=>row.id),[repo,bundle,revision]);
 const entries=useMemo(()=>filterLibraryNotes(allEntries,seasonScope,gameMode),[allEntries,seasonScope,gameMode]);
 const currentDraftId=documentNoteDirty&&loaded?.metadata.id===position.selected?loaded?.metadata.id:undefined;
 const displayed=currentDraftId??entries.find(row=>row.id===selected)?.id??entries[0]?.id;
 const documentMissing=!!currentDraftId&&!allEntries.some(row=>row.id===currentDraftId);
 const note=useMemo(()=>loaded&&loaded.metadata.id===displayed?fileNoteView('files' in loaded?loaded.metadata:bundleNoteEntry(loaded.metadata),loaded.body,allEntries):undefined,[loaded,displayed,allEntries]);
 const reading=useMemo(()=>note?fileNoteReading(note,loaded?.metadata.claim_annotations):undefined,[note,loaded]);
 const cardSeason=note?fileNoteCardSeason(note,seasonScope==='all'?season:seasonScope):season;
 const overviewTrace=note?.meta?knowledgeOverviewTrace(bundle?.detail,note.id):[];
 const chapterTitles=reading?.sections.map(section=>section.title)??[];
 const section=sectionSelection?.id===note?.id&&chapterTitles.includes(sectionSelection?.title??'')?sectionSelection!.title:chapterTitles[0]??'';
 const rows=useMemo(()=>entries.filter(row=>!query.trim()||[row.title,...(Array.isArray(row.aliases)?row.aliases:[])].some(value=>value.toLowerCase().includes(query.trim().toLowerCase()))).map(row=>fileNoteView(row)),[entries,query]);
 useEffect(()=>{
  if(!preferencesReady||!note)return;
  let active=true;
  const name=bundle?.name??note.path.split('/').at(-1)??note.title;
  void rememberOpenedNote(historyKey,{id:crypto.randomUUID(),name,title:note.title,noteId:note.id,
   directory:state.activeDirectory,handle:state.activeHandle}).then(value=>{if(active)setHistory(value.history);});
  return()=>{active=false;};
 },[preferencesReady,historyKey,note?.id,note?.title,bundle,repo]);
 useEffect(()=>{
  if(!displayed||repo?.hasPending)return;
  position.selected=displayed;
  if(bundle){setLoaded(bundle.load(displayed));return;}
  if(!repo)return;
  let live=true;
  void repo.load(displayed).then(value=>{if(live)setLoaded(value);}).catch(reason=>{if(live){setLoaded(current=>keepDraft.current&&current?.metadata.id===displayed?current:undefined);setError(reason.message);}});
  return()=>{live=false;};
 },[repo,bundle,displayed,revision,position]);
 useEffect(()=>{
  const element=content.current;
  if(!element||!note||editing)return;
  element.scrollTop=position.scroll[note.id]??0;
 },[position,note?.id,note?.revision,editing]);
 function markDocumentDirty(value:boolean){
  keepDraft.current=value;setDocumentNoteDirty(value);onDocumentNoteDirty(value);
 }
 function changeSection(title:string){
  if(!note)return;
  setSectionSelection({id:note.id,title});
  content.current?.querySelector(`[data-section="${CSS.escape(title)}"]`)?.scrollIntoView({block:'start'});
 }
 function select(id:string){
  if(id===displayed){closeDirectory();return;}
  if(!entries.some(row=>row.id===id)){setError(allEntries.some(row=>row.id===id)?'这篇关联笔记不在当前筛选范围内':'当前文件没有这篇关联笔记');return;}
  if(!(bundle&&documentNoteDirty&&!editing&&!working&&!commentNode)&&!allowLeave())return;
  setEditing(false);onDirty(false);if(!bundle)markDocumentDirty(false);setError('');setNotice('');setTraceNode(undefined);setCommentNode(undefined);
  setOverviewTraceOpen(false);
  position.selected=id;setSelected(id);closeDirectory();
 }
 function resetOpen(id:string){
  position.selected=id;position.scroll={};position.query='';
  setSelected(id);setQuery('');setLoaded(undefined);setEditing(false);setNotice('');setSubmission(undefined);setTraceNode(undefined);setCommentNode(undefined);
  setSectionSelection(undefined);setOpponent('');
  setOverviewTraceOpen(false);
  bumpOpenVersion(version=>version+1);
  markDocumentDirty(false);onDirty(false);invalidate(n=>n+1);
 }
 async function fileAction(action:()=>Promise<void>){
  setWorking(true);onBusy(true);setError('');
  try{await action();}
  catch(error){if(!(error instanceof DOMException&&error.name==='AbortError'))setError((error as Error).message);}
  finally{setWorking(false);onBusy(false);}
 }
 async function loadFolder(source:BundleDirectorySource){
  return listBundleFolder(source,source.kind==='workspace'?await workspaceWorkflowDirectory():source.handle);
 }
 async function identifyDirectory(handle:KnowledgeBundleDirectory):Promise<NoteDirectorySource>{
  const selected=handle as unknown as BrowserDirectory;
  try{await handle.getFileHandle('index.meta.json');}
  catch(error){
   if(!(error instanceof DOMException&&error.name==='NotFoundError'))throw error;
   if(!selected.getDirectoryHandle)return {kind:'bundle',handle};
   try{await (await selected.getDirectoryHandle('knowledge')).getFileHandle('index.meta.json');}
   catch(error){if(error instanceof DOMException&&['NotFoundError','TypeMismatchError'].includes(error.name))return {kind:'bundle',handle};throw error;}
  }
  return {kind:'repository',handle:selected};
 }
 async function setDirectory(source:NoteDirectorySource){
  if(source.kind==='repository'){
   const repo=await FileNotesRepository.open(source.handle);
   state.bundle=undefined;state.activeHandle=undefined;
   state.repo=repo;state.activeDirectory=source;setFolder(undefined);setPreferredRepo({source,repo});
   resetOpen(repo.entries.some(row=>row.id===position.selected)?position.selected:'');
  }else{
   setFolder(await loadFolder(source));
   setPreferredRepo(undefined);
   if(state.repo){state.repo=undefined;state.activeDirectory=undefined;resetOpen('');}
  }
  ++folderRequest.current;setListing(false);setNeedsPermission(false);setPreferred(source);setPreferencesReady(true);
  const saved=await rememberNoteDirectory(historyKey,source);
  setHistory(saved.history);
  setNotice('已设置默认笔记目录');
 }
 async function setKnownDirectory(source:NoteDirectorySource){
  if(!allowLeave())return;
  await fileAction(async()=>{
   if(source.kind!=='workspace'&&source.handle.requestPermission&&
      await source.handle.requestPermission({mode:'read'})!=='granted')throw Error('未获得笔记目录的读取权限');
   await setDirectory(source);
  });
 }
 async function chooseDirectory(entry?:OpenedNote,openEntry=false){
  if(entry?.directory){await setKnownDirectory(entry.directory);return;}
  if(!allowLeave())return;
  if(!pickBundleDirectory)return;
  await fileAction(async()=>{
   const startIn=entry?.handle??(preferred?.kind==='bundle'||preferred?.kind==='repository'?preferred.handle:undefined);
   const handle=await pickBundleDirectory({id:'wxq-note-bundle',mode:'read',...(startIn?{startIn}:{})});
   const source=await identifyDirectory(handle);
   if(entry){
    if(source.kind!=='bundle')throw Error('请选择包含这份文件的目录');
    const {handle:fileHandle,raw}=await readKnowledgeDirectoryFile(source.handle,entry.name);
    const file=fileHandle as KnowledgeBundleHandle;
    if(entry.handle&&!(await sameFileHandle(entry.handle,file)))throw Error('所选目录中的文件与这条打开记录不一致');
    const opened=KnowledgeNoteBundle.open(entry.name,raw,file,source.handle);
    if(!opened.entries.some(note=>note.id===entry.noteId))throw Error('所选目录中的文件与这条打开记录不一致');
    const saved=await rememberOpenedNote(historyKey,{...entry,directory:source});
    setHistory(saved.history);
    if(openEntry){
     await showBundle(opened,file,handle,source,entry.noteId);
     closeDirectory();
     return;
    }
   }
   await setDirectory(source);
  });
 }
 async function openBundle(name:string,directory:KnowledgeBundleDirectory,source:BundleDirectorySource,selectedId=''){
  const {handle,raw}=await readKnowledgeDirectoryFile(directory,name);
  const file=handle as KnowledgeBundleHandle;
  await showBundle(KnowledgeNoteBundle.open(name,raw,file,directory),file,directory,source,selectedId);
 }
 async function showBundle(opened:KnowledgeNoteBundle,handle:KnowledgeBundleHandle,directory:KnowledgeBundleDirectory,source:BundleDirectorySource,selectedId:string){
  let traceError='';
  try{await opened.loadDirectoryDetail(directory);}
  catch(reason){traceError=(reason as Error).message;}
  state.bundle=opened;state.repo=undefined;
  state.activeDirectory=source;state.activeHandle=source.kind==='workspace'?undefined:handle;
  resetOpen(selectedId);
  if(traceError)setError(traceError);
 }
 function openFromFolder(handle:KnowledgeBundleHandle,folder:BundleFolder){
  if(working||!allowLeave())return;
  closeDirectory();
  void fileAction(()=>openBundle(handle.name,folder.directory,folder.source));
 }
 async function reopen(entry:OpenedNote){
  if(working)return;
  if(!entry.directory){if(pickBundleDirectory)await chooseDirectory(entry,true);return;}
  if(!allowLeave())return;
  const source=entry.directory;
  closeDirectory();
  await fileAction(async()=>{
   if(source.kind!=='workspace'&&source.handle.requestPermission&&
      await source.handle.requestPermission({mode:'read'})!=='granted')throw Error('未获得笔记目录的读取权限');
   if(source?.kind==='repository'){
    const repo=await FileNotesRepository.open(source.handle);
    if(!repo.entries.some(note=>note.id===entry.noteId))throw Error('该笔记已从目录移除');
    state.repo=repo;state.bundle=undefined;
    state.activeDirectory=source;state.activeHandle=undefined;resetOpen(entry.noteId);
    return;
   }
   const current=folder?.source;
   const same=current?.kind==='bundle'&&source.kind==='bundle'&&await sameFileHandle(current.handle,source.handle);
   const directory=source.kind==='workspace'?await workspaceWorkflowDirectory():source.handle;
   await openBundle(entry.name,directory,same?current:source,entry.noteId);
  });
 }
 async function reload(){
  if(!repo||(documentNoteDirty?working||!confirm('重新读取文件？当前笔记草稿会保留。'):!allowLeave()))return;
  setNotice('');setEditing(false);onDirty(false);
  await fileAction(async()=>{await repo.refresh();if(!documentNoteDirty)setLoaded(undefined);invalidate(n=>n+1);});
 }
 async function recover(){
  if(!repo)return;
  setNotice('');
  await fileAction(async()=>{
   await repo.requestWrite();await repo.recover();setEditing(false);onDirty(false);setNotice('已补全上次保存');invalidate(n=>n+1);
  });
 }
 async function saveDirectory(note:FileNote,draft:FileNoteDraft|{note:string}){
  if(!repo)throw Error('请先打开笔记文件夹');
  try{await repo.requestWrite();}
  catch(error){
   if(!isFileWriteDenied(error))throw error;
   if('title' in draft&&draft.title?.trim()!==note.metadata.title)throw Error('改名需要笔记目录的写入权限。');
   await downloadDirectoryNoteCopy(note,note.files,draft,downloadKnowledgeJson);
   return {message:'已下载编辑后的副本',note};
  }
  try{
   const saved='note' in draft?await repo.saveNote(note,draft.note):await repo.save(note,draft);
   return {message:'已保存到所选文件夹',note:saved};
  }catch(error){if(repo.hasPending)invalidate(n=>n+1);throw error;}
 }
 const loadBundleTitleCandidates=useCallback(()=>bundle?.renameCandidates()??Promise.resolve([]),[bundle]);
 async function updateRenamedHistory(previousName:string,nextName:string,noteId:string,title:string){
  const saved=await renameOpenedNote(historyKey,previousName,{id:crypto.randomUUID(),name:nextName,title,noteId,
   directory:state.activeDirectory,handle:state.activeHandle});
  setHistory(saved.history);
 }
 async function persist(draft:FileNoteDraft|{note:string}){
  if(!loaded)throw Error('当前笔记暂时无法保存');
  if(bundle){
   const previousName=bundle.name;
   const result=await bundle.save(loaded.metadata.id,draft,downloadKnowledgeJson);
   const saved=bundle.load(loaded.metadata.id);
   if(previousName!==bundle.name){
    state.activeHandle=state.activeDirectory?.kind==='workspace'?undefined:bundle.fileHandle;
    await updateRenamedHistory(previousName,bundle.name,saved.metadata.id,saved.metadata.title);
    if(folder&&(folder.source===state.activeDirectory||folder.source.kind==='workspace'&&state.activeDirectory?.kind==='workspace')){
     const currentFolder=folder;
     setFolder({...currentFolder,files:currentFolder.files.map(file=>file.name===previousName?bundle.fileHandle??file:file)});
     void loadFolder(currentFolder.source).then(setFolder,()=>{});
    }
   }
   setLoaded(saved);
   setNotice(result==='saved'?'已保存到工作流文件':'已下载编辑后的副本');
   setSubmission(undefined);
  }else if('files' in loaded){
   const saved=await saveDirectory(loaded,draft);
   const previousName=loaded.metadata.path.split('/').at(-1)!;
   const nextName=saved.note.metadata.path.split('/').at(-1)!;
   if(previousName!==nextName)await updateRenamedHistory(previousName,nextName,saved.note.metadata.id,saved.note.metadata.title);
   setLoaded(saved.note);setNotice(saved.message);
  }
  invalidate(n=>n+1);
 }
 async function save(draft:FileNoteDraft){
  setWorking(true);
  try{await persist(draft);setEditing(false);onDirty(false);}
  finally{setWorking(false);}
 }
 async function saveInline(document:KnowledgeDocument){
  if(!note)throw Error('当前笔记暂时无法保存');
  setWorking(true);onBusy(true);setNotice('');
  try{await persist({document,seasons:note.seasons??['S1']});}
  finally{setWorking(false);onBusy(false);}
 }
 async function saveDocumentNote(text:string){
  if(editing||working||(!bundle&&(!loaded||loaded.metadata.id!==displayed)))throw Error('当前笔记暂时无法保存。');
  setWorking(true);onBusy(true);
  try{
   if(bundle){
    const result=await bundle.saveFileNote(text,downloadKnowledgeJson);
    setNotice(result==='saved'?'已保存到工作流文件':'已下载编辑后的副本');
    setSubmission(undefined);invalidate(n=>n+1);
   }else await persist({note:text});
  }
  finally{setWorking(false);onBusy(false);}
 }
 async function saveComment(text:string){
  if(!bundle||!note||!commentNode||working||editing||documentNoteDirty)throw Error('当前批注暂时无法保存。');
  setWorking(true);onBusy(true);
  try{
   const result=await bundle.saveComment(note.id,commentNode.id,commentNode.value,text,session.username??'local',downloadKnowledgeJson);
   if(result==='download')setNotice('已下载含批注的工作流文件副本');
   setSubmission(undefined);invalidate(n=>n+1);
  }finally{setWorking(false);onBusy(false);}
 }
 async function submit(){
  if(!bundle||!canPropose||editing||documentNoteDirty||working)return;
  await fileAction(async()=>{setSubmission(await submitKnowledgeBundle(bundle));});
 }
 function cancel(){if(allowLeave()){setEditing(false);onDirty(false);}}
 const workspace=repo||bundle;
 const showQuick=!!note&&!repo?.hasPending&&!editing;
 const readingDocument:ReadingDocument|undefined=note&&reading?{note_id:note.id,revision:note.revision,profile:'json-v6',layout_version:6,sections:reading.sections,section_aliases:{},document:note.document}:undefined;
 const listingSource=folder?.source??preferred;
 const activeFolder=folder&&(state.activeDirectory===folder.source||state.activeDirectory?.kind==='workspace'&&folder.source.kind==='workspace');
 const buttons=<div className="file-note-actions">
  {pickBundleDirectory&&<button type="button" disabled={working} onClick={()=>void chooseDirectory()}>{preferred?'重新设置笔记目录':'设置笔记目录'}</button>}
  {needsPermission&&preferred&&<button type="button" disabled={working} onClick={()=>void setKnownDirectory(preferred)}>重新授权笔记目录</button>}
  {listingSource&&listingSource.kind!=='repository'&&<button type="button" disabled={working||listing} onClick={()=>void fileAction(async()=>setFolder(await loadFolder(listingSource)))}>刷新文件列表</button>}
  {repo&&<button type="button" disabled={working} onClick={()=>void reload()}>重新读取文件</button>}
 </div>;
 const folderContents=folder&&<section className="file-note-folder-contents" aria-label="当前文件夹">
  <p className="muted">{folder.directory.name}</p>
  {folder.files.length?<ul>{folder.files.map(file=><li key={file.name}>
   <button type="button" disabled={working} aria-current={activeFolder&&bundle?.name===file.name||undefined}
    onClick={()=>openFromFolder(file,folder)}>{file.name}</button>
  </li>)}</ul>:<p className="muted">此文件夹没有工作流笔记 JSON。</p>}
 </section>;
 const repoFolderContents=preferredRepo&&state.activeDirectory!==preferredRepo.source&&<section className="file-note-folder-contents" aria-label="当前文件夹">
  <p className="muted">{preferredRepo.repo.name}</p>
  <ul>{filterLibraryNotes(preferredRepo.repo.entries,seasonScope,gameMode).map(entry=><li key={entry.id}>
   <button type="button" disabled={working} onClick={()=>void reopen({
    id:entry.id,name:entry.path.split('/').at(-1)??entry.title,title:entry.title,noteId:entry.id,directory:preferredRepo.source,
   })}>{entry.title}</button>
  </li>)}</ul>
 </section>;
 const historyContents=<section className="file-note-history" aria-label="打开历史">
  <h2>打开历史</h2>
  {history.length?<ul>{history.map(entry=><li key={entry.id}>
   <button type="button" className="history-note" title={entry.name} disabled={working||(!entry.directory&&!pickBundleDirectory)} onClick={()=>void reopen(entry)}>{entry.title}</button>
   {(entry.directory||pickBundleDirectory)&&<button type="button" className="history-directory" disabled={working}
    aria-label={'将「'+entry.title+'」所在目录设为笔记目录'} onClick={()=>void chooseDirectory(entry)}>设为笔记目录</button>}
  </li>)}</ul>:<p className="muted">暂无打开记录。</p>}
 </section>;
 return <FileReviewProvider note={note} disabled={editing||documentNoteDirty||!!commentNode||!!repo?.hasPending}
  busy={working} onSave={saveInline} onDirty={onDirty}>{inlineActive=>{
 const jsonOptions:JsonReadingOptions={interactive:note?.type==='lineup',onTrace:bundle?.detail?setTraceNode:undefined,
  feedback:bundle&&note&&!inlineActive?{open:setCommentNode,count:id=>bundle.comments(note.id,id).length}:undefined,
  fileTargets:bundle?entries:undefined};
 return <CardProvider season={cardSeason} enabled={!!note}><div className={'workspace file-notes-workspace'+(!workspace?' file-notes-home':'')+(showQuick?' has-quick-panel':'')}>
  {bundle?<FloatingDocumentNote key={'bundle:'+openVersion} title={bundle.name} value={bundle.fileNote}
   editable={!editing&&!inlineActive} disabled={working||!!commentNode} onSave={saveDocumentNote} onDirty={markDocumentDirty}/>:note&&loaded&&<FloatingDocumentNote key={note.id} title={note.title} value={typeof loaded.body.note==='string'?loaded.body.note:''}
   editable={!editing&&!inlineActive} disabled={working||repo?.hasPending||documentMissing} onSave={saveDocumentNote}
   onDirty={markDocumentDirty}/>}
  {workspace&&mobile&&directoryOpen&&<div className="directory-backdrop" aria-hidden="true" onClick={closeDirectory}/>}
  {workspace&&<aside id="note-directory-drawer" aria-label="笔记目录" inert={mobile&&!directoryOpen} className={'library '+(directoryOpen?'directory-open':'')}>
   <button className="mobile-directory-close" aria-label="关闭目录" onClick={closeDirectory}>收起目录 ←</button>
   <div className="library-heading"><h2>文件笔记</h2><span>{entries.length} 篇</span></div>
   <p className="muted file-note-folder">{workspace.name}</p>{buttons}<input className="search" aria-label="搜索文件笔记" placeholder="搜索笔记标题" value={query} onChange={event=>{position.query=event.target.value;setQuery(event.target.value);}}/><div className="note-list"><NoteDirectory notes={rows} active={displayed??''} onSelect={select}/></div>
   {folderContents??repoFolderContents}
   {!!history.length&&historyContents}
  </aside>}
  <main className="reading file-notes-reading" data-card-season={cardSeason}>
   {!workspace&&<div className="file-note-prompt">
    <h1>工作流笔记</h1>
    <div className="file-note-prompt-columns">
     <div>
      <h2>当前笔记目录</h2>
      {listing?<p className="muted" role="status">正在读取笔记目录…</p>:folderContents??<p className="muted">{preferred?'当前笔记目录不可读。':pickBundleDirectory?'请选择笔记目录。':'当前浏览器不支持设置笔记目录。'}</p>}
     </div>
     {historyContents}
    </div>
    {buttons}
   </div>}
   {error&&<p role="alert" className="error">{error}</p>}
   {notice&&<p role="status" className="reader-cache-status">{notice}</p>}
   {repo?.hasPending&&<div className="error" role="status">上次保存尚未完成。<button disabled={working} onClick={()=>void recover()}>恢复上次保存</button></div>}
   {bundle&&submission&&<div className="file-note-bundle-actions">
    <div className="file-note-bundle-result" role="status">
     <p>{submission.ids.length?'本次文件对应 '+submission.ids.length+' 条提案':'没有生成提案'}</p>
     {submission.ids.length>0&&<button type="button" onClick={()=>openProposals(submission.ids)}>到数据库审核</button>}
     {!!submission.issues?.length&&<ul>{submission.issues.map((issue,index)=><li key={index}>{allEntries.find(row=>row.id===issue.note_id)?.title??issue.note_id}{issue.node_id?' / '+issue.node_id:''}：{issue.message}</li>)}</ul>}
    </div>
   </div>}
   {workspace&&!repo?.hasPending&&!note&&!error&&<p className="empty">{entries.length?'正在读取文件…':'当前筛选条件下没有笔记'}</p>}
   {note&&loaded&&(!repo?.hasPending||editing||inlineActive)&&<EntityScope references={note.entities}>
    <header className="note-heading compact-note-heading"><div className="note-title-row">
     <div className="note-title"><span className="note-kind">{({lineup:'◈ 阵容战术',player:'♙ 棋手指南',other:'▤ 实用知识'})[note.type]}</span><h1>{note.title}</h1>{note.type==='lineup'&&<NoteSubtitle note={note}/>}</div>
     {bundle&&canPropose?<div className="note-actions file-note-heading-actions">
      <button type="button" className="edit-button" disabled={working||editing||inlineActive||documentNoteDirty} onClick={()=>void submit()}>转为提案</button>
      {!editing&&<button type="button" className="edit-button" disabled={documentNoteDirty||working||inlineActive} onClick={()=>{setNotice('');setEditing(true);}}>编辑笔记</button>}
     </div>:!editing&&<button type="button" className="edit-button" disabled={documentNoteDirty||working||inlineActive} onClick={()=>{setNotice('');setEditing(true);}}>编辑笔记</button>}
    </div></header>
    {editing?<div className="content-scroll"><StructuredFields local key={note.id+'|'+note.revision} note={note} titleCandidates={repo?.entries??bundle?.entries} loadTitleCandidates={bundle?loadBundleTitleCandidates:undefined} onSave={save} onCancel={cancel} onDirty={onDirty} onBusy={onBusy}/></div>:reading&&readingDocument&&<>
     <NotePhaseNavigation sections={chapterTitles} section={section} onSection={changeSection}/>
     <ReadingCards key={note.id} cardSearch><div className="content-scroll" ref={content} onScroll={event=>{position.scroll[note.id]=event.currentTarget.scrollTop;}}>
      {!!reading.opening.length&&<div className="guide-opening prose"><JsonReading body={loaded.body} nodes={reading.opening} note={note} onNote={select} {...jsonOptions}/></div>}
      <Reading full document={readingDocument} section={section} note={note} onNote={select} onSection={changeSection} jsonOptions={jsonOptions}
       overview={note.meta&&<LineupOverview note={note} operations={reading.operations} onNote={select} operationReading={jsonOptions} onTrace={overviewTrace.length?()=>setOverviewTraceOpen(true):undefined}/>}/>
     </div></ReadingCards>
    </>}
    {traceNode&&bundle?.detail&&<KnowledgeTraceDialog title={traceNode.show_key?traceNode.key:'正文'} {...knowledgeNodeTrace(bundle.detail,note.id,traceNode.id,traceNode.value)} onClose={()=>setTraceNode(undefined)}/>}
    {overviewTraceOpen&&!!overviewTrace.length&&<KnowledgeTraceDialog title="阵容概览" stages={overviewTrace} onClose={()=>setOverviewTraceOpen(false)}/>}
    {commentNode&&bundle&&<LocalFileFeedback title={commentNode.key+' · 文件批注'} label="段落批注" original={commentNode.value}
     comments={bundle.comments(note.id,commentNode.id)} onSave={saveComment} onDirty={onDirty} onClose={()=>setCommentNode(undefined)}/>}
   </EntityScope>}
  </main>
  {showQuick&&reading&&<FileQuickPanel note={note} entries={filterLibraryNotes(allEntries,cardSeason,'')} entities={cardSeason===(seasonScope==='all'?season:seasonScope)?entities:[]} reading={reading.sections} section={section} onSection={changeSection} opponent={opponent} onOpponent={setOpponent}/>}
 </div></CardProvider>;
 }}</FileReviewProvider>;
}
