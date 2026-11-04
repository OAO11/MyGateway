import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {execFile} from 'node:child_process';
import {APP_IDS,CLIENT_REGISTRY,CLIENT_PACKAGES} from './client-registry.js';
import {detectionEnvironment} from './detect.js';
import {npmTool,installationInfo,fetchLatestVersion,runClientCommand,validClientVersion,compareClientVersions,allowedPackage,officialRegistryArgs} from './client-updates.js';
import {decodeClientOutput,clientFailureText,clientProcessFailure} from './client-errors.js';

const prefixValid=value=>typeof value==='string'&&value.length<32000&&!/[\r\n\0]/.test(value)&&path.isAbsolute(value)&&path.resolve(value)!==path.parse(path.resolve(value)).root;
const binPaths=(client,prefix)=>['.cmd','.ps1','.bat','.exe',''].map(ext=>path.join(prefix,CLIENT_REGISTRY[client].command+ext));
export async function resolveNpmInstallation({env=process.env,run=execFile}={}){
 const {env:current}=await detectionEnvironment(env),tool=npmTool(current);if(!tool)throw new Error('未找到 Node.js 和 npm，请先安装 Node.js，再点击重新检测');
 const prefix=await new Promise((resolve,reject)=>run(tool.file,[...tool.args,'prefix','--global'],{windowsHide:true,timeout:15000,maxBuffer:65536,encoding:'buffer',cwd:os.homedir(),env:{...current,npm_config_update_notifier:'false'}},(error,stdout,stderr)=>error?reject(new Error(clientProcessFailure({action:'读取 npm 全局安装目录',file:tool.file,error,stdout,stderr,env:current}))):resolve(decodeClientOutput(stdout).trim())));
 if(!prefixValid(prefix))throw new Error('npm 返回的全局安装目录无效，未执行安装');
 let npmVersion='';try{npmVersion=JSON.parse(fs.readFileSync(path.join(path.dirname(tool.args[0]),'..','package.json'),'utf8')).version;}catch{}
 return{supported:true,method:'npm',label:'npm',prefix:path.resolve(prefix),npmVersion,...tool};
}
export function clientInstallArguments(plan,client,version){
 const entry=CLIENT_REGISTRY[client],pkg=CLIENT_PACKAGES[client];if(!Object.hasOwn(CLIENT_PACKAGES,client)||!pkg||plan.method!=='npm'||!prefixValid(plan.prefix)||!validClientVersion(client,version))throw new Error('客户端安装目标无效');
 const args=[...plan.args,'install','--global','--prefix',plan.prefix,...officialRegistryArgs(pkg),'--no-fund','--no-audit','--no-update-notifier','--engine-strict','--include=optional','--ignore-scripts=false'];
 const [major,minor]=(plan.npmVersion||'').split('.').map(Number);if(major>=12||major===11&&minor>=16)args.push('--allow-scripts='+(entry.allowScripts||[pkg]).join(','));
 return[...args,pkg+'@'+version];
}
export function clientUninstallArguments(plan,client){
 if(plan.method!=='npm'||!prefixValid(plan.prefix)||!allowedPackage(client,plan.packageName)||!CLIENT_PACKAGES[client])throw new Error('客户端卸载目标无效');
 return[...plan.args,'uninstall','--global','--prefix',plan.prefix,'--no-fund','--no-audit','--no-update-notifier','--ignore-scripts',plan.packageName];
}
function identity(info,plan){
 const packageFile=path.join(plan.prefix,'node_modules',plan.packageName,'package.json');
 return crypto.createHash('sha256').update(JSON.stringify([path.resolve(info.path),fs.realpathSync(packageFile),fs.readFileSync(packageFile,'utf8'),fs.readFileSync(info.path,'utf8'),plan.file,plan.args])).digest('hex');
}
export class ClientApplications{
 constructor({updates,detect,resolveNpm=resolveNpmInstallation,latest=fetchLatestVersion,installation=installationInfo,run=runClientCommand,onChange=()=>{},receiptFile}={}){
  Object.assign(this,{updates,detect,resolveNpm,latest,installation,run,onChange,receiptFile});this.states={};this.receipts={};this.previews=new Map();
  if(receiptFile)try{if(fs.statSync(receiptFile).size>65536)throw new Error('too large');const data=JSON.parse(fs.readFileSync(receiptFile,'utf8'));for(const [id,prefix] of Object.entries(data))if(Object.hasOwn(CLIENT_PACKAGES,id)&&prefixValid(prefix))this.receipts[id]=path.resolve(prefix);}catch{}
 }
 directories(){return [...new Set(Object.values(this.receipts))];}
 snapshot(){return structuredClone(this.states);}
 capabilities(infos){return Object.fromEntries(APP_IDS.map(client=>{const info=infos[client];if(!info?.installed)return[client,{canInstall:true,channel:'npm'}];let plan;try{plan=this.installation(client,info);}catch{}return[client,{canUninstall:plan?.supported&&plan.method==='npm',channel:plan?.method==='npm'?'npm':'unmanaged',directory:plan?.method==='npm'?plan.prefix:path.dirname(info.path||''),packageDirectory:plan?.method==='npm'?path.join(plan.prefix,'node_modules',plan.packageName):'',reason:plan?.method==='npm'?'':'未确认当前 npm 安装，无法在此卸载'}];}));}
 remember(client,prefix){this.receipts[client]=prefix;if(this.receiptFile){fs.mkdirSync(path.dirname(this.receiptFile),{recursive:true});const temp=this.receiptFile+'.tmp';fs.writeFileSync(temp,JSON.stringify(this.receipts,null,2),{mode:0o600});fs.renameSync(temp,this.receiptFile);}}
 async locked(client,status,fn){
  if(!Object.hasOwn(CLIENT_PACKAGES,client))throw new Error('此客户端请使用官方安装渠道');this.updates.ensureIdle();this.updates.updating=true;this.states[client]={status,error:''};this.onChange();
  try{return await fn();}catch(error){this.states[client]={status:'error',operation:status,error:clientFailureText(error)};throw error;}finally{this.updates.updating=false;this.onChange();}
 }
 savePreview(preview){const value={...preview,token:crypto.randomUUID()};this.previews.set(preview.client,structuredClone(value));return value;}
 discard(client){this.previews.delete(client);}
 confirmed(preview,operation){const saved=this.previews.get(preview?.client);if(!saved||saved.operation!==operation||JSON.stringify(saved)!==JSON.stringify(preview))throw new Error('安装预览已变化，请重新操作');return saved;}
 vacant(client,plan){
  if(binPaths(client,plan.prefix).some(file=>fs.existsSync(file))||[CLIENT_PACKAGES[client],...(CLIENT_REGISTRY[client].legacyPackages||[])].some(pkg=>fs.existsSync(path.join(plan.prefix,'node_modules',pkg))))throw new Error('目标目录已存在此客户端或残留安装，请重新检测并先处理该安装');
 }
 async prepareInstall(client){return this.locked(client,'planning',async()=>{
  const infos=await this.detect();if(infos[client]?.installed)throw new Error('客户端已经安装，请重新检测后使用更新或卸载');const plan=await this.resolveNpm();this.vacant(client,plan);const version=await this.latest(client);if(!validClientVersion(client,version))throw new Error('官方安装版本无效');this.states[client]={status:'ready',error:''};return this.savePreview({operation:'install',client,version,plan});
 });}
 async install(preview){const selected=this.confirmed(preview,'install');return this.locked(selected.client,'installing',async()=>{
  const {client,version,plan}=selected,infos=await this.detect();if(infos[client]?.installed)throw new Error('确认期间检测到了现有客户端，未覆盖安装，请重新检测');const current=await this.resolveNpm();if(current.prefix!==plan.prefix||current.file!==plan.file||JSON.stringify(current.args)!==JSON.stringify(plan.args))throw new Error('npm 安装目录或工具已变化，请重新操作');this.vacant(client,plan);
  try{await this.run(plan,clientInstallArguments(plan,client,version),{action:'安装 '+CLIENT_REGISTRY[client].label});}finally{this.remember(client,plan.prefix);}
  const actual=(await this.detect())[client],installed=this.installation(client,actual);if(!actual?.installed||!actual.path||path.dirname(path.resolve(actual.path))!==plan.prefix||!installed?.supported||installed.method!=='npm'||installed.packageName!==CLIENT_PACKAGES[client])throw new Error('安装命令结束，但未检测到目标目录中的 npm 客户端，请重新检测');
  if(actual.error)throw new Error('客户端安装后无法运行：\n'+clientFailureText(actual.error));if(compareClientVersions(client,actual.version,version)<0)throw new Error('实际安装版本未达到确认版本，请重新检测');
  this.updates.states[client]={status:'current',currentVersion:actual.version,latestVersion:version,path:actual.path,canUpdate:true,method:'npm',packageName:installed.packageName,checkedAt:new Date().toISOString()};this.states[client]={status:'installed',version:actual.version,path:actual.path,error:''};this.discard(client);return{installed:true,client,version:actual.version,path:actual.path,directory:plan.prefix};
 });}
 async prepareUninstall(client){return this.locked(client,'planning',async()=>{
  const info=(await this.detect())[client],plan=this.installation(client,info);if(!info?.installed||!plan?.supported||plan.method!=='npm')throw new Error('未确认当前 npm 安装，无法在此卸载');this.states[client]={status:'ready',error:''};return this.savePreview({operation:'uninstall',client,path:info.path,version:info.version,identity:identity(info,plan),plan});
 });}
 async uninstall(preview){const selected=this.confirmed(preview,'uninstall');return this.locked(selected.client,'uninstalling',async()=>{
  const {client,plan}=selected,info=(await this.detect())[client],current=this.installation(client,info);if(!info?.installed||info.path!==selected.path||!current?.supported||current.method!=='npm'||current.prefix!==plan.prefix||current.packageName!==plan.packageName||identity(info,current)!==selected.identity)throw new Error('客户端位置或安装文件已变化，未执行卸载，请重新操作');
  await this.run(plan,clientUninstallArguments(plan,client),{action:'卸载 '+CLIENT_REGISTRY[client].label});
  if(fs.existsSync(path.join(plan.prefix,'node_modules',plan.packageName))||fs.existsSync(selected.path))throw new Error('卸载命令结束，但所选安装仍存在，请检查文件占用并重新检测');
  const actual=(await this.detect())[client];this.updates.states[client]={status:actual?.installed?'unchecked':'missing',currentVersion:actual?.version||'未安装',canUpdate:false};this.states[client]={status:'uninstalled',error:'',remainingPath:actual?.installed?actual.path:''};this.discard(client);return{uninstalled:true,client,remainingPath:actual?.installed?actual.path:''};
 });}
}
