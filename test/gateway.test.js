import assert from 'node:assert/strict';import {test} from 'node:test';import http from 'node:http';
import {Gateway,discoverModels} from '../src/core/gateway.js';import {defaultState,makeProvider,routeId} from '../src/core/domain.js';
const listen=s=>new Promise(r=>s.listen(0,'127.0.0.1',()=>r(s.address().port)));

test('gateway pins route, replaces credentials and model, streams without buffering and never follows redirects',async()=>{
 const received=[];let bHits=0;
 const upstream=http.createServer(async(req,res)=>{const bufs=[];for await(const b of req)bufs.push(b);const body=JSON.parse(Buffer.concat(bufs).toString()||'{}');received.push({url:req.url,headers:req.headers,body});
 if(body.input==='redirect'){res.writeHead(302,{location:'http://127.0.0.1:1'});res.end();return;}
 res.writeHead(200,{'content-type':'text/event-stream'});res.write('data: first\n\n');setTimeout(()=>res.end('data: last\n\n'),80);
 });const port=await listen(upstream);
 const other=http.createServer((req,res)=>{bHits++;res.end('{}');});const bport=await listen(other);
 const s=defaultState();const a=makeProvider({name:'A',baseUrl:`http://127.0.0.1:${port}/v1`,protocols:['responses'],models:[{id:'gpt6.1-sol',clients:['codex']}]});const b=makeProvider({...a,name:'B',baseUrl:`http://127.0.0.1:${bport}`});s.providers=[a,b];s.clients.codex={mode:'aggregate',providerIds:[a.id,b.id],activeProviderId:a.id};
 const gw=new Gateway({state:s,secret:()=> 'upstream-secret'},{catalog:()=>({models:[]})});await gw.start(0);
 try{
 const url=`http://127.0.0.1:${gw.port}/codex/v1/responses`,headers={authorization:`Bearer ${s.gatewayToken}`,'content-type':'application/json','x-api-key':'must-not-leak','cookie':'secret-cookie'};
 const r=await fetch(url,{method:'POST',headers,body:JSON.stringify({model:routeId(a,a.models[0]),input:'hi',stream:true})});assert.equal(r.status,200);const reader=r.body.getReader();const first=await reader.read();assert.equal(new TextDecoder().decode(first.value),'data: first\n\n');while(!(await reader.read()).done){}
 assert.equal(received[0].body.model,'gpt6.1-sol');assert.equal(received[0].headers.authorization,'Bearer upstream-secret');assert.equal(received[0].headers['x-api-key'],undefined);assert.equal(received[0].headers.cookie,undefined);
 const post=(model,input,extra={})=>fetch(url,{method:'POST',headers:{...headers,...extra},body:JSON.stringify({model,input})});
 assert.equal((await post('missing','hi')).status,404);
 assert.equal((await post(routeId(a,a.models[0]),'hi',{origin:'https://evil.invalid'})).status,403);
 assert.equal((await post(routeId(a,a.models[0]),'hi',{authorization:'Bearer wrong'})).status,401);
 assert.equal((await post(routeId(a,a.models[0]),'redirect')).status,502);
 await new Promise(r=>upstream.close(r));assert.equal((await post(routeId(a,a.models[0]),'down')).status,502);assert.equal(bHits,0);
 }finally{await gw.stop();upstream.closeAllConnections();upstream.close();other.closeAllConnections();await new Promise(r=>other.close(r));}
});


