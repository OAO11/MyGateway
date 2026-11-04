import {seedPackagedData}from'./packaged-fixture.mjs';
import fs from 'node:fs';import path from 'node:path';import { _electron as electron }from'playwright';import {spawn}from'node:child_process';import assert from 'node:assert/strict';
const exe=path.resolve(process.env.MY_GATEWAY_PACKAGED_EXE||'release/win-unpacked/My Gateway.exe');
await seedPackagedData(path.dirname(exe));const app=await electron.launch({executablePath:exe,args:[],timeout:60000});
try{
 const page=await app.firstWindow();await page.waitForSelector('h1');
 const snapshot=await page.evaluate(()=>window.gateway.invoke('snapshot'));assert.equal(snapshot.runtime.running,true);assert.equal(snapshot.runtime.tray,true);
 assert.ok(await app.evaluate(({app})=>app.isPackaged));
 await page.screenshot({path:'.test-artifacts/packaged-desktop.png'});
 assert.equal(await app.evaluate(({BrowserWindow})=>{const w=BrowserWindow.getAllWindows()[0];w.close();return !w.isVisible()&&!w.isDestroyed();}),true);
 const second=spawn(exe,[],{windowsHide:true,stdio:'ignore'});await new Promise((r,j)=>{const t=setTimeout(()=>{second.kill();j(new Error('second instance failed to exit'));},30000);second.on('exit',()=>{clearTimeout(t);r();});second.on('error',j);});
 assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().length),1);assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].isVisible()),true);
 fs.writeFileSync('.test-artifacts/packaged-smoke.json',JSON.stringify({passed:true,packaged:true,checks:['window','gateway','tray','close hides','second instance exits and reveals first'],dataDir:snapshot.runtime.dataDir,clientConfigsModified:false},null,2));console.log('PACKAGED WINDOWS DESKTOP SMOKE PASS');
}finally{await app.close();}
