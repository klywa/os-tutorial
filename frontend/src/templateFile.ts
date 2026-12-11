import {effectiveExpression,resolveTemplateEntities,templateId,templateRangeKey,templateRangeValues,templateReviewLabels,templateVersionValues,upgradeKeyedGroup,utteranceReferences,type TemplateChange,type TemplateEntity,type TemplateEvent,type TemplateGroup,type TemplateParameter,type TemplateSnapshot} from './templates';
import {listPaths,parameterType,renderRule,treeEntities,type ConditionCatalog,type ConditionNode} from './templateRules';
import {buildTemplateEntityIndex} from './templateEntityIndex';
import {keyedTemplateSyntax,v04ConditionKey} from './templateV04';
import {prepareConditionDraftGroup,readLegacyConditionInputs} from './conditionDiagnostics';
import {explicitLineupNames,missingEditorLineup} from './templateConditionText';
import {changedFileParameters,fileConditionLeaves,fileGroupIssues,sameJson,validateFileEventEdit,type FileGroupIssue} from './templateFileValidation';

type JsonObject=Record<string,unknown>;
type FileDocument={kind:'speech-template-library';schema_version:3;events:JsonObject[];groups:unknown[]}&JsonObject;
export type LocalFileHandle={
 name:string;
 isSameEntry?:(other:LocalFileHandle)=>Promise<boolean>;
 requestPermission?:(options:{mode:'read'})=>Promise<PermissionState>;
 getFile:()=>Promise<{text:()=>Promise<string>;lastModified?:number}>;
 createWritable:(options?:{mode:'exclusive'})=>Promise<{write:(text:string)=>Promise<void>;close:()=>Promise<void>;abort:()=>Promise<void>}>;
};
export type LocalDirectoryHandle={
 kind:'directory';
 name:string;
 queryPermission?:(options:{mode:'read'})=>Promise<PermissionState>;
 requestPermission?:(options:{mode:'read'})=>Promise<PermissionState>;
 getFileHandle:(name:string)=>Promise<LocalFileHandle>;
 values:()=>AsyncIterable<(LocalFileHandle&{kind:'file'})|LocalDirectoryHandle>;
};
export type OfficialTemplateCatalog={season:string;version?:string;items:(TemplateEntity&{category:string;aliases?:string[]})[]};
type Entity=TemplateEntity&{category?:string;aliases?:string[]};
type FileLookups={entities?:Entity[];lineups?:{id:string;title:string;player_id?:string|null}[]};
type CommentMessage={id:string;by:string;at:string;body:string};
export type LocalTemplateComment=CommentMessage&{utterance_id?:string;original_text?:string;target_text?:string;detached?:boolean};
export type TemplateFile={document:FileDocument;snapshot:TemplateSnapshot;groupIndexes:number[];groupErrors:{index:number;message:string}[];
 groupDiagnostics:(FileGroupIssue&{index:number;groupId:string})[];comments:Map<string,LocalTemplateComment[]>};
const entityTypes:Record<string,string>={'英雄':'heroes','装备':'equipment','效果牌':'effect-cards','棋手':'players','天赋':'talents','棋手技能':'player-skills','衍生物':'derivatives'};
const canonicalTypes=Object.fromEntries(Object.entries(entityTypes).map(([type,category])=>[category,type]));
const metadata=['version','mode','tags','batch','explanation','condition_description','explanation_before','explanation_source','explanation_after','wording_brief','instruction','review_status','last_modified_by','reviewed_by','reviewed_at','entity_snapshot'] as const;
const record=(value:unknown):value is JsonObject=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const validName=(value:unknown):value is string=>typeof value==='string'&&!!value.trim();
const localId=(kind:string,identity:string)=>'file-'+kind+'-'+encodeURIComponent(identity);
type ScopeKind='player'|'lineup';
const scopeDraftPrefix='file-scope-draft-';
export function fileTemplateScopeId(kind:ScopeKind,name:string){
 return name?scopeDraftPrefix+kind+':'+name:null;
}
export function fileTemplateScopeName(kind:ScopeKind,id:string){
 const prefix=scopeDraftPrefix+kind+':';
 return id.startsWith(prefix)?id.slice(prefix.length):undefined;
}
const legacyUtteranceId=(index:number)=>localId('utterance',String(index));
function legacyUtterance(text:string,index:number,flags:unknown):TemplateGroup['utterances'][number]{
 const stored=record(flags)?flags[String(index)]:undefined;
 return {id:legacyUtteranceId(index),text,...(record(stored)&&stored.text===text?{
  ...(stored.ignored===true?{ignored:true}:{}),...(stored.fixed===true?{fixed:true}:{}),
 }:{})};
}
function legacyFlags(utterances:TemplateGroup['utterances']){
 const flags=Object.fromEntries(utterances.flatMap(({text,ignored,fixed},index)=>
  ignored||fixed?[[index,{text,...(ignored?{ignored}:{}),...(fixed?{fixed}:{})}]]:[]));
 return Object.keys(flags).length?flags:undefined;
}
function storedComments(row:JsonObject):unknown[]{
 return Array.isArray(row.file_comments)?row.file_comments:[];
}
function isLocalComment(value:unknown):value is LocalTemplateComment{
 return record(value)&&validName(value.id)&&validName(value.by)&&validName(value.at)&&validName(value.body)&&
  (value.utterance_id===undefined||validName(value.utterance_id)&&typeof value.original_text==='string');
}
export function templateGroupSeasons(group:{version?:unknown}):('S1'|'S2')[]{
 return [...new Set(templateVersionValues(group.version).map(version=>version==='S2'?'S2' as const:'S1' as const))].sort();
}
export function templateGroupSeason(group:{version?:unknown},selected?:string):'S1'|'S2'{
 const seasons=templateGroupSeasons(group);
 return seasons.find(season=>season===selected)??seasons[0];
}
export function templateGroupsForView<T extends {version?:unknown;mode?:unknown}>(groups:T[],season:'S1'|'S2'|'all',mode?:string){
 return groups.filter(group=>(season==='all'||templateGroupSeasons(group).includes(season))
  &&(!mode||templateRangeValues(group.mode).includes(mode)));
}
const optionalText=(value:unknown)=>value===undefined||typeof value==='string';
const optionalBoolean=(value:unknown)=>value===undefined||typeof value==='boolean';
const textList=(value:unknown):value is string[]=>Array.isArray(value)&&value.every(item=>typeof item==='string');
const validRangeShape=(value:unknown)=>optionalText(value)||textList(value);
const validTree=(node:unknown):node is ConditionNode=>record(node)&&(node.kind==='leaf'
 ? typeof node.left==='string'&&typeof node.operator==='string'&&typeof node.right==='string'
 : ['all','any','not'].includes(String(node.kind))&&Array.isArray(node.children)&&node.children.every(validTree));

