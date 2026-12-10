import {alternateNoteFilename,applyFileNoteDraft,checkFileNoteRecord,digestFileNoteJson,duplicateNoteTitle,encodeFileNoteJson,noteFilename,parseFileNoteJson,prefixFileNoteNumbers,type FileNoteDraft,type FileNoteEntry} from './fileNotes';
import {noteTitleConflict} from './noteTitleConflict';
import type {KnowledgeDocument} from './types';
import {sessionFetch} from './sessionRequest';
import {apiUrl} from './urls';

type BundleMetadata=Record<string,unknown>&Pick<FileNoteEntry,'id'|'title'|'type'|'player_id'|'seasons'|'modes'>&{path?:string;revision?:string};
export type BundleNote={body:KnowledgeDocument;metadata:BundleMetadata;file_comments?:unknown[]};
type ParagraphComment={id:string;node_id:string;by:string;at:string;body:string;original_text:string};
type BundleDocument={notes:BundleNote[]}&Record<string,unknown>;
export type KnowledgeTraceStage={label:string;input:unknown;output:unknown;prompt?:string};
type KnowledgeTraceNode={stage_ids:string[];generated_value:string|null};
export type KnowledgeTrace={schema_version:1;run_id:string;document_sha256?:string;notes:Record<string,{nodes:Record<string,KnowledgeTraceNode>;overview_stage_ids?:string[]}>;stages:Record<string,KnowledgeTraceStage>};
export type KnowledgeBundleHandle={
 name:string;
 getFile():Promise<{text():Promise<string>}>;
 createWritable(options?:{mode:'exclusive'}):Promise<{write(text:string):Promise<void>;close():Promise<void>;abort():Promise<void>}>;
};
export type KnowledgeBundleDirectory={
 kind?:'directory';
 name:string;
 values():AsyncIterable<KnowledgeBundleHandle|{kind:'directory';name:string}>;
 getFileHandle(name:string,options?:{create?:boolean}):Promise<KnowledgeBundleHandle>;
 removeEntry?(name:string):Promise<void>;
 requestPermission?(options:{mode:'read'|'readwrite'}):Promise<PermissionState>;
 renameBundle?(source:string,target:string,previous:string,text:string,detail:string|null):Promise<KnowledgeBundleHandle>;
};
type Download=(name:string,text:string)=>void;
export type BundleProposalResult={ids:string[];issues?:{note_id:string;node_id?:string;message:string}[]};
const folders={player:'players',lineup:'lineups',other:'other'};
const sha256=/^[a-f0-9]{64}$/;

function object(value:unknown):value is Record<string,unknown>{
 return !!value&&typeof value==='object'&&!Array.isArray(value);
}

function parseBundle(raw:string){
 const result=parseFileNoteJson<BundleDocument>(raw);
 if(!Array.isArray(result.value?.notes)||!result.value.notes.length)throw Error('请选择包含 notes 的工作流笔记 JSON');
 const ids=new Set<string>();
 for(const row of result.value.notes){
  const metadata=row?.metadata;
  if(!metadata||typeof metadata.id!=='string'||!metadata.id.trim()||!Object.hasOwn(folders,metadata.type))throw Error('笔记身份或类型无效');
  if(ids.has(metadata.id))throw Error('工作流文件包含重复的笔记身份');
  ids.add(metadata.id);
  checkFileNoteRecord(row.body,metadata);
 }
 return result;
}

export function bundleNoteEntry(metadata:BundleMetadata):FileNoteEntry{
 return {...metadata,path:metadata.path??`knowledge/${folders[metadata.type]}/${metadata.title}.json`,revision:metadata.revision??''};
}

export function knowledgeNodeTrace(trace:KnowledgeTrace|undefined,noteId:string,nodeId:string,value:string){
 const notes=trace?.notes;
 const nodes=notes&&Object.hasOwn(notes,noteId)?notes[noteId].nodes:undefined;
 const node=nodes&&Object.hasOwn(nodes,nodeId)?nodes[nodeId]:undefined;
 const stages=node?.stage_ids.map(id=>trace!.stages[id])??[];
 return {stages,edited:!!node&&node.generated_value!==value,manual:!!nodes&&!node};
}

