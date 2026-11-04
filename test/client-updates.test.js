import {test} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {compareVersions,fetchLatestVersion,installationInfo,updateArguments,ClientUpdates,CLIENT_PACKAGES,runClientUpdate} from '../src/core/client-updates.js';
const info={codex:{installed:true,version:'0.164.0',path:'D:/npm/codex.cmd'}};
const plan=()=>({supported:true,method:'npm',label:'npm',file:'node.exe',args:['npm-cli.js'],prefix:'D:/npm'});
test('semantic versions compare numerically and prerelease cannot be used as a stable installation target',()=>{assert.equal(compareVersions('1.9.9','1.10.0'),-1);assert.equal(compareVersions('2.1.316','2.1.309'),1);assert.equal(compareVersions('0.164.0','0.164.0'),0);assert.throws(()=>compareVersions('1.2.3&whoami','1.2.3'));});
test('latest check only fetches a fixed official registry package and validates package identity/version',async()=>{
 let call;const fetchImpl=async(url,options)=>{call={url,options};return new Response(JSON.stringify({name:'@openai/codex',version:'0.166.0'}));};assert.equal(await fetchLatestVersion('codex',{fetchImpl}),'0.166.0');assert.ok(call.url.startsWith('https://registry.npmjs.org/'));assert.ok(call.options.signal);
 for(const body of [{name:'wrong',version:'1.0.0'},{name:'@openai/codex',version:'1.2.3;evil'},{name:'@openai/codex',version:'1.2.3-beta'}])await assert.rejects(fetchLatestVersion('codex',{fetchImpl:async()=>new Response(JSON.stringify(body))}));
 await assert.rejects(fetchLatestVersion('unknown',{fetchImpl}));await assert.rejects(fetchLatestVersion('codex',{fetchImpl:async()=>new Response('',{status:503})}));
});
test('npm installation is tied to current launcher/package; unknown managers do not silently get a second install',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cli-update-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const prefix=path.join(dir,'prefix'),pkg=path.join(prefix,'node_modules',CLIENT_PACKAGES.codex),launcher=path.join(prefix,'codex.cmd'),tools=path.join(dir,'tools');fs.mkdirSync(path.join(pkg,'bin'),{recursive:true});fs.mkdirSync(path.join(tools,'node_modules/npm/bin'),{recursive:true});fs.writeFileSync(launcher,'@echo off\n\"%~dp0node_modules/@openai/codex/bin/codex.js\"');fs.writeFileSync(path.join(pkg,'package.json'),JSON.stringify({name:CLIENT_PACKAGES.codex,version:'0.164.0',bin:{codex:'bin/codex.js'}}));fs.writeFileSync(path.join(pkg,'bin/codex.js'),'');fs.writeFileSync(path.join(tools,'node.exe'),'');fs.writeFileSync(path.join(tools,'node_modules/npm/bin/npm-cli.js'),'');
 const found=installationInfo('codex',{installed:true,path:launcher},{env:{PATH:tools}});assert.equal(found.method,'npm');assert.equal(found.prefix,prefix);assert.equal(found.supported,true);assert.equal(found.file,path.join(tools,'node.exe'));
 fs.writeFileSync(path.join(pkg,'package.json'),JSON.stringify({name:CLIENT_PACKAGES.codex,version:'0.164.0',bin:{codex:'./bin/codex.js'}}));assert.equal(installationInfo('codex',{installed:true,path:launcher},{env:{PATH:tools}}).supported,true);
 assert.equal(installationInfo('codex',{installed:true,path:path.join(dir,'other','codex.exe')},{env:{PATH:tools}}).supported,false);
 fs.writeFileSync(launcher,'custom unrelated launcher');assert.equal(installationInfo('codex',{installed:true,path:launcher},{env:{PATH:tools}}).supported,false);
 fs.writeFileSync(path.join(pkg,'package.json'),'{bad');assert.equal(installationInfo('codex',{installed:true,path:launcher},{env:{PATH:tools}}).supported,false);
});
test('startup/check is read-only; update requires the checked version and an unchanged installation, then verifies actual version',async()=>{
 let installed=structuredClone(info),runs=0;const c=new ClientUpdates({detect:async()=>structuredClone(installed),latest:async()=> '0.166.0',installation:plan,run:async(p,version,client)=>{runs++;assert.equal(version,'0.166.0');assert.equal(client,'codex');installed.codex.version=version;}});
 await c.check(info);assert.equal(runs,0);assert.equal(c.snapshot().codex.status,'available');await assert.rejects(c.update('codex','9.0.0'),/版本/);assert.equal(runs,0);
 await c.update('codex','0.166.0');assert.equal(runs,1);assert.equal(c.snapshot().codex.status,'updated');assert.equal(c.snapshot().codex.currentVersion,'0.166.0');
});
test('unchanged CLI after installer exit, missing CLI, changed PATH, errors and duplicate clicks cannot fake success',async()=>{
 const c=new ClientUpdates({detect:async()=>structuredClone(info),latest:async()=> '0.166.0',installation:plan,run:async()=>{}});await c.check(info);await assert.rejects(c.update('codex','0.166.0'),/版本/);assert.equal(c.snapshot().codex.status,'error');
 let finish,runs=0;const d=new ClientUpdates({detect:async()=>structuredClone(info),latest:async()=> '0.166.0',installation:plan,run:()=>{runs++;return new Promise(r=>finish=r);}});await d.check(info);const task=d.update('codex','0.166.0');for(let i=0;i<10&&!finish;i++)await new Promise(r=>setImmediate(r));await assert.rejects(d.update('codex','0.166.0'),/更新/);assert.equal(runs,1);finish();await assert.rejects(task,/版本/);
 const e=new ClientUpdates({detect:async()=>({codex:{...info.codex,path:'D:/other/codex.cmd'}}),latest:async()=> '0.166.0',installation:plan,run:async()=>{throw new Error('must not execute');}});await e.check(info);await assert.rejects(e.update('codex','0.166.0'),/位置|变化/);
});
test('failed latest lookup never claims up to date and disabled/non-npm installs remain explicit',async()=>{
 const c=new ClientUpdates({latest:async()=>{throw new Error('offline');},installation:()=>({supported:false,reason:'manual install'})});await c.check(info);assert.equal(c.snapshot().codex.status,'check-error');assert.ok(c.snapshot().codex.error.includes('offline'));assert.equal(c.snapshot().claude.status,'missing');
 const d=new ClientUpdates({latest:async()=> '0.166.0',installation:()=>({supported:false,reason:'manual install'})});await d.check(info);assert.equal(d.snapshot().codex.status,'available');assert.equal(d.snapshot().codex.canUpdate,false);await assert.rejects(d.update('codex','0.166.0'));
});