function readEvent(row:JsonObject):TemplateEvent{
 const signature=typeof row.signature==='string'?/^(.*?)\((.*)\)\s*$/u.exec(row.signature):null;
 const name=row.name??signature?.[1]?.trim();
 if(!validName(name))throw new Error('事件缺少有效名称。');
 if(row.id!==undefined&&!validName(row.id))throw new Error('事件编号无效：'+name);
 const id=row.id as string|undefined??localId('event',name);
 const parameters=row.parameters??signature?.[2].trim().split(',').filter(Boolean).map(entry=>{
  const [key,rawType]=entry.split(':').map(value=>value.trim());
  if(!key||!rawType)throw new Error('事件签名中的参数无效。');
  const dsl_type=rawType.replace(/\s*([|<>])\s*/g,'$1'),category=entityTypes[dsl_type];
  const type=category||dsl_type==='单位'?'entity':dsl_type==='int'||dsl_type==='number'?'number':dsl_type==='bool'?'boolean':'text';
  return {key,name:key,type,dsl_type,...(category?{entity_categories:[category]}:{})};
 });
 if(!Array.isArray(parameters)||parameters.some(value=>!record(value)||!validName(value.key)||!validName(value.name)||
  !['text','number','boolean','entity'].includes(String(value.type))||value.id!==undefined&&!validName(value.id)||
  !optionalText(value.dsl_type)||value.entity_categories!==undefined&&!textList(value.entity_categories)||
  value.suggestions!==undefined&&!Array.isArray(value.suggestions)||
  ['min','max'].some(key=>value[key]!==undefined&&typeof value[key]!=='number')))
  throw new Error('事件参数无效：'+name);
 const values=parameters.map((value:TemplateParameter)=>({...value,id:value.id??localId('parameter',value.key)}));
 if(new Set(values.map(value=>value.id)).size!==values.length||new Set(values.map(value=>value.key)).size!==values.length)
  throw new Error('事件参数名称或编号重复：'+name);
 return {id,name,category:typeof row.category==='string'?row.category:undefined,parameters:values};
}

export function parseTemplateFile(raw:string,lookups:FileLookups={},mode:'strict'|'edit'='strict'):TemplateFile{
 const candidate:unknown=JSON.parse(raw.replace(/^\uFEFF/,''));
 if(!record(candidate)||candidate.kind!=='speech-template-library'||candidate.schema_version!==3||
  !Array.isArray(candidate.events)||!candidate.events.every(record)||!Array.isArray(candidate.groups))
  throw new Error('请选择 v3 话术模板库 JSON 文件。');
 const document=candidate as FileDocument;
 const events=document.events.map(readEvent);
 const namedEvents=new Map(events.map(event=>[event.name,event]));
 if(namedEvents.size!==events.length||new Set(events.map(event=>event.id)).size!==events.length)
  throw new Error('文件中有重名或重复编号的事件。');
 const scopeNames:Record<string,string>=Object.create(null);
 const readScope=(name:unknown,kind:'player'|'lineup',player:string|null=null)=>{
  if(name==null)return null;
  if(typeof name!=='string')throw new Error('模板的适用范围无效。');
  const id=(kind==='player'
   ? lookups.entities?.find(row=>['player','players'].includes(row.category??'')&&row.name===name)?.id
   : lookups.lineups?.find(row=>row.title===name&&row.player_id===player)?.id)??localId(kind,name);
  scopeNames[id]=name;
  return id;
 };
 const readGroup=(row:JsonObject):TemplateGroup=>{
  const event=typeof row.event_name==='string'?namedEvents.get(row.event_name):undefined;
  if(!event)throw new Error('文件中未定义事件：'+String(row.event_name??''));
  const syntaxVersion=row.syntax_version;
  const v04=keyedTemplateSyntax(syntaxVersion);
  if(syntaxVersion!==undefined&&!v04)throw new Error('不支持模板语法版本。');
  const conditionError=row.conditions_error;
  if(!optionalText(conditionError))throw new Error('条件诊断须为文本。');
  const validUtterance=(value:unknown)=>v04?record(value)&&validName(value.id)&&typeof value.text==='string'
   &&optionalBoolean(value.ignored)&&optionalBoolean(value.fixed):typeof value==='string';
  const name=typeof row.name==='string'?row.name:row.name===undefined&&validName(row.id)?event.name:null;
  if(name===null||row.id!==undefined&&!validName(row.id)||typeof row.expression!=='string'||!Array.isArray(row.utterances)||
   !row.utterances.every(validUtterance)||row.condition_tree!=null&&!validTree(row.condition_tree)||
   row.priority!==undefined&&typeof row.priority!=='number'||!optionalBoolean(row.ignored)||
   !optionalText(row.publication_hold)||row.editor_mode!==undefined&&!['text','tree'].includes(String(row.editor_mode))||
   row.conditions!==undefined&&!Array.isArray(row.conditions)||row.scope!=null&&!record(row.scope))
   throw new Error('模板组无效：'+String(row.name??''));
  if(v04){
   if(typeof row.extra_key!=='string')throw new Error('模板组需要额外信息键。');
   const rows=row.utterances as {id:string;text:string}[];
   if(new Set(rows.map(item=>item.id)).size!==rows.length)throw new Error('话术 ID 重复。');
  }
  const versions=templateVersionValues(row.version);
  const identity=[event.name,row.name,versions.length===1?versions[0]:templateRangeKey(versions)];
  if(Array.isArray(row.mode))identity.push(templateRangeKey(templateRangeValues(row.mode)));
  const id=typeof row.id==='string'?row.id:localId('group',JSON.stringify(identity));
  const scope=record(row.scope)?row.scope:{};
  const player_id=readScope(scope.player,'player');
  if(!optionalText(scope.lineup_name)||scope.lineup!=null&&typeof scope.lineup!=='string')throw new Error('模板的适用阵容名称无效。');
  const lineup_name=typeof scope.lineup_name==='string'?scope.lineup_name:undefined;
  const lineup_note_id=lineup_name!==undefined?null:readScope(scope.lineup,'lineup',player_id);
  const findEntity=(name:string,categories?:string[])=>resolveTemplateEntities(name,lookups.entities??[],categories);
  const conditions=Array.isArray(row.conditions)?row.conditions.map((value,index)=>{
   if(!record(value)||typeof value.parameter_key!=='string'||typeof value.operator!=='string'||
    value.id!==undefined&&!validName(value.id)||!Object.hasOwn(value,'value'))
    throw new Error('模板条件无效：'+row.name);
   const parameter=event.parameters.find(parameter=>parameter.key===value.parameter_key);
   if(parameter?.type==='entity'&&record(value.value)&&value.value.id&&
    (typeof value.value.id!=='string'||typeof value.value.name!=='string'))
    throw new Error('模板条件的实体数据无效：'+value.parameter_key);
   const entity=parameter?.type==='entity'&&typeof value.value==='string'
    ? findEntity(value.value,parameter.entity_categories)[0]??{id:localId('entity',value.value),name:value.value}:value.value;
   return {id:value.id as string|undefined??localId('condition',String(index)),parameter_key:value.parameter_key,
    operator:value.operator as TemplateGroup['conditions'][number]['operator'],value:entity};
  }):[];
  if(new Set(conditions.map(condition=>condition.id)).size!==conditions.length)throw new Error('条件 ID 重复。');
  const related_entities=(Array.isArray(row.related_entities)?row.related_entities:[]).flatMap(value=>{
   if(!record(value)||!validName(value.名称)||!validName(value.类型))return [];
   const category=entityTypes[value.类型];
   const found=findEntity(value.名称,category?[category]:undefined);
   return found.length?found:[{id:localId('entity',value.类型+'|'+value.名称),name:value.名称}];
  });
  const invalidMetadata=(['explanation','condition_description','explanation_before','explanation_source','explanation_after','reviewed_by','reviewed_at'] as const)
   .some(key=>Object.hasOwn(row,key)&&typeof row[key]!=='string')||
   (['version','mode'] as const).some(key=>!validRangeShape(row[key]))||
   (['batch','tags'] as const).some(key=>Object.hasOwn(row,key)&&!textList(row[key]))||
   (row.review_status!==null&&!optionalText(row.review_status))||
   (Object.hasOwn(row,'last_modified_by')&&(!record(row.last_modified_by)||
    typeof row.last_modified_by.kind!=='string'||!optionalText(row.last_modified_by.username)))||
   (Object.hasOwn(row,'entity_snapshot')&&(!record(row.entity_snapshot)||typeof row.entity_snapshot.season!=='string'||!optionalText(row.entity_snapshot.version)||
    !record(row.entity_snapshot.entities)||!Object.values(row.entity_snapshot.entities).every(record)));
  if(Object.hasOwn(row,'wording_brief')&&typeof row.wording_brief!=='string')
   throw new Error('话术构思须为文本：'+row.name);
  if(!optionalText(row.instruction))throw new Error('生成指令须为文本：'+row.name);
  if(invalidMetadata)throw new Error('模板组的标记或审核资料无效：'+row.name);
  return {id,name,event_id:event.id,scope:{player_id,lineup_note_id,...(lineup_name!==undefined?{lineup_name}:{})},conditions,related_entities,expression:row.expression,
   ...(typeof row.ignored==='boolean'?{ignored:row.ignored}:{}),
   editor_mode:row.editor_mode==='tree'?'tree':'text',condition_tree:row.condition_tree as ConditionNode|null|undefined,
   priority:typeof row.priority==='number'?row.priority:0,
   ...(v04?{syntax_version:syntaxVersion,extra_key:row.extra_key as string}:{}),
   ...(typeof row.publication_hold==='string'?{publication_hold:row.publication_hold}:{}),
   ...(typeof conditionError==='string'?{conditions_error:conditionError}:{}),
   utterances:v04?row.utterances as TemplateGroup['utterances']:row.utterances.map((text,index)=>legacyUtterance(text,index,row.legacy_utterance_flags)),
   ...Object.fromEntries(metadata.filter(key=>Object.hasOwn(row,key)).map(key=>[key,row[key]])),
  };
 };
 const portableCatalog=document.condition_catalog;
 const condition_catalog=record(portableCatalog)&&record(portableCatalog.events)&&Object.values(portableCatalog.events).every(event=>record(event)&&record(event.parameters))&&record(portableCatalog.aliases)&&record(portableCatalog.types)&&
  record(portableCatalog.operations)&&record(portableCatalog.roots)?portableCatalog as ConditionCatalog:undefined;
 const groups:TemplateGroup[]=[],groupIndexes:number[]=[],groupErrors:TemplateFile['groupErrors']=[],ids=new Set<string>();
 const groupDiagnostics:TemplateFile['groupDiagnostics']=[];
 const comments:TemplateFile['comments']=new Map();
 document.groups.forEach((row,index)=>{
  try{
   if(!record(row))throw new Error('模板组必须是对象。');
   const group=readGroup(row);
   if(ids.has(group.id))throw new Error('文件中有重名或重复编号的模板组：'+group.name);
   ids.add(group.id);
   const issues=fileGroupIssues(group,{event:namedEvents.get(String(row.event_name))!,catalog:condition_catalog,entities:lookups.entities});
   const scope=row.scope;
   if(record(scope)&&['player','lineup'].some(key=>scope[key]!=null&&!validName(scope[key])))
    issues.unshift({field:'scope',message:'模板的适用范围无效。'});
   // Portable legacy input already has a separate runtime compiler on import.
   const strictIssue=issues.find(({field})=>keyedTemplateSyntax(group.syntax_version)||!['expression','condition_tree'].includes(field));
   if(mode==='strict'&&strictIssue)throw new Error(strictIssue.message);
   groupDiagnostics.push(...issues.map(issue=>({...issue,index,groupId:group.id})));
   groups.push(group);
   groupIndexes.push(index);
   const visible=storedComments(row).filter(isLocalComment).filter(comment=>!comment.detached&&
    (!comment.utterance_id||group.utterances.some(entry=>entry.id===comment.utterance_id&&
     (keyedTemplateSyntax(group.syntax_version)||entry.text===comment.target_text))));
   if(visible.length)comments.set(group.id,visible);
  }catch(error){
   const label=record(row)&&validName(row.name)?'「'+row.name+'」':'';
   groupErrors.push({index,message:'第 '+(index+1)+' 组'+label+'：'+(error as Error).message});
  }
 });
 return {document,groupIndexes,groupErrors,groupDiagnostics,comments,snapshot:{schema_version:3,revision:'local-file',groups,events,scope_names:scopeNames,condition_catalog}};
}

