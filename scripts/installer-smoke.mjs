import {_electron as electron}from'playwright';import assert from'node:assert/strict';import fs from'node:fs';import path from'node:path';import {spawn,execFileSync}from'node:child_process';import {createHash}from'node:crypto';
const base=path.resolve('.test-artifacts');fs.mkdirSync(base,{recursive:true});const dir=fs.mkdtempSync(path.join(base,'installer-')),install=path.join(dir,'My Gateway'),exe=path.join(install,'My Gateway.exe');
const {version}=JSON.parse(fs.readFileSync('package.json','utf8')),setup=path.resolve(`release/My-Gateway-Setup-${version}-win-x64.exe`),key='HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\d04f7e3c-9a4e-5c6a-bd3a-334b89033ea2';
try{execFileSync('reg.exe',['query',key,'/reg:64'],{stdio:'pipe'});throw new Error('Existing installed product detected; do not overwrite it for a smoke test');}catch(e){if(!e.status)throw e;}
assert.ok(fs.existsSync(setup));
const hash=f=>createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const realLegacy=path.join(process.env.APPDATA,'my-gateway'),legacyState=path.join(realLegacy,'state.json'),beforeLegacy=fs.existsSync(legacyState)?hash(legacyState):null;
function run(file,args){return new Promise((resolve,reject)=>{const p=spawn(file,args,{windowsHide:true,stdio:'ignore'});const timer=setTimeout(()=>reject(new Error('Installer timeout; inspect process before retrying')),120000);p.once('error',e=>{clearTimeout(timer);reject(e);});p.once('exit',code=>{clearTimeout(timer);code===0?resolve():reject(new Error(`Installer exit ${code}`));});});}
// Pre-seed an isolated profile with real Windows encryption so install-start cannot consume real legacy data.
let app=await electron.launch({args:['.'],env:{...process.env,MY_GATEWAY_TEST_DATA:path.join(install,'data','profile')}});
try{const page=await app.firstWindow();await page.waitForSelector('h1');}finally{await app.close();app=null;}
// Test mode's sessionData is profile/browser; installed mode uses data/browser. Preserve the encryption key.
fs.mkdirSync(path.join(install,'data','browser'),{recursive:true});fs.copyFileSync(path.join(install,'data','profile','browser','Local State'),path.join(install,'data','browser','Local State'));
const sentinel=path.join(install,'data','upgrade-sentinel.txt');fs.writeFileSync(sentinel,'preserve-on-upgrade-and-uninstall');
const dataState=path.join(install,'data','profile','state.json');const original=hash(dataState);
let installed=false;
try{
 await run(setup,['/S','/currentuser',`/D=${install}`]);installed=true;assert.ok(fs.existsSync(exe));assert.equal(hash(dataState),original);assert.ok(fs.existsSync(sentinel));
 assert.equal(fs.existsSync(path.join(process.env.LOCALAPPDATA,'my-gateway-updater','installer.exe')),false,'setup cache must be cleaned');
 app=await electron.launch({executablePath:exe,args:[],timeout:60000});
 const page=await app.firstWindow();await page.waitForSelector('h1');const s=await page.evaluate(()=>window.gateway.invoke('snapshot'));
 assert.equal(s.runtime.dataDir,path.join(install,'data'));assert.equal(s.runtime.storage.mode,'installed');assert.equal(s.runtime.running,true);assert.equal(s.runtime.tray,true);
 const paths=await app.evaluate(({app})=>Object.fromEntries(['userData','sessionData','temp','logs','crashDumps'].map(n=>[n,app.getPath(n)])));
 for(const p of Object.values(paths)){const rel=path.relative(path.join(install,'data'),p);assert.ok(!rel.startsWith('..')&&!path.isAbsolute(rel));}
 await page.locator('.nav[data-page=settings]').click();await page.screenshot({path:'.test-artifacts/installed-storage.png'});
 assert.equal(await app.evaluate(({BrowserWindow})=>{const w=BrowserWindow.getAllWindows()[0];w.close();return !w.isVisible();}),true);
 await run(exe,[]);assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().length),1);assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].isVisible()),true);
 await app.close();app=null;const beforeUpgrade=hash(dataState);
 // Reinstall/upgrade traverses the old uninstaller; data must stay byte-identical throughout.
 await run(setup,['/S','/currentuser',`/D=${install}`]);assert.equal(hash(dataState),beforeUpgrade);assert.equal(fs.readFileSync(sentinel,'utf8'),'preserve-on-upgrade-and-uninstall');assert.ok(fs.existsSync(exe));
 const uninstall=path.join(install,'Uninstall My Gateway.exe');assert.ok(fs.existsSync(uninstall));
 await run(uninstall,['/S','/currentuser',`_?=${install}`]);
 for(let i=0;i<150&&fs.existsSync(exe);i++)await new Promise(r=>setTimeout(r,100));installed=false;
 assert.equal(fs.existsSync(exe),false);assert.equal(hash(dataState),beforeUpgrade);assert.ok(fs.existsSync(sentinel));
 assert.equal(beforeLegacy,fs.existsSync(legacyState)?hash(legacyState):null);
 fs.writeFileSync('.test-artifacts/installer-smoke.json',JSON.stringify({passed:true,fixtureRoot:dir,install,paths,checks:['setup custom D drive path','packaged app installed mode','all Electron paths in data','tray and single instance','upgrade preserves encrypted state byte-for-byte','uninstall preserves data','no persistent setup updater cache','real legacy state untouched'],clientConfigsModified:false},null,2));console.log('NSIS INSTALL / UPGRADE / UNINSTALL DATA PRESERVATION PASS');
}finally{
 if(app)await app.close();
 if(installed)console.error('Test installation still exists; inspect before rerunning: '+install);
}
