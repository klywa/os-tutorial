import {useRef,useState} from 'react';

export function TemplateRangeChoices({label,options,selected,onChange,autoFocus=false,disabled=false}:{
 label:string;options:readonly string[];selected:string[];onChange:(values:string[])=>void;autoFocus?:boolean;disabled?:boolean;
}){
 return <span className="template-range-choices" role="group" aria-label={label}>
  <span>{label}</span>
  {options.map((option,index)=><label key={option}>
   <input type="checkbox" autoFocus={autoFocus&&index===0} checked={selected.includes(option)} disabled={disabled}
    onChange={event=>onChange(options.filter(value=>value===option?event.target.checked:selected.includes(value)))}/>
   {option}
  </label>)}
 </span>;
}

export function TemplateInlineRange({label,values,options,emptyLabel,required=false,disabled,onSave}:{
 label:string;values:string[];options:readonly string[];emptyLabel:string;required?:boolean;disabled?:boolean;
 onSave?:(values:string[])=>Promise<void>;
}){
 const [draft,setDraft]=useState<string[]|null>(null),[saving,setSaving]=useState(false),[error,setError]=useState('');
 const trigger=useRef<HTMLButtonElement>(null);
 const changed=draft!==null&&(draft.length!==values.length||draft.some(value=>!values.includes(value)));
 const display=values.join('、')||emptyLabel;
 function close(){setDraft(null);setError('');requestAnimationFrame(()=>trigger.current?.focus());}
 async function save(){
  if(!draft||!onSave||!changed||disabled||saving||required&&!draft.length)return;
  setSaving(true);setError('');
  try{await onSave(draft);close();}
  catch(issue){setError((issue as Error).message);}
  finally{setSaving(false);}
 }
 if(!onSave)return <span>{display}</span>;
 return <span className="template-inline-metadata" aria-busy={saving} data-template-dirty={changed||saving||undefined}>
  {draft===null?<button ref={trigger} type="button" className="template-metadata-trigger" disabled={disabled}
   aria-label={'编辑'+label} aria-expanded={false} onClick={()=>setDraft(values)}>
   {display}<span className="template-metadata-pencil" aria-hidden="true">✎</span>
  </button>:<span className="template-inline-range-editor" onKeyDown={event=>{
   if(event.key==='Escape'&&!saving){event.preventDefault();event.stopPropagation();close();}
  }}>
   <span className="template-inline-range-controls">
    <TemplateRangeChoices label={label} options={options} selected={draft} onChange={setDraft} disabled={disabled||saving} autoFocus/>
    <button type="button" onClick={()=>void save()} disabled={disabled||saving||!changed||required&&!draft.length}>{saving?'保存中…':'保存'}</button>
    <button type="button" onClick={close} disabled={saving}>取消</button>
   </span>
   {error&&<span role="alert" className="template-metadata-error">{error}</span>}
  </span>}
 </span>;
}
