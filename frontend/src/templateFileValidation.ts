import {conditionExpressionError,readLegacyConditionInputs} from './conditionDiagnostics';
import {compatibleRight,completeTree,defaultConditionCatalog,findPathOption,invalidDirectPaths,listPaths,members,numeric,operatorsFor,parameterType,renderRule,type ConditionCatalog,type ConditionNode,type PathOption} from './templateRules';
import {keyedTemplateSyntax,registeredEvent,validateExtraKey,validateV04Template} from './templateV04';
import {placeholderKeys,templateExplanationLimit,templateRangeValues,templateReviewLabels,type TemplateCondition,type TemplateEntity,type TemplateEvent,type TemplateGroup,type TemplateParameter} from './templates';

export type FileGroupIssue={field:keyof TemplateGroup;itemId?:string;message:string};
type Environment={event:TemplateEvent;catalog?:ConditionCatalog;entities?:(TemplateEntity&{category?:string})[]};
const fallbackCatalog={...defaultConditionCatalog,events:{}};
const record=(value:unknown):value is Record<string,unknown>=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const nonblank=(value:unknown):value is string=>typeof value==='string'&&!!value.trim();
const bounded=(value:unknown,limit=100000)=>nonblank(value)&&Array.from(value).length<=limit;
const finite=(value:unknown):value is number=>typeof value==='number'&&Number.isFinite(value);

export function sameJson(left:unknown,right:unknown){
 const ordered=(value:unknown)=>record(value)?Object.fromEntries(Object.keys(value).sort().map(key=>[key,value[key]])):value;
 return JSON.stringify(left,(_,value)=>ordered(value))===JSON.stringify(right,(_,value)=>ordered(value));
}

function additions(previous:string[],current:string[]){
 const remaining=[...previous];
 return current.filter(value=>{
  const index=remaining.indexOf(value);
  if(index===-1)return true;
  remaining.splice(index,1);
  return false;
 });
}

function invalidMembers(current:string[],previous:string[],valid:(value:string)=>boolean,normalize=(value:string)=>value){
 return additions(previous,current).some(value=>!valid(value)||current.filter(member=>normalize(member)===normalize(value)).length>1);
}

function tableType(value:unknown,parameter:TemplateParameter){
 if(parameter.type==='number')return finite(value);
 if(parameter.type==='boolean')return typeof value==='boolean';
 if(parameter.type==='text')return typeof value==='string';
 return record(value)&&bounded(value.id)&&bounded(value.name);
}

function conditionError(condition:TemplateCondition,parameter:TemplateParameter|undefined,entities:Environment['entities']){
 const key=condition.parameter_key;
 if(!parameter)return '模板条件引用了文件中未定义的参数：'+key;
 if(condition.operator==='eq'||condition.operator==='ne'){
  if(!tableType(condition.value,parameter))return '模板条件的参数值类型不匹配：'+key;
  const value=condition.value;
  if(parameter.type==='entity'&&parameter.entity_categories?.length&&record(value)){
   const stored=entities?.find(entity=>entity.id===value.id);
   if(stored?.category&&!parameter.entity_categories.includes(stored.category))
    return '模板条件的实体类别不匹配：'+key;
  }
  return;
 }
 if(parameter.type!=='number')return '模板条件的参数不支持该比较方式：'+key;
 const value=condition.value;
 if(condition.operator==='between')
  return Array.isArray(value)&&value.length===2&&value.every(finite)&&value[0]<=value[1]?undefined:'数字区间必须为有序的两个数字：'+key;
 return ['gt','gte','lt','lte'].includes(condition.operator)&&finite(value)?undefined:'数字比较需要数字值：'+key;
}

export function fileConditionLeaves(node:ConditionNode):Extract<ConditionNode,{kind:'leaf'}>[]{
 return node.kind==='leaf'?[node]:node.children.flatMap(fileConditionLeaves);
}

