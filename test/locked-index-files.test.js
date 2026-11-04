import assert from'node:assert/strict';import {test}from'node:test';import fs from'node:fs';import os from'node:os';import path from'node:path';
import {lockIndexFiles}from'../src/core/locked-index-files.js';
test('shared-index helper holds an exclusive lock, updates without a backup, then releases it',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'gw-index-lock-'));const file=path.join(root,"O'Brien-history.jsonl");fs.writeFileSync(file,'target\nkeep\n');let locks;
 try{
  locks=await lockIndexFiles([{root,path:file}]);assert.equal(locks.contents.get(file),'target\nkeep\n');assert.throws(()=>fs.appendFileSync(file,'concurrent\n'));
  await locks.write([{path:file,content:'keep\n'}]);await locks.release();locks=null;assert.equal(fs.readFileSync(file,'utf8'),'keep\n');fs.appendFileSync(file,'later\n');assert.deepEqual(fs.readdirSync(root),[path.basename(file)]);
 }finally{if(locks)await locks.release();const resolved=fs.realpathSync(root);assert.equal(path.dirname(resolved).toLowerCase(),fs.realpathSync(os.tmpdir()).toLowerCase());assert.ok(path.basename(resolved).startsWith('gw-index-lock-'));fs.rmSync(resolved,{recursive:true,force:true});}
});

test('empty and non-ASCII shared indexes keep bytes correct without shell interpolation',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'gw-index-lock-'));const file=path.join(root,'历史 $() &.jsonl');fs.writeFileSync(file,'');let lock;
 try{lock=await lockIndexFiles([{root,path:file}]);assert.equal(lock.contents.get(file),'');const content='{"sessionId":"other","display":"保留用户内容"}\n';await lock.write([{path:file,content}]);await lock.release();lock=null;assert.equal(fs.readFileSync(file,'utf8'),content);assert.deepEqual(fs.readdirSync(root),[path.basename(file)]);}
 finally{if(lock)await lock.release();const resolved=fs.realpathSync(root);assert.equal(path.dirname(resolved).toLowerCase(),fs.realpathSync(os.tmpdir()).toLowerCase());assert.ok(path.basename(resolved).startsWith('gw-index-lock-'));fs.rmSync(resolved,{recursive:true,force:true});}
});