function selectedFileDocument(file:TemplateFile,groups:JsonObject[]){
 const eventNames=new Set(groups.map(group=>group.event_name));
 return {kind:'speech-template-library' as const,schema_version:3 as const,groups,events:file.document.events.filter((_,index)=>eventNames.has(file.snapshot.events[index].name))};
}

function withFileSelection(file:TemplateFile,selection:ReturnType<typeof selectedFileDocument>):FileDocument{
 const catalog=file.snapshot.condition_catalog;
 const names=new Set(selection.groups.map(group=>group.event_name));
 return {...file.document,...selection,...(catalog?{condition_catalog:{...catalog,
  events:Object.fromEntries(Object.entries(catalog.events).filter(([name])=>names.has(name)))}}:{})};
}

function deliveryGroups(file:TemplateFile,ids:Iterable<string>|undefined,includeComments:boolean){
 const selected=ids===undefined?undefined:new Set(ids);
 return file.snapshot.groups.flatMap((group,index)=>{
  if(group.ignored||selected&&!selected.has(group.id))return [];
  const source=file.document.groups[file.groupIndexes[index]] as JsonObject;
  const {ignored:_,legacy_utterance_flags:__,file_comments:___,...row}=source;
  const live=group.utterances.filter(utterance=>!utterance.ignored);
  if(!live.length)return [];
  const ids=new Map(live.map((utterance,index)=>[utterance.id,keyedTemplateSyntax(group.syntax_version)?utterance.id:legacyUtteranceId(index)]));
  const comments=includeComments?file.comments.get(group.id)?.flatMap(comment=>{
   if(!comment.utterance_id)return [comment];
   const id=ids.get(comment.utterance_id);
   return id?[{...comment,utterance_id:id}]:[];
  }):undefined;
  const flags=includeComments&&!keyedTemplateSyntax(group.syntax_version)?legacyFlags(live):undefined;
  return [{...row,utterances:keyedTemplateSyntax(group.syntax_version)?live:live.map(utterance=>utterance.text),
   ...(flags?{legacy_utterance_flags:flags}:{}),
   ...(comments?.length?{file_comments:comments}:{})}];
 });
}

export function fileDeliveryDocument(file:TemplateFile,ids?:Iterable<string>):FileDocument{
 const selected=ids===undefined?undefined:new Set(ids);
 assertDeliverableGroups(file,selected);
 const groups=deliveryGroups(file,selected,true);
 if(selected===undefined)return {...file.document,groups};
 const {note:_,...document}=withFileSelection(file,selectedFileDocument(file,groups));
 return document;
}

export function fileImportDocument(file:TemplateFile,ids:Iterable<string>){
 const selected=new Set(ids);
 assertDeliverableGroups(file,selected);
 return selectedFileDocument(file,deliveryGroups(file,selected,false));
}

function assertDeliverableGroups(file:TemplateFile,ids?:Set<string>){
 const visible=new Map(file.snapshot.groups.filter(group=>!group.ignored&&(!ids||ids.has(group.id))&&
  group.utterances.some(line=>!line.ignored)).map(group=>[group.id,new Set(group.utterances.filter(line=>!line.ignored).map(line=>line.id))]));
 const issue=file.groupDiagnostics.find(issue=>{
  const lines=visible.get(issue.groupId);
  return lines&&(issue.field!=='utterances'||!issue.itemId||lines.has(issue.itemId));
 });
 if(issue)throw new Error(issue.message);
}