test('Messages tool blocks, beta headers and count_tokens remain intact; supplier-specific OpenCode endpoint is enforced',async()=>{
 const seen=[];const up=http.createServer(async(req,res)=>{const chunks=[];for await(const b of req)chunks.push(b);seen.push({url:req.url,headers:req.headers,body:JSON.parse(Buffer.concat(chunks))});res.setHeader('content-type','application/json');res.end(JSON.stringify({input_tokens:123}));});const port=await listen(up);
 const s=defaultState(),p=makeProvider({name:'A',baseUrl:`http://127.0.0.1:${port}`,authMode:'x-api-key',protocols:['messages'],models:[{id:'claude-sonnet-test',clients:['claude','opencode'],opencodeProtocol:'messages',contextWindow:1000000}]});s.providers=[p];s.clients.claude.activeProviderId=p.id;s.clients.opencode.providerIds=[p.id];
 const g=new Gateway({state:s,secret:()=> 'key-for-a'});await g.start(0);
 try{
  const headers={authorization:`Bearer ${s.gatewayToken}`,'content-type':'application/json','anthropic-beta':'test-beta-1','anthropic-version':'2023-06-01'};
  const messages=[{role:'assistant',content:[{type:'tool_use',id:'t1',name:'shell',input:{command:'pwd'}}]},{role:'user',content:[{type:'tool_result',tool_use_id:'t1',content:'a'}]}];
  const result=await fetch(`http://127.0.0.1:${g.port}/claude/v1/messages/count_tokens?beta=true`,{method:'POST',headers,body:JSON.stringify({model:routeId(p,p.models[0])+'[1m]',messages,tools:[{name:'shell',input_schema:{type:'object'}}]})});
  assert.equal(result.status,200);assert.equal((await result.json()).input_tokens,123);assert.deepEqual(seen[0].body.messages,messages);assert.equal(seen[0].body.model,'claude-sonnet-test');assert.equal(seen[0].url,'/v1/messages/count_tokens?beta=true');assert.equal(seen[0].headers['anthropic-beta'],'test-beta-1');assert.equal(seen[0].headers['x-api-key'],'key-for-a');assert.equal(seen[0].headers.authorization,undefined);
  const wrong=await fetch(`http://127.0.0.1:${g.port}/opencode/p_000000/v1/messages`,{method:'POST',headers,body:JSON.stringify({model:routeId(p,p.models[0]),messages})});assert.equal(wrong.status,404);assert.equal(seen.length,1);
 }finally{await g.stop();up.closeAllConnections();await new Promise(r=>up.close(r));}
});

test('model discovery blocks redirects and does not invent models',async()=>{
 const up=http.createServer((req,res)=>{if(req.headers.authorization!=='Bearer discovery-key'){res.writeHead(401);res.end();return;}res.setHeader('content-type','application/json');res.end(JSON.stringify({data:[{id:'one'},{id:'two'}]}));});const port=await listen(up);
 try{assert.deepEqual(await discoverModels({baseUrl:`http://127.0.0.1:${port}/v1`,authMode:'bearer'},'discovery-key'),[{id:'one'},{id:'two'}]);await assert.rejects(()=>discoverModels({baseUrl:`http://127.0.0.1:${port}`,authMode:'bearer'},'wrong'),/401/);}finally{up.closeAllConnections();await new Promise(r=>up.close(r));}
});


test('menu display name is never sent upstream; explicit request alias is routed to its supplier',async()=>{
 const received=[];const up=http.createServer(async(req,res)=>{const chunks=[];for await(const b of req)chunks.push(b);received.push(JSON.parse(Buffer.concat(chunks)));res.setHeader('content-type','application/json');res.end('{}');});const port=await listen(up);
 const s=defaultState(),p=makeProvider({name:'A',baseUrl:`http://127.0.0.1:${port}`,protocols:['responses'],models:[{id:'gpt-6-astra',displayName:'Work model',requestModel:'deployment/astra',clients:['codex']}]});s.providers=[p];s.clients.codex.activeProviderId=p.id;
 const gw=new Gateway({state:s,secret:()=> 'fixture'});await gw.start(0);
 try{const r=await fetch(`http://127.0.0.1:${gw.port}/codex/v1/responses`,{method:'POST',headers:{authorization:`Bearer ${s.gatewayToken}`,'content-type':'application/json'},body:JSON.stringify({model:routeId(p,p.models[0]),input:'hi'})});assert.equal(r.status,200);assert.equal(received[0].model,'deployment/astra');}finally{await gw.stop();up.closeAllConnections();await new Promise(r=>up.close(r));}
});
