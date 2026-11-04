import fs from'node:fs';import path from'node:path';import {createHash}from'node:crypto';
const localPath=p=>process.platform==='win32'?p.replace(/^\\\\\?\\UNC\\/i,'\\\\').replace(/^\\\\\?\\/,''):p;
export const digest=data=>createHash('sha256').update(data).digest('hex');
export function checkedPath(root,target,{allowMissing=false}={}){
 const base=path.resolve(localPath(root)),full=path.resolve(localPath(target)),rel=path.relative(base,full);
 if(!rel||rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel))throw new Error('删除目标不在指定客户端数据目录内');
 if(!fs.existsSync(base))throw new Error('客户端数据目录不存在');
 // Reject junctions/reparse symlinks, including in ancestor components of the configured root.
 let current=path.parse(full).root;
 for(const component of full.slice(current.length).split(path.sep).filter(Boolean)){
  current=path.join(current,component);
  let stat;try{stat=fs.lstatSync(current);}catch(e){if(allowMissing&&e.code==='ENOENT')return full;throw e;}
  if(stat.isSymbolicLink())throw new Error('拒绝删除符号链接或目录联接中的会话数据');
  if(current===full&&stat.isFile()&&stat.nlink>1)throw new Error('会话数据文件存在硬链接，无法保证独立删除');
 }
 const realRoot=fs.realpathSync(base),real=fs.realpathSync(full),realRel=path.relative(realRoot,real);
 if(!realRel||realRel==='..'||realRel.startsWith('..'+path.sep)||path.isAbsolute(realRel))throw new Error('删除目标解析后越过客户端数据目录');
 return full;
}
export function checkedTree(root,target){const full=checkedPath(root,target);const stat=fs.lstatSync(full);if(stat.isDirectory())for(const item of fs.readdirSync(full)){checkedTree(root,path.join(full,item));}return full;}
export function listTree(root,subpath='',limit=30000){
 const start=path.join(root,subpath),files=[];if(!fs.existsSync(start))return files;const walk=p=>{
  const stat=fs.lstatSync(p);if(stat.isSymbolicLink())throw new Error('会话数据目录含符号链接，无法保证安全删除');
  if(stat.isDirectory()){for(const name of fs.readdirSync(p)){if(files.length>=limit)throw new Error('会话文件过多，超出本次安全扫描上限，未执行删除');walk(path.join(p,name));}}
  else files.push(p);
 };if(subpath)checkedPath(root,start);walk(start);return files;
}
export function fingerprint(file){const stat=fs.statSync(file);return `${stat.size}:${stat.mtimeMs}:${digest(fs.readFileSync(file))}`;}
export function permanentRemove(root,file){const full=checkedTree(root,file);if(fs.lstatSync(full).isDirectory())fs.rmSync(full,{recursive:true,force:false});else fs.unlinkSync(full);}

export function checkedDatabase(root,file){
 const full=checkedPath(root,file);
 for(const suffix of ['-wal','-shm','-journal'])if(fs.existsSync(full+suffix))checkedPath(root,full+suffix);
 return full;
}
