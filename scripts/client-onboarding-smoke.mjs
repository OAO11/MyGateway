import {_electron as electron}from'playwright';import assert from'node:assert/strict';import fs from'node:fs';import os from'node:os';import path from'node:path';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mygw-client-onboarding-'));fs.mkdirSync('.test-artifacts',{recursive:true});
const app=await electron.launch({args:['.'],env:{...process.env,MY_GATEWAY_TEST_DATA:dir},timeout:30000});let page;const errors=[];
const card=client=>page.locator(`section.client-config[data-client="${client}"]`);
try{
 page=await app.firstWindow();page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});await page.waitForSelector('h1');
 await page.evaluate(async()=>{
  const {id}=await window.gateway.invoke('saveProvider',{name:'A',baseUrl:'http://127.0.0.1:1',key:'fixture-only',protocols:['responses','messages','chat'],models:[{id:'gpt-6-astra',clients:['codex']},{id:'claude-fable-5',clients:[]},{id:'claude-sonnet-5',clients:[]},{id:'claude-sonnet-5.5',clients:[]}]});
  await window.gateway.invoke('setClient',{client:'codex',mode:'direct',activeProviderId:id,providerIds:[]});
  await window.gateway.invoke('setClient',{client:'claude',mode:'aggregate',activeProviderId:'',providerIds:[]});
 });
 await page.locator('.nav[data-page=clients]').click();
 for(let i=0;i<100;i++){const s=await page.evaluate(()=>window.gateway.invoke('snapshot'));if(s.clientsDetected.claude?.version==='2.1.309'&&s.clientsDetected.codex?.version==='0.164.0')break;await new Promise(r=>setTimeout(r,100));}
 await page.waitForFunction(()=>document.querySelector('[data-client="codex"] [data-action="sync"]')?.disabled===false);
 assert.equal(await card('codex').locator('[data-action=sync]').isEnabled(),true);
 assert.equal(await card('claude').locator('[data-readiness]').getAttribute('data-readiness'),'models_unselected');
 assert.ok((await card('claude').textContent()).includes('4 个候选'));assert.equal(await card('claude').locator('[data-action=sync]').isDisabled(),true);
 assert.equal(await card('claude').locator('input[data-supplier]').isDisabled(),true);
 let snapshot=await page.evaluate(()=>window.gateway.invoke('snapshot'));assert.equal(snapshot.providers[0].models.filter(m=>m.clients.includes('claude')).length,0);assert.deepEqual(snapshot.clients.claude.providerIds,[]);
 await card('claude').evaluate(el=>el.scrollIntoView({block:'start'}));await page.screenshot({path:'.test-artifacts/claude-onboarding-before.png'});
 // One-click action goes straight to the correct client's model picker, not Codex.
 await card('claude').getByRole('button',{name:'为 Claude Code 选择模型',exact:true}).click();
 await page.waitForSelector('#model-picker-dialog[open]');assert.equal(await page.locator('#picker-client').textContent(),'Claude Code');assert.equal(await page.locator('.picker-model-row').count(),4);
 assert.equal(await page.locator('[data-model-client=claude]').getAttribute('class'),'selected');
 await page.locator('[data-picker-model="1"]').check();await page.locator('#picker-done').click();
 assert.ok((await page.locator('[data-model-client=claude]').textContent()).includes('1'));
 await page.locator('#save-provider').click();await page.waitForFunction(()=>!document.querySelector('#provider-dialog').open);
 await page.waitForSelector('section[data-client="claude"] [data-readiness="ready"]');
 assert.equal(await card('claude').locator('input[data-supplier]').isChecked(),true);
 snapshot=await page.evaluate(()=>window.gateway.invoke('snapshot'));
 assert.deepEqual(snapshot.clients.claude.providerIds,[snapshot.providers[0].id]);
 assert.equal(snapshot.providers[0].models[0].clients[0],'codex');
 assert.ok(snapshot.syncStatus.claude&&!snapshot.syncStatus.claude.dirty);assert.ok(snapshot.syncStatus.codex);
 // v0.2.1 saves activate the edited supplier and synchronize, without pressing the client sync button.
 await card('claude').evaluate(el=>el.scrollIntoView({block:'start'}));await page.screenshot({path:'.test-artifacts/claude-onboarding-ready.png'});
 const settings=JSON.parse(fs.readFileSync(snapshot.paths.claude,'utf8'));assert.ok(settings.env.ANTHROPIC_BASE_URL.includes('127.0.0.1:17890/claude'));assert.equal(settings.modelPicker.options.length,1);assert.equal(settings.modelPicker.options[0].label,'claude-fable-5(A)');
 // Direct/aggregate both remain usable; switching does not choose an arbitrary supplier.
 await card('claude').locator('[data-action=mode][data-mode=direct]').click();await page.waitForSelector('section[data-client="claude"] [data-readiness="provider_unselected"]');await card('claude').locator('input[data-supplier]').check();await page.waitForSelector('section[data-client="claude"] [data-readiness="ready"]');
 // Cancel the shortcut's model draft: no saved assignments change.
 await card('claude').locator('.supplier-setup-detail [data-action=client-models]').click();await page.waitForSelector('#model-picker-dialog[open]');await page.locator('[data-picker-model="1"]').uncheck();await page.locator('#picker-done').click();await page.locator('#cancel-dialog').click();
 snapshot=await page.evaluate(()=>window.gateway.invoke('snapshot'));assert.ok(snapshot.providers[0].models[1].clients.includes('claude'));
 await page.evaluate(()=>window.gateway.invoke('restore','claude'));assert.equal(fs.existsSync(snapshot.paths.claude),false);
 // OpenCode gets its own onboarding; no automatic reuse of Codex selection.
 await card('opencode').getByRole('button',{name:'为 OpenCode 选择模型',exact:true}).click();await page.waitForSelector('#model-picker-dialog[open]');assert.equal(await page.locator('#picker-client').textContent(),'OpenCode');await page.locator('#picker-cancel').click();await page.locator('#cancel-dialog').click();
 assert.deepEqual(errors,[]);fs.writeFileSync('.test-artifacts/client-onboarding-smoke.json',JSON.stringify({passed:true,isolatedData:dir,checks:['replicate only Codex assigned','Claude candidates count','zero-model explanation','shortcut to Claude picker','unselected models remain disabled','model save automatically activates aggregate supplier','automatic sync and explicit restore','direct mode','cancel preserves assignments','OpenCode shortcut'],errors},null,2));console.log('CLIENT ONBOARDING DESKTOP PASS');
}catch(e){if(page)await page.screenshot({path:'.test-artifacts/client-onboarding-failure.png'});throw e;}finally{await app.close();}