function eventDefinition(event:TemplateEvent){
 return {category:event.category??'未分类',parameters:Object.fromEntries(event.parameters.map(parameter=>[
  parameter.key,parameterType(parameter)==='实体'?Object.keys(entityTypes).join('|'):parameterType(parameter),
 ]))};
}

export function previewTemplateFileExport(source:unknown,raw:string,mode:'new'|'merge'){
 const incoming=parseTemplateFile(JSON.stringify(source));
 if(incoming.groupErrors.length)throw new Error(incoming.groupErrors[0].message);
 if(mode==='new'&&raw.length)throw new Error('目标文件已有内容，请使用「合并到已有文件」。');
 const target=mode==='merge'?parseTemplateFile(raw):null;
 const current=target?.document.groups??[];
 const groups=[...current];
 const positions=new Map(current.flatMap((row,index)=>record(row)&&validName(row.id)?[[row.id,index] as const]:[]));
 const replaced=new Set<number>();
 const validIncoming=incoming.snapshot.groups.map((group,index)=>{
  const row=incoming.document.groups[incoming.groupIndexes[index]] as JsonObject;
  if(group.syntax_version!=='0.4'||group.conditions_error)return row;
  const upgraded=upgradeKeyedGroup(group,String(row.event_name));
  const scope=record(row.scope)?row.scope:{};
  const player=typeof scope.player==='string'?scope.player:null,lineup=group.scope.lineup_name??(typeof scope.lineup==='string'?scope.lineup:null);
  return {...row,syntax_version:upgraded.syntax_version,expression:upgraded.expression,
   effective_expression:effectiveExpression(player,lineup,upgraded.expression??'',upgraded.syntax_version)};
 });
 const changes=validIncoming.map(row=>{
  const index=validName(row.id)?positions.get(row.id):undefined;
  if(index===undefined){groups.push(row);return {name:String(row.name),action:'add' as const};}
  replaced.add(index);
  const existing=current[index] as JsonObject;
  const notes=new Map([...storedComments(row),...storedComments(existing)].map(note=>[isLocalComment(note)?note.id:note,note]));
  const replacement:JsonObject=notes.size?{...row,file_comments:[...notes.values()]}:row;
  if(sameJson(replacement,existing))return {name:String(row.name),action:'unchanged' as const};
  groups[index]=replacement;
  return {name:String(row.name),previousName:String((current[index] as JsonObject).name??''),action:'replace' as const};
 });
 if(!target)return {document:{...incoming.document,groups},changes,eventChanges:[],changed:true};
 const embedded=target.document.condition_catalog;
 const keyedCatalog=record(embedded)&&record(embedded.actions)&&record(embedded.events)&&
  record(embedded.roots)&&embedded.roots.动作==='动作';
 if(Object.hasOwn(target.document,'condition_catalog')&&!target.snapshot.condition_catalog&&!keyedCatalog)
  throw new Error('目标文件包含无法识别的条件目录，请先修复目录后再合并。');

 const events=new Map(target.snapshot.events.map((event,index)=>[event.name,{event,row:target.document.events[index]}]));
 const referenced=new Set(validIncoming.map(row=>row.event_name));
 incoming.snapshot.events.forEach((event,index)=>{
  if(!referenced.has(event.name))return;
  const row=incoming.document.events[index];
  const previous=events.get(event.name);
  if(previous){
   const parameters=(event:TemplateEvent)=>Object.entries(eventDefinition(event).parameters);
   const declared=(row:JsonObject)=>typeof row.signature==='string'?row.signature.replace(/\s/g,''):null;
   const previousSignature=declared(previous.row),incomingSignature=declared(row);
   const compatible=sameJson(parameters(previous.event),parameters(event))&&
    (!previousSignature||!incomingSignature||previousSignature===incomingSignature);
   if(compatible)return;
   if(current.some((group,index)=>record(group)&&group.event_name===event.name&&!replaced.has(index)))
    throw new Error(`事件「${event.name}」参数签名不同，目标文件中仍有其他模板组使用原定义。`);
  }
  events.set(event.name,{event,row});
 });

 const typed=[...events.values()].filter(({row})=>!target.document.events.includes(row));
 const hasChanges=changes.some(change=>change.action!=='unchanged')||typed.length>0;
 if(!hasChanges)return {document:target.document,changes,eventChanges:[],changed:false};
 const targetCatalog=target.snapshot.condition_catalog,sourceCatalog=incoming.snapshot.condition_catalog;
 const sharedFields=['types','roots','aliases','operations','unit_types','enums'] as const;
 if(targetCatalog&&sourceCatalog&&sharedFields.some(field=>!sameJson(targetCatalog[field],sourceCatalog[field])))
  throw new Error('来源与目标文件的条件目录不兼容，无法安全合并。');
 const catalog=targetCatalog??sourceCatalog;
 const catalogEvents={...target.snapshot.condition_catalog?.events};
 if(catalog){
  for(const {event} of typed){
   const types=Object.values(eventDefinition(event).parameters).flatMap(type=>type.replace(/Array<([^>]+)>/g,'$1').split('|'));
   if(types.some(type=>!['string','int','number','bool'].includes(type)&&!Object.hasOwn(catalog.types,catalog.aliases[type]??type)))
    throw new Error(`目标文件的条件目录无法识别事件「${event.name}」的参数类型。`);
  }
  for(const {event,row} of events.values()){
   if(target.document.events.includes(row)&&Object.hasOwn(catalogEvents,event.name))continue;
   const origin=target.document.events.includes(row)?target:incoming;
   const definition=origin.snapshot.condition_catalog?.events[event.name]??eventDefinition(event);
   Object.defineProperty(catalogEvents,event.name,{value:definition,enumerable:true,configurable:true,writable:true});
  }
 }
 const document:FileDocument={...target.document,groups,events:[...events.values()].map(({row})=>row),
  ...(catalog?{condition_catalog:{...catalog,events:catalogEvents}}:{})};
 const parsed=parseTemplateFile(JSON.stringify(document));
 assertNoNewGroupErrors(target,document,parsed);
 return {document,changes,eventChanges:typed.map(({event})=>event.name),changed:true};
}

type FileGroupRow={value:TemplateGroup;row:JsonObject};
const groupMergeFamily=(group:TemplateGroup)=>JSON.stringify([group.event_id,group.name.trim()]);
function fileGroupKey({value,row}:FileGroupRow,event:TemplateEvent|undefined){
 let group=value;
 if(event&&!value.conditions_error){
  try{group=upgradeKeyedGroup(value,event.name);}
  catch{return;}
 }
 const scope=record(row.scope)?row.scope:{};
 const player=typeof scope.player==='string'?scope.player:null,lineup=group.scope.lineup_name??(typeof scope.lineup==='string'?scope.lineup:null);
 const expression=group.editor_mode==='tree'&&group.condition_tree?renderRule(group.condition_tree):group.expression??'';
 const effective=effectiveExpression(player,lineup,expression,group.syntax_version);
 const condition=(source:string)=>{
  if(keyedTemplateSyntax(group.syntax_version)){
   try{return v04ConditionKey(source);}
   catch{return source;}
  }
  return source.match(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[\p{L}\p{N}_]+|>=|<=|==|!=|[^\s]/gu)??[];
 };
 const parameters=event?.parameters.map(({key,type,dsl_type,entity_categories,min,max})=>
  JSON.stringify([key,type,dsl_type,[...(entity_categories??[])].sort(),min,max])).sort();
 const clauses=group.conditions.map(({parameter_key,operator,value})=>
  JSON.stringify([parameter_key,operator,record(value)?value.name??value:value])).sort();
 return JSON.stringify([group.name.trim(),group.event_id,event?.name,parameters,group.syntax_version,group.extra_key,
  condition(effective),clauses,
  templateRangeKey(templateVersionValues(group.version)),templateRangeKey(templateRangeValues(group.mode)),!!group.ignored,group.publication_hold??'',group.conditions_error ? group.id : '']);
}

