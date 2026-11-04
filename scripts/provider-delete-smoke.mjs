import {_electron as electron} from 'playwright';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';
import {UsageDatabase} from '../src/core/usage-db.js';
import {seedPackagedData} from './packaged-fixture.mjs';
import {pollPage} from './poll-page.mjs';
const base=path.resolve('.test-artifacts'),root=fs.mkdtempSync(path.join(base,'provider-delete-ui-')),exe=process.env.MY_GATEWAY_PROVIDER_DELETE_EXE,home=path.join(root,'clients'),bin=path.join(root,'bin');
fs.mkdirSync(bin,{recursive:true});
for(const [name,version]of Object.entries({codex:'0.164.0',claude:'2.1.309',opencode:'1.19.4',pi:'1.4.0'}))fs.writeFileSync(path.join(bin,name+'.cmd'),'@echo off\r\necho '+version+'\r\n');
const env={...process.env,PATH:bin+path.delimiter+process.env.PATH,MY_GATEWAY_TEST_DATA:root,CODEX_HOME:path.join(home,'.codex'),CLAUDE_CONFIG_DIR:path.join(home,'.claude'),OPENCODE_CONFIG:path.join(home,'.config','opencode','opencode.json'),OPENCODE_DATA_DIR:path.join(home,'.local','share','opencode'),XDG_CONFIG_HOME:path.join(home,'.config'),XDG_DATA_HOME:path.join(home,'.local','share'),PI_CODING_AGENT_DIR:path.join(home,'.pi','agent')};
if(exe){assert.ok(fs.realpathSync(exe).toLowerCase().startsWith(fs.realpathSync(base).toLowerCase()+path.sep));await seedPackagedData(path.dirname(exe));}
const dataRoot=exe?path.join(path.dirname(exe),'data'):root,db=new UsageDatabase(dataRoot);
db.record({id:'retained-provider-history',startedAt:Date.now(),client:'codex',providerId:'historic-id',provider:'Deleted history fixture',model:'m',endpoint:'responses',status:200,outcome:'success',durationMs:20,inputTokens:10,newInputTokens:10,outputTokens:5,totalTokens:15});db.close();
let app,page;const checks=[],errors=[];
const invoke=(method,payload)=>page.evaluate(({method,payload})=>window.gateway.invoke(method,payload),{method,payload});
const launch=async()=>{app=await electron.launch(exe?{executablePath:exe,env}:{args:['.'],env});page=await app.firstWindow();page.on('pageerror',error=>errors.push(error.message));await page.waitForSelector('#content h1');await app.evaluate(({dialog,BrowserWindow})=>{globalThis.providerDeleteNativeDialogs=0;for(const method of ['showMessageBox','showMessageBoxSync','showErrorBox'])dialog[method]=()=>{globalThis.providerDeleteNativeDialogs++;throw new Error('Unexpected native dialog');};BrowserWindow.getAllWindows()[0].showInactive();});};
const modal=()=>page.waitForFunction(()=>document.querySelector('#action-dialog').open&&document.querySelector('#action-dialog').dataset.phase==='ready');
const hash=file=>fs.existsSync(file)?crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'):null;
const pick=id=>page.locator('input[data-provider-select="'+id+'"]');
try{
 await launch();
 const probe=net.createServer();await new Promise(resolve=>probe.listen(0,'127.0.0.1',resolve));const port=probe.address().port;await new Promise(resolve=>probe.close(resolve));await invoke('saveGatewayPort',port);
 const saved=[];for(const [name,enabled]of [['Delete Alpha',true],['Delete Beta <img src=x onerror=bad()>',true],['Keep Gamma',true],['Stopped Delta',false]])saved.push(await invoke('saveProvider',{name,enabled,baseUrl:'http://127.0.0.1:3',key:'PROVIDER_DELETE_FIXTURE_KEY',protocols:['responses','messages','chat'],models:[{id:'m',listed:true}]}));
 const [a,b,c,d]=saved.map(item=>item.id),all=[a,b,c],modelIds=all.map(id=>id+'/m');
 for(const [client,mode,providerId,ids,models,defaultModel]of [['codex','direct',a,all,modelIds,a+'/m'],['claude','direct',c,[c],[c+'/m'],c+'/m'],['opencode','providers','',all,modelIds,b+'/m'],['pi','aggregate',b,all,modelIds,b+'/m']]){
  const result=await invoke('setClient',{client,mode,activeProviderId:providerId,providerIds:ids,modelIds:models,defaultModel});assert.ok((result.autoSync||[]).every(item=>!['error','cancelled'].includes(item.status)),JSON.stringify(result));
 }
 const before=await invoke('snapshot'),configFiles=Object.values(before.paths).filter(file=>typeof file==='string'),configBefore=Object.fromEntries(configFiles.map(file=>[file,hash(file)]));
 const session=path.join(home,'retained-session.jsonl');fs.writeFileSync(session,'fixture session history');const sessionHash=hash(session);
 await page.locator('.nav[data-page=providers]').click();await page.waitForSelector('[data-provider-row]');
 assert.equal(await page.locator('[data-action=delete-providers]').isDisabled(),true);
 await pick(b).check();await page.locator('#provider-search').fill('Delete Alpha');await page.locator('#provider-select-all').check();
 assert.ok((await page.locator('[data-action=delete-providers]').textContent()).includes('（2）'));
 await page.locator('#provider-search').fill('');assert.equal(await pick(a).isChecked(),true);assert.equal(await pick(b).isChecked(),true);assert.equal(await pick(c).isChecked(),false);assert.equal(await pick(d).isChecked(),false);
 checks.push('batch delete disabled without selection; selected IDs survive search and select-all affects only filtered suppliers');
 const inventoryFile=path.join(exe?path.join(dataRoot,'profile'):root,'state.json'),inventoryBefore=hash(inventoryFile);
 await page.locator('[data-action=delete-providers]').click();await modal();assert.ok((await page.locator('#delete-title').textContent()).includes('2 个供应商'));assert.equal(await page.locator('#delete-confirm').textContent(),'删除 2 个供应商');
 await page.locator('#action-details summary').click();const details=await page.locator('#action-details-content').textContent();assert.ok(details.includes('Delete Alpha'));assert.ok(details.includes('Delete Beta <img'));assert.ok(!details.includes('Keep Gamma'));assert.ok(!details.includes('PROVIDER_DELETE_FIXTURE_KEY'));assert.equal(await page.locator('#action-details-content img').count(),0);
 await page.screenshot({path:path.join(root,'batch-delete-confirm.png')});await page.keyboard.press('Escape');await page.waitForFunction(()=>!document.querySelector('#action-dialog').open);assert.equal(hash(inventoryFile),inventoryBefore);assert.deepEqual((await invoke('snapshot')).clients,before.clients);assert.equal((await invoke('snapshot')).providers.length,4);assert.equal(await pick(a).isChecked(),true);
 checks.push('one custom confirmation lists exact selection without keys/HTML; Escape cancels with inventory, routing and selection preserved');
 for(const ids of [[],[a,'missing-id']]){await assert.rejects(()=>invoke('deleteProviders',ids));assert.equal(hash(inventoryFile),inventoryBefore);assert.equal(await page.locator('#action-dialog').evaluate(el=>el.open),false);}
 checks.push('empty and stale batch payloads fail before any deletion or confirmation');
 for(const width of [1260,1060]){await app.evaluate(({BrowserWindow},width)=>BrowserWindow.getAllWindows()[0].setSize(width,840),width);await page.waitForTimeout(120);assert.equal(await page.locator('#content').evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);assert.equal(await page.locator('[data-action=delete-providers]').isVisible(),true);}
 await page.screenshot({path:path.join(root,'provider-list.png')});checks.push('batch action and existing provider table fit normal and minimum desktop widths');
 await page.locator('[data-action=delete-providers]').click();await modal();await page.locator('#delete-confirm').click();await pollPage(page,async()=>(await window.gateway.invoke('snapshot')).providers.length===2);await page.waitForFunction(()=>!document.querySelector('#action-dialog').open);
 const after=await invoke('snapshot');assert.deepEqual(after.providers.map(p=>p.id),[c,d]);
 for(const [client,selection]of Object.entries(after.clients)){assert.deepEqual(selection.providerIds,[c]);assert.deepEqual(selection.modelIds,[c+'/m']);assert.equal(selection.defaultModel,client==='claude'?c+'/m':'');assert.equal(selection.activeProviderId,client==='claude'?c:'');}
 for(const client of ['codex','opencode','pi'])assert.equal(after.syncStatus[client].dirty,true);assert.equal(after.syncStatus.claude.dirty,false);
 assert.deepEqual(Object.fromEntries(configFiles.map(file=>[file,hash(file)])),configBefore);assert.equal(hash(session),sessionHash);assert.equal((await invoke('usageQuery',{range:'all'})).totalRows,1);
 await pollPage(page,()=>document.querySelector('[data-action=delete-providers]')?.disabled===true);
 checks.push('one confirmed batch removes exactly two suppliers and all associated route/default selections; unrelated supplier remains clean; configs, sessions and usage history unchanged');
 await page.locator('[data-action=delete][data-id="'+c+'"]').click();await modal();await page.locator('#delete-cancel').click();await page.waitForFunction(()=>!document.querySelector('#action-dialog').open);assert.equal((await invoke('snapshot')).providers.length,2);
 await page.locator('[data-action=delete][data-id="'+d+'"]').click();await modal();await page.locator('#delete-confirm').click();await pollPage(page,async()=>(await window.gateway.invoke('snapshot')).providers.length===1);
 checks.push('existing single deletion shares the same custom confirmation and remains cancellable; disabled suppliers can be deleted');
 await page.locator('#provider-select-all').check();await page.locator('[data-action=delete-providers]').click();await modal();await page.locator('#delete-confirm').click();await pollPage(page,async()=>(await window.gateway.invoke('snapshot')).providers.length===0);await pollPage(page,()=>document.querySelector('[data-action=delete-providers]')?.disabled===true);assert.ok((await page.locator('#content').textContent()).includes('还没有添加供应商'));
 assert.equal(await app.evaluate(()=>globalThis.providerDeleteNativeDialogs),0);assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().length),1);
 await app.close();app=null;await launch();assert.equal((await invoke('snapshot')).providers.length,0);assert.equal((await invoke('usageQuery',{range:'all'})).totalRows,1);assert.deepEqual(Object.fromEntries(configFiles.map(file=>[file,hash(file)])),configBefore);assert.equal(hash(session),sessionHash);
 checks.push('delete-all reaches empty state and persists across restart while preserving saved CLI files, session and full usage history; zero native dialogs');
 assert.deepEqual(errors,[]);fs.writeFileSync('.test-artifacts/provider-delete-'+(exe?'packaged':'source')+'.json',JSON.stringify({passed:true,root,dataRoot,executable:exe||'development',checks,errors},null,2));console.log('PROVIDER BATCH DELETE PASS '+checks.length);
}catch(error){if(page&&!page.isClosed()){await page.screenshot({path:path.join(root,'failure.png')});console.error(await page.evaluate(()=>({body:document.body.innerText,toast:document.querySelector('#toast')?.textContent})));}throw error;}
finally{if(app)await app.close();}
