import {_electron as electron}from'playwright';import assert from'node:assert/strict';import fs from'node:fs';import os from'node:os';import path from'node:path';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mygw-advanced-v3-'));fs.mkdirSync('.test-artifacts',{recursive:true});const app=await electron.launch({args:['.'],env:{...process.env,MY_GATEWAY_TEST_DATA:dir}});let page;
try{
 page=await app.firstWindow();await page.waitForSelector('h1');
 await page.evaluate(()=>window.gateway.invoke('saveProvider',{name:'A',baseUrl:'http://127.0.0.1:1',key:'fixture',protocols:['responses'],models:[{id:'gpt-6-astra',clients:['codex']},{id:'custom-alias',clients:['codex']}]}));
 await page.locator('.nav[data-page=providers]').click();await page.locator('[data-action=edit]').first().click();
 const field=(i,f)=>page.locator(`#model-list [data-model="${i}"][data-field="${f}"]`);
 assert.equal(await field(0,'contextWindow').inputValue(),'272000');await field(0,'context1m').check();assert.equal(await field(0,'contextWindow').inputValue(),'1000000');
 await page.locator('[data-advanced="0"]').click();assert.equal(await field(0,'maxInput').inputValue(),'872000');assert.equal(await field(0,'maxOutput').inputValue(),'128000');
 await page.locator('[data-apply-official="0"]').click();await page.locator('#confirm-ok').click();assert.equal(await field(0,'contextWindow').inputValue(),'1000000');await field(0,'context1m').uncheck();assert.equal(await field(0,'contextWindow').inputValue(),'1050000');
 await page.locator('[data-apply-relay="0"]').click();await page.locator('#confirm-ok').click();assert.equal(await field(0,'contextWindow').inputValue(),'272000');
 await page.locator('[data-advanced="1"]').click();await field(1,'officialTemplate').selectOption('gpt-4o');assert.equal(await field(1,'maxOutput').inputValue(),'8192');await page.locator('[data-apply-official="1"]').click();await page.locator('#confirm-ok').click();assert.equal(await field(1,'maxOutput').inputValue(),'16384');assert.equal(await field(1,'requestModel').inputValue(),'custom-alias');
 await field(0,'context1m').check();await page.locator('#apply-relay-selected').click();await page.locator('#confirm-ok').click();assert.equal(await field(0,'context1m').isChecked(),true);
 await page.locator('#save-provider').click();await page.waitForFunction(()=>!document.querySelector('#provider-dialog').open);const s=await page.evaluate(()=>window.gateway.invoke('snapshot'));assert.equal(s.providers[0].models[0].contextWindow,272000);assert.equal(s.providers[0].models[0].context1m,true);assert.equal(s.providers[0].models[1].requestModel,'custom-alias');
 fs.writeFileSync('.test-artifacts/1m-desktop.json',JSON.stringify({passed:true,checks:['1M before/after official and relay presets','base preservation','advanced input/output','manual alias official template','batch preset','save persisted']},null,2));console.log('ADVANCED AND 1M EDITOR PASS');
}catch(e){if(page)await page.screenshot({path:'.test-artifacts/advanced-failure.png'});throw e;}finally{await app.close();}
