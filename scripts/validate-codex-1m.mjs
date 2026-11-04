import assert from 'node:assert/strict';import fs from'node:fs';import os from'node:os';import path from'node:path';import http from'node:http';import {spawn}from'node:child_process';import readline from'node:readline';
import {defaultState,makeProvider}from'../src/core/domain.js';import {buildClientFiles,clientPaths}from'../src/core/config.js';import {Gateway}from'../src/core/gateway.js';
const reasoningMode=process.argv.find(x=>x.startsWith('--reasoning='))?.split('=')[1]||'max';
const expectedEffort=reasoningMode==='off'?undefined:reasoningMode;
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mygw-codex-1m-')),seen=[];
const upstream=http.createServer(async(req,res)=>{
 const chunks=[];for await(const b of req)chunks.push(b);const body=JSON.parse(Buffer.concat(chunks).toString()||'{}');seen.push({path:req.url,model:body.model,reasoningEffort:body.reasoning?.effort});
 if(!req.url.startsWith('/v1/responses')){res.writeHead(404);res.end('{}');return;}
 const item={id:'msg_fixture',type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'LOCAL_CODEX_OK',annotations:[]}]};
 const response={id:'resp_fixture',object:'response',status:'completed',model:body.model,output:[item],usage:{input_tokens:100,output_tokens:5,total_tokens:105,input_tokens_details:{cached_tokens:0},output_tokens_details:{reasoning_tokens:0}}};
 res.writeHead(200,{'content-type':'text/event-stream'});let sequence=0;
 const event=(type,data)=>res.write(`event: ${type}\ndata: ${JSON.stringify({type,sequence_number:sequence++,...data})}\n\n`);
 event('response.created',{response:{...response,status:'in_progress',output:[]}});
 event('response.output_item.added',{output_index:0,item:{...item,status:'in_progress',content:[]}});
 event('response.content_part.added',{item_id:item.id,output_index:0,content_index:0,part:{type:'output_text',text:'',annotations:[]}});
 event('response.output_text.delta',{item_id:item.id,output_index:0,content_index:0,delta:'LOCAL_CODEX_OK'});
 event('response.output_text.done',{item_id:item.id,output_index:0,content_index:0,text:'LOCAL_CODEX_OK'});
 event('response.output_item.done',{output_index:0,item});event('response.completed',{response});res.end();
});await new Promise(r=>upstream.listen(0,'127.0.0.1',r));
const s=defaultState(),p=makeProvider({name:'A',baseUrl:`http://127.0.0.1:${upstream.address().port}`,protocols:['responses'],models:[{id:'gpt-5.2',clients:['codex'],context1m:true,reasoningLevels:reasoningMode==='off'?[]:reasoningMode==='none'?['none','high']:['high','max'],reasoningDefault:reasoningMode==='off'?'auto':reasoningMode}]});s.providers=[p];s.clients.codex.activeProviderId=p.id;
const gw=new Gateway({state:s,secret:()=> 'fixture-key'});await gw.start(0);s.port=gw.port;
const paths=clientPaths({home:dir,env:{}});for(const f of buildClientFiles('codex',s,paths)){fs.mkdirSync(path.dirname(f.path),{recursive:true});fs.writeFileSync(f.path,f.content);}
const child=spawn('cmd.exe',['/d','/s','/c','codex.cmd app-server --stdio --strict-config'],{cwd:dir,env:{...process.env,CODEX_HOME:path.dirname(paths.codex)},windowsHide:true,stdio:['pipe','pipe','pipe']});const rl=readline.createInterface({input:child.stdout});let stderr='';child.stderr.on('data',b=>stderr+=b);const notifications=[];
const send=x=>child.stdin.write(JSON.stringify(x)+'\n');
try{
 await new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>reject(new Error('Codex 1M timeout '+JSON.stringify(notifications.slice(-5))+' '+stderr)),30000);
  child.on('exit',code=>{clearTimeout(timer);reject(new Error(`Codex exit ${code} ${stderr}`));});
  rl.on('line',line=>{let m;try{m=JSON.parse(line);}catch{return;}if(m.error){clearTimeout(timer);reject(new Error(JSON.stringify(m)));return;}
   if(m.id===1){send({method:'initialized',params:{}});send({id:2,method:'thread/start',params:{model:`${p.id}/gpt-5.2`,cwd:dir,approvalPolicy:'never',sandbox:'read-only'}});}
   if(m.id===2)send({id:3,method:'turn/start',params:{threadId:m.result.thread.id,input:[{type:'text',text:'Return LOCAL_CODEX_OK. Do not use any tools.'}]}});
   if(m.method)notifications.push(m);
   if(m.method==='turn/completed'){clearTimeout(timer);if(m.params.turn.error)reject(new Error(JSON.stringify(m.params.turn.error)));else resolve();}
  });
  send({id:1,method:'initialize',params:{clientInfo:{name:'mygw_1m_check',version:'0.1.2'},capabilities:{experimentalApi:true}}});
 });
 const tokenEvent=notifications.find(x=>x.method==='thread/tokenUsage/updated');assert.ok(tokenEvent,'No token usage notification');
 const window=tokenEvent.params.tokenUsage.modelContextWindow;assert.equal(window,1000000,JSON.stringify(tokenEvent));
 assert.ok(seen.some(x=>x.model==='gpt-5.2'&&x.reasoningEffort===expectedEffort),JSON.stringify(seen));fs.mkdirSync('.test-artifacts',{recursive:true});fs.writeFileSync(reasoningMode==='max'?'.test-artifacts/codex-1m.json':`.test-artifacts/codex-reasoning-${reasoningMode}.json`,JSON.stringify({passed:true,reportedWindow:window,configuredWindow:1000000,tokenEvent,requests:seen,stderr},null,2));console.log('CODEX REAL CLIENT 1M CONTEXT PASS:',window,'reported usable tokens; reasoning:',reasoningMode);
}finally{child.stdin.end();rl.close();setTimeout(()=>child.exitCode===null&&child.kill(),1000).unref();await gw.stop();upstream.closeAllConnections();await new Promise(r=>upstream.close(r));}
