import {describe,expect,it} from 'vitest';
import {filterLibraryNotes,mergeLibraryRows} from './directoryModel';
import type {Note} from './types';

type Entry=Pick<Note,'id'|'type'|'seasons'|'modes'>;
const league:Entry={id:'league',type:'lineup',seasons:['S1'],modes:['万象大赛']};
const fast:Entry={id:'fast',type:'lineup',seasons:['S2'],modes:['万象速决']};
const both:Entry={id:'both',type:'lineup',seasons:['S1','S2'],modes:['万象大赛','万象速决']};
const unconfirmed:Entry={id:'unknown',type:'lineup',seasons:['S2']};
const legacy:Entry={id:'legacy',type:'lineup'};
const player:Entry={id:'player',type:'player',seasons:['S2']};
const general:Entry={id:'general',type:'other',seasons:['S1','S2']};
const rows=[league,fast,both,unconfirmed,legacy,player,general];

describe('knowledge library scope',()=>{
 it('intersects independent season and mode filters and retains unconfirmed and non-lineup notes',()=>{
  expect(filterLibraryNotes(rows,'S2','万象大赛')).toEqual([both,unconfirmed,player,general]);
  expect(filterLibraryNotes(rows,'all','万象大赛')).toEqual([league,both,unconfirmed,legacy,player,general]);
  expect(filterLibraryNotes(rows,'S1','')).toEqual([league,both,legacy,general]);
  expect(filterLibraryNotes(rows,'all','')).toEqual(rows);
 });
 it('unites scoped results once per stable ID while retaining the preferred season projection',()=>{
  expect(mergeLibraryRows([[fast,both],[league,{...both,modes:[]}]],row=>row.id)).toEqual([fast,both,league]);
  expect(mergeLibraryRows([['a','b'],['b','c']],id=>id)).toEqual(['a','b','c']);
 });
});
