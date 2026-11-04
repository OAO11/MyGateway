import {_electron as electron}from'playwright';import assert from'node:assert/strict';import fs from'node:fs';import path from'node:path';import os from'node:os';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mygw-scroll-')),home=path.join(dir,'clients'),projects=path.join(home,'.claude','projects');
for(let i=0;i<65;i++){const id=`019f0000-1111-7222-8333-${String(i).padStart(12,'0')}`,cwd=`D:\\Work\\${String(i).padStart(3,'0')}\\repo`,folder=path.join(projects,'folder-'+i);fs.mkdirSync(folder,{recursive:true});fs.writeFileSync(path.join(folder,id+'.jsonl'),JSON.stringify({type:'user',sessionId:id,cwd,message:{content:'session-for-'+i}}));}
fs.mkdirSync('.test-artifacts',{recursive:true});const app=await electron.launch({args:['.'],env:{...process.env,MY_GATEWAY_TEST_DATA:dir}});let page;const errors=[];
try{
 page=await app.firstWindow();page.on('pageerror',e=>errors.push(e.message));await page.waitForSelector('h1');await page.locator('.nav[data-page=sessions]').click();await page.waitForSelector('[data-session-directory]');
 const list=page.locator('.session-directories');await list.evaluate(el=>el.scrollTop=el.scrollHeight);const before=await list.evaluate(el=>el.scrollTop);assert.ok(before>500);
 const button=page.locator('[data-session-directory]').last();const directory=await button.getAttribute('data-session-directory');await button.click();
 const after=await list.evaluate(el=>el.scrollTop);assert.ok(Math.abs(after-before)<=2,`directory scroll reset: ${before} -> ${after}`);
 assert.equal(await page.locator('[data-session-directory].active').getAttribute('data-session-directory'),directory);assert.equal(await page.locator('.session-table tbody tr').count(),1);
 const content=await page.locator('.session-content').textContent();const source=(await page.evaluate(()=>window.gateway.invoke('sessions'))).sessions.filter(s=>s.directoryKey===directory);assert.equal(source.length,1);assert.ok(content.includes(source[0].id));
 await page.locator('#session-select-page').check();assert.ok(Math.abs(await list.evaluate(el=>el.scrollTop)-before)<=2);
 await page.locator('[data-session-action=copy-id]').click();assert.ok(Math.abs(await list.evaluate(el=>el.scrollTop)-before)<=2);
 await page.locator('[data-session-action=refresh]').click();
 for(let i=0;i<100;i++){const s=await page.evaluate(()=>window.gateway.invoke('sessions'));if(!s.loading)break;await new Promise(r=>setTimeout(r,100));}
 await new Promise(r=>setTimeout(r,180));assert.ok(Math.abs(await list.evaluate(el=>el.scrollTop)-before)<=2);assert.equal(await page.locator('[data-session-directory].active').getAttribute('data-session-directory'),directory);assert.equal(await page.locator('.session-table tbody tr').count(),1);
 await page.screenshot({path:'.test-artifacts/session-scroll-preserved.png'});assert.deepEqual(errors,[]);fs.writeFileSync('.test-artifacts/session-scroll-smoke.json',JSON.stringify({passed:true,before,after,checks:['65 project directories','scroll preserved on click/selection/copy/refresh','one exact project only'],isolatedData:dir},null,2));console.log('SESSION SCROLL PRESERVATION PASS');
}catch(e){if(page&&!page.isClosed())await page.screenshot({path:'.test-artifacts/session-scroll-failure.png'});throw e;}finally{await app.close();}
