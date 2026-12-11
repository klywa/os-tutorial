import {expect,it,vi} from 'vitest';
import {fileImportDocument,parseTemplateFile,previewTemplateFileExport,reviewLocalGroup,saveTemplateFile,writeLocalReviewStatus,writeTemplateDocument} from './templateFile';
import {prepareTemplateSettingsChanges} from './TemplateSettings';

const legacyEvent={name:'购买',parameters:[{id:'target-id',key:'target',name:'目标',type:'number',dsl_type:'int'}]};
const keyedEvent={name:'解释为何购买英雄',parameters:[]};
const legacy={id:'legacy',name:'购买',event_name:legacyEvent.name,expression:'',utterances:['购买。']};
const keyed={id:'keyed',name:'购买草稿',event_name:keyedEvent.name,syntax_version:'0.5',extra_key:'*',expression:'',
 utterances:[{id:'u1',text:'{{不存在.路径}}',fixed:true,extra:'保留'},{id:'u2',text:'购买。'}]};
function document(groups:unknown[]){
 return {kind:'speech-template-library',schema_version:3,events:[legacyEvent,keyedEvent],groups};
}
function open(groups:unknown[]){
 return parseTemplateFile(JSON.stringify(document(groups)),{},'edit');
}

it('opens compatible old rows for editing while reporting the affected stable items',()=>{
 const stale={...keyed,expression:'我方.不存在 > 4',priority:0.5,instruction:'',version:['S1','s1']};
 const unsafe={...keyed,id:'unsafe',utterances:[{text:'缺少编号'}]};
 const raw=JSON.stringify(document([stale,unsafe]));
 expect(parseTemplateFile(raw).snapshot.groups).toEqual([]);
 const local=open([stale,unsafe]);
 expect(local.snapshot.groups.map(group=>group.id)).toEqual(['keyed']);
 expect(local.groupErrors.map(error=>error.index)).toEqual([1]);
 expect(local.groupDiagnostics.map(issue=>[issue.groupId,issue.field,issue.itemId])).toEqual(expect.arrayContaining([
  ['keyed','utterances','u1'],['keyed','expression',undefined],['keyed','priority',undefined],
  ['keyed','version',undefined],['keyed','instruction',undefined],
 ]));
 expect(()=>fileImportDocument(local,['keyed'])).toThrow();
 expect(()=>previewTemplateFileExport(document([stale]),'','new')).toThrow();
});

it('retains raw values and untouched rows while changing one keyed utterance',()=>{
 const stale={...keyed,expression:'我方.不存在 > 4',effective_expression:'旧表达式',priority:1.5,
  scope:{player:'  白歌  ',marker:'原值'},conditions:[],ignored:false,
  version:['S1','s1'],review_status:'旧审核标记',extension:{stored:true}};
 const unsafe={...keyed,id:'unsafe',utterances:[{text:'没有编号'}]};
 const local=open([unsafe,stale]);
 const [group]=local.snapshot.groups;
 expect(group?.id).toBe('keyed');
 const result=writeTemplateDocument(local,[{kind:'group',action:'put',id:'keyed',
  value:{...group,utterances:[group.utterances[0],{id:'u2',text:'更新。'}]}}]);
 expect(result.groups).toEqual([unsafe,{...stale,utterances:[keyed.utterances[0],{id:'u2',text:'更新。'}]}]);
});

it('allows a legacy utterance to move or be removed without transferring its diagnostic',()=>{
 const old={...legacy,utterances:['删除。','{unknown}','修改。'],
  legacy_utterance_flags:{1:{text:'{unknown}',fixed:true,extra:'保留'}}};
 const local=open([old]),[group]=local.snapshot.groups;
 const [,bad,edited]=group.utterances;
 const result=writeTemplateDocument(local,[{kind:'group',action:'put',id:group.id,
  value:{...group,utterances:[bad,{...edited,text:'新话术。'}]}}]);
 expect(result.groups).toEqual([{...old,utterances:['{unknown}','新话术。'],
  legacy_utterance_flags:{0:{text:'{unknown}',fixed:true,extra:'保留'}}}]);
 expect(()=>writeTemplateDocument(local,[{kind:'group',action:'put',id:group.id,
  value:{...group,utterances:[bad,{...edited,text:'{unknown}'}]}}])).toThrow(/unknown/);
});

