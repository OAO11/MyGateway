import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {spawn} from 'node:child_process';
import readline from 'node:readline';
import {defaultState,makeProvider,routeId} from '../src/core/domain.js';
import {buildClientFiles,clientPaths} from '../src/core/config.js';
import {autoCompactionPolicy} from '../src/core/context-compaction.js';
import {Gateway} from '../src/core/gateway.js';
import {codexCatalog} from '../src/core/catalog.js';
import {detectClients} from '../src/core/detect.js';

// Real installed CLIs, synthetic usage counters, LOCAL HTTP only. This is not a 1M inference load.
const client=process.argv.find(x=>x.startsWith('--client='))?.slice(9)||'codex';
const window=Number(process.argv.find(x=>x.startsWith('--window='))?.slice(9)||1000000);
assert.ok(['codex','claude','opencode'].includes(client));assert.ok([1000000,272000,200000,128000].includes(window));
const canonicalEffort=process.argv.includes('--canonical-effort');
const foreignWindow=Number(process.argv.find(x=>x.startsWith('--foreign-window='))?.slice(17)||0);assert.ok(!foreignWindow||(client==='claude'&&foreignWindow>=100000&&foreignWindow<=1000000));
const root=path.resolve('.test-artifacts'),dir=fs.mkdtempSync(path.join(root,`native-compaction-${client}-`));
const targetThreshold=Math.floor(window*.9),requests=[],logs=[];let threshold=targetThreshold,normalCalls=0,summaryCalls=0,titleCalls=0;
const replyText='LOCAL_NATIVE_OK',summaryText='LOCAL_HANDOFF_SUMMARY: Continue the fixture task. No tools ran. All earlier instructions and decisions remain applicable.';
function textContent(body){
 const last=(body.input||body.messages||[]).at(-1);return typeof last==='string'?last:JSON.stringify(last||{});
}
function requestKind(body,url){
 if(url.includes('/compact'))return 'summary';
 const system=typeof body.instructions==='string'?body.instructions:JSON.stringify(body.system||body.messages?.filter(m=>m.role==='system')||[]);
 const text=system+'\n'+textContent(body);
 if(/CONTEXT CHECKPOINT COMPACTION|create a (?:detailed|comprehensive) summary|summari[sz]e (?:the|this) conversation|summary of the conversation|summarizing conversations|generate a detailed summary|context summarization agent|anchored summary/i.test(text))return 'summary';
 if(/(?:generate|create|generating).{0,60}(?:short|concise).{0,40}title|title generator/i.test(text))return 'title';
 return 'normal';
}
const upstream=http.createServer(async(req,res)=>{
 try{
  const chunks=[];for await(const b of req)chunks.push(b);const body=JSON.parse(Buffer.concat(chunks).toString()||'{}');assert.equal(req.headers.authorization,'Bearer LOCAL_FIXTURE_KEY');
  if(req.url.includes('/count_tokens')){res.setHeader('content-type','application/json');res.end('{"input_tokens":100}');return;}
  const kind=requestKind(body,req.url);let inputTokens,text;
  if(kind==='summary'){summaryCalls++;inputTokens=100;text=summaryText;}else if(kind==='title'){titleCalls++;inputTokens=25;text='Fixture Title';}else{normalCalls++;inputTokens=summaryCalls?100:normalCalls===1?threshold-20000:threshold+1000;text=replyText;}
  requests.push({url:req.url,model:body.model,kind,inputTokens,stream:body.stream===true,bytes:Buffer.concat(chunks).length,hasSummary:JSON.stringify(body).includes('LOCAL_HANDOFF_SUMMARY'),last:textContent(body).slice(0,300),system:(typeof body.instructions==='string'?body.instructions:JSON.stringify(body.system||body.messages?.filter(m=>m.role==='system')||[])).slice(0,300)});
  if(req.url.endsWith('/responses/compact')){res.setHeader('content-type','application/json');res.end(JSON.stringify({id:'cmp_fixture',object:'response.compaction',created_at:Math.floor(Date.now()/1000),output:[{type:'message',role:'user',content:[{type:'input_text',text:summaryText}]}],usage:{input_tokens:100,output_tokens:5,total_tokens:105}}));return;}
  if(client==='codex'){
   const item={id:'msg_'+requests.length,type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text,annotations:[]}]};
   const response={id:'resp_'+requests.length,object:'response',status:'completed',model:body.model,output:[item],usage:{input_tokens:inputTokens,output_tokens:5,total_tokens:inputTokens+5,input_tokens_details:{cached_tokens:0},output_tokens_details:{reasoning_tokens:0}}};
   if(!body.stream){res.setHeader('content-type','application/json');res.end(JSON.stringify(response));return;}
   res.writeHead(200,{'content-type':'text/event-stream'});let sequence=0;const event=(type,data)=>res.write(`event: ${type}\ndata: ${JSON.stringify({type,sequence_number:sequence++,...data})}\n\n`);
   event('response.created',{response:{...response,status:'in_progress',output:[]}});event('response.output_item.added',{output_index:0,item:{...item,status:'in_progress',content:[]}});event('response.content_part.added',{item_id:item.id,output_index:0,content_index:0,part:{type:'output_text',text:'',annotations:[]}});event('response.output_text.delta',{item_id:item.id,output_index:0,content_index:0,delta:text});event('response.output_text.done',{item_id:item.id,output_index:0,content_index:0,text});event('response.output_item.done',{output_index:0,item});event('response.completed',{response});res.end();return;
  }
  if(client==='claude'){
   const message={id:'msg_'+requests.length,type:'message',role:'assistant',model:body.model,content:[{type:'text',text}],stop_reason:'end_turn',stop_sequence:null,usage:{input_tokens:inputTokens,output_tokens:5}};
   if(!body.stream){res.setHeader('content-type','application/json');res.end(JSON.stringify(message));return;}
   res.writeHead(200,{'content-type':'text/event-stream'});const event=(type,data)=>res.write(`event: ${type}\ndata: ${JSON.stringify({type,...data})}\n\n`);
   event('message_start',{message:{...message,content:[],stop_reason:null,usage:{input_tokens:inputTokens,output_tokens:0}}});event('content_block_start',{index:0,content_block:{type:'text',text:''}});event('content_block_delta',{index:0,delta:{type:'text_delta',text}});event('content_block_stop',{index:0});event('message_delta',{delta:{stop_reason:'end_turn',stop_sequence:null},usage:{output_tokens:5}});event('message_stop',{});res.end();return;
  }
  const usage={prompt_tokens:inputTokens,completion_tokens:5,total_tokens:inputTokens+5};
  if(!body.stream){res.setHeader('content-type','application/json');res.end(JSON.stringify({id:'chat_'+requests.length,object:'chat.completion',model:body.model,choices:[{index:0,message:{role:'assistant',content:text},finish_reason:'stop'}],usage}));return;}
  res.writeHead(200,{'content-type':'text/event-stream'});const data=obj=>res.write('data: '+JSON.stringify({id:'chat_'+requests.length,object:'chat.completion.chunk',model:body.model,created:Math.floor(Date.now()/1000),...obj})+'\n\n');
  data({choices:[{index:0,delta:{role:'assistant',content:text},finish_reason:null}]});data({choices:[{index:0,delta:{},finish_reason:'stop'}]});data({choices:[],usage});res.end('data: [DONE]\n\n');
 }catch(e){res.writeHead(500);res.end(JSON.stringify({error:{message:e.message}}));}
});await new Promise(r=>upstream.listen(0,'127.0.0.1',r));
const state=defaultState(),modelId=process.argv.find(x=>x.startsWith('--model='))?.slice(8)||(client==='claude'?'claude-sonnet-4-6':'model-fixture');
const provider=makeProvider({name:'Auto fixture',baseUrl:`http://127.0.0.1:${upstream.address().port}`,protocols:[client==='codex'?'responses':client==='claude'?'messages':'chat'],models:[{id:modelId,contextWindow:window===1000000?272000:window,maxOutput:4096,context1m:window===1000000,clients:[client]}]});
state.providers=[provider];state.clients[client].activeProviderId=provider.id;state.clients[client].providerIds=[provider.id];
const gw=new Gateway({state,secret:()=> 'LOCAL_FIXTURE_KEY'},{catalog:codexCatalog,onLog:entry=>logs.push(entry)});await gw.start(0);state.port=gw.port;
const paths=clientPaths({home:dir,env:{}});if(foreignWindow||canonicalEffort){fs.mkdirSync(path.dirname(paths.claude),{recursive:true});fs.writeFileSync(paths.claude,JSON.stringify({modelSettings:{'claude-sonnet-4-6':{...(foreignWindow?{autoCompactWindow:foreignWindow}:{}),effortLevel:'high'}}}));}
for(const f of buildClientFiles(client,state,paths)){fs.mkdirSync(path.dirname(f.path),{recursive:true});fs.writeFileSync(f.path,f.content);}
if(client==='codex')threshold=codexCatalog(state).models[0].auto_compact_token_limit;
else if(client==='claude')threshold=JSON.parse(fs.readFileSync(paths.claude)).modelSettings[routeId(provider,provider.models[0])].autoCompactWindow;
else threshold=JSON.parse(fs.readFileSync(paths.opencode)).provider[`my-gateway-${provider.id}-chat`].models[routeId(provider,provider.models[0])].limit.input;
const env={...process.env,HOME:dir,USERPROFILE:dir,CODEX_HOME:path.dirname(paths.codex),CLAUDE_CONFIG_DIR:path.dirname(paths.claude),OPENCODE_CONFIG:paths.opencode,OPENCODE_DATA_DIR:path.join(dir,'data'),XDG_CONFIG_HOME:path.join(dir,'.config'),XDG_DATA_HOME:path.join(dir,'data'),XDG_CACHE_HOME:path.join(dir,'cache'),XDG_STATE_HOME:path.join(dir,'state'),OPENCODE_DISABLE_AUTOUPDATE:'1',OPENCODE_DISABLE_MODELS_FETCH:'1',OPENCODE_DISABLE_DEFAULT_PLUGINS:'1',CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1'};
for(const key of Object.keys(env))if(key.startsWith('ANTHROPIC_')||key.startsWith('CLAUDE_CODE_USE_')||['OPENAI_API_KEY','OPENCODE_CONFIG_CONTENT','OPENCODE_CONFIG_DIR','CLAUDE_CODE_AUTO_COMPACT_WINDOW','CLAUDE_AUTOCOMPACT_PCT_OVERRIDE','DISABLE_AUTO_COMPACT','DISABLE_COMPACT'].includes(key))delete env[key];
const events=[],turns=[],detected=await detectClients();let child,rl,stderr='',failure=null;
function jsonChild(exe,args){
 child=spawn(exe,args,{cwd:dir,env,windowsHide:true,stdio:['pipe','pipe','pipe']});rl=readline.createInterface({input:child.stdout});const waiters=new Set();
 child.stderr.on('data',b=>stderr+=b);rl.on('line',line=>{let value;try{value=JSON.parse(line);}catch{return;}events.push(value);for(const w of [...waiters])if(w.predicate(value)){waiters.delete(w);clearTimeout(w.timer);w.resolve(value);}});
 child.on('error',e=>{for(const w of waiters){clearTimeout(w.timer);w.reject(e);}waiters.clear();});child.on('exit',code=>{for(const w of waiters){clearTimeout(w.timer);w.reject(new Error(`CLI exit ${code}: ${stderr.slice(-1500)}`));}waiters.clear();});
 const wait=predicate=>new Promise((resolve,reject)=>{const w={predicate,resolve,reject,timer:setTimeout(()=>{waiters.delete(w);reject(new Error('CLI timeout: '+stderr.slice(-1500)));},60000)};waiters.add(w);});
 const send=value=>child.stdin.write(JSON.stringify(value)+'\n');const rpc=async value=>{const pending=wait(m=>m.id===value.id);send(value);const response=await pending;if(response.error)throw new Error(JSON.stringify(response.error));return response.result;};return {wait,send,rpc};
}
async function command(exe,args){
 return await new Promise((resolve,reject)=>{const c=spawn(exe,args,{cwd:dir,env,windowsHide:true,stdio:['ignore','pipe','pipe']});child=c;let out='',err='';c.stdout.on('data',b=>out+=b);c.stderr.on('data',b=>err+=b);const timer=setTimeout(()=>{c.kill();reject(new Error('CLI command timeout '+err.slice(-1000)));},90000);c.on('error',e=>{clearTimeout(timer);reject(e);});c.on('exit',code=>{clearTimeout(timer);stderr+=err;if(code)reject(new Error(`CLI command exit ${code}: ${err}\n${out}`));else resolve(out);});});
}
try{
 if(client==='codex'){
  const proc=jsonChild('cmd.exe',['/d','/s','/c','codex.cmd app-server --stdio --strict-config']);
  await proc.rpc({id:1,method:'initialize',params:{clientInfo:{name:'mygw_auto_check',version:'0.2.9'},capabilities:{experimentalApi:true}}});proc.send({method:'initialized',params:{}});
  const thread=await proc.rpc({id:2,method:'thread/start',params:{model:routeId(provider,provider.models[0]),cwd:dir,approvalPolicy:'never',sandbox:'read-only'}});
  for(let i=0;i<4;i++){const done=proc.wait(m=>m.method==='turn/completed');await proc.rpc({id:3+i,method:'turn/start',params:{threadId:thread.thread.id,input:[{type:'text',text:`Return ${replyText}. Do not use tools. Fixture turn ${i+1}.`}]}});const result=await done;assert.equal(result.params.turn.error,null,JSON.stringify(result));turns.push({turn:i+1,summaryCalls,normalCalls});}
  assert.ok(events.some(m=>m.method==='thread/tokenUsage/updated'&&m.params.tokenUsage.modelContextWindow===window),'Codex did not report the configured full context window');
  assert.ok(events.some(m=>/compacted/i.test(m.method||'')||/context.?compaction/i.test(JSON.stringify(m.params?.item||{}))),'No native Codex compaction event');
 }else if(client==='claude'){
  const exe=path.join(path.dirname(detected.claude.path),'node_modules','@anthropic-ai','claude-code','bin','claude.exe');
  const proc=jsonChild(exe,['-p','--input-format','stream-json','--output-format','stream-json','--verbose','--no-session-persistence','--setting-sources','user','--tools','']);
  for(let i=0;i<4;i++){const done=proc.wait(m=>m.type==='result');proc.send({type:'user',message:{role:'user',content:`Return ${replyText}. Fixture turn ${i+1}.`}});const result=await done;assert.equal(result.is_error,false,JSON.stringify(result));turns.push({turn:i+1,summaryCalls,normalCalls,modelUsage:result.modelUsage});}
  const reported=Object.values(turns[0].modelUsage)[0]?.contextWindow;assert.equal(reported,modelId==='claude-sonnet-4-6'&&window<1000000?200000:window,'Claude did not load its declared/native window');
  assert.ok(events.some(m=>m.type==='system'&&m.subtype==='compact_boundary'),'No native Claude compact_boundary event');
 }else{
  const exe=path.join(path.dirname(detected.opencode.path),'node_modules','opencode-ai','bin','opencode.exe'),chosen=`my-gateway-${provider.id}-chat/${routeId(provider,provider.models[0])}`;
  const config=JSON.parse(fs.readFileSync(paths.opencode));config.small_model=chosen;fs.writeFileSync(paths.opencode,JSON.stringify(config));
  let session;
  const effective=JSON.parse(await command(exe,['debug','config']));assert.equal(effective.compaction.auto,true);assert.equal(effective.compaction.reserved,0);assert.equal(effective.compaction.buffer,undefined);fs.writeFileSync(path.join(dir,'effective-config.json'),JSON.stringify(effective,null,2));
  for(let i=0;i<4;i++){const out=await command(exe,['run','--format','json','--model',chosen,...(session?['--session',session]:[]),`Return ${replyText}. Fixture turn ${i+1}.`]);const current=out.split(/\r?\n/).flatMap(line=>{try{return[JSON.parse(line)];}catch{return[];}});events.push(...current);session||=current.find(m=>m.sessionID)?.sessionID;assert.ok(session,'No OpenCode session ID');assert.ok(current.some(m=>m.type==='text'&&m.part?.text.includes(replyText)),out);turns.push({turn:i+1,summaryCalls,normalCalls});}
  const exported=JSON.parse(await command(exe,['export',session]));fs.writeFileSync(path.join(dir,'session-export.json'),JSON.stringify(exported,null,2));
  assert.ok(JSON.stringify(exported).includes('"compaction"'),'No native OpenCode compaction record');
 }
 assert.equal(turns[0].summaryCalls,0,'Compacted before the below-threshold first turn');assert.equal(requests.slice(0,requests.findIndex(r=>r.kind==='summary')).filter(r=>r.kind==='normal').length,2,'Native compaction did not occur after the threshold crossing');assert.equal(summaryCalls,1,'Expected exactly one native summary');assert.ok(requests.some(r=>r.kind==='normal'&&r.hasSummary),'No continuation carried the summary forward');assert.ok(normalCalls>=3,'The original task did not continue after compaction');
 assert.ok(requests.every(r=>r.model===modelId),'Route changed upstream model');
 console.log(`${client.toUpperCase()} AUTO COMPACTION PASS (${window} window, ${threshold} target; synthetic usage, local upstream).`);
}catch(e){failure=e;console.error(e.message);}
finally{
 child?.stdin?.end();if(child?.exitCode===null){await Promise.race([new Promise(r=>child.once('exit',r)),new Promise(r=>setTimeout(r,2000))]);if(child.exitCode===null)child.kill();}rl?.close();
 await gw.stop();upstream.closeAllConnections();await new Promise(r=>upstream.close(r));
 const result={passed:!failure,client,foreignWindow,canonicalEffort,version:detected[client]?.version,configuredPolicy:autoCompactionPolicy(provider.models[0]),actualConfiguredThreshold:threshold,fixtureDir:dir,validation:'Real CLI auto-compaction with synthetic usage counters and local summary responses; not a full-window inference test.',normalCalls,summaryCalls,titleCalls,turns,requests,events,logs,stderr,error:failure?.message};
 fs.writeFileSync(path.join(root,`auto-compaction-${client}-${window}${foreignWindow?'-foreign-'+foreignWindow:canonicalEffort?'-canonical-effort':''}.json`),JSON.stringify(result,null,2));
}
if(failure)throw failure;
