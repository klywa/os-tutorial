import type {Season} from './seasons';

export type NoteTitleCandidate={id:string;type:string;title:string;player_id?:string|null;seasons?:readonly Season[]};

export function noteTitleConflict(rows:readonly NoteTitleCandidate[],note:NoteTitleCandidate,title:string,seasons:readonly Season[]){
 const name=title.trim();
 return rows.some(row=>row.id!==note.id&&row.type===note.type&&
  (row.title===name||(note.type==='player'&&!!note.player_id&&row.player_id===note.player_id))&&
  (Array.isArray(row.seasons)?row.seasons:['S1' as const]).some(season=>seasons.includes(season)));
}
