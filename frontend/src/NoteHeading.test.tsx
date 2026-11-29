import {it,expect} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import NoteHeading from './NoteHeading';
import type {Note,ReadingDocument} from './types';
it('keeps title, selected player, dependencies and all actions in one compact header',()=>{
 const note={title:'很长的河洛花木兰标题',type:'lineup',meta:{players:['player:1'],core_heroes:['card:1'],required_factions:['faction:heluo']}} as Note;
 const reading={player:'player:1',player_options:[{id:'player:1',name:'明先生'}]} as ReadingDocument;
 const html=renderToStaticMarkup(<NoteHeading note={note} reading={reading} name={x=>({'card:1':'花木兰','faction:heluo':'河洛'}[x]??x)} dirty={false} editing={false} onAssociate={()=>{}} onEdit={()=>{}} onPlayer={()=>{}} onExport={()=>{}}/>);
 expect(html).toContain('很长的河洛花木兰标题');expect(html).toContain('当前打法棋手');expect(html).toContain('必须阵营：');expect(html).toContain('河洛');
 expect(html).not.toContain('关联阵容');
 for(const label of ['编辑笔记','导出当前棋手'])expect(html.match(new RegExp(label,'g'))).toHaveLength(1);
});

it('places the season ZIP export in the note actions when enabled',()=>{
 const note={id:'test',title:'笔记',type:'other'} as Note;
 const props={note,name:(id:string)=>id,dirty:false,editing:false,onEdit:()=>{},onPlayer:()=>{},onExport:()=>{}};
 const exportLabel='导出当前赛季笔记 ZIP';
 expect(renderToStaticMarkup(<NoteHeading {...props} zipSeason="S2"/>)).toMatch(
  new RegExp('class="note-actions"[\\s\\S]*'+exportLabel),
 );
 expect(renderToStaticMarkup(<NoteHeading {...props}/>)).not.toContain(exportLabel);
});

it('shows confirmed modes under the title and leaves missing classifications pending',()=>{
 const note={id:'test',title:'笔记',type:'lineup',seasons:['S1','S2']} as Note;
 const props={name:(id:string)=>id,dirty:false,editing:false,onEdit:()=>{},onPlayer:()=>{},onExport:()=>{}};
 expect(renderToStaticMarkup(<NoteHeading {...props} note={{...note,modes:['万象大赛','万象速决']}}/>)).toMatch(/<\/h1>.*S1、S2.*万象大赛、万象速决/);
 expect(renderToStaticMarkup(<NoteHeading {...props} note={note}/>)).toMatch(/<\/h1>.*S1、S2.*模式待确认/);
});