it('validates changed metadata and utterances independent of existing diagnostics',()=>{
 const local=open([{...legacy,explanation:'旧'.repeat(301),utterances:['{unknown}','有效。']}]);
 const [group]=local.snapshot.groups;
 const put=(value:typeof group)=>writeTemplateDocument(local,[{kind:'group',action:'put',id:group.id,value}]);
 expect(put({...group,name:'改名'}).groups[0]).toMatchObject({name:'改名',explanation:'旧'.repeat(301)});
 expect(()=>put({...group,explanation:'新'.repeat(301)})).toThrow(/300/);
 expect(()=>put({...group,priority:0.5})).toThrow(/整数/);
 expect(()=>put({...group,utterances:[group.utterances[0],{...group.utterances[1],text:'{unknown}'}]})).toThrow(/unknown/);
 expect(()=>put({...group,utterances:[]})).toThrow(/话术/);
});

it('checks event dependency changes even when group rows were not submitted',()=>{
 const dependent={...legacy,conditions:[{parameter_key:'target',operator:'gt',value:3}],utterances:['{target}','{unknown}']};
 const local=open([dependent]);
 const [event]=local.snapshot.events;
 const put=(value:typeof event)=>writeTemplateDocument(local,[{kind:'event',action:'put',id:event.id,value}]);
 expect(put({...event,parameters:[{...event.parameters[0],name:'显示名'}]}).groups).toEqual([dependent]);
 expect(()=>put({...event,parameters:[]})).toThrow(/target/);
 expect(()=>put({...event,parameters:[{...event.parameters[0],type:'boolean',dsl_type:'bool'}]})).toThrow(/target/);
 expect(()=>put({...event,parameters:[...event.parameters,{...event.parameters[0],id:'other'}]})).toThrow(/重复/);
});

it('validates changed DSL input dependencies in an old expression and tree',()=>{
 const rows=[{...legacy,expression:'target > 3'}, {...legacy,id:'tree',editor_mode:'tree',
  condition_tree:{kind:'leaf',left:'target',operator:'>',right:'3'},expression:'target > 3'}];
 const local=open(rows),[event]=local.snapshot.events;
 const put=(value:typeof event)=>writeTemplateDocument(local,[{kind:'event',action:'put',id:event.id,value}]);
 expect(()=>put({...event,parameters:[]})).toThrow(/target/);
 expect(()=>put({...event,parameters:[{...event.parameters[0],type:'boolean',dsl_type:'bool'}]})).toThrow(/target/);
});

it('protects explicit event references in raw rows which could not be loaded',()=>{
 const unsafe={...legacy,utterances:[null]};
 const local=open([unsafe]),[event]=local.snapshot.events;
 expect(()=>writeTemplateDocument(local,[{kind:'event',action:'delete',id:event.id}])).toThrow(/引用/);
 expect(()=>writeTemplateDocument(local,[{kind:'event',action:'put',id:event.id,value:{...event,name:'改名'}}])).toThrow(/引用/);
 expect(()=>writeTemplateDocument(local,[{kind:'event',action:'put',id:event.id,value:{...event,id:'another'}}])).toThrow(/编号/);
});

it('aborts an exclusive write if the source revision changes while acquiring it',async()=>{
 const expected=JSON.stringify(document([legacy]));
 let current=expected;
 const writable={write:vi.fn(),close:vi.fn(),abort:vi.fn(async()=>{})};
 const handle={name:'模板.json',getFile:async()=>({text:async()=>current}),
  createWritable:async()=>{current+='\n';return writable;}};
 await expect(saveTemplateFile(handle,expected,document([keyed]))).rejects.toThrow(/其他地方修改/);
 expect(writable.abort).toHaveBeenCalledOnce();
 expect(writable.write).not.toHaveBeenCalled();
});

