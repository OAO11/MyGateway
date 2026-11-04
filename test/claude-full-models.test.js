import assert from 'node:assert/strict';import {test}from'node:test';import http from'node:http';import fs from'node:fs';import os from'node:os';import path from'node:path';
import {defaultState,makeProvider,mergeDiscoveredModels,routeId,resolveRoute,routesFor}from'../src/core/domain.js';
import {providerClientStatus,clientReadiness}from'../src/core/client-readiness.js';
import {buildClientFiles,clientPaths}from'../src/core/config.js';import {Gateway}from'../src/core/gateway.js';
const ids=['gpt-6-astra','claude-sonnet-5','qwen3-coder-plus','deployment/custom','gpt6.1-sol'];
const make=(name='A',protocols=['messages'])=>makeProvider({name,baseUrl:'https://upstream.invalid',protocols,models:ids.map(id=>({id,clients:['claude']}))});
const listen=s=>new Promise(r=>s.listen(0,'127.0.0.1',()=>r(s.address().port)));

test('Claude accepts all upstream IDs with Messages without renaming or vendor filtering',()=>{
 const discovered=mergeDiscoveredModels([],ids.map(id=>({id})));assert.deepEqual(discovered.map(m=>m.id),ids);
 const p=make();assert.deepEqual(p.models.map(m=>m.requestModel),ids);
 assert.equal(providerClientStatus(p,'claude').candidateCount,ids.length);assert.equal(providerClientStatus(p,'claude').selectedCount,ids.length);
 const s=defaultState();s.providers=[p];s.clients.claude.activeProviderId=p.id;s.runtime={running:true};s.clientsDetected={claude:{installed:true,version:'2.1.309'}};
 assert.equal(clientReadiness(s,'claude').canSync,true);assert.equal(clientReadiness(s,'claude').routeCount,ids.length);
 for(const m of p.models)assert.equal(resolveRoute(s,'claude',routeId(p,m),'messages').model.requestModel,m.id);
});
test('full discovery availability does not bypass required Messages protocol',()=>{
 const inventory=make('A',['responses','chat']);const state=defaultState();state.providers=[inventory];state.clients.claude.activeProviderId=inventory.id;assert.equal(routesFor(state,'claude').length,0);
 const p=makeProvider({name:'A',baseUrl:'https://upstream.invalid',protocols:['responses'],models:ids.map(id=>({id,clients:[]}))});
 const status=providerClientStatus(p,'claude');assert.equal(status.candidateCount,ids.length);assert.equal(status.reason,'protocol_missing');assert.equal(status.selectable,false);
});
test('Claude config includes every selected model identity with per-supplier labels, direct or aggregate',()=>{
 const s=defaultState(),a=make('A'),b=make('B');s.providers=[a,b];s.clients.claude={mode:'aggregate',providerIds:[a.id,b.id],activeProviderId:a.id};
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gw-full-list-'));try{
  const paths=clientPaths({home:dir,env:{}});const config=JSON.parse(buildClientFiles('claude',s,paths)[0].content);
  assert.equal(config.modelPicker.options.length,ids.length*2);
  assert.equal(config.modelPicker.options[0].model,routeId(a,a.models[0]));assert.equal(config.modelPicker.options[0].label,'gpt-6-astra(A)');
  assert.equal(config.modelPicker.options[ids.length].label,'gpt-6-astra(B)');assert.equal(config.env.CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY,'0');
  s.clients.claude.mode='direct';assert.equal(JSON.parse(buildClientFiles('claude',s,paths)[0].content).modelPicker.options.length,ids.length);
 }finally{const resolved=fs.realpathSync(dir);assert.equal(path.dirname(resolved).toLowerCase(),fs.realpathSync(os.tmpdir()).toLowerCase());assert.ok(path.basename(resolved).startsWith('gw-full-list-'));fs.rmSync(resolved,{recursive:true,force:true});}
});
test('non-Claude model routes original Messages to exactly the selected upstream without conversion or fallback',async()=>{
 const s=defaultState(),a=make(),b=make('B');
 const seen=[];let bHits=0;
 const up=http.createServer(async(req,res)=>{const chunks=[];for await(const b of req)chunks.push(b);const body=JSON.parse(Buffer.concat(chunks));seen.push({url:req.url,body,auth:req.headers.authorization});
  if(body.max_tokens===1){res.writeHead(400,{'content-type':'application/json'});res.end('{"error":{"message":"model does not support Messages"}}');return;}
  res.writeHead(200,{'content-type':'text/event-stream'});res.end('event: message_stop\ndata: {"type":"message_stop"}\n\n');
 });const port=await listen(up);const other=http.createServer((req,res)=>{bHits++;res.end('{}');});const bport=await listen(other);
 a.baseUrl=`http://127.0.0.1:${port}/v1`;b.baseUrl=`http://127.0.0.1:${bport}/v1`;s.providers=[a,b];s.clients.claude={mode:'aggregate',providerIds:[a.id,b.id],activeProviderId:a.id};const gateway=new Gateway({state:s,secret:()=> 'fixture-key'});await gateway.start(0);
 const messages=[{role:'user',content:'test'}],headers={authorization:`Bearer ${s.gatewayToken}`,'content-type':'application/json'};
 try{
  const url=`http://127.0.0.1:${gateway.port}/claude/v1/messages`;
  const r=await fetch(url,{method:'POST',headers,body:JSON.stringify({model:routeId(a,a.models[0]),messages,max_tokens:5,stream:true})});assert.equal(r.status,200);assert.ok((await r.text()).includes('message_stop'));
  assert.equal(seen[0].body.model,'gpt-6-astra');assert.equal(seen[0].url,'/v1/messages');assert.deepEqual(seen[0].body.messages,messages);assert.equal(seen[0].auth,'Bearer fixture-key');
  const failure=await fetch(url,{method:'POST',headers,body:JSON.stringify({model:routeId(a,a.models[0]),messages,max_tokens:1})});assert.equal(failure.status,400);assert.ok((await failure.text()).includes('does not support Messages'));assert.equal(bHits,0);
  assert.throws(()=>resolveRoute(s,'claude',routeId(a,a.models[0]),'responses'),/协议/);
  s.clients.claude.mode='direct';assert.throws(()=>resolveRoute(s,'claude',routeId(b,b.models[0]),'messages'),/不可用/);
 }finally{await gateway.stop();up.closeAllConnections();other.closeAllConnections();await Promise.all([new Promise(r=>up.close(r)),new Promise(r=>other.close(r))]);}
});
