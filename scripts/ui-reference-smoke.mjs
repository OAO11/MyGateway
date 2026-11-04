import {_electron as electron} from 'playwright';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import {UsageDatabase} from '../src/core/usage-db.js';
import {seedPackagedData} from './packaged-fixture.mjs';
import {launchIsolatedPackaged} from './isolated-packaged-launch.mjs';
import {PROXY_SCRIPT_TEMPLATE} from '../src/renderer/scripts-view.js';

const version=JSON.parse(fs.readFileSync('package.json','utf8')).version;
const base=path.resolve('.test-artifacts/ui-refactor');fs.mkdirSync(base,{recursive:true});
const executable=process.env.MY_GATEWAY_UI_PACKAGED_EXE;
const root=fs.mkdtempSync(path.join(base,executable?'packaged-':'desktop-'));
const captures=path.join(root,'screenshots'),home=path.join(root,'clients'),bin=path.join(root,'bin');
fs.mkdirSync(captures);fs.mkdirSync(bin);
let dataRoot=root;
if(executable){
 assert.ok(fs.realpathSync(executable).toLowerCase().startsWith(path.resolve('.test-artifacts').toLowerCase()+path.sep),'packaged verification must be isolated');
 await seedPackagedData(path.dirname(executable));dataRoot=path.join(path.dirname(executable),'data');
}
for(const[name,version]of Object.entries({codex:'0.164.0',claude:'2.1.317',opencode:'1.19.5'}))fs.writeFileSync(path.join(bin,name+'.cmd'),'@echo off\r\necho '+version+'\r\n');
const env={...process.env,PATH:bin+path.delimiter+process.env.PATH,MY_GATEWAY_TEST_DATA:root,APPDATA:path.join(root,'appdata'),LOCALAPPDATA:path.join(root,'local-appdata'),CODEX_HOME:path.join(home,'.codex'),CLAUDE_CONFIG_DIR:path.join(home,'.claude'),OPENCODE_CONFIG:path.join(home,'.config/opencode/opencode.json'),OPENCODE_DATA_DIR:path.join(home,'opencode-data'),PI_CODING_AGENT_DIR:path.join(home,'.pi/agent')};
fs.mkdirSync(env.APPDATA,{recursive:true});fs.mkdirSync(env.LOCALAPPDATA,{recursive:true});
for(let group=0;group<20;group++)for(let index=0;index<(group===0?2:1);index++){
 const id=`019f0000-${String(group).padStart(4,'0')}-7222-8333-${String(index).padStart(12,'0')}`;
 const file=path.join(home,'.claude/projects',String(group),id+'.jsonl');fs.mkdirSync(path.dirname(file),{recursive:true});
 fs.writeFileSync(file,JSON.stringify({type:'user',sessionId:id,cwd:'D:\\UI-Verification\\'+(group===0?'my-Gateway':'project-'+group),timestamp:new Date().toISOString(),message:{content:index?'检查界面布局与交互':'重构网关界面并验证功能'}})+'\n');
}
const db=new UsageDatabase(dataRoot);
for(let i=0;i<4;i++)db.record({id:'ui-reference-'+i,startedAt:Date.now()-86400000-i*60000,client:'claude',providerId:'ui-fixture',provider:'UI 验证供应商',model:i<2?'deepseek-v3.1':'claude-fixture',status:200,upstreamStatus:200,outcome:'success',durationMs:5920+i*900,firstTokenMs:3300,streaming:true,inputTokens:34000+i*7400,outputTokens:120+i*2,totalTokens:34120+i*7402});db.close();
const report={passed:false,kind:executable?'packaged':'source',root,captures,checks:[],layouts:[],errors:[]};
let app,page;
const check=text=>{report.checks.push(text);console.log('PASS',text);};
const invoke=(method,payload)=>page.evaluate(({method,payload})=>window.gateway.invoke(method,payload),{method,payload});
async function nav(name){await page.locator('.nav[data-page="'+name+'"]').click();await page.waitForFunction(name=>document.body.dataset.page===name,name);await page.waitForTimeout(120);}
async function shot(name){await page.screenshot({path:path.join(captures,name+'.png')});}
async function dialogReady(){await page.waitForFunction(()=>document.querySelector('#action-dialog').open&&document.querySelector('#action-dialog').dataset.phase==='ready');}
async function withinViewport(selector){const bounds=await page.locator(selector).evaluate(el=>{const r=el.getBoundingClientRect();return {top:r.top,left:r.left,right:r.right,bottom:r.bottom,width:innerWidth,height:innerHeight};});assert.ok(bounds.left>=-1&&bounds.top>=-1&&bounds.right<=bounds.width+1&&bounds.bottom<=bounds.height+1,selector+JSON.stringify(bounds));}
try{
 app=executable?await launchIsolatedPackaged({executablePath:executable,env,appData:env.APPDATA}):await electron.launch({args:['.'],env});page=await app.firstWindow();page.setDefaultTimeout(20000);
 page.on('pageerror',error=>report.errors.push(error.message));page.on('console',message=>{if(message.type()==='error')report.errors.push(message.text());});
 await page.waitForSelector('#content h1');await app.evaluate(({BrowserWindow})=>{const w=BrowserWindow.getAllWindows()[0];w.webContents.setBackgroundThrottling(false);});
 const snapshot=await invoke('snapshot');assert.ok(snapshot.runtime.dataDir.startsWith(executable?path.dirname(executable):root));
 const port=await new Promise((resolve,reject)=>{const server=net.createServer();server.once('error',reject);server.listen(0,'127.0.0.1',()=>{const port=server.address().port;server.close(()=>resolve(port));});});await invoke('saveGatewayPort',port);if(!(await invoke('snapshot')).runtime.running)await invoke('toggleGateway');await page.waitForFunction(()=>!document.querySelector('#runtime').classList.contains('off')&&!document.querySelector('.error-banner'));

 const preferences=await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences());assert.equal(preferences.nodeIntegration,false);assert.equal(preferences.contextIsolation,true);assert.equal(preferences.sandbox,true);
 assert.equal(await page.locator('.nav').count(),9);assert.equal(await page.locator('.version span').textContent(),'v'+version);
 check('nine unique pages, new version and Electron isolation retained');
 const shell=await page.evaluate(()=>{
  const title=document.querySelector('.window-titlebar'),logs=document.querySelector('.nav[data-page="global-logs"]'),sessions=document.querySelector('.nav[data-page="sessions"]'),clients=document.querySelector('.nav[data-page="clients"]');
  return {titleBackground:getComputedStyle(title).backgroundColor,titleHeight:title.getBoundingClientRect().height,workspaceTop:document.querySelector('.topbar').getBoundingClientRect().top,separator:getComputedStyle(logs,'::after').content,sessionGap:sessions.getBoundingClientRect().top-logs.getBoundingClientRect().bottom,logsGap:logs.getBoundingClientRect().top-clients.getBoundingClientRect().bottom};
 });
 assert.equal(shell.titleBackground,'rgb(242, 245, 255)');assert.equal(shell.titleHeight,32);assert.equal(shell.workspaceTop,32);assert.ok(['none','normal',''].includes(shell.separator));assert.equal(shell.sessionGap,shell.logsGap);
 report.shell=shell;check('titlebar uses the native overlay background and log/session navigation has no separator or extra gap');

 for(const[width,height,zoom]of [[1260,1000,1],[1060,720,1],[1500,960,1.25]]){
  await app.evaluate(({BrowserWindow},{width,height,zoom})=>{const w=BrowserWindow.getAllWindows()[0];w.setSize(width,height);w.webContents.setZoomFactor(zoom);},{width,height,zoom});
  for(const name of ['overview','providers','models','clients','global-logs','sessions','scripts','usage','settings']){
   await nav(name);await page.waitForFunction(()=>[...document.images].every(image=>image.complete));
   const metrics=await page.evaluate(()=>{const content=document.querySelector('#content');return{mainWidth:content.clientWidth,scrollWidth:content.scrollWidth,documentWidth:document.documentElement.scrollWidth,viewportWidth:innerWidth,badImages:[...document.images].filter(image=>!image.naturalWidth).map(image=>image.src)};});
   assert.ok(metrics.scrollWidth<=metrics.mainWidth+1,name+' page overflow '+JSON.stringify(metrics));assert.ok(metrics.documentWidth<=metrics.viewportWidth+1);assert.deepEqual(metrics.badImages,[]);
   report.layouts.push({name,width,height,zoom,...metrics});
   if(width===1260){if(name==='sessions'){await page.waitForSelector('[data-session-directory]');await page.locator('[data-session-directory]').filter({hasText:'my-Gateway'}).click();}await shot(name);}
  }
 }
 check('all nine pages fit 1260x1000, 1060x720 and 1500x960 at 125%; artwork loads');
 await app.evaluate(({BrowserWindow})=>{const w=BrowserWindow.getAllWindows()[0];w.setSize(1260,1000);w.webContents.setZoomFactor(1);});
 await nav('global-logs');await page.waitForSelector('[data-global-record]');await page.locator('[data-global-action=detail]').first().click();await page.waitForSelector('#log-detail-dialog[open]');assert.ok((await page.locator('.log-detail-body').textContent()).includes('UI 验证供应商'));await shot('log-detail');await page.locator('#log-detail-dialog button').click();
 check('request details display the real selected record and close normally');
 await nav('providers');await page.locator('.page-heading [data-action=add]').click();assert.equal(await page.locator('#model-list .selected-empty').evaluate(el=>getComputedStyle(el,'::before').content),'none');await shot('provider-dialog');
 await page.locator('#provider-form [name=name]').fill('界面验证供应商');await page.locator('#provider-form [name=baseUrl]').fill('http://127.0.0.1:1/v1');await page.locator('#provider-form [name=key]').fill('UI_FIXTURE_ONLY');
 await page.locator('#save-provider').click();await page.waitForFunction(()=>!document.querySelector('#provider-dialog').open);await page.waitForSelector('[data-provider-row]');
 await shot('providers-populated');
 await page.locator('#provider-search').fill('不存在的供应商');await page.waitForSelector('.provider-list .empty');assert.ok((await page.locator('.provider-list .empty').textContent()).includes('没有找到匹配的供应商'));
 await page.locator('#provider-search').fill('界面验证');await page.waitForSelector('[data-provider-row]');
 await page.locator('#provider-select-all').check();await page.waitForFunction(()=>!document.querySelector('.provider-batch-delete').disabled&&!document.querySelector('.provider-batch-test').disabled);await page.locator('#provider-select-all').uncheck();
 check('supplier search, no-results state and batch selection work after saving');
 await page.locator('[data-action=delete]').first().click();await dialogReady();await shot('delete-provider');assert.equal(await page.locator('#delete-cancel').evaluate(el=>document.activeElement===el),true);await page.locator('#action-close').click();await page.waitForFunction(()=>!document.querySelector('#action-dialog').open);assert.equal((await invoke('snapshot')).providers.length,1);
 check('provider form saves through real API; close button cancels deletion without data loss');
 await nav('sessions');await page.locator('[data-session-directory]').filter({hasText:'my-Gateway'}).click();await page.locator('[data-session-action=delete-one]').first().click();await dialogReady();assert.equal(await page.locator('.delete-group').count(),1);await shot('delete-session');await page.keyboard.press('Escape');await page.waitForFunction(()=>!document.querySelector('#action-dialog').open);
 check('session deletion uses shared illustrated dialog, client grouping and Escape cancellation');
 await nav('scripts');await page.locator('[data-script-action=new]').click();await page.waitForSelector('#script-editor[open]');await shot('script-editor');
 const code=page.locator('#script-code');assert.equal(await code.inputValue(),PROXY_SCRIPT_TEMPLATE);assert.ok(await page.locator('#script-highlight .code-keyword').count());
 await code.fill('// <img src=x onerror=bad()>\nconst value = 42;');assert.equal(await page.locator('#script-highlight img').count(),0);await code.press('End');await code.press('Tab');assert.ok((await code.inputValue()).endsWith('  '));
 await page.locator('#script-expand-code').click();assert.equal(await page.locator('#script-expand-code').getAttribute('aria-pressed'),'true');await withinViewport('.code-editor-shell');await page.locator('#script-expand-code').click();
 await page.locator('#script-example').click();await dialogReady();await page.locator('#delete-confirm').click();await page.waitForFunction(()=>document.querySelector('#script-code').value.includes('createProxyServer'));assert.equal(await code.inputValue(),PROXY_SCRIPT_TEMPLATE);
 await page.locator('#script-name').fill('UI 验证脚本');await page.locator('#script-save').click();await page.waitForFunction(()=>!document.querySelector('#script-editor').open);await page.waitForSelector('[data-script-card]');
 check('editor highlighter escapes source; Tab, expand, example confirmation and script save work');
 await page.locator('[data-script-action=import]').click();await dialogReady();await page.waitForFunction(()=>!document.querySelector('#file-status').textContent.includes('正在'));await shot('import-script');
 const importFile=path.join(root,'import-fixture.cjs');fs.writeFileSync(importFile,PROXY_SCRIPT_TEMPLATE);
 await page.locator('#file-path').fill(importFile);await page.locator('#delete-confirm').click();await page.waitForSelector('#script-editor[open]');assert.equal(await code.inputValue(),PROXY_SCRIPT_TEMPLATE);await page.locator('#script-cancel').click();
 check('shared file picker imports a local JS/CJS file into the real editor');
 await page.locator('[data-script-action=delete]').first().click();await dialogReady();await shot('delete-script');await page.locator('#delete-cancel').click();
 for(const size of [[1060,720,1],[1260,1000,1],[1500,960,1.25]]){
  await app.evaluate(({BrowserWindow},[width,height,zoom])=>{const w=BrowserWindow.getAllWindows()[0];w.setSize(width,height);w.webContents.setZoomFactor(zoom);},size);
  await nav('providers');await page.locator('.page-heading [data-action=add]').click();await withinViewport('#save-provider');await withinViewport('#cancel-dialog');await shot('provider-dialog-'+size.join('-'));await page.locator('#cancel-dialog').click();
  await nav('scripts');await page.locator('[data-script-action=new]').click();await withinViewport('#script-save');await withinViewport('#script-cancel');await page.locator('#script-cancel').click();
  await page.locator('[data-script-action=import]').click();await dialogReady();await page.locator('#delete-confirm').scrollIntoViewIfNeeded();await withinViewport('#delete-confirm');await page.locator('#delete-cancel').click();
 }
 check('save/cancel buttons remain reachable at minimum/standard window sizes and 125% zoom');
 assert.deepEqual(report.errors,[]);report.passed=true;
}catch(error){report.failure=error.stack;if(page&&!page.isClosed())await shot('failure');throw error;}
finally{fs.writeFileSync(path.join(base,executable?'ui-packaged-report.json':'ui-source-report.json'),JSON.stringify(report,null,2));if(app)await app.close();console.log('UI report',root);}
