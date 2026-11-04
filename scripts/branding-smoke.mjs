// Real packaged desktop acceptance. Hooks only observe Tray menu setup before main.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {seedPackagedData} from './packaged-fixture.mjs';
import {launchIsolatedPackaged} from './isolated-packaged-launch.mjs';
const base=path.resolve('.test-artifacts');
const {version}=JSON.parse(fs.readFileSync('package.json','utf8'));
const build=process.env.MY_GATEWAY_BUILD_ROOT||JSON.parse(fs.readFileSync(path.join(base,`publish-v${version}.json`),'utf8')).buildRoot;
const evidence=path.join(base,'branding');fs.mkdirSync(evidence,{recursive:true});
assert.ok(fs.realpathSync(build).toLowerCase().startsWith(base.toLowerCase()+path.sep));
const executablePath=path.join(build,'win-unpacked/My Gateway.exe');
const root=fs.mkdtempSync(path.join(base,'branding-desktop-'));
const home=path.join(root,'clients');
const env={...process.env,APPDATA:path.join(root,'appdata'),LOCALAPPDATA:path.join(root,'local-appdata'),CODEX_HOME:path.join(home,'.codex'),CLAUDE_CONFIG_DIR:path.join(home,'.claude'),OPENCODE_CONFIG:path.join(home,'opencode.json'),OPENCODE_DATA_DIR:path.join(home,'open-data'),XDG_CONFIG_HOME:path.join(home,'.config'),XDG_DATA_HOME:path.join(home,'.local','share'),PI_CODING_AGENT_DIR:path.join(home,'.pi','agent')};
await seedPackagedData(path.dirname(executablePath));
let app;
const errors=[],layouts=[];
try {
 app=await launchIsolatedPackaged({executablePath,env,appData:env.APPDATA,beforeMain:({Tray})=>{
  const original=Tray.prototype.setContextMenu;
  Tray.prototype.setContextMenu=function(menu){globalThis.__brandingTray=this;globalThis.__brandingMenu=menu;return original.call(this,menu);};
 }});
 const page=await app.firstWindow();page.setDefaultTimeout(20000);page.on('pageerror',e=>errors.push(e.message));await page.waitForSelector('#content h1');
 const native=await app.evaluate(({app,nativeImage,screen})=>{
  const path=process.getBuiltinModule('node:path');
  return {packaged:app.isPackaged,version:app.getVersion(),displayScale:screen.getPrimaryDisplay().scaleFactor,icons:['icon.ico','tray.ico'].map(file=>{const img=nativeImage.createFromPath(path.join(app.getAppPath(),'assets',file));return{file,empty:img.isEmpty(),size:img.getSize()};}),tray:{destroyed:globalThis.__brandingTray.isDestroyed(),bounds:globalThis.__brandingTray.getBounds(),clickListeners:globalThis.__brandingTray.listenerCount('click'),doubleClickListeners:globalThis.__brandingTray.listenerCount('double-click'),menu:globalThis.__brandingMenu.items.map(item=>item.label)}};
 });
 assert.ok(native.packaged);assert.equal(native.version,version);assert.ok(native.icons.every(i=>!i.empty));assert.equal(native.tray.destroyed,false);assert.ok(native.tray.clickListeners&&native.tray.doubleClickListeners);assert.ok(native.tray.menu.includes('打开 My Gateway'));
 for(const [width,height,zoom] of [[1260,900,1],[1260,900,1.25],[1500,1000,1.5],[1800,1200,1.75],[2200,1440,2]]){
  await app.evaluate(({BrowserWindow},[width,height,zoom])=>{const win=BrowserWindow.getAllWindows()[0];win.setSize(width,height);win.webContents.setZoomFactor(zoom);win.webContents.setBackgroundThrottling(false);},[width,height,zoom]);
  // Reload at each scale so Chromium selects srcset for a fresh document;
  // webContents.setZoomFactor alone may retain its previous image candidate.
  await page.reload();await page.waitForSelector('#content h1');
  await page.waitForFunction(expected=>Math.abs(devicePixelRatio-expected)<.01,native.displayScale*zoom);
  await page.waitForFunction(()=>{const title=document.querySelector('.window-titlebar img');return [...document.querySelectorAll('.brand-logo,.window-titlebar img')].every(i=>i.complete&&i.naturalWidth)&&Number(title.currentSrc.match(/mark-(\d+)\.png$/)?.[1])>=Math.min(64,16*devicePixelRatio-.01);});
  const layout=await page.evaluate(()=>({dpr:devicePixelRatio,images:[...document.querySelectorAll('.brand-logo,.window-titlebar img')].map(i=>({source:i.currentSrc,natural:i.naturalWidth,width:i.getBoundingClientRect().width,height:i.getBoundingClientRect().height,background:getComputedStyle(i).backgroundImage,shadow:getComputedStyle(i).boxShadow}))}));
  console.log(JSON.stringify({zoom,layout}));
  assert.equal(layout.images.length,2);
  for(const image of layout.images){assert.ok(image.natural>0);assert.ok(Math.abs(image.width-image.height)<.1);assert.equal(image.background,'none');assert.equal(image.shadow,'none');}
  assert.ok(layout.images.find(i=>i.source.endsWith('logo.png')));
  const title=layout.images.find(i=>/mark-\d+\.png$/.test(i.source));assert.ok(title);assert.equal(title.width,16);assert.ok(Number(title.source.match(/mark-(\d+)\.png$/)[1])>=Math.min(64,16*layout.dpr-.01));
  layouts.push({width,height,zoom,...layout});
  if(zoom===1||zoom===1.25)await page.screenshot({path:path.join(root,`desktop-${zoom}.png`)});
 }
 const closeResult=await app.evaluate(({BrowserWindow})=>{const win=BrowserWindow.getAllWindows()[0];win.close();return{destroyed:win.isDestroyed(),visible:win.isVisible(),tray:!globalThis.__brandingTray.isDestroyed()};});
 assert.deepEqual(closeResult,{destroyed:false,visible:false,tray:true});
 const restore=await app.evaluate(({BrowserWindow})=>{globalThis.__brandingTray.emit('click',{},globalThis.__brandingTray.getBounds(),{x:0,y:0});return BrowserWindow.getAllWindows()[0].isVisible();});assert.ok(restore);
 const doubleClick=await app.evaluate(({BrowserWindow})=>{const win=BrowserWindow.getAllWindows()[0];win.hide();globalThis.__brandingTray.emit('double-click',{},globalThis.__brandingTray.getBounds());return win.isVisible();});assert.ok(doubleClick);
 assert.deepEqual(errors,[]);
 const result={passed:true,root,native,layouts,closeResult,clickEventRestores:restore,doubleClickEventRestores:doubleClick,errors,scope:'Real packaged app; native tray lifecycle and registered event handlers. Fresh document loaded at each renderer scale. No physical taskbar click or per-monitor DPI switch simulated.'};
 fs.writeFileSync(path.join(evidence,'desktop-verification.json'),JSON.stringify(result,null,2));
 console.log(JSON.stringify(result,null,2));
}catch(error){console.error('Native display',await app?.evaluate(({screen,BrowserWindow})=>({scale:screen.getPrimaryDisplay().scaleFactor,zoom:BrowserWindow.getAllWindows()[0].webContents.getZoomFactor()})));throw error;}finally{await app?.close();}
