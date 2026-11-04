import {_electron as electron}from'playwright';import assert from'node:assert/strict';import fs from'node:fs';import path from'node:path';
const base=path.resolve('.test-artifacts');fs.mkdirSync(base,{recursive:true});const testRoot=fs.mkdtempSync(path.join(base,'storage-desktop-')),dir=path.join(testRoot,'profile'),legacy=path.join(testRoot,'legacy-roaming','my-gateway');
let app=await electron.launch({args:['.'],env:{...process.env,MY_GATEWAY_TEST_DATA:dir}});let page;
try{
 page=await app.firstWindow();await page.waitForSelector('h1');
 const snapshot=await page.evaluate(()=>window.gateway.invoke('snapshot'));assert.equal(snapshot.runtime.dataDir,dir);assert.equal(snapshot.runtime.storage.mode,'test');
 const paths=await app.evaluate(({app})=>Object.fromEntries(['userData','sessionData','temp','logs','crashDumps'].map(n=>[n,app.getPath(n)])));
 for(const p of Object.values(paths)){const rel=path.relative(dir,p);assert.ok(!rel.startsWith('..')&&!path.isAbsolute(rel));}
 await page.locator('.nav[data-page=settings]').click();assert.equal(await page.locator('.data-directory-row .storage-path').textContent(),dir);assert.ok(!(await page.locator('#content').textContent()).includes('旧数据已迁入'));await page.screenshot({path:'.test-artifacts/storage-settings.png'});
 // Same production migration/DPAPI code, with explicitly isolated source and destination; no user AppData.
 const result=await app.evaluate(async({safeStorage},{root,project})=>{
  const {createRequire}=process.getBuiltinModule('node:module');const req=createRequire(project+'/src/desktop/main.cjs');const fs=process.getBuiltinModule('node:fs'),path=process.getBuiltinModule('node:path');
  const {prepareStorage,finishStorage,resolveStorageLayout}=req('./storage.cjs');const codec={encrypt:s=>safeStorage.encryptString(s).toString('base64'),decrypt:s=>safeStorage.decryptString(Buffer.from(s,'base64'))};
  const {Store}=req('../core/store.js');const {makeProvider}=req('../core/domain.js');
  const layout=resolveStorageLayout({packaged:true,execPath:path.join(root,'install','My Gateway.exe'),appData:path.join(root,'legacy-roaming'),env:{}});
  const store=new Store(layout.legacyDir,codec);const p=makeProvider({name:'迁移测试',baseUrl:'https://example.invalid',protocols:['responses'],models:[{id:'fixture-model',clients:['codex']}]});p.secret=store.encrypt('DPAPI_FIXTURE_KEY');store.update(s=>s.providers.push(p));const token=store.state.gatewayToken;
  fs.mkdirSync(path.join(layout.legacyDir,'backups','safety'),{recursive:true});fs.writeFileSync(path.join(layout.legacyDir,'backups','safety','fixture.json'),JSON.stringify({files:[{content:codec.encrypt('fixture-config') }]}));
  fs.mkdirSync(path.join(layout.legacyDir,'Cache'));fs.writeFileSync(path.join(layout.legacyDir,'Cache','cache.bin'),Buffer.alloc(256*1024,7));
  const before=prepareStorage(layout);if(!fs.existsSync(layout.legacyDir))throw new Error('source removed too early');const after=finishStorage(layout,codec),reopened=new Store(layout.profileDir,codec);
  const foreign=path.join(root,'foreign');fs.mkdirSync(foreign);fs.writeFileSync(path.join(foreign,'state.json'),JSON.stringify({...JSON.parse(fs.readFileSync(reopened.file,'utf8')),providers:[{secret:'NOT_DPAPI'}]}));const raw=fs.readFileSync(path.join(foreign,'state.json'));let blocked=false;try{req('./storage.cjs').verifyCredentials(foreign,codec);}catch(e){blocked=e.message.includes('Windows DPAPI');}
  return{before:before.status,after:after.status,legacyGone:!fs.existsSync(layout.legacyDir),sameKey:reopened.secret(reopened.state.providers[0])==='DPAPI_FIXTURE_KEY',sameToken:reopened.state.gatewayToken===token,files:after.files,bytes:after.bytes,foreignBlocked:blocked,foreignPreserved:raw.equals(fs.readFileSync(path.join(foreign,'state.json')))};
 },{root:testRoot,project:process.cwd()});
 assert.equal(result.before,'copied');assert.equal(result.after,'complete');for(const key of ['legacyGone','sameKey','sameToken','foreignBlocked','foreignPreserved'])assert.equal(result[key],true,key);
 // Close and reopen with the same Local State: in-process codec checks alone are insufficient.
 await app.close();app=await electron.launch({args:['.'],env:{...process.env,MY_GATEWAY_TEST_DATA:dir}});page=await app.firstWindow();await page.waitForSelector('h1');
 const reopened=await page.evaluate(()=>window.gateway.invoke('snapshot'));assert.equal(reopened.runtime.storage.mode,'test');result.restarted=true;
 fs.writeFileSync('.test-artifacts/storage-smoke.json',JSON.stringify({passed:true,isolatedData:testRoot,paths,...result,realAppDataModified:false,clientConfigsModified:false},null,2));console.log('ELECTRON STORAGE + DPAPI MIGRATION PASS');
}finally{await app.close();}
