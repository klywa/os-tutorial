import {applyFileNoteDraft,checkFileNoteRecord,digestFileNoteJson,encodeFileNoteJson,parseFileNoteJson,prefixFileNoteNumbers,type FileNoteDraft,type FileNoteEntry} from './fileNotes';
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
 getFileHandle(name:string):Promise<Pick<KnowledgeBundleHandle,'getFile'>>;
 requestPermission?(options:{mode:'read'}):Promise<PermissionState>;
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
 const folder=await request(base) as {directory:string;files:string[]};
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
 return {name:folder.directory,async *values(){for(const name of folder.files)yield file(name);},async getFileHandle(name){return file(name);}};
}

export async function readKnowledgeFile(file:{size?:number;text():Promise<string>}){
 if(file.size!==undefined&&file.size>64_000_000)throw Error('JSON 文件超过 64 MB');
 return file.text();
}

export async function readKnowledgeDirectoryFile(directory:Pick<KnowledgeBundleDirectory,'getFileHandle'>,name:string){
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

 private constructor(readonly name:string,private raw:string,private document:BundleDocument,private handle?:KnowledgeBundleHandle){}

 static open(name:string,raw:string,handle?:KnowledgeBundleHandle){
  return new KnowledgeNoteBundle(name,raw,parseBundle(raw).value,handle);
 }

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
  return this.persist({...this.document,note:text},parseBundle(this.raw).tokens,download);
 }

 async saveComment(id:string,nodeId:string,originalText:string,message:string,by:string,download:Download){
  const note=this.load(id),node=note.body.nodes.find(row=>row.type==='entry'&&row.id===nodeId);
  if(node?.type!=='entry'||node.value!==originalText)throw Error('段落已修改或删除，请重新核对。');
  const body=message.trim();
  if(!body||body.length>4000)throw Error('批注须为 1 至 4000 字。');
  const comment:ParagraphComment={id:crypto.randomUUID(),node_id:nodeId,by,at:new Date().toISOString(),body,original_text:originalText};
  const previous=Array.isArray(note.file_comments)?note.file_comments:[];
  const notes=this.document.notes.map(row=>row===note?{...row,file_comments:[...previous,comment]}:row);
  return this.persist({...this.document,notes},parseBundle(this.raw).tokens,download);
 }

 async loadDirectoryDetail(directory:Pick<KnowledgeBundleDirectory,'getFileHandle'>){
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
  return '{"document":'+trimBom(this.raw)+(this.rawDetail?',"detail":'+trimBom(this.rawDetail):'')+'}';
 }

 private async originalHash(){
  const anchor=this.document.trace_document_sha256;
  return typeof anchor==='string'&&sha256.test(anchor)?anchor:hashText(this.raw);
 }

 async assertFileCurrent(){
  if(this.handle&&await (await this.handle.getFile()).text()!==this.raw)throw Error('文件已在外部修改，请重新打开后再操作。');
 }

 async save(id:string,draft:FileNoteDraft|{note:string},download:Download){
  const original=this.load(id);
  const {body,metadata}=applyFileNoteDraft(original.body,original.metadata,draft);
  checkFileNoteRecord(body,metadata);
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
  return this.persist(next,tokens,download);
 }

 private async persist(document:BundleDocument,tokens:ReturnType<typeof parseBundle>['tokens'],download:Download){
  const next={...document,trace_document_sha256:await this.originalHash()};
  const text=encodeFileNoteJson(next,tokens,true);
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