function mergeFileGroup(target:FileGroupRow,source:FileGroupRow,original:TemplateGroup|undefined):FileGroupRow{
 const value={...target.value,utterances:[...target.value.utterances]},row={...target.row};
 const sourcePriority=source.value.priority??0;
 if(sourcePriority>(value.priority??0))value.priority=row.priority=sourcePriority;
 const v04=keyedTemplateSyntax(value.syntax_version);
 const texts=new Map<string,number>(),ids=new Set<string>();
 value.utterances.forEach((utterance,index)=>{
  if(!texts.has(utterance.text))texts.set(utterance.text,index);
  ids.add(utterance.id);
 });
 const targets=new Map<string,{id:string;text:string}>();
 const legacyIds=(utterance:TemplateGroup['utterances'][number],index:number)=>v04?utterance.id:legacyUtteranceId(index);
 source.value.utterances.forEach((incoming,index)=>{
  const matched=texts.get(incoming.text);
  if(matched!==undefined){
   const retained=value.utterances[matched];
   if(incoming.fixed&&!retained.fixed)value.utterances[matched]={...retained,fixed:true,ignored:false};
   if(retained.ignored&&!incoming.ignored)value.utterances[matched]={...value.utterances[matched],ignored:false};
   targets.set(legacyIds(incoming,index),{id:legacyIds(retained,matched),text:incoming.text});
   return;
  }
  const next={...incoming,id:ids.has(incoming.id)?templateId('utterance'):incoming.id};
  targets.set(legacyIds(incoming,index),{id:legacyIds(next,value.utterances.length),text:incoming.text});
  texts.set(next.text,value.utterances.length);
  ids.add(next.id);
  value.utterances.push(next);
 });
 row.utterances=v04?value.utterances:value.utterances.map(utterance=>utterance.text);
 const flags=v04?undefined:legacyFlags(value.utterances);
 if(flags)row.legacy_utterance_flags=flags;else delete row.legacy_utterance_flags;
 const comments=[...storedComments(row)],commentIds=new Set(comments.filter(isLocalComment).map(comment=>comment.id));
 for(const comment of storedComments(source.row)){
  if(!isLocalComment(comment)){comments.push(comment);continue;}
  if(commentIds.has(comment.id))continue;
  commentIds.add(comment.id);
  const target=comment.utterance_id&&targets.get(comment.utterance_id);
  comments.push(comment.detached||!comment.utterance_id?comment:
   target&&(v04||comment.target_text===target.text)?{...comment,utterance_id:target.id}:{...comment,detached:true});
 }
 if(comments.length)row.file_comments=comments;
 const previous=original??target.value;
 if(value.scope.lineup_note_id&&source.value.scope.lineup_name&&record(row.scope)&&typeof row.scope.lineup==='string'){
  value.scope={player_id:value.scope.player_id,lineup_note_id:null,lineup_name:row.scope.lineup};
  row.scope={...row.scope,lineup_name:value.scope.lineup_name};
 }
 const previouslySelectable=new Set(previous.utterances.filter(utterance=>!utterance.ignored).map(utterance=>utterance.text));
 if(value.utterances.some(utterance=>!utterance.ignored&&!previouslySelectable.has(utterance.text))){
  value.review_status=row.review_status=null;
  if(source.value.last_modified_by)value.last_modified_by=row.last_modified_by=source.value.last_modified_by;
  delete value.reviewed_by;delete row.reviewed_by;
  delete value.reviewed_at;delete row.reviewed_at;
 }else if(previous.review_status==='initial_reviewed'||previous.review_status==='final_reviewed'){
  for(const key of ['review_status','reviewed_by','reviewed_at'] as const){
   if(previous[key]===undefined){delete value[key];delete row[key];}
   else{Object.assign(value,{[key]:previous[key]});row[key]=previous[key];}
  }
 }
 return {value,row};
}

function writeLegacyFlags(value:TemplateGroup,previous?:FileGroupRow){
 const raw=previous?.row.legacy_utterance_flags;
 const oldRows=new Map(previous?.value.utterances.map((row,index)=>[row.id,{row,index}]));
 const flags:JsonObject={};
 for(const [index,row] of value.utterances.entries()){
  const old=oldRows.get(row.id);
  const stored=record(raw)&&old?raw[String(old.index)]:undefined;
  if(old&&sameJson(old.row,row)){
   if(stored!==undefined)flags[String(index)]=stored;
   continue;
  }
  if(!row.ignored&&!row.fixed)continue;
  flags[String(index)]={...(record(stored)&&stored.text===old?.row.text?stored:{}),
   text:row.text,ignored:row.ignored||undefined,fixed:row.fixed||undefined};
 }
 return Object.keys(flags).length?flags:undefined;
}

function writeConditions(value:TemplateGroup,previous?:FileGroupRow){
 const raw=previous?.row.conditions;
 const oldRows=new Map(previous?.value.conditions.map((row,index)=>[row.id,{row,raw:Array.isArray(raw)?raw[index]:undefined}]));
 return value.conditions.map(({id,parameter_key,operator,value})=>{
  const old=oldRows.get(id),stored=old?.raw;
  const serialized=record(stored)?{...stored}:{};
  if(!old||parameter_key!==old.row.parameter_key)serialized.parameter_key=parameter_key;
  if(!old||operator!==old.row.operator)serialized.operator=operator;
  if(!old||!sameJson(value,old.row.value))serialized.value=record(value)?value.name:value;
  return serialized;
 });
}

function writeEventRow(value:TemplateEvent,previous?:{value:TemplateEvent;row:JsonObject}):JsonObject{
 const old=previous?.value,oldRow=previous?.row,row:JsonObject={...(oldRow??{id:value.id})};
 if(!old||value.name!==old.name)row.name=value.name;
 if(!old||value.category!==old.category){
  if(value.category===undefined)delete row.category;
  else row.category=value.category;
 }
 const {parameters}=eventDefinition(value);
 if(!old||old.name!==value.name||!sameJson(parameters,eventDefinition(old).parameters))
  row.signature=value.name+'('+Object.entries(parameters).map(([key,type])=>key+': '+type).join(', ')+')';
 if(!old||!sameJson(value.parameters,old.parameters)){
  const raw=oldRow?.parameters;
  const oldRows=new Map(old?.parameters.map((parameter,index)=>[parameter.id,{parameter,raw:Array.isArray(raw)?raw[index]:undefined}]));
  row.parameters=value.parameters.map(parameter=>{
   const original=oldRows.get(parameter.id),stored=original?.raw;
   const {id:_,...content}=parameter;
   const portable:JsonObject=record(stored)?{...stored}:{...content};
   for(const key of ['key','name','type','dsl_type','entity_categories','min','max','suggestions'] as const){
    if(record(stored)&&sameJson(parameter[key],original?.parameter[key]))continue;
    if(parameter[key]===undefined){delete portable[key];continue;}
    portable[key]=key==='suggestions'?parameter.suggestions?.map(suggestion=>
     parameter.type==='entity'&&record(suggestion)?suggestion.name:suggestion):parameter[key];
   }
   return portable;
  });
 }
 return row;
}

