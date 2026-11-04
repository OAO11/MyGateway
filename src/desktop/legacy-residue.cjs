// Only pristine application initialization files + known Chromium cache qualify for automatic cleanup.
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto'),{isDeepStrictEqual}=require('node:util');
const directories=new Set(['blob_storage','Cache','Code Cache','DawnGraphiteCache','DawnWebGPUCache','Dictionaries','GPUCache','Local Storage','Network','Session Storage','Shared Dictionary','Crashpad','logs']);
const files=new Set(['state.json','Local State','Preferences','DIPS','DIPS-wal','DIPS-shm','SharedStorage','SharedStorage-wal','SharedStorage-shm','DevToolsActivePort']);
function checked(source){const absolute=path.resolve(source);if(path.basename(absolute).toLowerCase()!=='my-gateway')throw new Error('旧配置清理仅限明确的 my-gateway 目录');return require('./storage.cjs').safePath(absolute);}
function defaultOnly(raw){
 if(!raw||Array.isArray(raw)||Object.keys(raw).sort().join('|')!==['version','port','gatewayToken','providers','clients','syncStatus','launchAtLogin'].sort().join('|'))return false;
 const clients={codex:{mode:'direct',activeProviderId:'',providerIds:[]},claude:{mode:'direct',activeProviderId:'',providerIds:[]},opencode:{mode:'providers',activeProviderId:'',providerIds:[]}};
 return raw.version===1&&raw.port===17890&&raw.launchAtLogin===false&&typeof raw.gatewayToken==='string'&&raw.gatewayToken.length>0&&raw.gatewayToken.length<16384&&isDeepStrictEqual(raw.providers,[])&&isDeepStrictEqual(raw.syncStatus,{})&&isDeepStrictEqual(raw.clients,clients);
}
function assessLegacyResidue(source){
 if(!fs.existsSync(source))return{kind:'absent',files:[],directories:[]};
 try{
  source=checked(source);const top=fs.readdirSync(source,{withFileTypes:true});
  if(top.some(e=>e.isDirectory()?!directories.has(e.name):!e.isFile()||!files.has(e.name)))return{kind:'conflict',reason:'旧目录含备份、未知文件或独立配置'};
  const state=path.join(source,'state.json');if(fs.existsSync(state)&&(fs.statSync(state).size>1024*1024||!defaultOnly(JSON.parse(fs.readFileSync(state,'utf8').replace(/^\uFEFF/,'')))))return{kind:'conflict',reason:'旧目录含非默认配置'};
  const entries=[],dirs=[];function walk(folder){for(const e of fs.readdirSync(folder,{withFileTypes:true})){const file=path.join(folder,e.name);require('./storage.cjs').safePath(file);const rel=path.relative(source,file);if(e.isDirectory()){dirs.push(rel);walk(file);}else if(e.isFile()){const before=fs.statSync(file),hash=createHash('sha256').update(fs.readFileSync(file)).digest('hex'),after=fs.statSync(file);if(before.size!==after.size||before.mtimeMs!==after.mtimeMs||before.ino!==after.ino)throw new Error('文件变化');entries.push({relative:rel,size:after.size,hash,ino:after.ino,mtimeMs:after.mtimeMs});}else throw new Error('链接或未知文件');if(entries.length+dirs.length>10000)throw new Error('缓存文件过多');}}
  walk(source);return{kind:'empty-profile',files:entries.sort((a,b)=>a.relative.localeCompare(b.relative)),directories:dirs.sort()};
 }catch{return{kind:'conflict',reason:'旧目录不可安全核验（损坏、链接或正在变化）'};}
}
function cleanupLegacyResidue(source,{guardLegacy,beforeRemove,unlink=fs.unlinkSync}={}){
 const initial=assessLegacyResidue(source);if(initial.kind==='absent')return{status:'absent',files:0,bytes:0};if(initial.kind!=='empty-profile')return{status:'preserved',reason:initial.reason};
 let lease,ownsLease=false;
 try{
  guardLegacy?.();beforeRemove?.();const current=assessLegacyResidue(source);if(!isDeepStrictEqual(current,initial))return{status:'pending',reason:'旧文件在核验后变化，保留未清理'};
  // An exclusive lease prevents competing cleanup; file checks and non-recursive rmdir protect newly created data.
  const root=checked(source);lease=path.join(root,'.residue-cleanup.lock');fs.writeFileSync(lease,'',{flag:'wx'});ownsLease=true;
  for(const entry of initial.files){const file=path.join(root,entry.relative);require('./storage.cjs').safePath(file);const s=fs.statSync(file);if(s.size!==entry.size||s.ino!==entry.ino||s.mtimeMs!==entry.mtimeMs||createHash('sha256').update(fs.readFileSync(file)).digest('hex')!==entry.hash)throw new Error('文件变化');}
  guardLegacy?.();
  // Delete state last; a partially occupied cache is still recognizable on the next launch.
  for(const entry of [...initial.files].sort((a,b)=>Number(a.relative==='state.json')-Number(b.relative==='state.json'))){const file=path.join(root,entry.relative);require('./storage.cjs').safePath(file);const s=fs.statSync(file);if(s.size!==entry.size||s.ino!==entry.ino||s.mtimeMs!==entry.mtimeMs||createHash('sha256').update(fs.readFileSync(file)).digest('hex')!==entry.hash)throw new Error('文件变化');unlink(file);}
  for(const rel of [...initial.directories].sort((a,b)=>b.length-a.length)){const dir=path.join(root,rel);require('./storage.cjs').safePath(dir);fs.rmdirSync(dir);}
  fs.unlinkSync(lease);lease=null;checked(root);fs.rmdirSync(root);return{status:'cleaned',files:initial.files.length,bytes:initial.files.reduce((n,f)=>n+f.size,0)};
 }catch{return{status:'pending',reason:'旧初始化缓存被占用或发生变化，保留剩余文件，下次启动重试'};}
 finally{if(ownsLease&&lease&&fs.existsSync(lease)){try{require('./storage.cjs').safePath(lease);fs.unlinkSync(lease);}catch{}}}
}
module.exports={assessLegacyResidue,cleanupLegacyResidue};
