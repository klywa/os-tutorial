import {useMemo} from 'react';
import {defaultConditionCatalog,listPaths,type ConditionCatalog} from './templateRules';
import {type TemplateEvent} from './templates';
import {v04Paths} from './templateV04';

export {invalidDirectPaths} from './templateRules';
const commonPaths=['玩家.主C','对局.当前对手.主C'];

export function TemplateUtteranceSlots({event,catalog=defaultConditionCatalog,disabled,onInsert,v04=false}:{
 event?:TemplateEvent;catalog?:ConditionCatalog;disabled?:boolean;onInsert:(path:string)=>void;v04?:boolean;
}){
 const paths=useMemo(()=>v04?(event?v04Paths(event.name):[]):listPaths(event,catalog).filter(({path,type})=>
  path.includes('.')&&type.split('|').every(kind=>{
   const fields=catalog.types[catalog.aliases[kind]??kind];
   return fields?.名称==='string'||kind==='阵容'&&!!fields?.阵容名;
  })).map(({path})=>path),[event,catalog,v04]);
 const common=(v04?['我方.主C.名称','对手.主C.名称']:commonPaths).filter(path=>paths.includes(path));
 const other=paths.filter(path=>!common.includes(path));
 return <>
  {common.map(path=><button key={path} type="button" disabled={disabled} onClick={()=>onInsert(path)}>{path}</button>)}
  {!!other.length&&<select aria-label="插入其他实体槽位" value="" disabled={disabled}
   onChange={event=>{if(event.target.value)onInsert(event.target.value);}}>
   <option value="">其他实体槽位…</option>
   {other.map(path=><option key={path} value={path}>{path}</option>)}
  </select>}
 </>;
}
