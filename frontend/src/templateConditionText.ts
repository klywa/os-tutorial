import {fileTemplateScopeId} from './templateFile';
import {keyedTemplateSyntax,namedConditionValues,readV04Condition,type ConditionNodeV04} from './templateV04';
import {conditionExpressionError} from './conditionDiagnostics';
import {effectiveExpression,type TemplateEvent,type TemplateGroup} from './templates';

export {conditionExpressionError} from './conditionDiagnostics';

export function templateLineupScope(scope:TemplateGroup['scope'],name:(id:string)=>string|null){
 const id=scope.lineup_note_id;
 const title=id&&name(id);
 return scope.lineup_name??(title===id?null:title);
}

function topLevelTokens(text:string){
 const tokens=[];
 let depth=0;
 for(const token of text.matchAll(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[\p{L}\p{N}_]+|[()[\]]/gu)){
  const value=token[0];
  if(value===')'||value===']')depth--;
  if(depth===0)tokens.push(token);
  if(value==='('||value==='[')depth++;
 }
 return tokens;
}

function unwrap(text:string){
 if(!text.startsWith('(')||!text.endsWith(')'))return text;
 const tokens=topLevelTokens(text);
 return tokens.length===2&&tokens[1].index===text.length-1?text.slice(1,-1).trim():text;
}

export function parseFileConditionText(text:string,syntaxVersion?:string,extractLineup=true){
 const source=text.trim();
 const scope:{player:string|null;lineup:string|null}={player:null,lineup:null};
 const tokens=topLevelTokens(source).filter(token=>source[token.index-1]!=='.'&&source[token.index+token[0].length]!=='.');
 if(tokens.some(token=>token[0]==='or'))return {...scope,expression:source};

 const clauses=[];
 let start=0;
 for(const token of tokens){
  if(token[0]!=='and')continue;
  clauses.push(source.slice(start,token.index).trim());
  start=token.index+token[0].length;
 }
 clauses.push(source.slice(start).trim());
 if(clauses.length>1&&clauses.some(clause=>!clause))return {...scope,expression:source};

 const matcher=keyedTemplateSyntax(syntaxVersion)
  ? /^我方\s*\.\s*(棋手名称|阵容名称)\s*==\s*("(?:\\.|[^"\\])*")$/u
  : /^玩家\s*\.\s*(使用棋手|使用阵容)\s+is\s+("(?:\\.|[^"\\])*")$/u;
 const remaining=clauses.filter(clause=>{
  const match=matcher.exec(clause);
  if(!match)return true;
  const key=match[1].includes('棋手')?'player':'lineup';
  if(key==='lineup'&&!extractLineup)return true;
  if(scope[key]!==null)return true;
  try{
   const name:string=JSON.parse(match[2]);
   if(!name.trim())return true;
   scope[key]=name;
   return false;
  }catch{return true;}
 });
 return {...scope,expression:remaining.length===1?unwrap(remaining[0]):remaining.join(' and ')};
}

export const missingEditorLineup='原阵容笔记已缺失，请补齐阵容条件后发布';

export function explicitLineupNames(group:TemplateGroup):string[]{
 if(group.scope.lineup_name?.trim())return [group.scope.lineup_name];
 const combine=(branches:string[][],disjunction:boolean)=>disjunction&&branches.some(names=>!names.length)?[]:branches.flat();
 const expression=group.expression??'';
 if(!keyedTemplateSyntax(group.syntax_version)){
  const legacy=(source:string):string[]=>{
   source=source.trim();
   for(let inner=unwrap(source);inner!==source;inner=unwrap(source))source=inner;
   for(const operator of ['or','and']){
    const tokens=topLevelTokens(source).filter(token=>token[0]===operator&&source[token.index-1]!=='.'&&source[token.index+operator.length]!=='.');
    if(!tokens.length)continue;
    const parts=tokens.map((token,index)=>source.slice(index?tokens[index-1].index+operator.length:0,token.index));
    parts.push(source.slice(tokens[tokens.length-1].index+operator.length));
    return combine(parts.map(legacy),operator==='or');
   }
   const name=parseFileConditionText(source).lineup;
   return name?[name]:[];
  };
  return legacy(expression);
 }
 const node=readV04Condition(expression);
 const namesFor=(rule:ConditionNodeV04):string[]=>{
  if(rule.kind==='binary'&&(rule.op==='and'||rule.op==='or'))return combine([namesFor(rule.left),namesFor(rule.right)],rule.op==='or');
  const binding=namedConditionValues(rule);
  return binding?.path.join('.')==='我方.阵容名称'&&binding.values.every(name=>Boolean(name.trim()))?binding.values:[];
 };
 return node?namesFor(node):[];
}


type ConditionScopeOptions={
 fileMode?:boolean;players?:{id:string;name:string}[];lineups?:{id:string;title:string;player_id?:string}[];
};

export function resolveConditionEdit(value:string,group:TemplateGroup,name:(id:string)=>string,options:ConditionScopeOptions){
 const version=group.syntax_version,player=group.scope.player_id;
 const playerName=player&&name(player),currentLineup=templateLineupScope(group.scope,name);
 const original=effectiveExpression(playerName,currentLineup,group.expression??'',version);
 if(value.trim()===original.trim())return {scope:group.scope,expression:group.expression??''};
 const parsed=parseFileConditionText(value,version,false);
 const playerId=parsed.player===playerName?player:parsed.player===null?null:options.fileMode?fileTemplateScopeId('player',parsed.player):
  options.players?.find(row=>row.name===parsed.player)?.id??null;
 return {scope:{player_id:playerId,lineup_note_id:null},expression:playerId?parsed.expression:value.trim()};
}

export function resolveConditionDraft(value:string,group:TemplateGroup,event:TemplateEvent|undefined,name:(id:string)=>string,options:ConditionScopeOptions){
 const conditions_error=(group.conditions_error&&value===(group.expression??'')?group.conditions_error:undefined)
  ??conditionExpressionError(value,event,group);
 return conditions_error?{scope:group.scope,expression:value,conditions_error}:
  {...resolveConditionEdit(value,group,name,options),conditions_error:undefined};
}
