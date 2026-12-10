import {matches,lineupHeroes} from './model';
import {seasons,type Season} from './seasons';
import type {Entity,Note,NoteMode} from './types';
export type NoteSeasonFilter=Season|'all';
export type NoteModeFilter=NoteMode|'';
export const noteModes=['万象大赛','万象速决'] as const satisfies readonly NoteMode[];
type LibraryEntry=Pick<Note,'id'|'type'|'seasons'|'modes'>;
export function filterLibraryNotes<T extends LibraryEntry>(notes:readonly T[],season:NoteSeasonFilter,mode:NoteModeFilter){
 return notes.filter(note=>{
  if(season!=='all'&&!(note.seasons??['S1']).includes(season))return false;
  if(!mode||note.type!=='lineup')return true;
  const tags=Array.isArray(note.modes)?note.modes.filter(tag=>noteModes.includes(tag)):[];
  return !tags.length||tags.includes(mode);
 });
}
export function mergeLibraryRows<T>(scopedRows:readonly (readonly T[])[],key:(row:T)=>string){
 const merged=new Map<string,T>();
 for(const rows of scopedRows)for(const row of rows){const id=key(row);if(!merged.has(id))merged.set(id,row);}
 return [...merged.values()];
}
export function librarySeasons(scope:NoteSeasonFilter,current:Season){
 return scope==='all'?[current,...seasons.filter(season=>season!==current)]:[scope];
}
export type DirectoryFilters={query:string;player:string;hero:string;type:string};
export function normalizeDirectoryType(type:string){return type==='lineup'||type==='player'?'tactics':type;}
export function filterNotes(notes:Note[],filter:DirectoryFilters,entities:Entity[]){
 return notes.filter(n=>(!filter.type||(filter.type==='tactics'?(n.type==='lineup'||n.type==='player'):n.type===filter.type))&&matches(n,filter.query,entities)
  &&(!filter.player||(n.player_id?n.player_id===filter.player:n.meta?.players.includes(filter.player)||n.entities.includes(filter.player)))
  &&(!filter.hero||lineupHeroes(n).includes(filter.hero)));
}
export function noteCounts(notes:Note[],filter:DirectoryFilters,entities:Entity[]){
 const all=filterNotes(notes,{...filter,type:''},entities);
 return {'':all.length,tactics:all.filter(n=>n.type==='lineup'||n.type==='player').length,other:all.filter(n=>n.type==='other').length};
}
export function restoreNoteSelection(notes:Note[],selected:string,player?:string){
 if(notes.some(n=>n.id===selected))return selected;
 const migrated=notes.filter(n=>n.migration?.note_id===selected);
 if(migrated.length)return (migrated.find(n=>n.player_id===player)??migrated[0]).id;
 const linked=notes.filter(n=>n.lineup_links?.some(link=>link.lineup===selected)||n.lineup_ids?.includes(selected));
 const primary=linked.filter(n=>n.lineup_links?.some(link=>link.lineup===selected&&link.role==='primary'));
 return (primary.length===1?primary[0]:linked.length===1?linked[0]:notes.find(n=>n.type==='lineup')??notes[0])?.id??'';
}
