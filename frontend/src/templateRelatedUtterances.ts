import {currentRelatedTargets} from './templateRelatedConditions';
import {keyedTemplateSyntax,validateV04Template} from './templateV04';
import {applyUtteranceChange,type UtteranceChange} from './TemplateUtterances';
import {invalidDirectPaths} from './TemplateUtteranceSlots';
import type {ConditionCatalog} from './templateRules';
import {placeholderKeys,templateId,type TemplateEvent,type TemplateGroup} from './templates';

type BatchChange=Exclude<UtteranceChange,{kind:'delete'}>;
type BatchSave={sourceId:string;targets:TemplateGroup[];change:BatchChange};
function matchingLine(group:TemplateGroup,sourceId:string,change:Extract<UtteranceChange,{kind:'edit'}>){
 return group.id===sourceId?group.utterances.find(row=>row.id===change.id&&row.text===change.baseText):
  group.utterances.find(row=>row.text===change.baseText);
}

export function planRelatedUtteranceSave(source:TemplateGroup,peers:TemplateGroup[],change:UtteranceChange,all:boolean):BatchSave|undefined{
 if(change.kind==='delete'||peers.length<2)return undefined;
 if(all||change.kind==='edit'&&change.baseText!==undefined&&peers.every(group=>matchingLine(group,source.id,change)))
  return {sourceId:source.id,targets:peers,change};
}

export function relatedUtteranceWrites(request:BatchSave|undefined,groups:TemplateGroup[],events:TemplateEvent[],
 fileCatalog?:{catalog?:ConditionCatalog}):TemplateGroup[]{
 if(!request)throw new Error('同条件模板组已变化，草稿已保留，请核对后重试。');
 const {sourceId,targets,change}=request;
 return currentRelatedTargets(sourceId,targets,groups,events).flatMap(({before,group,event})=>{
  const edit=change.kind==='edit'?change:undefined;
  const target=edit&&matchingLine(group,sourceId,edit);
  if(edit&&(group.id===sourceId&&!target||target?.id!==matchingLine(before,sourceId,edit)?.id))
   throw new Error('「'+group.name+'」的原话术已有新修改，草稿已保留，请核对后重试。');
  const text=change.kind==='add'?change.row.text:change.text;
  if(target?.text===text||!target&&group.id!==sourceId&&group.utterances.some(row=>row.text===text))return [];
  try{
   if(keyedTemplateSyntax(group.syntax_version))validateV04Template(event.name,text,group.syntax_version);
   else if(placeholderKeys(text).some(key=>!event.parameters.some(parameter=>parameter.key===key))||
    fileCatalog&&invalidDirectPaths(text,event,fileCatalog.catalog).length)throw new Error('引用了不可用的话术参数');
  }catch(error){throw new Error('「'+group.name+'」的话术槽位不兼容：'+(error as Error).message);}
  return [applyUtteranceChange(group,target?{kind:'edit',id:target.id,text,baseText:target.text}:
   change.kind==='add'&&group.id===sourceId?change:{kind:'add',row:{id:templateId('utterance'),text}})];
 });
}