export function knowledgeOverviewTrace(trace:KnowledgeTrace|undefined,noteId:string){
 if(!trace||!Object.hasOwn(trace.notes,noteId))return [];
 return trace.notes[noteId].overview_stage_ids?.map(id=>trace.stages[id])??[];
}

export function knowledgeDetailName(name:string){return name.replace(/\.json$/i,'')+'-detail.json';}

export function downloadKnowledgeJson(name:string,text:string){
 const url=URL.createObjectURL(new Blob([text],{type:'application/json;charset=utf-8'}));
 const link=document.createElement('a');
 link.href=url;
 link.download=name;
 link.click();
 setTimeout(()=>URL.revokeObjectURL(url),0);
}

export function isFileWriteDenied(error:unknown){
 return error instanceof DOMException&&['NotAllowedError','SecurityError','NotSupportedError'].includes(error.name);
}

export function knowledgeDirectoryPicker(){
 return (window as Window&{showDirectoryPicker?:(options:unknown)=>Promise<KnowledgeBundleDirectory>}).showDirectoryPicker?.bind(window);
}

export async function workspaceWorkflowDirectory():Promise<KnowledgeBundleDirectory>{
 const base='local-workflow-notes';
 async function request(path:string,init?:RequestInit){
  const response=await sessionFetch(apiUrl(path),{cache:'no-store',...init});
  const data=await response.json();
  if(response.status===404&&path!==base)throw new DOMException(data.error,'NotFoundError');
  if(!response.ok)throw Error(data.error??'工作区笔记暂时无法读取');
  return data;
 }
 const listing=async()=>await request(base) as {directory:string;files:string[]};
 const folder=await listing();
 const file=(name:string):KnowledgeBundleHandle=>{
  let revision:string|undefined;
  const path=base+'/file?'+new URLSearchParams({name});
  return {
   name,
   async getFile(){
    const result=await request(path) as {text:string;revision:string};
    revision=result.revision;
    return {text:async()=>result.text};
   },
   async createWritable(){
    const expected=revision;
    let text:string;
    return {
     async write(value){text=value;},
     async close(){await request(path,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({text,revision:expected})});},
     async abort(){},
    };
   },
  };
 };
 return {name:folder.directory,async *values(){for(const name of (await listing()).files)yield file(name);},async getFileHandle(name){return file(name);},
  async renameBundle(source,target,previous,text,detail){
   const revision=await hashText(previous),detail_revision=detail===null?null:await hashText(detail);
   await request(base+'/file?'+new URLSearchParams({name:source}),{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:target,revision,text,detail_revision})});
   return file(target);
  },
 };
}

export async function readKnowledgeFile(file:{size?:number;text():Promise<string>}){
 if(file.size!==undefined&&file.size>64_000_000)throw Error('JSON 文件超过 64 MB');
 return file.text();
}

export async function readKnowledgeDirectoryFile<T extends Pick<KnowledgeBundleHandle,'getFile'>>(directory:{getFileHandle(name:string):Promise<T>},name:string){
 const read=async()=>{
  const handle=await directory.getFileHandle(name);
  return {handle,raw:await readKnowledgeFile(await handle.getFile())};
 };
 try{return await read();}
 catch(error){
  if(!(error instanceof DOMException&&error.name==='NotReadableError'))throw error;
  try{return await read();}
  catch(retryError){
   if(retryError instanceof DOMException&&retryError.name==='NotReadableError'){
    throw Error(`暂时无法读取 ${name}。请刷新文件列表，或重新授权笔记目录后重试。`);
   }
   throw retryError;
  }
 }
}