const invalidLiteral=Symbol('invalid condition literal');
function valueType(value:unknown,catalog:ConditionCatalog):string|typeof invalidLiteral{
 if(finite(value))return Number.isInteger(value)?'int':'number';
 if(typeof value==='string')return 'string';
 if(typeof value==='boolean')return 'bool';
 if(Array.isArray(value)){
  const types=[...new Set(value.map(item=>valueType(item,catalog)))];
  return types.includes(invalidLiteral)?invalidLiteral:'Array<'+(types.join('|')||'?')+'>';
 }
 if(record(value)&&typeof value.类型==='string'){
  const type=Object.hasOwn(catalog.aliases,value.类型)?catalog.aliases[value.类型]:value.类型;
  if(Object.hasOwn(catalog.types,type)&&nonblank(value.名称??value.name)&&
   Object.keys(value).every(key=>key==='类型'||key==='name'||Object.hasOwn(catalog.types[type],key)))return type;
 }
 return invalidLiteral;
}
function literalType(text:string,catalog:ConditionCatalog){
 try{return valueType(JSON.parse(text),catalog);}
 catch{return undefined;} // A tree operand can also be a path.
}

export function changedFileParameters(before:Environment|undefined,after:Environment){
 const prior=before?.event.parameters??[],current=after.event.parameters;
 const previousDsl=before?.catalog?.events[before.event.name]?.parameters;
 const currentDsl=after.catalog?.events[after.event.name]?.parameters;
 const binding=(key:string,rows:TemplateParameter[],dsl:Record<string,string>|undefined)=>{
  const p=rows.find(parameter=>parameter.key===key);
  return [p?.type,[...new Set(p?.entity_categories)].sort(),p&&parameterType(p),dsl?.[key]];
 };
 return new Set([...prior.map(p=>p.key),...current.map(p=>p.key),...Object.keys(previousDsl??{}),...Object.keys(currentDsl??{})]
  .filter(key=>!sameJson(binding(key,prior,previousDsl),binding(key,current,currentDsl))));
}

const primitiveTypes=new Set(['string','int','number','bool']);
const entityCategories=new Set(['heroes','players','equipment','effect-cards','talents','derivatives','player-skills']);
const keywords=new Set(['and','or','not','true','false','in','is','has']);
export function validateFileEventEdit(event:TemplateEvent,previous?:TemplateEvent,catalog=fallbackCatalog){
 if(event.name!==previous?.name&&!bounded(event.name))throw new Error('事件名称不能为空或过长。');
 if(event.category!==previous?.category&&event.category!==undefined&&!bounded(event.category))throw new Error('事件分类不能为空或过长。');
 if(new Set(event.parameters.map(p=>p.id)).size!==event.parameters.length||
  new Set(event.parameters.map(p=>p.key)).size!==event.parameters.length)
  throw new Error('事件参数键或编号重复：'+event.name);
 const prior=new Map(previous?.parameters.map(p=>[p.id,p]));
 for(const p of event.parameters){
  const old=prior.get(p.id),changed=(field:keyof TemplateParameter)=>!old||!sameJson(old[field],p[field]);
  if(!nonblank(p.id)||changed('key')&&(!/^[a-z][a-z0-9_]{0,63}$/.test(p.key)||keywords.has(p.key))||
   changed('name')&&!bounded(p.name))throw new Error('事件参数名称、键或编号无效：'+p.key);
  if(changed('dsl_type')&&p.dsl_type!==undefined){
   const types=p.dsl_type.startsWith('Array<')&&p.dsl_type.endsWith('>')?members(p.dsl_type):p.dsl_type.split('|');
   if(types.some(type=>!primitiveTypes.has(type)&&!Object.hasOwn(catalog.types,type)&&!Object.hasOwn(catalog.aliases,type))||
    types.length>1&&types.some(type=>primitiveTypes.has(type)))throw new Error('未知或不兼容的参数类型：'+p.dsl_type);
  }
  if((changed('type')||changed('entity_categories'))&&p.entity_categories!==undefined&&
   (p.type!=='entity'||!p.entity_categories.length||invalidMembers(p.entity_categories,old?.entity_categories??[],type=>entityCategories.has(type))))
   throw new Error('实体参数类别无效：'+p.key);
  if((changed('type')||changed('min')||changed('max'))&&(p.min!==undefined||p.max!==undefined)&&
   (p.type!=='number'||[p.min,p.max].some(value=>value!==undefined&&!finite(value))||p.min!==undefined&&p.max!==undefined&&p.min>p.max))
   throw new Error('数字建议范围无效：'+p.key);
  if((changed('type')||changed('suggestions'))&&p.suggestions){
   const existing=(changed('type')?[]:old?.suggestions??[]).map(value=>JSON.stringify(value));
   const valid=(value:unknown)=>p.type==='entity'&&nonblank(value)||tableType(value,p);
   if(p.suggestions.some(value=>{
    const index=existing.indexOf(JSON.stringify(value));
    if(index<0)return !valid(value);
    existing.splice(index,1);
    return false;
   }))throw new Error('事件参数建议值类型无效：'+p.key);
  }
 }
}

