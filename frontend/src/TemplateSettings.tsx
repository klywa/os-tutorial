import {useState} from 'react';
import {categoryNames} from './EntityCards';
import {TemplateDialog} from './TemplateEditor';
import {orderTemplateEvents,templateId,typeNames,type ParameterType,type TemplateChange,type TemplateEvent,type TemplateParameter} from './templates';
export function prepareTemplateSettingsChanges(events:TemplateEvent[],draft:TemplateEvent[],localFile:boolean):TemplateChange[]{
 if(!localFile){
  for(const event of draft){
   if(!event.name.trim())throw new Error('请填写每个事件的名称');
   const keys=new Set<string>();
   for(const parameter of event.parameters){
    if(!parameter.name.trim()||!/^[a-z][a-z0-9_]{0,63}$/.test(parameter.key))throw new Error('参数需要中文名称和有效英文 key');
    if(keys.has(parameter.key))throw new Error('同一事件中的参数 key 不可重复');
    keys.add(parameter.key);
    if(parameter.min!=null&&parameter.max!=null&&parameter.min>parameter.max)throw new Error('建议下限不能大于上限');
   }
  }
 }
 const before=new Map(events.map(event=>[event.id,event]));
 const retained=new Set(draft.map(event=>event.id));
 return [
  ...events.filter(event=>!retained.has(event.id)).map(event=>({kind:'event' as const,action:'delete' as const,id:event.id})),
  ...draft.flatMap(event=>{
   const old=before.get(event.id);
   if(JSON.stringify(event)===JSON.stringify(old))return [];
   const category=localFile&&old&&event.category===old.category?old.category:event.category?.trim()||'未分类';
   return [{kind:'event' as const,action:'put' as const,id:event.id,value:{...event,category}}];
  }),
 ];
}
export default function TemplateSettings({events,annotator,review=false,localFile=false,onSave,onClose,onDirty}:{events:TemplateEvent[];annotator:boolean;review?:boolean;localFile?:boolean;onSave:(changes:TemplateChange[])=>Promise<void>;onClose:()=>void;onDirty?:(value:boolean)=>void}){
 const [draft,setDraft]=useState(()=>structuredClone(events)),[selected,setSelected]=useState(orderTemplateEvents(events)[0]?.id??''),[error,setError]=useState(''),[busy,setBusy]=useState(false),[changed,setChanged]=useState(false);
 const event=draft.find(e=>e.id===selected);
 function update(rows:TemplateEvent[]){setDraft(rows);setChanged(true);onDirty?.(true);}
 function patch(value:Partial<TemplateEvent>){update(draft.map(e=>e.id===selected?{...e,...value}:e));}
 function parameter(id:string,value:Partial<TemplateParameter>){if(event)patch({parameters:event.parameters.map(p=>p.id===id?{...p,...value}:p)});}
 function close(){if(!changed||confirm('事件设置有未保存修改，确定放弃吗？')){onDirty?.(false);onClose();}}
 async function save(){setError('');try{
  const changes=prepareTemplateSettingsChanges(events,draft,localFile);
  setBusy(true);if(changes.length)await onSave(changes);onDirty?.(false);onClose();
 }catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 return <TemplateDialog title={review?'修改事件提案':'事件与参数设置'} onClose={close} wide><form className="template-form" noValidate={localFile} onSubmit={e=>{e.preventDefault();void save();}}><fieldset disabled={busy}><p className="muted">参数 key 是话术引用的稳定名称。删除或修改有依赖的定义时，需要先处理引用；保存失败会保留当前填写内容。</p><div className="template-settings"><aside aria-label="事件列表">{orderTemplateEvents(draft).map(e=><button type="button" key={e.id} className={e.id===selected?'selected':''} onClick={()=>setSelected(e.id)}>{e.name||'未命名事件'}</button>)}{!review&&<button type="button" onClick={()=>{const id=templateId('event');update([...draft,{id,name:'新事件',category:'自定义',parameters:[]}]);setSelected(id);}}>＋ 添加事件</button>}</aside><div>{event?<><div className="template-form-grid"><label>事件名称<input value={event.name} onChange={e=>patch({name:e.target.value})}/></label><label>事件分类<input value={event.category??''} onChange={e=>patch({category:e.target.value})} list="template-categories"/><datalist id="template-categories">{[...new Set(draft.map(e=>e.category).filter(Boolean))].map(c=><option key={c} value={c}/>)}</datalist></label></div>{!review&&<button type="button" className="danger" onClick={()=>{if(confirm('确定删除事件“'+event.name+'”？使用此事件的模板组会阻止删除。')){update(draft.filter(e=>e.id!==event.id));setSelected(draft.find(e=>e.id!==event.id)?.id??'');}}}>删除事件</button>}<h3>参数定义</h3>{event.parameters.map(p=><section className="template-parameter" key={p.id}><div className="template-form-grid"><label>中文名称<input value={p.name} onChange={e=>parameter(p.id,{name:e.target.value})}/></label><label>英文 key<input value={p.key} onChange={e=>parameter(p.id,{key:e.target.value})} pattern="[a-z][a-z0-9_]{0,63}"/></label><label>参数类型<select value={p.type} onChange={e=>{const type=e.target.value as ParameterType;const next:TemplateParameter={id:p.id,key:p.key,name:p.name,type};patch({parameters:event.parameters.map(x=>x.id===p.id?next:x)});}}>{Object.entries(typeNames).map(([type,name])=><option key={type} value={type}>{name}</option>)}</select></label><label>条件数据类型<input value={p.dsl_type??''} placeholder="如 阵容、英雄、int、Array&lt;装备&gt;" onChange={e=>parameter(p.id,{dsl_type:e.target.value||undefined})}/></label>{p.type==='entity'&&<label>允许的实体类别<select multiple value={p.entity_categories??[]} onChange={e=>parameter(p.id,{entity_categories:e.target.selectedOptions.length?Array.from(e.target.selectedOptions,o=>o.value):undefined})}>{Object.entries(categoryNames).map(([id,name])=><option key={id} value={id}>{name}</option>)}</select><small>不选表示所有类别；按住 Ctrl 可多选。</small></label>}{p.type==='number'&&<><label>建议下限<input type="number" step="any" value={p.min??''} onChange={e=>parameter(p.id,{min:e.target.value===''?undefined:Number(e.target.value)})}/></label><label>建议上限<input type="number" step="any" value={p.max??''} onChange={e=>parameter(p.id,{max:e.target.value===''?undefined:Number(e.target.value)})}/></label></>}{(p.type==='text'||p.type==='number')&&<label>建议值（逗号分隔）<input value={(p.suggestions??[]).join(',')} onChange={e=>parameter(p.id,{suggestions:e.target.value.split(/[,，]/).map(s=>s.trim()).filter(Boolean).map(s=>p.type==='number'?Number(s):s)})}/></label>}</div><button type="button" onClick={()=>patch({parameters:event.parameters.filter(x=>x.id!==p.id)})}>删除参数</button></section>)}<button type="button" onClick={()=>patch({parameters:[...event.parameters,{id:templateId('parameter'),key:'parameter_'+(event.parameters.length+1),name:'新参数',type:'text'}]})}>＋ 添加参数</button></>:<p className="empty">添加事件后配置参数。</p>}</div></div>{error&&<p role="alert" className="error">{error}</p>}<footer><button type="button" onClick={close}>取消</button><button className="primary" disabled={busy}>{busy?'保存中…':review?(annotator?'保存提案修改':'保存审核稿'):annotator?'提交设置提案':'保存设置'}</button></footer></fieldset></form></TemplateDialog>;
}
