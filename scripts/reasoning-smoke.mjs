import {_electron as electron}from'playwright';import assert from'node:assert/strict';import fs from'node:fs';import os from'node:os';import path from'node:path';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mygw-reasoning-'));fs.mkdirSync('.test-artifacts',{recursive:true});
const app=await electron.launch({args:['.'],env:{...process.env,MY_GATEWAY_TEST_DATA:dir}});let page;const errors=[];
const choices=()=>page.locator('#reasoning-options [aria-selected=true]').evaluateAll(rows=>rows.map(r=>r.dataset.reasoningLevel));
const button=i=>page.locator(`[data-reasoning-editor="${i}"]`);
const level=value=>page.locator(`[data-reasoning-level="${value}"]`);
const popup=()=>page.locator('#reasoning-popover');
try{
 page=await app.firstWindow();page.on('pageerror',e=>errors.push(e.message));page.on('console',msg=>{if(msg.type()==='error')errors.push(msg.text());});await page.waitForSelector('h1');
 await page.evaluate(()=>window.gateway.invoke('saveProvider',{name:'A',baseUrl:'http://127.0.0.1:1',key:'fixture',protocols:['responses'],models:[{id:'gpt-6-astra',clients:['codex'],reasoningLevels:['high','xhigh','max']},{id:'gpt-6.1-sol',clients:['codex'],reasoningLevels:['high','max']}]}));
 await page.locator('.nav[data-page=providers]').click();await page.locator('[data-action=edit]').first().click();
 await button(0).click();assert.equal(await popup().evaluate(el=>el.matches(':popover-open')),true);assert.deepEqual(await choices(),['high','xhigh','max']);
 assert.equal(await page.locator('#reasoning-default').inputValue(),'auto');assert.equal(await page.locator('#reasoning-options [role=option]').count(),8);
 await page.screenshot({path:'.test-artifacts/reasoning-menu.png'});
 // Non-contiguous multi-select, search must not discard hidden selections.
 await level('low').click();await page.locator('#reasoning-default').selectOption('max');
 await page.locator('#reasoning-search').fill('ul');assert.equal(await page.locator('#reasoning-options [role=option]').count(),1);await level('ultra').click();
 assert.equal(await page.locator('#reasoning-default').inputValue(),'max');await page.locator('#reasoning-search').fill('');assert.deepEqual(await choices(),['low','high','xhigh','max','ultra']);
 await page.locator('#reasoning-search').fill('does-not-exist');assert.ok((await page.locator('#reasoning-options').textContent()).includes('没有匹配'));await page.locator('#reasoning-search').fill('');
 // Unchecking the explicit default falls back to Auto, never a dangling model default.
 await level('max').click();assert.equal(await page.locator('#reasoning-default').inputValue(),'auto');assert.ok((await page.locator('#reasoning-status').textContent()).includes('自动'));assert.equal(await page.locator('#reasoning-default option[value=max]').count(),0);
 // Keyboard support: arrow navigation then Space toggles the focused option.
 await page.locator('#reasoning-search').focus();await page.keyboard.press('ArrowDown');assert.equal(await page.evaluate(()=>document.activeElement.dataset.reasoningLevel),'none');await page.keyboard.press('Space');assert.equal(await level('none').getAttribute('aria-selected'),'true');
 await page.keyboard.press('Escape');assert.equal(await popup().evaluate(el=>el.matches(':popover-open')),false);assert.equal(await page.locator('#provider-dialog').evaluate(el=>el.open),true);
 await button(0).click();assert.deepEqual(await choices(),['none','low','high','xhigh','ultra']);
 // Clearing all is distinct from explicitly selecting 'none'.
 for(const selected of await choices())await level(selected).click();assert.equal(await page.locator('#reasoning-default option').count(),1);assert.equal(await page.locator('#reasoning-default').inputValue(),'auto');
 assert.ok((await button(0).textContent()).includes('不发送思考等级'));await level('none').click();await page.locator('#reasoning-default').selectOption('none');assert.equal(await page.locator('#reasoning-default').inputValue(),'none');
 // Native light-dismiss and viewport positioning keep the editor inside the screen, not the table.
 await page.locator('#provider-dialog .dialog-heading h2').click();assert.equal(await popup().evaluate(el=>el.matches(':popover-open')),false);
 await button(1).click();assert.deepEqual(await choices(),['high','max']);await page.locator('#reasoning-default').selectOption('max');
 const bounds=await popup().boundingBox(),viewport=page.viewportSize()||await page.evaluate(()=>({width:innerWidth,height:innerHeight}));assert.ok(bounds.x>=0&&bounds.y>=0&&bounds.x+bounds.width<=viewport.width+1&&bounds.y+bounds.height<=viewport.height+1);
 await page.keyboard.press('Escape');await page.locator('#save-provider').click();await page.waitForFunction(()=>!document.querySelector('#provider-dialog').open);
 let snap=await page.evaluate(()=>window.gateway.invoke('snapshot')),p=snap.providers[0];assert.deepEqual(p.models[0].reasoningLevels,['none']);assert.equal(p.models[0].reasoningDefault,'none');assert.equal(p.models[1].reasoningDefault,'max');
 await page.locator('[data-action=edit]').first().click();await button(1).click();assert.equal(await page.locator('#reasoning-default').inputValue(),'max');
 // Unsaved draft changes are discarded by Cancel at the provider level.
 await page.locator('#reasoning-default').selectOption('high');await page.keyboard.press('Escape');await page.locator('#cancel-dialog').click();
 const unchanged=await page.evaluate(()=>window.gateway.invoke('snapshot'));assert.equal(unchanged.providers[0].models[1].reasoningDefault,'max');
 for(let i=0;i<80;i++){snap=await page.evaluate(()=>window.gateway.invoke('snapshot'));if(snap.clientsDetected.codex?.version==='0.164.0')break;await new Promise(r=>setTimeout(r,100));}
 await page.evaluate(p=>window.gateway.invoke('setClient',{client:'codex',mode:'direct',activeProviderId:p.id,providerIds:[p.id],modelIds:p.models.filter(m=>m.listed!==false).map(m=>p.id+'/'+m.id)}),p);await page.evaluate(()=>window.gateway.invoke('sync','codex'));
 snap=await page.evaluate(()=>window.gateway.invoke('snapshot'));const catalog=JSON.parse(fs.readFileSync(snap.paths.codexCatalog,'utf8'));assert.equal(catalog.models[0].default_reasoning_level,'none');assert.equal(catalog.models[1].default_reasoning_level,'max');assert.deepEqual(catalog.models[1].supported_reasoning_levels.map(x=>x.effort),['high','max']);await page.evaluate(()=>window.gateway.invoke('restore','codex'));
 assert.deepEqual(errors,[]);fs.writeFileSync('.test-artifacts/reasoning-smoke.json',JSON.stringify({passed:true,isolatedData:dir,checks:['eight independent levels','search keeps hidden selections','explicit/auto default','default removed fallback','keyboard','Escape/outside dismiss','none distinct from empty','two models independent','save reopen','Codex sync and restore'],errors},null,2));console.log('REASONING MULTI-SELECT DESKTOP PASS');
}catch(e){if(page)await page.screenshot({path:'.test-artifacts/reasoning-failure.png'});throw e;}finally{await app.close();}
