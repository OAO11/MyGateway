import fs from'node:fs';import {spawn}from'node:child_process';import readline from'node:readline';
import {checkedPath}from'./deletion-safety.js';

// Windows Node FileHandles allow shared writes; a tiny static PowerShell FileStream helper holds
// FileShare.None while the main worker prepares and applies targeted shared-index edits.
export async function lockIndexFiles(actions){
 const files=[...actions].sort((a,b)=>a.path.localeCompare(b.path));
 for(const file of files)checkedPath(file.root,file.path);
 if(!files.length)return {files:[],contents:new Map(),write:async()=>{},release:async()=>{}};
 if(process.platform!=='win32')throw new Error('共享索引安全写入当前仅支持 Windows');
 const script=fs.readFileSync(new URL('./locked-index-files.ps1',import.meta.url),'utf8').replace(/^\uFEFF/,'');
 const child=spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{windowsHide:true,stdio:['pipe','pipe','pipe']});
 const lines=readline.createInterface({input:child.stdout});let pending=null,ended=false;
 child.stderr.on('data',()=>{});
 function fail(error){if(pending){const p=pending;pending=null;clearTimeout(p.timer);p.reject(error);}}
 child.on('error',()=>fail(new Error('无法锁定共享会话索引，请稍后重试')));
 child.on('exit',()=>{ended=true;fail(new Error('共享会话索引锁进程意外退出，删除未确认完成'));});
 lines.on('line',line=>{if(!pending)return;const p=pending;pending=null;clearTimeout(p.timer);try{const message=JSON.parse(line.replace(/^\uFEFF/,''));if(!message.ok)p.reject(new Error(message.error));else p.resolve(message);}catch{p.reject(new Error('共享索引锁返回无效响应'));}});
 const request=message=>new Promise((resolve,reject)=>{if(ended)return reject(new Error('共享索引锁已释放'));if(pending)return reject(new Error('共享索引锁操作并发'));pending={resolve,reject,timer:setTimeout(()=>{fail(new Error('共享索引锁操作超时，请稍后重试'));child.kill();},30000)};child.stdin.write(JSON.stringify(message)+'\n',error=>{if(error)fail(new Error('无法写入共享索引锁指令'));});});
 let initial;
 try{initial=await request({paths:files.map(f=>f.path)});}catch(error){child.stdin.end();child.kill();lines.close();throw error;}
 if(!Array.isArray(initial.files)||initial.files.length!==files.length||initial.files.some(f=>!Number.isInteger(f.index)||f.index<0||f.index>=files.length)){child.stdin.end();child.kill();lines.close();throw new Error('共享索引锁读取不完整');}
 const contents=new Map(initial.files.map(f=>[files[f.index].path,Buffer.from(f.content,'base64').toString('utf8')]));
 return {files,contents,
  async write(updates){await request({action:'write',updates:updates.map(update=>({index:files.findIndex(f=>f.path===update.path),content:Buffer.from(update.content,'utf8').toString('base64')}))});},
  async release(){try{if(!ended)await request({action:'release'});}finally{child.stdin.end();lines.close();if(!ended){await new Promise(resolve=>{const timer=setTimeout(()=>{child.kill();resolve();},1500);child.once('exit',()=>{clearTimeout(timer);resolve();});});}}}
 };
}
