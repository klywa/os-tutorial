import {expect,it} from 'vitest';
import {buildStats,coverage,coverageDetails,fileStatsRows} from './templateStats';
import {buildLineupTabs,unscopedLineup} from './TemplateLineupBoard';
import type {TemplateEvent,TemplateGroup} from './templates';

const events=['购买英雄','选择英雄','竞拍目标英雄（第1次拍卖）','选择天赋','棋手升级','上阵英雄'].map(name=>({id:name,name:'解释为何'+name,parameters:[]} as TemplateEvent));
it('文件按条件生成阵容行，不混入名录、笔记或通用行，未审核阵容保留零值',()=>{
 const groups=[group('购买英雄','杨戬','我方.阵容名称 == "马可建木猪"'),
  group('选择英雄','杨戬','我方.阵容名称 == "马可建木猪"'),
  group('购买英雄','小乔',''),{...group('购买英雄','大乔'),review_status:null}];
 const names=[...buildLineupTabs(groups,id=>id,true).keys()].filter(n=>n!==unscopedLineup);
 const stored=[{name:'马可猪八戒',heroes:['杨戬']},{name:'甲',heroes:[]}];
 const rows=fileStatsRows(stored,names,()=>['小乔','杨戬']);
 expect(rows.map(row=>row.name)).toEqual(['马可建木猪','甲']);
 const stats=buildStats(groups,events);
 expect(rows.map(row=>coverage(stats,row.name,row.heroes).heroes)).toEqual([2,0]);
 const details=coverageDetails(stats,rows[0].name,rows[0].heroes);
 expect(details.heroes).toEqual(['小乔','杨戬']);
 expect(details.groupsFor('heroes','杨戬')).toEqual([groups[0].id,groups[1].id]);
 expect(details.groupsFor('heroes','小乔')).toEqual([groups[2].id]);
 expect(new Set(details.groupsFor('heroes'))).toEqual(new Set(groups.slice(0,3).map(g=>g.id)));
 expect(coverageDetails(stats,'马可建木猪',[]).groupsFor('heroes','小乔')).toEqual([]);
 expect(fileStatsRows(stored,[],()=>[])).toEqual([]);
});
let id=0;
const group=(event_id:string,extra_key:string,expression='我方.阵容名称 == "甲"'):TemplateGroup=>({
 id:String(++id),name:'测试',event_id,expression,syntax_version:'0.5',extra_key,review_status:'initial_reviewed',
 scope:{player_id:null,lineup_note_id:null},conditions:[],utterances:[],related_entities:[]
});
it('阵容浮窗汇总四列计入的组，剔除名单外英雄、未通过的组和其他阵容',()=>{
 const groups=[group('购买英雄','小乔',''),group('选择天赋','甲天赋'),group('棋手升级','4'),
  group('上阵英雄','小乔'),group('选择英雄','大乔'),group('选择天赋','乙天赋','我方.阵容名称 == "乙"'),
  {...group('棋手升级','5'),review_status:null}];
 const stats=buildStats(groups,events);
 expect(coverageDetails(stats,'甲',['小乔'],['甲']).lineupGroups()).toEqual(groups.slice(0,4).map(g=>g.id));
});
it('天赋和等级单项保留所有对应组，整类汇总去重且不跨阵容',()=>{
 const groups=[group('选择天赋','先苦后甜'),group('选择天赋','三分来客'),group('选择天赋','先苦后甜'),
  group('棋手升级','4'),group('棋手升级','5'),group('棋手升级','4'),group('棋手升级','5',''),
  group('选择天赋','三分来客','我方.阵容名称 == "乙"'),{...group('棋手升级','4'),review_status:null}];
 const d=coverageDetails(buildStats(groups,events),'甲',[],['甲']);
 expect(d.groupsFor('talents','先苦后甜')).toEqual([groups[0].id,groups[2].id]);
 expect(d.groupsFor('levels','4级')).toEqual([groups[3].id,groups[5].id]);
 expect(d.groupsFor('talents')).toEqual([groups[0].id,groups[2].id,groups[1].id]);
 expect(d.groupsFor('levels')).toEqual([groups[3].id,groups[5].id,groups[4].id]);
});
it('只计通过的模板，名单限定分子，通用模板只补充英雄',()=>{
 const stats=buildStats([
  group('购买英雄','小乔'),group('选择英雄','小乔'),group('选择英雄','大乔',''),
  {...group('竞拍目标英雄（第1次拍卖）','曹操'),review_status:'final_reviewed'},
  {...group('购买英雄','孙策'),review_status:null},group('选择英雄','周瑜','我方.阵容名称 != "乙"'),
  group('选择天赋','甲天赋'),group('选择天赋','甲天赋'),group('选择天赋','乙天赋',''),
  group('棋手升级','6'),group('棋手升级','6'),group('棋手升级','5',''),
  group('上阵英雄','小乔'),group('上阵英雄','大乔',''),{...group('上阵英雄','孙策'),review_status:null}
 ],events);
 expect(coverage(stats,'甲',['小乔','大乔','孙策','周瑜'])).toEqual({heroes:2,talents:1,levels:1,other:1});
 expect(coverage(stats,'甲',[]).heroes).toBe(2);
 expect(coverage(stats,'乙',[])).toEqual({heroes:0,talents:0,levels:0,other:0});
});
it('区分同一条件下不同阵容选中的英雄',()=>{
 const stats=buildStats([group('选择英雄','*','(我方.阵容名称 == "甲" and 动作.选中.名称 == "小乔") or (我方.阵容名称 == "乙" and 动作.选中.名称 == "大乔")')],events);
 expect(coverage(stats,'甲',['大乔']).heroes).toBe(0);
 expect(coverage(stats,'乙',['大乔']).heroes).toBe(1);
});
it('同一目标等级只算一次，并兼容旧模板的选中参数和阵容笔记',()=>{
 const talent=group('选择天赋','','arg2.名称 is "天赋一"');
 talent.syntax_version=undefined;
 talent.scope.lineup_note_id='note';
 const stats=buildStats([talent,group('棋手升级','4','我方.阵容 == "别称"'),
  group('棋手升级','*','我方.阵容名称 == "甲" and 动作.目标等级 == 4'),
  group('棋手升级','*','我方.阵容名称 == "甲" and 动作.目标等级 == 5'),
  group('棋手升级','6','我方.阵容名称 == "乙"'),
  group('选择英雄','小乔','我方.阵容名称 == "乙"')],events,()=> '甲');
 expect(coverage(stats,'甲',['小乔'],['别称'])).toEqual({heroes:0,talents:1,levels:2,other:0});
 expect(coverageDetails(stats,'甲',[],['别称'])).toMatchObject({talents:['天赋一'],levels:['4级','5级']});
});
