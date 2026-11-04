import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import http from 'node:http';
import {createHash} from 'node:crypto';
import {_electron as electron} from 'playwright';
import {seedPackagedData} from './packaged-fixture.mjs';

const base=path.resolve('.test-artifacts');fs.mkdirSync(base,{recursive:true});
const root=fs.mkdtempSync(path.join(base,'script-migration-desktop-'));
const executablePath=process.env.MY_GATEWAY_SCRIPT_PACKAGED_EXE;
const dataRoot=executablePath?path.join(path.dirname(path.resolve(executablePath)),'data'):root;
const scriptDir=executablePath?path.join(path.dirname(dataRoot),'script'):path.join(root,'script');
const registryFile=path.join(dataRoot,'scripts','registry.json'),home=path.join(root,'clients');
const env={...process.env,MY_GATEWAY_TEST_DATA:root,CODEX_HOME:path.join(home,'.codex'),CLAUDE_CONFIG_DIR:path.join(home,'.claude'),OPENCODE_CONFIG:path.join(home,'.config','opencode','opencode.json'),OPENCODE_DATA_DIR:path.join(home,'.local','share','opencode')};
const source='const http=require("node:http");module.exports.createProxyServer=({upstream,logger})=>http.createServer((q,s)=>{logger.log("managed migration request");const out=http.request(upstream+q.url,{method:q.method,headers:q.headers},r=>{s.writeHead(r.statusCode,r.headers);r.pipe(s);});out.on("error",()=>s.destroy());q.pipe(out);});';
let hits=0;const upstream=http.createServer(async(q,s)=>{for await(const c of q){}hits++;s.setHeader('content-type','application/json');s.end('{"usage":{"input_tokens":5,"output_tokens":1}}');});await new Promise(r=>upstream.listen(0,'127.0.0.1',r));
let app,page;const errors=[],checks=[];
async function launch(){app=await electron.launch(executablePath?{executablePath:path.resolve(executablePath),env,timeout:60000}:{args:['.'],env});page=await app.firstWindow();page.on('pageerror',e=>errors.push(e.message));await page.waitForSelector('h1');const s=await page.evaluate(()=>window.gateway.invoke('snapshot'));for(const f of Object.values(s.paths))assert.ok(path.resolve(f).startsWith(root+path.sep),'isolated CLI paths');}
async function list(){return page.evaluate(()=>window.gateway.invoke('scriptList'));}
async function running(){for(let n=0;n<100;n++){const s=await list();if(s.instances.length===1&&s.instances[0].status==='running')return s;await page.waitForTimeout(100);}throw new Error('migrated instance did not start');}
async function send(){return app.evaluate(async({safeStorage,app})=>{const fs=process.getBuiltinModule('node:fs'),path=process.getBuiltinModule('node:path'),raw=JSON.parse(fs.readFileSync(path.join(app.getPath('userData'),'state.json'),'utf8'));const token=safeStorage.decryptString(Buffer.from(raw.gatewayToken,'base64')),p=raw.providers[0];const r=await fetch('http://127.0.0.1:17890/codex/v1/responses',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({model:p.id+'/'+p.models[0].id,input:'fixture'})});await r.text();return r.status;});}
async function close(){await app.close();app=null;await new Promise(r=>setTimeout(r,250));}
try{
 if(executablePath)await seedPackagedData(path.dirname(path.resolve(executablePath)));
 await launch();
 const seeded=await app.evaluate(async({safeStorage,app},{project,source,port,registryFile})=>{
  const req=process.getBuiltinModule('node:module').createRequire(project+'/src/desktop/main.cjs'),fs=process.getBuiltinModule('node:fs'),path=process.getBuiltinModule('node:path');
  const {defaultState,makeProvider}=req('../core/domain.js'),{validateScript,scriptFingerprint}=req('../core/script-registry.js');
  const state=defaultState(),p=makeProvider({name:'Legacy script fixture',baseUrl:'http://127.0.0.1:'+port+'/v1',protocols:['responses'],models:[{id:'fixture',clients:['codex']}]});p.secret=safeStorage.encryptString('MIGRATION_FIXTURE_KEY').toString('base64');state.providers=[p];state.clients.codex.activeProviderId=p.id;state.gatewayToken=safeStorage.encryptString(state.gatewayToken).toString('base64');
  const item=validateScript({name:'V0.2.7 migrated script',code:source,enabled:true,providerIds:[p.id]},undefined,[p.id]);item.approval=scriptFingerprint(item);
  fs.writeFileSync(path.join(app.getPath('userData'),'state.json'),JSON.stringify(state));fs.mkdirSync(path.dirname(registryFile),{recursive:true});fs.writeFileSync(registryFile,JSON.stringify({version:1,encrypted:safeStorage.encryptString(JSON.stringify([item])).toString('base64')}));
  return{id:item.id,approval:item.approval,createdAt:item.createdAt,providerId:p.id};
 },{project:process.cwd(),source,port:upstream.address().port,registryFile});
 await close();
 const file=path.join(scriptDir,`${seeded.id}-${createHash('sha256').update(source).digest('hex')}.cjs`);assert.equal(fs.existsSync(file),false,'V1 seed has no original source or managed file');
 await launch();let state=await running();assert.equal(state.scripts[0].id,seeded.id);assert.equal(state.scripts[0].managedPath,file);assert.equal(state.scripts[0].storageStatus,'ready');assert.equal(state.scripts[0].approved,true);assert.deepEqual(state.scripts[0].providerIds,[seeded.providerId]);assert.equal(state.scripts[0].createdAt,seeded.createdAt);assert.equal(fs.readFileSync(file,'utf8'),source);assert.equal(JSON.parse(fs.readFileSync(registryFile)).version,2);assert.equal(await send(),200);assert.equal(hits,1);checks.push('real DPAPI V1 migrates to sibling script automatically; stable approval, binding and timestamp; built-in utility runs managed code');
 await page.locator('.nav[data-page=scripts]').click();await page.waitForSelector('.script-managed-path');assert.ok((await page.locator('.script-managed-path').textContent()).includes(file));
 fs.writeFileSync(file,source+'\n// external edit fixture');assert.equal(await send(),503);assert.equal(hits,1);await page.locator('[data-script-action=refresh]').click();await page.waitForSelector('.script-storage-error');assert.ok((await page.locator('.script-storage-error').textContent()).includes('修改'));
 await app.evaluate(({dialog})=>{globalThis.scriptAnswer=0;globalThis.prompts=[];dialog.showMessageBox=async(...args)=>{globalThis.prompts.push(args.at(-1).title);return{response:globalThis.scriptAnswer};};});
 await page.locator('[data-script-action=edit]').click();assert.equal(await page.locator('#script-code').inputValue(),source+'\n// external edit fixture');await page.locator('#script-save').click();await page.waitForFunction(()=>!document.querySelector('#script-save').disabled);assert.equal((await list()).scripts[0].approved,false);assert.equal(await send(),503);assert.ok((await app.evaluate(()=>globalThis.prompts)).includes('确认运行本地自定义脚本'));
 await app.evaluate(()=>globalThis.scriptAnswer=1);await page.locator('#script-save').click();await page.waitForFunction(()=>!document.querySelector('#script-editor').open);state=await running();assert.equal(state.scripts[0].approved,true);assert.notEqual(state.scripts[0].managedPath,file);assert.equal(await send(),200);assert.equal(hits,2);assert.equal(fs.readFileSync(file,'utf8'),source+'\n// external edit fixture');checks.push('disk edit is fail-closed; actual changed bytes shown; native cancellation denies; explicit reapproval starts new revision and preserves externally edited old file');
 const latest=state.scripts[0].managedPath;fs.unlinkSync(latest);await close();await launch();state=await list();assert.equal(state.scripts[0].storageStatus,'missing');assert.equal(state.scripts[0].approved,false);assert.equal(state.instances.length,0);assert.equal(fs.existsSync(latest),false);assert.equal(await send(),503);assert.equal(hits,2);await page.locator('.nav[data-page=scripts]').click();await page.waitForSelector('.script-storage-error');await page.locator('[data-script-action=edit]').click();assert.ok((await page.locator('#script-storage-note').textContent()).includes('保存'));await page.locator('#script-save').click();await page.waitForFunction(()=>!document.querySelector('#script-editor').open);await running();assert.equal(fs.existsSync(latest),true);assert.equal(await send(),200);assert.equal(hits,3);checks.push('missing managed file remains missing across restart; requests denied; explicit editor save restores approved bytes');
 assert.deepEqual(errors,[]);fs.writeFileSync(executablePath?'.test-artifacts/script-migration-packaged.json':'.test-artifacts/script-migration-desktop.json',JSON.stringify({passed:true,packaged:!!executablePath,root,dataRoot,scriptDir,checks,errors},null,2));console.log('SCRIPT DPAPI MIGRATION / EXTERNAL EDIT REAPPROVAL / EXPLICIT RESTORE PASS'+(executablePath?' (packaged)':''));
}finally{if(app)await app.close();upstream.closeAllConnections();await new Promise(r=>upstream.close(r));}
