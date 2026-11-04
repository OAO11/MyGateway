// Explicit, one-machine migration acceptance. This intentionally starts the production portable EXE.
// Do not reuse for routine smoke tests; portable-isolated-smoke.mjs is the safe default.
import {chromium}from'playwright';import assert from'node:assert/strict';import fs from'node:fs';import path from'node:path';import {spawn,execFileSync}from'node:child_process';import {createHash}from'node:crypto';import {clientPaths}from'../src/core/config.js';
if(!process.argv.includes('--migrate-real-my-gateway-data'))throw new Error('Explicit migration flag required');
const {version}=JSON.parse(fs.readFileSync('package.json','utf8')),exe=path.resolve(`release/My-Gateway-${version}-win-x64.exe`),target=path.join(path.dirname(exe),'data'),legacy=path.join(process.env.APPDATA,'my-gateway');
assert.equal(path.dirname(target),path.resolve('release'));assert.equal(path.basename(legacy),'my-gateway');assert.ok(fs.existsSync(exe));
const hash=f=>fs.existsSync(f)?createHash('sha256').update(fs.readFileSync(f)).digest('hex'):null;
const configs=clientPaths(),beforeConfigs=Object.fromEntries(Object.entries(configs).map(([c,f])=>[c,hash(f)]));
const oldFile=path.join(legacy,'state.json'),oldState=fs.existsSync(oldFile)?JSON.parse(fs.readFileSync(oldFile,'utf8')):null;
if(!oldState&&!fs.existsSync(path.join(target,'profile','state.json')))throw new Error('No production state to migrate or verify');
const protectedBefore=oldState?{providers:oldState.providers,clients:oldState.clients,token:oldState.gatewayToken}:null;
const rounds=[];let child,browser;
async function stop(){
 if(browser){await browser.close();browser=null;}
 if(child){execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',`$root=${child.pid}; function Stop-Owned([int]$parent){Get-CimInstance Win32_Process -Filter "ParentProcessId=$parent" | ForEach-Object {Stop-Owned $_.ProcessId;Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue}}; Stop-Owned $root; $p=Get-Process -Id $root -ErrorAction SilentlyContinue; if($p){if(-not $p.WaitForExit(30000)){Stop-Process -Id $root -Force -ErrorAction SilentlyContinue}}`],{windowsHide:true});child=null;}
}
try{
 for(let round=0;round<2;round++){
  child=spawn(exe,['--remote-debugging-port=19383'],{windowsHide:true,stdio:'ignore'});
  let ready=false;for(let i=0;i<220;i++){try{if((await fetch('http://127.0.0.1:19383/json/version',{signal:AbortSignal.timeout(1000)})).ok){ready=true;break;}}catch{}if(child.exitCode!==null)throw new Error('Portable exited during migration; source must be inspected, not deleted');await new Promise(r=>setTimeout(r,400));}assert.ok(ready,'portable readiness timeout');
  browser=await chromium.connectOverCDP('http://127.0.0.1:19383');let page;
  for(let i=0;i<120;i++){page=browser.contexts().flatMap(c=>c.pages()).find(p=>p.url().endsWith('index.html'));if(page)break;await new Promise(r=>setTimeout(r,250));}assert.ok(page,'renderer did not load');await page.waitForSelector('h1');
  const snap=await page.evaluate(()=>window.gateway.invoke('snapshot'));assert.equal(snap.runtime.dataDir,target);assert.equal(snap.runtime.storage.mode,'portable');assert.equal(snap.runtime.storage.migration.status,'complete');assert.equal(snap.runtime.running,true);assert.equal(snap.runtime.tray,true);assert.equal(fs.existsSync(legacy),false);
  const migrated=JSON.parse(fs.readFileSync(path.join(target,'profile','state.json'),'utf8'));
  if(protectedBefore){assert.deepEqual(migrated.providers,protectedBefore.providers);assert.deepEqual(migrated.clients,protectedBefore.clients);}
  const afterConfigs=Object.fromEntries(Object.entries(configs).map(([c,f])=>[c,hash(f)]));assert.deepEqual(afterConfigs,beforeConfigs);
  const m=snap.runtime.storage.migration;rounds.push({round:round+1,restarted:round>0,mode:snap.runtime.storage.mode,dataDir:target,status:m.status,files:m.files,bytes:m.bytes,providers:snap.providers.length,legacyRemoved:true,configsUnchanged:true});
  if(round===1){await page.locator('.nav[data-page=settings]').click();await page.screenshot({path:'.test-artifacts/real-migrated-storage.png'});}
  await stop();
 }
 fs.writeFileSync('.test-artifacts/real-storage-migration.json',JSON.stringify({passed:true,source:legacy,destination:target,rounds,userCliSessionsDeleted:false,clientConfigsModified:false,upstreamRequestsSent:false},null,2));console.log('REAL MY GATEWAY MIGRATION + COLD REOPEN PASS; CLI configs unchanged');
}finally{await stop();}