export async function submitKnowledgeBundle(bundle:KnowledgeNoteBundle){
 await bundle.assertFileCurrent();
 const response=await sessionFetch(apiUrl('proposals/note-bundle/submit'),{
  method:'POST',cache:'no-store',headers:{'Content-Type':'application/json'},body:bundle.submissionJson(),
 });
 const data=await response.json();
 if(!response.ok)throw Error(data.error??'提交提案失败，请重试');
 window.dispatchEvent(new Event('wxq:proposals-changed'));
 return data as BundleProposalResult;
}

async function hashText(text:string){
 const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
 return Array.from(new Uint8Array(hash),byte=>byte.toString(16).padStart(2,'0')).join('');
}

const missingFile=(error:unknown)=>error instanceof DOMException&&error.name==='NotFoundError';
const filenameConflict=()=>Error('目标文件名已存在，请换一个标题');
const staleFile=()=>Error('文件已在外部修改，请重新打开后再操作。');

async function readOptionalFile(directory:KnowledgeBundleDirectory,name:string){
 try{return (await readKnowledgeDirectoryFile(directory,name)).raw;}
 catch(error){if(!missingFile(error))throw error;return null;}
}

async function renameDirectoryBundle(directory:KnowledgeBundleDirectory,source:string,target:string,original:string,text:string,detail:string|null){
 if(directory.renameBundle)return directory.renameBundle(source,target,original,text,detail);
 if(!directory.removeEntry)throw Error('请授予笔记所在文件夹的写入权限后重试');
 const oldDetail=knowledgeDetailName(source),newDetail=knowledgeDetailName(target);
 if(target.toLowerCase()===source.toLowerCase()||await readOptionalFile(directory,target)!==null||await readOptionalFile(directory,newDetail)!==null)throw filenameConflict();
 const names=[target,newDetail].map(name=>name.toLowerCase());
 for await(const entry of directory.values())if(names.includes(entry.name.toLowerCase()))throw filenameConflict();
 const copied=new Map<string,string>(),removed=new Map<string,string>();
 const create=async(name:string,value:string)=>{
  if(await readOptionalFile(directory,name)!==null)throw filenameConflict();
  const handle=await directory.getFileHandle(name,{create:true});
  if(await (await handle.getFile()).text()!=='')throw filenameConflict();
  copied.set(name,'');
  const stream=await handle.createWritable({mode:'exclusive'});
  try{
   if(await (await handle.getFile()).text()!=='')throw filenameConflict();
   await stream.write(value);await stream.close();
  }
  catch(error){await stream.abort().catch(()=>{});throw error;}
  copied.set(name,value);
  return handle;
 };
 try{
  const handle=await create(target,text);
  if(detail!==null)await create(newDetail,detail);
  if(await readOptionalFile(directory,source)!==original||await readOptionalFile(directory,oldDetail)!==detail)throw staleFile();
  await directory.removeEntry(source);
  removed.set(source,original);
  if(detail!==null){await directory.removeEntry(oldDetail);removed.set(oldDetail,detail);}
  return handle;
 }catch(error){
  try{
   const targets=[...copied];
   for(const [name,value] of removed)await create(name,value);
   for(const [name,value] of targets)if(await readOptionalFile(directory,name)===value)await directory.removeEntry(name);
  }catch{throw Error('改名中断，无法自动清理新文件。草稿保留，请核对新旧文件后重试。',{cause:error});}
  throw error;
 }
}

export async function downloadDirectoryNoteCopy(note:BundleNote,files:readonly string[],draft:FileNoteDraft|{note:string},download:Download){
 const edited=applyFileNoteDraft(note.body,note.metadata,draft);
 checkFileNoteRecord(edited.body,edited.metadata);
 const bodyTokens=parseFileNoteJson(files[0]).tokens, metadataTokens=parseFileNoteJson(files[1]).tokens;
 edited.metadata.body_sha256=await digestFileNoteJson(edited.body,bodyTokens);
 const tokens=prefixFileNoteNumbers({prefix:['notes','0','body'],tokens:bodyTokens},{prefix:['notes','0','metadata'],tokens:metadataTokens});
 download(edited.metadata.title+'-编辑.json',encodeFileNoteJson({notes:[edited]},tokens,true));
}

