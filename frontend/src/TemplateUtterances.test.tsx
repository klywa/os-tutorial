import {describe,it,expect} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import TemplateUtterances,{UtteranceLength} from './TemplateUtterances';

describe('template utterance actions',()=>{
 const utterances=[{id:'one',text:'第一条话术'},{id:'two',text:'第二条话术'}];
 it('offers separate add, edit and delete actions to editors',()=>{
  const html=renderToStaticMarkup(<TemplateUtterances utterances={utterances} editable onSave={async()=>{}}/>);
  for(const label of ['新增话术','编辑话术1','删除话术1','编辑话术2','删除话术2','第一条话术','第二条话术'])expect(html).toContain(label);
 });
 it('keeps all text readable and hides write actions for viewers',()=>{
  const html=renderToStaticMarkup(<TemplateUtterances utterances={utterances} editable={false}/>);
  expect(html).toContain('第一条话术');expect(html).toContain('第二条话术');
  expect(html).not.toContain('新增话术');expect(html).not.toContain('编辑话术');expect(html).not.toContain('删除话术');
 });
 it('counts a double-brace slot as four characters in the utterance list',()=>{
  const text='为{{动作.目标英雄.名称}}铸造日渊，有机会率先击败命运图腾，防止主C暴毙。';
  const html=renderToStaticMarkup(<TemplateUtterances utterances={[{id:'one',text}]} editable={false} v04/>);
  expect(html).toContain(text);
  expect(html).toContain('29 字</small>');
 });
 it('counts each slot and punctuation while ignoring whitespace in drafts',()=>{
  const html=renderToStaticMarkup(<UtteranceLength text={'{{ 动作.原英雄.名称 }} →\n{{动作.目标英雄.名称}}。'}/>);
  expect(html).toContain('10 字</small>');
 });
 it('places copy and ignore before delete and disables conflicting flags',()=>{
  const rows=[{...utterances[0],fixed:true},{...utterances[1],ignored:true}];
  const html=renderToStaticMarkup(<TemplateUtterances utterances={rows} editable
   onSave={async()=>{}} onToggleFixed={()=>{}} onToggleIgnored={()=>{}}/>);
  expect(html).toMatch(/aria-label="取消固定话术1".*?aria-label="复制话术1".*?aria-label="忽略话术1" disabled="".*?aria-label="删除话术1"/);
  expect(html).toMatch(/aria-label="固定话术2"[^>]*disabled="".*?aria-label="复制话术2".*?aria-label="取消忽略话术2".*?aria-label="删除话术2"/);
 });
 it('prevents deleting the final utterance',()=>{
  const html=renderToStaticMarkup(<TemplateUtterances utterances={utterances.slice(0,1)} editable onSave={async()=>{}}/>);
  expect(html).toMatch(/<button[^>]*aria-label="删除话术1"[^>]*disabled=""/);
 });
});
