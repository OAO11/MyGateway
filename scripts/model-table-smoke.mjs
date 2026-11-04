import {_electron as electron}from'playwright';import assert from'node:assert/strict';import fs from'node:fs';import path from'node:path';import os from'node:os';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mygw-table-v3-'));fs.mkdirSync('.test-artifacts',{recursive:true});
const app=await electron.launch({args:['.'],env:{...process.env,MY_GATEWAY_TEST_DATA:dir}});let page;
try{
 page=await app.firstWindow();await page.waitForSelector('h1');
 await page.evaluate(()=>window.gateway.invoke('saveProvider',{name:'Many',baseUrl:'http://127.0.0.1:1',key:'fixture',protocols:['responses'],models:Array.from({length:64},(_,i)=>({id:'model-'+i,clients:['codex'],contextWindow:128000,maxOutput:8192,limitSources:{contextWindow:'default',maxOutput:'default'}}))}));
 await page.locator('.nav[data-page=providers]').click();await page.locator('[data-action=edit]').first().click();await page.waitForSelector('[data-selected-model="63"]');
 await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(1060,780));await page.locator('#model-list').scrollIntoViewIfNeeded();
 const frame=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
 const geometry=()=>page.locator('#model-list').evaluate(el=>({top:el.getBoundingClientRect().top,scrollTop:el.scrollTop,headers:[...el.querySelectorAll('thead th')].map(th=>th.getBoundingClientRect().top),outer:el.closest('.dialog-scroll').scrollTop}));
 await page.locator('#model-list').evaluate(el=>el.scrollTop=700);await frame();const middle=await geometry();assert.ok(middle.scrollTop>=700);for(const top of middle.headers)assert.ok(Math.abs(top-middle.top-1)<2);
 await page.locator('#model-list').evaluate(el=>el.scrollTop=el.scrollHeight);await frame();const bottom=await geometry();for(const top of bottom.headers)assert.ok(Math.abs(top-bottom.top-1)<2);
 const background=await page.locator('#content').evaluate(el=>el.scrollTop);const box=await page.locator('#model-list').boundingBox();await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.wheel(0,900);await new Promise(r=>setTimeout(r,200));assert.equal(await page.locator('#content').evaluate(el=>el.scrollTop),background);
 await page.screenshot({path:'.test-artifacts/selected-sticky-table.png'});
 await page.locator('#model-list').evaluate(el=>el.scrollTop=0);await page.locator('[data-advanced="0"]').click();const input=page.locator('[data-model="0"][data-field=contextWindow]');await input.fill('200000');assert.equal(await input.locator('..').locator('[data-source-field]').textContent(),'手动设置');
 await page.locator('[data-model="0"][data-field=context1m]').check();assert.equal(await input.inputValue(),'1000000');await page.locator('[data-model="0"][data-field=context1m]').uncheck();assert.equal(await input.inputValue(),'200000');
 fs.writeFileSync('.test-artifacts/model-table-smoke.json',JSON.stringify({passed:true,middle,bottom,checks:['64 selected rows','sticky middle/bottom','wheel stays inside provider dialog','advanced manual field','1M restores manual value']},null,2));console.log('SELECTED MODEL TABLE PASS');
}catch(e){if(page)await page.screenshot({path:'.test-artifacts/table-v3-failure.png'});throw e;}finally{await app.close();}
