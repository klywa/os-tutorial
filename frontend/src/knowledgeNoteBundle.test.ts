import {describe,expect,it} from 'vitest';
import {KnowledgeNoteBundle,knowledgeNodeTrace,knowledgeOverviewTrace,readKnowledgeDirectoryFile,type KnowledgeBundleDirectory,type KnowledgeBundleHandle} from './knowledgeNoteBundle';

const note=(id:string,value:string,revision?:string)=>({
 metadata:{id,title:id,type:'other',...(revision?{revision}:{}),extension:{keep:true}},
 body:{schema_version:6,nodes:[{type:'heading',level:1,id:'title',title:id},{type:'entry',id:'entry',key:'正文',show_key:false,value}]},
});
const source=()=>JSON.stringify({notes:[note('第一篇','原正文','base'),note('新笔记','新知识')],extra:'保留'});
const detail={schema_version:1,run_id:'run',notes:{'第一篇':{nodes:{entry:{stage_ids:['generate'],generated_value:'原正文'}}}},stages:{generate:{label:'知识更新',input:'输入',output:'原正文',prompt:'折叠提示词'}}};

function workflowFolder(files:Map<string,string>,interrupt?:()=>string){
 const getFileHandle=async(name:string,options?:{create?:boolean}):Promise<KnowledgeBundleHandle>=>{
  if(!files.has(name)){
   if(!options?.create)throw new DOMException(name,'NotFoundError');
   files.set(name,'');
  }
  return {name,async getFile(){return {text:async()=>files.get(name)!};},async createWritable(){
   let pending='';return {async write(text){pending=text;},async close(){files.set(name,pending);},async abort(){}};
  }};
 };
 const directory:KnowledgeBundleDirectory={name:'笔记',getFileHandle,async *values(){for(const name of [...files.keys()])yield await getFileHandle(name);},async removeEntry(name){if(interrupt?.()===name)throw Error('interrupted');files.delete(name);}};
 return directory;
}

