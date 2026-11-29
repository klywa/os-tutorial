import type {Note} from './types';

export default function NoteSubtitle({note}:{note:Pick<Note,'type'|'seasons'|'modes'>}){
 const modes=Array.isArray(note.modes)?note.modes.filter(mode=>mode==='万象大赛'||mode==='万象速决'):[];
 return <p className="muted note-seasons">适用赛季：{(note.seasons??['S1']).join('、')}{note.type==='lineup'&&
  <> · {modes.length?[...new Set(modes)].join('、'):'模式待确认'}</>}</p>;
}
