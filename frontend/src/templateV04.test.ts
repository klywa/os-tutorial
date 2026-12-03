import {describe,expect,it} from 'vitest';
import {parseTemplateFile,previewTemplateFileExport} from './templateFile';
import {catalogV04,migrateKeyedCondition,validateExtraKey,validateKeyedCondition,validateV04,validateV04Template,v04ConditionKey} from './templateV04';

const event='解释为何转移装备';

describe('v0.4 template authoring',()=>{
 it('checks the global pool using literal and dynamic hero names',()=>{
  const literal='卡池剩余["初遇神明·梦奇"] < 2';
  const dynamic='卡池剩余[动作.目标英雄.名称] < 2';
  const filter='any(我方.场上英雄列表, 卡池剩余[.名称] < 2)';
  const oldField='动作.目标英雄.卡池剩余数量 < 2';
  for(const syntax of ['0.4','0.5'] as const){
   for(const expression of [literal,dynamic,filter,oldField])
    expect(()=>validateKeyedCondition(event,'*-*-*',expression,syntax)).not.toThrow();
   expect(()=>validateV04Template(event,'还剩{{卡池剩余["初遇神明·梦奇"]}}张',syntax)).not.toThrow();
  }
  expect(migrateKeyedCondition(event,'初遇神明·梦奇-*-*','动作.目标英雄.名称 == "初遇神明·梦奇" and '+dynamic)).toBe(dynamic);
  expect(v04ConditionKey(literal)).toBe(v04ConditionKey('卡池剩余 [ "初遇神明·梦奇" ] < 2'));
  expect(v04ConditionKey(literal)).not.toBe(v04ConditionKey(dynamic));
  for(const expression of [dynamic,filter])expect(()=>validateV04(event,expression,false,true)).toThrow(/字符串字面量/);
  expect(()=>validateV04Template(event,'{{卡池剩余[动作.目标英雄.名称]}}','0.5',true)).toThrow(/字符串字面量/);
  expect(()=>validateV04Template(event,'{{卡池剩余.梦奇}} {{动作.装备.卡池剩余数量}} {{动作.装备.站位.排}}','0.5',true)).not.toThrow();
  expect(()=>validateV04Template(event,'{{动作.装备}}','0.5',true)).not.toThrow();
 });
 it('requires string keys for the card pool and prohibits indexing arrays',()=>{
  for(const expression of ['卡池剩余[1] < 2','卡池剩余[动作.目标英雄.等级] < 2',
   '卡池剩余[["初遇神明·梦奇"]] < 2','卡池剩余.梦奇.名称 < 2','卡池剩余 < 2',
   '我方.阵容英雄名列表[0] == "初遇神明·梦奇"','["初遇神明·梦奇"][0] == "初遇神明·梦奇"'])
   expect(()=>validateV04(event,expression),expression).toThrow();
  expect(()=>validateV04Template(event,'{{卡池剩余}}','0.5')).toThrow();
 });
 it('accepts nested queries on the current player or hero',()=>{
  expect(()=>validateV04(event,'any(对局.玩家列表, .是否存活 and .排名 != 我方.排名 and any(.场上英雄列表, .名称 == "韩信" and .等级 >= 100))')).not.toThrow();
  expect(()=>validateV04(event,'any(对局.玩家列表, count(.场上衍生物列表, .名称 == "玄雍士兵") >= 2)')).not.toThrow();
  expect(()=>validateV04(event,'对手 != nil and any(对手.场上英雄列表, "远程" in .标签 and any(.装备列表, .名称 == "寒霜侵袭"))')).not.toThrow();
  expect(()=>validateV04(event,'any(对局.玩家列表, any(我方.场上英雄列表, .等级 >= 100))')).toThrow(/嵌套聚合/);
  expect(()=>validateV04(event,'any(对局.玩家列表, any(.场上英雄列表, .等级 >= 100))',false,true)).toThrow(/嵌套聚合/);
 });
 it('accepts runtime lineup membership outside predicates',()=>{
  const root='我方.阵容英雄名列表';
  for(const op of ['in','not in'])expect(()=>validateV04(event,`动作.目标英雄.名称 ${op} ${root}`)).not.toThrow();
  expect(()=>validateV04(event,`any(我方.场上英雄列表, .名称 in ${root})`)).toThrow(/谓词外/);
  expect(()=>validateV04(event,'any(对局.玩家列表, "小乔" in .阵容英雄名列表)')).toThrow(/谓词外/);
 });
 it('validates event-specific paths and nullable reads in all branches',()=>{
  expect(()=>validateV04(event,'any(我方.场上英雄列表, .名称 == 动作.目标英雄.名称)')).not.toThrow();
  expect(()=>validateV04(event,'对手 == nil or 对手.主C.等级 > 40')).toThrow(/守卫/);
  expect(()=>validateV04(event,'对手 == nil or (对手.主C != nil and 对手.主C.等级 > 40)')).not.toThrow();
  expect(()=>validateV04(event,'动作.选中.名称 == "花木兰"')).toThrow(/未声明/);
 });
 it('accepts guarded scalar results for hero merges',()=>{
  const merge='解释为何合成英雄';
  expect(()=>validateV04(merge,'动作.合成后等级 != nil and 动作.合成后等级 >= 40')).not.toThrow();
  expect(()=>validateV04(merge,'动作.合成后已觉醒 != nil and 动作.合成后已觉醒')).not.toThrow();
  expect(()=>validateV04(merge,'动作.合成后等级 != nil and (动作.合成后等级 == nil or 动作.合成后等级 >= 40)')).not.toThrow();
  expect(()=>validateV04(merge,'动作.合成后等级 >= 40')).toThrow();
 });
 it('requires a type guard for mixed cards and a name path for single card slots',()=>{
  expect(()=>validateV04('解释为何购买英雄','动作.选中.等级 >= 10')).toThrow(/卡牌类型/);
  expect(()=>validateV04('解释为何购买英雄','动作.选中.卡牌类型 == "英雄" and 动作.选中.等级 >= 10')).not.toThrow();
  expect(()=>validateV04Template(event,'{{动作.装备}}')).toThrow(/名称/);
  expect(()=>validateV04Template(event,'{普通} {{动作.装备.名称}}')).not.toThrow();
  expect(()=>validateExtraKey('解释为何棋手升级','06')).toThrow();
 });
 it('round trips a portable group with stable and fixed utterance identity',()=>{
  const result=parseTemplateFile(JSON.stringify({
   kind:'speech-template-library',schema_version:3,events:[{name:event,parameters:[]}],
   groups:[{id:'group1',name:'转出驱雷',event_name:event,syntax_version:'0.4',extra_key:'*-司空震-驱雷',
    expression:'我方.等级 > 3',utterances:[{id:'utterance1',text:'转给{{动作.目标英雄.名称}}。',fixed:true}]}],
  }));
  expect(result.groupErrors).toEqual([]);
  expect(result.snapshot.groups[0]).toMatchObject({syntax_version:'0.4',extra_key:'*-司空震-驱雷',
   utterances:[{id:'utterance1',fixed:true}]});
 });
});

