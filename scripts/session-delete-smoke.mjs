import {_electron as electron}from'playwright';import assert from'node:assert/strict';import fs from'node:fs';import path from'node:path';
const base=path.resolve('.test-artifacts');fs.mkdirSync(base,{recursive:true});const dir=fs.mkdtempSync(path.join(base,'mygw-delete-ui-')),home=path.join(dir,'clients');
const A='019f0000-1111-7222-8333-444444444444',B='019f0000-1111-7222-8333-444444444445',C='019f0000-1111-7222-8333-444444444446';const root=path.join(home,'.claude');
const write=(p,o)=>{fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,typeof o==='string'?o:JSON.stringify(o));};
const one=path.join(root,'projects','A',A+'.jsonl'),two=path.join(root,'projects','A',B+'.jsonl'),other=path.join(root,'projects','B',C+'.jsonl');
// Standard Windows literal paths for exact grouping.
write(one,{type:'user',sessionId:A,cwd:String.raw`\\?\D:\Work\A`,message:{content:'fixture '+A}});
write(two,{type:'user',sessionId:B,cwd:String.raw`D:\Work\A`,message:{content:'fixture '+B}});write(other,{type:'user',sessionId:C,cwd:String.raw`D:\Work\B`,message:{content:'fixture '+C}});
write(path.join(root,'history.jsonl'),[A,B,C].map(id=>JSON.stringify({sessionId:id,display:'fixture'})).join('\n'));write(path.join(root,'file-history',A,'backup.txt'),'file history fixture');
const app=await electron.launch({args:['.'],env:{...process.env,MY_GATEWAY_TEST_DATA:dir}});let page;const errors=[];
async function idle(count){for(let i=0;i<200;i++){const r=await page.evaluate(()=>window.gateway.invoke('sessions'));if(!r.loading&&!r.deleting&&(count===undefined||r.sessions.length===count)){await new Promise(r=>setTimeout(r,120));return r;}await new Promise(r=>setTimeout(r,100));}throw new Error('session scan/delete did not finish');}
async function prompt(selector){await page.locator(selector).click();await page.waitForFunction(()=>document.querySelector('#action-dialog').open&&document.querySelector('#action-dialog').dataset.phase==='ready');return page;}

try{
 page=await app.firstWindow();page.on('pageerror',e=>errors.push(e.message));await page.waitForSelector('h1');
 await page.locator('.nav[data-page=sessions]').click();await page.waitForSelector('[data-session-directory]');await idle(3);
 assert.equal(await page.locator('[data-session-directory]').count(),2);assert.ok(!(await page.locator('.session-directories').textContent()).includes('\\\\?\\'));
 await page.locator('[data-session-directory]').filter({hasText:String.raw`D:\Work\A`}).click();assert.equal(await page.locator('[data-session-select]').count(),2);assert.equal(await page.locator('.session-title [data-cli-icon=claude]').count(),2);
 await page.locator('#session-select-page').check();let popup=await prompt('[data-session-action=delete-selected]');
 assert.equal(await popup.locator('#delete-title').textContent(),'删除 2 个会话？');assert.equal(await popup.locator('#delete-cancel').evaluate(el=>el===document.activeElement),true);
 assert.ok((await popup.locator('#delete-text').textContent()).includes('无法撤销'));assert.ok((await popup.locator('[data-client=claude]').textContent()).includes('Claude Code：2 个'));
 assert.ok(fs.existsSync(one)&&fs.existsSync(two));await popup.screenshot({path:'.test-artifacts/session-delete-confirmation.png'});await popup.locator('#delete-cancel').click();await idle(3);assert.ok(fs.existsSync(one)&&fs.existsSync(two));
 await page.locator('[data-session-directory]').filter({hasText:String.raw`D:\Work\B`}).click();assert.ok((await page.locator('.session-selection-bar').textContent()).includes('已选 0'));
 await page.locator('[data-session-directory]').filter({hasText:String.raw`D:\Work\A`}).click();await page.locator('#session-select-page').check();await page.screenshot({path:'.test-artifacts/session-bulk-delete.png'});
 popup=await prompt('[data-session-action=delete-selected]');await popup.locator('#delete-confirm').click();await idle(1);
 assert.equal(fs.existsSync(one),false);assert.equal(fs.existsSync(two),false);assert.equal(fs.existsSync(path.join(root,'file-history',A)),false);assert.ok(fs.existsSync(other));assert.ok(!fs.readFileSync(path.join(root,'history.jsonl'),'utf8').includes(A));
 await page.locator('[data-session-directory]').filter({hasText:String.raw`D:\Work\B`}).click();popup=await prompt('[data-session-action=delete-one]');await popup.locator('#delete-confirm').click();await idle(0);
 assert.equal(fs.existsSync(other),false);assert.equal(fs.readFileSync(path.join(root,'history.jsonl'),'utf8').trim(),'');assert.equal(fs.existsSync(path.join(dir,'backups')),false);
 assert.deepEqual(errors,[]);fs.writeFileSync('.test-artifacts/session-delete-smoke.json',JSON.stringify({passed:true,isolatedData:dir,checks:['clean display prefix','exact directory grouping','client icons','main-owned grouped confirmation','cancel focused by default','cancel preserves files','switch directory clears selection','permanent batch transcript/history/file-history removal','other directory retained','single deletion','no app session backups'],errors},null,2));console.log('PERMANENT SESSION DELETE DESKTOP PASS');
}catch(e){if(page&&!page.isClosed())await page.screenshot({path:'.test-artifacts/session-delete-failure.png'});throw e;}finally{await app.close();}