it('keeps an uneditable tree row tied to its event signature',()=>{
 const unsafe={...legacy,editor_mode:'tree',condition_tree:{kind:'leaf',left:'target',operator:'>',right:'3'},utterances:[null]};
 const local=open([unsafe]),[event]=local.snapshot.events;
 expect(()=>writeTemplateDocument(local,[{kind:'event',action:'put',id:event.id,value:{...event,parameters:[]}}])).toThrow(/引用/);
});

it('rejects an event parameter category change that would orphan an existing entity condition',()=>{
 const event={...legacyEvent,parameters:[{id:'card',key:'target',name:'目标',type:'entity',entity_categories:['heroes']}]};
 const row={...legacy,conditions:[{parameter_key:'target',operator:'eq',value:'白起'}]};
 const options={entities:[{id:'hero',name:'白起',category:'heroes'}]};
 const local=parseTemplateFile(JSON.stringify({...document([row]),events:[event]}),options,'edit');
 const old=local.snapshot.events[0];
 const equipment={...old,parameters:[{...old.parameters[0],entity_categories:['equipment']}]};
 expect(()=>writeTemplateDocument(local,[{kind:'event',action:'put',id:old.id,value:equipment}],options)).toThrow(/target/);
});

it('does not merge an edited group into an equivalent group carrying an old unresolved line',()=>{
 const stale={...legacy,id:'stale',utterances:['{unknown}']};
 const local=open([legacy,stale]),[group]=local.snapshot.groups;
 const merged=new Map<string,string>();
 const output=writeTemplateDocument(local,[{kind:'group',action:'put',id:group.id,value:{...group,utterances:[{...group.utterances[0],text:'更新。'}]}}],{},merged);
 expect(output.groups).toEqual([{...legacy,utterances:['更新。']},stale]);
 expect(merged.size).toBe(0);
});

it('recognizes runtime type changes when a nested comparison has a changed parameter on the right',()=>{
 const local=open([{...legacy,expression:'(1) < (target)'}]),[event]=local.snapshot.events;
 const value={...event,parameters:[{...event.parameters[0],type:'text' as const,dsl_type:'string'}]};
 expect(()=>writeTemplateDocument(local,[{kind:'event',action:'put',id:event.id,value}])).toThrow(/target/);
});

it('updates an event signature without replacing unrelated embedded parameter declarations',()=>{
 const extra={id:'extra',key:'other',name:'另一参数',type:'text'};
 const source={...document([legacy]),events:[{...legacyEvent,parameters:[...legacyEvent.parameters,extra]}],condition_catalog:{
  events:{购买:{parameters:{target:'int',other:'旧目录类型'},extension:'保留'}},types:{},roots:{},aliases:{},operations:{},
 }};
 const local=parseTemplateFile(JSON.stringify(source),{},'edit'),[event]=local.snapshot.events;
 const output=writeTemplateDocument(local,[{kind:'event',action:'put',id:event.id,value:{...event,
  parameters:[{...event.parameters[0],type:'text',dsl_type:'string'},event.parameters[1]]}}]);
 expect(output.condition_catalog).toEqual({...source.condition_catalog,
  events:{购买:{parameters:{target:'string',other:'旧目录类型'},extension:'保留'}}});
});

it('rejects invalid new event fields even if no group uses the event',()=>{
 const local=open([]),[event]=local.snapshot.events;
 const put=(value:typeof event)=>writeTemplateDocument(local,[{kind:'event',action:'put',id:event.id,value}]);
 expect(()=>put({...event,category:' '})).toThrow(/分类/);
 expect(()=>put({...event,parameters:[{...event.parameters[0],key:'非法键'}]})).toThrow(/参数/);
 expect(()=>put({...event,parameters:[{...event.parameters[0],min:9,max:1}]})).toThrow(/范围/);
 expect(()=>put({...event,parameters:[{...event.parameters[0],dsl_type:'not-a-type'}]})).toThrow(/类型/);
});

