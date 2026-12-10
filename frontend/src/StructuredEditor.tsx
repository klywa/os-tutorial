import SeasonFields from './SeasonFields';
import NoteTitleField from './NoteTitleField';
import {useEffect,useState} from 'react';
import type {FileNoteDraft} from './fileNotes';
import type {KnowledgeDocument,KnowledgeNode,Note} from './types';
import {api} from './model';
import JsonReading from './JsonReading';
import KnowledgeFactsEditor from './KnowledgeFactsEditor';
import {moveNode,removeNode,insertKnowledgeNode,changeHeadingLevel} from './jsonDocument';
import {parseNoteAliases} from './noteAliases';
import {useEditLocks} from './editLocks';
import {ParagraphTextarea} from './ParagraphTextarea';
import {noteTitleConflict,type NoteTitleCandidate} from './noteTitleConflict';
import {seasons} from './seasons';

type Props={note:Note;onSaved:(note:Note)=>void;onCancel:()=>void;onDirty:(dirty:boolean)=>void};
async function loadDatabaseNames(){
 const catalogs=await Promise.allSettled(seasons.map(season=>api<{notes:NoteTitleCandidate[]}>('notes/catalog?season='+season)));
 return catalogs.flatMap(result=>result.status==='fulfilled'?result.value.notes:[]);
}
export default function StructuredEditor({note,onSaved,onCancel,onDirty}:Props){
 const [lockError,setLockError]=useState('');
 const locks=useEditLocks(note.id,()=>setLockError('编辑权限已暂停，草稿已保留，请重新核对条目。'));
 async function enter(node:KnowledgeNode){try{const lease=await locks.acquire({kind:'entry',id:node.id},true);if(lease.baseline.node&&JSON.stringify(lease.baseline.node)!==JSON.stringify(note.document!.nodes.find(n=>n.id===node.id)))setLockError('条目已更新，请取消整篇编辑并载入最新版本后再保存。');}catch(e){setLockError((e as Error).message);}}
 const existing=(node:KnowledgeNode)=>note.document!.nodes.some(value=>value.id===node.id);
 return <StructuredFields note={note} loadTitleCandidates={loadDatabaseNames} onCancel={onCancel} onDirty={onDirty} lockError={lockError} entryLock={node=>({locked:existing(node)&&!locks.get({kind:'entry',id:node.id}),owner:locks.owner({kind:'entry',id:node.id})?.owner,enter:()=>void enter(node)})} onSave={async draft=>{setLockError('');onSaved(await api<Note>('notes/'+encodeURIComponent(note.id),'PUT',{revision:note.revision,...draft}));}}/>;
}

