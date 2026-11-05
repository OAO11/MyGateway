// Trusted custom Node module runner. A dedicated process protects UI responsiveness, NOT a malicious-code sandbox.
const {Module}=require('node:module');const path=require('node:path');const crypto=require('node:crypto');
const readline=require("node:readline");
const protocolWrite=process.stdout.write.bind(process.stdout);
const {Console}=require("node:console");global.console=new Console({stdout:process.stderr,stderr:process.stderr});
const parent=null;let initialized=false,server=null,guard=null,ending=false;
const send=value=>{try{protocolWrite(JSON.stringify(value)+"\n");}catch{}};
const stop=()=>{if(ending)return;ending=true;try{guard?.closeAllConnections();guard?.close();server?.closeAllConnections();server?.close();}catch{}setTimeout(()=>process.exit(0),20);};
process.on('uncaughtException',()=>{console.error('脚本发生未捕获异常，实例已停止。');send({type:'fatal',message:'脚本发生未捕获异常'});process.exit(1);});
process.on('unhandledRejection',()=>{console.error('脚本发生未处理异步异常，实例已停止。');send({type:'fatal',message:'脚本发生未处理异步异常'});process.exit(1);});
process.on('disconnect',stop);
async function init(config){
 if(initialized)throw new Error('runner already initialized');initialized=true;
 const http=require('node:http');
 process.env.UPSTREAM_URL=config.upstream;process.env.PORT='0';process.env.MAX_RETRIES=String(config.maxRetries);process.env.RETRY_BASE_DELAY_MS=String(config.baseDelayMs);process.env.RETRY_MAX_DELAY_MS=String(config.maxDelayMs);delete process.env.DEBUG;delete process.env.NODE_OPTIONS;
 const moduleFile=path.join(process.cwd(),'custom-script.cjs');const mod=new Module(moduleFile,module);mod.filename=moduleFile;mod.paths=Module._nodeModulePaths(process.cwd());
 // The parent read the managed script copy, verified exact bytes and approval, then sent this snapshot.
 // Do not re-read a source path here (TOCTOU). The per-provider virtual filename preserves isolated cwd and require.main semantics.
 mod._compile(config.code,moduleFile);
 if(typeof mod.exports?.createProxyServer!=='function')throw new Error('脚本需导出 module.exports.createProxyServer(options)');
 server=await mod.exports.createProxyServer({upstream:config.upstream,maxRetries:config.maxRetries,baseDelayMs:config.baseDelayMs,maxDelayMs:config.maxDelayMs,heartbeatIntervalMs:15000,debug:false,logger:console,provider:{id:config.providerId,name:config.providerName}});
 if(!server||typeof server.listen!=='function'||typeof server.close!=='function'||server.listening)throw new Error('createProxyServer需返回尚未监听的http.Server');
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 const port=server.address().port;
 // Parent-only per-instance ingress. Never forward a raw caller-supplied upstream credential to user code.
 guard=http.createServer((req,res)=>{
  const value=String(req.headers['x-mygateway-instance']||'');const expected=Buffer.from(config.ingressToken),actual=Buffer.from(value);
  if(req.headers.origin||expected.length!==actual.length||!crypto.timingSafeEqual(expected,actual)){res.writeHead(401);res.end('script ingress unauthorized');return;}
  const headers={...req.headers};delete headers['x-mygateway-instance'];
  const out=http.request({hostname:'127.0.0.1',port,path:req.url,method:req.method,headers},up=>{res.writeHead(up.statusCode,up.headers);up.pipe(res);up.on('error',()=>res.destroy());});
  out.on('error',()=>{if(!res.headersSent)res.writeHead(502);res.end('script request failed');});req.on('aborted',()=>out.destroy());res.on('close',()=>out.destroy());req.pipe(out);
 });
 await new Promise((resolve,reject)=>{guard.once('error',reject);guard.listen(0,'127.0.0.1',resolve);});
 send({type:'ready',port:guard.address().port});
 console.log('代理脚本已就绪，实例仅绑定回环地址。');
 // Parent heartbeat also retires an instance if the app is forcibly terminated. User-spawned grandchildren are not claimed supervised.
 let lastSeen=Date.now();setInterval(()=>{if(Date.now()-lastSeen>15000)stop();},3000).unref();heartbeat=()=>lastSeen=Date.now();
}
let heartbeat=()=>{};
const receive=message=>{const data=parent?message.data:message;if(data?.type==='init')init(data).catch(e=>{console.error('脚本启动失败：'+(e.message||'未知错误'));send({type:'fatal',message:'脚本启动失败，请检查接口和运行日志'});stop();});else if(data?.type==='stop')stop();else if(data?.type==='ping')heartbeat();};
const control=readline.createInterface({input:process.stdin,crlfDelay:Infinity});
control.on('line',line=>{try{receive(JSON.parse(line));}catch{stop();}});
control.on('close',stop);