it('submits local event settings without revalidating an unchanged old parameter or assigning a category',()=>{
 const event={...legacyEvent,parameters:[{...legacyEvent.parameters[0],key:'旧键',min:6,max:1}]};
 const local=parseTemplateFile(JSON.stringify({...document([legacy]),events:[event]}),{},'edit');
 const [old]=local.snapshot.events;
 const draft={...old,parameters:[{...old.parameters[0],name:'新显示名'}]};
 const changes=prepareTemplateSettingsChanges([old],[draft],true);
 expect(writeTemplateDocument(local,changes).events).toEqual([{...event,parameters:[{...event.parameters[0],name:'新显示名'}]}]);
 expect(()=>prepareTemplateSettingsChanges([old],[draft],false)).toThrow(/参数/);
});

it('keeps an unknown old audit status during ordinary editing and validates explicit review updates',()=>{
 const stale={...legacy,review_status:'旧审核标记',reviewed_by:'原复核人',reviewed_at:'原时间'};
 const local=open([stale]),[group]=local.snapshot.groups;
 const edited=reviewLocalGroup({...group,utterances:[{...group.utterances[0],text:'更新。'}]},'编写者','edit',undefined,group);
 const stored=writeTemplateDocument(local,[{kind:'group',action:'put',id:group.id,value:edited}]);
 expect(stored.groups).toEqual([{...stale,last_modified_by:{kind:'user',username:'编写者'},utterances:['更新。']}]);
 expect(writeLocalReviewStatus(local,{...group,review_status:'needs_revision',reviewed_by:undefined,reviewed_at:undefined}).groups)
  .toEqual([{...legacy,review_status:'needs_revision'}]);
 expect(()=>writeLocalReviewStatus(local,{...group,review_status:'另一个错误' as typeof group.review_status})).toThrow(/审核状态/);
});

it('diagnoses whitespace scope names while preserving them during unrelated editing',()=>{
 for(const scope of [{player:'   '},{lineup:'   '}]){
  const stale={...legacy,scope};
  expect(parseTemplateFile(JSON.stringify(document([stale]))).groupErrors[0]?.message).toMatch(/适用范围/);
  expect(()=>previewTemplateFileExport(document([stale]),'','new')).toThrow(/适用范围/);
  const local=open([stale]),[group]=local.snapshot.groups;
  expect(local.groupDiagnostics).toMatchObject([{groupId:'legacy',field:'scope'}]);
  expect(writeTemplateDocument(local,[{kind:'group',action:'put',id:group.id,value:{...group,name:'新名'}}]).groups)
   .toEqual([{...stale,name:'新名'}]);
 }
});

it('rejects a tree predicate whose input stops being boolean',()=>{
 const event={...legacyEvent,parameters:[{...legacyEvent.parameters[0],type:'boolean',dsl_type:'bool'}]};
 const row={...legacy,expression:'target',editor_mode:'tree',condition_tree:{kind:'leaf',left:'target',operator:'',right:''}};
 const local=parseTemplateFile(JSON.stringify({...document([row]),events:[event]}),{},'edit');
 const [old]=local.snapshot.events;
 const value={...old,parameters:[{...old.parameters[0],type:'number' as const,dsl_type:'int'}]};
 expect(()=>writeTemplateDocument(local,[{kind:'event',action:'put',id:old.id,value}])).toThrow(/target/);
});

it('rejects a new unresolved right operand in a tree condition',()=>{
 const local=open([legacy]),[group]=local.snapshot.groups;
 const value={...group,editor_mode:'tree' as const,expression:'target > missing',
  condition_tree:{kind:'leaf' as const,left:'target',operator:'>',right:'missing'}};
 expect(()=>writeTemplateDocument(local,[{kind:'group',action:'put',id:group.id,value}])).toThrow(/missing/);
});

