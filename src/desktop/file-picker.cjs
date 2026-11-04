const fs=require('node:fs');const path=require('node:path');const {createHash,randomUUID}=require('node:crypto');const {safePath}=require('./storage.cjs');
const hash=buffer=>createHash('sha256').update(buffer).digest('hex');
function allowed(file,extensions){return extensions.includes(path.extname(file).slice(1).toLowerCase());}
function browseFiles({directory,extensions=[],query='',offset=0}={}){
 if(typeof directory!=='string'||!path.isAbsolute(directory))throw new Error('请输入完整的文件夹路径');
 const dir=safePath(directory);if(!fs.statSync(dir).isDirectory())throw new Error('请选择文件夹');
 const needle=String(query).slice(0,200).toLowerCase(),entries=[];
 for(const item of fs.readdirSync(dir,{withFileTypes:true})){if(item.isSymbolicLink()||(!item.isDirectory()&&!item.isFile())||(!item.isDirectory()&&!allowed(item.name,extensions))||!item.name.toLowerCase().includes(needle))continue;entries.push({name:item.name,directory:item.isDirectory()});}
 entries.sort((a,b)=>Number(b.directory)-Number(a.directory)||a.name.localeCompare(b.name,'zh-CN',{numeric:true}));
 const start=Number.isSafeInteger(offset)&&offset>=0?offset:0;return{directory:dir,parent:path.dirname(dir),entries:entries.slice(start,start+200),offset:start,total:entries.length};
}
function selectFile({mode,extensions,maxBytes=4*1024*1024},value){
 if(!value||typeof value.path!=='string'||!path.isAbsolute(value.path))throw new Error('请输入完整的文件路径');
 const file=safePath(value.path);if(!allowed(file,extensions))throw new Error('文件类型必须为 '+extensions.map(x=>'.'+x).join(' / '));
 const parent=safePath(path.dirname(file));if(!fs.statSync(parent).isDirectory())throw new Error('文件夹不存在');
 const exists=fs.existsSync(file);if(!exists){if(mode!=='save')throw new Error('所选文件不存在');return{path:file,expected:null};}
 const before=fs.statSync(file);if(!before.isFile()||before.size>maxBytes)throw new Error(`请选择不超过 ${Math.round(maxBytes/1024)} KiB 的普通文件`);
 if(mode==='save'&&value.overwrite!==true)throw new Error('文件已存在，请勾选允许覆盖或更换文件名');
 const data=fs.readFileSync(file);safePath(file);const after=fs.statSync(file);if(before.ino!==after.ino||before.size!==after.size||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs)throw new Error('选择期间文件发生变化，请重新选择');
 return{path:file,expected:hash(data),...(mode==='open'?{data}: {})};
}
function writeSelectedFile(selection,text){
 const file=safePath(selection.path);safePath(path.dirname(file));
 const verify=()=>{safePath(file);if(selection.expected===null){if(fs.existsSync(file))throw new Error('目标文件已被创建，请重新选择');}else if(!fs.existsSync(file)||hash(fs.readFileSync(file))!==selection.expected)throw new Error('目标文件已被修改，请重新选择');};verify();
 if(selection.expected===null){fs.writeFileSync(file,text,{flag:'wx',mode:0o600});return;}
 const temp=path.join(path.dirname(file),'.my-gateway-export-'+randomUUID()+'.tmp');
 try{fs.writeFileSync(temp,text,{flag:'wx',mode:0o600});verify();fs.renameSync(temp,file);}finally{if(fs.existsSync(temp))fs.unlinkSync(temp);}
}
module.exports={browseFiles,selectFile,writeSelectedFile};