type StructuredFieldProps=Omit<Props,'onSaved'>&{onSave:(draft:FileNoteDraft)=>Promise<void>;onBusy?:(busy:boolean)=>void;local?:boolean;lockError?:string;titleCandidates?:readonly NoteTitleCandidate[];loadTitleCandidates?:()=>Promise<readonly NoteTitleCandidate[]>;entryLock?:(node:KnowledgeNode)=>{locked:boolean;owner?:string;enter:()=>void}};
export function StructuredFields({note,onCancel,onDirty,onSave,onBusy,local=false,lockError,entryLock,titleCandidates,loadTitleCandidates}:StructuredFieldProps){
 const [body,setBody]=useState<KnowledgeDocument>(()=>structuredClone(note.document!));
 const [selectedSeasons,setSelectedSeasons]=useState(note.seasons??(['S1'] as const).slice());
 const [aliases,setAliases]=useState(()=>(note.aliases??[]).join('\n'));
 const [title,setTitle]=useState(note.title);
 const [preview,setPreview]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const [candidates,setCandidates]=useState<{source:NonNullable<StructuredFieldProps['loadTitleCandidates']>;rows:readonly NoteTitleCandidate[]}>();
 const name=title.trim();
 const renamed=name!==note.title;
 const checkName=renamed||selectedSeasons.some(season=>!(note.seasons??['S1']).includes(season));
 useEffect(()=>{
  if(!loadTitleCandidates||!checkName||candidates?.source===loadTitleCandidates)return;
  let live=true;
  void loadTitleCandidates().then(rows=>{if(live)setCandidates({source:loadTitleCandidates,rows});},()=>{
   if(live)setCandidates({source:loadTitleCandidates,rows:[]});
  });
  return()=>{live=false;};
 },[loadTitleCandidates,checkName,candidates]);
 const checkingName=!!(checkName&&loadTitleCandidates&&candidates?.source!==loadTitleCandidates);
 const availableCandidates=candidates?.rows.length?candidates.rows:titleCandidates??[];
 const titleError=!name||/[\r\n]/.test(name)?'请输入有效的笔记名称。':
  checkName&&noteTitleConflict(availableCandidates,note,name,selectedSeasons)?'适用赛季已有同名笔记，请换一个名称。':'';
 const namedBody=renamed?{...body,nodes:body.nodes.map(node=>node.type==='heading'&&node.level===1?{...node,title:name}:node)}:body;
 function change(nodes:KnowledgeNode[]){setBody({...body,nodes});onDirty(true);}
 function update(index:number,patch:Partial<KnowledgeNode>){change(body.nodes.map((n,i)=>i===index?{...n,...patch} as KnowledgeNode:n));}
 function move(index:number,offset:number,button:HTMLButtonElement){
  const next=moveNode(body.nodes,index,offset);
  if(next===body.nodes)return;
  const row=button.closest<HTMLElement>('.node-editor');
  change(next);
  if(body.nodes[index].type==='entry')
   requestAnimationFrame(()=>(button.disabled?row:button)?.focus({preventScroll:true}));
 }
 const keyValue=note.type==='other'&&['mechanics-rules','game-macro','game-decisions','game-common-sense'].includes(note.id);
 function add(type:'heading'|'entry',after=body.nodes.length-1,child=false){
  change(insertKnowledgeNode(body.nodes,type,after,child,keyValue));
 }
 async function save(){if(titleError||checkingName)return;setBusy(true);onBusy?.(true);setError('');try{await onSave({seasons:selectedSeasons,document:namedBody,...((local?aliases!==(note.aliases??[]).join('\n'):note.type==='lineup')?{aliases:parseNoteAliases(aliases)}:{}),...(renamed?{title:name}:{})});}catch(e){setError((e as Error).message);}finally{setBusy(false);onBusy?.(false);}}
 return <div className="structured-editor"><div className="edit-toolbar"><strong>编辑知识条目</strong><button disabled={busy} onClick={()=>setPreview(!preview)}>{preview?'继续编辑':'预览'}</button><button disabled={busy} onClick={onCancel}>取消</button><button disabled={!selectedSeasons.length||busy||checkingName||!!titleError} className="primary" onClick={()=>void save()}>{busy?'保存中…':'保存修改'}</button></div>
  <SeasonFields value={selectedSeasons} onChange={value=>{setSelectedSeasons(value);onDirty(true);}} disabled={busy}/>{(error||lockError)&&<div className="error" role="alert">{error||lockError}<p>草稿仍保留在编辑器中。</p></div>}
  {titleError&&<p className="error" role="alert">{titleError}</p>}{checkingName&&<p className="muted" role="status">正在检查笔记名称…</p>}
  {preview?<JsonReading interactive={false} body={namedBody} nodes={namedBody.nodes} note={{...note,title:name}} onNote={()=>{}}/>:<fieldset disabled={busy} className="node-fields"><NoteTitleField label="笔记名称" value={title} onChange={value=>{setTitle(value);setError('');onDirty(true);}}/>{(note.type==='lineup'||local)&&<label>搜索别名<textarea data-card-completion aria-label="搜索别名" rows={3} value={aliases} onChange={e=>{setAliases(e.target.value);onDirty(true);}}/><small className="muted">{local?'每行一个别名。':'每行一个别名；外网已确认的名称会自动追加。'}</small></label>}{body.nodes.map((n,i)=>{
   if(n.type==='heading'&&n.level===1)return null;
   const lock=entryLock?.(n);return <div key={n.id} className="node-editor" tabIndex={-1}>
   {n.type==='heading'?<><label>标题层级<select aria-label="标题层级" value={n.level} onChange={e=>change(changeHeadingLevel(body.nodes,i,Number(e.target.value)))}>{[1,2,3,4,5,6].map(level=><option key={level} value={level} disabled={level===1||changeHeadingLevel(body.nodes,i,level)===body.nodes}>{level}级标题</option>)}</select></label><label>章节标题<input data-card-completion aria-label="章节标题" value={n.title} onChange={e=>update(i,{title:e.target.value})}/></label></>:<>{lock?.locked&&<button type="button" onClick={lock.enter}>{lock.owner?'接管编辑':'编辑此项'}</button>}{lock?.owner&&<small className="lock-hint">{lock.owner} 正在编辑</small>}<fieldset disabled={lock?.locked}><label>key<input data-card-completion aria-label="条目key" readOnly={!n.show_key} value={n.key} onChange={e=>update(i,{key:e.target.value})}/></label><label className="inline"><input type="checkbox" checked={n.show_key} onChange={e=>update(i,{show_key:e.target.checked,key:e.target.checked?n.key:'正文'})}/>显示key</label><label>内容<ParagraphTextarea data-card-completion aria-label="条目内容" rows={Math.max(3,Math.min(12,Math.ceil(n.value.length/65)))} value={n.value} onChange={e=>update(i,{value:e.target.value})}/></label></fieldset></>}
   <div className="node-actions"><button type="button" disabled={moveNode(body.nodes,i,-1)===body.nodes} onClick={e=>move(i,-1,e.currentTarget)}>上移</button><button type="button" disabled={moveNode(body.nodes,i,1)===body.nodes} onClick={e=>move(i,1,e.currentTarget)}>下移</button><button type="button" onClick={()=>change(removeNode(body.nodes,i))}>{n.type==='heading'?'删除章节及内容':'删除条目'}</button><button type="button" onClick={()=>add('entry',i)}>后插条目</button><button type="button" onClick={()=>add('heading',i)}>后插章节</button>{n.type==='heading'&&n.level<6&&<button type="button" onClick={()=>add('heading',i,true)}>新增子章节</button>}</div>
  </div>})}<div className="action-line"><button type="button" onClick={()=>add('heading')}>添加章节</button><button type="button" onClick={()=>add('entry')}>添加条目</button></div>
  {body.semantics&&Object.keys(body.semantics).length>0&&<KnowledgeFactsEditor name="阵容结构与适用条件" value={body.semantics} onChange={value=>{setBody({...body,semantics:value as Record<string,unknown>});onDirty(true);}}/>}</fieldset>}
 </div>;
}
