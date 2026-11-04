import {_electron as electron} from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PROXY_SCRIPT_TEMPLATE} from '../src/renderer/scripts-view.js';
import {seedPackagedData} from './packaged-fixture.mjs';
import {launchIsolatedPackaged} from './isolated-packaged-launch.mjs';
import {chooseHistorySelect} from './history-select-smoke-helper.mjs';
import {pollPage} from './poll-page.mjs';

const base=path.resolve('.test-artifacts'),root=fs.mkdtempSync(path.join(base,'script-editor-ui-'));
const exe=process.env.MY_GATEWAY_SCRIPT_EDITOR_EXE,home=path.join(root,'clients'),bin=path.join(root,'bin'),documents=path.join(root,'documents');
fs.mkdirSync(bin);fs.mkdirSync(documents);
for(const [name,version] of Object.entries({codex:'0.164.0',claude:'2.1.317',opencode:'1.19.5'}))fs.writeFileSync(path.join(bin,name+'.cmd'),'@echo off\r\necho '+version+'\r\n');
for(const name of ['BaiduNetdiskTmp','Fiddler2','KingsoftData','leidian9','MuMu共享文件夹','Projects','Scripts','Workspace','测试目录'])fs.mkdirSync(path.join(documents,name));
const importedCode=PROXY_SCRIPT_TEMPLATE+'\n// Imported UI fixture: 中文 <img src=x onerror=alert(1)>\n';
const importedFile=path.join(documents,'preview-proxy.cjs');fs.writeFileSync(importedFile,importedCode);
fs.writeFileSync(path.join(documents,'another-proxy.js'),PROXY_SCRIPT_TEMPLATE);
fs.writeFileSync(path.join(documents,'ignored.txt'),'not a script');
const paginated=path.join(documents,'Scripts');for(let i=0;i<205;i++)fs.writeFileSync(path.join(paginated,'proxy-'+String(i).padStart(3,'0')+'.cjs'),PROXY_SCRIPT_TEMPLATE);
const originalHash=createHash('sha256').update(fs.readFileSync(importedFile)).digest('hex');
const env={...process.env,PATH:bin+path.delimiter+process.env.PATH,MY_GATEWAY_TEST_DATA:root,APPDATA:path.join(root,'appdata'),LOCALAPPDATA:path.join(root,'local-appdata'),CODEX_HOME:path.join(home,'.codex'),CLAUDE_CONFIG_DIR:path.join(home,'.claude'),OPENCODE_CONFIG:path.join(home,'opencode.json'),OPENCODE_DATA_DIR:path.join(home,'open-data'),PI_CODING_AGENT_DIR:path.join(home,'.pi','agent')};
for(const directory of [env.APPDATA,env.LOCALAPPDATA])fs.mkdirSync(directory,{recursive:true});
fs.mkdirSync(env.CODEX_HOME,{recursive:true});fs.writeFileSync(path.join(env.CODEX_HOME,'config.toml'),'approval_policy = "on-request"\n');
let dataRoot=root;if(exe){assert.ok(fs.realpathSync(exe).toLowerCase().startsWith(base.toLowerCase()+path.sep));await seedPackagedData(path.dirname(exe));dataRoot=path.join(path.dirname(exe),'data');}
const received=[],upstream=http.createServer(async(req,res)=>{let text='';for await(const part of req)text+=part;received.push({url:req.url,body:text,auth:req.headers.authorization});res.writeHead(200,{'content-type':'application/json'});res.end('{"id":"fixture","usage":{"input_tokens":20,"output_tokens":2}}');});
await new Promise(resolve=>upstream.listen(0,'127.0.0.1',resolve));
const checks=[],layouts=[],errors=[];let app,page;
const check=text=>{checks.push(text);console.log('PASS '+text);};
const invoke=(method,payload)=>page.evaluate(({method,payload})=>window.gateway.invoke(method,payload),{method,payload});
async function launch(){
 app=exe?await launchIsolatedPackaged({executablePath:exe,env,appData:env.APPDATA}):await electron.launch({args:['.'],env});
 page=await app.firstWindow();page.setDefaultTimeout(20000);page.on('pageerror',error=>errors.push(error.message));await page.waitForSelector('#content h1');
 await app.evaluate(({app},directory)=>app.setPath('documents',directory),documents);
}
async function size(width,height,zoom=1){await app.evaluate(({BrowserWindow},[width,height,zoom])=>{const w=BrowserWindow.getAllWindows()[0];w.setSize(width,height);w.webContents.setZoomFactor(zoom);w.webContents.setBackgroundThrottling(false);},[width,height,zoom]);await page.waitForTimeout(120);}
const closed=id=>page.waitForFunction(id=>!document.getElementById(id).open,id);
const pickerReady=()=>page.waitForFunction(()=>document.querySelector('#action-dialog').open&&document.querySelector('#file-list').getAttribute('aria-busy')==='false');
async function folder(directory){await page.locator('#file-directory').fill(directory);await page.locator('#file-go').click();await page.waitForFunction(directory=>document.querySelector('#file-directory').value===directory&&document.querySelector('#file-list').getAttribute('aria-busy')==='false',directory);}
async function openImport(){await page.locator('[data-script-action="import"]').click();await pickerReady();}
async function editorClosed(){await closed('script-editor');await page.waitForFunction(()=>document.querySelectorAll('.script-card').length>0);}
async function layout(kind,width,height,zoom){
 await size(width,height,zoom);
 const result=await page.evaluate(kind=>{
  const modal=document.querySelector(kind==='editor'?'#script-editor':'#action-dialog'),box=modal.getBoundingClientRect();
  const footer=modal.querySelector(kind==='editor'?'.dialog-footer':'.confirm-actions').getBoundingClientRect();
  const body=modal.querySelector(kind==='editor'?'.script-editor-scroll':'#file-picker');
  const list=modal.querySelector(kind==='editor'?'.code-editor-shell':'#file-list').getBoundingClientRect();
  return{kind,viewportWidth:innerWidth,viewportHeight:innerHeight,x:box.x,y:box.y,right:box.right,bottom:box.bottom,scrollWidth:modal.scrollWidth,clientWidth:modal.clientWidth,bodyScrollWidth:body.scrollWidth,bodyWidth:body.clientWidth,footer:{top:footer.top,bottom:footer.bottom},listHeight:list.height,badImages:[...document.images].filter(i=>!i.complete||i.naturalWidth===0).map(i=>i.src)};
 },kind);
 assert.ok(result.x>=0&&result.y>=0&&result.right<=result.viewportWidth+1&&result.bottom<=result.viewportHeight+1,JSON.stringify(result));
 assert.ok(result.scrollWidth<=result.clientWidth+1&&result.bodyScrollWidth<=result.bodyWidth+1,JSON.stringify(result));
 assert.ok(result.footer.bottom<=result.viewportHeight+1&&result.footer.top>=result.y,JSON.stringify(result));assert.ok(result.listHeight>=100,JSON.stringify(result));assert.deepEqual(result.badImages,[]);
 layouts.push({width,height,zoom,...result});
}
async function waitInstances(count){return pollPage(page,async count=>{const s=await window.gateway.invoke('scriptList');return s.instances.length===count&&s.instances.every(i=>i.status==='running')?s:false;},count);}
async function send(providerId,port){return app.evaluate(async({app,safeStorage},{providerId,port})=>{const fs=process.getBuiltinModule('node:fs'),path=process.getBuiltinModule('node:path'),state=JSON.parse(fs.readFileSync(path.join(app.getPath('userData'),'state.json'),'utf8')),token=safeStorage.decryptString(Buffer.from(state.gatewayToken,'base64'));const response=await fetch('http://127.0.0.1:'+port+'/codex/v1/responses',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({model:providerId+'/fixture-model',input:'LOCAL_UI_FIXTURE'})});await response.text();return response.status;},{providerId,port});}
try{
 await launch();const port=await new Promise((resolve,reject)=>{const server=net.createServer();server.once('error',reject);server.listen(0,'127.0.0.1',()=>{const port=server.address().port;server.close(()=>resolve(port));});});
 await invoke('saveGatewayPort',port);if(!(await invoke('snapshot')).runtime.running)await invoke('toggleGateway');
 const ids=[];for(const name of ['A','B'])ids.push((await invoke('saveProvider',{name:'脚本测试供应商 '+name,baseUrl:'http://127.0.0.1:'+upstream.address().port+'/tenant/'+name+'/v1',key:'LOCAL_SCRIPT_FIXTURE_'+name,protocols:['responses'],models:[{id:'fixture-model',clients:['codex']}],clientModes:{codex:'aggregate'}})).id);
 await invoke('setClient',{client:'codex',mode:'aggregate',providerIds:ids,modelIds:ids.map(id=>id+'/fixture-model'),defaultModel:ids[0]+'/fixture-model'});
 await page.locator('.nav[data-page="scripts"]').click();await page.waitForSelector('.script-empty');await size(1260,1000);
 assert.equal(await page.locator('.script-log-toolbar .history-select-trigger').count(),3);await page.screenshot({path:path.join(root,'scripts-reference.png')});
 await openImport();assert.equal(await page.locator('#action-dialog').getAttribute('data-file-purpose'),'script-import');
 assert.equal(await page.locator('.file-entry[data-name="ignored.txt"]').count(),0);assert.equal(await page.locator('#file-prev').isDisabled(),true);assert.equal(await page.locator('#file-next').isDisabled(),true);
 await size(1260,1254);await page.screenshot({path:path.join(root,'script-import-reference.png')});
 for(const [width,height,zoom] of [[1260,1000,1],[1060,720,1],[1500,960,1.25],[1260,1254,1]])await layout('import',width,height,zoom);
 await size(1260,1000);await page.keyboard.press('Escape');await closed('action-dialog');assert.equal(await page.locator('#script-editor').isVisible(),false);
 check('reference script picker lists only directories and JS/CJS, fits small windows and 125% zoom, and Escape cancels without creating a script');
 await openImport();await page.locator('.file-entry[data-name="Scripts"]').click();await page.waitForFunction(()=>document.querySelectorAll('.file-entry').length===200&&document.querySelector('#file-list').getAttribute('aria-busy')==='false');
 await page.locator('#file-next').click();await page.waitForFunction(()=>document.querySelectorAll('.file-entry').length===5);assert.equal(await page.locator('#file-next').isDisabled(),true);
 await page.locator('#file-prev').click();await page.waitForFunction(()=>document.querySelectorAll('.file-entry').length===200);await page.locator('#file-up').click();await page.waitForFunction(directory=>document.querySelector('#file-directory').value===directory&&document.querySelector('#file-list').getAttribute('aria-busy')==='false',documents);
 await page.locator('#file-search').fill('preview');await page.waitForFunction(()=>document.querySelectorAll('.file-entry').length===1&&document.querySelector('#file-list').getAttribute('aria-busy')==='false');
 await page.locator('.file-entry').click();assert.equal(await page.locator('#file-path').inputValue(),importedFile);assert.equal(await page.locator('.file-entry').getAttribute('aria-pressed'),'true');
 await page.locator('#file-path').fill(path.join(documents,'ignored.txt'));await page.locator('#delete-confirm').click();await page.waitForFunction(()=>document.querySelector('#delete-error').textContent.includes('文件类型')&&document.querySelector('#action-dialog').dataset.phase==='ready');
 await page.locator('#file-path').fill(importedFile);await page.locator('#delete-confirm').click();await closed('action-dialog');await page.waitForSelector('#script-editor[open]');assert.equal(await page.locator('#script-code').inputValue(),importedCode);assert.equal(await page.locator('#script-name').inputValue(),'preview-proxy');
 check('folder navigation, 205-file pagination, actual search/selection and extension errors lead to the real imported code without changing the original');
 await page.locator('#script-cancel').click();await page.locator('[data-script-action="new"]').click();await page.waitForSelector('#script-editor[open]');
 assert.equal(await page.locator('#script-enabled').isChecked(),false);assert.equal(await page.locator('#script-code').inputValue(),PROXY_SCRIPT_TEMPLATE);assert.equal(await page.locator('#script-binding-details').getAttribute('open'),null);
 await size(1260,1254);await page.screenshot({path:path.join(root,'script-editor-reference.png')});
 for(const [width,height,zoom] of [[1260,1000,1],[1060,720,1],[1500,960,1.25],[1260,1254,1]])await layout('editor',width,height,zoom);
 await size(1260,1000);await page.locator('#script-code').fill('// unsaved draft');await page.locator('#script-example').click();await page.waitForSelector('#action-dialog[open]');assert.equal(await page.locator('#action-dialog').getAttribute('data-file-purpose'),'');await page.locator('#delete-cancel').click();await closed('action-dialog');assert.equal(await page.locator('#script-code').inputValue(),'// unsaved draft');
 await page.locator('#script-example').click();await page.locator('#delete-confirm').click();await closed('action-dialog');assert.equal(await page.locator('#script-code').inputValue(),PROXY_SCRIPT_TEMPLATE);
 await page.locator('#script-code').focus();await page.locator('#script-code').evaluate(el=>el.setSelectionRange(0,0));await page.keyboard.press('Tab');assert.equal((await page.locator('#script-code').inputValue()).slice(0,2),'  ');
 const longCode=PROXY_SCRIPT_TEMPLATE+'\n'+Array.from({length:120},(_,i)=>'// scroll '+i+' 中文 <img src=x onerror=alert(1)>').join('\n');await page.locator('#script-code').fill(longCode);await page.locator('#script-code').evaluate(el=>{el.scrollTop=500;el.dispatchEvent(new Event('scroll'));});
 assert.equal(await page.locator('#script-highlight img').count(),0);assert.equal((await page.locator('#script-line-numbers').textContent()).split('\n').length,longCode.split('\n').length);
 assert.equal(await page.locator('#script-highlight').evaluate(el=>el.style.transform),await page.locator('#script-code').evaluate(el=>`translate(${-el.scrollLeft}px, ${-el.scrollTop}px)`));
 await page.evaluate(()=>{Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async value=>{window.__fixtureCopiedCode=value;}}});});await page.locator('#script-copy-code').click();assert.equal(await page.evaluate(()=>window.__fixtureCopiedCode),longCode);
 await page.locator('#script-expand-code').click();assert.equal(await page.locator('#script-expand-code').getAttribute('aria-pressed'),'true');assert.equal(await page.locator('.script-editor-name').isVisible(),false);await page.locator('#script-expand-code').click();assert.equal(await page.locator('#script-code').inputValue(),longCode);
 check('editor keeps disabled defaults, highlighted source and line numbers, safe markup, Tab indentation, synchronized scrolling, copy, expand/restore and confirmed example replacement');
 await page.locator('#script-code').fill(PROXY_SCRIPT_TEMPLATE);await page.locator('#script-name').fill('UI 草稿');await page.locator('#script-import-code').click();await pickerReady();await page.locator('#delete-cancel').click();await closed('action-dialog');assert.equal(await page.locator('#script-code').inputValue(),PROXY_SCRIPT_TEMPLATE);assert.equal(await page.locator('#script-name').inputValue(),'UI 草稿');
 await page.locator('#script-import-code').click();await pickerReady();await page.locator('#file-path').fill(importedFile);await page.locator('#delete-confirm').click();await closed('action-dialog');assert.equal(await page.locator('#script-code').inputValue(),importedCode);
 await page.locator('#script-name').fill('');await page.locator('#script-save').click();await page.waitForFunction(()=>document.querySelector('#script-form-error').textContent.length>0);assert.equal(await page.locator('#script-editor').isVisible(),true);
 await page.locator('#script-name').fill('参考代理脚本');await page.locator('#script-binding-details summary').click();for(const id of ids)await page.locator('[data-script-binding="'+id+'"]').check();assert.equal(await page.locator('#script-binding-summary').textContent(),'已绑定 2 家');
 await page.locator('#script-enabled').check();await page.locator('#script-save').click();await page.waitForSelector('#action-dialog[data-kind="trust"][open]');await page.locator('#delete-cancel').click();await closed('action-dialog');await page.waitForFunction(()=>!document.querySelector('#script-save').disabled);assert.equal((await invoke('scriptList')).scripts.length,0);assert.equal(await page.locator('#script-editor').isVisible(),true);
 await page.locator('#script-enabled').uncheck();await page.locator('#script-save').click();await editorClosed();const saved=(await invoke('scriptList')).scripts[0],managedPath=saved.managedPath;assert.ok(fs.existsSync(managedPath));assert.equal(fs.readFileSync(managedPath,'utf8'),importedCode);assert.equal(saved.enabled,false);
 check('nested import cancellation preserves drafts; save errors remain visible; bindings update; rejected trust does not save; disabled save creates an independent managed copy');
 await page.locator('[data-script-action="edit"]').click();await page.waitForSelector('#script-editor[open]');assert.equal(await page.locator('#script-editor-title').textContent(),'编辑代理脚本');assert.equal(await page.locator('#script-name').inputValue(),'参考代理脚本');await page.locator('#script-enabled').check();await page.locator('#script-save').click();await page.waitForSelector('#action-dialog[data-kind="trust"][open]');await page.locator('#delete-confirm').click();await editorClosed();const running=await waitInstances(2);assert.notEqual(running.instances[0].pid,running.instances[1].pid);assert.notEqual(running.instances[0].port,running.instances[1].port);
 assert.equal(await send(ids[0],port),200);assert.equal(await send(ids[1],port),200);assert.equal(received.length,2);assert.ok(received[0].url.startsWith('/tenant/A/v1/'));assert.ok(received[1].url.startsWith('/tenant/B/v1/'));
 await page.locator('[data-script-action="refresh"]').click();await page.waitForSelector('.script-log-table');await chooseHistorySelect(page,'script-log-provider',ids[0]);await page.waitForFunction(()=>[...document.querySelectorAll('.script-log-table tbody tr')].every(row=>row.innerText.includes('脚本测试供应商 A')));
 await page.locator('#script-log-level-trigger').click();await page.keyboard.press('End');await page.keyboard.press('Enter');assert.equal(await page.locator('#script-log-level').inputValue(),'error');await chooseHistorySelect(page,'script-log-level','all');await chooseHistorySelect(page,'script-log-provider','all');
 await chooseHistorySelect(page,'script-log-script',saved.id);await chooseHistorySelect(page,'script-log-page-size','20');
 for(const [width,height,zoom] of [[1260,1000,1],[1060,720,1],[1500,960,1.25]]){
  await size(width,height,zoom);await page.locator('.script-log-pagination').scrollIntoViewIfNeeded();
  const boxes=await page.locator('.script-log-panel').evaluate(panel=>{const p=panel.getBoundingClientRect(),f=panel.querySelector('.script-log-pagination').getBoundingClientRect(),t=panel.querySelector('.history-select-trigger[id="script-log-page-size-trigger"]').getBoundingClientRect();return{panelTop:p.top,panelBottom:p.bottom,footerTop:f.top,footerBottom:f.bottom,triggerBottom:t.bottom,viewport:innerHeight};});
  assert.ok(boxes.footerTop>=boxes.panelTop&&boxes.footerBottom<=boxes.panelBottom+1&&boxes.triggerBottom<=boxes.viewport+1,JSON.stringify(boxes));
  await page.locator('#script-log-page-size-trigger').click();await page.keyboard.press('Escape');
 }
 check('all four rounded log filters remain operable; log pagination stays inside its panel and reachable at normal, minimum and 125% sizes');
 await size(1260,1000);await page.locator('#content').evaluate(content=>content.scrollTop=0);await page.locator('h1').click();await page.locator('#toast').evaluate(toast=>toast.className='');await page.waitForFunction(()=>Number(getComputedStyle(document.querySelector('#toast')).opacity)===0);
 await page.screenshot({path:path.join(root,'scripts-populated-reference.png')});
 check('explicit trust starts separate supplier proxy instances; actual local requests succeed through the saved code, and rounded log filters preserve real query behavior');
 await page.locator('[data-script-action="edit"]').click();await page.waitForSelector('#script-editor[open]');await page.locator('#script-code').fill(importedCode+'\n// changed code');await page.locator('#script-save').click();await page.waitForSelector('#action-dialog[data-kind="trust"][open]');await page.locator('#delete-cancel').click();await closed('action-dialog');await page.waitForFunction(()=>!document.querySelector('#script-save').disabled);assert.equal((await invoke('scriptGet',saved.id)).code,importedCode);await page.locator('#script-cancel').click();
 await app.close();app=null;await launch();await page.locator('.nav[data-page="scripts"]').click();await page.waitForSelector('.script-card');await waitInstances(2);assert.equal(await send(ids[0],port),200);assert.equal((await invoke('scriptGet',saved.id)).code,importedCode);assert.equal(fs.readFileSync(managedPath,'utf8'),importedCode);
 check('changed enabled code requires renewed trust; cancellation preserves the approved script; cold restart retains code, bindings and working proxy instances');
 await page.evaluate(()=>{window.__fixtureExport=window.gateway.invoke('exportProviders');});await pickerReady();assert.equal(await page.locator('#action-dialog').getAttribute('data-file-purpose'),'');assert.equal(await page.locator('#file-overwrite-label').isVisible(),true);const exportFile=path.join(documents,'providers-export.json');await page.locator('#file-path').fill(exportFile);await page.locator('#delete-confirm').click();await closed('action-dialog');assert.equal((await page.evaluate(()=>window.__fixtureExport)).count,2);assert.equal(JSON.parse(fs.readFileSync(exportFile,'utf8')).providers.length,2);
 await page.locator('[data-script-action="delete"]').click();await page.waitForSelector('#action-dialog[open]');await page.locator('#delete-cancel').click();await closed('action-dialog');assert.equal((await invoke('scriptList')).scripts.length,1);await page.locator('[data-script-action="delete"]').click();await page.locator('#delete-confirm').click();await closed('action-dialog');await pollPage(page,async()=>{const s=await window.gateway.invoke('scriptList');return s.scripts.length===0&&s.instances.length===0;});assert.equal(fs.existsSync(managedPath),false);assert.equal(createHash('sha256').update(fs.readFileSync(importedFile)).digest('hex'),originalHash);
 check('shared JSON export still writes validated output; script deletion supports cancellation, removes only its managed copy/instances, and preserves the original import');
 assert.deepEqual(errors,[]);const report={passed:true,packaged:!!exe,root,dataRoot,checks,layouts,errors,originalUnchanged:true};fs.writeFileSync('.test-artifacts/script-editor-ui-'+(exe?'packaged':'source')+'.json',JSON.stringify(report,null,2));console.log(JSON.stringify({passed:true,root,checks:checks.length,layouts:layouts.length},null,2));
}catch(error){if(page&&!page.isClosed())await page.screenshot({path:path.join(root,'failure.png')}).catch(()=>{});console.error('Artifacts: '+root);throw error;}
finally{if(app)await app.close();upstream.closeAllConnections();await new Promise(resolve=>upstream.close(resolve));}
