import {EntityChip,useCards} from './EntityCards';
import TemplateInlineChoice from './TemplateInlineChoice';
import {argumentCardIds,fixedArguments,parameterRole,templateAction} from './templateAction';
import {canEditTemplateArgument,templateTriggerParameters} from './templateInlineTrigger';
import {parameterType} from './templateRules';
import {keyedTemplateSyntax} from './templateV04';
import {actionArgumentFields,valueText,type TemplateEvent,type TemplateGroup,type TemplateParameter} from './templates';

export default function TemplateCardTrigger({group,event,fileMode,interactionLocked,changed,onSaveArgument}:{
 group:TemplateGroup;event?:TemplateEvent;fileMode?:boolean;interactionLocked?:boolean;changed?:boolean;
 onSaveArgument?:(parameter:TemplateParameter,value:string|null,entityId?:string)=>Promise<void>;
}){
 const cards=useCards();
 const actionValues=fixedArguments(group,event);
 const parameters=event?templateTriggerParameters(group,event):[];
 const actionPaths=event&&keyedTemplateSyntax(group.syntax_version)?actionArgumentFields(event).map(field=>'动作.'+field):[];
 return <>
   <p className="template-action" data-proposal-change={changed}><strong>触发动作</strong> {templateAction(group,event,actionValues)}</p>
   {!!event&&!!parameters.length && <dl aria-label="动作参数" className="template-action-parameters" data-proposal-change={changed}>{parameters.map(p=>{
    const position=/^arg([1-9]\d*)$/.exec(p.key);
    const label=(position&&actionPaths[Number(position[1])-1])||p.key;
    const value=actionValues.get(p.key),ids=value?argumentCardIds(p,value,cards):[];
    const candidates=p.type==='entity'?cards.filter(card=>!p.entity_categories?.length||p.entity_categories.includes(card.category)):[];
    const argument=onSaveArgument&&canEditTemplateArgument(group,event,p)?<TemplateInlineChoice label={'编辑参数 '+label}
     value={value??'未固定'} className="template-inline-argument" disabled={interactionLocked} previewIds={ids} firstChoice="未固定"
     choices={p.type==='entity'?candidates.map(card=>card.name):(p.suggestions??[]).map(valueText)} allowText
     onSave={next=>onSaveArgument(p,next==='未固定'?null:next,candidates.find(card=>card.name===next)?.id)}/>:
     value&&(ids.length?<EntityChip ids={ids} label={value} portrait={!fileMode}/>:<strong> · {value}</strong>);
    return <div key={p.key}><dt><code>{label}</code></dt><dd>{parameterRole(event,p)} <small>（{parameterType(p)}）</small>{argument}</dd></div>;
   })}</dl>}
 </>;
}
