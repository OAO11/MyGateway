import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import http from 'node:http';import {spawn}from'node:child_process';import assert from 'node:assert/strict';
import {defaultState,makeProvider}from'../src/core/domain.js';import {buildClientFiles,clientPaths}from'../src/core/config.js';import {Gateway}from'../src/core/gateway.js';
const verify1m=process.argv.includes('--assert-1m');
const upstreamModel=process.argv.find(x=>x.startsWith('--upstream-model='))?.slice('--upstream-model='.length)||'claude-sonnet-4-6';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mygw-claude-')),seen=[];
const upstream=http.createServer(async(req,res)=>{const chunks=[];for await(const b of req)chunks.push(b);const body=JSON.parse(Buffer.concat(chunks).toString()||'{}');seen.push({url:req.url,model:body.model,authorization:req.headers.authorization});
 if(req.url.startsWith('/v1/messages/count_tokens')){res.setHeader('content-type','application/json');res.end('{"input_tokens":100}');return;}
 if(!req.url.startsWith('/v1/messages')){res.writeHead(404);res.end('{}');return;}
 const message={id:'msg_test_01',type:'message',role:'assistant',model:body.model,content:[{type:'text',text:'LOCAL_TEST_OK'}],stop_reason:'end_turn',stop_sequence:null,usage:{input_tokens:10,output_tokens:5}};
 if(!body.stream){res.setHeader('content-type','application/json');res.end(JSON.stringify(message));return;}
 res.writeHead(200,{'content-type':'text/event-stream'});const event=(type,data)=>res.write(`event: ${type}\ndata: ${JSON.stringify({type,...data})}\n\n`);
 event('message_start',{message:{...message,content:[],stop_reason:null,usage:{input_tokens:10,output_tokens:0}}});event('content_block_start',{index:0,content_block:{type:'text',text:''}});event('content_block_delta',{index:0,delta:{type:'text_delta',text:'LOCAL_TEST_OK'}});event('content_block_stop',{index:0});event('message_delta',{delta:{stop_reason:'end_turn',stop_sequence:null},usage:{output_tokens:5}});event('message_stop',{});res.end();
});await new Promise(r=>upstream.listen(0,'127.0.0.1',r));
const s=defaultState();const p=makeProvider({name:'A',baseUrl:`http://127.0.0.1:${upstream.address().port}`,protocols:['messages'],models:[{id:upstreamModel,clients:['claude'],contextWindow:200000,context1m:verify1m}]});s.providers=[p];s.clients.claude.activeProviderId=p.id;
const gw=new Gateway({state:s,secret:()=> 'local-fixture-key'});await gw.start(0);s.port=gw.port;
const paths=clientPaths({home:dir,env:{}});for(const f of buildClientFiles('claude',s,paths)){fs.mkdirSync(path.dirname(f.path),{recursive:true});fs.writeFileSync(f.path,f.content);}
const env={...process.env,CLAUDE_CONFIG_DIR:path.dirname(paths.claude),HOME:dir,USERPROFILE:dir,CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1',CLAUDE_CODE_DISABLE_1M_CONTEXT:verify1m?'1':'0'};for(const k of Object.keys(env))if(k.startsWith('ANTHROPIC_')||k.startsWith('CLAUDE_CODE_USE_'))delete env[k];
const exe='D:\\software\\nodejs\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe';
let child;
try{
 const result=await new Promise((resolve,reject)=>{
 child=spawn(exe,['-p','Return LOCAL_TEST_OK','--output-format','json','--no-session-persistence','--setting-sources','user','--tools',''],{cwd:dir,env,windowsHide:true,stdio:['ignore','pipe','pipe']});let out='',err='';child.stdout.on('data',b=>out+=b);child.stderr.on('data',b=>err+=b);const timer=setTimeout(()=>{child.kill();reject(new Error('Claude timeout '+out+' '+err));},40000);child.on('error',reject);child.on('exit',code=>{clearTimeout(timer);resolve({code,out,err});});
 });
 assert.equal(result.code,0,JSON.stringify(result));const usage=Object.values(JSON.parse(result.out).modelUsage)[0];assert.equal(usage.contextWindow,verify1m?1000000:200000,JSON.stringify(usage));assert.ok(result.out.includes('LOCAL_TEST_OK'),JSON.stringify(result));assert.ok(seen.some(x=>x.model===upstreamModel&&x.authorization==='Bearer local-fixture-key'));
 fs.mkdirSync('.test-artifacts',{recursive:true});fs.writeFileSync(upstreamModel==='claude-sonnet-4-6'?(verify1m?'.test-artifacts/claude-1m.json':'.test-artifacts/claude-native.json'):`.test-artifacts/claude-custom-${upstreamModel.replace(/[^a-zA-Z0-9_-]/g,'_')}${verify1m?'-1m':''}.json`,JSON.stringify({passed:true,result,requests:seen.map(({authorization,...r})=>r)},null,2));console.log('CLAUDE REAL CLIENT CONTEXT PASS:',upstreamModel,usage.contextWindow,'tokens (local HTTP fixture, not a 1M inference load)');
}finally{child?.kill();await gw.stop();upstream.closeAllConnections();await new Promise(r=>upstream.close(r));}