export function writeTemplateDocument(file:TemplateFile,changes:TemplateChange[],lookups:FileLookups={},mergedIds?:Map<string,string>):FileDocument{
 const events=new Map(file.snapshot.events.map((event,index)=>[event.id,{value:event,row:file.document.events[index]}]));
 const groups=new Map(file.snapshot.groups.map((group,index)=>[group.id,{value:group,row:file.document.groups[file.groupIndexes[index]] as JsonObject}]));
 const originalEvents=new Map(events),originalGroups=new Map(groups);
 const originalEventsByName=new Map(file.snapshot.events.map(event=>[event.name,event]));
 const idsByIndex=new Map(file.groupIndexes.map((index,position)=>[index,file.snapshot.groups[position].id]));
 const unsafeIds=new Set(file.document.groups.flatMap((row,index)=>!idsByIndex.has(index)&&record(row)&&validName(row.id)?[row.id]:[]));
 const catalog=file.snapshot.condition_catalog?structuredClone(file.snapshot.condition_catalog):undefined;
 for(const change of changes){
  if(change.kind!=='event')continue;
  const previous=events.get(change.id);
  if(change.action==='delete'){
   events.delete(change.id);
   if(catalog?.events&&previous)delete catalog.events[previous.value.name];
   continue;
  }
  const value=change.value as TemplateEvent;
  if(value.id!==change.id||!validName(value.id))throw new Error('事件编号无效。');
  validateFileEventEdit(value,previous?.value,catalog);
  const row=writeEventRow(value,previous);
  readEvent(row);
  events.set(change.id,{value,row});
  if(catalog?.events){
   const old=previous?.value,definition=eventDefinition(value);
   const original=old&&Object.hasOwn(catalog.events,old.name)?catalog.events[old.name]:undefined;
   const namesChanged=!old||old.name!==value.name;
   const previousParameters=old?eventDefinition(old).parameters:{};
   const changedKeys=[...new Set([...Object.keys(previousParameters),...Object.keys(definition.parameters)])]
    .filter(key=>previousParameters[key]!==definition.parameters[key]);
   if(old&&namesChanged)delete catalog.events[old.name];
   if(namesChanged||changedKeys.length||old?.category!==value.category){
    const parameters={...(original?.parameters??definition.parameters)};
    for(const key of changedKeys){
     if(Object.hasOwn(definition.parameters,key))parameters[key]=definition.parameters[key];
     else delete parameters[key];
    }
    const next={...original,parameters,...(!original||old?.category!==value.category?{category:definition.category}:{})};
    Object.defineProperty(catalog.events,value.name,{value:next,enumerable:true,configurable:true,writable:true});
   }
  }
 }
 if(new Set([...events.values()].map(({value})=>value.name)).size!==events.size)
  throw new Error('文件中有重名的事件。');
 for(const [index,row] of file.document.groups.entries()){
  if(idsByIndex.has(index)||!record(row)||typeof row.event_name!=='string')continue;
  const original=originalEventsByName.get(row.event_name);
  if(!original)continue;
  const current=events.get(original.id)?.value;
  if(current?.name!==original.name)throw new Error('事件仍被未载入的模板组引用：'+original.name);
  const changed=changedFileParameters({event:original,catalog:file.snapshot.condition_catalog},{event:current,catalog});
  if(!changed.size)continue;
  const references=new Set([
   ...(typeof row.expression==='string'?readLegacyConditionInputs(row.expression).paths:[]),
   ...(validTree(row.condition_tree)?fileConditionLeaves(row.condition_tree).flatMap(leaf=>[leaf.left,leaf.right]):[]),
   ...(Array.isArray(row.conditions)?row.conditions.flatMap(condition=>record(condition)&&typeof condition.parameter_key==='string'?[condition.parameter_key]:[]):[]),
   ...(Array.isArray(row.utterances)?row.utterances.flatMap(line=>typeof line==='string'?utteranceReferences(line):[]):[]),
  ].map(path=>path.split('.')[0]));
  if([...changed].some(key=>references.has(key)))throw new Error('事件参数仍被未载入的模板组引用：'+original.name);
 }
 for(const change of changes){
  if(change.kind!=='group')continue;
  if(change.action==='delete'){groups.delete(change.id);continue;}
  let value=change.value as TemplateGroup;
  const previous=groups.get(change.id);
  if(value.id!==change.id||!validName(value.id)||!previous&&unsafeIds.has(change.id))throw new Error('模板组编号无效或重复。');
  for(const [items,label] of [[value.conditions,'条件'],[value.utterances,'话术']] as const)
   if(items.some(row=>!validName(row.id))||new Set(items.map(row=>row.id)).size!==items.length)
    throw new Error(label+'编号无效或重复。');
  const event=events.get(value.event_id)?.value;
  if(!event)throw new Error('模板组引用了文件中不存在的事件。');
  value=prepareConditionDraftGroup(value,event,previous?.value);
  const lineupId=value.scope.lineup_note_id;
  const boundLineup=lineupId===null?null:lookups.lineups?.find(note=>note.id===lineupId)?.title??file.snapshot.scope_names?.[lineupId]??((fileTemplateScopeName('lineup',lineupId)??lineupId).trim()||null);
  const old=previous?.value;
  const scopeChanged=!old||!sameJson(old.scope,value.scope);
  const lineupName=value.scope.lineup_name??(scopeChanged?boundLineup:null);
  if(scopeChanged&&lineupName)value={...value,scope:{player_id:value.scope.player_id,lineup_note_id:null,lineup_name:lineupName}};
  const previousHold=old?.publication_hold;
  if(old&&previousHold?.startsWith(missingEditorLineup)){
   const names=explicitLineupNames(value);
   const replacement=names.length&&(old.scope.lineup_name!==value.scope.lineup_name||
    !sameJson([...new Set(names)].sort(),[...new Set(explicitLineupNames(old))].sort()));
   const remaining=previousHold.slice(missingEditorLineup.length).replace(/^\n/u,'');
   value={...value,publication_hold:replacement&&!value.conditions_error?remaining||undefined:previousHold};
  }
  const changed=(key:keyof TemplateGroup)=>!old||!sameJson(old[key],value[key]);
  const rangeChanged=old&&(['version','mode'] as const).some(changed);
  const identityChanged=mergedIds&&(changed('name')||changed('event_id'));
  const row:JsonObject={...previous?.row,...(!old||rangeChanged||identityChanged?{id:value.id}:{})};
  function set(key:string,field:unknown){
   if(field===undefined)delete row[key];else row[key]=field;
  }
  for(const key of ['name','ignored','priority','editor_mode','condition_tree','syntax_version','extra_key',
   'publication_hold','conditions_error',...metadata] as const){
   if(changed(key))set(key,value[key]);
  }
  if(!old)Object.assign(row,{editor_mode:value.editor_mode??'text',priority:value.priority??0});
  if(changed('event_id'))row.event_name=event.name;
  if(changed('expression'))row.expression=value.expression??'';
  const scope:JsonObject=record(row.scope)?{...row.scope}:{};
  if(scopeChanged){
   const player=value.scope.player_id;
   if(!old||old.scope.player_id!==player)scope.player=player===null?null:lookups.entities?.find(entity=>entity.id===player)?.name??
    file.snapshot.scope_names?.[player]??((fileTemplateScopeName('player',player)??player).trim()||null);
   if(!old||old.scope.lineup_name!==value.scope.lineup_name||old.scope.lineup_note_id!==value.scope.lineup_note_id){
    scope.lineup=lineupName??boundLineup;
    if(lineupName!==null)scope.lineup_name=lineupName;else delete scope.lineup_name;
   }
   row.scope=scope;
  }
  if(scopeChanged||changed('expression')||changed('syntax_version')||changed('conditions_error'))
   row.effective_expression=value.conditions_error?value.expression??'':effectiveExpression(
    typeof scope.player==='string'?scope.player:null,typeof scope.lineup==='string'?scope.lineup:null,value.expression??'',value.syntax_version);
  if(changed('utterances')||changed('syntax_version')){
   const keyed=keyedTemplateSyntax(value.syntax_version);
   row.utterances=keyed?value.utterances:value.utterances.map(utterance=>utterance.text);
   set('legacy_utterance_flags',keyed?undefined:writeLegacyFlags(value,previous));
  }
  if(changed('conditions'))set('conditions',value.conditions.length?writeConditions(value,previous):undefined);
  if(JSON.stringify(value.related_entities)!==JSON.stringify(previous?.value.related_entities??[])){
   const relations=new Map<string,JsonObject>();
   for(const ref of value.related_entities){
    const found=lookups.entities?.find(entity=>entity.id===ref.id);
    const type=canonicalTypes[found?.category??''];
    const prior=Array.isArray(previous?.row.related_entities)?previous.row.related_entities.find(row=>record(row)&&row.名称===ref.name):undefined;
    const relation=type?{名称:ref.name,类型:type}:prior;
    if(relation)relations.set(JSON.stringify(relation),relation);
   }
   if(relations.size)row.related_entities=[...relations.values()];else delete row.related_entities;
  }
  if(previous&&(changed('utterances')||changed('syntax_version'))&&!keyedTemplateSyntax(previous.value.syntax_version)&&Array.isArray(row.file_comments)){
   const oldRows=new Map(previous.value.utterances.map(utterance=>[utterance.id,utterance.text]));
   const nextRows=new Map(value.utterances.map((utterance,index)=>[utterance.id,{utterance,index}]));
   row.file_comments=row.file_comments.map(comment=>{
    if(!isLocalComment(comment)||comment.detached||!comment.utterance_id)return comment;
    const next=nextRows.get(comment.utterance_id);
    if(!next||comment.target_text!==oldRows.get(comment.utterance_id))return {...comment,detached:true};
    return {...comment,utterance_id:keyedTemplateSyntax(value.syntax_version)?next.utterance.id:legacyUtteranceId(next.index),target_text:next.utterance.text};
   });
  }
  groups.set(change.id,{value,row});
 }
 function validate({value}:FileGroupRow){
  const event=events.get(value.event_id)?.value;
  if(!event)throw new Error('事件仍被模板组引用：'+value.name);
  const old=originalGroups.get(value.id)?.value;
  const oldEvent=old&&originalEvents.get(old.event_id)?.value;
  const issues=fileGroupIssues(value,{event,catalog,entities:lookups.entities},old,
   oldEvent?{event:oldEvent,catalog:file.snapshot.condition_catalog,entities:lookups.entities}:undefined);
  const error=issues[0];
  if(error)throw new Error(value.name+'：'+error.message);
 }
 for(const group of groups.values())validate(group);
 if(mergedIds){
  const affected=new Set(changes.filter(change=>change.kind==='group'&&change.action==='put').map(change=>change.id));
  const keyFor=(group:FileGroupRow)=>{
   const event=(affected.has(group.value.id)?events:originalEvents).get(group.value.event_id)?.value;
   if(event&&!fileGroupIssues(group.value,{event,catalog,entities:lookups.entities}).length)return fileGroupKey(group,event);
  };
  const families=new Set<string>(),keys=new Set<string>();
  for(const id of affected){
   const group=groups.get(id);
   const key=group&&keyFor(group);
   if(group&&key!==undefined){families.add(groupMergeFamily(group.value));keys.add(key);}
  }
  const targets=new Map<string,string>(),seen=new Set<string>();
  for(const [id,group] of groups){
   if(!families.has(groupMergeFamily(group.value)))continue;
   const key=keyFor(group);
   if(key===undefined||!keys.has(key))continue;
   const target=targets.get(key);
   if(target===undefined){targets.set(key,id);continue;}
   const canonical=groups.get(target)!;
   const merged=mergeFileGroup(canonical,group,seen.has(target)?undefined:originalGroups.get(target)?.value);
   validate(merged);
   groups.set(target,merged);
   seen.add(target);
   groups.delete(id);
   mergedIds.set(id,target);
  }
 }
 const groupRow=({value,row}:{value:TemplateGroup;row:JsonObject})=>{
  const event=events.get(value.event_id)?.value;
  if(!event)throw new Error('事件仍被模板组引用：'+value.name);
  return event.name===row.event_name?row:{...row,...(mergedIds?{id:value.id}:{}),event_name:event.name};
 };
 const rows=file.document.groups.flatMap((row,index)=>{
  const id=idsByIndex.get(index);
  if(id===undefined)return [row];
  const updated=groups.get(id);
  groups.delete(id);
  return updated?[groupRow(updated)]:[];
 });
 return {...file.document,...(catalog?{condition_catalog:catalog}:{}),events:[...events.values()].map(({row})=>row),
  groups:[...rows,...[...groups.values()].map(groupRow)]};
}

