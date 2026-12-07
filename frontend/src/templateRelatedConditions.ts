import {templateRelatedSection} from './templateDisplayGroups';
import {copyConditionExpression} from './templateInlineTrigger';
import {mapRelatedActionPaths,relatedActionField} from './templateRelatedCopy';
import {catalogV04,keyedTemplateSyntax,readV04Condition} from './templateV04';
import {conditionExpressionError} from './conditionDiagnostics';
import {templateRangeKey,templateRangeValues,templateVersionValues,type TemplateEvent,type TemplateGroup} from './templates';

function sharedConditionKey(group:TemplateGroup,event?:TemplateEvent,includeWarnings=false){
 const family=templateRelatedSection(group,event);
 if(!event||!family||group.conditions_error&&!includeWarnings)return undefined;
 const keyed=keyedTemplateSyntax(group.syntax_version);
 const expression=copyConditionExpression(group,event);
 if(keyed&&!group.conditions_error&&expression.trim()&&!readV04Condition(expression))return undefined;
 const actionFields=keyed?catalogV04.events[event.name]?.key??[]:[];
 const key=group.extra_key?.split('-')??[];
 const bindings=actionFields.flatMap((field,index)=>key[index]&&key[index]!=='*'
  ?[[relatedActionField(field),key[index]]]:[]).sort(([a],[b])=>a.localeCompare(b));
 const mapped=keyed?mapRelatedActionPaths(expression,relatedActionField):expression;
 // Keep the order and quoted text. Skipping only whitespace tokens also avoids joining separate words.
 const tokens=mapped.match(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[\p{L}\p{N}_]+|>=|<=|==|!=|[^\s]/gu)??[];
 return JSON.stringify([family.key,keyed,!!group.conditions_error,bindings,tokens,group.scope.player_id,group.scope.lineup_name??group.scope.lineup_note_id,
  templateRangeKey(templateVersionValues(group.version)),templateRangeKey(templateRangeValues(group.mode))]);
}

export function relatedConditionGroups(groups:TemplateGroup[],events:TemplateEvent[],includeWarnings=false){
 const definitions=new Map(events.map(event=>[event.id,event]));
 const buckets=new Map<string,TemplateGroup[]>();
 for(const group of groups){
  const key=sharedConditionKey(group,definitions.get(group.event_id),includeWarnings);
  if(!key)continue;
  const bucket=buckets.get(key);
  if(bucket)bucket.push(group);
  else buckets.set(key,[group]);
 }
 return new Map([...buckets.values()].filter(rows=>rows.length>1).flatMap(rows=>rows.map(group=>[group.id,rows] as const)));
}

export function currentRelatedTargets(sourceId:string,targets:TemplateGroup[],groups:TemplateGroup[],events:TemplateEvent[],includeWarnings=false){
 const changed='同条件模板组已变化，草稿已保留，请核对后重试。';
 const latest=relatedConditionGroups(groups,events,includeWarnings).get(sourceId);
 const byId=new Map(latest?.map(group=>[group.id,group]));
 const eventById=new Map(events.map(event=>[event.id,event]));
 if(byId.size!==targets.length)throw new Error(changed);
 return targets.map(before=>{
  const group=byId.get(before.id),event=group&&eventById.get(group.event_id);
  if(!group||!event||before.event_id!==group.event_id||sharedConditionKey(before,event,includeWarnings)!==sharedConditionKey(group,event,includeWarnings))
   throw new Error(changed);
  return {before,group,event};
 });
}

export function relatedConditionWrites(draft:TemplateGroup,targets:TemplateGroup[],groups:TemplateGroup[],events:TemplateEvent[]):TemplateGroup[]{
 const rows=currentRelatedTargets(draft.id,targets,groups,events,true);
 const source=rows.find(({group})=>group.id===draft.id);
 if(!source)throw new Error('来源模板组已变化，草稿已保留。');
 const expression=copyConditionExpression(draft,source.event);
 return rows.map(({group,event})=>{
  const action=catalogV04.events[event.name]?.action;
  const fields=new Map(Object.keys(catalogV04.actions[action]??{}).map(field=>[relatedActionField(field),field]));
  const text=group.id!==draft.id&&keyedTemplateSyntax(group.syntax_version)
   ?mapRelatedActionPaths(expression,field=>fields.get(relatedActionField(field))??field):expression;
  return {...group,scope:draft.scope,expression:text,editor_mode:'text',conditions:[],condition_tree:null,
   conditions_error:conditionExpressionError(text,event,group)};
 });
}
