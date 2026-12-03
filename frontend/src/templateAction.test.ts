import {describe,expect,it} from 'vitest';
import {fileTriggerChanged,fixedArguments,parameterRole,templateAction} from './templateAction';
import type {TemplateGroup,TemplateEvent} from './templates';

const event:TemplateEvent={id:'equip',name:'穿戴装备',parameters:[
 {key:'arg1',id:'a',name:'arg1',type:'entity'}, {key:'arg2',id:'b',name:'arg2',type:'entity'},
]};
const group:TemplateGroup={id:'g',name:'装备组',event_id:event.id,scope:{player_id:null,lineup_note_id:null},conditions:[],utterances:[],related_entities:[]};
describe('template action and parameters',()=>{
 it('uses the v0.4 hero key and distinguishes sale sources',()=>{
  const keyed={...group,syntax_version:'0.4',extra_key:'曹操'} as const;
  expect(templateAction(keyed,{...event,name:'解释为何合成英雄'})).toBe('合成曹操');
  expect(templateAction(keyed,{...event,name:'解释为何从手牌出售英雄'})).toBe('从手牌出售曹操');
  expect(templateAction(keyed,{...event,name:'解释为何从战场出售英雄'})).toBe('从战场出售曹操');
 });
 it('distinguishes a changed action binding from an additional condition on local edits',()=>{
  const before={...group,expression:'arg1 is "韩信" and 玩家.等级 >= 5'};
  expect(fileTriggerChanged(before,{...before,expression:'arg1 is "李白" and 玩家.等级 >= 5'},event,event)).toBe(true);
  expect(fileTriggerChanged(before,{...before,expression:'arg1 is "韩信" and 玩家.等级 >= 6'},event,event)).toBe(false);
  const invalid={...before,expression:'arg1 is',conditions_error:'缺少条件值'};
  expect(fileTriggerChanged(before,invalid,event,event)).toBe(false);
  expect(fileTriggerChanged(invalid,before,event,event)).toBe(false);
 });
 it('uses only guaranteed participants and preserves their parameter roles',()=>{
  const expression='(arg2 is "驱雷" and not (arg1 is "司空震")) and 玩家.战场 has "司空震"';
  expect(templateAction({...group,expression},event)).toBe('给英雄穿戴驱雷');
  expect(parameterRole(event,event.parameters[1])).toBe('穿上的装备');
  expect(templateAction({...group,expression:'arg1.名称 is "诸葛亮" and arg2 is "自然法杖"'},event)).toBe('给诸葛亮穿戴自然法杖');
 });
 it('describes a recommended lineup from its required name',()=>{
  const recommendation={...event,name:'解释为何建议向某阵容发展'};
  expect(templateAction({...group,expression:'arg1.阵容名 has "甲队"'},recommendation)).toBe('向甲队方向发展');
 });
 it('leaves alternatives and dynamic arguments open',()=>{
  expect(fixedArguments({...group,expression:'arg1 is "弈星" or arg1 is "苏烈"'}).size).toBe(0);
  expect(templateAction({...group,expression:'arg1 is 玩家.主C and arg2 is "驱雷"'},event)).toBe('给英雄穿戴驱雷');
 });
});
