import {clientVersionProblem}from'./client-versions.js';
import {clientProcessFailure,decodeClientOutput}from'./client-errors.js';
import {APP_IDS,CLIENT_REGISTRY}from'./client-registry.js';
import {execFile}from'node:child_process';import path from'node:path';import fs from'node:fs';
// A running desktop process keeps an old environment; read current machine/user PATH on each scan.
export function readWindowsPaths(){return new Promise(resolve=>{
 const script="$m=[Environment]::GetEnvironmentVariable('Path','Machine');$u=[Environment]::GetEnvironmentVariable('Path','User');$vars=@{};foreach($scope in @('Process','Machine','User')){foreach($entry in [Environment]::GetEnvironmentVariables($scope).GetEnumerator()){$vars[$entry.Key]=[string]$entry.Value}};$text=$m+';'+$u;for($i=0;$i -lt 5;$i++){$text=[regex]::Replace($text,'%([^%]+)%',{param($match) if($vars.ContainsKey($match.Groups[1].Value)){$vars[$match.Groups[1].Value]}else{$match.Value}})};[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);[Console]::Write($text)";
 execFile('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{windowsHide:true,timeout:5000,maxBuffer:256*1024},(error,stdout)=>resolve(error?'':stdout));
});}
export async function detectionEnvironment(env=process.env,{platform=process.platform,readPaths=readWindowsPaths}={}){
 // Explicit environments belong to isolated callers and must never discover the user's real installations.
 const extra=platform==='win32'&&env===process.env?await readPaths():'';
 const key=env.PATH!==undefined?'PATH':Object.keys(env).find(k=>k.toUpperCase()==='PATH')||'PATH',delimiter=platform==='win32'?';':':';
 const dirs=[...new Map(((env[key]||'')+delimiter+extra).split(delimiter).map(s=>s.trim().replace(/^"|"$/g,'')).filter(Boolean).map(s=>[platform==='win32'?s.toLowerCase():s,s])).values()];
 const result={...env};for(const k of Object.keys(result))if(k.toUpperCase()==='PATH')delete result[k];result[key]=dirs.join(delimiter);return{env:result,dirs};
}
export function knownClientDirectories(env){
 const home=env.USERPROFILE||env.HOME,appData=env.APPDATA;
 return [...(home?[path.join(home,'.local','bin'),path.join(home,'.opencode','bin')]:[]),...(appData?[path.join(appData,'npm')]:[]),...(env.npm_config_prefix?[env.npm_config_prefix]:[])];
}
export async function detectClients(env=process.env,options={}){
 const platform=options.platform||process.platform,{env:scanEnv,dirs}=await detectionEnvironment(env,options),run=options.execFile||execFile;
 return Object.fromEntries(await Promise.all(APP_IDS.map(async name=>{
  const entry=CLIENT_REGISTRY[name];
  let exe;const searchDirs=[...dirs,...(options.extraDirs||[]),...(env===process.env?knownClientDirectories(scanEnv):[])];for(const dir of searchDirs){for(const ext of platform==='win32'?['.exe','.cmd','.bat','.ps1']:['']){const candidate=path.join(dir,CLIENT_REGISTRY[name].command+ext);try{if(fs.statSync(candidate).isFile()){exe=candidate;break;}}catch{}}if(exe)break;}
  if(!exe)return[name,{installed:false,version:'未检测到'}];
  try{
   const cmd=/\.ps1$/i.test(exe)?'powershell.exe':/\.(cmd|bat)$/i.test(exe)?'cmd.exe':exe;
   const args=cmd==='powershell.exe'?['-NoProfile','-NonInteractive','-File',exe,'--version']:cmd==='cmd.exe'?['/d','/s','/c',`""${exe}" --version"`]:['--version'];
   const out=await new Promise((resolve,reject)=>run(cmd,args,{windowsHide:true,windowsVerbatimArguments:cmd==='cmd.exe',timeout:10000,maxBuffer:65536,encoding:'buffer',env:{...scanEnv,DISABLE_AUTOUPDATER:'1',OPENCODE_DISABLE_AUTOUPDATE:'1'}},(error,stdout,stderr)=>{if(error){error.stdout=stdout||error.stdout;error.stderr=stderr||error.stderr;reject(error);}else resolve(stdout);}));
   const version=decodeClientOutput(out).match(/\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?/)?.[0];return[name,{installed:true,version:version||'版本未知',path:exe,...(!version?{error:clientProcessFailure({action:'读取客户端版本',file:exe,error:new Error('客户端没有返回可识别的版本号'),stdout:out,env:scanEnv})}:{})}];
  }catch(error){return[name,{installed:true,version:'版本检测失败',path:exe,error:clientProcessFailure({action:'读取客户端版本',file:exe,error,stdout:error.stdout,stderr:error.stderr,exitCode:typeof error.code==='number'?error.code:undefined,signal:error.signal,env:scanEnv})}];}
 })));
}
export function checkVersion(client,info){const problem=clientVersionProblem(client,info);if(problem)throw new Error(problem);}

// Desktop scans share one injectable detector; explicit environments keep library callers isolated.
export class ClientDetector{
 constructor({env=process.env,extraDirs=()=>[],options={}}={}){Object.assign(this,{env,extraDirs,options});}
 async detect(){const {env}=await detectionEnvironment(this.env,this.options);this.environment=env;return detectClients(env,{...this.options,extraDirs:[...this.extraDirs(),...(this.env===process.env?knownClientDirectories(env):[])]});}
}