function bulkFixture(overrides={}){
 const installed=Object.fromEntries(['codex','claude','opencode'].map(client=>[client,{installed:true,path:'D:/fixture/'+client+'.cmd',version:'1.0.0'}]));
 const runs=[];const service=new ClientUpdates({detect:async()=>structuredClone(installed),latest:async()=> '1.1.0',installation:()=>({supported:true,label:'npm',method:'npm'}),run:async(_,version,client)=>{runs.push(client);installed[client].version=version;},...overrides});
 return{service,installed,runs};
}
test('bulk plan includes only checked supported upgrades and is read-only with pinned versions',async()=>{
 const {service,installed,runs}=bulkFixture({installation:client=>({supported:client!=='opencode',label:'npm',reason:'use original channel'})});
 installed.claude.version='1.1.0';await service.check();const targets=service.planAll();assert.deepEqual(targets.map(x=>x.client),['codex']);assert.equal(targets[0].latestVersion,'1.1.0');assert.equal(targets[0].path,installed.codex.path);assert.equal(runs.length,0);
 targets[0].latestVersion='9.9.9';assert.equal(service.snapshot().codex.latestVersion,'1.1.0');
});
test('bulk upgrades run sequentially, hold the lock across the queue and verify every actual version',async()=>{
 const {service,installed,runs}=bulkFixture();let release;service.run=async(_,version,client)=>{runs.push(client);if(client==='codex')await new Promise(r=>release=r);installed[client].version=version;};await service.check();const targets=service.planAll(),pending=service.updateAll(targets);
 for(let i=0;i<20&&!release;i++)await new Promise(r=>setImmediate(r));assert.ok(release);assert.equal(service.updating,true);assert.equal(service.batchSnapshot().running,true);assert.equal(service.batchSnapshot().currentClient,'codex');
 await assert.rejects(service.update('claude','1.1.0'),/更新/);await assert.rejects(service.updateAll(targets),/更新/);await service.check();assert.deepEqual(runs,['codex']);release();
 const result=await pending;assert.equal(result.updated,3);assert.equal(result.failed,0);assert.deepEqual(runs,['codex','claude','opencode']);assert.equal(service.updating,false);assert.equal(service.batchSnapshot().running,false);assert.equal(service.batchSnapshot().completed,3);for(const id of ['codex','claude','opencode'])assert.equal(service.snapshot()[id].currentVersion,'1.1.0');
});
test('one bulk failure does not prevent later clients; only failed clients enter a manually requested retry',async()=>{
 const {service,installed,runs}=bulkFixture();let fail=true;service.run=async(_,version,client)=>{runs.push(client);if(client==='claude'&&fail)throw new Error('fixture file busy');installed[client].version=version;};await service.check();
 const result=await service.updateAll(service.planAll());assert.equal(result.updated,2);assert.equal(result.failed,1);assert.equal(result.results[1].client,'claude');assert.match(result.results[1].error,/busy/);assert.equal(service.snapshot().claude.status,'error');assert.deepEqual(runs,['codex','claude','opencode']);assert.deepEqual(service.planAll().map(x=>x.client),['claude']);
 await new Promise(r=>setImmediate(r));assert.equal(runs.length,3);fail=false;const retry=await service.updateAll(service.planAll());assert.equal(retry.updated,1);assert.deepEqual(runs,['codex','claude','opencode','claude']);assert.deepEqual(service.planAll(),[]);
});
test('changed bulk preview or changed installation rejects the entire stale queue before any installer starts',async()=>{
 const {service,installed,runs}=bulkFixture();await service.check();const targets=service.planAll();installed.opencode.path='D:/moved/opencode.cmd';await assert.rejects(service.updateAll(targets),/变化/);assert.equal(runs.length,0);assert.equal(service.updating,false);assert.equal(service.snapshot().opencode.status,'error');assert.match(service.snapshot().opencode.error,/变化/);
 installed.opencode.path=targets.find(x=>x.client==='opencode').path;const tampered=structuredClone(targets);tampered[0].latestVersion='1.2.0';await assert.rejects(service.updateAll(tampered),/版本|变化/);assert.equal(runs.length,0);
 await assert.rejects(service.updateAll([targets[0],targets[0]]),/重复|无效/);await assert.rejects(service.updateAll([]),/没有|无效/);
});
test('installation changes during a batch fail that item while later clients still upgrade',async()=>{
 const {service,installed,runs}=bulkFixture();service.run=async(_,version,client)=>{runs.push(client);installed[client].version=version;if(client==='codex')installed.claude.path='D:/moved/claude.cmd';};await service.check();const result=await service.updateAll(service.planAll());assert.equal(result.updated,2);assert.equal(result.failed,1);assert.deepEqual(runs,['codex','opencode']);assert.match(result.results[1].error,/位置|变化/);assert.equal(service.snapshot().claude.status,'error');assert.match(service.snapshot().claude.error,/位置|变化/);
});
test('bulk installer exit alone is not success when the actual CLI version does not change',async()=>{
 const {service}=bulkFixture({run:async()=>{}});await service.check();const result=await service.updateAll(service.planAll());assert.equal(result.updated,0);assert.equal(result.failed,3);assert.ok(result.results.every(x=>/实际版本/.test(x.error)));
});
test('upgrades cannot race an active read-only version check',async()=>{
 const {service}=bulkFixture();await service.check();const targets=service.planAll();let release;const gate=new Promise(r=>release=r);service.latest=()=>gate;const checking=service.check();for(let i=0;i<10&&!release;i++)await new Promise(r=>setImmediate(r));
 assert.throws(()=>service.planAll(),/检查/);await assert.rejects(service.updateAll(targets),/检查/);await assert.rejects(service.update('codex','1.1.0'),/检查/);
 release('1.1.0');await checking;
});


