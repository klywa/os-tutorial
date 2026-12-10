import {expect,it} from 'vitest';
import {noteTitleConflict} from './noteTitleConflict';

it('blocks the same name only for another note of the same type in an overlapping season',()=>{
 const subject={id:'first',title:'原名称',type:'lineup'} as const;
 const other={id:'second',title:'新名称',type:'lineup'} as const;
 expect(noteTitleConflict([subject,other],subject,' 新名称 ',['S1'])).toBe(true);
 expect(noteTitleConflict([subject,other],subject,'新名称',['S2'])).toBe(false);
 expect(noteTitleConflict([subject,{...other,type:'other'}],subject,'新名称',['S1'])).toBe(false);
 expect(noteTitleConflict([subject],subject,'原名称',['S1'])).toBe(false);
});

it('preserves the same-season player identity rule even when titles differ',()=>{
 const subject={id:'first',title:'原名称',type:'player',player_id:'player:31'} as const;
 const other={...subject,id:'second',title:'另一个名称'};
 expect(noteTitleConflict([other],subject,'新名称',['S1'])).toBe(true);
 expect(noteTitleConflict([other],subject,'新名称',['S2'])).toBe(false);
});
