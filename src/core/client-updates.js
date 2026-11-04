import fs from 'node:fs';import path from 'node:path';import {spawn} from 'node:child_process';
import {detectClients} from './detect.js';
import {clientFailureText,clientProcessFailure,decodeClientOutput} from './client-errors.js';
import {CLIENT_PACKAGES,CLIENT_REGISTRY}from'./client-registry.js';
export {CLIENT_PACKAGES}from'./client-registry.js';
export const allowedPackage=(client,pkg)=>[CLIENT_PACKAGES[client],...(CLIENT_REGISTRY[client]?.legacyPackages||[])].includes(pkg);
const versionPattern=/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
export function compareVersions(a,b){if(!versionPattern.test(a)||!versionPattern.test(b))throw new Error('无法确认稳定版本号');const aa=a.split('.').map(Number),bb=b.split('.').map(Number);for(let i=0;i<3;i++)if(aa[i]!==bb[i])return aa[i]<bb[i]?-1:1;return 0;}
const previewPattern=/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
export function validClientVersion(client,version){return typeof version==='string'&&version.length<100&&(versionPattern.test(version)||!!CLIENT_REGISTRY[client]?.preview&&previewPattern.test(version)&&!version.split('-').slice(1).join('-').split('.').some(p=>/^0\d+$/.test(p)));}
export function compareClientVersions(client,a,b){
 if(!validClientVersion(client,a)||!validClientVersion(client,b))throw new Error('无法确认客户端版本号');
 const [aa,ap]=a.split(/-(.*)/s),[bb,bp]=b.split(/-(.*)/s),base=compareVersions(aa,bb);if(base)return base;if(ap===bp)return 0;if(!ap)return 1;if(!bp)return -1;
 const x=ap.split('.'),y=bp.split('.');for(let i=0;i<Math.max(x.length,y.length);i++){if(x[i]===y[i])continue;if(x[i]===undefined)return -1;if(y[i]===undefined)return 1;const xn=/^\d+$/.test(x[i]),yn=/^\d+$/.test(y[i]);if(xn!==yn)return xn?-1:1;if(xn)return BigInt(x[i])<BigInt(y[i])?-1:1;return x[i]<y[i]?-1:1;}return 0;
}
export async function fetchLatestVersion(client,{fetchImpl=fetch,packageName=CLIENT_PACKAGES[client]}={}){
 const pkg=packageName;if(!CLIENT_PACKAGES[client]||!allowedPackage(client,pkg))throw new Error('未知客户端或发布渠道');const response=await fetchImpl('https://registry.npmjs.org/'+encodeURIComponent(pkg)+'/latest',{signal:AbortSignal.timeout(15000),redirect:'error',headers:{accept:'application/json'}});
 if(!response.ok)throw new Error(`官方版本检查失败（HTTP ${response.status}），可稍后重试`);
 const parts=[];let bytes=0;for await(const part of response.body){bytes+=part.length;if(bytes>1024*1024)throw new Error('官方版本响应过大');parts.push(part);}const data=JSON.parse(Buffer.concat(parts).toString());
 if(data.name!==pkg||!validClientVersion(client,data.version))throw new Error('官方版本数据无效，未执行更新');return data.version;
}
export function npmTool(env){
 for(const dir of (env.PATH||env.Path||'').split(path.delimiter).filter(Boolean)){
  const file=path.join(dir,process.platform==='win32'?'node.exe':'node'),cli=path.join(dir,'node_modules','npm','bin','npm-cli.js');if(fs.existsSync(file)&&fs.existsSync(cli))return{file,args:[cli]};
 }return null;
}
const samePath=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
export function officialRegistryArgs(pkg){return ['--registry','https://registry.npmjs.org',...(pkg?.startsWith('@')?['--'+pkg.split('/')[0]+':registry=https://registry.npmjs.org']:[])];}
export function installationInfo(client,info,{env=process.env}={}){
 const pkg=CLIENT_PACKAGES[client];if(!pkg||!info?.installed||!info.path)return{supported:false,reason:'未检测到客户端安装'};
 const prefix=path.dirname(path.resolve(info.path)),manual={supported:false,method:'unmanaged',label:'未确认 npm 安装',reason:'未确认当前 npm 安装，无法在此更新'};
 for(const candidate of [pkg,...(CLIENT_REGISTRY[client]?.legacyPackages||[])])try{
  const packageDir=path.join(prefix,'node_modules',candidate);
  const metadata=JSON.parse(fs.readFileSync(path.join(packageDir,'package.json'),'utf8')),entry=typeof metadata.bin==='string'?metadata.bin:metadata.bin?.[CLIENT_REGISTRY[client].command];
  const real=fs.realpathSync(packageDir),entryPath=typeof entry==='string'?path.resolve(packageDir,entry):'';if(metadata.name!==candidate||!entryPath.startsWith(path.resolve(packageDir)+path.sep)||real.toLowerCase().includes(`${path.sep}.pnpm${path.sep}`)||!fs.existsSync(path.join(packageDir,entry)))return manual;
  // Refuse package-manager links: updating that prefix could replace a different installation.
  if(!samePath(real,path.join(fs.realpathSync(prefix),'node_modules',candidate))||!fs.realpathSync(entryPath).toLowerCase().startsWith((real+path.sep).toLowerCase())||fs.lstatSync(info.path).isSymbolicLink()||fs.lstatSync(packageDir).isSymbolicLink()||!/\.(?:cmd|ps1|bat)$/i.test(info.path))return manual;
  const shim=fs.readFileSync(info.path,'utf8').replaceAll('\\','/').toLowerCase(),target=('node_modules/'+candidate+'/'+path.relative(packageDir,entryPath)).replaceAll('\\','/').toLowerCase();if(shim.length>65536||!shim.includes(target))continue;
  const tool=npmTool(env);if(!tool)return{...manual,reason:'未找到 Node.js 和 npm，无法更新当前 npm 安装'};return{supported:true,method:'npm',label:'npm',prefix,packageName:candidate,...tool};
 }catch{}
 return manual;
}
export function updateArguments(plan,version,client){
 if(!validClientVersion(client,version)||!CLIENT_PACKAGES[client])throw new Error('更新目标版本无效');
 if(plan.method==='npm'&&!allowedPackage(client,plan.packageName||CLIENT_PACKAGES[client]))throw new Error('更新发布渠道无效');
 if(plan.method==='npm')return[...plan.args,'install','--global','--prefix',plan.prefix,...officialRegistryArgs(plan.packageName||CLIENT_PACKAGES[client]),'--no-fund','--no-audit','--no-update-notifier',(plan.packageName||CLIENT_PACKAGES[client])+'@'+version];
 throw new Error('仅支持更新已确认的 npm 安装');
}
export function runClientUpdate(plan,version,client,options={}){return runClientCommand(plan,updateArguments(plan,version,client),options);}
export async function runClientCommand(plan,args,{timeoutMs=10*60*1000,action='客户端更新',env:processEnv=process.env}={}){
 return new Promise((resolve,reject)=>{
  const env={...processEnv,DISABLE_AUTOUPDATER:'1',OPENCODE_DISABLE_AUTOUPDATE:'1',npm_config_update_notifier:'false'};
  const child=spawn(plan.file,args,{windowsHide:true,shell:false,stdio:['ignore','pipe','pipe'],env});let stdout=Buffer.alloc(0),stderr=Buffer.alloc(0),outTrimmed=false,errTrimmed=false,timedOut=false,settled=false;
  child.stdout.on('data',part=>{const next=Buffer.concat([stdout,part]);outTrimmed||=next.length>32768;stdout=next.subarray(-32768);});
  child.stderr.on('data',part=>{const next=Buffer.concat([stderr,part]);errTrimmed||=next.length>32768;stderr=next.subarray(-32768);});
  const fail=details=>{if(settled)return;settled=true;clearTimeout(timer);reject(new Error(clientProcessFailure({action,file:plan.file,stdout:(outTrimmed?'…前部输出已省略…\n':'')+decodeClientOutput(stdout,{trimmedStart:outTrimmed}),stderr:(errTrimmed?'…前部输出已省略…\n':'')+decodeClientOutput(stderr,{trimmedStart:errTrimmed}),timedOut,env,...details})));};
  const timer=setTimeout(()=>{timedOut=true;if(process.platform==='win32'&&child.pid)spawn('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'}).on('error',()=>child.kill());else child.kill();},timeoutMs);
  child.once('error',error=>fail({error}));
  child.once('close',(code,signal)=>{if(settled)return;if(timedOut||code!==0)fail({exitCode:code,signal});else{settled=true;clearTimeout(timer);resolve();}});
 });
}
export class ClientUpdates{
 constructor({detect=detectClients,latest=fetchLatestVersion,installation=installationInfo,run=runClientUpdate,onChange=()=>{}}={}){Object.assign(this,{detect,latest,installation,run,onChange});this.states={};this.checking=null;this.updating=false;this.batch=null;}
 snapshot(){return structuredClone(this.states);}
 async check(detected){
  if(this.updating)return this.snapshot();while(this.checking){await this.checking;if(!detected||this.updating)return this.snapshot();}
  this.checking=(async()=>{const infos=detected||await this.detect();await Promise.all(Object.keys(CLIENT_PACKAGES).map(async client=>{
   const info=infos[client];if(!info?.installed){this.states[client]={status:'missing',currentVersion:info?.version||'未安装',canUpdate:false};this.onChange();return;}
   const install=this.installation(client,info);this.states[client]={status:'checking',currentVersion:info.version,path:info.path,canUpdate:install.supported,method:install.label,reason:install.reason,packageName:install.packageName||CLIENT_PACKAGES[client]};this.onChange();
   try{if(info.error)throw new Error(info.error);const latestVersion=await this.latest(client,{packageName:install.packageName||CLIENT_PACKAGES[client]}),comparison=compareClientVersions(client,info.version,latestVersion);this.states[client]={...this.states[client],latestVersion,status:comparison<0?'available':'current',checkedAt:new Date().toISOString(),error:''};}
   catch(e){this.states[client]={...this.states[client],status:'check-error',error:clientFailureText(e),canUpdate:false};}this.onChange();
  }));return this.snapshot();})();try{return await this.checking;}finally{this.checking=null;}
 }
 batchSnapshot(){return structuredClone(this.batch);}
 ensureIdle(){if(this.updating)throw new Error('已有客户端正在更新，请稍候');if(this.checking)throw new Error('正在检查客户端版本，请检查完成后再升级');}
 priorFor(client,expectedVersion){
  const prior=this.states[client];if(!Object.hasOwn(CLIENT_PACKAGES,client)||!prior||prior.latestVersion!==expectedVersion||!prior.canUpdate||!['available','error'].includes(prior.status))throw new Error('可更新版本已变化或尚未检查，请重新检测');
  if(compareClientVersions(client,prior.currentVersion,expectedVersion)>=0)throw new Error('无需更新或不允许降级');return prior;
 }
 planAll(){
  this.ensureIdle();return Object.keys(CLIENT_PACKAGES).flatMap(client=>{const s=this.states[client];return s?.canUpdate&&['available','error'].includes(s.status)&&s.latestVersion&&compareClientVersions(client,s.currentVersion,s.latestVersion)<0?[{client,currentVersion:s.currentVersion,latestVersion:s.latestVersion,path:s.path,method:s.method}]:[];});
 }
 validateTarget(target){
  const prior=this.priorFor(target.client,target.latestVersion);if(prior.path!==target.path||prior.currentVersion!==target.currentVersion)throw new Error('客户端安装位置或版本已变化，请重新检测');return prior;
 }
 validateInstallation(client,prior,info){
  if(info?.error)throw new Error(clientFailureText(info.error));if(!info?.installed||info.path!==prior.path||info.version!==prior.currentVersion)throw new Error('客户端安装位置或版本已变化，请重新检测');const plan=this.installation(client,info);if(!plan.supported)throw new Error(plan.reason||'安装方式不支持更新');if((plan.packageName||CLIENT_PACKAGES[client])!==prior.packageName)throw new Error('客户端发布渠道已变化，请重新检测');return plan;
 }
 async update(client,expectedVersion){
  this.ensureIdle();this.priorFor(client,expectedVersion);this.updating=true;this.batch=null;
  try{return await this.performUpdate(client,expectedVersion);}finally{this.updating=false;this.onChange();}
 }
 async updateAll(targets){
  this.ensureIdle();if(!Array.isArray(targets)||!targets.length||targets.length>Object.keys(CLIENT_PACKAGES).length||targets.some(t=>!t||typeof t!=='object')||new Set(targets.map(t=>t.client)).size!==targets.length)throw new Error('没有可升级客户端或升级列表无效、重复');
  // Pin the confirmed preview; later checks or callers cannot expand this queue.
  const queue=structuredClone(targets);for(const target of queue)this.validateTarget(target);
  this.updating=true;this.batch={running:true,total:queue.length,completed:0,currentClient:'',results:[],error:''};this.onChange();
  try{
   const infos=await this.detect();for(const target of queue){try{this.validateInstallation(target.client,this.validateTarget(target),infos[target.client]);}catch(e){this.states[target.client]={...this.states[target.client],status:'error',error:clientFailureText(e)};throw e;}}
   for(const target of queue){
    this.batch.currentClient=target.client;this.onChange();let result;
    try{this.validateTarget(target);result=await this.performUpdate(target.client,target.latestVersion);}catch(e){const error=clientFailureText(e);this.states[target.client]={...this.states[target.client],status:'error',error};result={updated:false,client:target.client,error};}
    this.batch.results.push(result);this.batch.completed++;this.onChange();
   }
   const results=structuredClone(this.batch.results);return{updated:results.filter(r=>r.updated).length,failed:results.filter(r=>!r.updated).length,results};
  }catch(e){this.batch.error=clientFailureText(e);throw e;}finally{this.updating=false;this.batch.running=false;this.batch.currentClient='';this.onChange();}
 }
 async performUpdate(client,expectedVersion){
  const prior=this.priorFor(client,expectedVersion);this.states[client]={...prior,status:'updating',error:''};this.onChange();
  try{
   const infos=await this.detect(),plan=this.validateInstallation(client,prior,infos[client]);
   await this.run(plan,expectedVersion,client);const refreshed=await this.detect(),actual=refreshed[client];
   if(actual?.error)throw new Error('更新后的客户端无法运行或读取版本：\n'+clientFailureText(actual.error));
   if(!actual?.installed||actual.path!==prior.path||!validClientVersion(client,actual.version)||compareClientVersions(client,actual.version,expectedVersion)<0)throw new Error('更新命令结束，但实际版本未达到目标；请重新检测后重试');
   this.states[client]={...prior,status:'updated',currentVersion:actual.version,error:'',checkedAt:new Date().toISOString()};return{updated:true,client,version:actual.version};
  }catch(e){this.states[client]={...prior,status:'error',error:clientFailureText(e)};throw e;}finally{this.onChange();}
 }
}