describe('workflow note files',()=>{
 it('renames a single-note workflow file and its matching trace and exposes the replacement handle',async()=>{
  const raw=JSON.stringify({notes:[note('第一篇','原正文','base')]});
  const trace=JSON.stringify(detail);
  const files=new Map([['输出.json',raw],['输出-detail.json',trace]]);
  const directory=workflowFolder(files);
  const bundle=KnowledgeNoteBundle.open('输出.json',raw,await directory.getFileHandle('输出.json'),directory);
  const original=bundle.load('第一篇').body;
  await expect(bundle.save('第一篇',{document:original,title:'新标题',seasons:['S2']},()=>{throw Error('unexpected download');})).resolves.toBe('saved');
  expect(bundle.name).toBe('新标题.json');
  expect(bundle.fileHandle?.name).toBe('新标题.json');
  expect([...files.keys()]).toEqual(['新标题.json','新标题-detail.json']);
  expect(files.get('新标题-detail.json')).toBe(trace);
  const reopened=KnowledgeNoteBundle.open('新标题.json',files.get('新标题.json')!);
  await reopened.loadDirectoryDetail(directory);
  expect(reopened.load('第一篇')).toMatchObject({body:{nodes:[{id:'title',title:'新标题'},{id:'entry'}]},metadata:{id:'第一篇',title:'新标题',revision:'base'}});
 });
 it('checks titles in other files in the current workflow directory',async()=>{
  const raw=JSON.stringify({notes:[note('第一篇','原正文')]});
  const files=new Map([['输出.json',raw],['其他文件.json',JSON.stringify({notes:[{...note('新标题','另一篇'),metadata:{id:'另一篇',type:'other',title:'新标题',seasons:['S2']}}]})]]);
  const directory=workflowFolder(files);
  const bundle=KnowledgeNoteBundle.open('输出.json',raw,await directory.getFileHandle('输出.json'),directory);
  await expect(bundle.save('第一篇',{document:bundle.load('第一篇').body,title:'新标题',seasons:['S2']},()=>{})).rejects.toThrow('同名');
  expect(files.get('输出.json')).toBe(raw);
  expect(bundle.name).toBe('输出.json');
 });
 it('uses an alternate filename when a valid disjoint-season workflow already owns the desired name',async()=>{
  const raw=JSON.stringify({notes:[note('第一篇','原正文')]});
  const existing=note('新标题','另一篇');
  const peer=JSON.stringify({notes:[{...existing,metadata:{...existing.metadata,id:'另一篇',seasons:['S1']}}]});
  const trace=JSON.stringify(detail);
  const files=new Map([['输出.json',raw],['输出-detail.json',trace],['新标题.json',peer],['新标题-detail.json','原有溯源']]);
  const directory=workflowFolder(files);
  const bundle=KnowledgeNoteBundle.open('输出.json',raw,await directory.getFileHandle('输出.json'),directory);
  await expect(bundle.save('第一篇',{document:bundle.load('第一篇').body,title:'新标题',seasons:['S2']},()=>{})).resolves.toBe('saved');
  expect(bundle.name).toMatch(/^新标题-S2-[a-f0-9]{8}\.json$/);
  expect(files.get('新标题.json')).toBe(peer);
  expect(files.get('新标题-detail.json')).toBe('原有溯源');
  expect(files.get(bundle.name.replace('.json','-detail.json'))).toBe(trace);
  expect(files.has('输出.json')).toBe(false);
 });
 it('rejects a desired filename occupied by an unrecognized JSON file',async()=>{
  const raw=JSON.stringify({notes:[note('第一篇','原正文')]});
  const files=new Map([['输出.json',raw],['新标题.json','{"notes":[{}]}']]);
  const directory=workflowFolder(files);
  const bundle=KnowledgeNoteBundle.open('输出.json',raw,await directory.getFileHandle('输出.json'),directory);
  await expect(bundle.save('第一篇',{document:bundle.load('第一篇').body,title:'新标题',seasons:['S2']},()=>{})).rejects.toThrow('文件名');
  expect([...files.keys()]).toEqual(['输出.json','新标题.json']);
  expect(files.get('输出.json')).toBe(raw);
  expect(files.get('新标题.json')).toBe('{"notes":[{}]}');
 });
 it('uses a distinct path for case-only title changes on case-insensitive directories',async()=>{
  const raw=JSON.stringify({notes:[note('First','原正文')]});
  const files=new Map([['First.json',raw]]);
  const directory=workflowFolder(files);
  const bundle=KnowledgeNoteBundle.open('First.json',raw,await directory.getFileHandle('First.json'),directory);
  await expect(bundle.save('First',{document:bundle.load('First').body,title:'FIRST',seasons:['S2']},()=>{})).resolves.toBe('saved');
  expect(bundle.name).toMatch(/^FIRST-S2-[a-f0-9]{8}\.json$/);
  expect([...files.keys()]).toEqual([bundle.name]);
 });
 it('preserves both original workflow files if the browser cannot remove the old sidecar',async()=>{
  const raw=JSON.stringify({notes:[note('第一篇','原正文')]});
  const trace=JSON.stringify(detail);
  const files=new Map([['输出.json',raw],['输出-detail.json',trace]]);
  let blocked='输出-detail.json';
  const directory=workflowFolder(files,()=>blocked);
  const bundle=KnowledgeNoteBundle.open('输出.json',raw,await directory.getFileHandle('输出.json'),directory);
  const draft={document:bundle.load('第一篇').body,title:'新标题',seasons:['S2' as const]};
  await expect(bundle.save('第一篇',draft,()=>{})).rejects.toThrow('interrupted');
  expect(files).toEqual(new Map([['输出.json',raw],['输出-detail.json',trace]]));
  expect(bundle.load('第一篇').metadata.title).toBe('第一篇');
  blocked='';
  await expect(bundle.save('第一篇',draft,()=>{})).resolves.toBe('saved');
 });
 it('refuses to rename if an attached directory sidecar was deleted externally',async()=>{
  const raw=JSON.stringify({notes:[note('第一篇','原正文')]});
  const files=new Map([['输出.json',raw],['输出-detail.json',JSON.stringify(detail)]]);
  const directory=workflowFolder(files);
  const bundle=KnowledgeNoteBundle.open('输出.json',raw,await directory.getFileHandle('输出.json'),directory);
  await bundle.loadDirectoryDetail(directory);
  files.delete('输出-detail.json');
  await expect(bundle.save('第一篇',{document:bundle.load('第一篇').body,title:'新标题',seasons:['S2']},()=>{})).rejects.toThrow('外部');
  expect([...files.keys()]).toEqual(['输出.json']);
  expect(files.get('输出.json')).toBe(raw);
 });
 it('keeps the outer filename for multi-note edits while checking conflicts inside the bundle',async()=>{
  const raw=source();
  const files=new Map([['输出.json',raw]]);
  const directory=workflowFolder(files);
  const bundle=KnowledgeNoteBundle.open('输出.json',raw,await directory.getFileHandle('输出.json'),directory);
  const document=bundle.load('第一篇').body;
  await expect(bundle.save('第一篇',{document,title:'新笔记',seasons:['S1']},()=>{})).rejects.toThrow('同名');
  await expect(bundle.save('第一篇',{document,title:'新笔记',seasons:['S2']},()=>{})).resolves.toBe('saved');
  expect([...files.keys()]).toEqual(['输出.json']);
  expect(bundle.load('第一篇').metadata.title).toBe('新笔记');
 });
 it('keeps overview evidence distinct from paragraph evidence and checks its stage references',async()=>{
  const bundle=KnowledgeNoteBundle.open('输出.json',source());
  const notes={'第一篇':{...detail.notes['第一篇'],overview_stage_ids:['overview']}};
  await expect(bundle.attachDetail('输出-detail.json',JSON.stringify({...detail,notes}))).rejects.toThrow('概览溯源');
  await bundle.attachDetail('输出-detail.json',JSON.stringify({...detail,notes,stages:{...detail.stages,overview:{label:'概览生成',input:'阵容',output:'证据'}}}));
  expect(knowledgeOverviewTrace(bundle.detail,'第一篇').map(stage=>stage.label)).toEqual(['概览生成']);
  expect(knowledgeNodeTrace(bundle.detail,'第一篇','entry','原正文').stages.map(stage=>stage.label)).toEqual(['知识更新']);
  expect(knowledgeOverviewTrace(bundle.detail,'新笔记')).toEqual([]);
 });
 it('saves a file-wide note without changing the individual notes or the paired sidecar',async()=>{
  const bundle=KnowledgeNoteBundle.open('输出.json',source());
  await bundle.attachDetail('输出-detail.json',JSON.stringify(detail));
  const downloads:Record<string,string>={};
  await bundle.saveFileNote('## 共同备忘',(name,text)=>downloads[name]=text);
  const reopened=KnowledgeNoteBundle.open('输出-编辑.json',downloads['输出-编辑.json']);
  expect(reopened.fileNote).toBe('## 共同备忘');
  expect(reopened.load('第一篇').body).toEqual(note('第一篇','原正文').body);
  expect(reopened.load('新笔记').body).toEqual(note('新笔记','新知识').body);
  await reopened.attachDetail('输出-编辑-detail.json',downloads['输出-编辑-detail.json']);
  expect(reopened.detail?.run_id).toBe('run');
 });

 it('persists paragraph comments by note and node without changing the body or trace',async()=>{
  let raw=source();
  const handle:KnowledgeBundleHandle={name:'输出.json',async getFile(){return {async text(){return raw;}};},async createWritable(){return {async write(value){raw=value;},async close(){},async abort(){}};}};
  const bundle=KnowledgeNoteBundle.open(handle.name,raw,handle);
  await bundle.attachDetail('输出-detail.json',JSON.stringify(detail));
  expect(await bundle.saveComment('第一篇','entry','原正文','  核对一下  ','reader',()=>{throw Error('unexpected download');})).toBe('saved');
  const reopened=KnowledgeNoteBundle.open(handle.name,raw);
  expect(reopened.comments('第一篇','entry')).toMatchObject([{body:'核对一下',by:'reader',original_text:'原正文'}]);
  expect(reopened.comments('新笔记','entry')).toEqual([]);
  expect(reopened.load('第一篇').body).toEqual(note('第一篇','原正文').body);
  expect(bundle.detail?.run_id).toBe('run');
  await expect(bundle.saveComment('第一篇','entry','过时正文','不同意见','reader',()=>{})).rejects.toThrow('段落');
  expect(reopened.comments('第一篇','entry')).toHaveLength(1);
 });

 it('loads the matching sidecar from the authorized parent directory once',async()=>{
  const bundle=KnowledgeNoteBundle.open('输出.json',source());
  const requested:string[]=[];
  const directory={async getFileHandle(name:string){
   requested.push(name);
   return {async getFile(){return {async text(){return JSON.stringify(detail);}};}};
  }};
  await bundle.loadDirectoryDetail(directory);
  await bundle.loadDirectoryDetail(directory);
  expect(requested).toEqual(['输出-detail.json']);
  expect(knowledgeNodeTrace(bundle.detail,'第一篇','entry','原正文').stages[0]?.output).toBe('原正文');
 });

 it('reacquires a file by name when a browser File becomes unreadable after replacement',async()=>{
  const fresh={name:'输出.json',async getFile(){return {async text(){return source();}};}};
  const stale={name:'输出.json',async getFile(){return {async text(){throw new DOMException('stale file','NotReadableError');}};}};
  const handles=[stale,fresh];
  const result=await readKnowledgeDirectoryFile({async getFileHandle(){return handles.shift()!;}},'输出.json');
  expect(result).toEqual({handle:fresh,raw:source()});
  expect(handles).toHaveLength(0);
 });

 it('also reacquires an unreadable detail file without changing the opened note',async()=>{
  const bundle=KnowledgeNoteBundle.open('输出.json',source());
  let requests=0;
  await bundle.loadDirectoryDetail({async getFileHandle(){
   if(++requests===1)return {async getFile(){throw new DOMException('stale handle','NotReadableError');}};
   return {async getFile(){return {async text(){return JSON.stringify(detail);}};}};
  }});
  expect(requests).toBe(2);
  expect(bundle.detail?.run_id).toBe('run');
 });

 it('keeps the main file readable and permits retry when its sidecar is missing',async()=>{
  const bundle=KnowledgeNoteBundle.open('输出.json',source());
  let missing=true;
  const directory={async getFileHandle(){
   if(missing)throw new DOMException('', 'NotFoundError');
   return {async getFile(){return {async text(){return JSON.stringify(detail);}};}};
  }};
  await expect(bundle.loadDirectoryDetail(directory)).rejects.toThrow('输出-detail.json');
  expect(bundle.load('第一篇').body.nodes[1]).toMatchObject({value:'原正文'});
  missing=false;
  await bundle.loadDirectoryDetail(directory);
  expect(bundle.detail?.run_id).toBe('run');
 });

 it('edits a selected note without altering other notes or the database baseline, and submits the saved text',async()=>{
  const bundle=KnowledgeNoteBundle.open('输出.json',source());
  expect(bundle.entries.map(row=>row.id)).toEqual(['第一篇','新笔记']);
  const original=structuredClone(bundle.load('第一篇').body);
  const entry=original.nodes[1];
  if(entry.type!=='entry')throw new Error('fixture');
  entry.value='用户改稿';
  const downloads:Record<string,string>={};
  await bundle.attachDetail('输出-detail.json',JSON.stringify(detail));
  const result=await bundle.save('第一篇',{document:original,seasons:['S2']},(name,text)=>downloads[name]=text);
  expect(result).toBe('download');
  expect(JSON.parse(downloads['输出-编辑.json'])).toMatchObject({notes:[{metadata:{revision:'base',seasons:['S2']}},note('新笔记','新知识')],extra:'保留'});
  expect(JSON.parse(downloads['输出-编辑-detail.json'])).toEqual(detail);
  const submitted=JSON.parse(bundle.submissionJson());
  expect(submitted.allow_missing_sources).toBe(true);
  expect(submitted.document.notes[0].body.nodes[1]).toMatchObject({value:'用户改稿'});
  expect(submitted.detail).toEqual(detail);
  expect(knowledgeNodeTrace(bundle.detail,'第一篇','entry','用户改稿')).toMatchObject({edited:true,stages:[{prompt:'折叠提示词'}]});
  expect(knowledgeNodeTrace(bundle.detail,'第一篇','手工条目','新正文')).toMatchObject({manual:true,stages:[]});
 });

 it('writes an authorized handle and retains the draft when the file has changed externally',async()=>{
  let raw=source(), pending='';
  const handle:KnowledgeBundleHandle={name:'输出.json',async getFile(){return {async text(){return raw;}};},async createWritable(){return {async write(text){pending=text;},async close(){raw=pending;},async abort(){}};}};
  const bundle=KnowledgeNoteBundle.open(handle.name,raw,handle);
  await expect(bundle.save('第一篇',{note:'本篇备注'},()=>{throw Error('unexpected download');})).resolves.toBe('saved');
  expect(JSON.parse(raw).notes[0].body.note).toBe('本篇备注');
  raw+='\n';
  await expect(bundle.save('第一篇',{note:'不可覆盖'},()=>{throw Error('unexpected download');})).rejects.toThrow('外部');
  expect(bundle.load('第一篇').body.note).toBe('本篇备注');
 });

 it('deletes an evidenced paragraph while preserving unrelated claims and its original generation record',async()=>{
  const generated=note('第一篇','原正文','base');
  const retained={id:'kept-claim',text_ref:'kept',evidence:[{source:'kept-source'}]};
  const removed={id:'removed-claim',text_ref:'entry',evidence:[{source:'removed-source'}]};
  generated.body.nodes.push({type:'entry',id:'kept',key:'正文',show_key:false,value:'保留段落'});
  const raw=JSON.stringify({notes:[{body:generated.body,metadata:{...generated.metadata,claim_annotations:[removed,retained]}}]});
  const bundle=KnowledgeNoteBundle.open('输出.json',raw);
  await bundle.attachDetail('输出-detail.json',JSON.stringify(detail));
  const original=bundle.load('第一篇').body;
  const deleted={...original,nodes:original.nodes.filter(node=>node.id!=='entry')};
  const downloaded:Record<string,string>={};
  const download=(name:string,text:string)=>{downloaded[name]=text;};
  await expect(bundle.save('第一篇',{document:{...deleted,semantics:{operation:{$text:'entry'}}},seasons:['S1']},download)).rejects.toThrow('知识引用');
  await expect(bundle.save('第一篇',{document:{...deleted,semantics:{claim_refs:['removed-claim']}},seasons:['S1']},download)).rejects.toThrow('结论引用');
  await expect(bundle.save('第一篇',{document:deleted,seasons:['S1']},download)).resolves.toBe('download');
  const edited=KnowledgeNoteBundle.open('输出-编辑.json',downloaded['输出-编辑.json']);
  await edited.attachDetail('输出-编辑-detail.json',downloaded['输出-编辑-detail.json']);
  expect(edited.load('第一篇').body.nodes.map(node=>node.id)).toEqual(['title','kept']);
  expect(edited.load('第一篇').metadata).toMatchObject({revision:'base',claim_annotations:[retained],retired_claim_annotations:[removed]});
  expect(knowledgeNodeTrace(edited.detail,'第一篇','entry','原正文').stages[0]).toMatchObject({output:'原正文',prompt:'折叠提示词'});
 });

 it('rejects unrelated trace files and malformed bundles without replacing opened content',async()=>{
  expect(()=>KnowledgeNoteBundle.open('重复.json',JSON.stringify({notes:[note('第一篇','一'),note('第一篇','二')]}))).toThrow('重复');
  const bundle=KnowledgeNoteBundle.open('输出.json',source());
  await expect(bundle.attachDetail('输出-detail.json',JSON.stringify({...detail,notes:{陌生:{nodes:{}}}}))).rejects.toThrow('不匹配');
  expect(bundle.detail).toBeUndefined();
  expect(bundle.load('第一篇').body.nodes[1]).toMatchObject({value:'原正文'});
 });

 it('keeps the sidecar paired with its own file after local editing and rejects another run for the same notes',async()=>{
  const raw=source();
  const hash=async(text:string)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))),byte=>byte.toString(16).padStart(2,'0')).join('');
  const current=JSON.stringify({...detail,document_sha256:await hash(raw)});
  const another=JSON.stringify({...detail,document_sha256:await hash(raw.replace('原正文','不同生成'))});
  const bundle=KnowledgeNoteBundle.open('输出.json',raw);
  await expect(bundle.attachDetail('输出-detail.json',another)).rejects.toThrow('不匹配');
  await bundle.attachDetail('输出-detail.json',current);
  const exported:Record<string,string>={};
  await bundle.save('第一篇',{note:'改稿'},(name,text)=>exported[name]=text);
  const edited=KnowledgeNoteBundle.open('输出-编辑.json',exported['输出-编辑.json']);
  await expect(edited.attachDetail('输出-编辑-detail.json',exported['输出-编辑-detail.json'])).resolves.toBeUndefined();
  expect(edited.detail?.run_id).toBe('run');
 });
});
