import {useProposals,type Proposal} from './Proposals';
import {useCapabilities,useCanEditNote} from './auth';
import {useEditLocks,leaseRef,type Resource,type Lease} from './editLocks';
import {createContext,memo,useCallback,useContext,useEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import type {KnowledgeDocument,KnowledgeNode,Note} from './types';
import {api} from './model';
import {equalValue,replaceScope,scopeNodes} from './noteReviewModel';
import {canMoveEntry,moveNode} from './jsonDocument';
import {NodeFields} from './ReviewFields';
import ReviewComments from './ReviewComments';
import ReviewHistory from './ReviewHistory';
import SectionSync from './SectionSync';
import './noteReview.css';

export type Annotation={id:string;note_id:string;node_id:string;text:string;status:'open'|'resolved';revision:string;created_at:string;result?:string;result_revision?:string;anchor_state:'current'|'changed'|'missing';target:KnowledgeNode[]};
type Draft={surface?:string;id:string;base:Note;body:KnowledgeDocument;hidden:ReadonlySet<string>};
export type InlineSaveLocation={id:string;surface:string;sectionId?:string};
type Review={canSave:boolean;canSync:boolean;canShowReadingMoves:boolean;canMoveInReading:boolean;syncDisabled:boolean;proposals:Proposal[];proposing:boolean;legacyReviews:boolean;readOnly?:boolean;note:Note;positions:ReadonlyMap<string,number>;locks?:ReturnType<typeof useEditLocks>;loss:{lease:Lease;reason:string;at:number}[];draft:Draft|null;dirty:boolean;busy:boolean;uncertain:boolean;error:string;comments:Annotation[];commentNode:string|null;
 moveInReading:(id:string,direction:-1|1,surface?:string)=>Promise<void>;
 startEdit:(id:string,surface?:string)=>void;startComment:(id:string)=>void;openHistory:()=>void;updateDirty:(changed:boolean)=>void;
 cancel:()=>void;save:(changes?:unknown[])=>Promise<void>;saveFileScope?:(nodes:KnowledgeNode[])=>Promise<void>;warn:()=>void;reloadComments:()=>Promise<void>;setExtraDirty:(dirty:boolean)=>void;closeComments:()=>void};
const Context=createContext<Review|null>(null);
export const useReview=()=>useContext(Context);
const noFileReviewAction=()=>{};
const noFileLeaseLosses:Review['loss']=[];

export function FileReviewProvider({note,disabled=false,busy=false,children,onSave,onDirty}:{
 note?:Note;disabled?:boolean;busy?:boolean;children:(active:boolean)=>ReactNode;
 onSave:(document:KnowledgeDocument)=>Promise<void>;onDirty:(dirty:boolean)=>void;
}){
 const [draft,setDraft]=useState<Draft|null>(null),[dirty,setDirty]=useState(false),[error,setError]=useState('');
 const [previousNote,setPreviousNote]=useState(note);
 const saving=useRef(false);
 const body=note?.document;
 const positions=useMemo(()=>new Map(body?.nodes.map((node,index)=>[node.id,index])),[body]);
 if(previousNote!==note){
  setPreviousNote(note);
  setDraft(null);
  setDirty(false);
  setError('');
 }
 if(note?.type!=='lineup'||!body)return <>{children(false)}</>;
 function updateDirty(changed:boolean){setDirty(changed);onDirty(changed);}
 function cancel(){setDraft(null);setError('');updateDirty(false);}
 function warn(){setError('修改未保存，请保存或取消');}
 async function saveDocument(document:KnowledgeDocument){
  if(disabled||busy||saving.current)return;
  saving.current=true;
  setError('');
  try{await onSave(document);cancel();}
  catch(error){setError((error as Error).message+(draft?'；草稿已保留。':''));}
  finally{saving.current=false;}
 }
 const canMoveInReading=!disabled&&!busy&&!draft;
 const review:Review={
  note,positions,draft,dirty,busy,error,canMoveInReading,canShowReadingMoves:true,
  canSave:!disabled,readOnly:disabled,canSync:false,syncDisabled:true,proposals:[],proposing:false,
  legacyReviews:false,loss:noFileLeaseLosses,uncertain:false,comments:[],commentNode:null,
  startEdit(id,surface){
   if(disabled||busy||saving.current||!positions.has(id))return;
   if(dirty){warn();return;}
   setError('');
   setDraft({id,surface,base:note,body,hidden:new Set(scopeNodes(body,id).slice(1).map(n=>n.id))});
  },
  async moveInReading(id,direction){
   if(!canMoveInReading)return;
   const next=moveNode(body.nodes,positions.get(id)??-1,direction);
   if(next!==body.nodes)await saveDocument({...body,nodes:next});
  },
  updateDirty,cancel,warn,
  async saveFileScope(nodes){if(draft)await saveDocument(replaceScope(draft.body,draft.id,nodes));},
  save:async()=>{},reloadComments:async()=>{},
  startComment:noFileReviewAction,openHistory:noFileReviewAction,
  setExtraDirty:noFileReviewAction,closeComments:noFileReviewAction,
 };
 return <Context.Provider value={review}>{children(!!draft)}
  {error&&!draft&&<div className="review-notice" role="alert">{error}<button onClick={()=>setError('')}>关闭提示</button></div>}
 </Context.Provider>;
}

export function ReviewProvider({note,children,onSaved,onInlineSaved,onDirty,externalDirty=false,readOnly=false}:{note?:Note;children:ReactNode;onSaved:(note:Note)=>void;onInlineSaved?:(note:Note|undefined,location:InlineSaveLocation)=>void;onDirty:(dirty:boolean)=>void;externalDirty?:boolean;readOnly?:boolean}){
 const {reviews,inlineEdit,proposeNotes}=useCapabilities();
 const editNotes=useCanEditNote(note?.id);
 readOnly=readOnly||(!proposeNotes&&!editNotes);
 const {items:proposals}=useProposals(note?.id,!!note?.id&&inlineEdit);
 const [loss,setLoss]=useState<{lease:Lease;reason:string;at:number}[]>([]);
 const locks=useEditLocks(note?.id,(lease,reason)=>setLoss(rows=>[...rows,{lease,reason,at:Date.now()}]));
 const requestRef=useRef<{note_id:string;client_id:string;request_id:string;changes:unknown[]}|null>(null);
 const readingMove=useRef<InlineSaveLocation|null>(null);
 const [uncertain,setUncertain]=useState(false);
 const [draft,setDraft]=useState<Draft|null>(null),[extraDirty,setExtra]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const [comments,setComments]=useState<Annotation[]>([]),[commentNode,setCommentNode]=useState<string|null>(null),[history,setHistory]=useState(false);
 const dirtyRef=useRef(false),savingRef=useRef(false);
 const [inlineDirty,setInlineDirty]=useState(false);
 const dirty=inlineDirty||extraDirty;
 const positions=useMemo(()=>new Map(note?.document?.nodes.map((node,index)=>[node.id,index])),[note?.document]);
 async function reloadComments(){if(reviews&&note)setComments(await api<Annotation[]>('annotations?note_id='+encodeURIComponent(note.id)));}
 useEffect(()=>{let live=true;if(reviews&&note)void api<Annotation[]>('annotations?note_id='+encodeURIComponent(note.id)).then(rows=>{if(live)setComments(rows);}).catch(e=>{if(live)setError('批注载入失败：'+e.message);});return()=>{live=false;};},[note?.id,note?.revision,reviews]);
 if(!inlineEdit||!note?.document)return <>{children}</>;
 function warn(){if(!savingRef.current)setError('修改未保存，请保存或取消');}
 function guard(){if(savingRef.current||uncertain)return false;if(readOnly){setError('请先确认最新版本后编辑');return false;}if(dirty||externalDirty){warn();return false;}setError('');return true;}
 function changeDirty(value:boolean){setExtra(value);if(!value&&!inlineDirty)setError(error=>error==='修改未保存，请保存或取消'?'':error);onDirty(value||inlineDirty);}
 const review:Review={canSave:!readOnly&&(proposeNotes||editNotes),canShowReadingMoves:!proposeNotes,canMoveInReading:editNotes&&!readOnly&&!dirty&&!externalDirty&&!busy&&!uncertain&&!draft&&!commentNode&&!history&&locks.online,canSync:editNotes&&!proposeNotes&&note.type==='lineup'&&!!note.player_id&&!!(note.lineup_ids?.length||note.lineup_links?.length||note.lineup_name||note.title.lastIndexOf('-')>0),syncDisabled:readOnly||dirty||externalDirty||busy||!!draft,proposals,proposing:proposeNotes,legacyReviews:reviews,readOnly,note,positions,locks,loss,draft,dirty,busy,uncertain,error,comments,commentNode,
  moveInReading:async(id,direction,surface='body')=>{
   if(!review.canMoveInReading||savingRef.current)return;
   const nodes=note.document!.nodes,index=positions.get(id)??-1;
   if(!canMoveEntry(nodes,index,direction))return;
   const left=Math.min(index,index+direction);
   const headings=nodes.slice(0,left).reverse().filter(n=>n.type==='heading');
   const boundary=headings[0]?.id;
   const sectionId=headings.find(n=>n.level===2)?.id;
   savingRef.current=true;setBusy(true);setError('');
   const pair:Lease[]=[];
   try{
    for(const node of nodes.slice(left,left+2)){
     const lease=await locks.acquire({kind:'entry',id:node.id});
     pair.push(lease);
     if(!equalValue(lease.baseline.node,node)||lease.baseline.section.at(-1)?.id!==boundary)
      throw new Error('段落已更新，请重新载入后调整顺序。');
    }
   }catch(error){
    await locks.release();
    setError((error as Error).message);
    setBusy(false);
    return;
   }finally{savingRef.current=false;}
   readingMove.current={id,surface,sectionId};
   await review.save([{kind:'move',leases:pair.map(leaseRef)}]);
  },
  startEdit:(id,surface)=>{if(!guard())return;setCommentNode(null);dirtyRef.current=false;setInlineDirty(false);const body=note.document!;setDraft({id,surface,base:note,body,hidden:new Set(scopeNodes(body,id).slice(1).map(n=>n.id))});},
  startComment:id=>{if(!guard())return;setDraft(null);setCommentNode(id);},
  openHistory:()=>{if(!guard())return;setDraft(null);setCommentNode(null);setHistory(true);},
  updateDirty:changed=>{if(!draft)return;if(changed!==dirtyRef.current){dirtyRef.current=changed;setInlineDirty(changed);onDirty(changed||extraDirty);}},
  cancel:()=>{setUncertain(false);requestRef.current=null;void locks.release();setDraft(null);setInlineDirty(false);dirtyRef.current=false;setError('');onDirty(extraDirty);},
  save:async(changes)=>{
   const direct=readingMove.current;
   if((!draft&&!direct)||savingRef.current)return;
   if(readOnly||(!proposeNotes&&!editNotes)){setError('当前笔记暂停编辑，草稿已保留');return;}
   const replay=!changes&&requestRef.current;
   if(!replay&&(readOnly||(!proposeNotes&&!editNotes)||!locks.online)){setError('请恢复连接并确认最新版本后保存，草稿已保留');return;}
   if(!replay&&!changes?.length)return;
   if(!replay)requestRef.current={note_id:note.id,client_id:locks.clientId,request_id:crypto.randomUUID(),changes:changes!};
   const payload=requestRef.current!;savingRef.current=true;setBusy(true);setError('');
   try{const saved=proposeNotes?undefined:await api<Note>('notes/'+encodeURIComponent(note.id)+'/entries','PUT',payload);
    if(proposeNotes){await api('proposals','POST',payload);window.dispatchEvent(new Event('wxq:proposals-changed'));}
    if(direct)onInlineSaved?.(saved,direct);
    else if(draft){
     const index=draft.body.nodes.findIndex(n=>n.id===draft.id);
     const section=draft.body.nodes.slice(0,index+1).reverse().find(n=>n.type==='heading'&&n.level>1);
     onInlineSaved?.(saved,{id:draft.id,surface:draft.surface??'body',sectionId:section?.id});
    }
    requestRef.current=null;readingMove.current=null;setUncertain(false);void locks.release();setDraft(null);setInlineDirty(false);dirtyRef.current=false;setError('');onDirty(false);if(saved&&!onInlineSaved)onSaved(saved);
   }catch(e){const status=(e as Error&{status?:number}).status;const unknown=!status||status>=500;setUncertain(unknown);if(!unknown){requestRef.current=null;if(direct){readingMove.current=null;void locks.release();}}setError((e as Error).message+(unknown?'；保存结果尚未确认，请重试核对。':direct?'；请核对段落后重试。':'；草稿已保留。'));}
   finally{savingRef.current=false;setBusy(false);}
  },
  warn,reloadComments,setExtraDirty:changeDirty,closeComments:()=>{setCommentNode(null);setExtra(false);onDirty(false);}};
 return <Context.Provider value={review}>{children}{error&&!draft&&<div className="review-notice" role="alert">{error}{uncertain&&readingMove.current?<button disabled={busy} onClick={()=>void review.save()}>重试核对保存结果</button>:<button onClick={()=>setError('')}>关闭提示</button>}</div>}
 {commentNode&&<ReviewComments review={review}/>}
 {history&&<ReviewHistory readOnly={readOnly} note={note} onDirty={changeDirty} onSaved={saved=>{setHistory(false);setExtra(false);setError('');onDirty(false);if(saved)onSaved(saved);}} onClose={()=>{setHistory(false);setExtra(false);onDirty(false);}}/>}
 </Context.Provider>;
}
export function NodeActions({node,surface}:{node:KnowledgeNode;surface?:string}){
 const review=useReview();if(!review)return null;
 const title=node.type==='heading'?node.title:node.show_key?node.key:'正文';
 const owner=node.type==='entry'?review.locks?.owner({kind:'entry',id:node.id}):undefined;
 const count=review.comments.filter(c=>c.node_id===node.id&&c.status==='open').length;
 const nodes=review.note.document!.nodes;
 const index=node.type==='entry'&&review.canShowReadingMoves?(review.positions.get(node.id)??-1):-1;
 return <span className="node-review-actions"><button type="button" disabled={review.readOnly||review.busy||!!owner&&review.proposing} aria-label={(node.type==='heading'?'编辑章节：':'编辑段落：')+title} onClick={()=>review.startEdit(node.id,surface)}>{owner&&!review.proposing?'接管编辑':'编辑'}</button>{review.canSync&&<SectionSync key={review.note.id} note={review.note} nodeId={node.id} disabled={review.syncDisabled}/>} {owner&&<small className="lock-hint">{owner.owner} 正在编辑 · 已锁定</small>}{review.legacyReviews&&<button type="button" aria-label={'批注：'+title} onClick={()=>review.startComment(node.id)}>批注{count>0&&<span className="annotation-count">{count}</span>}</button>}
 {index>=0&&([-1,1] as const).map(direction=>{
  const label=direction===-1?'上移':'下移';
  return <button key={direction} type="button" aria-label={label+'：'+title}
   disabled={!review.canMoveInReading||!canMoveEntry(nodes,index,direction)}
   onClick={()=>void review.moveInReading(node.id,direction,surface)}>{label}</button>;
 })}
 </span>;
}
export function HistoryButton(){const review=useReview();return review?.legacyReviews?<><button onClick={review.openHistory}>历史版本</button><button onClick={()=>review.startComment('*')}>全部批注{review.comments.some(c=>c.status==='open')&&`（${review.comments.filter(c=>c.status==='open').length}）`}</button></>:null;}
export function InlineReviewEditor(){
 const review=useReview();if(!review?.draft)return null;
 return <LocalInlineEditor key={review.draft.id+'|'+review.draft.surface} review={review} draft={review.draft}/>;
}
const DraftFields=memo(function DraftFields({source,original,onChange}:{
 source:KnowledgeNode;original:KnowledgeNode;onChange:(node:KnowledgeNode,source:KnowledgeNode)=>void;
}){
 const [draft,setDraft]=useState({source,value:source});
 if(draft.source!==source)setDraft({source,value:source});
 return <NodeFields node={draft.source===source?draft.value:source} original={original} onChange={value=>{
  setDraft({source,value});onChange(value,source);
 }}/>;
});
function LocalInlineEditor({review,draft}:{review:Review;draft:Draft}){
 const initial=useMemo(()=>scopeNodes(draft.base.document!,draft.id),[draft.base,draft.id]);
 const originals=useRef(new Map(initial.map(n=>[n.id,n]))),targets=useRef(new Map<string,Resource>());
 const [nodes,setNodes]=useState(initial),[message,setMessage]=useState(''),[acquiring,setAcquiring]=useState('');
 const local=useRef(nodes),chapter=initial[0]?.type==='heading';
 const edits=useRef(new Map<string,KnowledgeNode>()),structureDirty=useRef(false);
 const dirtyChanged=useRef(review.updateDirty);dirtyChanged.current=review.updateDirty;
 const edited=useRef(new Set<string>());
 const swaps=useRef<[string,string][]>([]);
 const sorting=swaps.current.length>0;
 const contentDirty=!sorting&&review.dirty;
 const editor=useRef<HTMLElement>(null);
 const locks=review.locks,processed=useRef(review.loss.length);
 const online=locks?.online??true;
 function update(next:KnowledgeNode[]){local.current=next;setNodes(next);structureDirty.current=!equalValue(next.map(n=>n.id),[...originals.current.keys()]);review.updateDirty(structureDirty.current||!!edited.current.size);}
 function targetFor(n:KnowledgeNode):Resource{return targets.current.get(n.id)??{kind:'entry',id:n.id};}
 const updateNode=useCallback((node:KnowledgeNode,source:KnowledgeNode)=>{
  if(equalValue(node,source))edits.current.delete(node.id);else edits.current.set(node.id,node);
  if(equalValue(node,originals.current.get(node.id)))edited.current.delete(node.id);else edited.current.add(node.id);
  dirtyChanged.current(structureDirty.current||!!edited.current.size);
 },[]);
 function removeDraftNode(node:KnowledgeNode){
  const target=targetFor(node);
  const next=local.current.filter(current=>current.id!==node.id);
  edits.current.delete(node.id);edited.current.delete(node.id);
  update(next);
  if(!originals.current.has(node.id)&&!next.some(current=>JSON.stringify(targetFor(current))===JSON.stringify(target))){
   targets.current.delete(node.id);
   void locks?.release(target);
  }
 }
 async function enter(n:KnowledgeNode){if(!locks)return;const target=targetFor(n);setAcquiring(n.id);setMessage('');try{
  const lease=await locks.acquire(target,!review.proposing);targets.current.set(n.id,target);
  const fresh=lease.baseline.node;
  if(sorting&&fresh&&!equalValue(fresh,originals.current.get(n.id))){
   await locks.release(target);
   setMessage('段落已更新，请重新载入后调整顺序。');
   return;
  }
  if(fresh&&!equalValue(fresh,originals.current.get(n.id))){
   const changed=edited.current.has(n.id),current=edits.current.get(n.id)??local.current.find(v=>v.id===n.id);
   originals.current.set(n.id,fresh);
   edits.current.delete(n.id);edited.current.delete(n.id);
   // Preserve the draft while rebasing its editable fields onto refreshed metadata.
   const rebased=changed&&current?.type==='entry'&&fresh.type==='entry'?{...fresh,key:current.key,value:current.value,show_key:current.show_key}:fresh;
   if(!equalValue(rebased,fresh))edited.current.add(n.id);
   update(local.current.map(v=>v.id===n.id?rebased:v));
   setMessage(changed?'最新正文已变化，草稿保留并显示与最新正文的差异；请核对后保存。':'条目已有更新，已载入最新内容，请核对后编辑。');
  }
 }catch(e){setMessage((e as Error).message);}finally{setAcquiring('');}}
 useEffect(()=>{if(!chapter&&initial[0])void enter(initial[0]);return()=>{void locks?.release();};},[]);
 useEffect(()=>{const losses=review.loss.slice(processed.current);processed.current=review.loss.length;for(const loss of losses){const affected=[...targets.current].filter(([,t])=>JSON.stringify(t)===JSON.stringify(loss.lease.resource)).map(([id])=>id);
  if(swaps.current.length&&loss.lease.resource.kind==='entry'){
   setMessage('排序所需的编辑权限已暂停，排序草稿已保留。');
   continue;
  }
  if(loss.reason==='admin_takeover'){
   let next=local.current.filter(n=>!affected.includes(n.id)||originals.current.has(n.id));
   for(const id of affected){const original=originals.current.get(id);if(original){const index=next.findIndex(n=>n.id===id);if(index>=0)next=next.map(n=>n.id===id?original:n);else {const position=initial.findIndex(n=>n.id===id);next.splice(Math.min(position,next.length),0,original);}}edits.current.delete(id);edited.current.delete(id);targets.current.delete(id);}
   update(next);setMessage('管理员已接管或确认此条，该条未提交草稿已清空。其他修改保留。');
  }else setMessage('编辑权限已暂停，草稿已保留。请重新取得编辑权限并核对正文。');}
 },[review.loss]);
 async function insert(at:number){
  if(acquiring)return;
  const before=local.current.slice(0,at),anchor=[...before].reverse().find(n=>originals.current.has(n.id));if(!anchor){setMessage('请从章节内插入条目');return;}
  const all=draft.base.document!.nodes;let section:string|undefined;
  for(const n of all){if(n.type==='heading')section=n.id;if(n.id===anchor.id)break;}
  if(!section)return;const target:Resource={kind:'slot',section_id:section,left_id:anchor.id};setAcquiring('insert');
  try{if(locks)await locks.acquire(target,!review.proposing);const node:KnowledgeNode={id:crypto.randomUUID(),type:'entry',key:'新条目',show_key:true,value:''};targets.current.set(node.id,target);update([...local.current.slice(0,at),node,...local.current.slice(at)]);}catch(e){setMessage((e as Error).message);}finally{setAcquiring('');}
 }
 const sibling=nodes.find(n=>n.type==='heading'&&!originals.current.has(n.id));
 async function insertSibling(){
  const heading=initial[0],tail=initial.at(-1);
  if(acquiring||sibling||heading?.type!=='heading'||heading.level===1||!tail)return;
  const lastHeading=[...initial].reverse().find(n=>n.type==='heading')!;
  const target:Resource={kind:'slot',section_id:lastHeading.id,left_id:tail.id};
  setAcquiring('sibling');setMessage('');
  try{
   if(locks)await locks.acquire(target,!review.proposing);
   const node:KnowledgeNode={id:crypto.randomUUID(),type:'heading',level:heading.level,title:'',space:' ',separator:'\n\n'};
   targets.current.set(node.id,target);
   update([...local.current,node]);
  }catch(e){setMessage((e as Error).message);}finally{setAcquiring('');}
 }
 function blur(n:KnowledgeNode,e:React.FocusEvent){
  if(e.currentTarget.contains(e.relatedTarget as Node|null)||acquiring||
     swaps.current.some(pair=>pair.includes(n.id)))return;
  if(equalValue(edits.current.get(n.id)??n,originals.current.get(n.id)))void locks?.release(targetFor(n));
 }
 async function move(index:number,direction:-1|1){
  const current=local.current,next=moveNode(current,index,direction);
  if(acquiring||contentDirty||!chapter||review.proposing||next===current)return;
  const left=Math.min(index,index+direction);
  const pair:[string,string]=[current[left].id,current[left+1].id];
  setAcquiring('move');
  setMessage('');
  const acquired:Resource[]=[];
  try{
   if(locks)for(const id of pair){
    const target:Resource={kind:'entry',id};
    let lease=locks.get(target);
    if(!lease){lease=await locks.acquire(target);acquired.push(target);}
    if(!equalValue(lease.baseline.node,originals.current.get(id)))
     throw new Error('段落已更新，请重新载入后调整顺序。');
   }
   if(local.current!==current)throw new Error('草稿已变化，请重新选择移动位置。');
   const previous=swaps.current.at(-1);
   if(equalValue(next,[...originals.current.values()]))swaps.current=[];
   else if(previous?.[0]===pair[1]&&previous[1]===pair[0])swaps.current.pop();
   else swaps.current.push(pair);
   update(next);
   const moved=current[index].id;
   requestAnimationFrame(()=>{
    const row=[...editor.current?.querySelectorAll<HTMLElement>('[data-entry]')??[]]
     .find(element=>element.dataset.entry===moved);
    const button=row?.querySelector<HTMLButtonElement>(`button[data-move="${direction}"]:enabled`);
    (button??row)?.focus({preventScroll:true});
   });
  }catch(error){
   for(const target of acquired)void locks?.release(target);
   setMessage((error as Error).message);
  }finally{setAcquiring('');}
 }
 function save(){
  if(review.saveFileScope){
   const next=nodes.map(node=>edits.current.get(node.id)??node);
   if(sibling&&next.some(node=>node.id===sibling.id&&node.type==='heading'&&!node.title.trim())){
    setMessage('请输入新章节标题。');return;
   }
   setMessage('');
   void review.saveFileScope(next);
   return;
  }
  if(!locks)return;
  const changes:unknown[]=[];
  if(sorting){
   for(const pair of swaps.current){
    const leases=pair.map(id=>locks.get({kind:'entry',id}));
    if(!leases[0]||!leases[1]){setMessage('请重新取得参与排序的段落编辑权限后再保存。');return;}
    changes.push({kind:'move',leases:[leaseRef(leases[0]),leaseRef(leases[1])]});
   }
   void review.save(changes);
   return;
  }
  for(const source of nodes){const n=edits.current.get(source.id)??source;if(n.type!=='entry'||equalValue(n,originals.current.get(n.id)))continue;const lease=locks.get(targetFor(n));if(!lease){setMessage('请重新取得所有已修改条目的编辑权限后再保存。');return;}changes.push({kind:originals.current.has(n.id)?'update':'insert',node:n,lease:leaseRef(lease)});}
  for(const n of originals.current.values()){if(n.type!=='entry'||nodes.some(v=>v.id===n.id))continue;const lease=locks.get(targetFor(n));if(!lease){setMessage('删除条目的权限已暂停，请先恢复条目并重新取得权限。');return;}changes.push({kind:'delete',lease:leaseRef(lease)});}
  if(sibling){
   const lease=locks.get(targetFor(sibling));
   if(!lease){setMessage('请重新取得章节插入位置的编辑权限。');return;}
   const node=edits.current.get(sibling.id)??sibling;
   if(node.type!=='heading'||!node.title.trim()){setMessage('请输入新章节标题。');return;}
   changes.push({kind:'insert',node,sibling_of:draft.id,lease:leaseRef(lease)});
  }
  void review.save(changes);
 }
 return <section ref={editor} className="inline-review-editor" aria-label="局部编辑">
 <div className="review-toolbar"><strong>{chapter?'编辑章节':'编辑段落'}</strong><button disabled={review.busy||!!acquiring} onClick={review.cancel}>取消</button>{review.uncertain&&<button disabled={review.busy} onClick={()=>void review.save()}>重试核对保存结果</button>}<button disabled={review.uncertain||review.busy||!!acquiring||!review.dirty||!review.canSave||!online} className="primary" onClick={save}>{review.busy?'保存中…':review.proposing?'暂存待确认':'保存'}</button></div>
 {sorting&&<p role="status">正在调整顺序。保存或取消排序后可修改正文、插入或删除条目。</p>}
 {chapter&&!review.proposing&&contentDirty&&<p role="status">先保存或取消正文修改，再调整顺序。</p>}
 {locks&&!review.canSave&&<p role="status">正在等待同步或确认最新版本，草稿已保留。</p>}{!online&&<p role="status">连接中断，编辑已暂停；草稿保留。</p>}
 {(review.error||message)&&<p className="error" role="alert">{review.error||message}</p>}
 <fieldset disabled={review.readOnly||review.busy||review.uncertain}>{nodes.map((n,i)=>{const target=targetFor(n),lease=locks?.get(target),owner=locks?.owner(target),editable=!locks||!!lease;return <div key={n.id} className="entry-edit-row" data-entry={n.id} tabIndex={-1} onBlur={e=>blur(n,e)}>
 {n.type==='heading'?(n.id===sibling?.id?<>
  {!editable&&<button disabled={!!acquiring} onClick={()=>void enter(n)}>重新取得编辑权限</button>}
  <fieldset disabled={!editable}><DraftFields source={n} original={n} onChange={updateNode}/></fieldset>
  <button onClick={()=>removeDraftNode(n)}>取消新增章节</button>
 </>:<strong>{n.title}</strong>):<><div className="entry-lock-status">{owner&&<span className="lock-hint">{owner.owner} 正在编辑 · 已锁定</span>}{!editable&&<button disabled={!!acquiring||!!owner&&review.proposing} onClick={()=>void enter(n)}>{acquiring===n.id?'正在取得权限…':owner&&!review.proposing?'接管编辑':'编辑此项'}</button>}{editable&&<small>正在编辑</small>}</div><fieldset disabled={!editable||sorting||acquiring==='move'}><DraftFields source={n} original={originals.current.get(n.id)??n} onChange={updateNode}/></fieldset></>}
 <div className="scope-insert-actions">{n.type==='entry'&&<>
 {chapter&&!review.proposing&&([-1,1] as const).map(direction=><button key={direction} type="button" data-move={direction}
  disabled={!!acquiring||!online||contentDirty||!canMoveEntry(nodes,i,direction)}
  onClick={()=>void move(i,direction)}>{direction===-1?'上移':'下移'}</button>)}
 {chapter&&<><button disabled={sorting||!!acquiring} onClick={()=>void insert(i)}>在前面插入</button><button disabled={sorting||!!acquiring} onClick={()=>void insert(i+1)}>在后面插入</button></>}<button disabled={!editable||sorting||!!acquiring} onClick={()=>removeDraftNode(n)}>删除条目</button></>}{n.type==='heading'&&n.id!==sibling?.id&&<button disabled={sorting||!!acquiring} onClick={()=>void insert(i+1)}>章节开头插入条目</button>}</div></div>;})}{[...originals.current.values()].filter(n=>n.type==='entry'&&!nodes.some(v=>v.id===n.id)).map(n=><div className="entry-edit-row" key={'deleted-'+n.id}><del>{n.type==='entry'?n.key:''} · 待删除</del>{n.type==='entry'&&<p>{n.value}</p>}{locks&&!locks.get(targetFor(n))&&<button onClick={()=>void enter(n)}>重新取得删除权限</button>}<button onClick={()=>{const next=[...local.current];const index=initial.findIndex(v=>v.id===n.id);next.splice(Math.min(index,next.length-(sibling?1:0)),0,n);update(next);void locks?.release(targetFor(n));}}>恢复条目</button></div>)}{chapter&&<><button disabled={sorting||!!acquiring} onClick={()=>void insert(local.current.length-(sibling?1:0))}>章节末尾插入条目</button>{!sibling&&<button disabled={sorting||!!acquiring} onClick={()=>void insertSibling()}>新增同级章节</button>}</>}</fieldset>
 </section>;
}
export type {Review};