test('installer failure preserves the exact operating-system reason and exit code instead of guessing network failure',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cli-failure-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const installer=path.join(dir,'installer.cjs'),reason='此版本的 claude.exe 与正在运行的 Windows 版本不兼容。请查看计算机的系统信息。';fs.writeFileSync(installer,'console.log("preparing installer");console.error('+JSON.stringify(reason)+');process.exit(7);');
 await assert.rejects(runClientUpdate({method:'npm',file:process.execPath,args:[installer],prefix:dir},'2.1.316','claude'),error=>{assert.match(error.message,/Windows 版本不兼容/);assert.match(error.message,/退出码.*7/);assert.ok(error.message.includes(reason));assert.ok(!error.message.includes('请检查网络后重试'));return true;});
});
test('a failed post-update launch keeps the exact detection error and cannot report a successful upgrade',async()=>{
 let after=false;const reason='此版本的 claude.exe 与正在运行的 Windows 版本不兼容。',installed={claude:{installed:true,version:'2.1.309',path:'D:/fixture/claude.cmd'}};
 const service=new ClientUpdates({detect:async()=>after?{claude:{...installed.claude,version:'版本检测失败',error:reason}}:structuredClone(installed),latest:async()=> '2.1.316',installation:plan,run:async()=>{after=true;}});await service.check(installed);await assert.rejects(service.update('claude','2.1.316'),/Windows 版本不兼容/);assert.equal(service.snapshot().claude.status,'error');assert.match(service.snapshot().claude.error,/Windows 版本不兼容/);
});

