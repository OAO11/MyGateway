import {_electron as electron}from'playwright';import assert from'node:assert/strict';import fs from'node:fs';import os from'node:os';import path from'node:path';import http from'node:http';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mygw-claude-full-'));fs.mkdirSync('.test-artifacts',{recursive:true});
const data=[{id:'gpt-6-astra'},{id:'claude-sonnet-5'},{id:'qwen3-coder-plus'},{id:'deployment/custom'},{id:'gpt6.1-sol'}];let catalogHits=0;
const upstream=http.createServer((req,res)=>{if(req.url!=='/v1/models'){res.writeHead(404);res.end();return;}catalogHits++;res.setHeader('content-type','application/json');res.end(JSON.stringify({data}));});await new Promise(r=>upstream.listen(0,'127.0.0.1',r));
const app=await electron.launch({args:['.'],env:{...process.env,MY_GATEWAY_TEST_DATA:dir},timeout:30000});let page;const errors=[];
const claudeCard=()=>page.locator('section.client-config[data-client=claude]');
try{
 page=await app.firstWindow();page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});await page.waitForSelector('h1');
 await page.getByRole('button',{name:'添加供应商',exact:true}).click();await page.locator('[name=name]').fill('A');await page.locator('[name=baseUrl]').fill(`http://127.0.0.1:${upstream.address().port}/v1`);await page.locator('[name=key]').fill('fixture-key');
 await page.locator('[name=messages]').uncheck();await page.locator('[data-model-client=claude]').click();
 // Model discovery is independent of whether inference has been enabled yet.
 await page.locator('#discover').click();await page.waitForSelector('[data-picker-model="4"]');assert.equal(await page.locator('.picker-model-row').count(),data.length);assert.equal(catalogHits,1);
 assert.equal(await page.locator('#picker-protocol-note').isVisible(),true);assert.ok((await page.locator('#picker-protocol-note').textContent()).includes('完整目录'));
 const claudeIds=await page.locator('.picker-model-name').allTextContents();assert.deepEqual(claudeIds,data.map(m=>m.id));
 await page.locator('#picker-all').click();assert.ok((await page.locator('#picker-summary').textContent()).includes('已选 5 / 共 5'));await page.locator('#picker-only-selected').check();assert.equal(await page.locator('.picker-model-row').count(),5);
 await page.locator('#picker-search').fill('gpt');assert.equal(await page.locator('.picker-model-row').count(),2);await page.locator('#picker-none').click();assert.equal(await page.locator('.picker-model-row').count(),0);await page.locator('#picker-search').fill('');assert.equal(await page.locator('.picker-model-row').count(),3);
 await page.locator('#picker-only-selected').uncheck();await page.locator('#picker-all').click();await page.locator('#picker-refresh').click();
 for(let i=0;i<100;i++){if(catalogHits>=2&&await page.locator('#picker-refresh').isEnabled())break;await new Promise(r=>setTimeout(r,50));}
 assert.equal(await page.locator('.picker-model-row').count(),5);await page.screenshot({path:'.test-artifacts/claude-full-model-list.png'});await page.locator('#picker-done').click();assert.equal(await page.locator('.selected-model-row').count(),5);
 // Saving requires explicit Messages even though the complete catalog is visible.
 await page.locator('#save-provider').click();await page.waitForFunction(()=>document.querySelector('#form-error').textContent.includes('Messages'));assert.equal(await page.locator('#provider-dialog').evaluate(e=>e.open),true);assert.equal((await page.evaluate(()=>window.gateway.invoke('snapshot'))).providers.length,0);
 await page.locator('[name=messages]').check();
 await page.locator('[data-model-client=codex]').click();assert.equal(await page.locator('.selected-model-row').count(),0);await page.locator('#discover').click();assert.deepEqual(await page.locator('.picker-model-name').allTextContents(),claudeIds);await page.locator('#picker-cancel').click();
 await page.locator('[data-model-client=claude]').click();assert.equal(await page.locator('.selected-model-row').count(),5);
 // A manually added deployment need not contain 'claude' or 'anthropic'.
 await page.locator('#manual-toggle').click();await page.locator('#manual-model').fill('private/my-model');await page.locator('#add-model').click();assert.equal(await page.locator('.selected-model-row').count(),6);
 await page.locator('#save-provider').click();await page.waitForFunction(()=>!document.querySelector('#provider-dialog').open);
 let snapshot=await page.evaluate(()=>window.gateway.invoke('snapshot'));let a=snapshot.providers[0];assert.equal(a.models.filter(m=>m.clients.includes('claude')).length,6);assert.equal(a.models.filter(m=>m.clients.includes('codex')).length,0);assert.deepEqual(a.models.map(m=>m.requestModel),[...data.map(m=>m.id),'private/my-model']);
 await page.locator('.nav[data-page=clients]').click();await page.waitForSelector('section[data-client=claude] [data-readiness=ready]');assert.ok((await claudeCard().textContent()).includes('6'));assert.equal(await claudeCard().locator('input[data-supplier]').isChecked(),true);
 for(let i=0;i<100;i++){snapshot=await page.evaluate(()=>window.gateway.invoke('snapshot'));if(snapshot.clientsDetected.claude?.version==='2.1.309')break;await new Promise(r=>setTimeout(r,100));}
 await page.waitForSelector('section[data-client=claude] [data-readiness=ready]');await claudeCard().locator('[data-action=sync]').click();await page.locator('#confirm-ok').click();
 for(let i=0;i<100;i++){snapshot=await page.evaluate(()=>window.gateway.invoke('snapshot'));if(snapshot.syncStatus.claude)break;await new Promise(r=>setTimeout(r,100));}assert.ok(snapshot.syncStatus.claude);
 const conf=JSON.parse(fs.readFileSync(snapshot.paths.claude,'utf8'));assert.equal(conf.modelPicker.options.length,6);assert.equal(conf.modelPicker.options[0].label,'gpt-6-astra(A)');assert.equal(conf.modelPicker.options[3].label,'deployment/custom(A)');
 await page.evaluate(()=>window.gateway.invoke('restore','claude'));assert.equal(fs.existsSync(snapshot.paths.claude),false);
 // Reopening does not lose saved selections; canceling a picker edit does not alter them.
 await claudeCard().locator('.supplier-setup-detail [data-action=client-models]').click();await page.waitForSelector('#model-picker-dialog[open]');assert.equal(await page.locator('.picker-model-row').count(),6);await page.locator('#picker-none').click();await page.locator('#picker-cancel').click();assert.equal(await page.locator('.selected-model-row').count(),6);await page.locator('#cancel-dialog').click();
 assert.deepEqual(errors,[]);fs.writeFileSync('.test-artifacts/claude-full-models-smoke.json',JSON.stringify({passed:true,isolatedData:dir,catalogHits,checks:['same unfiltered IDs as Codex','discover before Messages activation','search/select all/none/selected only','refresh preserves choices','save requires Messages','non-Claude manual model','no renaming','independent client selection','Claude UI sync/restore','reopen/cancel'],errors},null,2));console.log('CLAUDE FULL MODEL LIST DESKTOP PASS');
}catch(e){if(page)await page.screenshot({path:'.test-artifacts/claude-full-models-failure.png'});throw e;}finally{await app.close();upstream.closeAllConnections();await new Promise(r=>upstream.close(r));}
