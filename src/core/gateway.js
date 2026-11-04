import{reasoningFromRequest,sanitizeLogError}from'./request-log.js';
import http from 'node:http';
import https from 'node:https';
import { timingSafeEqual,randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream';
import { fail, upstreamUrl, resolveRoute, routesFor } from './domain.js';
import {observeUsage} from './usage-parser.js';

function authHeaders(provider,key){return provider.authMode==='x-api-key'?{'x-api-key':key}:{authorization:`Bearer ${key}`};}
export async function discoverModels(provider,key){
 const data=await readRemote(upstreamUrl(provider.baseUrl,'models'),authHeaders(provider,key));
 const items=Array.isArray(data)?data:data.data||data.models;
 if(!Array.isArray(items))throw fail('上游未返回 data/models 数组，请手动添加模型');
 // Never silently truncate a paginated catalog.
 if(data.has_more)throw fail('上游模型目录分页，初版不能完整导入；请手动添加或使用非分页目录');
 return items;
}
function readRemote(url,headers){return new Promise((resolve,reject)=>{
 const req=(url.protocol==='https:'?https:http).get(url,{headers:{...headers,'accept':'application/json','anthropic-version':'2023-06-01'},timeout:15000},res=>{
  if(res.statusCode<200||res.statusCode>=300){res.resume();reject(fail(`上游模型发现返回 HTTP ${res.statusCode}，未自动跟随重定向`));return;}
  let size=0;const chunks=[];res.on('data',b=>{size+=b.length;if(size>4*1024*1024){res.destroy();reject(fail('上游模型列表超过 4 MiB'));}else chunks.push(b);});
  res.on('error',()=>reject(fail('读取上游目录失败')));res.on('end',()=>{try{resolve(JSON.parse(Buffer.concat(chunks).toString()));}catch{reject(fail('上游返回的不是 JSON 模型列表'));}});
 });req.on('timeout',()=>req.destroy());req.on('error',()=>reject(fail('无法连接上游，请检查地址、网络与 Key')));
});}
const equal=(a,b)=>{const x=Buffer.from(a||''),y=Buffer.from(b||'');return x.length===y.length&&timingSafeEqual(x,y);};
const json=(res,status,value)=>{res.writeHead(status,{'content-type':'application/json; charset=utf-8'});res.end(JSON.stringify(value));};
function readBody(req){return new Promise((resolve,reject)=>{const bufs=[];let n=0;req.on('data',b=>{n+=b.length;if(n>64*1024*1024){reject(fail('请求超过初版 64 MiB 限制',413));req.destroy();}else bufs.push(b);});req.on('end',()=>{try{resolve(JSON.parse(Buffer.concat(bufs).toString()));}catch{reject(fail('请求必须是 JSON'));}});req.on('error',reject);req.on('aborted',()=>reject(fail('客户端取消请求',499)));});}
export class Gateway {
 constructor(store,{catalog,onLog=()=>{},scriptRuntime=null}={}){this.store=store;this.catalog=catalog;this.scriptRuntime=scriptRuntime;this.onLog=onLog;this.server=null;this.pending=new Set();this.pendingLogs=new Set();this.draining=new Set();}
 async listen(port){
  const server=http.createServer((req,res)=>this.handle(req,res));server.requestTimeout=0;server.headersTimeout=15000;
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',()=>{server.removeListener('error',reject);resolve();});});return server;
 }
 async start(port=this.store.state.port){if(this.server)return;this.server=await this.listen(port);this.port=this.server.address().port;this.scriptRuntime?.reconcile(true).catch(()=>{});}
 async rebind(port,persist=()=>{}){
  if(this.server&&this.port===port){await persist();return;}const next=await this.listen(port);
  try{await persist();}catch(error){await new Promise(resolve=>next.close(resolve));throw error;}
  const prior=this.server;this.server=next;this.port=next.address().port;
  if(prior){this.draining.add(prior);prior.close(()=>this.draining.delete(prior));prior.closeIdleConnections();}
  this.scriptRuntime?.reconcile(true).catch(()=>{});
 }
 async stop(){const servers=[...this.draining,...(this.server?[this.server]:[])];this.server=null;this.draining.clear();for(const request of this.pending)request.destroy();await Promise.all(servers.map(server=>new Promise(resolve=>{server.closeAllConnections();server.close(()=>resolve());})));await this.scriptRuntime?.close();await Promise.allSettled([...this.pendingLogs]);}
 async handle(req,res){
  const startedAt=Date.now(),clock=performance.now();let row,client,endpoint,protocol,body,observer,outgoing,allowed=false,finalized=false,outcome=null,streaming=false,scriptRoute=null,reasoningEffort=null,upstreamStatus=null,errorMessage=null;const logSecrets=[this.store.state.gatewayToken];
  const controller=new AbortController();
  const elapsed=()=>Math.max(0,performance.now()-clock);
  const finish=()=>{
   if(finalized)return;finalized=true;scriptRoute?.release();controller.abort();if(!allowed)return;
   const durationMs=elapsed(),status=res.writableFinished?res.statusCode:(outcome==='interrupted'?502:outcome==='network_error'?502:499);
   const record=(async()=>{
    const usage=await(observer||observeUsage(protocol,{})).finish();
    let result=outcome||(res.writableFinished?(status>=400?'http_error':'success'):'cancelled');
    if(result==='success'&&usage.streamError)result='stream_error';
    if(result==='success'&&streaming&&observer?.isSse&&!usage.terminal){result='interrupted';usage.note||='incomplete_stream';}
    if(streaming&&observer?.isSse&&!usage.terminal&&usage.totalTokens!==null){usage.totalTokens=null;usage.usageState='partial';usage.note||='incomplete_stream';}
    const entry={id:randomUUID(),startedAt,time:new Date(startedAt).toISOString(),client,providerId:row?.provider.id||'',provider:row?.provider.name||'未路由',model:row?.model.id||(typeof body?.model==='string'?body.model:'未知模型'),endpoint,status,outcome:result,durationMs,ms:durationMs,streaming,...usage,reasoningEffort,upstreamStatus,errorMessage:result==='success'?null:sanitizeLogError(usage.errorMessage||errorMessage||({cancelled:'客户端已取消请求',interrupted:'上游响应未完整结束',stream_error:'上游返回流内错误'}[result])||(upstreamStatus?`HTTP ${upstreamStatus}（上游未返回可解析错误说明）`:null),logSecrets),usageNote:usage.note};
    delete entry.note;delete entry.terminal;delete entry.streamError;
    try{await this.onLog(entry);}catch{/* Logging failures must not change inference responses. The desktop reports its storage error. */}
   })();this.pendingLogs.add(record);record.then(()=>this.pendingLogs.delete(record),()=>this.pendingLogs.delete(record));
  };
  res.once('finish',finish);res.once('close',()=>{finish();outgoing?.destroy();});
  try{
   if(req.headers.origin)throw fail('不允许浏览器跨源访问网关',403);
   const token=req.headers.authorization?.replace(/^Bearer /i,'')||req.headers['x-api-key'];
   if(!equal(token,this.store.state.gatewayToken))throw fail('本地网关凭据无效',401);
   const u=new URL(req.url,'http://127.0.0.1');
   const m=u.pathname.match(/^\/(codex|claude|pi)\/v1\/(.+)$/)||u.pathname.match(/^\/(opencode)\/(p_[a-f0-9]+)\/v1\/(.+)$/);
   if(!m)throw fail('不支持的网关路径',404);
   client=m[1];const pid=client==='opencode'?m[2]:undefined;endpoint=client==='opencode'?m[3]:m[2];
   if(req.method==='GET'&&endpoint==='models'){
    if(client==='codex'){const result=this.catalog(this.store.state);if(Buffer.byteLength(JSON.stringify(result))>1024*1024)throw fail('Codex 模型目录超过 1 MiB，请减少所选模型');return json(res,200,result);}
    return json(res,200,{object:'list',data:routesFor(this.store.state,client,pid).map(r=>({id:r.id,object:'model',display_name:r.label,description:`固定路由到 ${r.provider.name}`})),has_more:false});
   }
   protocol=endpoint==='responses'||endpoint==='responses/compact'?'responses':endpoint==='messages'||endpoint==='messages/count_tokens'?'messages':endpoint==='chat/completions'?'chat':null;
   if(req.method!=='POST'||!protocol)throw fail('此接口不在初版原生转发范围内',404);
   allowed=endpoint!=='messages/count_tokens';
   body=await readBody(req);reasoningEffort=reasoningFromRequest(body,protocol);streaming=body?.stream===true;row=resolveRoute(this.store.state,client,body.model,protocol,pid);
   let scripted;try{scripted=this.scriptRuntime?.registry.binding(row.provider.id);}catch(e){throw fail(e.message||'脚本配置未确认',503);}
   if(body.previous_response_id&&!scripted)throw fail('初版不支持服务端 previous_response_id 状态续接，请使用完整会话请求',400);
   body.model=row.model.requestModel||row.model.id;
   let target=upstreamUrl(row.provider.baseUrl,endpoint);target.search=u.search;
   if(['localhost','127.0.0.1','[::1]'].includes(target.hostname)&&Number(target.port)===this.port)throw fail('上游地址指向网关自身，已拒绝循环请求');
   if(scripted){try{scriptRoute=await this.scriptRuntime.forRequest(row.provider,endpoint,u.search,controller.signal);if(!scriptRoute)throw new Error('脚本绑定已变化');target=scriptRoute.target;}catch(e){throw fail(e.message||'供应商脚本不可用',503);}}
   if(res.destroyed||controller.signal.aborted){scriptRoute?.release();return;}
   const payload=Buffer.from(JSON.stringify(body)),providerKey=this.store.secret(row.provider);logSecrets.push(providerKey);
   const headers={'content-type':'application/json','content-length':payload.length,accept:req.headers.accept||'application/json',...(scriptRoute?scriptRoute.headers:authHeaders(row.provider,providerKey))};
   for(const h of ['anthropic-version','anthropic-beta','openai-beta'])if(req.headers[h])headers[h]=req.headers[h];
   for(const name of['authorization','x-api-key'])if(typeof headers[name]==='string')logSecrets.push(headers[name],headers[name].replace(/^Bearer /i,''));
   if(protocol==='messages'&&!headers['anthropic-version'])headers['anthropic-version']='2023-06-01';
   outgoing=(target.protocol==='https:'?https:http).request(target,{method:'POST',headers},up=>{
    upstreamStatus=up.statusCode;
    if(up.statusCode>=300&&up.statusCode<400){errorMessage='上游返回重定向，已阻止凭据外发';outcome='http_error';up.resume();json(res,502,{error:{type:'upstream_redirect_blocked',message:'上游返回重定向，已阻止凭据外发'}});outgoing.destroy();return;}
    if(allowed){observer=observeUsage(protocol,up.headers,{captureError:up.statusCode>=400,secrets:logSecrets});streaming=streaming||observer.isSse;up.on('data',chunk=>observer.push(chunk,elapsed()));}
    up.once('aborted',()=>{if(!finalized){outcome='interrupted';errorMessage='上游响应中断';}});up.once('error',()=>{if(!finalized){outcome='interrupted';errorMessage='读取上游响应失败';}});
    const responseHeaders={};for(const h of ['content-type','content-encoding','cache-control','retry-after','x-request-id','request-id'])if(up.headers[h])responseHeaders[h]=up.headers[h];
    res.writeHead(up.statusCode,responseHeaders);res.flushHeaders();
    // Observe bytes without buffering/re-encoding the client stream. Native pipeline/backpressure remains intact.
    pipeline(up,res,()=>{});
   });
   this.pending.add(outgoing);
   outgoing.setTimeout(300000,()=>{outcome='network_error';errorMessage='上游连接空闲超时';outgoing.destroy(new Error('timeout'));});
   outgoing.on('error',e=>{if(!outcome)outcome='network_error';errorMessage||='上游连接失败'+(typeof e.code==='string'?`（${e.code}）`:'');if(!res.headersSent)json(res,502,{error:{type:'upstream_unavailable',message:'上游连接失败或空闲超时；未切换供应商'}});else res.destroy();});
   outgoing.on('close',()=>this.pending.delete(outgoing));outgoing.end(payload);
  }catch(e){outcome=e.status===499?'cancelled':'rejected';errorMessage=e.status?e.message:'网关内部错误';if(!res.headersSent&&!res.destroyed)json(res,e.status||500,{error:{type:'gateway_error',message:e.status?e.message:'网关内部错误'}});else finish();}
 }
}
