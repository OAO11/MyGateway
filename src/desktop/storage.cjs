// Runs before Electron readiness. No Electron dependency: path selection and migration are testable.
const fs=require('node:fs');
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const LEASE='.my-gateway-migration-lock.json';
const JOURNAL='storage-migration.json';
const canonical=p=>path.resolve(p).replace(/^\\\\\?\\/,'').toLowerCase();
const inside=(root,file)=>{const rel=path.relative(root,file);return !!rel&&!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel);};
function resolveStorageLayout({packaged,execPath=process.execPath,projectRoot=process.cwd(),appData,env=process.env,pathImpl=path}){
 const p=pathImpl;let dataDir,profileDir,mode;
 if(!packaged){mode=env.MY_GATEWAY_TEST_DATA?'test':'development';dataDir=p.resolve(env.MY_GATEWAY_TEST_DATA||p.join(projectRoot,'.dev-data'));profileDir=mode==='test'?dataDir:p.join(dataDir,'profile');}
 else{
  let directory=p.dirname(execPath);mode='installed';
  if(env.PORTABLE_EXECUTABLE_FILE||env.PORTABLE_EXECUTABLE_DIR){
   const original=env.PORTABLE_EXECUTABLE_FILE||env.PORTABLE_EXECUTABLE_DIR;
   if(!p.isAbsolute(original))throw new Error('便携程序原始位置必须是绝对路径，未使用临时目录或 AppData。');
   directory=env.PORTABLE_EXECUTABLE_FILE?p.dirname(original):original;mode='portable';
  }
  dataDir=p.resolve(directory,'data');profileDir=p.join(dataDir,'profile');
 }
 const scriptDir=mode==='test'?p.join(dataDir,'script'):p.join(p.dirname(dataDir),'script');
 return {dataDir,scriptDir,profileDir,sessionDir:p.join(dataDir,'browser'),tempDir:p.join(dataDir,'temp'),logsDir:p.join(dataDir,'logs'),crashesDir:p.join(dataDir,'crashes'),legacyDir:packaged&&appData?p.resolve(appData,'my-gateway'):null,mode};
}
function stat(file){try{return fs.lstatSync(file);}catch(e){if(e.code==='ENOENT')return null;throw e;}}
function safePath(file){
 const absolute=path.resolve(file);let next=path.parse(absolute).root;
 for(const part of absolute.slice(next.length).split(path.sep).filter(Boolean)){
  next=path.join(next,part);const s=stat(next);if(!s)continue;
  if(s.isSymbolicLink())throw new Error('数据路径包含链接/目录联接，已停止：'+next);
  if(s.isFile()&&s.nlink!==1)throw new Error('数据文件存在硬链接，已停止：'+next);
  if(!s.isFile()&&!s.isDirectory())throw new Error('数据路径不是普通文件或目录：'+next);
 }
 if(stat(absolute)&&canonical(fs.realpathSync(absolute))!==canonical(absolute))throw new Error('数据真实路径不匹配，已停止：'+absolute);
 return absolute;
}
function ensureDirectory(dir){safePath(dir);if(stat(dir)&&!stat(dir).isDirectory())throw new Error('数据目录被文件占用：'+dir);fs.mkdirSync(dir,{recursive:true});safePath(dir);}
function assertWritable(dir){
 ensureDirectory(dir);const probe=path.join(dir,'.write-probe-'+randomUUID());
 try{fs.writeFileSync(probe,'',{flag:'wx',mode:0o600});fs.unlinkSync(probe);}
 catch{throw new Error('无法写入程序旁的数据目录：'+dir+'。请将程序安装/移动到当前用户可写的位置，不会退回 C 盘 AppData。');}
}
function hashFile(file){
 safePath(file);const before=fs.statSync(file);if(!before.isFile())throw new Error('数据文件类型变化，已停止');
 const hash=createHash('sha256'),fd=fs.openSync(file,'r'),buffer=Buffer.alloc(1024*1024);
 try{let n;while((n=fs.readSync(fd,buffer,0,buffer.length,null)))hash.update(buffer.subarray(0,n));}
 finally{fs.closeSync(fd);}
 const after=fs.statSync(file);if(before.ino!==after.ino||before.size!==after.size||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs)throw new Error('迁移期间源数据发生变化，请关闭另一个 My Gateway 后重试');
 return {size:after.size,hash:hash.digest('hex')};
}
function scan(dir){
 safePath(dir);const files=[],directories=[];
 function walk(folder){for(const entry of fs.readdirSync(folder,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
  if(folder===dir&&entry.name===LEASE)continue;
  const file=path.join(folder,entry.name),rel=path.relative(dir,file).split(path.sep).join('/');safePath(file);
  if(!inside(dir,file))throw new Error('迁移文件越界');
  if(entry.isDirectory()){directories.push(rel);walk(file);}else if(entry.isFile())files.push({relative:rel,...hashFile(file)});else throw new Error('迁移源包含链接或不支持的文件');
  if(files.length+directories.length>100000)throw new Error('旧数据文件过多，请先人工检查；尚未清理源数据');
 }}
 walk(dir);return{files,directories};
}
function relativeFile(root,relative){
 if(typeof relative!=='string'||!relative||relative.includes('\\')||relative.includes(':')||relative.split('/').some(x=>!x||x==='.'||x==='..'))throw new Error('迁移记录包含无效路径');
 const file=path.resolve(root,...relative.split('/'));if(!inside(root,file))throw new Error('迁移路径越界');safePath(file);return file;
}
function journalFile(layout){return path.join(layout.dataDir,JOURNAL);}
function saveJournal(layout,journal){
 const file=journalFile(layout);safePath(file);const temp=file+'.tmp-'+randomUUID();
 try{fs.writeFileSync(temp,JSON.stringify(journal,null,2),{flag:'wx',mode:0o600});fs.renameSync(temp,file);}
 finally{if(stat(temp))fs.unlinkSync(temp);}
}
function readJournal(layout){
 const file=journalFile(layout);if(!stat(file))return null;safePath(file);
 let j;try{if(fs.statSync(file).size>32*1024*1024)throw new Error();j=JSON.parse(fs.readFileSync(file,'utf8'));}catch{throw new Error('迁移记录损坏，已保留所有数据；请检查 '+file);}
 if(j.version!==1||!layout.legacyDir||canonical(j.source||'')!==canonical(layout.legacyDir)||canonical(j.destination||'')!==canonical(layout.profileDir)||!['copying','copied','cleanup-pending','complete'].includes(j.status)||!Array.isArray(j.files)||!Array.isArray(j.directories))throw new Error('迁移记录路径/版本无效，未清理任何数据');
 const seen=new Set();for(const f of j.files){relativeFile(layout.legacyDir,f.relative);if(seen.has(f.relative.toLowerCase())||!Number.isSafeInteger(f.size)||f.size<0||!/^[a-f0-9]{64}$/.test(f.hash))throw new Error('迁移文件记录无效');seen.add(f.relative.toLowerCase());}
 for(const d of j.directories)relativeFile(layout.legacyDir,d);return j;
}
function status(j,message){return{status:j?.status||'none',message:message||j?.message||'',source:j?.source||null,files:j?.files?.length||0,bytes:j?.files?.reduce((n,f)=>n+f.size,0)||0,finishedAt:j?.finishedAt};}
function acquireLegacy(layout,guardLegacy){
 safePath(layout.legacyDir);guardLegacy?.();const file=path.join(layout.legacyDir,LEASE);safePath(file);
 if(stat(file)){
  let old;try{old=JSON.parse(fs.readFileSync(file,'utf8'));}catch{throw new Error('旧数据存在未完成的迁移锁，已保留源目录，请检查 '+file);}
  if(!Number.isSafeInteger(old.pid)||old.pid<=0)throw new Error('旧数据迁移锁无效，请先检查');
  let alive=true;try{process.kill(old.pid,0);}catch(e){if(e.code==='ESRCH')alive=false;}
  if(alive)throw new Error('另一个 My Gateway 正在迁移数据，请等待它结束');
  fs.unlinkSync(file);
 }
 const token=randomUUID();try{fs.writeFileSync(file,JSON.stringify({pid:process.pid,token}),{flag:'wx',mode:0o600});}catch{throw new Error('另一个 My Gateway 正在迁移数据，或旧数据目录不可写，请稍后重试');}
 return()=>{safePath(file);if(stat(file)&&JSON.parse(fs.readFileSync(file,'utf8')).token===token)fs.unlinkSync(file);};
}
function sameFile(file,expected){if(!stat(file))return false;const current=hashFile(file);return current.size===expected.size&&current.hash===expected.hash;}
function matchesSnapshot(tree,j,allowMissing=false){
 const expected=new Map(j.files.map(f=>[f.relative,f]));
 return (allowMissing||tree.files.length===j.files.length)&&tree.files.every(f=>{const old=expected.get(f.relative);return old&&old.hash===f.hash&&old.size===f.size;})&&tree.directories.every(d=>j.directories.includes(d));
}
function existingLegacyStatus(layout,j,options,cleanup=false){
 if(!stat(layout.legacyDir))return status(j);
 const {assessLegacyResidue,cleanupLegacyResidue}=require('./legacy-residue.cjs');
 const assessment=assessLegacyResidue(layout.legacyDir);
 if(assessment.kind==='empty-profile'){
  if(!cleanup)return status({...j,status:'residue-pending',source:layout.legacyDir},'检测到旧版初始化缓存，将校验后清理；当前配置仍在 data。');
  const result=cleanupLegacyResidue(layout.legacyDir,{guardLegacy:options.guardLegacy});
  if(result.status==='cleaned'||result.status==='absent'){
   if(j){j.lastResidueCleanup={time:new Date().toISOString(),files:result.files,bytes:result.bytes};saveJournal(layout,j);}
   return status(j||{status:'complete'},'旧目录仅含空白初始化配置和缓存，已核验清理；供应商配置未改动。');
  }
  return status({...j,status:'residue-pending'},result.reason||'旧初始化缓存暂被占用，下次启动重试。');
 }
 return status({...j,status:'conflict',source:layout.legacyDir},'旧 AppData 含独立配置或无法识别的文件，已保留；当前使用程序旁 data。');
}
function prepareStorage(layout,options={}){
 assertWritable(layout.dataDir);
 if(!layout.legacyDir){ensureDirectory(layout.profileDir);return status();}
 safePath(layout.legacyDir);safePath(layout.profileDir);
 if(canonical(layout.legacyDir)===canonical(layout.profileDir)||inside(layout.legacyDir,layout.dataDir)||inside(layout.dataDir,layout.legacyDir))throw new Error('新旧数据目录相互包含，不能安全迁移');
 let j=readJournal(layout);
 if(j?.status==='complete'){
  ensureDirectory(layout.profileDir);return existingLegacyStatus(layout,j,options);
 }
 if(j&&j.status!=='copying')return status(j);
 if(!stat(layout.legacyDir)){if(j?.status==='copying')throw new Error('迁移源丢失，未创建空白配置覆盖现场');ensureDirectory(layout.profileDir);return status();}
 const release=acquireLegacy(layout,options.guardLegacy);
 try{
  if(!j){
   if(stat(layout.profileDir)&&fs.readdirSync(layout.profileDir).length)return status({status:'conflict',source:layout.legacyDir},'安装目录 data 和旧 AppData 都有数据：当前使用 data，未合并、覆盖或清理旧目录。');
   const tree=scan(layout.legacyDir);
   j={version:1,source:layout.legacyDir,destination:layout.profileDir,status:'copying',...tree,createdAt:new Date().toISOString(),cleanupStarted:false};saveJournal(layout,j);
  }
  if(!matchesSnapshot(scan(layout.legacyDir),j))throw new Error('迁移源在复制期间发生变化，已保留源数据和暂存文件；请勿同时使用旧版 My Gateway');
  // Recover a crash after atomic rename but before journal commit.
  if(stat(layout.profileDir)&&fs.readdirSync(layout.profileDir).length){
   if(!matchesSnapshot(scan(layout.profileDir),j))throw new Error('目标数据与迁移记录冲突，未覆盖任何现有数据');
  }else{
   const stage=path.join(layout.dataDir,'.migration-profile');ensureDirectory(stage);
   const existing=scan(stage);const expected=new Set(j.files.map(f=>f.relative));
   if(existing.files.some(f=>!expected.has(f.relative))||existing.directories.some(d=>!j.directories.includes(d)))throw new Error('迁移暂存目录有未知数据，已停止而不是清空');
   for(const d of j.directories)ensureDirectory(relativeFile(stage,d));
   try{for(const f of j.files){const target=relativeFile(stage,f.relative);if(!sameFile(target,f))(options.copyFile||fs.copyFileSync)(relativeFile(layout.legacyDir,f.relative),target);}}
   catch(e){throw new Error('旧数据复制失败，原数据保留；请检查目标空间和权限后重试。'+(e.code?' ('+e.code+')':''));}
   if(!matchesSnapshot(scan(stage),j))throw new Error('迁移逐文件 SHA-256 校验失败，尚未清理旧目录');
   if(!matchesSnapshot(scan(layout.legacyDir),j))throw new Error('旧数据在校验时发生变化，尚未清理旧目录');
   // Both absolute paths were verified inside this data root; never move/remove a computed external directory.
   safePath(stage);safePath(layout.profileDir);if(!inside(layout.dataDir,stage)||!inside(layout.dataDir,layout.profileDir))throw new Error('迁移目标路径越界');
   if(stat(layout.profileDir))fs.rmdirSync(layout.profileDir);fs.renameSync(stage,layout.profileDir);
  }
  j.status='copied';j.verifiedAt=new Date().toISOString();saveJournal(layout,j);return status(j);
 }finally{release();}
}
function readEncryptionKey(file){
 safePath(file);try{if(fs.statSync(file).size>4*1024*1024)throw new Error();const key=JSON.parse(fs.readFileSync(file,'utf8')).os_crypt?.encrypted_key;if(typeof key!=='string'||key.length>16384||!Buffer.from(key,'base64').subarray(0,5).equals(Buffer.from('DPAPI')))throw new Error();return key;}
 catch{throw new Error('Local State 加密状态损坏或不支持，未启动 Chromium、未覆盖凭据。请保留完整 data 目录。');}
}
function validateProtectedKey(encryptedKey){
 const {execFileSync}=require('node:child_process');
 const bundled=process.resourcesPath?path.join(process.resourcesPath,'storage-key-validator.exe'):null,development=path.resolve(__dirname,'../../build/storage-key-validator.exe'),helper=bundled&&stat(bundled)?bundled:stat(development)?development:null;
 try{let output;if(helper){safePath(helper);output=execFileSync(helper,[],{windowsHide:true,input:encryptedKey,encoding:'utf8',timeout:15000,maxBuffer:4096});}else{const script=fs.readFileSync(path.join(__dirname,'storage-key.ps1'),'utf8').replace(/^\uFEFF/,'');output=execFileSync('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-Command',script],{windowsHide:true,input:JSON.stringify({encryptedKey}),encoding:'utf8',timeout:15000,maxBuffer:4096});}if(output!=='OK')throw new Error();}
 catch{throw new Error('Windows DPAPI 无法读取此数据的加密状态，已停止且未重置。data 可能来自另一台电脑或 Windows 用户；请在原电脑导出配置，在新电脑重新填写 Key。');}
}
function prepareEncryptionState(layout,{validateKey=validateProtectedKey}={}){
 ensureDirectory(layout.sessionDir);
 const source=path.join(layout.profileDir,'Local State'),target=path.join(layout.sessionDir,'Local State');
 safePath(source);safePath(target);
 const sourceKey=stat(source)?readEncryptionKey(source):null,targetKey=stat(target)?readEncryptionKey(target):null;
 if(sourceKey&&targetKey&&sourceKey!==targetKey)throw new Error('迁移的 Local State 与浏览器加密状态不匹配，已停止；未覆盖任何一份密钥状态或旧数据。');
 const key=targetKey||sourceKey;
 if(key)validateKey(key);
 else if(stat(path.join(layout.profileDir,'state.json')))throw new Error('配置存在但 Local State 加密状态缺失，不能安全读取 Key；未清空配置。请保留/恢复完整 data 目录。');
 if(sourceKey&&!targetKey){fs.copyFileSync(source,target,fs.constants.COPYFILE_EXCL);if(!sameFile(target,hashFile(source)))throw new Error('Local State 复制校验失败，未启动/清理旧数据');}
 return{keyAvailable:!!key,seeded:!!sourceKey&&!targetKey};
}
function verifyCredentials(profileDir,codec){
 const stateFile=path.join(profileDir,'state.json');safePath(stateFile);
 try{
  if(stat(stateFile)){
   const raw=JSON.parse(fs.readFileSync(stateFile,'utf8').replace(/^\uFEFF/,''));
   if(raw.version!==1||typeof raw.gatewayToken!=='string'||!Array.isArray(raw.providers))throw new Error('state schema');
   codec.decrypt(raw.gatewayToken);for(const p of raw.providers){if(typeof p.secret!=='string'||!p.secret)throw new Error('provider secret');codec.decrypt(p.secret);}
  }
  const backups=path.join(profileDir,'backups');if(stat(backups))for(const f of scan(backups).files){
   if(!/\.json(?:\.pending)?$/.test(f.relative))continue;
   const j=JSON.parse(fs.readFileSync(relativeFile(backups,f.relative),'utf8'));
   if(!Array.isArray(j.files))throw new Error('backup schema');
   for(const file of j.files)for(const field of ['original','applied','desired','content'])if(file[field]!==undefined&&file[field]!==null){if(typeof file[field]!=='string')throw new Error('backup cipher');codec.decrypt(file[field]);}
  }
 }catch{throw new Error('本地配置或加密凭据/备份无法读取，数据未重置，旧目录未清理。Windows DPAPI 绑定原电脑和 Windows 用户；若从另一台电脑复制 data，请在原电脑导出配置并在新电脑重新填写 Key。也请检查文件是否损坏。');}
}
function verifiedDestination(layout,file,codec,resuming){
 const target=relativeFile(layout.profileDir,file.relative);
 if(sameFile(target,file))return true;
 if(!resuming||file.relative!=='state.json'||!stat(target))return false;
 // Store re-encrypts the gateway token on a normal boot. Only equivalent decrypted state permits retry;
 // a changed route/provider or missing backup is not assumed to be a safe replacement for the old file.
 try{
  const decode=p=>{const raw=JSON.parse(fs.readFileSync(p,'utf8').replace(/^\uFEFF/,''));raw.gatewayToken=codec.decrypt(raw.gatewayToken);for(const provider of raw.providers)provider.secret=codec.decrypt(provider.secret);return raw;};
  return require('node:util').isDeepStrictEqual(decode(target),decode(relativeFile(layout.legacyDir,file.relative)));
 }catch{return false;}
}
function finishStorage(layout,codec,options={}){
 verifyCredentials(layout.profileDir,codec);
 if(!layout.legacyDir)return status();
 const j=readJournal(layout);
 if(!j)return existingLegacyStatus(layout,null,options,true);
 if(j.status==='complete')return existingLegacyStatus(layout,j,options,true);
 if(j.status==='copying')throw new Error('数据复制尚未完成，已停止启动以免覆盖现场');
 const pending=message=>{j.status='cleanup-pending';j.message=message;saveJournal(layout,j);return status(j);};
 if(stat(layout.legacyDir)){
  const release=acquireLegacy(layout,options.guardLegacy);
  try{
   if(!matchesSnapshot(scan(layout.legacyDir),j,j.cleanupStarted))return pending('旧目录在迁移后发生变化或新增文件，已保留，未继续清理。请勿同时使用旧版程序。');
   const remaining=j.cleanupStarted?j.files.filter(f=>stat(relativeFile(layout.legacyDir,f.relative))):j.files;
   if(remaining.some(f=>!verifiedDestination(layout,f,codec,j.cleanupStarted)))return pending('迁入目标在清理前发生变化或文件缺失，旧数据保留，未继续清理。');
   options.guardLegacy?.();j.cleanupStarted=true;saveJournal(layout,j);
   try{
    for(const f of j.files){const file=relativeFile(layout.legacyDir,f.relative);if(!stat(file))continue;if(!sameFile(file,f))return pending('旧文件发生变化，已停止清理并保留剩余旧数据。');(options.unlink||fs.unlinkSync)(file);}
    for(const d of [...j.directories].sort((a,b)=>b.length-a.length)){const dir=relativeFile(layout.legacyDir,d);if(stat(dir))fs.rmdirSync(dir);}
   }catch{return pending('数据已迁入 data，但部分旧文件被占用或无删除权限；旧文件保留，下次启动会校验后重试清理。');}
  }finally{release();}
  try{safePath(layout.legacyDir);fs.rmdirSync(layout.legacyDir);}catch{return pending('旧目录仍被占用或有新增文件，未彻底清理；下次启动重试。');}
 }
 j.status='complete';j.message='旧数据已迁入程序旁 data，逐文件校验与凭据验证通过，旧 AppData 已清理。';j.finishedAt=new Date().toISOString();saveJournal(layout,j);return status(j);
}
module.exports={resolveStorageLayout,prepareStorage,finishStorage,prepareEncryptionState,verifyCredentials,ensureDirectory,safePath};
