import {describe,expect,it} from 'vitest';
import {FileNotesRepository,fileNoteView,notesJournal,type BrowserDirectory} from './fileNotes';
import {fileNoteCardSeason,fileNoteReading} from './fileNoteReading';
import type {KnowledgeDocument} from './types';

const path='other/例.json';
const metaPath='other/例.meta.json';
const body={schema_version:6,nodes:[{id:'title',type:'heading',level:1,title:'例'},{id:'original',type:'entry',key:'正文',show_key:false,value:'旧正文',extension:'保留'}],extension:{keep:true}};
const row={id:'example',type:'other',title:'例',path:'knowledge/'+path,revision:'old',extension:'保留'};
const metadata={...row,other_data:{keep:'原样'},body_sha256:'24ea5c3703a0b89ce583044e16bd6d74ef820ca5217da324c549ccfc202448ed'};

it('projects schema 6 lineup facts and phase operations from the current file text',()=>{
 const lineup={...row,type:'lineup' as const,seasons:['S2' as const],modes:['万象速决' as const],claim_annotations:[{id:'start',text_ref:'detail',display_ref:'phase'}]};
 const document:KnowledgeDocument={schema_version:6,nodes:[
  {id:'title',type:'heading',level:1,title:'阵容'},
  {id:'intro',type:'heading',level:2,title:'核心原理'},
  {id:'sections',type:'heading',level:2,title:'分阶段英雄与运营要点'},
  {id:'early',type:'heading',level:3,title:'前期英雄组成与运营'},
  {id:'phase',type:'entry',key:'运营',show_key:true,value:'更新后的操作'},
  {id:'late-improve',type:'heading',level:3,title:'后期提升思路'},
  {id:'improve',type:'entry',key:'正文',show_key:false,value:'提升输出'},
 ],supporting_nodes:[{id:'detail',type:'entry',key:'前置',show_key:true,value:'触发条件'}],semantics:{
  players:['player:1'],core_heroes:['card:1'],compositions:{early:[{hero:'card:1',necessity:'required',role:{$text:'phase'}}]},
  matchups:[{target:'card:2',condition:{$text:'detail'},text:{$text:'detail',$format:'markdown'}}],
  operation_routes:[{id:'route',name:'抢开局',phases:{early:['start'],middle:[],late:[]},variant_ids:[]}],
 }};
 const note=fileNoteView(lineup,document);
 expect(note.modes).toEqual(['万象速决']);
 expect(note.meta?.compositions).toEqual({early:[{hero:'card:1',necessity:'required',role:'更新后的操作'}],middle:[],late:[]});
 expect(note.meta?.matchups).toEqual([{target:'card:2',condition:'触发条件',text:'**前置：** 触发条件'}]);
 expect(note.document?.semantics).toBe(document.semantics);
 const reading=fileNoteReading(note,lineup.claim_annotations);
 expect(reading.sections.map(section=>section.title)).toEqual(['核心原理','分阶段英雄与运营要点']);
 expect(reading.operations?.early).toEqual([{node_id:'phase',markdown:'**运营：** 更新后的操作',claim_refs:['start'],route_ids:['route'],route_names:['抢开局']}]);
 expect(reading.operations?.improvement.map(operation=>operation.markdown)).toEqual(['提升输出']);
});

it('keeps legacy chapter content readable when lineup facts are empty',()=>{
 const document:KnowledgeDocument={schema_version:6,semantics:{},nodes:[{id:'text',type:'entry',key:'正文',show_key:false,value:'旧正文'}]};
 const note=fileNoteView({...row,type:'lineup'},document);
 expect(note.meta?.compositions).toEqual({early:[],middle:[],late:[]});
 expect(fileNoteReading(note).opening).toEqual(document.nodes);
});

it('uses the note season when the current library is for a different season',()=>{
 expect(fileNoteCardSeason({seasons:['S2']},'S1')).toBe('S2');
 expect(fileNoteCardSeason({seasons:['S1','S2']},'S2')).toBe('S2');
 expect(fileNoteCardSeason({},'S2')).toBe('S1');
});

