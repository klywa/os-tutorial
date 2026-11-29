import {renderNode} from './jsonDocument';
import type {KnowledgeDocument,KnowledgeNode,Meta,Note,OverviewOperations,ReadingDocument} from './types';
import {seasons,type Season} from './seasons';

type Heading=Extract<KnowledgeNode,{type:'heading'}>;
const markdown=(node:KnowledgeNode)=>renderNode(node).replace(/[\r\n]+$/,'');

export function fileNoteCardSeason(note:Pick<Note,'seasons'>|undefined,current:Season):Season{
 const applicable=note?.seasons??['S1'];
 return applicable.includes(current)?current:seasons.find(season=>applicable.includes(season))??current;
}

export function fileLineupMeta(body:KnowledgeDocument):Meta{
 const nodes=new Map([...body.nodes,...(body.supporting_nodes??[])].map(node=>[node.id,node]));
 function resolve(value:unknown):unknown{
  if(Array.isArray(value))return value.map(resolve);
  if(!value||typeof value!=='object')return value;
  if('$text' in value&&typeof value.$text==='string'&&Object.keys(value).every(key=>key==='$text'||key==='$format')){
   const node=nodes.get(value.$text);
   if(!node)return '';
   return '$format' in value&&value.$format==='markdown'?markdown(node):node.type==='entry'?node.value:node.title;
  }
  return Object.fromEntries(Object.entries(value).map(([key,child])=>[key,resolve(child)]));
 }
 const meta=resolve(body.semantics??{}) as Partial<Meta>|null;
 return {...meta,players:meta?.players??[],core_heroes:meta?.core_heroes??[],required_factions:meta?.required_factions??[],
  compositions:{early:meta?.compositions?.early??[],middle:meta?.compositions?.middle??[],late:meta?.compositions?.late??[]},
  ban_conditions:meta?.ban_conditions??[],matchups:meta?.matchups??[]};
}

const phases=[['前期','early'],['中期','middle'],['后期','late']] as const;
function operationStage(title:string):keyof OverviewOperations|undefined{
 if(title==='后期提升思路')return 'improvement';
 return phases.find(([label])=>title===label||title.startsWith(label+'英雄组成与运营')||title.startsWith(label+'运营'))?.[1];
}

export function fileNoteReading(note:Note,annotations?:unknown){
 const opening:KnowledgeNode[]=[],sections:ReadingDocument['sections']=[];
 const operations:OverviewOperations|undefined=note.type==='lineup'?{early:[],middle:[],late:[],improvement:[]}:undefined;
 const headings:Heading[]=[];
 const refsByNode=new Map<string,string[]>();
 const nodes=note.document?.nodes??[];
 const entries=operations?nodes.filter(node=>node.type==='entry'):[];
 if(operations&&Array.isArray(annotations))for(const claim of annotations){
  if(typeof claim?.id!=='string')continue;
  const ref=claim.display_ref??claim.text_ref;
  let entry=entries.find(node=>node.id===ref);
  if(!entry&&!Object.hasOwn(claim,'display_ref')){
   const textNode=note.document?.supporting_nodes?.find(node=>node.id===claim.text_ref);
   const text=textNode&&(claim.text_format==='markdown'?markdown(textNode):textNode.type==='entry'?textNode.value:textNode.title).trim();
   const matches=text?entries.filter(node=>renderNode(node).includes(text)):[];
   if(matches.length===1)entry=matches[0];
  }
  if(entry)refsByNode.set(entry.id,[...(refsByNode.get(entry.id)??[]),claim.id]);
 }
 let current=opening;
 for(const node of nodes){
  if(node.type==='heading'){
   if(node.level===2){current=[];sections.push({id:node.id,title:node.title,markdown:'',nodes:current});}
   if(node.level!==1)current.push(node);
   while(headings.length&&headings.at(-1)!.level>=node.level)headings.pop();
   headings.push(node);
   continue;
  }
  current.push(node);
  if(!operations)continue;
  let target:keyof OverviewOperations|undefined;
  for(const heading of headings)target=operationStage(heading.title)??target;
  const text=markdown(node);
  if(!target||!text.trim())continue;
  const refs=refsByNode.get(node.id)??[];
  const routes=note.meta?.operation_routes?.filter(route=>Object.values(route.phases??{}).flat().some(ref=>refs.includes(ref)))??[];
  operations[target].push({node_id:node.id,markdown:text,claim_refs:refs,route_ids:routes.map(route=>route.id),route_names:routes.map(route=>route.name)});
 }
 return {opening,sections,operations};
}
