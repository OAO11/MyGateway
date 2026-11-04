import {seedPackagedData}from'./packaged-fixture.mjs';
import {_electron as electron}from'playwright';import assert from'node:assert/strict';import fs from'node:fs';import os from'node:os';import path from'node:path';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mygw-packed-delete-')),claude=path.join(dir,'.claude'),id='019f0000-1111-7222-8333-444444444444';
const project=path.join(claude,'projects','project-a');fs.mkdirSync(project,{recursive:true});const transcript=path.join(project,id+'.jsonl');fs.writeFileSync(transcript,JSON.stringify({type:'user',sessionId:id,cwd:'D:\\Fixture\\A',message:{content:'test only'}}));fs.writeFileSync(path.join(claude,'history.jsonl'),JSON.stringify({sessionId:id,project:'D:\\Fixture\\A',display:'test only'})+'\n');
const executablePath=path.resolve('release/win-unpacked/My Gateway.exe');await seedPackagedData(path.dirname(executablePath));const app=await electron.launch({executablePath,timeout:60000});
try{
 const page=await app.firstWindow();await page.waitForSelector('h1');
 // Load the real shipped deletion worker explicitly with test-only paths. Do not call production deletion on user history.
 const outcome=await app.evaluate(async({app},{root,id})=>{
  const {Worker}=process.getBuiltinModule('worker_threads');const path=process.getBuiltinModule('path');const {pathToFileURL}=process.getBuiltinModule('url');const workerPath=pathToFileURL(path.join(app.getAppPath(),'src/core/session-deletion-worker.js'));
  const paths={claude:path.join(root,'.claude'),codex:path.join(root,'.codex'),opencode:path.join(root,'opencode')},requests=[{client:'claude',id,directoryKey:'d:\\fixture\\a'}];
  const run=data=>new Promise((resolve,reject)=>{const worker=new Worker(workerPath,{workerData:{paths,requests,...data}});worker.on('message',r=>{if(r.progress)return;r.ok?resolve(r.data):reject(new Error(r.error));});worker.once('error',reject);});
  const plan=await run({action:'plan'});return run({action:'delete',expected:plan.token});
 },{root:dir,id});
 assert.equal(outcome.deleted,1);assert.equal(outcome.partial,false);assert.equal(fs.existsSync(transcript),false);assert.equal(fs.readFileSync(path.join(claude,'history.jsonl'),'utf8'),'');
 fs.mkdirSync('.test-artifacts',{recursive:true});fs.writeFileSync('.test-artifacts/packaged-deletion-worker.json',JSON.stringify({passed:true,packaged:true,isolatedFixture:dir,deletedFixture:true,realUserSessionsDeleted:false},null,2));console.log('PACKAGED DELETION WORKER PASS (temporary fixture only)');
}finally{await app.close();}
