import {fixedArguments,type TemplateEvent,type TemplateGroup} from './templates';
import {keyedTemplateSyntax,lineupName,namedConditionValues,readV04Condition,type ConditionNodeV04} from './templateV04';
import {parseFileConditionText} from './templateConditionText';

export type StatsRow={name:string;heroes:string[];aliases?:string[];savedName?:string};
export function fileStatsRows(rows:StatsRow[],lineups:string[],initial:(name:string)=>string[]):StatsRow[]{
 const saved=new Map(rows.map(row=>[row.name,row]));
 return lineups.map(name=>{
  const row=saved.get(name)??rows.find(r=>r.aliases?.includes(name)||lineupName(r.name)===name);
  return row?{name,heroes:row.heroes,savedName:row.name}:{name,heroes:initial(name)};
 });
}
type Category='heroes'|'talents'|'levels';
type Bucket=Record<Category,Map<string,Set<string>>>&{other:Set<string>};
type Stats=Map<string,Bucket>;
type Branch={names?:string[];targets?:string[];restricted?:boolean};
const intersect=(a?:string[],b?:string[])=>a&&b?a.filter(x=>b.includes(x)):a??b;
const lineupPaths=['我方.阵容名称','我方.阵容'];

function mentionsLineup(node:ConditionNodeV04):boolean{
 switch(node.kind){
  case 'path':return lineupPaths.includes(node.parts.join('.'));
  case 'binary':return mentionsLineup(node.left)||mentionsLineup(node.right);
  case 'negation':return mentionsLineup(node.child);
  case 'call':return node.args.some(mentionsLineup);
  case 'index':return mentionsLineup(node.key);
  default:return false;
 }
}

// Keep a selected card paired with the lineup in its own OR branch.
function branches(node:ConditionNodeV04):Branch[]{
 if(node.kind==='binary'&&(node.op==='and'||node.op==='or')){
  const a=branches(node.left),b=branches(node.right);
  if(node.op==='or')return a.length+b.length<=128?[...a,...b]:[];
  if(a.length*b.length>128)return [];
  return a.flatMap(x=>b.map(y=>({
   names:intersect(x.names,y.names),targets:intersect(x.targets,y.targets),restricted:x.restricted||y.restricted
  })));
 }
 const fact=namedConditionValues(node);
 if(fact){
  const path=fact.path.join('.');
  if(lineupPaths.includes(path))return [{names:fact.values.map(lineupName)}];
  if(path==='动作.选中.名称'||path==='动作.目标等级')return [{targets:fact.values}];
 }
 if(node.kind==='binary'&&node.op==='=='&&node.left.kind==='path'&&node.left.parts.join('.')==='动作.目标等级'&&
    node.right.kind==='literal'&&node.right.value)return [{targets:[node.right.value]}];
 return [{restricted:mentionsLineup(node)}];
}

function scopes(group:TemplateGroup,resolve:(id:string)=>string){
 const source=group.expression?.trim();
 const keyed=keyedTemplateSyntax(group.syntax_version);
 const legacy=!keyed&&source&&!/我方\s*\.\s*阵容/u.test(source)?parseFileConditionText(source):undefined;
 const bound=group.scope.lineup_name||(group.scope.lineup_note_id&&resolve(group.scope.lineup_note_id));
 const tree=readV04Condition(source);
 const clauses:Branch[]=legacy?[{names:legacy.lineup?[lineupName(legacy.lineup)]:undefined,
  restricted:/玩家\s*\.\s*使用阵容/u.test(legacy.expression)}]:tree?branches(tree):
  source&&/我方\s*\.\s*阵容/u.test(source)?[]:[{}];
 const explicit=clauses.some(c=>c.names||c.restricted);
 return clauses.flatMap(c=>{
  const names=intersect(bound?[lineupName(bound)]:undefined,c.names);
  return (names??(explicit?[]:[''])).map(name=>({name,targets:c.targets}));
 });
}

export function buildStats(groups:TemplateGroup[],events:TemplateEvent[],resolve=(id:string)=>id):Stats{
 const stats:Stats=new Map(),byId=new Map(events.map(e=>[e.id,e]));
 for(const group of groups){
  if(group.review_status!=='initial_reviewed'&&group.review_status!=='final_reviewed')continue;
  const event=byId.get(group.event_id);
  if(!event)continue;
  const action=event.name.replace(/^解释为何/u,'');
  const kind=/^(购买英雄|选择英雄|拍卖英雄|竞拍目标英雄)(（.*）)?$/u.test(action)?'heroes':
   action==='选择天赋'?'talents':['棋手升级','升级棋手'].includes(action)?'levels':'other';
  const key=keyedTemplateSyntax(group.syntax_version)?group.extra_key:
   fixedArguments(group,event).get(action.startsWith('选择')?'arg2':'arg1');
  for(const {name,targets} of scopes(group,resolve)){
   if(!name&&kind!=='heroes')continue;
   let bucket=stats.get(name);
   if(!bucket){
    bucket={heroes:new Map(),talents:new Map(),levels:new Map(),other:new Set()};
    stats.set(name,bucket);
   }
   if(kind==='other'){bucket.other.add(group.id);continue;}
   for(const value of intersect(key&&key!=='*'?[key]:undefined,targets)??[]){
    if(kind==='levels'&&!/^[2-6]$/u.test(value))continue;
    const item=kind==='levels'?value+'级':value;
    const ids=bucket[kind].get(item)??new Set<string>();
    ids.add(group.id);
    bucket[kind].set(item,ids);
   }
  }
 }
 return stats;
}

export function coverageDetails(stats:Stats,name:string,heroes:string[],aliases:string[]=[]){
 const buckets=[name,...aliases].map(n=>stats.get(lineupName(n)));
 const unique=(key:keyof Bucket)=>new Set(buckets.flatMap(b=>b?[...b[key].keys()]:[]));
 const specific=unique('heroes'),common=stats.get('')?.heroes;
 const covered=heroes.length?heroes.filter(h=>specific.has(h)||common?.has(h)):[...specific];
 const items={heroes:covered,talents:[...unique('talents')],levels:[...unique('levels')].sort()};
 function groupsFor(category:Category,item?:string){
  const ids=new Set<string>();
  for(const target of items[category]){
   if(item!==undefined&&item!==target)continue;
   for(const bucket of buckets)bucket?.[category].get(target)?.forEach(id=>ids.add(id));
   if(category==='heroes'&&heroes.length)common?.get(target)?.forEach(id=>ids.add(id));
  }
  return [...ids];
 }
 return {
  ...items,groupsFor,other:unique('other').size,
  lineupGroups:()=>[...new Set([...groupsFor('heroes'),...groupsFor('talents'),...groupsFor('levels'),...unique('other')])]
 };
}

export function coverage(stats:Stats,name:string,heroes:string[],aliases:string[]=[]){
 const d=coverageDetails(stats,name,heroes,aliases);
 return {heroes:d.heroes.length,talents:d.talents.length,levels:d.levels.length,other:d.other};
}
