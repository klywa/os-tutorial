import {expect,it} from 'vitest';
import {planRelatedUtteranceSave,relatedUtteranceWrites} from './templateRelatedUtterances';
import {relatedConditionGroups,relatedConditionWrites} from './templateRelatedConditions';
import type {TemplateEvent,TemplateGroup} from './templates';

const events:TemplateEvent[]=['购买英雄','选择英雄','竞拍目标英雄（第1次拍卖）','竞拍目标英雄（第2次拍卖）']
 .map((name,index)=>({id:String(index),name:'解释为何'+name,parameters:[]}));
const expression='我方.等级 >= 4 and 我方.血量 <= 20';
const original='原话术';
function group(id:string,event:number,text=original,rule=expression):TemplateGroup{
 return {id,name:id,event_id:String(event),expression:rule,extra_key:'吕布',syntax_version:'0.5',
  scope:{player_id:null,lineup_note_id:null},conditions:[],related_entities:[],
  utterances:[{id:id+'-line',text}]};
}
const edited={kind:'edit',id:'a-line',baseText:original,text:'改后话术'} as const;

it('updates only the original same-condition groups and keeps their speech',()=>{
 const a=group('a',0),b=group('b',1,'另一句话'),c=group('c',2,original,'我方.等级 >= 3');
 const groups=[a,b,c];
 const draft={...a,expression:'我方.等级 >= 6'};
 expect(relatedConditionWrites(draft,[a,b],groups,events).map(({id,expression,utterances})=>({id,expression,utterances}))).toEqual([
  {id:'a',expression:draft.expression,utterances:a.utterances},{id:'b',expression:draft.expression,utterances:b.utterances},
 ]);
 expect(()=>relatedConditionWrites(draft,[a,b],[a,{...b,expression:'我方.等级 >= 9'},c],events)).toThrow(/草稿已保留/);
});

it('adapts the related equipment path and retains malformed conditions with a warning',()=>{
 const wear={id:'wear',name:'解释为何穿戴装备',parameters:[]},forge={id:'forge',name:'解释为何铸造装备',parameters:[]};
 const a={...group('a',0,original,''),event_id:wear.id,extra_key:'吕布-冥王'};
 const b={...group('b',1,original,''),event_id:forge.id,extra_key:'吕布-*-冥王'};
 const groups=[a,b],events=[wear,forge];
 const draft={...a,expression:'动作.装备.品阶 >= 2'};
 expect(relatedConditionWrites(draft,groups,groups,events).map(row=>row.expression)).toEqual([draft.expression,'动作.目标装备.品阶 >= 2']);
 const invalid=relatedConditionWrites({...a,expression:'我方.等级 >'},groups,groups,events);
 expect(invalid.every(row=>row.conditions_error)).toBe(true);
 expect(relatedConditionGroups(invalid,events,true).get(a.id)).toEqual(invalid);
 expect(relatedConditionWrites({...invalid[0],expression:'我方.等级 >= 2'},invalid,invalid,events)
  .every(row=>!row.conditions_error)).toBe(true);
});

it('finds peers across related events without reordering the condition',()=>{
 const a=group('a',0),b=group('b',1,original,'我方.等级>=4\n and 我方.血量 <=20');
 const c=group('c',2,original,'我方.血量 <= 20 and 我方.等级 >= 4');
 const other={...group('other',3),extra_key:'赵云'};
 const invalid={...group('invalid',3),conditions_error:'语法错误'};
 const otherScope={...group('scope',3),scope:{player_id:'p',lineup_note_id:null}};
 const groups=relatedConditionGroups([a,b,c,other,invalid,otherScope],events);
 expect(groups.get(a.id)?.map(row=>row.id)).toEqual(['a','b']);
 expect(groups.has(c.id)).toBe(false);
});

it('updates each matching utterance by its own ID on either save when all peers have it',()=>{
 const a=group('a',0),b={...group('b',1),utterances:[{id:'b-line',text:original,fixed:true}]},c=group('c',2);
 const rows=[a,b,c];
 for(const all of [false,true]){
  const request=planRelatedUtteranceSave(a,rows,edited,all);
  expect(relatedUtteranceWrites(request,rows,events).map(row=>row.utterances)).toEqual([
   [{id:'a-line',text:edited.text}],[{id:'b-line',text:edited.text,fixed:true}],[{id:'c-line',text:edited.text}],
  ]);
 }
});

it('updates existing text, adds missing text on batch save, and keeps ordinary partial edits local',()=>{
 const a=group('a',0),b=group('b',1),c=group('c',2,'别的话术');
 const rows=[a,b,c];
 expect(planRelatedUtteranceSave(a,rows,edited,false)).toBeUndefined();
 const request=planRelatedUtteranceSave(a,rows,edited,true);
 const results=relatedUtteranceWrites(request,rows,events);
 expect(results.map(row=>row.utterances.map(line=>line.text))).toEqual([[edited.text],[edited.text],['别的话术',edited.text]]);
 expect(results[2].utterances[1].id).not.toBe('a-line');
 expect(()=>relatedUtteranceWrites(request,[a,{...b,utterances:[{id:'b-line',text:'并发修改'}]},c],events))
  .toThrow(/草稿已保留/);
 expect(()=>relatedUtteranceWrites(request,[a,b,{...c,expression:'我方.等级 >= 5'}],events))
  .toThrow(/草稿已保留/);
});

it('creates one new row per group and checks slots for every destination before saving',()=>{
 const a=group('a',3),b=group('b',1),rows=[a,b];
 const addition={kind:'add',row:{id:'new',text:'新话术'}} as const;
 const request=planRelatedUtteranceSave(a,rows,addition,true);
 const results=relatedUtteranceWrites(request,rows,events);
 expect(results.map(row=>row.utterances.at(-1)?.text)).toEqual(['新话术','新话术']);
 expect(results.map(row=>row.utterances.at(-1)?.id)).not.toEqual(['new','new']);
 const bad=planRelatedUtteranceSave(a,rows,{...addition,row:{...addition.row,text:'出价 {{动作.出价}}'}},true);
 expect(()=>relatedUtteranceWrites(bad,rows,events)).toThrow(/b.*话术槽位/);
});
