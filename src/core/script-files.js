// Managed, content-addressed copies. Never records, moves or deletes an import's original path.
import fs from 'node:fs';
import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {safePath,ensureDirectory}=require('../desktop/storage.cjs');
export const MAX_SCRIPT_BYTES=512*1024;
export const scriptCodeHash=code=>createHash('sha256').update(code).digest('hex');
export function managedFileName(script){
 if(!/^s_[a-f0-9]{16}$/.test(script.id)||typeof script.code!=='string')throw new Error('脚本ID或代码无效');
 return `${script.id}-${scriptCodeHash(script.code)}.cjs`;
}
function failure(status,message){return Object.assign(new Error(message),{storageStatus:status});}
export class ScriptFiles {
 constructor(directory){this.directory=path.resolve(directory);}
 file(script){
  const name=managedFileName(script);
  if(script.managedFile&&script.managedFile!==name)throw new Error('脚本托管路径无效');
  const file=path.resolve(this.directory,name);
  if(path.dirname(file)!==this.directory)throw new Error('脚本托管路径越界');
  return file;
 }
 openDirectory(){ensureDirectory(this.directory);return this.directory;}
 read(script){
  const file=this.file(script);let fd;
  try{
   safePath(file);
   fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
   const stat=fs.fstatSync(fd);
   if(!stat.isFile()||stat.nlink!==1)throw new Error('脚本副本必须为无硬链接的普通文件');
   if(stat.size>MAX_SCRIPT_BYTES)throw new Error('脚本副本超过512 KiB大小限制');
   // Bound allocations/reads even if another application grows the file concurrently.
   const bytes=Buffer.alloc(Math.min(stat.size+1,MAX_SCRIPT_BYTES+1));let length=0;
   while(length<bytes.length){const n=fs.readSync(fd,bytes,length,bytes.length-length,null);if(!n)break;length+=n;}
   const after=fs.fstatSync(fd);
   if(length>MAX_SCRIPT_BYTES)throw new Error('脚本副本超过512 KiB大小限制');
   if(after.size!==stat.size||length!==stat.size||after.mtimeMs!==stat.mtimeMs)throw new Error('脚本副本正在被修改，请稍后重试');
   let code;try{code=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes.subarray(0,length));}catch{throw new Error('脚本副本不是有效UTF-8编码');}
   return {code,status:code===script.code?'ready':'changed'};
  }catch(e){
   if(e.code==='ENOENT')throw failure('missing','脚本副本缺失，请在编辑器中保存恢复，或重新导入；不会从原文件或备份自动运行。');
   throw failure('error','脚本副本无法读取：'+e.message);
  }finally{if(fd!==undefined)fs.closeSync(fd);}
 }
 ensure(script){
  ensureDirectory(this.directory);const file=this.file(script);safePath(file);
  const verify=()=>{if(this.read(script).status!=='ready')throw failure('conflict','script目录已有同名但内容不同的文件，未覆盖。请先移走冲突文件或在编辑器中重新确认实际代码。');};
  if(fs.existsSync(file)){verify();return false;}
  const temp=file+'.tmp-'+randomUUID();let published=false;
  try{
   const fd=fs.openSync(temp,'wx',0o600);
   try{fs.writeFileSync(fd,script.code,'utf8');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
   safePath(file);
   try{
    // Atomic, no-replace publication on NTFS. Remove the temporary link before any safePath read.
    try{fs.linkSync(temp,file);}catch(e){
     if(!['EPERM','ENOTSUP','EOPNOTSUPP','EXDEV','ENOSYS'].includes(e.code))throw e;
     // FAT/exFAT: exclusive copy, verified before committing the registry. Never overwrite a collision.
     fs.copyFileSync(temp,file,fs.constants.COPYFILE_EXCL);
    }
    published=true;
   }catch(e){if(e.code!=='EEXIST')throw e;}
   fs.unlinkSync(temp);verify();return published;
  }catch(e){
   if(published)this.removeVerified(script);
   throw e;
  }finally{if(fs.existsSync(temp)){safePath(temp);fs.unlinkSync(temp);}}
 }
 removeVerified(script){
  const file=this.file(script);
  try{
   if(!fs.existsSync(file))return '';
   if(this.read(script).status!=='ready')return '旧托管副本已被外部修改，已保留：'+file;
   safePath(file);fs.unlinkSync(file);return '';
  }catch{return '托管副本被占用、含链接或无法校验，已保留：'+file;}
 }
}
