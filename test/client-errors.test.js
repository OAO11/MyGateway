import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {clientFailureText,clientProcessFailure,decodeClientOutput} from '../src/core/client-errors.js';
import {detectClients} from '../src/core/detect.js';
import {clientVersionProblem} from '../src/core/client-versions.js';
import {ClientUpdates} from '../src/core/client-updates.js';

test('failure output retains causes and exit/signal details without guessing a network error',()=>{
 const reason='此版本的 claude.exe 与正在运行的 Windows 版本不兼容。';
 const text=clientProcessFailure({file:'D:/fixture/claude.exe',stderr:reason,stdout:'正在安装',exitCode:216,env:{}});
 for(const value of [reason,'退出码 216','D:/fixture/claude.exe','正在安装'])assert.ok(text.includes(value),value);
 assert.ok(!text.includes('请检查网络后重试'));
 const cause=clientFailureText(new Error('fetch failed',{cause:Object.assign(new Error('getaddrinfo ENOTFOUND registry.npmjs.org'),{code:'ENOTFOUND'})}),{env:{}});assert.match(cause,/fetch failed/);assert.match(cause,/ENOTFOUND/);
 assert.match(clientProcessFailure({signal:'SIGTERM',env:{}}),/终止信号 SIGTERM/);
});
test('failure output removes terminal controls and credentials while retaining the actual error',()=>{
 const output='\x1b[31mEPERM: access denied\x1b[0m\x00\nAuthorization: Bearer fixture-bearer-token\n_authToken=fixture-npm-token\nhttps://alice:password@registry.test/pkg?token=query-secret\nhttps://host.test/?key=query-secret\n'+encodeURIComponent('env/secret-value')+'\n'+'env/secret-value';
 const clean=clientFailureText(output,{env:{ANTHROPIC_AUTH_TOKEN:'env/secret-value'}});assert.match(clean,/EPERM: access denied/);assert.match(clean,/已隐藏/);
 for(const hidden of ['\x1b','\x00','fixture-bearer-token','fixture-npm-token','alice:password','query-secret','env/secret-value','env%2Fsecret-value'])assert.ok(!clean.includes(hidden),hidden);
});
test('long process output remains bounded with explicit omission and keeps both ends',()=>{
 const clean=clientFailureText('开始\n'+'x'.repeat(30000)+'\n最终错误 EBUSY',{env:{},limit:600});assert.ok(clean.length<=600);assert.ok(clean.startsWith('开始'));assert.ok(clean.endsWith('最终错误 EBUSY'));assert.match(clean,/已省略/);
});
test('UTF-8 and localized Windows GBK output decode without losing Chinese errors or split characters',()=>{
 const utf8=Buffer.from('中文错误','utf8');assert.equal(decodeClientOutput(utf8),'中文错误');assert.equal(decodeClientOutput(Buffer.from('b4cbb0e6b1be','hex')),'此版本');assert.equal(decodeClientOutput(utf8.subarray(1),{trimmedStart:true}),'文错误');const gbk=Buffer.from('b4cbb0e6b1be','hex'),failure=clientProcessFailure({error:Object.assign(new Error('Command failed\n'+gbk.toString('utf8')),{code:216}),stderr:gbk,exitCode:216,env:{}});assert.ok(failure.includes('此版本'));assert.ok(!failure.includes('�')); 
});
test('a failed version launch keeps Windows stderr, blocks configuration and remains visible in update checks',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cli-version-failure-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));fs.writeFileSync(path.join(dir,'claude.cmd'),'fixture');
 const reason='此版本的 claude.exe 与正在运行的 Windows 版本不兼容。';
 const result=await detectClients({PATH:dir},{platform:'win32',execFile:(cmd,args,options,done)=>{assert.equal(options.encoding,'buffer');done(Object.assign(new Error('Command failed'),{code:216}),Buffer.from(''),Buffer.from(reason));}});
 assert.equal(result.claude.installed,true);assert.equal(result.claude.version,'版本检测失败');assert.match(result.claude.error,/Windows 版本不兼容/);assert.match(result.claude.error,/退出码 216/);assert.equal(clientVersionProblem('claude',result.claude),result.claude.error);
 let calls=0;const updates=new ClientUpdates({latest:async()=>{calls++;throw new Error('must not check an unlaunchable CLI');},installation:()=>({supported:false})});await updates.check(result);assert.equal(calls,0);assert.equal(updates.snapshot().claude.status,'check-error');assert.match(updates.snapshot().claude.error,/Windows 版本不兼容/);
});
test('a launcher without a version number preserves its diagnostic output instead of hiding it',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cli-version-output-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));fs.writeFileSync(path.join(dir,'claude.cmd'),'fixture');
 const result=await detectClients({PATH:dir},{platform:'win32',execFile:(cmd,args,options,done)=>done(null,Buffer.from('launcher could not locate its runtime'))});assert.equal(result.claude.version,'版本未知');assert.match(result.claude.error,/launcher could not locate its runtime/);
});