test('a missing updater preserves ENOENT and the actual executable path',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cli-missing-updater-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const missing=path.join(dir,'missing-updater.exe');await assert.rejects(runClientUpdate({method:'npm',file:missing,args:[],prefix:dir},'0.166.0','codex'),error=>{assert.match(error.message,/ENOENT/);assert.ok(error.message.includes(missing));return true;});
});
test('a timed-out updater retains its output and terminates only its own installer',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cli-timeout-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const installer=path.join(dir,'wait.cjs');fs.writeFileSync(installer,'console.error("fixture waiting for registry");setInterval(()=>{},1000);');await assert.rejects(runClientUpdate({method:'npm',file:process.execPath,args:[installer],prefix:dir},'0.166.0','codex',{timeoutMs:1200}),error=>{assert.match(error.message,/超时/);assert.match(error.message,/fixture waiting for registry/);return true;});
});

test('native launchers and native updater plans are rejected by npm-only management',t=>{const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gateway-native-refusal-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));for(const [id,folder,method]of [['claude','.local','claude-native'],['opencode','.opencode','opencode-native']]){const file=path.join(dir,folder,'bin',id+'.exe');fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,'fixture');assert.equal(installationInfo(id,{installed:true,path:file},{env:{PATH:''}}).supported,false);assert.throws(()=>updateArguments({method,file,args:[]},'1.2.3',id),/npm|安装方式/);}});
