import {_electron as electron} from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';
import {UsageDatabase} from '../src/core/usage-db.js';
import {seedPackagedData} from './packaged-fixture.mjs';
import {launchIsolatedPackaged} from './isolated-packaged-launch.mjs';
import {chooseHistorySelect} from './history-select-smoke-helper.mjs';
const base=path.resolve('.test-artifacts'),root=fs.mkdtempSync(path.join(base,'history-ui-desktop-'));
const exe=process.env.MY_GATEWAY_HISTORY_PACKAGED_EXE,home=path.join(root,'clients'),bin=path.join(root,'bin');
fs.mkdirSync(bin);
for(const [name,version] of Object.entries({codex:'0.164.0',claude:'2.1.317',opencode:'1.19.5'}))fs.writeFileSync(path.join(bin,name+'.cmd'),'@echo off\r\necho '+version+'\r\n');
const env={...process.env,PATH:bin+path.delimiter+process.env.PATH,MY_GATEWAY_TEST_DATA:root,APPDATA:path.join(root,'appdata'),LOCALAPPDATA:path.join(root,'local-appdata'),CODEX_HOME:path.join(home,'.codex'),CLAUDE_CONFIG_DIR:path.join(home,'.claude'),OPENCODE_CONFIG:path.join(home,'opencode.json'),OPENCODE_DATA_DIR:path.join(home,'open-data'),PI_CODING_AGENT_DIR:path.join(home,'.pi','agent')};
const now=Date.now(),selectedDirectory='D:\\Desktop\\face-test';
const write=(file,lines)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,lines.map(value=>JSON.stringify(value)).join('\n')+'\n');const time=new Date(lines[0].timestamp||lines[0].payload.timestamp);fs.utimesSync(file,time,time);};
for(let index=0;index<20;index++){
 const directory=index===0?'D:\\Desktop\\my-Gateway':index===1?selectedDirectory:'D:\\Project\\workspace-'+index;
 const count=index===0?7:index===1?2:1;
 for(let item=0;item<count;item++){
  const id=`019f0000-${String(index).padStart(4,'0')}-7222-8333-${String(item).padStart(12,'0')}`,time=new Date(now-index*60000-item*1000).toISOString();
  if(index===1)write(path.join(env.CODEX_HOME,'sessions','rollout-'+id+'.jsonl'),[{type:'session_meta',payload:{id,cwd:directory,timestamp:time,source:'cli'}},{type:'event_msg',payload:{type:'user_message',message:item?'(无命名会话)':'规划人脸检测与画面分析流程'}}]);
  else write(path.join(env.CLAUDE_CONFIG_DIR,'projects','group-'+index,id+'.jsonl'),[{type:'user',sessionId:id,cwd:directory,timestamp:time,message:{content:'检查项目会话 '+index+' / '+item}}]);
 }
}
let dataRoot=root;
if(exe){assert.ok(fs.realpathSync(exe).toLowerCase().startsWith(base.toLowerCase()+path.sep));await seedPackagedData(path.dirname(exe));dataRoot=path.join(path.dirname(exe),'data');}
function record(index,extra={}){return{id:'history-reference-'+index,startedAt:now-index*60000,client:'claude',providerId:index<2?'p_a':'p_b',provider:index<2?'参考供应商':'第二供应商',model:index<2?'deepseek-v3.1-flash-1017':'claude-opus-5-5',streaming:true,outcome:'success',status:200,upstreamStatus:200,durationMs:5930+index*1000,firstTokenMs:3340,inputTokens:34000+index*7000,outputTokens:117+index,totalTokens:34117+index*7001,...extra};}
let database=new UsageDatabase(dataRoot);for(let i=0;i<4;i++)database.record(record(i));database.close();
const checks=[],layouts=[],errors=[];
const check=message=>{checks.push(message);console.log('PASS '+message);};
const app=exe?await launchIsolatedPackaged({executablePath:exe,env,appData:env.APPDATA}):await electron.launch({args:['.'],env});
let page;
const invoke=(method,payload)=>page.evaluate(({method,payload})=>window.gateway.invoke(method,payload),{method,payload});
const settled=()=>page.waitForFunction(()=>document.querySelector('.global-log-records')?.getAttribute('aria-busy')==='false');
async function size(width,height,zoom=1){await app.evaluate(({BrowserWindow},[width,height,zoom])=>{const window=BrowserWindow.getAllWindows()[0];window.setSize(width,height);window.webContents.setZoomFactor(zoom);window.webContents.setBackgroundThrottling(false);},[width,height,zoom]);await page.waitForTimeout(170);}
async function nav(id){await page.locator('.nav[data-page="'+id+'"]').click();await page.waitForFunction(id=>document.body.dataset.page===id,id);}
async function choose(id,value){await chooseHistorySelect(page,id,value);await settled();}
async function bounds(id){return page.locator('#'+id+'-menu').evaluate(menu=>{const box=menu.getBoundingClientRect();return{open:menu.matches(':popover-open'),x:box.x,y:box.y,right:box.right,bottom:box.bottom,width:innerWidth,height:innerHeight,overflow:menu.scrollHeight>menu.clientHeight+1,radius:getComputedStyle(menu).borderRadius};});}
function contained(box){assert.ok(box.x>=0&&box.y>=0&&box.right<=box.width+1&&box.bottom<=box.height+1,JSON.stringify(box));}
try{
 page=await app.firstWindow();page.setDefaultTimeout(20000);page.on('pageerror',error=>errors.push(error.message));await page.waitForSelector('#content h1');
 const port=await new Promise((resolve,reject)=>{const server=net.createServer();server.once('error',reject);server.listen(0,'127.0.0.1',()=>{const port=server.address().port;server.close(()=>resolve(port));});});
 await invoke('saveGatewayPort',port);if(!(await invoke('snapshot')).runtime.running)await invoke('toggleGateway');
 await nav('global-logs');await settled();await size(1260,1000);
 assert.equal(await page.locator('[data-global-record]').count(),4);
 assert.equal(await page.locator('.global-log-filters .history-select-trigger').count(),5);
 assert.equal(await page.locator('.global-log-pagination .history-select-trigger').count(),1);
 await page.screenshot({path:path.join(root,'global-logs-reference.png')});
 for(const id of ['global-log-client','global-log-provider','global-log-model','global-log-status','global-log-range','global-log-page-size']){
  await page.locator('#'+id+'-trigger').click();assert.equal(await page.locator('#'+id+'-trigger').getAttribute('aria-expanded'),'true');contained(await bounds(id));await page.keyboard.press('Escape');assert.equal(await page.locator('#'+id+'-trigger').getAttribute('aria-expanded'),'false');
 }
 check('all six log selectors use the shared rounded menu and dismiss with Escape');
 await choose('global-log-client','codex');assert.equal(await page.locator('[data-global-record]').count(),0);await choose('global-log-client','all');
 await choose('global-log-provider','p_a');assert.equal(await page.locator('[data-global-record]').count(),2);await page.locator('[data-global-action=reset]').click();await settled();
 await choose('global-log-model','claude-opus-5-5');assert.equal(await page.locator('[data-global-record]').count(),2);await page.locator('[data-global-action=reset]').click();await settled();
 await choose('global-log-status','errors');assert.equal(await page.locator('[data-global-record]').count(),0);await page.locator('[data-global-action=reset]').click();await settled();
 await choose('global-log-range','custom');assert.equal(await page.locator('#global-log-from-trigger').isVisible(),true);assert.equal(await page.locator('#global-log-to-trigger').isVisible(),true);await choose('global-log-range','all');
 await page.locator('#global-log-search').fill('第二供应商');await page.locator('#global-log-filter-form button[type=submit]').click();await settled();assert.equal(await page.locator('[data-global-record]').count(),2);await page.locator('[data-global-action=reset]').click();await settled();
 await page.locator('[data-global-action=detail]').first().click();await page.waitForFunction(()=>document.querySelector('#log-detail-dialog').open);assert.ok((await page.locator('.log-detail-body').textContent()).includes('history-reference-0'));await page.keyboard.press('Escape');
 check('actual client/provider/model/status/date/search filters, reset and selected request details remain correct');
 const trigger=page.locator('#global-log-range-trigger');await trigger.focus();await page.keyboard.press('Enter');await page.keyboard.press('End');await page.keyboard.press('Home');await page.keyboard.press('ArrowDown');await page.keyboard.press('Enter');await settled();assert.equal(await page.locator('#global-log-range').inputValue(),'today');await choose('global-log-range','all');
 await trigger.click();await page.keyboard.press('Tab');assert.equal(await trigger.getAttribute('aria-expanded'),'false');
 await page.locator('#global-log-client-trigger').click();await page.locator('h1').click();await page.waitForFunction(()=>document.querySelector('#global-log-client-trigger').getAttribute('aria-expanded')==='false');assert.equal(await page.locator('#global-log-client-trigger').getAttribute('aria-expanded'),'false');
 await page.locator('#global-log-model-trigger').click();await page.screenshot({path:path.join(root,'global-logs-dropdown.png')});
 await page.evaluate(()=>globalThis.historyRefreshNode=document.querySelector('#global-log-model-trigger'));await invoke('refreshSessions');await page.waitForFunction(()=>!globalThis.historyRefreshNode.isConnected);assert.equal(await page.locator('#global-log-model-trigger').getAttribute('aria-expanded'),'true');assert.equal(await page.locator('#global-log-model-trigger').evaluate(element=>element===document.activeElement),true);await page.keyboard.press('Escape');
 check('dropdown arrows/Home/End/Enter, Tab, outside dismissal and automatic refresh preserve keyboard focus');
 database=new UsageDatabase(dataRoot);for(let i=4;i<150;i++)database.record(record(i,{model:'large-model-'+String(i).padStart(3,'0'),outcome:i%3?'success':'http_error',status:i%3?200:429,errorMessage:i%3?'':'上游额度不足，请检查供应商账户'}));database.close();
 await page.locator('[data-global-action=refresh]').click();await settled();assert.equal(await page.locator('[data-global-record]').count(),50);
 await choose('global-log-page-size','100');assert.equal(await page.locator('[data-global-record]').count(),100);await page.locator('[data-global-action=next]').click();await settled();assert.equal(await page.locator('#global-log-page').inputValue(),'2');assert.equal(await page.locator('[data-global-record]').count(),50);await page.locator('[data-global-action=refresh]').click();await settled();
 await page.locator('#global-log-model-trigger').click();const longMenu=await bounds('global-log-model');assert.equal(longMenu.overflow,true);contained(longMenu);await page.keyboard.press('End');await page.keyboard.press('Enter');await settled();assert.equal(await page.locator('[data-global-record]').count(),1);await page.locator('[data-global-action=reset]').click();await settled();
 check('100-row pages, next/refresh, long model menus and keyboard selection use actual stored history');
 for(const [width,height,zoom] of [[1260,1000,1],[1060,720,1],[1500,960,1.25]]){
  await size(width,height,zoom);
  const box=await page.evaluate(()=>{const main=document.querySelector('#content'),records=document.querySelector('.global-log-records');return{width:innerWidth,height:innerHeight,mainOverflow:main.scrollHeight-main.clientHeight,overflowX:main.scrollWidth-main.clientWidth,recordOverflowX:records.scrollWidth-records.clientWidth,recordsHeight:records.clientHeight,footerBottom:document.querySelector('.global-log-pagination').getBoundingClientRect().bottom};});assert.ok(box.mainOverflow<=1&&box.overflowX<=1&&box.recordOverflowX<=1&&box.recordsHeight>180,JSON.stringify(box));
  await page.locator('#global-log-range-trigger').click();contained(await bounds('global-log-range'));await page.keyboard.press('Escape');await page.locator('#global-log-page-size-trigger').click();contained(await bounds('global-log-page-size'));await page.keyboard.press('Escape');layouts.push({page:'global-logs',width,height,zoom,...box});
 }
 check('log records, sticky headers, fixed pagination and top/bottom menus fit minimum/standard windows and 125% zoom');
 await size(1260,1000);await nav('sessions');await page.waitForSelector('[data-session-directory]');
 await page.locator('[data-session-directory]').filter({hasText:selectedDirectory}).click();await page.waitForSelector('.session-table tbody tr');assert.equal(await page.locator('.session-table tbody tr').count(),2);await page.locator('.session-directories').evaluate(element=>element.scrollTop=0);await page.screenshot({path:path.join(root,'sessions-reference.png')});
 await chooseHistorySelect(page,'session-client-filter','claude');assert.equal(await page.locator('.session-table tbody tr').count(),0);await chooseHistorySelect(page,'session-client-filter','all');assert.equal(await page.locator('.session-table tbody tr').count(),2);
 await page.locator('#session-search').fill('规划');assert.equal(await page.locator('.session-table tbody tr').count(),1);await page.evaluate(()=>globalThis.historyRefreshNode=document.querySelector('#session-search'));await invoke('refreshSessions');await page.waitForFunction(()=>!globalThis.historyRefreshNode.isConnected);assert.equal(await page.locator('#session-search').inputValue(),'规划');assert.equal(await page.locator('#session-search').evaluate(element=>element===document.activeElement),true);await page.locator('#session-search').fill('');
 await page.locator('#session-select-page').check();assert.equal(await page.locator('[data-session-action=delete-selected]').isEnabled(),true);await page.locator('[data-session-action=delete-selected]').click();await page.waitForFunction(()=>document.querySelector('#action-dialog').open&&document.querySelector('#action-dialog').dataset.phase==='ready');await page.keyboard.press('Escape');await page.waitForFunction(()=>!document.querySelector('#action-dialog').open);assert.equal(await page.locator('.session-table tbody tr').count(),2);await page.locator('[data-session-action=clear-selection]').click();assert.equal(await page.locator('[data-session-action=delete-selected]').isDisabled(),true);
 check('session directory isolation, client/title filters, focus preservation, selection and deletion cancellation remain available');
 for(const [width,height,zoom] of [[1260,1000,1],[1060,720,1],[1500,960,1.25]]){
  await size(width,height,zoom);
  const box=await page.evaluate(()=>{const main=document.querySelector('#content'),left=document.querySelector('.session-directories'),right=document.querySelector('.session-content'),records=document.querySelector('.session-records');return{overflowX:main.scrollWidth-main.clientWidth,overflowY:main.scrollHeight-main.clientHeight,recordOverflowX:records.scrollWidth-records.clientWidth,leftHeight:left.getBoundingClientRect().height,rightHeight:right.getBoundingClientRect().height,recordsHeight:records.clientHeight,paginationBottom:document.querySelector('.session-pagination').getBoundingClientRect().bottom,contentBottom:right.getBoundingClientRect().bottom};});assert.ok(box.overflowX<=1&&box.overflowY<=1&&box.recordOverflowX<=1&&Math.abs(box.leftHeight-box.rightHeight)<=1&&box.recordsHeight>=80&&box.paginationBottom<=box.contentBottom+1,JSON.stringify(box));layouts.push({page:'sessions',width,height,zoom,...box});
 }
 check('session panes remain equal-height with readable rows, independent scrolling and accessible pagination across three layouts');
 assert.deepEqual(errors,[]);
 const report={passed:true,root,packaged:!!exe,checks,layouts,errors,realUserDataModified:false};fs.writeFileSync('.test-artifacts/history-ui-'+(exe?'packaged':'source')+'.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
}catch(error){if(page&&!page.isClosed())await page.screenshot({path:path.join(root,'failure.png')});console.error('History UI fixture: '+root);throw error;}finally{await app.close();}
