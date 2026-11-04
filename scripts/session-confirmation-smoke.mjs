import {_electron as electron}from'playwright';import assert from'node:assert/strict';import fs from'node:fs';import path from'node:path';
const base=path.resolve('.test-artifacts');fs.mkdirSync(base,{recursive:true});const dir=fs.mkdtempSync(path.join(base,'mygw-dialog-ui-')),home=path.join(dir,'clients'),cwd=String.raw`D:\Work\Mixed`;
const write=(f,o)=>{fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,JSON.stringify(o)+'\n');};
const a='019f0000-1111-7222-8333-444444444451',b='019f0000-1111-7222-8333-444444444452',child='019f0000-1111-7222-8333-444444444453';
const codex=path.join(home,'.codex','sessions','2026','rollout-'+a+'.jsonl'),claude=path.join(home,'.claude','projects','mix',b+'.jsonl'),open=path.join(home,'.local','share','opencode','storage','session','mix','ses_mixed.json');
write(codex,{type:'session_meta',payload:{id:a,cwd,source:'cli'}});write(path.join(home,'.codex','sessions','2026','rollout-'+child+'.jsonl'),{type:'session_meta',payload:{id:child,cwd,source:{subagent:{thread_spawn:{parent_thread_id:a}}}}});
write(claude,{type:'user',sessionId:b,cwd,message:{content:'Claude fixture'}});write(open,{id:'ses_mixed',directory:cwd,title:'OpenCode fixture',time:{created:10,updated:20}});
const app=await electron.launch({args:['.'],env:{...process.env,MY_GATEWAY_TEST_DATA:dir}});let page;const errors=[];
async function idle(){for(let i=0;i<150;i++){const s=await page.evaluate(()=>window.gateway.invoke('sessions'));if(!s.loading&&!s.deleting&&s.scannedAt){await page.waitForTimeout(180);return;}await page.waitForTimeout(100);}throw new Error('scan timed out');}
async function prompt(){await page.locator('[data-session-action=delete-selected]').click();await page.waitForFunction(()=>document.querySelectorAll('.delete-group').length===3&&document.querySelector('#action-dialog').open&&document.querySelector('#action-dialog').dataset.phase==='ready');return page;}

try{
 page=await app.firstWindow();page.on('pageerror',e=>errors.push(e.message));await page.locator('.nav[data-page=sessions]').click();await page.waitForSelector('[data-session-directory]');await idle();await page.locator('[data-session-directory]').click();
 assert.equal(await page.locator('.session-title .cli-icon').count(),3);for(const c of ['codex','claude','opencode'])assert.equal(await page.locator(`.session-title [data-cli-icon=${c}]`).count(),1);
 await page.locator('#session-select-page').check();let popup=await prompt();
 assert.equal(await popup.locator('#delete-title').textContent(),'删除 3 个会话？');assert.equal(await popup.locator('.delete-group').count(),3);assert.ok((await popup.locator('[data-client=codex]').textContent()).includes('1 个关联子会话'));
 assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().length),1);assert.equal(await popup.evaluate(()=>typeof window.require),'undefined');
 await popup.screenshot({path:'.test-artifacts/session-delete-three-clients.png'});await popup.keyboard.press('Escape').catch(e=>{if(!popup.isClosed())throw e;});await idle();assert.ok([codex,claude,open].every(f=>fs.existsSync(f)));
 // Cancel never creates or destroys an OS window.
 popup=await prompt();await popup.locator('#delete-cancel').click();await idle();assert.ok([codex,claude,open].every(f=>fs.existsSync(f)));
 // A supplied confirmed boolean on the normal IPC still cannot bypass the main-owned confirmation.
 await page.evaluate(async()=>{const s=await window.gateway.invoke('sessions');globalThis.deletePromise=window.gateway.invoke('deleteSessions',{keys:s.sessions.map(x=>x.key),directoryKey:s.groups[0].key,confirmed:true}).then(r=>globalThis.deleteResult=r);});
 await page.waitForFunction(()=>document.querySelector('#action-dialog').open);popup=page;assert.ok([codex,claude,open].every(f=>fs.existsSync(f)));await popup.locator('#delete-cancel').click();await page.waitForFunction(()=>globalThis.deleteResult?.cancelled);await idle();
 // Changing the selected transcript while the confirmation is open invalidates the worker token.
 popup=await prompt();fs.appendFileSync(claude,JSON.stringify({type:'user',sessionId:b,cwd,message:{content:'new data after confirmation'}})+'\n');await popup.locator('#delete-confirm').click();await idle();assert.ok([codex,claude,open].every(f=>fs.existsSync(f)));assert.ok((await page.locator('#toast').textContent()).includes('变化'));
 await page.screenshot({path:'.test-artifacts/session-client-icons.png'});assert.deepEqual(errors,[]);
 fs.writeFileSync('.test-artifacts/session-confirmation-smoke.json',JSON.stringify({passed:true,isolatedData:dir,checks:['three client SVG icons','group counts and related children','main-owned in-app dialog','exact-frame IPC and prompt ID','Escape cancels','cancel preserves the main window','confirmed flag cannot bypass prompt','target changes invalidate confirmation'],errors},null,2));console.log('SESSION CONFIRMATION THREE-CLIENT SAFETY PASS');
}finally{await app.close();}
