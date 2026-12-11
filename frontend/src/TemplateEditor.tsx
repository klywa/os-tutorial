import {invalidDirectPaths,TemplateUtteranceSlots} from './TemplateUtteranceSlots';
import {UtteranceLength} from './TemplateUtterances';
import {effectiveExpression,groupDiffKeys,orderTemplateEvents,templateExplanationFields,templateGameModes,templateRangeValues,selectedTemplateVersions} from './templates';
import {seasons} from './seasons';
import {keyedTemplateSyntax,registeredEvent,slotToken,wildcardKey} from './templateV04';
import {TemplateConditionPreview} from './TemplateConditionPreview';
import ConditionTextEditor from './ConditionTextEditor';
import {conditionExpressionError,resolveConditionDraft,templateLineupScope} from './templateConditionText';
import {prepareConditionDraftGroup} from './conditionDiagnostics';
import TemplateScopeFields from './TemplateScopeFields';
import {fileTemplateScopeName} from './templateFile';
import TemplateRuleEditor from './TemplateRuleEditor';
import {completeTree,emptyTree,findPathOption,listPaths,newLeaf,renderRule,treeEntities,type ConditionCatalog,type ConditionNode} from './templateRules';
import {useContext,useEffect,useId,useMemo,useRef,useState,type ReactNode} from 'react';
import MetadataSuggestions,{TemplateMetadataChoices,templateMetadataScope} from './MetadataSuggestions';
import {categoryNames,EntityChip,ReadingCards,useCards} from './EntityCards';
import TemplateGroupCardFrame,{TemplateCardUtterances} from './TemplateGroupCardFrame';
import TemplateCardTrigger from './TemplateCardTrigger';
import TemplateInlineMetadata from './TemplateInlineMetadata';
import {TemplateRangeChoices} from './TemplateRangeFields';
import {canonicalTemplateName,changeTemplateArgument} from './templateInlineTrigger';
import {detectTemplateCardReferences} from './templateEntityIndex';
import NewTemplateParameter from './NewTemplateParameter';
import type {Entity,Note} from './types';
import {deriveTemplateEntities,parseConditionValue,placeholderKeys,templateExplanationLimit,templateId,valueText,type TemplateCondition,type TemplateEvent,type TemplateGroup,type TemplateParameter,type TemplateRange} from './templates';

