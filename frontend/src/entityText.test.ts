import {describe,it,expect} from 'vitest';
import {splitEntities,resolveCandidates} from './entityText';
import type {CardSummary} from './types';
const cards=[{id:'a',name:'瑶',aliases:['瑶妹']},{id:'b',name:'李信',aliases:[]},{id:'c',name:'李信',aliases:[],awakened:true},{id:'d',name:'李信之剑',aliases:[]} ] as unknown as CardSummary[];
describe('strict entity text',()=>{
 it('matches full official names and protects nicknames',()=>{
  expect(splitEntities('瑶妹与瑶的装备、李信之剑',cards).filter(t=>t.ids).map(t=>t.text)).toEqual(['瑶','李信之剑']);
  expect(splitEntities('瑶妹',cards)).toEqual([{text:'瑶妹'}]);
 });
 it('preserves all ambiguous cards unless a unique reference exists',()=>{
  expect(resolveCandidates(['b','c'],['c'])).toEqual(['c']);
  expect(resolveCandidates(['b','c'],['b','c'])).toEqual(['b','c']);
 });
 it('never resolves a shorter name inside a protected longer label',()=>{
  expect(splitEntities('超级瑶妹，使用李信打前排',cards).filter(t=>t.ids).map(t=>t.text)).toEqual(['李信']);
 });
 it('recognizes an official card name that is also an alias of another card',()=>{
  const s2=[{id:'equipment',name:'魔涌莲花',aliases:['灵泉项链']},{id:'talent',name:'灵泉项链',aliases:[]}] as CardSummary[];
  expect(splitEntities('选择灵泉项链',s2)).toEqual([{text:'选择'},{text:'灵泉项链',ids:['talent']}]);
 });
});
