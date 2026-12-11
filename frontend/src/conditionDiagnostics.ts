import {currentTemplateSyntax,keyedTemplateSyntax,validateExtraKey,validateKeyedConditionExpression,validateV04Template} from './templateV04';
import {upgradeKeyedGroup,type TemplateEvent,type TemplateGroup} from './templates';

const identifier=/^[\p{L}_][\p{L}\p{N}_]*$/u;
const operators=new Map([['or',1],['and',2],['is',4],['has',4],['in',4],['<',4],['<=',4],['==',4],['>=',4],['>',4]]);
const reserved=new Set(['and','or','not','is','has','in']);

type LegacyOperand={kind:'path'|'literal';text:string};
type LegacyComparison={left:LegacyOperand;operator:string;right:LegacyOperand};
type LegacyInputs={paths:Set<string>;comparisons:LegacyComparison[];predicates:Set<string>};

function validateLegacySyntax(source:string,inputs?:LegacyInputs){
 if(!source.trim())return;
 if(source.length>100000)throw new Error('表达式过长');
 const lexer=/-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|"(?:[^"\\]|\\.)*"|[\p{L}_][\p{L}\p{N}_]*|<=|>=|==|[^\s]/gu;
 const tokens=[...source.matchAll(lexer)];
 let index=0;
 const peek=()=>tokens[index]?.[0]??'';
 function take(value:string){
  if(peek()!==value)return false;
  index++;
  return true;
 }
 function expect(value:string){
  if(!take(value))throw new Error('缺少 '+value);
 }
 function field(message:string){
  if(!identifier.test(peek())||reserved.has(peek()))throw new Error(message);
  return tokens[index++][0];
 }
 function literal(){
  const first=tokens[index++];
  if(first[0]==='['||first[0]==='{'){
   const ends=[first[0]==='['?']':'}'];
   while(ends.length&&index<tokens.length){
    const token=tokens[index++][0];
    if(token==='['||token==='{')ends.push(token==='['?']':'}');
    else if(token===ends.at(-1))ends.pop();
   }
   if(ends.length)throw new Error('缺少 '+ends.at(-1));
  }
  const last=tokens[index-1];
  const text=source.slice(first.index,last.index+last[0].length);
  try{JSON.parse(text);}
  catch{throw new Error('JSON 字面量无效');}
  return text;
 }
 function atom(depth:number):LegacyOperand{
  if(take('(')){const operand=expression(1,depth+1);expect(')');return operand;}
  if(/^["[{\d-]/u.test(peek())||['true','false'].includes(peek()))return {kind:'literal',text:literal()};
  let path=field('缺少有效的操作数');
  while(take('.')){
   const name=field('点号后缺少属性名称');
   path+='.'+name;
   if((name==='计数'||name==='求和')&&take('(')){
    path+='(';
    if(name==='计数'&&take(')')){path+=')';continue;}
    path+=field('缺少统计字段');
    if(name==='计数'){
     expect(',');
     if(!/^["[]/u.test(peek()))throw new Error('计数筛选值需要字符串或列表');
     path+=', '+literal();
    }
    expect(')');
    path+=')';
   }
  }
  inputs?.paths.add(path);
  return {kind:'path',text:path};
 }
 const boolean:LegacyOperand={kind:'literal',text:'true'};
 function predicate(operand:LegacyOperand){
  if(operand.kind==='path')inputs?.predicates.add(operand.text);
 }
 function expression(min:number,depth:number):LegacyOperand{
  if(depth>64)throw new Error('表达式嵌套过深');
  let left:LegacyOperand;
  if(min<=3&&take('not')){predicate(expression(3,depth+1));left=boolean;}
  else left=atom(depth);
  let rank=operators.get(peek())??0;
  while(rank>=min){
   const operator=tokens[index++][0];
   const right=expression(rank+1,depth+1);
   if(rank===4)inputs?.comparisons.push({left,operator,right});
   else{predicate(left);predicate(right);}
   left=boolean;
   const next=operators.get(peek())??0;
   if(rank===4&&next===4)throw new Error('比较运算不能连写');
   rank=next;
  }
  return left;
 }
 predicate(expression(1,0));
 if(peek())throw new Error('表达式有多余标记：'+peek());
}

export function readLegacyConditionInputs(source:string):LegacyInputs&{error?:string}{
 const inputs:LegacyInputs={paths:new Set(),comparisons:[],predicates:new Set()};
 try{validateLegacySyntax(source,inputs);}
 catch(error){return {...inputs,error:(error as Error).message};}
 return inputs;
}

export function conditionExpressionError(expression:string,event?:TemplateEvent,group?:Pick<TemplateGroup,'syntax_version'|'extra_key'>,authoring=false):string|undefined{
 try{
  if(keyedTemplateSyntax(group?.syntax_version)){
   if(event)validateKeyedConditionExpression(event.name,group.extra_key??'',expression,group.syntax_version,authoring);
  }else validateLegacySyntax(expression);
 }catch(error){return (error as Error).message;}
}

export function prepareConditionDraftGroup(group:TemplateGroup,event:TemplateEvent,previous?:TemplateGroup):TemplateGroup{
 const raw=group.expression??'';
 const unchanged=previous&&raw===(previous.expression??'')&&group.event_id===previous.event_id&&
  group.editor_mode===previous.editor_mode&&group.syntax_version===previous.syntax_version&&group.extra_key===previous.extra_key;
 const keyed=keyedTemplateSyntax(group.syntax_version);
 if(keyed){
  const sameSyntax=group.event_id===previous?.event_id&&group.syntax_version===previous.syntax_version;
  const prior=new Map(previous?.utterances.map(row=>[row.id,row.text]));
  for(const row of group.utterances){
   if(!sameSyntax||prior.get(row.id)!==row.text)validateV04Template(event.name,row.text,group.syntax_version,true);
  }
 }
 if(unchanged)return {...group,conditions_error:previous.conditions_error};
 if(keyed)validateExtraKey(event.name,group.extra_key??'');
 const conditionError=group.editor_mode==='tree'?undefined:conditionExpressionError(raw,event,group,true);
 if(!conditionError){
  const value={...group,conditions_error:undefined};
  if(previous&&group.syntax_version===currentTemplateSyntax)return value;
  if(previous&&keyed&&previous.syntax_version===group.syntax_version&&previous.event_id===group.event_id){
   const old=new Map(previous.utterances.map(row=>[row.id,row.text]));
   try{
    for(const row of group.utterances){
     if(old.get(row.id)!==row.text)continue;
     if(!row.text.trim()||Array.from(row.text).length>100000)return value;
     validateV04Template(event.name,row.text,currentTemplateSyntax);
    }
   }catch{return value;} // The stored syntax can keep an old line that cannot migrate.
  }
  return upgradeKeyedGroup(value,event.name);
 }
 return {...group,expression:raw,conditions_error:conditionError};
}