export class KnowledgeNoteBundle {
 private rawDetail?:string;
 detail?:KnowledgeTrace;

 private constructor(private filename:string,private raw:string,private document:BundleDocument,private handle?:KnowledgeBundleHandle,private directory?:KnowledgeBundleDirectory){}

 static open(name:string,raw:string,handle?:KnowledgeBundleHandle,directory?:KnowledgeBundleDirectory){
  return new KnowledgeNoteBundle(name,raw,parseBundle(raw).value,handle,directory);
 }

 get name(){return this.filename;}
 get fileHandle(){return this.handle;}

 get entries(){return this.document.notes.map(row=>bundleNoteEntry(row.metadata));}

 get fileNote(){
  if(typeof this.document.note==='string')return this.document.note;
  const legacy=this.document.notes.length===1?this.document.notes[0].body.note:undefined;
  return typeof legacy==='string'?legacy:'';
 }

 load(id:string){
  const note=this.document.notes.find(row=>row.metadata.id===id);
  if(!note)throw Error('所选笔记已不在工作流文件中');
  return note;
 }

 comments(id:string,nodeId:string){
  const comments=this.load(id).file_comments;
  return Array.isArray(comments)?comments.filter((row):row is ParagraphComment=>object(row)&&row.node_id===nodeId&&
   typeof row.id==='string'&&typeof row.body==='string'&&typeof row.by==='string'&&typeof row.at==='string'&&typeof row.original_text==='string'):[];
 }

 saveFileNote(text:string,download:Download){
  return this.transaction(()=>this.persist({...this.document,note:text},parseBundle(this.raw).tokens,download));
 }

 saveComment(id:string,nodeId:string,originalText:string,message:string,by:string,download:Download){
  return this.transaction(async()=>{
   const note=this.load(id),node=note.body.nodes.find(row=>row.type==='entry'&&row.id===nodeId);
   if(node?.type!=='entry'||node.value!==originalText)throw Error('段落已修改或删除，请重新核对。');
   const body=message.trim();
   if(!body||body.length>4000)throw Error('批注须为 1 至 4000 字。');
   const comment:ParagraphComment={id:crypto.randomUUID(),node_id:nodeId,by,at:new Date().toISOString(),body,original_text:originalText};
   const previous=Array.isArray(note.file_comments)?note.file_comments:[];
   const notes=this.document.notes.map(row=>row===note?{...row,file_comments:[...previous,comment]}:row);
   return this.persist({...this.document,notes},parseBundle(this.raw).tokens,download);
  });
 }

 async loadDirectoryDetail(directory:{getFileHandle(name:string):Promise<Pick<KnowledgeBundleHandle,'getFile'>>}){
  if(this.detail)return;
  const name=knowledgeDetailName(this.name);
  try{
   const {raw}=await readKnowledgeDirectoryFile(directory,name);
   await this.attachDetail(name,raw);
  }catch(error){
   if(error instanceof DOMException&&error.name==='NotFoundError')throw Error('所选文件夹未找到 '+name);
   if(isFileWriteDenied(error))throw Error('未获得溯源文件夹的读取权限，请重试并授权。');
   if(error instanceof SyntaxError)throw Error('溯源文件不是有效的 JSON');
   throw error;
  }
 }

