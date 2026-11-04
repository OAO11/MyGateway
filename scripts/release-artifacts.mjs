import fs from'node:fs';import path from'node:path';import{createHash,randomUUID}from'node:crypto';
const versionPattern='(\\d+\\.\\d+\\.\\d+(?:-[A-Za-z0-9.-]+)?)';
const releasePattern=new RegExp(`^My-Gateway-Setup-${versionPattern}-win-x64\\.exe(\\.blockmap)?$`,'i');
function safe(file){let current=path.parse(path.resolve(file)).root;for(const part of path.resolve(file).slice(current.length).split(path.sep).filter(Boolean)){current=path.join(current,part);if(!fs.existsSync(current))continue;const s=fs.lstatSync(current);if(s.isSymbolicLink()||(s.isFile()&&s.nlink!==1))throw new Error('发布路径含链接，拒绝清理: '+current);}return path.resolve(file);}
function checkVersion(version){if(!/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(version))throw new Error('无效发布版本');}
export function setupName(version){checkVersion(version);return`My-Gateway-Setup-${version}-win-x64.exe`;}
export function verifyInstaller(file){safe(file);const s=fs.statSync(file);if(!s.isFile()||s.size<132)throw new Error('EXE不存在或为空');const fd=fs.openSync(file,'r'),head=Buffer.alloc(64),sig=Buffer.alloc(4);try{fs.readSync(fd,head,0,64,0);if(head.toString('ascii',0,2)!=='MZ')throw new Error('无效EXE');const pe=head.readUInt32LE(60);if(pe<64||pe>s.size-4)throw new Error('无效PE位置');fs.readSync(fd,sig,0,4,pe);if(!sig.equals(Buffer.from('PE\0\0')))throw new Error('无效PE签名');}finally{fs.closeSync(fd);}return{name:path.basename(file),bytes:s.size,sha256:createHash('sha256').update(fs.readFileSync(file)).digest('hex')};}
function greater(a,b){const aa=a.split('-')[0].split('.').map(Number),bb=b.split('-')[0].split('.').map(Number);for(let i=0;i<3;i++)if(aa[i]!==bb[i])return aa[i]>bb[i];return !a.includes('-')&&b.includes('-');}
function targets(releaseDir,version){const root=safe(releaseDir),latest=setupName(version);const entries=fs.readdirSync(root,{withFileTypes:true}).map(e=>({entry:e,match:e.name.match(releasePattern)})).filter(x=>x.match);for(const {entry,match}of entries){const file=path.join(root,entry.name);if(path.dirname(path.resolve(file))!==root)throw new Error('发布路径越界');safe(file);if(!entry.isFile())throw new Error('发布目标不是普通文件');if(!match[2]&&greater(match[1],version))throw new Error('存在更新版本，禁止降级后清理');}return entries.filter(x=>x.entry.name!==latest).map(x=>path.join(root,x.entry.name));}
export function cleanOldReleases({releaseDir,version,unlink=fs.unlinkSync}){
 const root=safe(releaseDir),artifact=verifyInstaller(path.join(root,setupName(version))),old=targets(root,version),removed=[],warnings=[];
 for(const file of old){try{safe(file);unlink(file);removed.push(path.basename(file));}catch{warnings.push('旧发布文件被占用或无删除权限：'+path.basename(file));}}
 safe(path.join(root,'SHA256SUMS.txt'));fs.writeFileSync(path.join(root,'SHA256SUMS.txt'),`${artifact.sha256}  ${artifact.name}\n`);return{artifact,removed,warnings};
}
export function publishInstaller({source,releaseDir,version,unlink}){
 if(path.basename(source)!==setupName(version))throw new Error('安装包名称与版本不一致');const expected=verifyInstaller(source);fs.mkdirSync(releaseDir,{recursive:true});const root=safe(releaseDir),destination=path.join(root,setupName(version));targets(root,version);
 if(!fs.existsSync(destination)||verifyInstaller(destination).sha256!==expected.sha256){const temp=path.join(root,'.setup-publish-'+randomUUID());try{fs.copyFileSync(source,temp,fs.constants.COPYFILE_EXCL);if(verifyInstaller(temp).sha256!==expected.sha256)throw new Error('发布复制校验失败');safe(destination);fs.renameSync(temp,destination);}finally{if(fs.existsSync(temp))fs.unlinkSync(temp);}}
 if(verifyInstaller(destination).sha256!==expected.sha256)throw new Error('发布校验失败，保留旧版本');return cleanOldReleases({releaseDir:root,version,unlink});
}