export function assertNoNewGroupErrors(previous:TemplateFile,next:FileDocument,parsed:TemplateFile){
 const existing=new Set(previous.groupErrors.map(({index})=>previous.document.groups[index]));
 const error=parsed.groupErrors.find(({index})=>!existing.has(next.groups[index]));
 if(error)throw new Error(error.message);
}

export function writeLocalComment(file:TemplateFile,groupId:string,target:TemplateGroup['utterances'][number]|undefined,message:CommentMessage):FileDocument{
 const position=file.snapshot.groups.findIndex(group=>group.id===groupId);
 if(position===-1)throw new Error('模板组已不存在，请重新读取文件。');
 const group=file.snapshot.groups[position],utterance=target&&group.utterances.find(row=>row.id===target.id);
 if(target&&utterance?.text!==target.text)throw new Error('话术已有修改或已删除，请重新核对。');
 const body=message.body.trim();
 if(!body||body.length>4000)throw new Error('批注须为 1 至 4000 字。');
 const comment:LocalTemplateComment={...message,body,...(utterance?{
  utterance_id:utterance.id,original_text:utterance.text,...(keyedTemplateSyntax(group.syntax_version)?{}:{target_text:utterance.text}),
 }:{})};
 const index=file.groupIndexes[position],row=file.document.groups[index] as JsonObject;
 const groups=[...file.document.groups];
 groups[index]={...row,file_comments:[...storedComments(row),comment]};
 return {...file.document,groups};
}

export function updateLocalComment(file:TemplateFile,groupId:string,expected:LocalTemplateComment,body:string|null):FileDocument{
 const groupIndex=file.snapshot.groups.findIndex(group=>group.id===groupId);
 const visible=file.comments.get(groupId)?.find(comment=>comment.id===expected.id);
 if(!visible||visible.body!==expected.body||visible.utterance_id!==expected.utterance_id){
  throw new Error('批注已修改或删除，请重新读取文件后核对。');
 }
 const index=file.groupIndexes[groupIndex],row=file.document.groups[index] as JsonObject;
 const comments=[...storedComments(row)];
 const position=comments.findIndex(comment=>isLocalComment(comment)&&comment.id===expected.id);
 if(position===-1)throw new Error('批注已不存在，请重新读取文件。');
 if(body===null)comments.splice(position,1);
 else{
  const trimmed=body.trim();
  if(!trimmed||trimmed.length>4000)throw new Error('批注须为 1 至 4000 字。');
  comments[position]={...(comments[position] as LocalTemplateComment),body:trimmed};
 }
 const groups=[...file.document.groups];
 groups[index]={...row,file_comments:comments};
 return {...file.document,groups};
}