 async attachDetail(name:string,raw:string){
  if(knowledgeDetailName(this.name)!==name)throw Error('请选择与工作流文件同名的 -detail.json');
  const trace=JSON.parse(raw.replace(/^\uFEFF/,'')) as KnowledgeTrace;
  if(trace?.schema_version!==1||typeof trace.run_id!=='string'||!trace.run_id||!object(trace.notes)||!object(trace.stages))throw Error('工作流溯源文件格式无效');
  if(trace.document_sha256!==undefined&&(!sha256.test(trace.document_sha256)||trace.document_sha256!==await this.originalHash()))throw Error('溯源文件与当前工作流文件不匹配');
  const ids=new Set(this.entries.map(note=>note.id));
  if(!Object.keys(trace.notes).length||Object.keys(trace.notes).some(id=>!ids.has(id)))throw Error('溯源文件与当前笔记不匹配');
  for(const stage of Object.values(trace.stages)){
   if(!object(stage)||typeof stage.label!=='string'||(stage.prompt!==undefined&&typeof stage.prompt!=='string'))throw Error('溯源阶段格式无效');
  }
  const validStageRefs=(refs:unknown)=>Array.isArray(refs)&&refs.every(id=>typeof id==='string'&&Object.hasOwn(trace.stages,id));
  for(const note of Object.values(trace.notes)){
   if(!object(note)||!object(note.nodes))throw Error('溯源笔记格式无效');
   if(note.overview_stage_ids!==undefined&&!validStageRefs(note.overview_stage_ids))throw Error('概览溯源格式无效');
   for(const node of Object.values(note.nodes)){
    if(!object(node)||!validStageRefs(node.stage_ids)||
      (node.generated_value!==null&&typeof node.generated_value!=='string'))throw Error('段落溯源格式无效');
   }
  }
  this.detail=trace;
  this.rawDetail=raw;
 }

 submissionJson(){
  const trimBom=(text:string)=>text.replace(/^\uFEFF/,'');
  return '{"allow_missing_sources":true,"document":'+trimBom(this.raw)+(this.rawDetail?',"detail":'+trimBom(this.rawDetail):'')+'}';
 }

 private async originalHash(){
  const anchor=this.document.trace_document_sha256;
  return typeof anchor==='string'&&sha256.test(anchor)?anchor:hashText(this.raw);
 }

 async assertFileCurrent(){
  if(this.handle&&await (await this.handle.getFile()).text()!==this.raw)throw staleFile();
 }

 async save(id:string,draft:FileNoteDraft|{note:string},download:Download){
  const previous=this.raw;
  const original=this.load(id);
  const {body,metadata}=applyFileNoteDraft(original.body,original.metadata,draft);
  checkFileNoteRecord(body,metadata);
  const titleChanged=metadata.title!==original.metadata.title;
  const rename=titleChanged&&this.document.notes.length===1?noteFilename(metadata.title):undefined;
  const target=rename&&rename!==this.name?rename:undefined;
  if(target&&(!this.directory||!this.handle||!(this.directory.removeEntry||this.directory.renameBundle)||
     this.directory.requestPermission&&await this.directory.requestPermission({mode:'readwrite'})!=='granted'))throw Error('请授予笔记所在文件夹的写入权限后重试');
  const apply=async()=>{
   if(this.raw!==previous)throw staleFile();
   let destination=target;
   if(!('note' in draft)&&(titleChanged||JSON.stringify(metadata.seasons)!==JSON.stringify(original.metadata.seasons))){
    const {candidates,targetIsBundle}=await this.scanRenameCandidates(target);
    if(noteTitleConflict(candidates,metadata,metadata.title,metadata.seasons??['S1']))throw duplicateNoteTitle();
    if(targetIsBundle||target?.toLowerCase()===this.name.toLowerCase())destination=await alternateNoteFilename(metadata);
   }
   return this.saveEdited(original,body,metadata,download,destination);
  };
  return this.transaction(apply);
 }

 private transaction<T>(apply:()=>Promise<T>){
  return this.directory&&globalThis.navigator?.locks?navigator.locks.request('wxq-workflow-note-save',apply):apply();
 }

 async renameCandidates():Promise<Pick<FileNoteEntry,'id'|'type'|'title'|'seasons'|'player_id'>[]>{
  return (await this.scanRenameCandidates()).candidates;
 }

