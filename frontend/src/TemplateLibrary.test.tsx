import {describe,it,expect} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {TemplateGroupCard} from './TemplateLibrary';
import TemplateEditor,{ConditionInput,prepareEditorGroup} from './TemplateEditor';
import {effectiveExpression,selectedTemplateVersions} from './templates';
import type {TemplateEvent,TemplateGroup} from './templates';
describe('manual template form submission',()=>{
 const event:TemplateEvent={id:'evt',name:'解释为何棋手升级',parameters:[]};
 const base:TemplateGroup={id:'g',name:'  原名  ',mode:'  旧模式 ',event_id:event.id,
  scope:{player_id:null,lineup_note_id:null},explanation:'旧'.repeat(301),related_entities:[],
  conditions:[{id:'old',parameter_key:'missing',operator:'eq',value:'old'}],
  utterances:[{id:'stale',text:'{retired}'},{id:'edit',text:'原稿'}]};
 it('sends an edited line while preserving other stored fields and lines verbatim',()=>{
  const edited={...base,utterances:[base.utterances[0],{id:'edit',text:'新话术'}]};
  expect(prepareEditorGroup(edited,event,base)).toEqual(edited);
  for(const text of ['  ','{bad}']){
   expect(()=>prepareEditorGroup({...edited,utterances:[base.utterances[0],{id:'edit',text}]},event,base)).toThrow();
  }
  expect(()=>prepareEditorGroup({...edited,explanation:'新'.repeat(301)},event,base)).toThrow(/300/);
 });
 it('lets scoped checks handle browser constraints on existing untouched fields',()=>{
  const html=renderToStaticMarkup(<TemplateEditor embedded group={{...base,name:'',priority:1.5}} events={[event]}
   lineups={[]} players={[]} annotator={false} onSave={async()=>{}} onClose={()=>{}}/>);
  expect(html).toMatch(/<form[^>]*noValidate/i);
  expect(()=>prepareEditorGroup({...base,name:''},event,base)).toThrow(/名称/);
  expect(()=>prepareEditorGroup({...base,priority:1.5},event,base)).toThrow(/整数/);
 });
 it('retains the stored spelling and unlisted members when selecting a season',()=>{
  expect(selectedTemplateVersions(['s1','retired'],['S1','S2'])).toEqual(['s1','retired','S2']);
  expect(selectedTemplateVersions(['s1','S2'],['S2'])).toEqual(['S2']);
  expect(selectedTemplateVersions([' S1 ','S2'],['S2'])).toEqual(['S2']);
  expect(selectedTemplateVersions(' S1 ',['S1','S2'])).toEqual([' S1 ','S2']);
  expect(selectedTemplateVersions('retired',['S2'])).toEqual(['retired','S2']);
 });
 it('retains stored range members when adding a mode',()=>{
  const old={...base,mode:['普通','  旧模式 ','']};
  const edited={...old,mode:[...old.mode,' 娱乐 ']};
  expect(prepareEditorGroup(edited,event,old).mode).toEqual(['普通','  旧模式 ','','娱乐']);
 });
 it('validates fractional integer literals only on newly edited leaves',()=>{
  const definition={...event,parameters:[{id:'a',name:'数量',key:'count',type:'number' as const,dsl_type:'int'}]};
  const leaf={kind:'leaf' as const,left:'count',operator:'>',right:'1.5'};
  const old={...base,conditions:[],editor_mode:'tree' as const,condition_tree:{kind:'all' as const,children:[leaf]}};
  const withLeaf=(right:string)=>({...old,condition_tree:{kind:'all' as const,children:[leaf,{...leaf,right}]}});
  expect(()=>prepareEditorGroup(withLeaf('2'),definition,old)).not.toThrow();
  expect(()=>prepareEditorGroup(withLeaf('2.5'),definition,old)).toThrow(/整数/);
 });
 it('saves a changed keyed condition when an untouched line has an old invalid slot',()=>{
  const old:TemplateGroup={...base,syntax_version:'0.5',extra_key:'5',expression:'',conditions:[],
   utterances:[{id:'stale',text:'{{unknown_slot}}'}]};
  const edited={...old,expression:'我方.等级 > 2'};
  const result=prepareEditorGroup(edited,event,old);
  expect(result.expression).toBe(edited.expression);
  expect(result.conditions_error).toBeUndefined();
  expect(result.utterances).toEqual(old.utterances);
  const legacy={...old,syntax_version:'0.4' as const};
  const retained=prepareEditorGroup({...legacy,expression:edited.expression},event,legacy);
  expect(retained.syntax_version).toBe('0.4');
  expect(retained.expression).toBe(edited.expression);
  for(const text of [' ','a'.repeat(100001)]){
   const base={...legacy,utterances:[{id:'plain',text}]};
   expect(prepareEditorGroup({...base,expression:edited.expression},event,base).syntax_version).toBe('0.4');
  }
 });
 it('preserves an existing keyed rule and checks only newly edited wording',()=>{
  const old:TemplateGroup={...base,syntax_version:'0.4',extra_key:'5',expression:'(old',conditions:[],
   utterances:[{id:'stale',text:'{{unavailable}}'},{id:'edit',text:'原稿'}]};
  const edited={...old,utterances:[old.utterances[0],{id:'edit',text:'新话术'}]};
  expect(prepareEditorGroup(edited,event,old)).toEqual(edited);
  expect(()=>prepareEditorGroup({...edited,utterances:[old.utterances[0],{id:'edit',text:'{{changedBad}}'}]},event,old)).toThrow();
 });
});
describe('template group reading',()=>{
 it.each([[undefined,'arg1','arg2'],['0.4','动作.目标英雄','动作.装备']] as const)(
  'shows action parameters in the syntax of the template %s', (syntax_version,hero,equipment)=>{
  const event:TemplateEvent={id:'wear',name:'解释为何穿戴装备',parameters:[
   {id:'p1',key:'arg1',name:'arg1',type:'entity',entity_categories:['heroes']},
   {id:'p2',key:'arg2',name:'arg2',type:'entity',entity_categories:['equipment']}]};
  const group:TemplateGroup={id:'g',name:'穿戴名刀·司命',event_id:event.id,scope:{player_id:null,lineup_note_id:null},
   syntax_version,extra_key:'*-名刀·司命',conditions:[],utterances:[{id:'u',text:'话术'}],related_entities:[]};
  const html=renderToStaticMarkup(<TemplateGroupCard group={group} event={event}
   scopeName={()=>'通用'} editable={false} onEdit={()=>{}}/>);
  const argumentsHtml=html.match(/<dl[^>]*aria-label="动作参数"[^>]*>(.*?)<\/dl>/)?.[1];
  expect(argumentsHtml).toContain(`<code>${hero}</code></dt><dd>穿戴装备的英雄`);
  expect(argumentsHtml).toContain(`<code>${equipment}</code></dt><dd>穿上的装备`);
 });
 it.each([[false,'购买英雄'],[true,'穿戴装备']])('shows the action label before the title in file mode %s', (fileMode,action)=>{
  const group:TemplateGroup={id:'g',name:'示例标题',event_id:'event',scope:{player_id:null,lineup_note_id:null},
   conditions:[],utterances:[{id:'u',text:'话术'}],related_entities:[]};
  const event:TemplateEvent={id:'event',name:'解释为何'+action,parameters:[]};
  const html=renderToStaticMarkup(<TemplateGroupCard group={group} event={event} fileMode={fileMode}
   scopeName={()=>'通用'} editable={false} onEdit={()=>{}}/>);
  expect(html).toContain('<span class="template-action-badge">'+action+'</span><h2>示例标题</h2>');
 });
 it('keeps editable tags and batches beside the scope and condition actions below the expression',()=>{
  const group:TemplateGroup={id:'g',name:'示例',event_id:'buy',scope:{player_id:null,lineup_note_id:null},expression:'玩家.等级 >= 3',
   conditions:[],utterances:[{id:'u',text:'话术'}],related_entities:[],tags:['技巧'],batch:['首批']};
  const html=renderToStaticMarkup(<TemplateGroupCard group={group} scopeName={()=>'通用'} editable onEdit={()=>{}} onSaveMetadata={async()=>{}} onSaveExpression={async()=>{}}/>);
  expect(html).toContain('aria-label="编辑适用赛季"');
  expect(html).toContain('aria-label="编辑适用模式"');
  expect(html).toMatch(/<header>[\s\S]*编辑标签[\s\S]*技巧[\s\S]*编辑批次[\s\S]*首批[\s\S]*优先级[\s\S]*<\/header>/);
  expect(html.split('</header>')[0]).not.toContain('编辑模板组');
  expect(html).toMatch(/就地编辑完整触发条件[\s\S]*玩家\.等级 &gt;= 3[\s\S]*编辑模板组[\s\S]*复制完整条件/);
  expect(html).not.toContain('<input');
 });
 it('shows condition slot candidates while preserving escaped and event parameter references',()=>{
  const group:TemplateGroup={id:'g',name:'槽位示例',event_id:'buy',scope:{player_id:null,lineup_note_id:null},conditions:[],
   utterances:[{id:'u',text:'保留{arg1.名称}，原样{{arg1.名称}}，提示{hero}，括号{{{arg1.名称}}}'}],related_entities:[]};
  const html=renderToStaticMarkup(<TemplateGroupCard group={group} utteranceBindings={{'arg1.名称':['虞姬','李白']}} scopeName={()=>'通用'} editable={false} onEdit={()=>{}} onDelete={()=>{}}/>);
  expect(html).toContain('保留虞姬/李白，原样{{arg1.名称}}，提示{hero}，括号{{虞姬/李白}}');
 });
 it.each([false,true])('puts fixed utterances first in file mode %s and preserves their controls',fileMode=>{
  const group:TemplateGroup={id:'g',name:'固定示例',event_id:'buy',scope:{player_id:null,lineup_note_id:null},conditions:[],
   utterances:[{id:'v',text:'其他原句'},{id:'u',text:'固定原句',fixed:true,ignored:true},
    {id:'w',text:'另一条固定原句',fixed:true},{id:'x',text:'忽略原句',ignored:true}],related_entities:[]};
  const html=renderToStaticMarkup(<TemplateGroupCard group={group} fileMode={fileMode} scopeName={()=>'通用'} editable onEdit={()=>{}} onDelete={()=>{}}
   onToggleFixed={()=>{}} onToggleIgnored={()=>{}} onSaveUtterances={async()=>{}}/>);
  expect(html).toContain('已固定');
  expect(html).toContain('已忽略');
  expect([...html.matchAll(/data-feedback-utterance="([^"]+)"/g)].map(match=>match[1])).toEqual(['u','w','v','x']);
  expect(html).toMatch(/data-feedback-utterance="u"[^>]*class="[^"]*template-utterance-fixed/);
  expect(html).toMatch(/aria-label="取消固定话术1" aria-pressed="true"/);
  expect(html).not.toMatch(/aria-label="编辑话术1" disabled=""/);
  expect(html).toMatch(/aria-label="删除话术1" disabled=""/);
  expect(html).toMatch(/aria-label="删除模板固定示例" disabled=""/);
  expect(html).not.toMatch(/aria-label="取消忽略话术1" disabled=""/);
 });
 it('keeps bindings independent of the event target and quotes the complete condition',()=>{
  const body='arg1.阵容名 has "目标队" or 玩家.等级 >= 10';
  expect(effectiveExpression('甲"棋手','当前队',body)).toBe('玩家.使用棋手 is "甲\\"棋手" and 玩家.使用阵容 is "当前队" and ('+body+')');
  expect(effectiveExpression(null,null,body)).toBe(body);
  expect(effectiveExpression('新棋手',null,'')).toBe('玩家.使用棋手 is "新棋手"');
 });
 it('retains a retired entity as the selected option without offering it as a new choice',()=>{
  const html=renderToStaticMarkup(<ConditionInput condition={{id:'c',parameter_key:'hero',operator:'eq',value:{id:'retired-hero',name:'旧版英雄'}}} parameter={{id:'p',key:'hero',name:'英雄',type:'entity'}} onChange={()=>{}}/>);
  expect(html).toContain('旧版英雄（资料暂缺/已下架）');
  expect(html).toMatch(/<option[^>]*value="retired-hero"[^>]*disabled=""[^>]*selected=""/);
 });
 it('shows every utterance, entity cards and readable AND conditions without editable controls for a viewer',()=>{
  const event:TemplateEvent={id:'buy',name:'购买英雄',category:'商店',parameters:[{id:'p',key:'hero',name:'目标英雄',type:'entity'},{id:'r',key:'round',name:'回合',type:'number'}]};
  const group:TemplateGroup={id:'g',name:'开局拿牌',event_id:'buy',scope:{player_id:null,lineup_note_id:null},conditions:[{id:'c',parameter_key:'hero',operator:'eq',value:{id:'heroes:1',name:'虞姬'}},{id:'r',parameter_key:'round',operator:'gte',value:3}],utterances:[{id:'u1',text:'第一条完整话术'},{id:'u2',text:'第二条完整话术'}],related_entities:[]};
  const html=renderToStaticMarkup(<TemplateGroupCard group={group} event={event} scopeName={()=>'通用'} editable={false} onEdit={()=>{}} onDelete={()=>{}}/>);
  for(const text of ['开局拿牌','虞姬','回合','≥','第一条完整话术','第二条完整话术','等概率','同时满足'])expect(html).toContain(text);
  expect(html).toContain('entity-chip');expect(html).not.toContain('编辑模板');expect(html).not.toContain('删除模板');
  expect(html).not.toContain('说明与依据');
  const explained=renderToStaticMarkup(<TemplateGroupCard group={{...group,explanation:'换牌依据\n<纯文本>',wording_brief:'先说换牌后的收益'}} event={event} scopeName={()=>'通用'} editable={false} onEdit={()=>{}} onDelete={()=>{}}/>);
  expect(explained).toContain('说明与依据</button>');
  expect(explained).toContain('话术构思</button>');
  expect(explained).toContain('先说换牌后的收益');
  expect(explained).toContain('role="tooltip" hidden="">换牌依据\n&lt;纯文本&gt;');
  expect(html).toContain('导出json');
  const left=html.match(/<section[^>]*aria-label="卡牌与条件"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  expect(left).toContain('关联卡牌');expect(left).toContain('虞姬');expect(left).toContain('回合');
  expect(left).not.toContain('第一条完整话术');
 });
});