export function TemplateDialog({title,onClose,children,wide=false,className=''}:{title:string;onClose:()=>void;children:ReactNode;wide?:boolean;className?:string}){
 const panel=useRef<HTMLElement>(null),closeRef=useRef(onClose);closeRef.current=onClose;
 useEffect(()=>{
  const previous=document.activeElement as HTMLElement,node=panel.current;
  (node?.querySelector<HTMLElement>('[data-dialog-initial-focus]')??node?.querySelector<HTMLElement>('input,button,textarea,select'))?.focus({preventScroll:true});
  function key(event:KeyboardEvent){
   if(event.key!=='Escape'&&event.key!=='Tab')return;
   const dialogs=document.querySelectorAll('.template-dialog[aria-modal="true"]');
   if(node!==dialogs[dialogs.length-1])return;
   if(event.key==='Escape'&&!event.isComposing&&event.keyCode!==229){event.preventDefault();closeRef.current();}
   if(event.key!=='Tab'||!node)return;
   const focusable=Array.from(node.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),textarea:not(:disabled),select:not(:disabled),summary,[tabindex="0"]'))
    .filter(element=>{
     const container=element.matches('details > summary')?element.parentElement?.parentElement:element;
     return element.getClientRects().length>0&&!container?.closest('details:not([open])');
    });
   const first=focusable[0],last=focusable.at(-1),active=document.activeElement;
   if(event.shiftKey&&active===first){event.preventDefault();last?.focus();}
   else if(!event.shiftKey&&active===last){event.preventDefault();first?.focus();}
  }
  document.addEventListener('keydown',key);
  return ()=>{document.removeEventListener('keydown',key);previous?.focus({preventScroll:true});};
 },[]);
 return <div className="template-overlay"><section ref={panel} className={['template-dialog',wide?'template-dialog-wide':'',className].filter(Boolean).join(' ')} role="dialog" aria-modal="true" aria-label={title}><header><h2>{title}</h2><button type="button" aria-label={'关闭'+title} onClick={onClose}>×</button></header>{children}</section></div>;
}
export function ConditionInput({condition,parameter,onChange}:{condition:TemplateCondition;parameter?:TemplateParameter;onChange:(value:unknown)=>void}){
 const cards=useCards();if(!parameter)return <span className="error">请选择参数</span>;
 if(parameter.type==='entity'){const value=condition.value as {id:string;name:string}|null;return <select aria-label="实体条件值" value={value?.id??''} onChange={e=>{const card=cards.find(c=>c.id===e.target.value);onChange(card?{id:card.id,name:card.name}:null);}}><option value="">选择实体卡牌</option>{value?.id&&!cards.some(c=>c.id===value.id)&&<option value={value.id} disabled>{value.name||value.id}（资料暂缺/已下架）</option>}{cards.filter(c=>!parameter.entity_categories?.length||parameter.entity_categories.includes(c.category)).map(c=><option key={c.id} value={c.id}>{c.name}{c.awakened?'（觉醒）':''}</option>)}</select>;}
 if(parameter.type==='boolean')return <select aria-label="是或否" value={String(condition.value??'')} onChange={e=>onChange(e.target.value==='true')}><option value="">请选择</option><option value="true">是</option><option value="false">否</option></select>;
 const values=Array.isArray(condition.value)?condition.value:[condition.value,''];return <><input aria-label={condition.operator==='between'?'条件下限':'条件值'} type={parameter.type==='number'?'number':'text'} step="any" value={String(condition.operator==='between'?values[0]??'':condition.value??'')} onChange={e=>onChange(condition.operator==='between'?[e.target.value,values[1]]:e.target.value)} list={'suggest-'+condition.id}/>{condition.operator==='between'&&<><span>至</span><input aria-label="条件上限" type="number" step="any" value={String(values[1]??'')} onChange={e=>onChange([values[0],e.target.value])}/></>}<datalist id={'suggest-'+condition.id}>{(parameter.suggestions??[]).map((s,i)=><option key={i} value={valueText(s)}/>)}</datalist></>;
}
function TemplateTagInput({tags,onChange,label='标签'}:{tags:string[];onChange:(next:string[])=>void;label?:string}){
 const [value,setValue]=useState('');
 const choices=useContext(TemplateMetadataChoices);
 const field=useRef<HTMLInputElement>(null);
 function add(input:string){
  const tag=input.trim();
  if(tag&&!tags.includes(tag))onChange([...tags,tag]);
  setValue('');
 }
 return <div onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))add(value);}}>
  <label>{label}<input ref={field} value={value} maxLength={40} onChange={e=>setValue(e.target.value)}
   onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing){e.preventDefault();add(value);}}}/></label>
  <div className="template-chips">{tags.map(tag=><button type="button" key={tag} onClick={()=>onChange(tags.filter(item=>item!==tag))} aria-label={'移除'+label+' '+tag}>{tag} ×</button>)}</div>
  <MetadataSuggestions scope={templateMetadataScope(label)} label={'匹配'+label} query={value}
   choices={(label==='批次'?choices.batch:choices.tags).filter(tag=>!tags.includes(tag))}
   onPick={tag=>{field.current?.focus();add(tag);}}/>
 </div>;
}

function trimRange(value:TemplateRange|undefined,previous?:TemplateRange):TemplateRange|undefined{
 if(!Array.isArray(value))return value?.trim();
 const prior=Array.isArray(previous)?[...previous]:[];
 const values=value.flatMap(item=>{
  const index=prior.indexOf(item);
  if(index>=0){prior.splice(index,1);return [item];}
  return item.trim()?[item.trim()]:[];
 });
 return values.length?values:undefined;
}

