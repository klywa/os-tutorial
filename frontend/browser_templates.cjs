// Real browser acceptance against a disposable server; npm run build first.
const {spawn}=require('node:child_process');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'C:/Users/klywa/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const root=process.cwd(),artifacts=path.join(root,'temp/template-library-browser');fs.mkdirSync(artifacts,{recursive:true});
const fixture=spawn(path.join(root,'.wxq-runtime/Scripts/python.exe'),['-u','frontend/browser_templates_fixture.py'],{cwd:root,windowsHide:true,env:{...process.env,PYTHONUTF8:'1'}});
let browser,page;const errors=[];
(async()=>{
 const info=await new Promise((resolve,reject)=>{let output='';const timeout=setTimeout(()=>reject(Error('fixture startup '+output)),30000);fixture.stdout.on('data',chunk=>{output+=chunk;try{const data=JSON.parse(output.split('\n')[0]);clearTimeout(timeout);resolve(data);}catch{}});fixture.stderr.on('data',chunk=>process.stderr.write(chunk));fixture.on('exit',code=>{if(code)reject(Error('fixture exit '+code));});});
 const base='http://127.0.0.1:'+info.port;
 browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||'C:/Users/klywa/AppData/Local/ms-playwright/chromium-1234/chrome-win64/chrome.exe'});
 page=await browser.newPage({viewport:{width:1520,height:1000}});page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept());
 await page.addInitScript(()=>{window.__jsonCopies=[];window.__denyJsonCopy=false;Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{if(window.__denyJsonCopy)throw Error('denied');window.__jsonCopies.push(text);}}});});
 await page.goto(base+'/admin');await page.getByLabel('用户名',{exact:true}).fill('reviewer');await page.getByLabel('密码',{exact:true}).fill('fixture');await page.getByRole('button',{name:'登录',exact:true}).click();
 const warning=page.getByRole('dialog',{name:'模板关联资料有变化'});await warning.waitFor();await warning.getByRole('button',{name:'已知晓，稍后检查'}).click();await warning.waitFor({state:'hidden'});
 if(process.env.WXQ_TEST_TEMPLATE_FILTERS_ONLY){
  await page.route(/\/api\/templates(?:\?.*)?$/,async route=>{
   if(route.request().method()!=='GET')return route.continue();
   const response=await route.fetch(),snapshot=await response.json();
   const example=snapshot.groups?.find(group=>group.id==='hero_example');
   if(!example)return route.fulfill({response,json:snapshot});
   snapshot.scope_names={...snapshot.scope_names,'search-a':'测试阵容甲','search-b':'测试阵容乙','search-player':'测试棋手'};
   snapshot.groups.push({...example,id:'search-a',name:'验收阵容模板甲',scope:{...example.scope,lineup_note_id:'search-a'}},
    {...example,id:'search-b',name:'验收阵容模板乙',scope:{...example.scope,lineup_note_id:'search-b'}},
    {...example,id:'search-player',name:'验收专属模板',scope:{player_id:'search-player',lineup_note_id:'search-a'}});
   await route.fulfill({response,json:snapshot});
  });
 }
 await page.getByRole('button',{name:'模板库',exact:true}).click();await page.getByRole('article',{name:'关键英雄购买提醒',exact:true}).waitFor();
 const navigation=await page.getByRole('navigation',{name:'主要导航'}).getByRole('button').allTextContents();assert(navigation.indexOf('全部笔记')<navigation.indexOf('模板库')&&navigation.indexOf('模板库')<navigation.indexOf('看板'));
 const search=page.getByLabel('搜索模板');
 if(process.env.WXQ_TEST_TEMPLATE_FILTERS_ONLY){
  const trigger=page.getByRole('button',{name:/^筛选/});
  const filters=page.getByRole('dialog',{name:'筛选',exact:true});
  const action=page.getByLabel('搜索动作参数');
  await page.getByRole('button',{name:'按阵容',exact:true}).click();
  const playerTab=page.getByRole('group',{name:'阵容棋手',exact:true}).getByRole('button',{name:'测试棋手',exact:true});
  await playerTab.click();
  assert.equal(await playerTab.getAttribute('aria-pressed'),'true');
  await page.getByRole('button',{name:'按事件',exact:true}).click();
  await search.fill('关键英雄购买提醒');
  await trigger.click();
  await filters.waitFor({timeout:3000});
  const box=await filters.boundingBox();
  assert(Math.abs(box.x+box.width/2-760)<2&&Math.abs(box.y+box.height/2-500)<2,'filters open in a centered dialog');
  await filters.getByLabel('搜索事件类型').fill('选择英雄牌');
  await filters.getByRole('checkbox',{name:'选择英雄牌',exact:true}).check();
  await filters.getByRole('button',{name:'关闭筛选',exact:true}).click();
  assert(await trigger.evaluate(button=>document.activeElement===button));
  await page.getByRole('button',{name:'按阵容',exact:true}).click();
  assert.equal(await search.inputValue(),'关键英雄购买提醒');
  const sidebar=page.getByRole('complementary',{name:'阵容列表'});
  await sidebar.getByRole('button',{name:'未限定阵容',exact:true}).waitFor();
  await action.fill(info.hero);
  await sidebar.getByRole('button',{name:'未限定阵容',exact:true}).waitFor();
  await action.fill('不可能命中的动作参数');
  await sidebar.getByText('没有符合条件的阵容。',{exact:true}).waitFor();
  assert.equal(await sidebar.getByRole('button').count(),0);
  await page.getByRole('button',{name:'按实体',exact:true}).click();
  assert.equal(await action.inputValue(),'不可能命中的动作参数');
  await action.fill('');
  await trigger.click();
  assert(await filters.getByRole('checkbox',{name:'选择英雄牌',exact:true}).isChecked());
  await filters.getByRole('button',{name:'清空筛选',exact:true}).click();
  await page.keyboard.press('Tab');
  assert(await filters.evaluate(dialog=>dialog.contains(document.activeElement)),'focus stays inside after clearing filters');
  await page.keyboard.press('Escape');
  await filters.waitFor({state:'hidden'});
  assert.equal(await search.inputValue(),'关键英雄购买提醒');
  await page.setViewportSize({width:420,height:650});
  await trigger.click();
  await filters.waitFor();
  const mobile=await filters.boundingBox();
  assert(mobile.x>0&&mobile.x+mobile.width<420&&mobile.y>0&&mobile.y+mobile.height<650,'mobile dialog fits inside the viewport');
  await page.keyboard.press('Escape');
  await page.setViewportSize({width:1520,height:1000});
  await page.getByRole('button',{name:'按阵容',exact:true}).click();
  await search.fill('验收阵容模板');
  const first=sidebar.getByRole('button',{name:'测试阵容甲',exact:true});
  const second=sidebar.getByRole('button',{name:'测试阵容乙',exact:true});
  await second.click({timeout:3000});
  await search.fill('验收阵容模板甲');
  await second.waitFor({state:'hidden'});
  assert.equal(await first.getAttribute('aria-pressed'),'true');
  await search.fill('验收阵容模板');
  await second.waitFor();
  assert.equal(await first.getAttribute('aria-pressed'),'true','keep the displayed lineup when it still matches');
  assert.deepEqual(errors,[]);
  console.log('Shared template search and filter dialog passed');
  return;
 }
 const eventDirectory=page.getByRole('complementary',{name:'事件分类'});
 const activeEvent=eventDirectory.getByRole('button',{name:/^解释为何选择英雄牌/});
 await activeEvent.click();
 await search.fill('关键英雄购买提醒');
 await page.setViewportSize({width:1520,height:520});
 const visibleList=page.locator('.template-group-list');
 const initialScroll=await visibleList.evaluate(el=>{el.scrollTop=32;return el.scrollTop;});
 assert(initialScroll>0,'the fixture can verify a nonzero scroll position');
 await page.getByRole('button',{name:'＋ 新建模板组',exact:true}).click();
 const createDialog=page.getByRole('dialog',{name:'新建模板组',exact:true});
 const draftCard=createDialog.getByRole('article',{name:'模板组草稿',exact:true});
 await draftCard.waitFor({timeout:3000});
 const draftEvent=draftCard.getByLabel('触发事件'),draftText=draftCard.getByRole('textbox',{name:'话术 1',exact:true});
 assert(await draftEvent.evaluate(el=>el===document.activeElement));
 assert.equal(await draftCard.getByRole('textbox',{name:'模板组名称'}).count(),0);
 const readSlots=card=>Array.from(card.querySelector('.template-group-body').children).map(slot=>{
  const {paddingTop,paddingRight,paddingBottom,paddingLeft}=getComputedStyle(slot);
  return {width:slot.getBoundingClientRect().width/slot.parentElement.getBoundingClientRect().width,
   padding:[paddingTop,paddingRight,paddingBottom,paddingLeft]};
 });
 const draftSlots=await draftCard.evaluate(readSlots);
 const readCardStructure=card=>Array.from(card.querySelectorAll(
  ':scope > header .template-card-title, :scope > header .template-title-controls, :scope > header .template-scope, .template-group-body > section, .template-utterance-heading'
 )).map(node=>node.classList[0]);
 const draftStructure=await draftCard.evaluate(readCardStructure);
 assert.deepEqual(draftStructure,[
  'template-card-title','template-title-controls','template-scope','template-read-conditions','template-read-utterances','template-utterance-heading',
 ]);
 await draftCard.locator('.template-card-title .template-action-badge').waitFor();
 const creationLayout=await createDialog.evaluate(dialog=>{
  const bounds=element=>element.getBoundingClientRect();
  const card=dialog.querySelector('.template-new-group');
  const conditions=Array.from(card.querySelectorAll('h3')).find(heading=>heading.textContent==='触发条件');
  const utterance=card.querySelector('textarea[aria-label="话术 1"]');
  const description=card.querySelector('.template-create-explanation');
  const dock=dialog.querySelector('.card-dock');
  return {conditionRight:bounds(conditions).right,conditionTop:bounds(conditions).top,utteranceLeft:bounds(utterance).left,utteranceTop:bounds(utterance).top,
   dockLeft:dock&&bounds(dock).left,cardRight:bounds(card).right,descriptionOpen:description?.open,
   save:bounds(dialog.querySelector('footer button.primary')).bottom,height:innerHeight};
 });
 assert(creationLayout.conditionRight<creationLayout.utteranceLeft&&creationLayout.cardRight<creationLayout.dockLeft,'creation uses the template detail columns and card dock');
 assert.equal(creationLayout.descriptionOpen,false,'supporting notes start collapsed');
 assert(Math.max(creationLayout.conditionTop,creationLayout.utteranceTop)<creationLayout.save&&creationLayout.save<=creationLayout.height,'conditions, utterance and save are in the opening viewport');
 await draftCard.getByLabel('触发事件').selectOption({label:'解释为何购买英雄'});
 await draftText.fill('这条新模板应出现在购买英雄事件中。');
 await page.route(/\/api\/templates\/changes(?:\?|$)/,route=>route.fulfill({status:503,json:{error:'模拟新建写入失败'}}),{times:1});
 await createDialog.getByRole('button',{name:'保存模板',exact:true}).click();
 await createDialog.getByRole('alert').filter({hasText:'模拟新建写入失败'}).waitFor();
 await draftCard.getByRole('heading',{name:'解释为何购买英雄',exact:true}).waitFor();
 assert.equal(await draftText.inputValue(),'这条新模板应出现在购买英雄事件中。');
 await createDialog.getByRole('button',{name:'保存模板',exact:true}).click();
 await createDialog.waitFor({state:'hidden'});
 assert.equal(await search.inputValue(),'关键英雄购买提醒');
 assert.equal(await activeEvent.getAttribute('aria-pressed'),'true');
 assert.equal(await visibleList.evaluate(el=>el.scrollTop),initialScroll);
 await page.getByRole('button',{name:'查看新模板组',exact:true}).click();
 const createdDetail=page.getByRole('dialog',{name:'解释为何购买英雄 · 模板详情',exact:true});
 const finishedSlots=await createdDetail.getByRole('article',{name:'解释为何购买英雄',exact:true}).evaluate(readSlots);
 assert.deepEqual(await createdDetail.getByRole('article',{name:'解释为何购买英雄',exact:true}).evaluate(readCardStructure),draftStructure);
 assert.equal(draftSlots.length,finishedSlots.length);
 for(const [index,draft] of draftSlots.entries()){
  assert(Math.abs(draft.width-finishedSlots[index].width)<.002,'draft and finished slots use the same column widths');
  assert.deepEqual(draft.padding,finishedSlots[index].padding);
 }
 await createdDetail.getByRole('button',{name:'关闭模板详情',exact:true}).click();
 assert.equal(await search.inputValue(),'关键英雄购买提醒');
 assert.equal(await visibleList.evaluate(el=>el.scrollTop),initialScroll);
 await page.setViewportSize({width:1520,height:1000});
 await page.getByRole('button',{name:'＋ 新建模板组',exact:true}).click();
 await draftText.fill('应丢弃的模板草稿');
 await createDialog.getByRole('button',{name:'取消',exact:true}).click();
 await createDialog.waitFor({state:'hidden'});
 assert(!(await page.evaluate(async()=> (await (await fetch('/api/templates')).json()).groups)).some(group=>group.name==='应丢弃的模板草稿'));
 await search.fill('');
 await eventDirectory.getByRole('button',{name:/^解释为何购买英雄/}).click();
 const categorizedCard=page.getByRole('article',{name:'解释为何购买英雄',exact:true});
 await categorizedCard.getByRole('button',{name:'删除模板解释为何购买英雄',exact:true}).click();
 await categorizedCard.waitFor({state:'hidden'});
 await eventDirectory.getByRole('button',{name:/^全部事件/}).click();
 if(process.env.WXQ_TEST_TEMPLATE_CREATE_ONLY){
  await loginAs('alice');
  await page.getByRole('button',{name:'＋ 新建模板组',exact:true}).click();
  await draftText.fill('这条话术应进入提案审核。');
  await createDialog.getByRole('button',{name:'提交修改提案',exact:true}).click();
  await createDialog.waitFor({state:'hidden'});
  await page.locator('.template-notice').filter({hasText:'修改已提交，待审核。'}).waitFor();
  assert.equal(await page.getByRole('button',{name:'查看新模板组',exact:true}).count(),0);
  assert(!(await page.evaluate(async()=> (await (await fetch('/api/templates')).json()).groups)).some(group=>group.utterances.some(row=>row.text==='这条话术应进入提案审核。')));

  await loginAs('reviewer');
  await page.evaluate(()=>{
   let raw=JSON.stringify({kind:'speech-template-library',schema_version:3,events:[],groups:[]});
   window.readCreationFixtureFile=()=>JSON.parse(raw);
   window.seedKeyedCreationFixture=()=>{
    const doc=JSON.parse(raw);
    doc.groups=[{id:'keyed-creation-fixture',name:'购买英雄样例',event_name:'解释为何购买英雄',
     version:['S1'],mode:['万象大赛'],syntax_version:'0.5',extra_key:'*',expression:'',
     utterances:[{id:'keyed-creation-line',text:'检查当前商店。'}]}];
    raw=JSON.stringify(doc);
   };
   const name='空白模板库.json';
   const handle={kind:'file',name,getFile:async()=>new File([raw],name),createWritable:async()=>{
    let next;
    return {write:async value=>{next=value;},close:async()=>{raw=next;},abort:async()=>{}};
   }};
   window.showDirectoryPicker=async()=>({kind:'directory',name:'模板目录',async *values(){yield handle;}});
  });
  await page.getByRole('group',{name:'内容来源'}).getByRole('button',{name:'文件',exact:true}).click();
  await page.getByRole('button',{name:'选择模板文件夹',exact:true}).click();
  await page.getByRole('dialog',{name:'选择模板文件',exact:true}).getByRole('button',{name:'打开主库',exact:true}).click();
  await page.getByRole('button',{name:'＋ 新建模板组',exact:true}).click();
  await draftText.fill('补充事件后保留这条话术。');
  const settingsDialog=page.getByRole('dialog',{name:'事件与参数设置',exact:true});
  const eventSettings=draftCard.getByRole('button',{name:'事件与参数',exact:true});
  await eventSettings.click();
  await settingsDialog.waitFor();
  await page.keyboard.press('Escape');
  await settingsDialog.waitFor({state:'hidden'});
 assert.equal(await draftText.inputValue(),'补充事件后保留这条话术。');
  await eventSettings.click();
  await settingsDialog.getByRole('button',{name:'＋ 添加事件',exact:true}).click();
  await settingsDialog.getByLabel('事件名称').fill('解释为何购买英雄');
  await settingsDialog.getByRole('button',{name:'保存设置',exact:true}).click();
  await settingsDialog.waitFor({state:'hidden'});
  assert.equal(await draftText.inputValue(),'补充事件后保留这条话术。');
  await draftCard.getByLabel('触发事件').selectOption({label:'解释为何购买英雄'});
  await createDialog.getByRole('button',{name:'保存模板',exact:true}).click();
  await createDialog.waitFor({state:'hidden'});
  const localDocument=await page.evaluate(()=>window.readCreationFixtureFile());
  assert(localDocument.groups.some(group=>group.name==='解释为何购买英雄'&&group.event_name==='解释为何购买英雄'));
  await page.getByRole('button',{name:'查看新模板组',exact:true}).click();
  const localDetail=page.getByRole('dialog',{name:'解释为何购买英雄 · 模板详情',exact:true});
  await localDetail.getByRole('article',{name:'解释为何购买英雄',exact:true}).waitFor();
  await localDetail.getByRole('button',{name:'关闭模板详情',exact:true}).click();
  await page.evaluate(()=>window.seedKeyedCreationFixture());
  await page.getByRole('button',{name:'重新读取模板文件',exact:true}).click();
  await page.getByText('检查当前商店。',{exact:true}).waitFor();
  await page.getByRole('button',{name:'＋ 新建模板组',exact:true}).click();
  await draftCard.getByLabel('条件表达式').waitFor();
  await page.screenshot({path:path.join(artifacts,'create-template-card.png')});
  const longCondition=Array.from({length:18},(_,index)=>'我方.等级 >= '+index).join(' and\n');
  const longSpeech=Array.from({length:18},(_,index)=>'第 '+index+' 条，检查当前回合安排。').join('\n');
  await draftCard.getByLabel('条件表达式').fill(longCondition);
  await draftText.fill(longSpeech);
  for(const field of [draftCard.getByLabel('条件表达式'),draftText]){
   const fits=await field.evaluate(el=>el.scrollHeight<=el.clientHeight+1);
   assert(fits,'draft fields grow to show all lines without an inner scrollbar');
  }
  await draftCard.getByLabel('条件表达式').fill('');
  await draftText.fill('');
  await page.setViewportSize({width:420,height:860});
  assert(await createDialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'the card layout fits a narrow viewport');
  await page.setViewportSize({width:1520,height:1000});
  const generatedName='解释为何购买'+info.hero;
  await draftCard.getByLabel('额外信息键').fill(info.hero);
  const versions=draftCard.getByRole('group',{name:'版本',exact:true});
  const modes=draftCard.getByRole('group',{name:'模式',exact:true});
  assert.equal(await versions.getByRole('checkbox',{name:'S1',exact:true}).isChecked({timeout:3000}),true);
  await versions.getByRole('checkbox',{name:'S2',exact:true}).check();
  await modes.getByRole('checkbox',{name:'万象速决',exact:true}).check();
  await draftCard.getByRole('heading',{name:generatedName,exact:true}).waitFor();
  const linkedCards=draftCard.getByLabel('关联卡牌',{exact:true});
  await linkedCards.getByText(info.hero,{exact:true}).first().waitFor();
  await draftCard.getByLabel('条件表达式').fill('any(我方.场上英雄列表, .名称 == "曹操")');
  await linkedCards.getByText('曹操',{exact:true}).first().waitFor();
  await draftText.fill('自动识别条件和参数中的关联卡牌。');
  await page.screenshot({path:path.join(artifacts,'create-template-card.png')});
  await createDialog.getByRole('button',{name:'保存模板',exact:true}).click();
  await createDialog.waitFor({state:'hidden'});
  const keyedDocument=await page.evaluate(()=>window.readCreationFixtureFile());
  const saved=keyedDocument.groups.find(group=>group.name===generatedName);
  assert(saved);
  assert.deepEqual(saved.version,['S1','S2']);
  assert.deepEqual(saved.mode,['万象大赛','万象速决']);
  assert.deepEqual([...new Set(saved.related_entities.map(ref=>ref.名称))].sort(),[info.hero,'曹操'].sort());
  assert.deepEqual(errors,[]);
  console.log('模板组新建浏览器验收通过（数据库归类、失败重试、取消、提案、空库文件和草稿保留）');
  return;
 }
 await page.getByLabel('搜索模板').fill(info.hero+'，前期');assert.equal(await page.locator('.template-group').count(),1);
 await page.getByLabel('搜索模板').fill('不可能命中，前期');await page.getByText('没有符合筛选的模板组。',{exact:true}).waitFor();
 await page.getByLabel('搜索模板').press('Enter');await page.getByLabel('搜索模板').fill('');await page.getByRole('button',{name:'已检查，无需修改',exact:true}).click();await page.getByText('关联资料已变化，待检查',{exact:true}).waitFor({state:'hidden'});
 const heroGroup=page.getByRole('article',{name:'关键英雄购买提醒',exact:true});
 let rejectExport=true;await page.route(base+'/api/templates/export?group_ids=hero_example',route=>{if(rejectExport){rejectExport=false;return route.fulfill({status:503,json:{error:'模拟导出读取失败'}});}return route.continue();});
 await heroGroup.getByRole('button',{name:'导出json：关键英雄购买提醒',exact:true}).click();const jsonDialog=page.getByRole('dialog',{name:'导出模板组 JSON',exact:true});
 await jsonDialog.getByRole('alert').filter({hasText:'模拟导出读取失败'}).waitFor();await jsonDialog.getByRole('button',{name:'重新加载',exact:true}).click();
 const jsonCode=jsonDialog.getByRole('textbox',{name:'模板组 JSON',exact:true});await jsonCode.waitFor();const singleCode=await jsonCode.inputValue(),single=JSON.parse(singleCode);assert.equal(single.kind,'speech-template-library');assert.equal(single.schema_version,3);assert(single.groups[0].utterances.every(u=>typeof u==='string'));assert(single.groups[0].conditions.every(c=>!('id' in c)));assert((single.groups[0].related_entities??[]).every(ref=>ref.名称&&ref.类型&&!ref.id));assert.equal(typeof single.groups[0].conditions.find(c=>c.parameter_key==='hero').value,'string');assert.equal(single.groups.length,1);assert.equal(single.groups[0].name,'关键英雄购买提醒');assert.equal(single.events.length,1);assert.equal(single.events[0].name,single.groups[0].event_name);assert(!singleCode.includes('baselines'));assert(await jsonCode.getAttribute('readonly')!==null);
 await jsonDialog.getByRole('button',{name:'一键复制',exact:true}).click();await jsonDialog.getByRole('status').filter({hasText:'JSON 已复制'}).waitFor();assert.equal(await page.evaluate(()=>window.__jsonCopies[0]),singleCode);
 await page.screenshot({path:path.join(artifacts,'group-json.png'),fullPage:true});
 await page.evaluate(()=>window.__denyJsonCopy=true);await jsonDialog.getByRole('button',{name:'一键复制',exact:true}).click();await jsonDialog.getByRole('status').filter({hasText:'复制失败'}).waitFor();assert(await jsonCode.evaluate(el=>document.activeElement===el&&el.selectionStart===0&&el.selectionEnd===el.value.length));await page.evaluate(()=>window.__denyJsonCopy=false);
 await jsonDialog.getByRole('button',{name:'关闭',exact:true}).click();await jsonDialog.waitFor({state:'hidden'});
 const geometry=await heroGroup.locator('.template-group-body').evaluate(el=>{const left=el.querySelector('.template-read-conditions');return {body:el.getBoundingClientRect().width,left:left.getBoundingClientRect().width,max:getComputedStyle(left).maxHeight};});
 assert(Math.abs(geometry.left/geometry.body-1/3)<.01,'conditions occupy one third');assert.equal(geometry.max,'none');assert.equal(await heroGroup.locator('.template-read-conditions .template-chips').count(),1);
 await heroGroup.getByRole('button',{name:'编辑话术1',exact:true}).click();
 const inlineText=heroGroup.getByRole('textbox',{name:'修改话术内容',exact:true});await inlineText.fill('逐条编辑后的话术。');
 assert(await page.getByLabel('搜索模板').isDisabled(),'filters must not discard an active utterance draft');
 let rejectInline=true;await page.route(base+'/api/templates/changes',route=>{if(rejectInline){rejectInline=false;return route.fulfill({status:409,json:{error:'模拟并发修改，请重试'}});}return route.continue();});
 await heroGroup.getByRole('button',{name:'保存话术',exact:true}).click();await heroGroup.getByRole('alert').filter({hasText:'模拟并发修改'}).waitFor();assert.equal(await inlineText.inputValue(),'逐条编辑后的话术。');
 await heroGroup.getByRole('button',{name:'保存话术',exact:true}).click();await inlineText.waitFor({state:'hidden'});await heroGroup.getByText('逐条编辑后的话术。',{exact:true}).waitFor();
 await heroGroup.getByRole('button',{name:'＋ 新增话术',exact:true}).click();await heroGroup.getByRole('textbox',{name:'新增话术内容',exact:true}).fill('新增一条独立话术。');await heroGroup.getByRole('button',{name:'保存话术',exact:true}).click();await heroGroup.getByText('新增一条独立话术。',{exact:true}).waitFor();
 await heroGroup.getByRole('button',{name:'删除话术3',exact:true}).click();await heroGroup.getByText('新增一条独立话术。',{exact:true}).waitFor({state:'hidden'});
 assert(await page.getByRole('article',{name:'战前检查提醒',exact:true}).getByRole('button',{name:'删除话术1',exact:true}).isDisabled(),'final utterance cannot be deleted');
 // A long condition expands the card and remains fully readable.
 await page.evaluate(async()=>{const state=await (await fetch('/api/templates')).json(),g=state.groups.find(g=>g.id==='hero_example');g.editor_mode='text';g.conditions=[];g.expression=Array.from({length:12},(_,i)=>'situation is '+JSON.stringify('局面条件 '+(i+1)+'：需要同时核对的说明')).join(' and\n');const response=await fetch('/api/templates/changes',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:state.revision,changes:[{kind:'group',action:'put',id:g.id,value:g}]})});if(!response.ok)throw Error('scroll fixture update failed');});
 await page.getByRole('button',{name:'刷新模板库',exact:true}).click();await heroGroup.locator('.template-read-conditions .rule-expression').filter({hasText:'局面条件 12：需要同时核对的说明'}).waitFor({state:'attached'});
 const layout=await heroGroup.locator('.template-read-conditions').evaluate(el=>{
  const panel=el.getBoundingClientRect();
  const expression=el.querySelector('.rule-expression').getBoundingClientRect();
  return {height:panel.height,overflows:el.scrollHeight>el.clientHeight || el.scrollWidth>el.clientWidth,expressionVisible:expression.bottom<=panel.bottom};
 });
 assert(layout.height>240 && !layout.overflows && layout.expressionVisible,'long conditions grow the card without internal scrolling');
  await page.screenshot({path:path.join(artifacts,'desktop.png'),fullPage:true});
 await page.getByRole('button',{name:'＋ 新建模板组',exact:true}).click();let editor=page.getByRole('dialog',{name:'新建模板组',exact:true});assert.equal(await editor.getByLabel('手动补充关联实体').count(),0);assert.equal(await editor.getByText('待确认：',{exact:true}).count(),0);await editor.getByLabel('触发事件').selectOption('hero_select');await editor.getByRole('textbox',{name:'话术 1',exact:true}).fill('检查当前回合安排。');await editor.getByRole('button',{name:'保存模板',exact:true}).click();await editor.waitFor({state:'hidden'});await page.getByRole('article',{name:'解释为何选择英雄牌',exact:true}).waitFor();
 // New event parameters can be defined and used without leaving the group editor.
 const createdGroup=page.getByRole('article',{name:'解释为何选择英雄牌',exact:true});await createdGroup.getByRole('button',{name:'编辑模板解释为何选择英雄牌',exact:true}).click();editor=page.getByRole('dialog',{name:'编辑模板',exact:true});
 await editor.getByRole('button',{name:'＋ 新增事件参数',exact:true}).click();
 let parameterForm=editor.getByRole('group',{name:'新增事件参数',exact:true});await parameterForm.getByRole('textbox',{name:'参数名称',exact:true}).fill('剩余金币');await parameterForm.getByRole('textbox',{name:'参数标识',exact:true}).fill('gold');await parameterForm.getByRole('combobox',{name:'参数类型',exact:true}).selectOption('number');
 await parameterForm.getByLabel('建议取值（可选，逗号分隔）',{exact:true}).fill('10,abc');await parameterForm.getByRole('button',{name:'添加并使用',exact:true}).click();await parameterForm.getByRole('alert').filter({hasText:'有效数字'}).waitFor();
 await parameterForm.getByLabel('建议取值（可选，逗号分隔）',{exact:true}).fill('10，20');await parameterForm.getByLabel('建议下限（可选）',{exact:true}).fill('0');await parameterForm.getByLabel('建议上限（可选）',{exact:true}).fill('100');await parameterForm.getByRole('button',{name:'添加并使用',exact:true}).click();await parameterForm.waitFor({state:'hidden'});
 assert.equal(await editor.getByRole('combobox',{name:'条件属性',exact:true}).inputValue(),'gold');await editor.getByRole('combobox',{name:'比较方式',exact:true}).selectOption('>=');await editor.getByRole('spinbutton',{name:'数值',exact:true}).fill('15');await editor.getByRole('textbox',{name:'话术 1',exact:true}).fill('剩余{gold}金币，检查当前回合安排。');
 let submitted;await page.route(base+'/api/templates/changes',route=>{submitted=route.request().postDataJSON();return route.continue();},{times:1});await editor.getByRole('button',{name:'保存模板',exact:true}).click();await editor.waitFor({state:'hidden'});assert.equal(submitted.changes.length,2);assert.equal(submitted.changes[0].kind,'event');assert.equal(submitted.changes[1].kind,'group');
 const afterParameter=await page.evaluate(async()=>await(await fetch('/api/templates')).json()),gold=afterParameter.events.find(e=>e.id==='hero_select').parameters.find(p=>p.key==='gold');assert.deepEqual(gold.suggestions,[10,20]);assert.equal(gold.type,'number');assert.equal(afterParameter.groups.find(g=>g.name==='解释为何选择英雄牌').expression,'gold >= 15');
 // Keep the last complete tree across a partial draft, a free-text save and a new editor session.
 await createdGroup.getByRole('button',{name:'编辑模板解释为何选择英雄牌',exact:true}).click();
 await editor.getByRole('button',{name:'＋ 添加条件',exact:true}).click();
 await editor.getByRole('button',{name:'文本编辑',exact:true}).click();
 await editor.getByRole('button',{name:'保留完整树稿并切换到文本',exact:true}).click();
 await editor.getByLabel('正式条件表达式').fill('gold >= 20');
 await editor.getByRole('button',{name:'保存模板',exact:true}).click();await editor.waitFor({state:'hidden'});
 await createdGroup.getByRole('button',{name:'编辑模板解释为何选择英雄牌',exact:true}).click();
 assert.equal(await editor.getByLabel('正式条件表达式').inputValue(),'gold >= 20');
 await editor.getByRole('button',{name:'可视化树',exact:true}).click();
 assert.deepEqual(await editor.locator('.rule-restore pre').allTextContents(),['gold >= 20','gold >= 15']);
 await editor.getByRole('button',{name:'确认恢复树稿',exact:true}).click();
 await editor.getByRole('button',{name:'保存模板',exact:true}).click();await editor.waitFor({state:'hidden'});
 // Cancelling the whole template discards both the added definition and its condition.
 await createdGroup.getByRole('button',{name:'编辑模板解释为何选择英雄牌',exact:true}).click();editor=page.getByRole('dialog',{name:'编辑模板',exact:true});await editor.getByRole('button',{name:'＋ 新增事件参数',exact:true}).click();parameterForm=editor.getByRole('group',{name:'新增事件参数',exact:true});await parameterForm.getByRole('textbox',{name:'参数名称',exact:true}).fill('临时参数');await parameterForm.getByRole('textbox',{name:'参数标识',exact:true}).fill('gold');await parameterForm.getByRole('button',{name:'添加并使用',exact:true}).click();await parameterForm.getByRole('alert').filter({hasText:'已存在'}).waitFor();await parameterForm.getByRole('textbox',{name:'参数标识',exact:true}).fill('temporary');await parameterForm.getByRole('button',{name:'添加并使用',exact:true}).click();await editor.getByRole('button',{name:'取消',exact:true}).click();await editor.waitFor({state:'hidden'});
 assert(!(await page.evaluate(async()=>await(await fetch('/api/templates')).json())).events.find(e=>e.id==='hero_select').parameters.some(p=>p.key==='temporary'));
 const downloadPromise=page.waitForEvent('download');await page.getByRole('button',{name:'导出全库',exact:true}).click();const download=await downloadPromise;const exportPath=path.join(artifacts,'export.json');await download.saveAs(exportPath);const document=JSON.parse(fs.readFileSync(exportPath,'utf8'));assert.equal(document.kind,'speech-template-library');assert.equal(document.schema_version,3);assert.equal(document.groups.length,3);assert(!JSON.stringify(document).includes('baselines'));
 const imported=structuredClone(document.groups.find(g=>g.name==='战前检查提醒'));delete imported.id;imported.name='批量导入提醒';document.groups=[imported];
 await page.getByRole('button',{name:'导入 JSON',exact:true}).click();const imp=page.getByRole('dialog',{name:'导入话术模板库'});await imp.getByLabel('或粘贴 JSON').fill(JSON.stringify(document));await imp.getByRole('button',{name:'检查并预览',exact:true}).click();await imp.getByRole('heading',{name:'导入预览'}).waitFor();await imp.getByLabel('跳过审核，直接导入').check();await imp.getByLabel('直接导入原因').fill('隔离数据已核对');await imp.getByRole('button',{name:'确认直接导入',exact:true}).click();await imp.waitFor({state:'hidden'});await page.getByRole('article',{name:'批量导入提醒',exact:true}).waitFor();
 // Change effective account through the real login endpoint, then exercise writer UI.
 async function loginAs(name){await page.evaluate(async name=>{const response=await fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:name,password:'fixture'})});if(!response.ok)throw Error('fixture login failed');},name);await page.reload();await page.getByRole('button',{name:'模板库',exact:true}).click();}
 await loginAs('alice');const writerGroup=page.getByRole('article',{name:'解释为何选择英雄牌',exact:true});await writerGroup.getByRole('button',{name:'编辑模板解释为何选择英雄牌',exact:true}).click();editor=page.getByRole('dialog',{name:'提议修改模板',exact:true});await editor.getByRole('button',{name:'＋ 新增事件参数',exact:true}).click();parameterForm=editor.getByRole('group',{name:'新增事件参数',exact:true});await parameterForm.getByRole('textbox',{name:'参数名称',exact:true}).fill('可升级');await parameterForm.getByRole('textbox',{name:'参数标识',exact:true}).fill('can_level');await parameterForm.getByRole('combobox',{name:'参数类型',exact:true}).selectOption('boolean');await parameterForm.getByRole('button',{name:'添加并使用',exact:true}).click();assert.equal(await editor.getByRole('combobox',{name:'比较方式',exact:true}).last().inputValue(),'');await editor.getByRole('textbox',{name:'话术 1',exact:true}).fill('编写员提出的新话术。');await editor.getByRole('button',{name:'提交修改提案',exact:true}).click();await editor.waitFor({state:'hidden'});assert((await writerGroup.innerText()).includes('剩余{gold}金币，检查当前回合安排。'));assert(!(await page.evaluate(async()=>await(await fetch('/api/templates')).json())).events.find(e=>e.id==='hero_select').parameters.some(p=>p.key==='can_level'));
 await loginAs('reviewer');await page.getByRole('button',{name:'提案审核',exact:true}).click();const review=page.getByRole('dialog',{name:'模板提案审核'});await review.getByRole('button',{name:'采纳勾选修改',exact:true}).click();await review.getByText('已采纳',{exact:true}).waitFor();await review.getByRole('button',{name:'关闭模板提案审核',exact:true}).click();await page.getByRole('article',{name:'解释为何选择英雄牌',exact:true}).getByText('编写员提出的新话术。',{exact:true}).waitFor();
 assert((await page.evaluate(async()=>await(await fetch('/api/templates')).json())).events.find(e=>e.id==='hero_select').parameters.some(p=>p.key==='can_level'&&p.type==='boolean'));
 const copyButton=page.getByRole('button',{name:'复制模板组解释为何选择英雄牌',exact:true});
 const copyDialog=page.getByRole('dialog',{name:'新建模板组',exact:true});
 const readGroups=()=>page.evaluate(async()=> (await (await fetch('/api/templates')).json()).groups);
 const beforeCopy=await readGroups();
 const source=beforeCopy.find(group=>group.name==='解释为何选择英雄牌');
 await copyButton.click();
 assert.equal(await copyDialog.getByLabel('模板组名称').inputValue(),'解释为何选择英雄牌（副本）');
 assert.equal(await copyDialog.getByRole('textbox',{name:'话术 1',exact:true}).inputValue(),source.utterances[0].text);
 await copyDialog.getByRole('button',{name:'取消',exact:true}).click();
 await copyDialog.waitFor({state:'hidden'});
 assert.equal((await readGroups()).length,beforeCopy.length);
 await copyButton.click();
 await copyDialog.getByRole('textbox',{name:'话术 1',exact:true}).fill('副本中的话术。');
 await copyDialog.getByRole('button',{name:'保存模板',exact:true}).click();
 await copyDialog.waitFor({state:'hidden'});
 const afterCopy=await readGroups(),copy=afterCopy.find(group=>group.name==='解释为何选择英雄牌（副本）');
 assert(copy&&copy.id!==source.id&&copy.event_id===source.event_id);
 assert.equal(copy.utterances[0].text,'副本中的话术。');
 assert.notEqual(copy.utterances[0].id,source.utterances[0].id);
 assert.deepEqual(afterCopy.find(group=>group.id===source.id),source);
 await loginAs('alice');await copyButton.click();
 assert.equal(await copyDialog.getByLabel('模板组名称').inputValue(),'解释为何选择英雄牌（副本 2）');
 await copyDialog.getByRole('button',{name:'提交修改提案',exact:true}).click();
 await copyDialog.waitFor({state:'hidden'});
 await page.locator('.template-notice').filter({hasText:'修改已提交，待审核。'}).waitFor();
 assert.equal((await readGroups()).length,afterCopy.length);
 await loginAs('reader');assert.equal(await page.getByRole('button',{name:'＋ 新建模板组',exact:true}).count(),0);assert.equal(await page.getByRole('button',{name:'事件与参数',exact:true}).count(),0);
 assert.equal(await copyButton.count(),0);
 await page.getByRole('article',{name:'解释为何选择英雄牌',exact:true}).getByRole('button',{name:'导出json：解释为何选择英雄牌',exact:true}).click();await page.getByRole('dialog',{name:'导出模板组 JSON',exact:true}).getByRole('textbox',{name:'模板组 JSON',exact:true}).waitFor();await page.getByRole('dialog',{name:'导出模板组 JSON',exact:true}).getByRole('button',{name:'关闭',exact:true}).click();
 await page.setViewportSize({width:420,height:900});await page.getByRole('button',{name:'事件分类',exact:true}).click();const eventList=page.getByRole('complementary',{name:'事件分类'});await eventList.getByRole('button',{name:/^解释为何选择英雄牌/}).click();await eventList.waitFor({state:'hidden'});await page.getByRole('heading',{name:'解释为何选择英雄牌',exact:true}).waitFor();await page.screenshot({path:path.join(artifacts,'mobile.png'),fullPage:true});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'mobile overflow');
 assert.deepEqual(errors,[]);console.log(JSON.stringify({ok:true,artifacts,scenarios:['add event parameter from template editor','typed parameter validation','atomic event and group save','cancel discards parameter draft','single-group JSON preview and retry','one-click JSON copy','clipboard fallback selection','viewer JSON export','one-third layout','inline add/edit/delete','failed save retains draft','independent condition scrolling','login warnings','navigation order','AND filters','warning confirmation','create','export','import preview and commit','writer proposal','admin approval','viewer','mobile'],errors}));
})().catch(async error=>{console.error(error);if(page){fs.writeFileSync(path.join(artifacts,'failure.html'),await page.content());console.error('URL',page.url(),'BODY',(await page.locator('body').innerText()).slice(0,2200),'ERRORS',errors,'DIALOGS',await page.locator('[role=dialog]').evaluateAll(nodes=>nodes.map(n=>({name:n.getAttribute('aria-label'),hidden:n.getAttribute('aria-hidden'),parent:n.parentElement.outerHTML.slice(0,350)}))));await page.screenshot({path:path.join(artifacts,'failure.png'),fullPage:true});}process.exitCode=1;}).finally(async()=>{if(browser)await browser.close();fixture.kill();});