const reviewedEditFields=['utterances','scope','conditions','condition_tree','expression','extra_key'] as const;

export function reviewLocalGroup(group:TemplateGroup,username:string,action:'edit'|'final',at=new Date().toISOString(),previous?:TemplateGroup):TemplateGroup{
 if(action==='final')return {...group,review_status:'final_reviewed',reviewed_by:username,reviewed_at:at};
 const {reviewed_at:_,reviewed_by:__,...next}=group;
 const edited:TemplateGroup={...next,review_status:null,last_modified_by:{kind:'user',username}};
 const previousStatus=previous?.review_status;
 const legacyStatus=typeof previousStatus==='string'&&!Object.hasOwn(templateReviewLabels,previousStatus)&&previousStatus===group.review_status;
 if(previous&&(legacyStatus||(previousStatus==='initial_reviewed'||previousStatus==='final_reviewed')&&
  reviewedEditFields.some(field=>JSON.stringify(previous[field])!==JSON.stringify(group[field])))){
  edited.review_status=previous.review_status;
  edited.reviewed_by=previous.reviewed_by;
  edited.reviewed_at=previous.reviewed_at;
 }
 return edited;
}

export function writeLocalReviewStatus(file:TemplateFile,group:TemplateGroup):FileDocument{
 const position=file.snapshot.groups.findIndex(row=>row.id===group.id);
 if(position<0)throw new Error('模板组已不存在，请重新读取文件。');
 const previous=file.snapshot.groups[position],targetIndex=file.groupIndexes[position];
 const event=file.snapshot.events.find(row=>row.id===previous.event_id)!;
 const environment={event,catalog:file.snapshot.condition_catalog};
 const groupWithReview={...previous,review_status:group.review_status,reviewed_by:group.reviewed_by||undefined,
  reviewed_at:group.reviewed_by?group.reviewed_at:undefined};
 const [issue]=fileGroupIssues(groupWithReview,environment,previous,environment);
 if(issue)throw new Error(issue.message);
 return {...file.document,groups:file.document.groups.map((row,index)=>{
  if(index!==targetIndex||!record(row))return row;
  const {reviewed_by:_,reviewed_at:__,...content}=row;
  return {...content,review_status:group.review_status,
   ...(group.reviewed_by?{reviewed_by:group.reviewed_by,reviewed_at:group.reviewed_at}:{})};
 })};
}

export function withLocalEntitySnapshot(group:TemplateGroup,event:TemplateEvent|undefined,official:OfficialTemplateCatalog|undefined,linked:TemplateEntity[],catalog?:ConditionCatalog,fallback:Entity[]=[],selectedSeason?:string):TemplateGroup{
 const season=templateGroupSeason(group,selectedSeason??official?.season),verified=official?.season===season?official:undefined;
 const items=verified?.items??fallback.filter((row):row is Entity&{category:string}=>typeof row.category==='string');
 const missing=new Map<string,string>();
 const treeRefs=group.condition_tree?treeEntities(group.condition_tree,listPaths(event,catalog),items,catalog?.unit_types):[];
 const argumentEntries=event?buildTemplateEntityIndex([group],[event],items,catalog,(name,categories)=>
  missing.set(localId('entity',JSON.stringify([categories,name])),name)).filter(entry=>entry.groupIds.has(group.id)):[];
 const argumentsMatched=new Set(argumentEntries.map(entry=>JSON.stringify([entry.category,entry.name])));
 const argumentRefs=items.filter(entity=>argumentsMatched.has(JSON.stringify([entity.category,entity.name])));
 const references=new Map([...linked,...treeRefs,...argumentRefs].map(ref=>[ref.id,ref.name]));
 const explicitNames=new Set(references.values());
 const remaining=[...missing].filter(([,name])=>!explicitNames.has(name));
 const byId=new Map(verified?.items.map(entity=>[entity.id,entity]));
 return {...group,entity_snapshot:{season,version:verified?.version,entities:Object.fromEntries(
  [...references,...remaining].map(([id,name])=>[id,byId.get(id)??{name,missing:true}]),
 )}};
}

export function fixEditedLocalUtterances(previous:TemplateGroup,group:TemplateGroup):TemplateGroup{
 const originals=new Map(previous.utterances.map(row=>[row.id,row]));
 return {...group,utterances:group.utterances.map(row=>
  !row.ignored&&originals.get(row.id)?.text!==row.text?{...row,fixed:true}:row)};
}

export async function pickTemplateFile(startIn?:LocalFileHandle){
 const choose=(window as Window&{showOpenFilePicker?:(options:unknown)=>Promise<LocalFileHandle[]>}).showOpenFilePicker;
 if(!choose)throw new Error('当前浏览器无法直接打开并写回文件。请使用 Chrome 或 Edge。');
 const [handle]=await choose.call(window,{...(startIn?{startIn}:{}),multiple:false,types:[{description:'话术模板库 JSON',accept:{'application/json':['.json']}}]});
 if(!handle)throw new DOMException('未选择文件','AbortError');
 return handle;
}

export async function pickTemplateDirectory(startIn?:LocalDirectoryHandle|LocalFileHandle){
 const choose=(window as Window&{showDirectoryPicker?:(options:unknown)=>Promise<LocalDirectoryHandle>}).showDirectoryPicker;
 if(!choose)throw new Error('请在 Chrome 或 Edge 中通过 HTTPS 或本地地址授权模板目录。');
 return choose.call(window,{id:'template-library',mode:'read',...(startIn?{startIn}:{})});
}

export async function templateFilesInDirectory(directory:LocalDirectoryHandle,order:'name'|'modified'='name'){
 const files:LocalFileHandle[]=[];
 for await(const entry of directory.values()){
  if(entry.kind==='file'&&/\.json$/i.test(entry.name)&&!/-detail\.json$/i.test(entry.name))files.push(entry);
 }
 const compareNames=(first:LocalFileHandle,second:LocalFileHandle)=>first.name.localeCompare(second.name,'zh-CN',{numeric:true});
 if(order==='name')return files.sort(compareNames);
 const dated=await Promise.all(files.map(async handle=>{
  try{return {handle,modified:(await handle.getFile()).lastModified??0};}
  catch{return {handle,modified:0};}
 }));
 return dated.sort((a,b)=>b.modified-a.modified||compareNames(a.handle,b.handle)).map(row=>row.handle);
}

export async function pickNewTemplateFile(name:string){
 const choose=(window as Window&{showSaveFilePicker?:(options:unknown)=>Promise<LocalFileHandle>}).showSaveFilePicker;
 if(!choose)throw new Error('当前浏览器无法直接保存文件。请使用 Chrome 或 Edge。');
 return choose.call(window,{suggestedName:name,types:[{description:'话术模板库 JSON',accept:{'application/json':['.json']}}]});
}

export async function readTemplateFile(handle:LocalFileHandle){
 return (await handle.getFile()).text();
}

export async function saveTemplateFile(handle:LocalFileHandle,expected:string,document:unknown){
 const raw=JSON.stringify(document,null,2)+'\n';
 const message='文件已在其他地方修改，请重新读取后再保存。';
 if(await readTemplateFile(handle)!==expected)throw new Error(message);
 const writable=await handle.createWritable({mode:'exclusive'});
 try{
  if(await readTemplateFile(handle)!==expected)throw new Error(message);
  await writable.write(raw);
  await writable.close();
 }catch(error){
  await writable.abort().catch(()=>{});
  throw error;
 }
 return raw;
}