export function prepareEditorGroup(draft:TemplateGroup,event:TemplateEvent,previous?:TemplateGroup,
 options:{localFile?:boolean;catalog?:ConditionCatalog}={}):TemplateGroup{
 const changed=(field:keyof TemplateGroup)=>!previous||JSON.stringify(draft[field])!==JSON.stringify(previous[field]);
 const changedEvent=changed('event_id'),changedSyntax=changed('syntax_version');
 if(changed('explanation')&&Array.from(draft.explanation??'').length>templateExplanationLimit)
  throw new Error('说明与依据最多可填写 300 字');
 if(previous&&changed('name')&&!draft.name.trim())throw new Error('请填写模板组名称');
 const previousLines=new Map(previous?.utterances.map(row=>[row.id,row.text]));
 const lines=draft.utterances.filter(row=>changedEvent||changedSyntax||previousLines.get(row.id)!==row.text);
 if((changed('utterances')&&!draft.utterances.length)||lines.some(row=>!row.text.trim()))
  throw new Error('至少填写一条完整话术');
 if((changedEvent||changed('editor_mode')||changed('condition_tree'))&&draft.editor_mode!=='text'&&draft.condition_tree&&!completeTree(draft.condition_tree))
  throw new Error('请填写完整的条件，并为每个子组添加条件');
 if(draft.editor_mode!=='text'&&draft.condition_tree&&(changedEvent||changed('condition_tree')||changed('editor_mode'))){
  const paths=listPaths(event,options.catalog);
  function leaves(tree:ConditionNode):Extract<ConditionNode,{kind:'leaf'}>[]{
   return tree.kind==='leaf'?[tree]:tree.children.flatMap(leaves);
  }
  const prior=previous?.condition_tree&&!changedEvent&&!changed('editor_mode')?leaves(previous.condition_tree).map(row=>JSON.stringify(row)):[];
  for(const row of leaves(draft.condition_tree)){
   const i=prior.indexOf(JSON.stringify(row));
   if(i>=0){prior.splice(i,1);continue;}
   if(row.operator&&row.operator!=='in'&&!findPathOption(paths,row.right)&&findPathOption(paths,row.left)?.type==='int'
      &&!Number.isInteger(Number(row.right)))throw new Error('该条件需要整数');
  }
 }
 if(changed('priority')&&!Number.isSafeInteger(draft.priority??0))throw new Error('优先级必须是整数');
 const priorConditions=new Map(previous?.conditions.map(row=>[row.id,row]));
 const conditions=draft.conditions.map(condition=>{
  if(!changedEvent&&JSON.stringify(priorConditions.get(condition.id))===JSON.stringify(condition))return condition;
  const parameter=event.parameters.find(row=>row.key===condition.parameter_key);
  if(!parameter)throw new Error('条件引用了不存在的参数');
  const value=condition.value,range=Array.isArray(value)?value:[],entity=value as {id?:string;name?:string}|null;
  return {...condition,value:parseConditionValue(parameter.type,condition.operator,
   parameter.type==='entity'?String(entity?.id??''):String(condition.operator==='between'?range[0]??'':value??''),
   parameter.type==='entity'?String(entity?.name??''):String(range[1]??''))};
 });
 if(!keyedTemplateSyntax(draft.syntax_version)){
  for(const {text} of lines){
   const unknown=placeholderKeys(text).filter(key=>!event.parameters.some(parameter=>parameter.key===key));
   if(unknown.length)throw new Error('话术引用未知参数：'+unknown.join('、'));
   if(options.localFile){
    const invalid=invalidDirectPaths(text,event,options.catalog);
    if(invalid.length)throw new Error('话术引用需要可用的单值路径：'+[...new Set(invalid)].join('、'));
   }
  }
 }
 const value={...draft,conditions};
 if(!previous)value.name=canonicalTemplateName(draft,event)??event.name;
 else if(changed('name'))value.name=draft.name.trim();
 for(const field of ['mode','version'] as const)if(changed(field))value[field]=trimRange(draft[field],previous?.[field]);
 return prepareConditionDraftGroup(value,event,previous);
}

