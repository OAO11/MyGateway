import http from'node:http';import https from'node:https';import{createHash}from'node:crypto';import{upstreamUrl}from'./domain.js';import{sanitizeLogError,upstreamError}from'./request-log.js';
export function probeProvider(provider,key,{timeoutMs=10000,maxBytes=4*1024*1024}={}){
 const started=performance.now();return new Promise(resolve=>{
  let settled=false,request,timer,httpStatus=null;const finish=(status,extra={})=>{if(settled)return;settled=true;clearTimeout(timer);resolve({status,httpStatus,latencyMs:Math.round(performance.now()-started),checkedAt:new Date().toISOString(),...extra});};
  try{
   const target=upstreamUrl(provider.baseUrl,'models'),headers={accept:'application/json','anthropic-version':'2023-06-01',...(provider.authMode==='x-api-key'?{'x-api-key':key}:{authorization:'Bearer '+key})};
   request=(target.protocol==='https:'?https:http).get(target,{headers},response=>{
    httpStatus=response.statusCode;if(httpStatus>=300&&httpStatus<400){response.resume();finish('error',{error:'HTTP '+httpStatus+'：上游要求重定向，未跟随跳转'});return;}
    const chunks=[];let bytes=0;response.on('data',chunk=>{bytes+=chunk.length;if(bytes>maxBytes){finish('error',{error:'上游模型目录超过读取上限'});response.destroy();request.destroy();}else chunks.push(chunk);});
    response.on('error',()=>finish('error',{error:'读取上游响应失败'}));response.on('aborted',()=>finish('error',{error:'上游响应中断'}));response.on('end',()=>{
     if(settled)return;let body;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{}
     const upstreamDetail=upstreamError(body),redacted=typeof upstreamDetail==='string'&&key?upstreamDetail.split(key).join('[REDACTED]'):upstreamDetail,detail=sanitizeLogError(redacted,[key]);if(httpStatus<200||httpStatus>=300||body?.error){finish('error',{error:'HTTP '+httpStatus+(detail?'：'+detail:'：上游未返回可解析错误说明')});return;}
     const models=Array.isArray(body)?body:body?.data??body?.models;if(!Array.isArray(models)){finish('error',{error:'HTTP '+httpStatus+'：未返回有效的模型目录，请检查地址和接口'});return;}finish('success',{modelCount:models.length,error:null});
    });
   });request.on('error',error=>finish('error',{error:'无法连接上游'+(typeof error.code==='string'?'（'+error.code.replace(/[^A-Z0-9_]/g,'')+'）':'')}));
   timer=setTimeout(()=>{finish('error',{error:'连接测试超时'});request.destroy();},timeoutMs);timer.unref?.();
  }catch{finish('error',{error:'供应商地址或认证配置无效'});request?.destroy();}
 });
}
const revision=provider=>createHash('sha256').update(JSON.stringify([provider.id,provider.baseUrl,provider.authMode,provider.secret])).digest('hex');
export class ProviderChecks{
 constructor({getProviders,getSecret,onChange=()=>{},probe=probeProvider,concurrency=3}){Object.assign(this,{getProviders,getSecret,onChange,probe,concurrency});this.results=new Map();this.jobs=new Map();this.queue=[];this.active=0;}
 snapshot(){const entries=[];for(const [id,item]of this.results){const current=this.getProviders().find(p=>p.id===id);if(current&&revision(current)===item.revision)entries.push([id,item.result]);}return Object.fromEntries(entries);}
 async check(ids){if(!Array.isArray(ids)||!ids.length||ids.length>100||ids.some(id=>typeof id!=='string'))throw new Error('每次请选择 1–100 个供应商');const providers=[...new Set(ids)].map(id=>{const provider=this.getProviders().find(p=>p.id===id);if(!provider)throw new Error('供应商已不存在，请刷新后重试');return structuredClone(provider);});
  for(const provider of providers){const existing=this.jobs.get(provider.id);if(existing&&existing.revision!==revision(provider))throw new Error('该供应商的旧配置仍在测试，请稍后重试');}
  const tasks=providers.map(provider=>{const stamp=revision(provider),existing=this.jobs.get(provider.id);if(existing){if(existing.revision!==stamp)throw new Error('该供应商的旧配置仍在测试，请稍后重试');return existing.promise;}let done;const promise=new Promise(resolve=>done=resolve);this.jobs.set(provider.id,{revision:stamp,promise});this.results.set(provider.id,{revision:stamp,result:{status:'queued',checkedAt:null}});this.queue.push({provider,revision:stamp,done});return promise;});this.onChange();this.drain();return Promise.all(tasks);
 }
 drain(){while(this.active<this.concurrency&&this.queue.length){const job=this.queue.shift();this.active++;this.results.set(job.provider.id,{revision:job.revision,result:{status:'checking',checkedAt:null}});this.onChange();Promise.resolve().then(()=>this.probe(job.provider,this.getSecret(job.provider))).catch(()=>({status:'error',error:'连通性测试失败',httpStatus:null,latencyMs:null,checkedAt:new Date().toISOString()})).then(result=>{const current=this.getProviders().find(p=>p.id===job.provider.id),valid=current&&revision(current)===job.revision;if(valid)this.results.set(job.provider.id,{revision:job.revision,result});else this.results.delete(job.provider.id);job.done(valid?{id:job.provider.id,...result}:{id:job.provider.id,status:'stale'});}).finally(()=>{this.jobs.delete(job.provider.id);this.active--;this.onChange();this.drain();});}}
}