const root=(path:string)=>path.split('.')[0];

function comparisonAllowed(left:string|typeof invalidLiteral,right:string|typeof invalidLiteral,operator:string,catalog:ConditionCatalog){
 if(left===invalidLiteral||right===invalidLiteral)return false;
 if(['<','<=','>','>=','=='].includes(operator))
  return numeric(left)&&numeric(right)||operator==='=='&&left==='bool'&&right==='bool';
 if(operator==='is'&&[left,right].some(type=>primitiveTypes.has(type)&&type!=='string'))return false;
 if(operator==='has'&&left==='Array<?>')return !right.startsWith('Array<');
 if(operator==='in'&&right==='Array<?>')return !left.startsWith('Array<');
 if(compatibleRight(left,right,operator,catalog.aliases,catalog.unit_types))return true;
 const leftTypes=operator==='has'?members(left):left.split('|');
 const rightTypes=operator==='in'?members(right):right.split('|');
 if(leftTypes.length!==1||rightTypes.length!==1)return false;
 const [first]=leftTypes,[second]=rightTypes;
 return first==='string'&&Object.hasOwn(catalog.types,second)||second==='string'&&Object.hasOwn(catalog.types,first);
}

function expressionDependencyError(expression:string,paths:PathOption[],keys:Set<string>,catalog:ConditionCatalog,authored:boolean){
 const inputs=readLegacyConditionInputs(expression);
 if(inputs.error&&authored)return inputs.error;
 const pathOption=(text:string)=>findPathOption(paths,text);
 const affected=(path:string)=>authored||keys.has(root(path));
 for(const path of inputs.paths){
  if(affected(path)&&!pathOption(path))return '条件引用了不可用的路径：'+path;
 }
 for(const operand of inputs.predicates){
  const affectedPredicate=operand.kind==='path'?affected(operand.text):authored;
  const type=operand.kind==='path'?pathOption(operand.text)?.type:literalType(operand.text,catalog);
  if(affectedPredicate&&type!=='bool')return '条件的操作数需要布尔值：'+operand.text;
 }
 for(const {left,right,operator} of inputs.comparisons){
  const path=[left,right].find(operand=>operand.kind==='path'&&affected(operand.text));
  if(!path&&!authored)continue;
  const leftPath=left.kind==='path'?pathOption(left.text):undefined;
  const rightPath=right.kind==='path'?pathOption(right.text):undefined;
  const leftType=leftPath?.type??literalType(left.text,catalog),rightType=rightPath?.type??literalType(right.text,catalog);
  if(leftPath&&!operatorsFor(leftPath).includes(operator)||
    leftType&&rightType&&!comparisonAllowed(leftType,rightType,operator,catalog))
   return '条件的参数类型或比较方式无效：'+(path??left).text;
 }
}

function treeDependencyError(tree:ConditionNode,paths:PathOption[],keys:Set<string>,catalog:ConditionCatalog,previous?:ConditionNode|null){
 const retained=previous?fileConditionLeaves(previous).map(row=>JSON.stringify(row)):[];
 for(const row of fileConditionLeaves(tree)){
  const path=keys.has(root(row.left))?row.left:keys.has(root(row.right))?row.right:undefined;
  const index=retained.indexOf(JSON.stringify(row));
  if(index>=0)retained.splice(index,1);
  if(!path&&index>=0)continue;
  if(!completeTree(row))return '请填写完整的条件，并为每个子组添加条件。';
  const left=findPathOption(paths,row.left),right=findPathOption(paths,row.right);
  if(path&&!findPathOption(paths,path))return '条件树引用了不可用的路径：'+path;
  if(!left)return '条件树引用了不可用的路径：'+row.left;
  if(!row.operator){
   if(left.type!=='bool')return '条件的操作数需要布尔值：'+row.left;
   continue;
  }
  const other=right?.type??literalType(row.right,catalog);
  if(!other)return '条件树引用了不可用的路径或值：'+row.right;
  if(!operatorsFor(left).includes(row.operator)||!comparisonAllowed(left.type,other,row.operator,catalog)||
    left.type==='int'&&other==='number'&&!right)
   return '条件树的参数类型或比较方式无效：'+(path??row.left);
 }
}

