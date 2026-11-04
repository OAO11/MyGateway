import fs from'node:fs';import path from'node:path';import vm from'node:vm';import{createHash,randomUUID}from'node:crypto';import{createRequire}from'node:module';import{atomicWrite}from'./store.js';
import {ScriptFiles, managedFileName, MAX_SCRIPT_BYTES} from './script-files.js';
const require=createRequire(import.meta.url),{safePath,ensureDirectory}=require('../desktop/storage.cjs');
const ID=/^s_[a-f0-9]{16}$/;
export function validateScript(input,prior,providerIds){
 if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('脚本配置无效');
 const id=prior?.id||input.id||'s_'+randomUUID().replaceAll('-','').slice(0,16);if(!ID.test(id))throw new Error('脚本ID无效');
 const name=String(input.name||'').trim();if(!name||name.length>80||/[\x00-\x1f]/.test(name))throw new Error('脚本名称应为1–80个字符');
 const code=typeof input.code==='string'?input.code.replace(/^\uFEFF/,''):'';if(!code.trim()||Buffer.byteLength(code)>MAX_SCRIPT_BYTES)throw new Error('脚本应为非空JavaScript，最大512 KiB');
 // Syntax checking only: never evaluate user code in the main process.
 try{new vm.Script(`(function(require,module,exports,__filename,__dirname){\n${code}\n})`,{filename:'custom-script.cjs'});}catch{throw new Error('脚本语法无效，请使用CommonJS JavaScript');}
 if(!Array.isArray(input.providerIds)||input.providerIds.length>100)throw new Error('请选择最多100个供应商');
 const bindings=[...new Set(input.providerIds)];if(bindings.some(p=>typeof p!=='string'||!providerIds.includes(p)))throw new Error('绑定的供应商不存在，请重新选择');
 const maxRetries=input.maxRetries??3,baseDelayMs=input.baseDelayMs??5000,maxDelayMs=input.maxDelayMs??60000;
 if(!Number.isInteger(maxRetries)||maxRetries<0||maxRetries>100)throw new Error('重试次数应为0–100');
 if(!Number.isInteger(baseDelayMs)||baseDelayMs<1||baseDelayMs>300000||!Number.isInteger(maxDelayMs)||maxDelayMs<baseDelayMs||maxDelayMs>600000)throw new Error('重试间隔应为1–300000ms，最大间隔不小于基础且不超过600000ms');
 const enabled=input.enabled===true;if(enabled&&!bindings.length)throw new Error('启用前至少绑定一个供应商');
 return{id,name,code,enabled,providerIds:bindings,maxRetries,baseDelayMs,maxDelayMs,createdAt:prior?.createdAt||input.createdAt||new Date().toISOString(),updatedAt:new Date().toISOString()};
}
export function scriptFingerprint(script){return createHash('sha256').update(JSON.stringify({id:script.id,name:script.name,code:script.code,providerIds:[...script.providerIds].sort(),maxRetries:script.maxRetries,baseDelayMs:script.baseDelayMs,maxDelayMs:script.maxDelayMs})).digest('hex');}
export class ScriptRegistry {
 constructor(dataRoot,codec,{scriptDir=path.join(path.dirname(path.resolve(dataRoot)),'script')}={}){
  this.dir=path.join(path.resolve(dataRoot),'scripts');this.codec=codec;
  ensureDirectory(this.dir);this.file=path.join(this.dir,'registry.json');safePath(this.file);
  this.files=new ScriptFiles(scriptDir);this.scriptDir=this.files.directory;
  this.items=[];this.version=2;this.migrationError='';this.warnings=[];
  if(fs.existsSync(this.file)){
   try{
    const raw=JSON.parse(fs.readFileSync(this.file,'utf8').replace(/^\uFEFF/,''));
    if(![1,2].includes(raw.version)||typeof raw.encrypted!=='string')throw new Error();
    const items=JSON.parse(codec.decrypt(raw.encrypted));
    if(!Array.isArray(items)||items.length>100||new Set(items.map(s=>s.id)).size!==items.length)throw new Error();
    for(const s of items){
     if(!ID.test(s.id)||typeof s.code!=='string'||!Array.isArray(s.providerIds))throw new Error();
     validateScript(s,s,s.providerIds); // Syntax/shape validation only, including removed provider IDs.
     if(raw.version===2&&s.managedFile!==managedFileName(s))throw new Error();
    }
    this.items=items;this.version=raw.version;
   }catch{throw new Error('脚本配置无法读取/解密，已保留原文件，未清空；请检查data/scripts或Windows用户。');}
  }
  if(this.version===1){
   try{this.commit(this.items,this.items);}
   catch(e){this.migrationError='旧脚本迁移未完成，原加密配置已保留，未覆盖冲突文件：'+e.message;}
  }
 }
 stored(id){const s=this.items.find(s=>s.id===id);if(!s)throw new Error('脚本不存在或ID无效');return s;}
 inspect(s){
  const managedPath=this.files.file(s);
  if(this.migrationError)return {code:s.code,managedPath,storageStatus:'migration-pending',storageError:this.migrationError};
  try{
   const loaded=this.files.read(s);
   return {code:loaded.code,managedPath,storageStatus:loaded.status,storageError:loaded.status==='changed'?'托管脚本内容已被外部修改，请编辑并重新确认后运行；未使用旧授权。':''};
  }catch(e){return {code:s.code,managedPath,storageStatus:e.storageStatus||'error',storageError:e.message};}
 }
 get(id){const s=this.stored(id);return {...structuredClone(s),...this.inspect(s)};}
 list(){return this.items.map(s=>{
  const {code,approval,...metadata}=s,view=this.inspect(s);
  return {...structuredClone(metadata),managedPath:view.managedPath,storageStatus:view.storageStatus,storageError:view.storageError,bytes:Buffer.byteLength(view.code),approved:view.storageStatus==='ready'&&approval===scriptFingerprint(s)};
 });}
 status(){return {directory:this.scriptDir,migrationError:this.migrationError,warnings:[...this.warnings]};}
 binding(providerId){
  const found=this.items.filter(s=>s.enabled&&s.providerIds.includes(providerId));
  if(found.length>1)throw new Error('供应商绑定多个启用脚本，请修正配置');
  if(!found.length)return null;
  const s=found[0];
  if(s.approval!==scriptFingerprint(s))throw new Error('脚本内容或绑定已变化，必须重新确认后运行');
  const view=this.inspect(s);
  if(view.storageStatus!=='ready')throw new Error(view.storageError);
  // Pass the exact verified bytes to the child: it must not re-read a path after approval checks.
  return {...structuredClone(s),...view};
 }
 needsApproval(script){const prior=this.items.find(s=>s.id===script.id);return script.enabled&&prior?.approval!==scriptFingerprint(script);}
 save(input,providerIds,{approved}={}){
  const prior=input.id?this.items.find(s=>s.id===input.id):undefined,s=validateScript(input,prior,providerIds);
  if(this.items.some(x=>x.id!==s.id&&x.name.toLowerCase()===s.name.toLowerCase()))throw new Error('脚本名称重复');
  if(s.enabled&&this.items.some(x=>x.id!==s.id&&x.enabled&&x.providerIds.some(p=>s.providerIds.includes(p))))throw new Error('供应商已绑定其他启用脚本，请先停用或解绑');
  const fingerprint=scriptFingerprint(s);
  if(s.enabled&&approved!==fingerprint&&prior?.approval!==fingerprint)throw new Error('必须先确认此脚本的代码、供应商绑定和参数');
  s.approval=approved===fingerprint?fingerprint:prior?.approval||null;s.managedFile=managedFileName(s);
  const next=this.items.filter(x=>x.id!==s.id);if(next.length>=100)throw new Error('最多100个脚本');next.push(s);
  this.commit(next,this.version===1?next:[s]);
  const warning=prior&&managedFileName(prior)!==s.managedFile?this.files.removeVerified(prior):'';
  if(warning)this.warnings.push(warning);
  return {...this.get(s.id),warning};
 }
 commit(items,materialize=[]){
  const next=items.map(s=>({...s,managedFile:managedFileName(s)}));
  // Encrypt first, so unavailable credentials cannot create stray plaintext revisions.
  const content=JSON.stringify({version:2,encrypted:this.codec.encrypt(JSON.stringify(next))}),created=[];
  try{
   for(const s of materialize)if(this.files.ensure(s))created.push(s);
   safePath(this.file);atomicWrite(this.file,content);
  }catch(e){for(const s of created.reverse()){const warning=this.files.removeVerified(s);if(warning)this.warnings.push(warning);}throw e;}
  this.items=next;this.version=2;this.migrationError='';
 }
 remove(id){
  const prior=this.stored(id),next=this.items.filter(s=>s.id!==id);
  if(this.version===1){
   // An unrelated migration conflict must not make an explicitly requested unbinding impossible.
   safePath(this.file);atomicWrite(this.file,JSON.stringify({version:1,encrypted:this.codec.encrypt(JSON.stringify(next))}));this.items=next;
   try{this.commit(next,next);}catch(e){this.migrationError='旧脚本迁移未完成，原加密配置已保留：'+e.message;}
  }else this.commit(next);
  const warning=this.files.removeVerified(prior);if(warning)this.warnings.push(warning);
  return {warning};
 }
}