function fixture(){
 const files=new Map<string,string>([[path,JSON.stringify(body)],[metaPath,JSON.stringify(metadata).replace('"keep":"原样"','"keep":"原样","score":1.0')],['index.meta.json',JSON.stringify({schema_version:6,storage_version:2,notes:[row],aliases:{old:'example'},extension:[1]})]]);
 let fail='';
 const missing=()=>new DOMException('missing','NotFoundError');
 const directory=(prefix:string):BrowserDirectory=>({name:prefix||'knowledge',async getDirectoryHandle(name){const sub=prefix+name+'/';if(![...files.keys()].some(key=>key.startsWith(sub)))throw missing();return directory(sub);},async getFileHandle(name,options){const key=prefix+name;if(!files.has(key)){if(!options?.create)throw missing();files.set(key,'');}return {async getFile(){return {async text(){return files.get(key)??'';}};},async createWritable(){let text:string;return {async write(value){text=value;},async close(){if(fail===key)throw Error('interrupted');files.set(key,text);},async abort(){}};}};},async removeEntry(name){files.delete(prefix+name);}});
 return {files,open:()=>FileNotesRepository.open(directory('')),interrupt:(key:string)=>{fail=key;}};
}

describe('browser note files',()=>{
 it('saves a document note without changing the knowledge content and rejects stale saves',async()=>{
  const workspace=fixture();
  workspace.files.set(metaPath,JSON.stringify({...metadata,review_receipts:[{id:'existing'}]}));
  const repo=await workspace.open();const original=await repo.load('example');
  await repo.saveNote(original,'本篇笔记\n第二行');
  const reopened=await repo.load('example');
  expect(reopened.body).toEqual({...original.body,note:'本篇笔记\n第二行'});
  expect(repo.entries[0].revision).toBe(reopened.metadata.revision);
  expect(reopened.metadata.review_receipts).toEqual([{id:'existing'}]);
  expect(repo.entries[0]).not.toHaveProperty('seasons');
  await expect(repo.saveNote(original,'旧草稿')).rejects.toThrow('外部');
  expect((await repo.load('example')).body.note).toBe('本篇笔记\n第二行');
 });
 it('writes the matching index, body and metadata without dropping extensions, numeric types or node IDs',async()=>{
  const workspace=fixture();const repo=await workspace.open();const note=await repo.load('example');
  const draft=structuredClone(note.body);draft.nodes[1]={...draft.nodes[1],value:'新正文'} as typeof draft.nodes[number];
  await repo.save(note,{document:draft,title:'新标题',seasons:['S2'],aliases:[]});
  const result=await repo.load('example');
  expect(result.body.nodes[1]).toMatchObject({id:'original',extension:'保留',value:'新正文'});
  expect(result.body).toHaveProperty('extension.keep',true);
  expect(result.metadata).toMatchObject({title:'新标题',seasons:['S2'],other_data:{keep:'原样',score:1}});
  expect(workspace.files.get('other/新标题.meta.json')).toContain('1.0');
  expect(workspace.files.has(path)).toBe(false);
  expect(workspace.files.has(metaPath)).toBe(false);
  expect(result.body.nodes[0]).toMatchObject({id:'title',title:'新标题'});
  expect(repo.entries[0]).toMatchObject({id:'example',path:'knowledge/other/新标题.json',revision:result.metadata.revision,extension:'保留'});
  expect(JSON.parse(workspace.files.get('index.meta.json')!)).toMatchObject({extension:[1],aliases:{old:'example'}});
 });
 it('reclassifies edited and new notes content without reusing old evidence or changing unaffected annotations',async()=>{
  const workspace=fixture();
  const before={...metadata,node_annotations:{title:{origin:'official'},original:{origin:'official',extra:'保留'}},claim_annotations:[{id:'old-claim',text_ref:'original',origin:'official',evidence:[{kind:'official'}],inference:true,custom:1},{id:'title-claim',text_ref:'title',origin:'official',evidence:[{kind:'official'}],inference:true}],review_receipts:[{id:'old'}]};
  workspace.files.set(metaPath,JSON.stringify(before));
  const repo=await workspace.open();const note=await repo.load('example');
  const draft=structuredClone(note.body);
  draft.nodes[1]={...draft.nodes[1],value:'新正文'} as typeof draft.nodes[number];
  draft.nodes.push({id:'new-section',type:'heading',level:2,title:'新章节'},{id:'new-entry',type:'entry',key:'正文',show_key:false,value:'新增'});
  draft.semantics={rules:'新规则'};
  await repo.save(note,{document:draft,seasons:['S1']});
  const result=await repo.load('example');
  expect(result.metadata.node_annotations).toEqual({title:before.node_annotations.title,original:{origin:'manual',section:'知识内容',extra:'保留'},'new-section':{origin:'manual'},'new-entry':{origin:'manual',section:'新章节'}});
  expect(result.metadata.claim_annotations).toEqual([{...before.claim_annotations[0],origin:'manual',inference:false,evidence:[]},before.claim_annotations[1]]);
  expect(result.metadata.manual_semantics).toBe(true);
  expect(result.metadata.review_receipts).toEqual([]);
 });
 it('blocks deletion of a structurally referenced entry before writing files',async()=>{
  const workspace=fixture();
  workspace.files.set(metaPath,JSON.stringify({...metadata,claim_annotations:[{id:'old-claim',text_ref:'original'}]}));
  const repo=await workspace.open();const note=await repo.load('example');
  await expect(repo.save(note,{document:{...note.body,nodes:note.body.nodes.slice(0,1),semantics:{overview:{$text:'original'}}},seasons:['S1']})).rejects.toThrow('有知识引用指向已删除的条目');
  expect(workspace.files.has(notesJournal)).toBe(false);
  expect(workspace.files.get(path)).toBe(note.files[0]);
 });
 it('allows removal of a paragraph with its own evidence and archives only that evidence',async()=>{
  const workspace=fixture();
  const removed={id:'old-claim',text_ref:'original',evidence:[{source:'original-source'}]};
  const retained={id:'kept-claim',text_ref:'title',evidence:[{source:'kept-source'}]};
  workspace.files.set(metaPath,JSON.stringify({...metadata,claim_annotations:[removed,retained]}));
  const repo=await workspace.open();const note=await repo.load('example');
  await repo.save(note,{document:{...note.body,nodes:note.body.nodes.slice(0,1)},seasons:['S1']});
  const reopened=await (await workspace.open()).load('example');
  expect(reopened.metadata.claim_annotations).toEqual([retained]);
  expect(reopened.metadata.retired_claim_annotations).toEqual([removed]);
 });
 it('rejects a changed document and leaves both the edited file and index untouched',async()=>{
  const workspace=fixture();const repo=await workspace.open();const note=await repo.load('example');
  const originalIndex=workspace.files.get('index.meta.json');workspace.files.set(path,workspace.files.get(path)!+'\n');
  await expect(repo.save(note,{document:note.body,title:'新标题',seasons:['S1']})).rejects.toThrow('外部');
  expect(workspace.files.get(path)).toContain('\n');expect(workspace.files.get('index.meta.json')).toBe(originalIndex);expect(workspace.files.has(notesJournal)).toBe(false);
 });
 it('recovers interrupted writes and refuses to replay over subsequent external changes',async()=>{
  const workspace=fixture();const repo=await workspace.open();const note=await repo.load('example');
  workspace.interrupt('other/新标题.meta.json');
  await expect(repo.save(note,{document:note.body,title:'新标题',seasons:['S1']})).rejects.toThrow('interrupted');
  const reopened=await workspace.open();expect(reopened.hasPending).toBe(true);
  const previous=workspace.files.get(metaPath)!;workspace.files.set(metaPath,previous+'\n');workspace.interrupt('');
  await expect(reopened.recover()).rejects.toThrow('外部');
  workspace.files.set(metaPath,previous);await reopened.recover();expect(reopened.hasPending).toBe(false);
  expect((await reopened.load('example')).metadata.title).toBe('新标题');
  expect(workspace.files.has(path)).toBe(false);
 });
 it('reuses only the empty destination the rename journal was creating when interrupted',async()=>{
  const workspace=fixture();
  const repo=await workspace.open();const note=await repo.load('example');
  const target='other/新标题.json',targetMeta='other/新标题.meta.json';
  workspace.interrupt(target);
  await expect(repo.save(note,{document:note.body,title:'新标题',seasons:['S1']})).rejects.toThrow('interrupted');
  const reopened=await workspace.open();
  workspace.interrupt('');
  workspace.files.set(target,'');
  workspace.files.set(targetMeta,'');
  await expect(reopened.recover()).rejects.toThrow('外部');
  expect(workspace.files.get(path)).toBe(note.files[0]);
  workspace.files.delete(targetMeta);
  await reopened.recover();
  expect((await reopened.load('example')).metadata.path).toBe('knowledge/'+target);
  expect(workspace.files.has(path)).toBe(false);
 });
 it('rejects an overlapping title in the current index even if the target filename is different',async()=>{
  const workspace=fixture();
  const index=JSON.parse(workspace.files.get('index.meta.json')!);
  index.notes.push({...row,id:'another',title:'已用名称',path:'knowledge/other/不同路径.json',seasons:['S2']});
  workspace.files.set('index.meta.json',JSON.stringify(index));
  const repo=await workspace.open();const original=await repo.load('example');
  await expect(repo.save(original,{document:original.body,title:'已用名称',seasons:['S2']})).rejects.toThrow('同名');
  expect(workspace.files.get(path)).toBe(original.files[0]);
  expect(workspace.files.has(notesJournal)).toBe(false);
 });
 it('uses an alternate filename when a disjoint-season note owns the normal filename',async()=>{
  const workspace=fixture();
  const index=JSON.parse(workspace.files.get('index.meta.json')!);
  index.notes.push({...row,id:'another',title:'已用名称',path:'knowledge/other/已用名称.json',seasons:['S2']});
  workspace.files.set('index.meta.json',JSON.stringify(index));
  workspace.files.set('other/已用名称.json','已有正文');
  const repo=await workspace.open();const original=await repo.load('example');
  const saved=await repo.save(original,{document:original.body,title:'已用名称',seasons:['S1']});
  expect(saved.metadata.path).toMatch(/^knowledge\/other\/已用名称-S1-[a-f0-9]{8}\.json$/);
  expect(workspace.files.get('other/已用名称.json')).toBe('已有正文');
  expect((await repo.load('example')).metadata.path).toBe(saved.metadata.path);
 });
 it.each(['other/新标题.json','other/新标题.meta.json'])('refuses to overwrite unindexed %s',async(target)=>{
  const workspace=fixture();const repo=await workspace.open();const original=await repo.load('example');
  workspace.files.set(target,'外部文件');
  await expect(repo.save(original,{document:original.body,title:'新标题',seasons:['S1']})).rejects.toThrow('文件名');
  expect(workspace.files.get(target)).toBe('外部文件');
  expect(workspace.files.get(path)).toBe(original.files[0]);
  expect(workspace.files.has(notesJournal)).toBe(false);
 });
 it('clears an interrupted journal creation without changing the note',async()=>{
  const workspace=fixture();const repo=await workspace.open();const note=await repo.load('example');
  workspace.interrupt(notesJournal);
  await expect(repo.save(note,{document:note.body,title:'新标题',seasons:['S1']})).rejects.toThrow('interrupted');
  const reopened=await workspace.open();expect(reopened.hasPending).toBe(true);
  workspace.interrupt('');await reopened.recover();expect(workspace.files.has(notesJournal)).toBe(false);
  expect((await reopened.load('example')).metadata.title).toBe('例');
 });
});
