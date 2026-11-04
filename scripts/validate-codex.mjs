import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import {spawn} from 'node:child_process';import readline from 'node:readline';import assert from 'node:assert/strict';
import {defaultState,makeProvider}from'../src/core/domain.js';import {buildClientFiles,clientPaths}from'../src/core/config.js';
const reasoningCheck=process.argv.includes('--assert-reasoning');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mygw-codex-'));const paths=clientPaths({home:dir,env:{}}),s=defaultState();
const p=makeProvider({name:'A',baseUrl:'http://127.0.0.1:1',protocols:['responses'],models:[{id:'gpt6.1-sol',clients:['codex'],...(reasoningCheck?{reasoningLevels:['high','xhigh','max','ultra'],reasoningDefault:'max'}:{})},{id:'gpt5.6-sol',clients:['codex'],contextWindow:1000000,...(reasoningCheck?{reasoningLevels:['none','high'],reasoningDefault:'none'}:{})}]});s.providers.push(p);s.clients.codex.activeProviderId=p.id;
for(const f of buildClientFiles('codex',s,paths)){fs.mkdirSync(path.dirname(f.path),{recursive:true});fs.writeFileSync(f.path,f.content);}
const cmd=process.platform==='win32'?'cmd.exe':'codex';const args=process.platform==='win32'?['/d','/s','/c','codex.cmd app-server --stdio --strict-config']:['app-server','--stdio','--strict-config'];
const child=spawn(cmd,args,{env:{...process.env,CODEX_HOME:path.dirname(paths.codex)},windowsHide:true,stdio:['pipe','pipe','pipe']});let stderr='';child.stderr.on('data',b=>stderr+=b);const rl=readline.createInterface({input:child.stdout});
const send=x=>child.stdin.write(JSON.stringify(x)+'\n');
try{
 const rows=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('Codex catalog validation timeout '+stderr.slice(-5000))),20000);child.on('exit',code=>{clearTimeout(timer);reject(new Error(`Codex exited ${code}: ${stderr}`));});
 rl.on('line',line=>{let msg;try{msg=JSON.parse(line);}catch{return;}if(msg.error){clearTimeout(timer);reject(new Error(JSON.stringify(msg.error)));return;}if(msg.id===1){send({method:'initialized',params:{}});send({id:2,method:'model/list',params:{includeHidden:false}});}if(msg.id===2){clearTimeout(timer);resolve(msg.result.data);}});
 send({id:1,method:'initialize',params:{clientInfo:{name:'my_gateway_validation',title:'My Gateway Validation',version:'0.1.0'},capabilities:{experimentalApi:true}}});
 });
 assert.deepEqual(rows.map(r=>r.displayName),['gpt6.1-sol(A)','gpt5.6-sol(A)']);assert.ok(rows.every(r=>r.id.includes(p.id)));
 if(reasoningCheck){assert.equal(rows[0].defaultReasoningEffort,'max');assert.deepEqual(rows[0].supportedReasoningEfforts.map(r=>r.reasoningEffort),['high','xhigh','max','ultra']);assert.equal(rows[1].defaultReasoningEffort,'none');}
 fs.mkdirSync('.test-artifacts',{recursive:true});fs.writeFileSync(reasoningCheck?'.test-artifacts/codex-reasoning.json':'.test-artifacts/codex-catalog.json',JSON.stringify({passed:true,rows,stderr},null,2));console.log('CODEX REAL CLIENT CATALOG PASS',rows.map(r=>r.displayName));
}finally{child.stdin.end();rl.close();setTimeout(()=>{if(child.exitCode===null)child.kill();},1500).unref();}