export type TemplateEditorScratch={draft?:TemplateGroup;conditionText?:string;addedParameters?:TemplateParameter[];parameterAdding?:boolean;resolve?:boolean;error?:string;busy?:boolean;onComplete?:()=>void};
export default function TemplateEditor({group,review=false,creating=false,embedded=false,localFile=false,allowEventParameters=true,scopeName,entities:archivedEntities=[],conditionLinks={},catalog,events,players,lineups,annotator,onSave,onSaveAllConditions,onSaveAndApprove,onClose,onDirty,onOpenEventSettings,formalConflict,scratch}:{group:TemplateGroup;scratch?:TemplateEditorScratch;review?:boolean;creating?:boolean;embedded?:boolean;localFile?:boolean;allowEventParameters?:boolean;scopeName?:(id:string|null)=>string;catalog?:ConditionCatalog;entities?:{id:string;name:string}[];conditionLinks?:Record<string,{id:string;name:string}[]>;events:TemplateEvent[];players:Entity[];lineups:Note[];annotator:boolean;onSave:(group:TemplateGroup,event?:TemplateEvent,resolve?:boolean)=>Promise<void>;onSaveAllConditions?:(group:TemplateGroup)=>Promise<void>;onSaveAndApprove?:(group:TemplateGroup,event?:TemplateEvent,resolve?:boolean)=>Promise<void>;formalConflict?:string;onClose:()=>void;onDirty?:(dirty:boolean)=>void;onOpenEventSettings?:()=>void}){
 const [draft,setDraft]=useState(()=>scratch?.draft??structuredClone(group)),[busy,setBusy]=useState(!!scratch?.busy),[error,setError]=useState(scratch?.error??'');const cards=useCards(),lastText=useRef<HTMLTextAreaElement|null>(null);
 const utteranceSection=useRef<HTMLElement>(null);
 const [conditionText,setConditionText]=useState(scratch?.conditionText);
 const [resolve,setResolve]=useState(!!scratch?.resolve),uid=useId();
 const [addedParameters,setAddedParameters]=useState<TemplateParameter[]>(scratch?.addedParameters??[]),[parameterAdding,setParameterAdding]=useState(!!scratch?.parameterAdding);
 const baseEvent=events.find(e=>e.id===draft.event_id);
 const event=baseEvent&&addedParameters.length?{...baseEvent,parameters:[...baseEvent.parameters,...addedParameters]}:baseEvent;
 const dirty=JSON.stringify(draft)!==JSON.stringify(group)||conditionText!==undefined||addedParameters.length>0||parameterAdding;
 useEffect(()=>{onDirty?.(dirty);return()=>onDirty?.(false);},[dirty,onDirty]);
 useEffect(()=>{if(scratch)Object.assign(scratch,{draft,conditionText,addedParameters,parameterAdding,resolve,error});},[scratch,draft,conditionText,addedParameters,parameterAdding,resolve,error]);
 const mounted=useRef(true);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
 function setSaving(value:boolean){
  if(scratch){scratch.busy=value;if(!value)scratch.onComplete?.();}
  if(mounted.current)setBusy(value);
 }
 useEffect(()=>{if(scratch)scratch.onComplete=()=>{if(mounted.current){setBusy(!!scratch.busy);setError(scratch.error??'');}};return()=>{if(scratch)scratch.onComplete=undefined;};},[scratch]);
 function close(){if(!busy&&(!dirty||confirm('有未保存的模板修改，确定放弃吗？')))onClose();}
 function patch(value:Partial<TemplateGroup>){
  if(value.editor_mode==='tree'&&value.condition_tree)value.related_entities=treeEntities(value.condition_tree,listPaths(event,catalog),cards,catalog?.unit_types);
  setDraft(d=>({...d,...value}));}
 function addParameter(parameter:TemplateParameter){
  setAddedParameters(p=>[...p,parameter]);
  const existing=draft.condition_tree??emptyTree();
  if(draft.editor_mode!=='text'){
   const paths=listPaths(event?{...event,parameters:[...event.parameters,parameter]}:undefined,catalog);
   const leaf=newLeaf(paths.filter(p=>p.path===parameter.key||p.path.startsWith(parameter.key+'.')));
   const tree:ConditionNode={kind:'all',children:[...(existing.kind==='all'?existing.children:[existing]),leaf]};
   patch({condition_tree:tree,expression:renderRule(tree),conditions:[],editor_mode:'tree'});
  }
  setParameterAdding(false);
 }
 function insertUtteranceSlot(path:string){
  const focused=lastText.current;
  const input=focused?.isConnected&&!focused.readOnly?focused:utteranceSection.current?.querySelector<HTMLTextAreaElement>('textarea:not([readonly])');
  if(!input)return;
  const token=slotToken(path,v04),start=input===focused?input.selectionStart:input.value.length,end=input===focused?input.selectionEnd:start;
  patch({utterances:draft.utterances.map(row=>row.id===input.dataset.id?{...row,text:row.text.slice(0,start)+token+row.text.slice(end)}:row)});
  requestAnimationFrame(()=>{input.focus();input.setSelectionRange(start+token.length,start+token.length);});
 }
 const v04=keyedTemplateSyntax(draft.syntax_version);
 const boundName=(id:string|null)=>id?(fileTemplateScopeName('player',id)??fileTemplateScopeName('lineup',id)??players.find(row=>row.id===id)?.name??lineups.find(row=>row.id===id)?.title??archivedEntities.find(row=>row.id===id)?.name??scopeName?.(id)??id):null;
 const conditionDraft=v04&&conditionText!==undefined
  ?{...draft,...resolveConditionDraft(conditionText,draft,event,id=>boundName(id)??id,{fileMode:localFile,players,lineups})}:draft;
 const detectedCards=useMemo(()=>creating&&event?detectTemplateCardReferences(conditionDraft,event,cards,catalog):[],
 [creating,event,cards,catalog,draft.id,draft.syntax_version,draft.extra_key,draft.expression,draft.conditions,conditionText]);
 const body=draft.expression??renderRule(draft.condition_tree??emptyTree());
 const preview=draft.conditions_error?body:effectiveExpression(boundName(draft.scope.player_id),templateLineupScope(draft.scope,boundName),body,draft.syntax_version);
 const conditionError=!v04?undefined:conditionText!==undefined?conditionDraft.conditions_error:
  (draft.extra_key===group.extra_key?draft.conditions_error:undefined)??conditionExpressionError(preview,event,draft);
 const wordingBriefLength=Array.from(draft.wording_brief??'').length;
 const explanationLength=Array.from(draft.explanation??'').length;
 const onlyConditionEdits=!addedParameters.length&&!parameterAdding&&draft.extra_key===group.extra_key&&
  groupDiffKeys(group,draft).every(key=>key==='rule'||key==='scope');
 async function save(action?:string){if(busy||action==='all'&&!onlyConditionEdits)return;setError('');try{
  if(parameterAdding)throw new Error('请先添加事件参数，或取消新增参数');
  if(!event)throw new Error('请选择事件');
  const value=prepareEditorGroup(creating?{...conditionDraft,
   related_entities:[...new Map([...draft.related_entities,...detectedCards].map(card=>[card.id,card])).values()]}:conditionDraft,
   event,creating?undefined:group,{localFile,catalog});
  setSaving(true);
  const addedEvent=addedParameters.length?event:undefined;
  if(action==='all'&&onSaveAllConditions)await onSaveAllConditions(value);
  else if(action==='approve'&&onSaveAndApprove)await onSaveAndApprove(value,addedEvent,!!formalConflict&&resolve);
  else await onSave(value,addedEvent,!!formalConflict&&resolve);onDirty?.(false);onClose();
 }catch(e){const message=(e as Error).message;if(scratch)scratch.error=message;setError(message);}finally{setSaving(false);}}
 const entities=deriveTemplateEntities(creating?{...conditionDraft,related_entities:[...draft.related_entities,...detectedCards]}:draft,
  event,cards,archivedEntities,group,conditionLinks,events.find(e=>e.id===group.event_id));
 const title=review?'修改模板提案':creating?'新建模板组':annotator?'提议修改模板':'编辑模板组';
 const availableEvents=orderTemplateEvents(events).filter(row=>!v04||registeredEvent(row.name));
 function changeEvent(eventId:string){
  const extraKey=v04?wildcardKey(availableEvents.find(row=>row.id===eventId)?.name??''):undefined;
  if(!draft.event_id){
   patch({event_id:eventId,extra_key:draft.extra_key||extraKey});
   return;
  }
  if((conditionText||draft.expression||draft.condition_tree?.kind==='leaf'||draft.conditions.length||addedParameters.length||parameterAdding)&&
   !confirm('切换事件会清空现有条件和本次新增参数，继续吗？'))return;
  setConditionText(undefined);
  setAddedParameters([]);
  setParameterAdding(false);
  patch({event_id:eventId,conditions:[],conditions_error:undefined,condition_tree:v04?null:emptyTree(),expression:'',editor_mode:v04?'text':'tree',extra_key:extraKey});
 }
 const eventField=<label>触发事件<select data-dialog-initial-focus={creating?'':undefined} value={draft.event_id} onChange={e=>changeEvent(e.target.value)}>
   <option value="">选择事件</option>{availableEvents.map(row=><option key={row.id} value={row.id}>{row.name}</option>)}
 </select></label>;
 const identity=!embedded&&<>
  <label>模板组名称<input value={draft.name} onChange={e=>patch({name:e.target.value})} required/></label>{eventField}
 </>;
 const versions=draft.version===undefined?['S1']:templateRangeValues(draft.version).map(value=>value.toUpperCase());
 const modes=templateRangeValues(draft.mode);
 const versionField=<TemplateRangeChoices label="版本" options={seasons} selected={versions} onChange={selected=>patch({version:selectedTemplateVersions(draft.version,selected)})}/>;
 const modeField=<TemplateRangeChoices label="模式" options={[...new Set([...templateGameModes,...templateRangeValues(group.mode),...modes])]}
  selected={modes} onChange={mode=>patch({mode})}/>;
 const priorityField=<label>优先级<input type="number" step="1" value={draft.priority??0} onChange={e=>patch({priority:Number(e.target.value)})}/></label>;
 const keyField=<label>额外信息键<input value={draft.extra_key??''} placeholder={wildcardKey(event?.name??'')} onChange={e=>patch({extra_key:e.target.value})}/></label>;
 const scopeFields=v04?null:<TemplateScopeFields scope={draft.scope} options={{players,lineups,scopeName:id=>boundName(id)??id,localFile}} onChange={scope=>patch({scope})}/>;
 const metadata=<>
 <div className="template-form-grid">
  {versionField}{modeField}
  <TemplateTagInput tags={draft.tags??[]} onChange={tags=>patch({tags})}/>
  <TemplateTagInput label="批次" tags={draft.batch??[]} onChange={batch=>patch({batch})}/>
 </div>
 <label>优先级<input type="number" step="1" value={draft.priority??0} onChange={e=>patch({priority:Number(e.target.value)})}/><small>{v04?'先按键的具体度，再按优先级。同档话术共同参与抽取。':'先选最高优先级。同级优先采用条件更严格的组，剩余候选组等概率抽取。'}</small></label>
 </>;
 const explanation=<>
 <label>条件描述<textarea rows={2} value={draft.condition_description??''} onChange={e=>patch({condition_description:e.target.value})}/></label>
 {templateExplanationFields.map(([field,label])=><label key={field}>说明与依据-{label}<textarea rows={3} value={draft[field]??''} onChange={e=>patch({[field]:e.target.value})}/></label>)}
 <label className="template-explanation-field">话术构思<textarea rows={3} value={draft.wording_brief??''} aria-describedby={uid+"-brief-count"} onChange={e=>patch({wording_brief:e.target.value})}/>
 <small id={uid+"-brief-count"}>已写 {wordingBriefLength} 字</small></label>
 {!!group.explanation&&<label className="template-explanation-field">旧版说明与依据<textarea aria-describedby={uid+"-count"} aria-invalid={explanationLength>templateExplanationLimit} rows={2} value={draft.explanation??''} onChange={e=>patch({explanation:e.target.value})}/>
 <small id={uid+"-count"} className={explanationLength>templateExplanationLimit?'error':''}>{explanationLength} / {templateExplanationLimit} 字</small></label>}
 </>;
 const conditions=<>
 {v04?<section>
  {!embedded&&!creating&&<>{keyField}<small>具体键段已锁定的参数不再写入条件。用 * 表示通配。</small></>}
  <div>{creating?<h3>完整触发条件</h3>:<span>条件表达式</span>}<ConditionTextEditor key={draft.event_id} label="条件表达式" rows={5} value={conditionText??preview}
   config={{event,catalog,v04:true}} conditionError={conditionError} onChange={value=>setConditionText(value===preview?undefined:value)}/></div>
  {!creating&&<TemplateConditionPreview expression={conditionText??preview}/>}
 </section>:<TemplateRuleEditor key={draft.event_id} preview={preview} draft={draft} event={event} catalog={catalog} patch={patch}/>}
 {allowEventParameters&&!v04&&<button type="button" disabled={!event||parameterAdding} onClick={()=>setParameterAdding(true)}>＋ 新增事件参数</button>}
 {parameterAdding&&event&&<NewTemplateParameter event={event} onAdd={addParameter} onCancel={()=>setParameterAdding(false)}/>}
 {addedParameters.length>0&&<p role="status">将随模板保存新增参数：{addedParameters.map(p=>p.name).join('、')}</p>}
 </>;
 const slotTools=<div className="template-parameter-tools">{!v04&&event?.parameters.map(p=><button type="button" key={p.id} onClick={()=>insertUtteranceSlot(p.key)}>{p.name} <code>{'{'+p.key+'}'}</code></button>)}<TemplateUtteranceSlots event={event} catalog={catalog} v04={v04} onInsert={insertUtteranceSlot}/></div>;
 const addUtterance=<button type="button" onClick={()=>patch({utterances:[...draft.utterances,{id:templateId('utterance'),text:''}]})}>＋ {creating?'新增话术':'添加话术'}</button>;
 const utterances=<>
 {!creating&&<h3>全部话术 <small className="muted">每条等概率</small></h3>}
 {!creating&&<>{v04?<p className="muted">用 <code>{'{{我方.主C.名称}}'}</code> 引用当前局面，单花括号按普通文字处理。</p>:<p className="muted">点击参数插入 {'{key}'}。可直接引用单个实体的名称（如 <code>{'{玩家.主C}'}</code>），也可引用必选数值比较中的实际数字。双花括号 {'{{文字}}'} 表示原样文字。</p>}{slotTools}</>}
{draft.utterances.map((u,i)=><div className="template-utterance-edit" key={u.id}><div className="template-utterance-draft"><label>话术 {i+1}{u.fixed&&<small className="template-fixed">已固定</small>}<ConditionTextEditor slots dataId={u.id} label={'话术 '+(i+1)} config={{event,catalog,v04}}
  value={u.text} rows={3} onFocus={node=>{lastText.current=node;}} onChange={text=>patch({utterances:draft.utterances.map(x=>x.id===u.id?{...x,text}:x)})}/></label><UtteranceLength text={u.text}/></div><button type="button" aria-label={'删除话术'+(i+1)} disabled={!!u.fixed} onClick={()=>patch({utterances:draft.utterances.filter(x=>x.id!==u.id)})}>删除</button></div>)}
 {creating?slotTools:addUtterance}
 </>;
 const relatedCards=<>
 <section><h3>关联卡牌</h3>
 {draft.editor_mode==='text'?<><label>按名称添加关联卡牌<select value="" onChange={e=>{const selected=cards.find(c=>c.id===e.target.value);if(selected){const next=cards.filter(c=>c.name===selected.name&&c.category===selected.category&&!draft.related_entities.some(r=>r.id===c.id)).map(({id,name})=>({id,name}));patch({related_entities:[...draft.related_entities,...next]});}}}><option value="">选择卡牌</option>{cards.filter((c,i)=>cards.findIndex(x=>x.category===c.category&&x.name===c.name)===i).map(c=><option key={c.id} value={c.id}>{c.name} · {categoryNames[c.category]??c.category}</option>)}</select></label>
 <div className="template-chips">{draft.related_entities.map(ref=><button type="button" key={ref.id} onClick={()=>patch({related_entities:draft.related_entities.filter(r=>r.id!==ref.id)})}>移除 {ref.name}</button>)}</div></>:<p className="muted">实体名称条件和适用棋手将关联同类同名卡牌。</p>}
 <div className="template-chips">{entities.map(e=>localFile?<span key={e.id} className="entity-chip">{e.name}</span>:<EntityChip key={e.id} ids={[e.id]} label={e.name}/>)}</div></section>
 </>;
 const card=creating&&<TemplateGroupCardFrame className="template-new-group" aria-label="模板组草稿"
  heading={<>{event&&<span className="template-action-badge">{event.name.replace(/^解释为何\s*/u,'')}</span>}
   <h2>{canonicalTemplateName(conditionDraft,event)??event?.name??'请选择触发事件'}</h2></>}
  titleControls={<details className="template-create-explanation"><summary>说明与依据</summary><div className="template-form-grid">{explanation}</div></details>}
  metadata={<>{eventField}{versionField}{modeField}
   <TemplateInlineMetadata label="标签" values={draft.tags??[]} onSave={async tags=>patch({tags})}/>
   <TemplateInlineMetadata label="批次" values={draft.batch??[]} onSave={async batch=>patch({batch})}/>
   {v04&&keyField}{priorityField}
   {onOpenEventSettings&&!availableEvents.length&&<button type="button" onClick={onOpenEventSettings}>事件与参数</button>}
  </>}
  conditions={<>
   {event&&<TemplateCardTrigger group={conditionDraft} event={event} fileMode={localFile}
    onSaveArgument={v04?async (parameter,value,entityId)=>{
     const next=changeTemplateArgument(conditionDraft,event,parameter,value,entityId);
     setDraft(next);
     setConditionText(undefined);
    }:undefined}/>}
   <div className="template-condition-scopes">{scopeFields??<>
    <span>棋手：{boundName(conditionDraft.scope.player_id)??'通用'}</span>
    <span>阵容：{conditionDraft.scope.lineup_name??boundName(conditionDraft.scope.lineup_note_id)??'通用'}</span>
   </>}</div>
   {!!entities.length&&<div className="template-chips" aria-label="关联卡牌">{entities.map(entity=>
    localFile?<span className="entity-chip" key={entity.id}>{entity.name}</span>:
    <EntityChip key={entity.id} ids={[entity.id]} label={entity.name} portrait/>)}</div>}
   {conditions}
  </>}
  utterances={<TemplateCardUtterances sectionRef={utteranceSection} heading="全部话术"
   caption={'每条等概率 · 共 '+draft.utterances.length+' 条'} action={addUtterance}>{utterances}</TemplateCardUtterances>}
 />;
 const form=<form noValidate aria-label={embedded?title:undefined} className={creating?'template-form template-create-form':'template-form'} onSubmit={e=>{e.preventDefault();void save((e.nativeEvent as SubmitEvent).submitter?.getAttribute('value')??undefined);}}>
 <fieldset disabled={busy}>
 {creating?card:<>
  <div className="template-form-grid">{identity}{scopeFields}</div>
  {metadata}{explanation}
 {formalConflict!==undefined&&<div className="template-diff"><p>正式条件有冲突，请对照当前正式条件并在下方定稿。</p>
  <pre>{formalConflict||'无条件限制'}</pre>
  <label><span><input type="checkbox" checked={resolve} onChange={event=>setResolve(event.target.checked)}/> 使用下方条件作为合并结果</span></label>
 </div>}
  {conditions}<section ref={utteranceSection}>{utterances}</section>{relatedCards}
 </>}
 {error&&<p role="alert" className="error">{error}</p>}<footer><button type="button" onClick={close}>取消</button><button className="primary" disabled={busy}>{busy?'保存中…':review?(onSaveAndApprove?'保存提案':annotator?'保存提案修改':'保存审核稿'):annotator?'提交修改提案':'保存模板'}</button>{onSaveAllConditions&&<button type="submit" value="all" disabled={busy||!onlyConditionEdits}
  title={!onlyConditionEdits?'请先保存模板的其他改动，再批量修改条件。':undefined}>在所有模板组中保存</button>}{onSaveAndApprove&&<button type="submit" value="approve" className="primary" disabled={busy}>保存并采纳本组</button>}</footer></fieldset></form>;
 if(embedded)return form;
 return <TemplateDialog title={title} onClose={close} wide
  className={creating?'template-detail-panel template-browse-popup template-create-dialog':undefined}>
  {creating?<ReadingCards cardSearch alwaysShowDock>
   <div className="template-card-stack template-browse-popup-cards template-create-main">{form}</div>
  </ReadingCards>:form}
 </TemplateDialog>;
}
