import{fileURLToPath}from'node:url';import path from'node:path';import{fork}from'node:child_process';import{randomBytes,randomUUID,createHash}from'node:crypto';import{ScriptBridge}from'./script-bridge.js';import{ScriptOutput}from'./script-output.js';import{scriptFingerprint}from'./script-registry.js';import{routesFor,CLIENTS}from'./domain.js';import{createRequire}from'node:module';
const require=createRequire(import.meta.url),{ensureDirectory,safePath}=require('../desktop/storage.cjs');
export const SCRIPT_HOST=fileURLToPath(new URL('../desktop/script-host.cjs',import.meta.url));
export function scriptEnvironment(workspace,base=process.env){const allowed=['SystemRoot','WINDIR','ComSpec','SystemDrive','PATHEXT','PATH','Path','USERPROFILE','HOME','APPDATA','LOCALAPPDATA'];const env={};for(const k of allowed)if(base[k])env[k]=base[k];env.TEMP=workspace;env.TMP=workspace;env.NODE_ENV='production';return env;}
export function nodeScriptLauncher(file,options){const child=fork(file,[],{cwd:options.cwd,env:options.env,execArgv:[],stdio:['ignore','pipe','pipe','ipc'],windowsHide:true});return child;}
const signature=(script,provider)=>createHash('sha256').update(scriptFingerprint(script)+'|'+provider.id+'|'+provider.baseUrl+'|'+provider.authMode+'|'+provider.secret).digest('hex');
export class ScriptRuntime{
 constructor({dataRoot,registry,getState,getSecret,launch=nodeScriptLauncher,onLog=()=>{},onChange=()=>{},startTimeoutMs=15000}){this.dataRoot=dataRoot;this.registry=registry;this.getState=getState;this.getSecret=getSecret;this.launch=launch;this.onLog=onLog;this.onChange=onChange;this.startTimeoutMs=startTimeoutMs;this.instances=new Map();this.starts=new Map();this.paused=new Set();this.running=false;this.serial=Promise.resolve();}
 log(instance,level,message){this.onLog({time:Date.now(),runId:instance.runId,scriptId:instance.script.id,scriptName:instance.script.name,providerId:instance.provider.id,provider:instance.provider.name,level,message});}
 notify(){this.onChange();}
 snapshot(){return[...this.instances.values()].map(i=>({providerId:i.provider.id,provider:i.provider.name,scriptId:i.script.id,scriptName:i.script.name,status:i.status,error:i.error||'',runId:i.runId,pid:i.child?.pid??null,port:i.port??null,startedAt:i.startedAt}));}
 selected(){return new Set(CLIENTS.flatMap(c=>routesFor(this.getState(),c).map(r=>r.provider.id)));}
 reconcile(active=this.running){this.running=active;this.serial=this.serial.catch(()=>{}).then(async()=>{const selected=this.selected();for(const[id,instance]of this.instances){let script=null;try{script=this.registry.binding(id);}catch{}const provider=this.getState().providers.find(p=>p.id===id);if(!active||!selected.has(id)||!script||!provider||instance.signature!==signature(script,provider))await this.stopInstance(instance,'配置变更或供应商停止');}
  if(active){const starts=[];for(const id of selected){if(this.paused.has(id))continue;const provider=this.getState().providers.find(p=>p.id===id);let script;try{script=this.registry.binding(id);}catch{continue;}if(script&&!this.instances.has(id))starts.push(()=>this.startInstance(script,provider).catch(()=>{}));}for(let n=0;n<starts.length;n+=4)await Promise.all(starts.slice(n,n+4).map(start=>start()));}
 });return this.serial;}
 startInstance(script,provider){
  const prior=this.starts.get(provider.id)||Promise.resolve();
  const task=prior.catch(()=>{}).then(()=>this.createInstance(script,provider));this.starts.set(provider.id,task);
  const clear=()=>{if(this.starts.get(provider.id)===task)this.starts.delete(provider.id);};task.then(clear,clear);return task;
 }
 async createInstance(script,provider){
  if(!this.running||this.paused.has(provider.id))throw new Error('脚本已停止或暂停');
  const current=this.getState().providers.find(p=>p.id===provider.id),binding=this.registry.binding(provider.id);
  if(!current||!this.selected().has(provider.id)||!binding||signature(binding,current)!==signature(script,provider))throw new Error('供应商或脚本已变化，未启动旧配置');
  const existing=this.instances.get(provider.id);if(existing){if(existing.signature===signature(script,provider)&&existing.status==='running')return existing;if(existing.signature===signature(script,provider)&&existing.status==='starting')return existing.ready;if(existing.signature===signature(script,provider)&&existing.status==='error')throw new Error(existing.error||'脚本已退出，请手动重启');await this.stopInstance(existing,'重建实例');}
  const i={script:structuredClone(script),provider:structuredClone(provider),signature:signature(script,provider),status:'starting',error:'',runId:randomUUID(),startedAt:Date.now(),child:null,port:null,bridge:null,ending:false};this.instances.set(provider.id,i);this.notify();this.log(i,'info','开始启动供应商独立脚本实例');
  i.ready=(async()=>{let timer;
   try{
    const workRoot=path.resolve(this.dataRoot,'scripts','work'),workspace=path.resolve(workRoot,provider.id);if(path.dirname(workspace)!==workRoot)throw new Error('脚本工作目录越界');ensureDirectory(workspace);safePath(workspace);
    i.ingressToken=randomBytes(32).toString('hex');i.recentTickets=[];i.bridge=new ScriptBridge({provider,secret:()=>this.getSecret(i.provider),onLog:(level,line)=>this.log(i,level,line)});await i.bridge.start();if(i.ending||!this.running)throw new Error('脚本启动已取消');
    const child=this.launch(SCRIPT_HOST,{cwd:workspace,env:scriptEnvironment(workspace)});i.child=child;
    const sensitive=()=>{const values=[i.ingressToken,...i.bridge.grants.keys(),...i.recentTickets];try{values.push(this.getState().gatewayToken,this.getSecret(i.provider));for(const p of this.getState().providers)values.push(this.getSecret(p));}catch{}return values;};
    i.output=new ScriptOutput({secrets:sensitive,onLine:(level,line)=>this.log(i,level,line)});child.stdout?.on('data',b=>i.output.push('stdout',b));child.stderr?.on('data',b=>i.output.push('stderr',b));
    await new Promise((resolve,reject)=>{
     i.cancelStart=()=>reject(new Error('脚本启动已停止'));
     timer=setTimeout(()=>reject(new Error('脚本启动超时，需导出未监听的createProxyServer')),this.startTimeoutMs);
     child.on('message',message=>{if(message?.type==='ready'){if(!Number.isInteger(message.port)||message.port<1||message.port>65535){reject(new Error('脚本就绪端口无效'));return;}i.port=message.port;resolve();}else if(message?.type==='fatal'){reject(new Error('脚本运行失败，请查看日志'));}});
     child.once('error',()=>reject(new Error('无法启动脚本子进程')));
     child.once('exit',code=>{i.exited=true;i.output.flush();clearInterval(i.beat);if(!i.ending){i.status='error';i.error=`脚本进程已退出（${code??'异常'}），请求未绕过脚本`;this.log(i,'error',i.error);i.bridge.close().catch(()=>{});this.notify();}reject(new Error(i.error||'脚本已停止'));});
     const send=message=>child.postMessage?child.postMessage(message):child.send(message);
     send({type:'init',code:script.code,upstream:i.bridge.url,ingressToken:i.ingressToken,providerId:provider.id,providerName:provider.name,maxRetries:script.maxRetries,baseDelayMs:script.baseDelayMs,maxDelayMs:script.maxDelayMs});
     i.beat=setInterval(()=>{try{send({type:'ping'});}catch{}},3000);i.beat.unref?.();
    });clearTimeout(timer);
    if(i.ending)throw new Error('脚本启动已取消');i.status='running';this.log(i,'info','脚本已就绪；后续请求固定转发到当前供应商');this.notify();return i;
   }catch(e){clearTimeout(timer);i.status='error';i.error=e.message;clearInterval(i.beat);i.child?.kill();await i.bridge?.close();this.log(i,'error',e.message);this.notify();throw e;}
  })();return i.ready;
 }
 stopInstance(i,reason='停止脚本'){
  if(i.stopPromise)return i.stopPromise;
  i.ending=true;i.cancelStart?.();clearInterval(i.beat);i.status='stopping';this.notify();
  i.stopPromise=(async()=>{
   await i.bridge?.close();
   if(i.child&&!i.exited){await new Promise((resolve,reject)=>{
    let done=false;const finish=()=>{if(done)return;done=true;clearTimeout(soft);clearTimeout(hard);resolve();};
    const soft=setTimeout(()=>{try{i.child.kill();}catch{}},1200),hard=setTimeout(()=>{if(done)return;done=true;clearTimeout(soft);i.status='error';i.error='脚本停止尚未确认，请重试；上游票据已撤销';this.log(i,'error',i.error);this.notify();reject(new Error(i.error));},4000);
    i.child.once('exit',finish);try{if(i.child.postMessage)i.child.postMessage({type:'stop'});else if(i.child.connected)i.child.send({type:'stop'});else if(i.exited)finish();else i.child.kill();}catch{try{i.child.kill();}catch{}}
   });}
   i.output?.flush();if(this.instances.get(i.provider.id)===i)this.instances.delete(i.provider.id);this.log(i,'info',reason);this.notify();
  })();return i.stopPromise;
 }
 async pause(providerId){this.paused.add(providerId);const i=this.instances.get(providerId);if(i)await this.stopInstance(i,'用户手动停止实例；该供应商新请求将拒绝，直到重启');this.notify();}
 async restart(providerId){this.paused.delete(providerId);const i=this.instances.get(providerId);if(i)await this.stopInstance(i,'用户重启实例');if(!this.running)throw new Error('请先启动网关');const p=this.getState().providers.find(p=>p.id===providerId);if(!p||!this.selected().has(providerId))throw new Error('供应商未启用或未被CLI选中');const s=this.registry.binding(providerId);if(!s)throw new Error('供应商未绑定启用脚本');return this.startInstance(s,p).then(()=>({restarted:true}));}
 async forRequest(provider,endpoint,query,signal){const script=this.registry.binding(provider.id);if(!script)return null;if(!this.running)throw new Error('脚本网关已停止');if(this.paused.has(provider.id))throw new Error('此供应商脚本已手动停止，请重启脚本；未绕过');if(signal?.aborted)throw new Error('请求已取消');const i=await this.startInstance(script,provider);const latest=this.getState().providers.find(p=>p.id===provider.id),binding=this.registry.binding(provider.id);if(!latest||!this.selected().has(provider.id)||!binding||i.signature!==signature(binding,latest))throw new Error('供应商或脚本配置已变化，请重新请求');if(signal?.aborted||!this.running||i.ending)throw new Error('请求或脚本已停止');const grant=i.bridge.grant(endpoint,query,{maxAttempts:endpoint==='responses'?script.maxRetries+1:1});i.recentTickets.push(grant.ticket);if(i.recentTickets.length>1000)i.recentTickets.shift();const target=new URL(`/v1/${endpoint}`,`http://127.0.0.1:${i.port}`);target.search=query;const revoke=()=>grant.revoke();signal?.addEventListener('abort',revoke,{once:true});return{target,headers:{authorization:`Bearer ${grant.ticket}`,'x-mygateway-instance':i.ingressToken},scriptId:script.id,release:()=>{signal?.removeEventListener('abort',revoke);grant.revoke();}};}
 async close(){this.running=false;await Promise.all([...this.instances.values()].map(i=>this.stopInstance(i,'网关退出，已停止自有脚本实例')));await this.serial.catch(()=>{});await Promise.allSettled([...this.starts.values()]);await Promise.all([...this.instances.values()].map(i=>this.stopInstance(i,'网关退出，已停止自有脚本实例')));}
}
