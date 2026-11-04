import {spawn,execFileSync}from'node:child_process';import {chromium}from'playwright';import assert from'node:assert/strict';import fs from'node:fs';import path from'node:path';
const {version}=JSON.parse(fs.readFileSync('package.json','utf8'));
const exe=path.resolve(`release/My-Gateway-${version}-win-x64.exe`);
const child=spawn(exe,['--remote-debugging-port=19379'],{windowsHide:true,stdio:'ignore'});let browser;
try{
 let ready=false;for(let i=0;i<90;i++){try{const r=await fetch('http://127.0.0.1:19379/json/version');if(r.ok){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,500));}assert.ok(ready,'Portable executable did not open debug endpoint');
 browser=await chromium.connectOverCDP('http://127.0.0.1:19379');const pages=browser.contexts().flatMap(c=>c.pages());const page=pages.find(p=>p.url().includes('index.html'))||pages[0];await page.waitForSelector('h1');
 const snap=await page.evaluate(()=>window.gateway.invoke('snapshot'));assert.equal(snap.runtime.running,true);assert.equal(snap.runtime.tray,true);
 // Verify packaged worker can read sessions from inside ASAR; no session content is printed or copied.
 await page.locator('.nav[data-page=sessions]').click();let sessions;
 for(let i=0;i<120;i++){sessions=await page.evaluate(()=>window.gateway.invoke('sessions'));if(!sessions.loading&&sessions.scannedAt)break;await new Promise(r=>setTimeout(r,250));}
 assert.ok(sessions?.scannedAt&&!sessions.error,JSON.stringify({error:sessions?.error,loading:sessions?.loading}));
 await page.locator('.nav[data-page=overview]').click();await page.screenshot({path:'.test-artifacts/portable-desktop.png'});
 fs.writeFileSync('.test-artifacts/portable-smoke.json',JSON.stringify({passed:true,portable:true,gateway:true,tray:true,providers:snap.providers.length,sessionsCount:sessions.sessions.length,sessionGroups:sessions.groups.length,sessionWorker:true,clientConfigsModified:false},null,2));console.log('PORTABLE EXE SMOKE PASS');
}finally{
 if(browser)await browser.close();
 // Kill only descendants of the exact portable bootstrap PID started above. No filesystem operations.
 const ps=`$root=${child.pid}; function Stop-Desc([int]$parent) { Get-CimInstance Win32_Process -Filter "ParentProcessId=$parent" | ForEach-Object { Stop-Desc $_.ProcessId; Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue } }; Stop-Desc $root; Stop-Process -Id $root -Force -ErrorAction SilentlyContinue`;
 execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',ps],{windowsHide:true});
}
