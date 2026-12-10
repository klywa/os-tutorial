import {activeWorkspace,cachedGet} from './readerCache';
import {onSessionReset,requestGeneration,assertRequestGeneration} from './sessionRequest';
import {api} from './model';
import {currentSeason,type Season} from './seasons';
import type {CardDetail,CardSummary} from './types';

export const cardCategories:Record<string,string>={heroes:'英雄',players:'棋手',equipment:'装备',talents:'天赋','effect-cards':'效果牌','player-skills':'棋手技能',derivatives:'衍生物'};

export function mergeCardCatalogs(primary:CardSummary[],fallback:CardSummary[]){
 if(!fallback.length)return primary;
 const nameKey=(card:CardSummary)=>JSON.stringify([card.category,card.name]);
 const ids=new Set(primary.map(card=>card.id)),names=new Set(primary.map(nameKey));
 return [...primary,...fallback.filter(card=>!ids.has(card.id)&&!names.has(nameKey(card)))];
}

const pending=new Map<string,Promise<CardSummary[]>>();
const versions=new Map<string,string>();
const statusRequests=new Map<string,Promise<CardStatus>>();
export type CardStatus={version:string;state:string;last_check?:string;last_success?:string;next_check?:string;error?:string|null};
onSessionReset(()=>{pending.clear();versions.clear();statusRequests.clear();});
const versionKey=(workspace:string,season:Season)=>workspace+'|'+season;
export function cardVersion(workspace=activeWorkspace(),season=currentSeason()){return versions.get(versionKey(workspace,season))||'';}
export function cardSeasonPath(path:string,season?:Season){return season?path+(path.includes('?')?'&':'?')+'season='+season:path;}
export function cardPath(id:string,version=cardVersion(),season?:Season){return cardSeasonPath('cards/'+encodeURIComponent(id)+(version?'?version='+encodeURIComponent(version):''),season);}
export type CardSnapshotVersion={season:Season;card:CardDetail};
export function cardSnapshotPath(season:Season,id?:string,resource?:'versions'){
 return 'cards'+(id?'/'+encodeURIComponent(id):'')+(resource?'/'+resource:'')+'?season='+season+'&snapshot=1';
}
export function checkCardVersion(season?:Season,workspace=activeWorkspace()){
 const epoch=requestGeneration(),scope=versionKey(workspace,season??currentSeason()),key=epoch+'|'+scope;
 const old=statusRequests.get(key);if(old)return old;
 const request=api<CardStatus>(cardSeasonPath('cards/status',season)).then(value=>{assertRequestGeneration(epoch);versions.set(scope,value.version);return value;});
 statusRequests.set(key,request);
 const clear=()=>{if(statusRequests.get(key)===request)statusRequests.delete(key);};void request.then(clear,clear);return request;
}
/** Coalesce card enhancement reads without sharing knowledge across identities/workspaces. */
export function loadCardCatalog(workspace=activeWorkspace(),requestedSeason?:Season){
 const season=requestedSeason??currentSeason();
 const epoch=requestGeneration(),version=cardVersion(workspace,season),key=epoch+'|'+versionKey(workspace,season)+'|'+version;
 let request=pending.get(key);
 if(!request){
  request=cachedGet<CardSummary[]>(cardSeasonPath('cards'+(version?'?version='+encodeURIComponent(version):''),requestedSeason),{workspace}).then(cards=>{
   assertRequestGeneration(epoch);if(cardVersion(workspace,season)!==version)throw new Error('卡牌版本已更新，请重新载入');
   const result=version?cards.map(card=>({...card,catalog_version:version})):cards;
   if(typeof window!=='undefined')window.dispatchEvent(new CustomEvent('cards-catalog',{detail:{cards:result,workspace,epoch,version,season}}));return result;
  });pending.set(key,request);
  const clear=()=>{if(pending.get(key)===request)pending.delete(key);};
  void request.then(clear,clear);
 }
 return request;
}
