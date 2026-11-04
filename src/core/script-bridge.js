import http from'node:http';import https from'node:https';import{randomBytes}from'node:crypto';import{pipeline}from'node:stream';import{upstreamUrl}from'./domain.js';
const endpointSet=new Set(['responses','responses/compact','messages','messages/count_tokens','chat/completions']);
// Each active script owns a different bridge; each call owns an expiring capability. Only this bridge sees the real Key.
export class ScriptBridge{
 constructor({provider,secret,onLog=()=>{}}){this.provider=structuredClone(provider);this.secret=secret;this.onLog=onLog;this.server=null;this.grants=new Map();}
 async start(){if(this.server)return;const s=http.createServer((q,r)=>this.handle(q,r));s.requestTimeout=0;s.headersTimeout=15000;await new Promise((resolve,reject)=>{s.once('error',reject);s.listen(0,'127.0.0.1',resolve);});this.server=s;this.url=`http://127.0.0.1:${s.address().port}`;}
 grant(endpoint,query,{maxAttempts=1}={}){
  if(!this.server||!endpointSet.has(endpoint))throw new Error('脚本上游桥未就绪或端点不允许');
  const ticket=randomBytes(32).toString('hex');const entry={endpoint,query,attempts:0,maxAttempts,active:new Set()};const revoke=()=>{const g=this.grants.get(ticket);if(!g)return;this.grants.delete(ticket);clearTimeout(g.timer);for(const r of g.active)r.destroy();};entry.timer=setTimeout(revoke,30*60*1000);entry.timer.unref();this.grants.set(ticket,entry);return{ticket,revoke};
 }
 handle(req,res){
  const ticket=String(req.headers.authorization||'').replace(/^Bearer /i,'')||String(req.headers['x-api-key']||'');const grant=this.grants.get(ticket);
  let url;try{url=new URL(req.url,this.url);}catch{}
  if(req.headers.origin||req.method!=='POST'||!grant||url?.pathname!==`/v1/${grant.endpoint}`||grant.attempts>=grant.maxAttempts){res.writeHead(403);res.end('script bridge: invalid or exhausted request capability');return;}
  grant.attempts++;const target=upstreamUrl(this.provider.baseUrl,grant.endpoint);target.search=grant.query;
  if(['localhost','127.0.0.1','[::1]'].includes(target.hostname)&&Number(target.port)===Number(new URL(this.url).port)){res.writeHead(502);res.end('script bridge loop refused');return;}
  const headers={'content-type':'application/json',accept:req.headers.accept||'application/json'};if(req.headers['content-length'])headers['content-length']=req.headers['content-length'];
  for(const h of ['anthropic-version','anthropic-beta','openai-beta'])if(req.headers[h])headers[h]=req.headers[h];
  try{const key=this.secret();if(this.provider.authMode==='x-api-key')headers['x-api-key']=key;else headers.authorization=`Bearer ${key}`;}catch{res.writeHead(502);res.end('script bridge credential unavailable');return;}
  const out=(target.protocol==='https:'?https:http).request(target,{method:'POST',headers},up=>{
   if(up.statusCode>=300&&up.statusCode<400){up.resume();res.writeHead(502,{'content-type':'application/json'});res.end('{"error":{"type":"upstream_redirect_blocked","message":"upstream redirect blocked"}}');return;}
   const responseHeaders={};for(const h of ['content-type','content-encoding','content-length','cache-control','retry-after','retry-after-ms','x-ms-retry-after-ms','x-request-id','request-id'])if(up.headers[h])responseHeaders[h]=up.headers[h];
   res.writeHead(up.statusCode,responseHeaders);res.flushHeaders();pipeline(up,res,()=>{});
  });grant.active.add(out);out.once('close',()=>grant.active.delete(out));out.setTimeout(300000,()=>out.destroy(new Error('timeout')));
  out.on('error',()=>{if(!res.headersSent){res.writeHead(502,{'content-type':'application/json'});res.end('{"error":{"message":"script upstream unavailable"}}');}else res.destroy();});
  req.once('aborted',()=>out.destroy());res.once('close',()=>out.destroy());pipeline(req,out,()=>{});
  this.onLog('info',`转发 ${grant.endpoint}，第 ${grant.attempts} 次尝试`);
 }
 async close(){if(!this.server)return;const s=this.server;this.server=null;for(const g of this.grants.values()){clearTimeout(g.timer);for(const r of g.active)r.destroy();}this.grants.clear();s.closeAllConnections();await new Promise(r=>s.close(r));}
}