export function fileGroupIssues(group:TemplateGroup,current:Environment,previous?:TemplateGroup,prior?:Environment):FileGroupIssue[]{
 const issues:FileGroupIssue[]=[];
 const add=(field:FileGroupIssue['field'],message:string,itemId?:string)=>issues.push({field,message,itemId});
 const check=(field:FileGroupIssue['field'],validate:()=>void,itemId?:string)=>{
  try{validate();}catch(error){add(field,(error as Error).message,itemId);}
 };
 const changed=(field:keyof TemplateGroup)=>!previous||!sameJson(group[field],previous[field]);
 const {event,entities}=current,catalog=current.catalog??fallbackCatalog,syntax=group.syntax_version;
 const keyed=keyedTemplateSyntax(syntax);
 const eventChanged=changed('event_id'),keyedEventChanged=keyed&&event.name!==prior?.event.name;
 const rulesChanged=eventChanged||keyedEventChanged||changed('syntax_version')||changed('extra_key')||
  changed('expression')||changed('editor_mode')||changed('conditions_error');
 const parameters=changedFileParameters(prior,current);
 if(changed('name')&&!bounded(group.name))add('name','模板组名称不能为空或过长。');
 if(changed('explanation')&&Array.from(group.explanation??'').length>templateExplanationLimit)add('explanation','说明与依据最多可填写 300 字。');
 if(changed('priority')&&!Number.isSafeInteger(group.priority??0))add('priority','优先级必须是整数。');
 for(const key of ['version','mode'] as const){
  if(!changed(key))continue;
  const values=group[key],prior=templateRangeValues(previous?.[key]);
  const normalize=(value:string)=>key==='version'?value.toUpperCase():value;
  if(typeof values==='string'&&(Array.from(values).length>80||values!==values.trim())||
   Array.isArray(values)&&(!values.length||invalidMembers(values,prior,value=>bounded(value,80)&&value===value.trim()&&
    (key==='mode'||['S1','S2'].includes(normalize(value))),normalize)))
   add(key,key==='version'?'适用版本无效或重复。':'适用模式无效或重复。');
 }
 for(const key of ['batch','tags'] as const){
  if(changed(key)&&invalidMembers(group[key]??[],previous?.[key]??[],value=>bounded(value,40)&&value===value.trim()))
   add(key,key==='batch'?'批次须为互不重复的 1 至 40 字文本。':'标签须为互不重复的 1 至 40 字文本。');
 }
 for(const key of ['condition_description','explanation_before','explanation_source','explanation_after'] as const){
  if(changed(key)&&Array.from(group[key]??'').length>100000)add(key,'说明与依据分项过长。');
 }
 for(const key of ['instruction','reviewed_by','reviewed_at','publication_hold','conditions_error'] as const){
  if(changed(key)&&group[key]!==undefined&&!bounded(group[key]))add(key,key==='instruction'?'生成指令不能为空或过长。':'模板组的标记或审核资料无效。');
 }
 if(changed('review_status')&&group.review_status!=null&&!Object.hasOwn(templateReviewLabels,group.review_status))
  add('review_status','模板组审核状态无效。');
 if(changed('last_modified_by')&&group.last_modified_by){
  const {kind,username}=group.last_modified_by;
  if(!(kind==='ai'&&username===undefined||kind==='user'&&bounded(username)))add('last_modified_by','模板组最后修改人无效。');
 }
 if(changed('entity_snapshot')&&group.entity_snapshot&&(!bounded(group.entity_snapshot.season)||
   group.entity_snapshot.version!==undefined&&!bounded(group.entity_snapshot.version)))
  add('entity_snapshot','模板组官方描述快照无效。');
 if(changed('scope')&&group.scope.lineup_name!==undefined&&(!bounded(group.scope.lineup_name)||group.scope.lineup_note_id!==null))
  add('scope','模板的适用阵容名称无效。');

 if(keyed&&(rulesChanged||changed('condition_tree')||changed('conditions'))){
  if(group.editor_mode==='tree'||group.condition_tree||group.conditions.length)add('expression','使用额外信息键的模板须填写文本条件。');
  if(!registeredEvent(event.name)||!group.conditions_error||previous&&(eventChanged||keyedEventChanged||changed('extra_key')))
   check('extra_key',()=>validateExtraKey(event.name,group.extra_key??''));
  if(!group.conditions_error||previous&&(eventChanged||keyedEventChanged)&&!changed('expression')){
   const error=conditionExpressionError(group.expression??'',event,group);
   if(error)add('expression',error);
  }
 }
 if(!keyed){
  const rulesAffected=rulesChanged||parameters.size>0;
  if(group.editor_mode==='tree'){
   const tree=group.condition_tree,treeChanged=changed('condition_tree')||changed('editor_mode');
   if(!tree){
    if(treeChanged)add('condition_tree','条件树缺失。');
   }else if(rulesAffected||treeChanged){
    const priorTree=!eventChanged&&previous?.editor_mode==='tree'&&!changed('syntax_version')?previous.condition_tree:undefined;
    if(treeChanged&&(!priorTree||completeTree(priorTree))&&!completeTree(tree))
     add('condition_tree','请填写完整的条件，并为每个子组添加条件。');
    if((treeChanged||changed('expression'))&&renderRule(tree)!==(group.expression??''))
     add('condition_tree','条件树与正式文本不一致。');
    const error=treeDependencyError(tree,listPaths(event,catalog),parameters,catalog,priorTree);
    if(error)add('condition_tree',error);
   }
  }else if(rulesAffected&&(!group.conditions_error||parameters.size&&previous&&!changed('expression'))){
   const error=expressionDependencyError(group.expression??'',listPaths(event,catalog),parameters,catalog,rulesChanged&&!group.conditions_error);
   if(error)add('expression',error);
  }
 }
 const oldConditions=new Map(previous?.conditions.map(row=>[row.id,row]));
 for(const row of group.conditions){
  if(!eventChanged&&!parameters.has(row.parameter_key)&&sameJson(row,oldConditions.get(row.id)))continue;
  const error=conditionError(row,event.parameters.find(parameter=>parameter.key===row.parameter_key),entities);
  if(error)add('conditions',error,row.id);
 }
 if((changed('utterances')||changed('syntax_version')||changed('instruction')||changed('conditions_error'))&&
  !group.utterances.length&&!(keyed&&(group.conditions_error||bounded(group.instruction))))
  add('utterances','每组至少需要一条话术。');
 const oldLines=new Map(previous?.utterances.map(row=>[row.id,row]));
 for(const row of group.utterances){
  const old=oldLines.get(row.id);
  if((row.fixed!==old?.fixed||row.ignored!==old?.ignored)&&row.fixed&&row.ignored)
   add('utterances','同一条话术只能固定或忽略。',row.id);
  const textChanged=row.text!==old?.text;
  const validateText=eventChanged||keyedEventChanged||changed('syntax_version')||textChanged;
  if(validateText&&!bounded(row.text))add('utterances','话术不能为空或过长。',row.id);
  if(keyed&&validateText){
   check('utterances',()=>validateV04Template(event.name,row.text,syntax),row.id);
  }else if(!keyed&&(validateText||parameters.size)){
   const references=validateText?undefined:parameters;
   const relevant=(path:string)=>!references||references.has(root(path));
   const unknown=placeholderKeys(row.text).filter(key=>relevant(key)&&!event.parameters.some(parameter=>parameter.key===key));
   if(unknown.length)add('utterances','话术引用未知参数：'+unknown.join('、'),row.id);
   else{
    const invalid=invalidDirectPaths(row.text,event,catalog).filter(relevant);
    if(invalid.length)add('utterances','话术引用需要可用的单值路径：'+invalid.join('、'),row.id);
   }
  }
 }
 return issues;
}