describe('v0.5 template authoring',()=>{
 const event='解释为何购买英雄';
 const parse=(extra_key:string,expression:string,syntax_version='0.5')=>parseTemplateFile(JSON.stringify({
  kind:'speech-template-library',schema_version:3,events:[{name:event,parameters:[]}],
  groups:[{id:'group1',name:'曹操登场',event_name:event,syntax_version,extra_key,expression,
   utterances:[{id:'line1',text:'曹操可利用登场收益。',fixed:true}]}],
 }));

 it('rejects keyed names even under nesting and reversed equality',()=>{
  for(const comparison of ['"曹操" == 动作.选中.名称','动作.选中.名称 in ["曹操"]']){
   const result=parse('曹操',`我方.等级 > 4 or (${comparison})`);
   expect(result.groupErrors[0]?.message).toMatch(/额外信息键.*重复/);
  }
 });

 it('preserves IDs and flags while reading wildcard and legacy groups',()=>{
  const expression='动作.选中.名称 == "曹操"';
  for(const [key,version] of [['*','0.5'],['曹操','0.4']]){
   const result=parse(key,expression,version);
   expect(result.groupErrors).toEqual([]);
   expect(result.snapshot.groups[0]).toMatchObject({id:'group1',syntax_version:version,expression,
    utterances:[{id:'line1',fixed:true}]});
  }
 });

 it('writes legacy groups as v0.5 when exporting into a keyed package',()=>{
  const expression='动作.选中.名称 == "曹操" and 我方.等级 > 3';
  const source=parse('曹操',expression,'0.4').document;
  const existing=JSON.stringify({...source,groups:[],condition_catalog:catalogV04});
  const result=previewTemplateFileExport(source,existing,'merge');
  expect(result.document.groups).toMatchObject([{id:'group1',syntax_version:'0.5',
   expression:'我方.等级 > 3',utterances:[{id:'line1',fixed:true}]}]);
 });
});
