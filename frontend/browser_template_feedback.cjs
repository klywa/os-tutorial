// Run after the frontend build: node frontend/browser_template_feedback.cjs
// Exercise real API writes against the disposable library, pausing only A's request.
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const readline=require('node:readline');
const path=require('node:path');
const assert=require('node:assert/strict');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||
  'C:/Users/klywa/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');

async function main(){
 const root=path.resolve(__dirname,'..');
 const fixture=spawn(path.join(root,'.wxq-runtime/Scripts/python.exe'),['-u','frontend/browser_templates_fixture.py','--collaboration'],
  {cwd:root,windowsHide:true,env:{...process.env,PYTHONUTF8:'1'},stdio:['ignore','pipe','inherit']});
 const output=readline.createInterface({input:fixture.stdout});
 let browser;
 try{
  const info=await Promise.race([once(output,'line').then(([line])=>JSON.parse(line)),once(fixture,'exit').then(([code])=>{throw Error('fixture exit '+code);})]);
  const base='http://127.0.0.1:'+info.port;
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||
   'C:/Users/klywa/AppData/Local/ms-playwright/chromium-1234/chrome-win64/chrome.exe'});
  const page=await browser.newPage();
  page.setDefaultTimeout(8000);
  page.on('dialog',dialog=>dialog.message()==='删除这条批注？'?dialog.accept():dialog.dismiss());
  await page.goto(base+'/admin');
  await page.getByLabel('用户名',{exact:true}).fill('reviewer');
  await page.getByLabel('密码',{exact:true}).fill('fixture');
  await page.getByRole('button',{name:'登录',exact:true}).click();
  await page.getByRole('button',{name:'模板库',exact:true}).click();
  await page.getByRole('button',{name:'数据库',exact:true}).click();
  await page.getByLabel('赛季',{exact:true}).selectOption('S1');
  await page.getByRole('button',{name:'卡片',exact:true}).click();
  await page.addStyleTag({content:'* { transition: none !important; }'});
  const b=page.locator('[data-feedback-group="equip"]');
  const groupButton=b.locator('.template-card-actions button').filter({hasText:'组批注'});
  const lineButton=b.getByRole('button',{name:'批注话术1'});
  const statusButtons=b.getByRole('group',{name:/审核状态/}).getByRole('button');
  await statusButtons.first().waitFor();
  assert.deepEqual((await statusButtons.allTextContents()).slice(0,2),['待修改','AI生成']);
  const needsRevision=statusButtons.filter({hasText:'待修改'});
  await needsRevision.click();
  await b.locator('[data-review="needs_revision"][aria-pressed="true"]:not([data-review-pending])').waitFor();
  const red='rgb(104, 43, 54)';
  assert.equal(await needsRevision.evaluate(button=>getComputedStyle(button).backgroundColor),red);
  assert.equal((await (await page.request.get(base+'/api/templates')).json()).groups.find(group=>group.id==='equip').review_status,'needs_revision');
  await lineButton.click();
  const dialog=page.getByRole('dialog');
  await dialog.getByLabel('话术批注',{exact:true}).fill('初稿');
  await dialog.getByRole('button',{name:'发布批注'}).click();
  await dialog.getByLabel('回复批注').fill('补充');
  await dialog.getByRole('button',{name:'发送回复'}).click();
  await dialog.getByRole('button',{name:'编辑我的批注'}).nth(1).click();
  await dialog.getByLabel('修改批注内容').fill('已修订的补充');
  await dialog.getByRole('button',{name:'保存批注修改'}).click();
  await dialog.getByText('修改历史（1）').click();
  assert(await dialog.getByText('补充',{exact:false}).count()>=2);
  await dialog.getByRole('button',{name:'关闭批注',exact:true}).click();
  await dialog.getByRole('button',{name:'重开批注',exact:true}).waitFor();
  await dialog.getByRole('button',{name:/关闭.*批注与记录/}).click();
  await b.locator('button[aria-label="批注话术1"][data-has-comments]').waitFor();
  assert.equal(await lineButton.locator('span').textContent(),'1');
  assert.equal(await lineButton.evaluate(button=>getComputedStyle(button).backgroundColor),red);
  assert.equal(await groupButton.locator('span').textContent(),'0');
  await lineButton.click();
  await dialog.getByRole('button',{name:'删除批注',exact:true}).nth(1).click();
  await dialog.getByRole('button',{name:'删除批注',exact:true}).nth(1).waitFor({state:'hidden'});
  await dialog.getByRole('button',{name:'删除批注',exact:true}).click();
  await dialog.getByText('没有符合条件的批注。').waitFor();
  await dialog.getByRole('button',{name:/关闭.*批注与记录/}).click();
  await b.locator('button[aria-label="批注话术1"]:not([data-has-comments])').waitFor();
  assert.notEqual(await lineButton.evaluate(button=>getComputedStyle(button).backgroundColor),red);
  await groupButton.click();
  await dialog.getByLabel('批注状态').selectOption('all');
  await dialog.getByText('没有符合条件的批注。').waitFor();
  await dialog.getByLabel('模板组批注').fill('整组建议');
  await dialog.getByRole('button',{name:'发布批注'}).click();
  await dialog.getByRole('button',{name:'编辑我的批注'}).waitFor();
  await dialog.getByRole('button',{name:/关闭.*批注与记录/}).click();
  await b.locator('.template-card-actions button[data-has-comments]').waitFor();
  assert.equal(await groupButton.locator('span').textContent(),'1');
  assert.equal(await groupButton.evaluate(button=>getComputedStyle(button).backgroundColor),red);
  const exported=await page.request.get(base+'/api/templates/export?authoring=1&group_ids=equip');
  assert(exported.ok(),await exported.text());
  await page.evaluate(doc=>{
   doc.groups[0].review_status='ai_generated';
   let raw=JSON.stringify(doc);
   window.readCommentFixture=()=>JSON.parse(raw);
   const handle={
    kind:'file',name:'批注验收模板.json',
    getFile:async()=>new File([raw],'批注验收模板.json'),
    createWritable:async()=>({write:async value=>{raw=value;},close:async()=>{},abort:async()=>{}}),
   };
   Object.defineProperty(window,'showDirectoryPicker',{value:async()=>({
    kind:'directory',name:'批注验收目录',async *values(){yield handle;},
   })});
  },await exported.json());
  await page.getByRole('button',{name:'文件',exact:true}).click();
  await page.getByRole('button',{name:'选择模板文件夹'}).click();
  await page.getByRole('region',{name:'当前模板文件夹'}).getByRole('button',{name:'批注验收模板.json',exact:true}).click();
  await page.getByRole('button',{name:'卡片',exact:true}).click();
  const fileStatus=b.getByRole('button',{name:'待修改',exact:true});
  await fileStatus.click();
  await page.waitForFunction(()=>window.readCommentFixture().groups[0].review_status==='needs_revision');
  const fileGroupComment=b.getByRole('button',{name:/^组批注/});
  await fileGroupComment.click();
  await dialog.getByLabel('模板组批注').fill('本地批注');
  await dialog.getByRole('button',{name:'发布批注'}).click();
  await dialog.getByRole('button',{name:'编辑批注'}).click();
  await dialog.getByLabel('修改批注内容').fill('本地修订');
  await dialog.getByRole('button',{name:'保存批注修改'}).click();
  await page.waitForFunction(()=>window.readCommentFixture().groups[0].file_comments?.[0]?.body==='本地修订');
  await dialog.getByRole('button',{name:'删除批注',exact:true}).click();
  await dialog.getByText('暂无批注。').waitFor();
  await dialog.getByRole('button',{name:/关闭.*文件批注/}).click();
  assert.equal(await fileGroupComment.getAttribute('data-has-comments'),null);
  console.log('Passed online and file review status, comment colors, comment revisions and deletion.');
 }finally{
  if(browser)await browser.close();
  output.close();fixture.kill();
 }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
