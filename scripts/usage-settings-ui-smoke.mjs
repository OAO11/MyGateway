import {_electron as electron} from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';
import {seedPackagedData} from './packaged-fixture.mjs';
import {launchIsolatedPackaged} from './isolated-packaged-launch.mjs';
import {chooseHistorySelect} from './history-select-smoke-helper.mjs';

const base=path.resolve('.test-artifacts');
const root=fs.mkdtempSync(path.join(base,'usage-settings-ui-'));
const executablePath=process.env.MY_GATEWAY_USAGE_SETTINGS_EXE;
const home=path.join(root,'clients');
const env={...process.env,MY_GATEWAY_TEST_DATA:root,APPDATA:path.join(root,'appdata'),LOCALAPPDATA:path.join(root,'local-appdata'),CODEX_HOME:path.join(home,'.codex'),CLAUDE_CONFIG_DIR:path.join(home,'.claude'),OPENCODE_CONFIG:path.join(home,'opencode.json'),OPENCODE_DATA_DIR:path.join(home,'open-data'),XDG_CONFIG_HOME:path.join(home,'.config'),XDG_DATA_HOME:path.join(home,'.local','share'),PI_CODING_AGENT_DIR:path.join(home,'.pi','agent')};
if(executablePath){assert.ok(fs.realpathSync(executablePath).toLowerCase().startsWith(base.toLowerCase()+path.sep));await seedPackagedData(path.dirname(executablePath));}
const checks=[],layouts=[],errors=[];
const check=message=>{checks.push(message);console.log('PASS '+message);};
let app,page;
const start=async()=>{
 app=executablePath?await launchIsolatedPackaged({executablePath,env,appData:env.APPDATA}):await electron.launch({args:['.'],env});
 page=await app.firstWindow();page.setDefaultTimeout(20000);page.on('pageerror',e=>errors.push(e.message));await page.waitForSelector('#content h1');
};
const invoke=(method,payload)=>page.evaluate(({method,payload})=>window.gateway.invoke(method,payload),{method,payload});
const settled=()=>page.waitForFunction(()=>document.querySelector('.usage-records')?.getAttribute('aria-busy')==='false');
async function size(width,height,zoom=1){await app.evaluate(({BrowserWindow},[w,h,z])=>{const win=BrowserWindow.getAllWindows()[0];win.setSize(w,h);win.webContents.setZoomFactor(z);win.webContents.setBackgroundThrottling(false);},[width,height,zoom]);await page.waitForTimeout(180);}
async function nav(id){await page.locator('.nav[data-page='+id+']').click();await page.waitForFunction(id=>document.body.dataset.page===id,id);if(id==='usage')await settled();}
async function freePort(){return new Promise((resolve,reject)=>{const server=net.createServer();server.on('error',reject);server.listen(0,'127.0.0.1',()=>{const port=server.address().port;server.close(()=>resolve(port));});});}
async function inspectLayout(label){
 const result=await page.evaluate(()=>{
  const content=document.querySelector('#content'),records=document.querySelector('.usage-records'),footer=document.querySelector('.usage-pagination');
  const box=content.getBoundingClientRect();
  return{page:document.body.dataset.page,viewport:[innerWidth,innerHeight],overflowX:content.scrollWidth-content.clientWidth,overflowY:content.scrollHeight-content.clientHeight,records:records?.clientHeight,footerBottom:footer?.getBoundingClientRect().bottom,mainBottom:box.bottom,brokenImages:[...document.querySelectorAll('img')].filter(img=>!img.complete||!img.naturalWidth).map(img=>img.src)};
 });
 layouts.push({label,...result});fs.writeFileSync(path.join(root,'layouts.json'),JSON.stringify(layouts,null,2));console.log('LAYOUT '+label+' records='+result.records);assert.ok(result.overflowX<=1,JSON.stringify(result));assert.deepEqual(result.brokenImages,[]);
 if(result.page==='usage'){assert.ok(result.overflowY<=1,JSON.stringify(result));assert.ok(result.records>=65,JSON.stringify(result));await page.locator('.usage-pagination').scrollIntoViewIfNeeded();assert.ok(await page.locator('.usage-pagination').isVisible());}
}
try {
 await start();const initial=await invoke('snapshot');const port=await freePort();await invoke('saveGatewayPort',port);if(!(await invoke('snapshot')).runtime.running)await invoke('toggleGateway');
 await size(1260,1254);await nav('usage');
 assert.equal(await page.locator('#usage-total-requests').textContent(),'0');
 assert.equal(await page.locator('#usage-total-tokens').textContent(),'—');
 assert.equal(await page.locator('.usage-filters .history-select-trigger').count(),3);
 assert.equal(await page.locator('.usage-token-breakdown > span').first().isVisible(),true);
 await page.screenshot({path:path.join(root,'usage-empty.png')});await inspectLayout('empty reference');
 for(const id of ['usage-range','usage-provider','usage-model','usage-status','usage-page-size']){
  await page.locator('#'+id+'-trigger').click();
  const bounds=await page.locator('#'+id+'-menu').evaluate(menu=>{const b=menu.getBoundingClientRect();return{open:menu.matches(':popover-open'),x:b.x,y:b.y,right:b.right,bottom:b.bottom,w:innerWidth,h:innerHeight};});
  assert.ok(bounds.open&&bounds.x>=0&&bounds.y>=0&&bounds.right<=bounds.w&&bounds.bottom<=bounds.h,JSON.stringify(bounds));
  await page.keyboard.press('Escape');assert.equal(await page.locator('#'+id+'-trigger').getAttribute('aria-expanded'),'false');
 }
 await page.locator('#usage-range-trigger').click();await page.screenshot({path:path.join(root,'usage-date-menu.png')});await page.keyboard.press('Escape');
 await chooseHistorySelect(page,'usage-range','custom');await settled();assert.ok(await page.locator('#usage-from-trigger').isVisible());assert.ok(await page.locator('#usage-to-trigger').isVisible());
 await chooseHistorySelect(page,'usage-range','today');await settled();
 await page.locator('#usage-range-trigger').focus();await page.keyboard.press('Enter');await page.keyboard.press('Home');await page.keyboard.press('ArrowDown');await page.keyboard.press('Enter');await settled();assert.equal(await page.locator('#usage-range').inputValue(),'yesterday');
 await chooseHistorySelect(page,'usage-range','today');await settled();
 assert.ok(await page.locator('.usage-chart-svg').isVisible());assert.ok(await page.locator('.usage-token-breakdown > span').first().isVisible());
 
 check('empty state, unknown usage, all five rounded selectors, keyboard selection and always-visible details');
 for(const [w,h,z] of [[1260,1000,1],[1060,720,1],[1500,960,1.25],[1060,720,1.25]]){
  await size(w,h,z);await inspectLayout('usage details '+[w,h,z]);
  await chooseHistorySelect(page,'usage-range','custom');await settled();await inspectLayout('usage expanded custom '+[w,h,z]);
  await chooseHistorySelect(page,'usage-range','today');await settled();
 }
 check('usage layout keeps records and pagination accessible across window sizes and 125% zoom');
 await size(1260,1254);await nav('settings');await inspectLayout('settings reference');
 assert.equal(await page.locator('.menu-sort-row').count(),9);
 assert.ok(await page.locator('.menu-sort-row').first().locator('[data-action=menu-up]').isDisabled());
 assert.ok(await page.locator('.menu-sort-row').last().locator('[data-action=menu-down]').isDisabled());
 await page.mouse.move(230,110);await page.screenshot({path:path.join(root,'settings.png')});
 const color=await page.locator('[data-menu-item=providers] .menu-item-emblem').getAttribute('data-menu-color');
 await page.locator('[data-action=menu-up][data-menu-id=providers]').click();
 assert.equal(await page.locator('.menu-sort-row').first().getAttribute('data-menu-item'),'providers');
 assert.equal(await page.locator('[data-menu-item=providers] .menu-item-emblem').getAttribute('data-menu-color'),color);
 await page.locator('[data-action=save-menu-order]').click();await page.waitForFunction(()=>document.querySelector('.sidebar nav .nav').dataset.page==='providers');
 await page.waitForFunction(()=>document.querySelector('[data-action=save-menu-order]').disabled);await page.waitForTimeout(350);
 await page.locator('[data-menu-item=overview]').scrollIntoViewIfNeeded();
 await page.evaluate(()=>{window.menuDragEvents=[];for(const name of ['dragstart','dragover','drop','dragend'])document.addEventListener(name,e=>window.menuDragEvents.push({name,item:e.target.closest('[data-menu-item]')?.dataset.menuItem}),{capture:true});});
 await page.locator('[data-menu-item=overview] .menu-drag').dragTo(page.locator('[data-menu-item=providers] .menu-drag'));
 console.log('DRAG '+JSON.stringify(await page.evaluate(()=>window.menuDragEvents)));
 assert.equal(await page.locator('.menu-sort-row').first().getAttribute('data-menu-item'),'overview');
 await page.locator('[data-action=save-menu-order]').click();await page.waitForFunction(()=>document.querySelector('.sidebar nav .nav').dataset.page==='overview');
 await page.locator('[data-action=menu-up][data-menu-id=providers]').click();await page.locator('[data-action=menu-default]').click();
 assert.equal(await page.locator('.menu-sort-row').first().getAttribute('data-menu-item'),'overview');await page.locator('[data-action=save-menu-order]').click();
 check('all nine menu entries, boundary buttons, stable icon colors, drag ordering, save and restore defaults');
 const busy=net.createServer();await new Promise(resolve=>busy.listen(0,'127.0.0.1',resolve));
 try{await page.locator('#gateway-port').fill(String(busy.address().port));await page.locator('[data-action=save-gateway-port]').click();await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('已被占用'));assert.equal((await invoke('snapshot')).runtime.port,port);}finally{await new Promise(resolve=>busy.close(resolve));}
 await page.locator('#gateway-port').focus();await page.evaluate(()=>window.settingsPortField=document.querySelector('#gateway-port'));
 await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.send('gateway:changed'));await page.waitForTimeout(350);
 assert.ok(await page.evaluate(()=>document.activeElement===window.settingsPortField&&document.querySelector('#gateway-port')===window.settingsPortField));
 check('occupied port preserves previous listener and background refresh preserves the focused port draft');
 const nextPort=await freePort();await page.locator('#gateway-port').fill(String(nextPort));await page.locator('[data-action=save-gateway-port]').click();await page.waitForFunction(port=>document.querySelector('#gateway-address').textContent.endsWith(':'+port),nextPort);
 assert.equal((await invoke('snapshot')).runtime.port,nextPort);
 const response=await fetch('http://127.0.0.1:'+nextPort+'/codex/v1/models');assert.equal(response.status,401);
 assert.ok(await page.locator('.settings-storage-panel').count());assert.ok(await page.locator('.settings-backup-panel').count());assert.ok(await page.locator('#autostart').getAttribute('aria-label'));
 for(const [w,h,z] of [[1060,720,1],[1500,960,1.25],[1060,720,1.25]]){
  await size(w,h,z);await inspectLayout('settings '+[w,h,z]);await page.locator('[data-action=save-menu-order]').scrollIntoViewIfNeeded();assert.ok(await page.locator('[data-action=save-menu-order]').isVisible());
  await page.locator('.settings-backup-panel').scrollIntoViewIfNeeded();assert.ok(await page.locator('.settings-backup-panel').isVisible());
 }
 check('live gateway port save and retained desktop/storage/backup controls remain reachable in small windows');
 await page.locator('[data-action=menu-up][data-menu-id=providers]').click();await page.locator('[data-action=save-menu-order]').click();await page.waitForFunction(()=>document.querySelector('.sidebar nav .nav').dataset.page==='providers');
 await app.close();app=null;await start();
 const state=await invoke('snapshot');assert.equal(state.runtime.port,nextPort);assert.equal(state.menuOrder[0],'providers');
 assert.deepEqual(errors,[]);check('port and menu ordering survive cold restart; no renderer errors');
 const report={passed:true,root,executablePath:executablePath||'source',version:JSON.parse(fs.readFileSync('package.json','utf8')).version,checks,layouts,errors};
 fs.writeFileSync(path.join(root,'verified.json'),JSON.stringify(report,null,2));fs.writeFileSync('.test-artifacts/usage-settings-ui-'+(executablePath?'packaged':'source')+'.json',JSON.stringify(report,null,2));console.log('REPORT '+path.join(root,'verified.json'));
} catch(error) {
 if(page&&!page.isClosed()){await page.screenshot({path:path.join(root,'failure.png')}).catch(()=>{});console.log('FAILURE SCREENSHOT '+path.join(root,'failure.png'));}
 throw error;
} finally {if(app)await app.close();}