it('rejects newly authored literal inputs that cannot produce a valid condition',()=>{
 const local=open([legacy]),[group]=local.snapshot.groups;
 for(const expression of ['1 > "bad"','1','1 is 2']){
  const value={...group,expression};
  expect(()=>writeTemplateDocument(local,[{kind:'group',action:'put',id:group.id,value}])).toThrow(/条件/);
 }
});

it('preserves the unresolved old leaf when another tree leaf and its derived text change',()=>{
 const stale={kind:'leaf' as const,left:'missing',operator:'>',right:'0'};
 const valid={kind:'leaf' as const,left:'target',operator:'>',right:'2'};
 const row={...legacy,editor_mode:'tree',expression:'(missing > 0 and target > 2)',
  effective_expression:'(missing > 0 and target > 2)',condition_tree:{kind:'all',children:[stale,valid]}};
 const local=open([row]),[group]=local.snapshot.groups;
 const value={...group,expression:'(missing > 0 and target > 3)',condition_tree:{kind:'all' as const,children:[stale,{...valid,right:'3'}]}};
 expect(writeTemplateDocument(local,[{kind:'group',action:'put',id:group.id,value}]).groups)
  .toEqual([{...row,condition_tree:value.condition_tree,expression:value.expression,effective_expression:value.expression}]);
});

it('rejects JSON literals that cannot satisfy the selected comparison',()=>{
 const local=open([legacy]),[group]=local.snapshot.groups;
 const put=(value:typeof group)=>writeTemplateDocument(local,[{kind:'group',action:'put',id:group.id,value}]);
 for(const expression of ['target > {}','1 > []','target > [null]']){
  expect(()=>put({...group,expression})).toThrow(/条件/);
 }
 expect(()=>put({...group,editor_mode:'tree',expression:'target > {}',
  condition_tree:{kind:'leaf',left:'target',operator:'>',right:'{}'}})).toThrow(/条件/);
 expect(put({...group,expression:'target in []'}).groups[0]).toMatchObject({expression:'target in []'});
});

it('does not store a generated legacy group ID when auto-merge is enabled for an ordinary utterance edit',()=>{
 const {id:_,...row}=legacy;
 const local=open([row]),[group]=local.snapshot.groups;
 const put=(value:typeof group)=>writeTemplateDocument(local,[{kind:'group',action:'put',id:group.id,value}],{},new Map());
 expect(put({...group,utterances:[{...group.utterances[0],text:'更新。'}]}).groups).toEqual([{...row,utterances:['更新。']}]);
 expect(put({...group,name:'新名'}).groups[0]).toMatchObject({id:group.id,name:'新名'});
});

it('rejects undeclared entity literal fields and retains an unrelated old literal',()=>{
 const event={...legacyEvent,parameters:[{...legacyEvent.parameters[0],type:'entity',dsl_type:'英雄'}]};
 const valid='target is {"类型":"英雄","名称":"白起","等级":1}';
 const invalid='target is {"类型":"英雄","名称":"白起","未知字段":1}';
 const stale={...legacy,id:'stale',expression:invalid};
 const local=parseTemplateFile(JSON.stringify({...document([legacy,stale]),events:[event]}),{},'edit');
 const [group,old]=local.snapshot.groups;
 const put=(value:typeof group)=>writeTemplateDocument(local,[{kind:'group',action:'put',id:value.id,value}]);
 expect(()=>put({...group,expression:invalid})).toThrow(/条件/);
 expect(put({...group,expression:valid}).groups[0]).toMatchObject({expression:valid});
 expect(local.groupDiagnostics).toMatchObject([{groupId:'stale',field:'expression'}]);
 expect(put({...old,name:'改名'}).groups[1]).toEqual({...stale,name:'改名'});
});