 private async scanRenameCandidates(target?:string){
  const candidates=this.document.notes.map(note=>note.metadata);
  let targetIsBundle=false;
  if(!this.directory)return {candidates,targetIsBundle};
  for await(const file of this.directory.values()){
   if(file.name===this.name||!file.name.toLowerCase().endsWith('.json')||file.name.toLowerCase().endsWith('-detail.json')||!('getFile' in file))continue;
   const text=await readOptionalFile(this.directory,file.name);
   if(text===null)continue;
   if(file.name.toLowerCase()===target?.toLowerCase()){
    try{parseBundle(text);targetIsBundle=true;}
    catch{/* Keep an unrecognized file at the desired name as a hard conflict. */}
   }
   let value:unknown;
   try{value=JSON.parse(text.replace(/^\uFEFF/,''));}catch{continue;}
   if(object(value)&&Array.isArray(value.notes))for(const row of value.notes){
    const metadata=object(row)?row.metadata:undefined;
    if(object(metadata)&&typeof metadata.id==='string'&&typeof metadata.title==='string'&&typeof metadata.type==='string'&&
       Object.hasOwn(folders,metadata.type))candidates.push(metadata as BundleMetadata);
   }
  }
  return {candidates,targetIsBundle};
 }

 private async saveEdited(original:BundleNote,body:KnowledgeDocument,metadata:BundleMetadata,download:Download,target?:string){
  const {tokens}=parseBundle(this.raw);
  if(Object.hasOwn(metadata,'body_sha256')){
   const index=this.document.notes.indexOf(original);
   const prefix=['notes',String(index),'body'];
   const bodyTokens=new Map([...tokens].flatMap(([key,value])=>{
    const path=JSON.parse(key) as string[];
    return prefix.every((part,offset)=>path[offset]===part)?[[JSON.stringify(path.slice(prefix.length)),value] as const]:[];
   }));
   metadata.body_sha256=await digestFileNoteJson(body,bodyTokens);
  }
  const next={...this.document,notes:this.document.notes.map(row=>row===original?{...row,body,metadata}:row)};
  return this.persist(next,tokens,download,target);
 }

 private async persist(document:BundleDocument,tokens:ReturnType<typeof parseBundle>['tokens'],download:Download,target?:string){
  const next={...document,trace_document_sha256:await this.originalHash()};
  const text=encodeFileNoteJson(next,tokens,true);
  if(target&&this.directory){
   await this.assertFileCurrent();
   const detail=await readOptionalFile(this.directory,knowledgeDetailName(this.name));
   if(this.rawDetail!==undefined&&detail!==this.rawDetail)throw staleFile();
   let openedDetail:KnowledgeTrace|undefined;
   if(detail!==null&&this.rawDetail===undefined){
    // Check an unopened sidecar without changing the current editor if the rename fails.
    const original=KnowledgeNoteBundle.open(this.name,this.raw);
    await original.attachDetail(knowledgeDetailName(this.name),detail);
    openedDetail=original.detail;
   }
   this.handle=await renameDirectoryBundle(this.directory,this.name,target,this.raw,text,detail);
   this.filename=target;
   this.document=next;
   this.raw=text;
   if(openedDetail&&detail!==null){this.detail=openedDetail;this.rawDetail=detail;}
   return 'saved';
  }
  let saved=false;
  if(typeof this.handle?.createWritable==='function'){
   try{
    await this.assertFileCurrent();
    const stream=await this.handle.createWritable({mode:'exclusive'});
    try{await this.assertFileCurrent();await stream.write(text);await stream.close();saved=true;}
    catch(error){await stream.abort().catch(()=>{});throw error;}
   }catch(error){if(!isFileWriteDenied(error))throw error;}
  }
  if(!saved){
   const name=this.name.replace(/\.json$/i,'').replace(/-编辑$/,'')+'-编辑.json';
   download(name,text);
   if(this.rawDetail)download(knowledgeDetailName(name),this.rawDetail);
   this.handle=undefined;
  }
  this.document=next;
  this.raw=text;
  return saved?'saved':'download';
 }
}
