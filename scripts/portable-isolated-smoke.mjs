import {chromium,_electron as electron} from 'playwright';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {spawn,execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {seedPackagedData} from './packaged-fixture.mjs';
const {version}=JSON.parse(fs.readFileSync('package.json','utf8'));
const source=path.resolve(`release/My-Gateway-${version}-win-x64.exe`),base=path.resolve('.test-artifacts');fs.mkdirSync(base,{recursive:true});
const root=fs.mkdtempSync(path.join(base,'portable-test-')),exe=path.join(root,path.basename(source)),home=path.join(root,'clients');fs.copyFileSync(source,exe);
const testTemp=path.join(base,'temp-v0.2.8');fs.mkdirSync(testTemp,{recursive:true});
const env={...process.env,TEMP:testTemp,TMP:testTemp,PI_CODING_AGENT_DIR:path.join(home,'.pi','agent'),CODEX_HOME:path.join(home,'.codex'),CLAUDE_CONFIG_DIR:path.join(home,'.claude'),OPENCODE_CONFIG:path.join(home,'.config','opencode','opencode.json'),OPENCODE_DATA_DIR:path.join(home,'.local','share','opencode')};
const old=path.join(process.env.APPDATA,'my-gateway','state.json'),hash=f=>createHash('sha256').update(fs.readFileSync(f)).digest('hex'),before=fs.existsSync(old)?hash(old):null;
const received=[],upstream=http.createServer(async(q,s)=>{let body='';for await(const c of q)body+=c;received.push(JSON.parse(body));assert.equal(q.headers.authorization,'Bearer PORTABLE_FIXTURE_KEY');s.setHeader('content-type','application/json');s.end('{"usage":{"input_tokens":2,"output_tokens":1}}');});await new Promise(r=>upstream.listen(0,'127.0.0.1',r));
const importFile=path.join(root,'temporary-original.cjs');fs.writeFileSync(importFile,`const http=require('node:http');module.exports.createProxyServer=({upstream,logger})=>http.createServer(async(q,s)=>{let body='';for await(const c of q)body+=c;const parsed=JSON.parse(body);parsed.portableScript=true;const text=JSON.stringify(parsed);logger.log('Portable managed script ran');const out=http.request(upstream+q.url,{method:q.method,headers:{...q.headers,'content-length':Buffer.byteLength(text)}},r=>{s.writeHead(r.statusCode,r.headers);r.pipe(s);});out.on('error',()=>s.destroy());out.end(text);});`);
let browser,child,seed;const boots=[];
// Isolate the smoke gateway from an application the user may already be running.
const probe=http.createServer();await new Promise(r=>probe.listen(0,'127.0.0.1',r));const gatewayPort=probe.address().port;await new Promise(r=>probe.close(r));
function stopOwned(){
 if(!child)return;
 // Only descendants of this launch. Leave the bootstrap alive for its own extraction cleanup.
 execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',`$root=${child.pid}; function Stop-Owned([int]$parent){Get-CimInstance Win32_Process -Filter "ParentProcessId=$parent" | ForEach-Object {Stop-Owned $_.ProcessId; $owned=Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue; if($owned){Stop-Process -InputObject $owned -Force -ErrorAction SilentlyContinue; $null=$owned.WaitForExit(10000)}}}; Stop-Owned $root; $p=Get-Process -Id $root -ErrorAction SilentlyContinue; if($p){if(-not $p.WaitForExit(30000)){Stop-Process -Id $root -Force -ErrorAction SilentlyContinue}}`],{windowsHide:true});child=null;
}
try{
 await seedPackagedData(root);
 seed=await electron.launch({args:['.'],env:{...env,MY_GATEWAY_TEST_DATA:path.join(root,'data','profile')}});const seedPage=await seed.firstWindow();await seedPage.waitForSelector('h1');
 const fixture=await seed.evaluate(({safeStorage,app},{project,root,code,port,gatewayPort})=>{
  const req=process.getBuiltinModule('node:module').createRequire(project+'/src/desktop/main.cjs'),fs=process.getBuiltinModule('node:fs'),path=process.getBuiltinModule('node:path');
  const {defaultState,makeProvider}=req('../core/domain.js'),{validateScript,scriptFingerprint}=req('../core/script-registry.js');
  const state=defaultState();state.port=gatewayPort;const p=makeProvider({name:'Portable script fixture',baseUrl:'http://127.0.0.1:'+port+'/v1',protocols:['responses'],models:[{id:'fixture',clients:['codex']}]});p.secret=safeStorage.encryptString('PORTABLE_FIXTURE_KEY').toString('base64');state.providers=[p];state.clients.codex.activeProviderId=p.id;const token=state.gatewayToken;state.gatewayToken=safeStorage.encryptString(token).toString('base64');
  fs.writeFileSync(path.join(app.getPath('userData'),'state.json'),JSON.stringify(state));const item=validateScript({name:'Portable imported script',code,enabled:true,providerIds:[p.id]},undefined,[p.id]);item.approval=scriptFingerprint(item);const registry=path.join(root,'data','scripts','registry.json');fs.mkdirSync(path.dirname(registry),{recursive:true});fs.writeFileSync(registry,JSON.stringify({version:1,encrypted:safeStorage.encryptString(JSON.stringify([item])).toString('base64')}));return{scriptId:item.id,providerId:p.id,token};
 },{project:process.cwd(),root,code:fs.readFileSync(importFile,'utf8'),port:upstream.address().port,gatewayPort});
 await seed.close();seed=null;assert.equal(path.dirname(fs.realpathSync(importFile)),fs.realpathSync(root));fs.unlinkSync(importFile);
 for(let boot=0;boot<2;boot++){
  const launchStarted=performance.now();child=spawn(exe,['--remote-debugging-port=19379'],{env,windowsHide:true,stdio:'ignore'});
  let ready=false;for(let i=0;i<180;i++){try{const r=await fetch('http://127.0.0.1:19379/json/version',{signal:AbortSignal.timeout(1000)});if(r.ok){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,500));}assert.ok(ready,'portable did not start');
  browser=await chromium.connectOverCDP('http://127.0.0.1:19379');let page;for(let n=0;n<160;n++){page=browser.contexts().flatMap(c=>c.pages()).find(p=>p.url().endsWith('index.html'));if(page)break;await new Promise(r=>setTimeout(r,250));}assert.ok(page,'renderer ready after CDP browser endpoint');await page.waitForSelector('h1');const launchMs=Math.round(performance.now()-launchStarted);assert.equal(await page.locator('.version span').textContent(),'v'+version);const s=await page.evaluate(()=>window.gateway.invoke('snapshot'));
  for(const file of Object.values(s.paths))assert.ok(path.resolve(file).startsWith(root+path.sep),'all CLI configuration paths are fixture-local');
  assert.equal(s.runtime.dataDir,path.join(root,'data'));assert.equal(s.runtime.storage.scriptDir,path.join(root,'script'));assert.equal(s.runtime.storage.mode,'portable');assert.equal(s.runtime.running,true);assert.equal(s.runtime.tray,true);
  await page.locator('.nav[data-page=scripts]').click();let scripts;for(let n=0;n<120;n++){scripts=await page.evaluate(()=>window.gateway.invoke('scriptList'));if(scripts.instances.length===1&&scripts.instances[0].status==='running')break;await page.waitForTimeout(100);}assert.equal(scripts.instances[0]?.status,'running');assert.equal(scripts.scripts[0].id,fixture.scriptId);assert.equal(scripts.scripts[0].approved,true);assert.equal(path.dirname(scripts.scripts[0].managedPath),path.join(root,'script'));assert.ok(fs.existsSync(scripts.scripts[0].managedPath));assert.equal(fs.existsSync(importFile),false);
  const response=await fetch('http://127.0.0.1:'+gatewayPort+'/codex/v1/responses',{method:'POST',headers:{authorization:'Bearer '+fixture.token,'content-type':'application/json'},body:JSON.stringify({model:fixture.providerId+'/fixture',input:'test'})});await response.text();assert.equal(response.status,200);assert.equal(received.at(-1)?.portableScript,true);
  await page.locator('.nav[data-page="global-logs"]').click();await page.waitForFunction(n=>document.querySelectorAll('[data-global-record]').length===n,boot+1);const logged=await page.locator('.global-log-records').textContent();assert.ok(logged.includes('fixture'));assert.ok(logged.includes('成功'));assert.ok(logged.includes('HTTP 200'));await page.screenshot({path:'.test-artifacts/portable-global-logs-v'+version+'-boot'+(boot+1)+'.png'});
  await page.locator('.nav[data-page=sessions]').click();let sessions;for(let i=0;i<160;i++){sessions=await page.evaluate(()=>window.gateway.invoke('sessions'));if(!sessions.loading&&sessions.scannedAt)break;await page.waitForTimeout(250);}assert.ok(sessions.scannedAt&&!sessions.error);
  const processes=JSON.parse(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',`@(Get-CimInstance Win32_Process -Filter "ParentProcessId=${child.pid}" | Select-Object ProcessId,ExecutablePath)|ConvertTo-Json -Compress`],{encoding:'utf8',windowsHide:true})),main=(Array.isArray(processes)?processes:[processes]).find(p=>p.ExecutablePath?.endsWith('My Gateway.exe'));assert.ok(main);const extractionDirectory=path.dirname(main.ExecutablePath);assert.notEqual(extractionDirectory.toLowerCase(),root.toLowerCase());assert.notEqual(s.runtime.dataDir.toLowerCase(),path.join(extractionDirectory,'data').toLowerCase());assert.notEqual(s.runtime.storage.scriptDir.toLowerCase(),path.join(extractionDirectory,'script').toLowerCase());
  await page.locator('.nav[data-page=settings]').click();await page.screenshot({path:'.test-artifacts/portable-data-directory.png'});
  boots.push({boot:boot+1,launchMs,mainReadyMs:s.runtime.startupReadyMs,globalLogsVerified:true,logRequests:boot+1,extractionDirectory,scriptDir:s.runtime.storage.scriptDir,managedPath:scripts.scripts[0].managedPath});console.log('Portable boot',boot+1,'launchMs',launchMs,'mainReadyMs',s.runtime.startupReadyMs);
  await page.evaluate(()=>window.gateway.invoke('toggleGateway'));await browser.close();browser=null;stopOwned();for(let retry=0;retry<20&&fs.existsSync(extractionDirectory);retry++)await new Promise(r=>setTimeout(r,250));
  boots.at(-1).bootstrapCleanedExtraction=!fs.existsSync(extractionDirectory);
  if(fs.existsSync(extractionDirectory)){
   // Forced CDP-test shutdown can race Windows GPU DLL release. Clean only this test's D-drive extraction,
   // never a production TEMP or an arbitrary computed target; record whether bootstrap did it itself.
   const safeBase=fs.realpathSync(path.join(base,'temp-v0.2.8')),actual=fs.realpathSync(extractionDirectory);
   const relative=path.relative(safeBase,actual);assert.ok(relative&&!relative.startsWith('..')&&!path.isAbsolute(relative));assert.ok(path.dirname(actual)===safeBase||(path.basename(actual)==='app'&&path.dirname(path.dirname(actual))===safeBase&&/^ns[a-z0-9]+\.tmp$/i.test(path.basename(path.dirname(actual)))),'known isolated NSIS extraction path');assert.notEqual(actual,root);assert.ok(fs.readdirSync(actual).every(name=>['d3dcompiler_47.dll','dxcompiler.dll','dxil.dll','libEGL.dll','libGLESv2.dll'].includes(name)),'only known GPU DLL residue may be cleaned');
   fs.rmSync(actual,{recursive:true,force:true,maxRetries:20,retryDelay:200});const parent=path.dirname(actual);if(parent!==safeBase&&fs.existsSync(parent)&&fs.readdirSync(parent).length===0)fs.rmdirSync(parent);
  }
  assert.equal(fs.existsSync(extractionDirectory),false,'isolated extraction removed');
 }
 assert.notEqual(boots[0].extractionDirectory,boots[1].extractionDirectory,'every portable launch uses a unique extraction directory');assert.equal(before,fs.existsSync(old)?hash(old):null);assert.equal(received.length,2);assert.equal(boots[0].managedPath,boots[1].managedPath);
 fs.writeFileSync('.test-artifacts/portable-isolated.json',JSON.stringify({passed:true,root,gatewayPort,dataDir:path.join(root,'data'),scriptDir:path.join(root,'script'),mode:'portable',boots,sessionWorker:true,checks:['portable actual EXE not extraction path','adjacent data and script','real DPAPI V1 script migrated','deleted temporary original does not affect two cold boots','two inference requests use managed code','gateway/tray/session scan','real legacy state untouched','both D-drive test extraction directories removed (bootstrap or verified fixture cleanup)'],clientConfigsModified:false},null,2));console.log('PORTABLE EXE ORIGINAL-PATH DATA + SCRIPT MIGRATION + DELETED-IMPORT COLD RESTART PASS');
}finally{if(seed)await seed.close();if(browser)await browser.close();stopOwned();upstream.closeAllConnections();await new Promise(r=>upstream.close(r));}
