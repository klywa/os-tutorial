import {expect,it} from 'vitest';
import {addOpenedNote,rememberOpenedNote,renameOpenedNote,type OpenedNote} from './fileNoteHistory';

it('keeps older notes and distinct files with the same name',async()=>{
 const history:OpenedNote[]=Array.from({length:20},(_,i)=>({id:String(i),name:'同名.json',title:'笔记'+i,noteId:String(i),directory:{kind:'workspace'}}));
 const opened:OpenedNote={id:'new',name:'同名.json',title:'新笔记',noteId:'new'};
 const next=await addOpenedNote(history,opened);
 expect(next).toHaveLength(21);
 expect(next[0]).toMatchObject(opened);
 const repeated=await addOpenedNote(next,{...history[0],id:'another',title:'更新标题'});
 expect(repeated[0]).toMatchObject({id:'0',title:'更新标题'});
 expect(repeated).toHaveLength(21);
});

it('updates the existing history row after a physical rename',async()=>{
 const key='renamed-note-history';
 const old:OpenedNote={id:'one',noteId:'note',name:'旧名称.json',title:'旧名称',directory:{kind:'workspace'}};
 await rememberOpenedNote(key,old);
 const updated=await renameOpenedNote(key,old.name,{...old,id:'new',name:'新名称.json',title:'新名称'});
 expect(updated.history).toEqual([{...old,name:'新名称.json',title:'新名称'}]);
});
