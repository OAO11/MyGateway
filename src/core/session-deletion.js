import fs from'node:fs';import path from'node:path';import {DatabaseSync}from'node:sqlite';
import {checkedPath,checkedTree,checkedDatabase,listTree,fingerprint,permanentRemove,digest}from'./deletion-safety.js';
import {directoryKey,displayDirectory,scanSessions}from'./sessions.js';import {lockIndexFiles}from'./locked-index-files.js';
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const OCID=/^ses_[A-Za-z0-9_-]+$/;
const refKeys=new Set(['id','sessionId','session_id','sessionID','threadId','thread_id','parent_thread_id','child_thread_id','parentID','parent_id','leadSessionId']);
const targetRef=(obj,ids)=>obj&&typeof obj==='object'&&Object.entries(obj).some(([k,v])=>refKeys.has(k)&&typeof v==='string'&&ids.has(v));
const includesId=(text,ids)=>[...ids].some(id=>text.includes(id));
function readJson(file,max=64*1024*1024){if(fs.statSync(file).size>max)throw new Error('共享会话索引过大，无法安全重写，未执行删除');try{return JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));}catch{throw new Error('会话索引 JSON 损坏，未执行删除');}}
const stable=value=>{
 if(Array.isArray(value))return value.map(stable);
 if(value&&typeof value==='object'&&!ArrayBuffer.isView(value))return Object.fromEntries(Object.keys(value).sort().map(key=>[key,stable(value[key])]));
 return typeof value==='bigint'?value.toString():value;
};
const encodeStable=value=>JSON.stringify(stable(value));
function scrubJson(value,ids,removed=[],keys=[]){
 if(Array.isArray(value))return value.filter(v=>{const remove=(typeof v==='string'&&ids.has(v))||targetRef(v,ids);if(remove)removed.push([keys,'item',v]);return !remove;}).map(v=>scrubJson(v,ids,removed,[...keys,'[]']));
 if(typeof value==='string'&&includesId(value,ids)&&/^[\[{]/.test(value.trim())){try{return JSON.stringify(scrubJson(JSON.parse(value),ids,removed,keys));}catch{}}
 if(!value||typeof value!=='object')return value;
 const out={};const lastSession=ids.has(value.lastSessionId);
 for(const [key,v]of Object.entries(value)){
  if(ids.has(key)||(typeof v==='string'&&ids.has(v))||(lastSession&&/^last(?:Session|Cost|API|Tool|Duration|Lines|Total|Model|Fps)/.test(key))){removed.push([[...keys,key],'field',v]);continue;}
  if(v&&typeof v==='object'&&!Array.isArray(v)&&targetRef(v,ids)){removed.push([[...keys,key],'object',v]);continue;}
  out[key]=scrubJson(v,ids,removed,[...keys,key]);
 }return out;
}
function transformIndex(text,transform){
 const ids=new Set(transform.ids),removed=[];let content;
 if(transform.kind==='json'){
  let obj;try{obj=JSON.parse(text.replace(/^\uFEFF/,''));}catch{throw new Error('会话共享索引 JSON 损坏，未执行删除');}
  content=JSON.stringify(scrubJson(obj,ids,removed),null,2);
 }else{
  content=text.split(/(?<=\n)/).filter(line=>{
   if(!includesId(line,ids))return true;
   if(transform.kind==='plain'){removed.push(line);return false;}
   let obj;try{obj=JSON.parse(line.replace(/^\uFEFF/,''));}catch{throw new Error('含所选会话的日志行正在写入或损坏，请稍后重试');}
   if(targetRef(obj,ids)||targetRef(obj.payload,ids)){removed.push(obj);return false;}
   return true;
  }).join('');
 }
 return {content:removed.length?content:null,targetStamp:digest(JSON.stringify(removed.map(encodeStable).sort())),transform};
}
function filterLines(file,ids,{plain=false}={}){
 if(fs.statSync(file).size>256*1024*1024)throw new Error('共享会话日志过大，未执行删除');
 return transformIndex(fs.readFileSync(file,'utf8'),{kind:plain?'plain':'jsonl',ids:[...ids]});
}
function schema(db){const tables=db.prepare("SELECT name,sql FROM sqlite_master WHERE type='table'").all();return tables.filter(t=>!t.name.startsWith('sqlite_')).map(t=>({...t,cols:db.prepare(`PRAGMA table_info("${t.name.replaceAll('"','""')}")`).all().map(c=>c.name)}));}
const quote=s=>'"'+s.replaceAll('"','""')+'"';
function databaseTargetStamp(db,queries){
 return digest(JSON.stringify(queries.map(q=>{
  const rows=[];for(const row of db.prepare(`SELECT * FROM ${quote(q.table)} WHERE ${q.where}`).iterate(...q.args))rows.push(digest(encodeStable(row)));
  return {table:q.table,where:q.where,args:q.args,rows:rows.sort()};
 })));
}
function queriesFor(db,client,ids,rollouts=[]){
 const list=schema(db),queries=[],arr=[...ids],place=arr.map(()=>'?').join(',');if(!arr.length)return queries;
 for(const t of list){
  if(t.name.startsWith('session_content_fts_')||t.name.startsWith('_')||t.name==='credential'||t.name==='account')continue;
  const conditions=[],args=[];
  const refs=client==='codex'?['thread_id','parent_thread_id','child_thread_id']:['session_id'];
  if(client==='codex'&&t.name==='threads')refs.push('id');
  if(client==='codex'&&t.name==='jobs')refs.push('job_key');
  if(client==='opencode'&&t.name==='session')refs.push('id','parent_id');
  if(client==='opencode'&&['event','event_sequence'].includes(t.name))refs.push('aggregate_id');
  for(const field of [...new Set(refs)])if(t.cols.includes(field)){conditions.push(`${quote(field)} IN (${place})`);args.push(...arr);}
  if(client==='codex'&&t.cols.includes('rollout_path')&&rollouts.length){conditions.push(`rollout_path IN (${rollouts.map(()=>'?').join(',')})`);args.push(...rollouts);}
  if(client==='opencode'&&t.name==='event'&&t.cols.includes('data')){
   for(const jsonPath of ['$.sessionID','$.session_id','$.info.sessionID','$.info.session_id','$.part.sessionID','$.properties.sessionID']){conditions.push(`CASE WHEN json_valid(data) THEN json_extract(data,?) END IN (${place})`);args.push(jsonPath,...arr);}
  }
  if(conditions.length)queries.push({table:t.name,where:conditions.map(x=>'('+x+')').join(' OR '),args});
 }
 const task=list.find(t=>t.name==='scheduled_task'),run=list.find(t=>t.name==='scheduled_task_run');
 if(client==='opencode'&&task?.cols.includes('session_id')&&run?.cols.includes('task_id'))queries.unshift({table:'scheduled_task_run',where:`task_id IN (SELECT id FROM scheduled_task WHERE session_id IN (${place}))`,args:[...arr]});
 return queries;
}
function dbFiles(root,client){
 if(!fs.existsSync(root))return[];
 const pattern=client==='codex'?/^(state|logs|memories|goals|queue|thread_history)_\d+\.sqlite(?:\.bak(?:\..*)?)?$/:/^opencode\.db(?:\.bak(?:\..*)?)?$/;
 const paths=fs.readdirSync(root).filter(n=>pattern.test(n)).map(n=>path.join(root,n));
 for(const entry of fs.readdirSync(root,{withFileTypes:true}))if(entry.isDirectory()&&/^backups?(?:[-_.]|$)/i.test(entry.name))for(const file of listTree(root,entry.name))if(pattern.test(path.basename(file)))paths.push(file);
 return paths.map(p=>checkedDatabase(root,p));
}
function scopeDirectories(scope,selected){
 const groups=new Map();for(const item of scope){const key=item.directoryKey||'',group=groups.get(key)||{directoryKey:key,directory:item.directory||'未记录项目目录',count:0,selected:0,related:0};group.count++;group[selected.has(item.id)?'selected':'related']++;groups.set(key,group);}
 return [...groups.values()].sort((a,b)=>b.selected-a.selected||a.directoryKey.localeCompare(b.directoryKey));
}
function relatedIds(root,client,chosen){
 const selected=new Set(chosen.map(x=>x.id)),ids=new Set(selected),files=dbFiles(root,client),records=[],edges=[];
 // Read every source first: a file-only child can own descendants in an earlier database.
 for(const file of files){const db=new DatabaseSync(file,{readOnly:true});try{
  const tables=schema(db),main=tables.find(t=>t.name===(client==='codex'?'threads':'session'));if(!main)continue;
  const fields=['id','cwd','directory','source','parent_id','rollout_path'].filter(c=>main.cols.includes(c));
  for(const row of db.prepare('SELECT '+fields.map(quote).join(',')+' FROM '+quote(main.name)).all()){
   let parent=row.parent_id;if(client==='codex'&&row.source){try{parent=JSON.parse(row.source).subagent?.thread_spawn?.parent_thread_id;}catch{}}
   records.push({id:row.id,parent,directory:row.cwd||row.directory,rollout:row.rollout_path});
  }
  if(client==='codex'&&tables.some(t=>t.name==='thread_spawn_edges'))for(const edge of db.prepare('SELECT parent_thread_id,child_thread_id FROM thread_spawn_edges').all())edges.push([edge.parent_thread_id,edge.child_thread_id]);
 }finally{db.close();}}
 if(client==='codex')for(const folder of ['sessions','archived_sessions'])for(const file of listTree(root,folder)){
  if(!file.endsWith('.jsonl'))continue;const fd=fs.openSync(file,'r');try{const buf=Buffer.alloc(Math.min(fs.statSync(file).size,256*1024));fs.readSync(fd,buf,0,buf.length,0);for(const line of buf.toString('utf8').split('\n').slice(0,4)){let meta;try{const r=JSON.parse(line);if(r.type==='session_meta')meta=r.payload;}catch{}if(!meta)continue;let source=meta.source;try{if(typeof source==='string')source=JSON.parse(source);}catch{}records.push({id:meta.id,parent:source?.subagent?.thread_spawn?.parent_thread_id,directory:meta.cwd,file});break;}}finally{fs.closeSync(fd);}
 }
 if(client==='opencode')for(const file of listTree(root,'storage/session'))if(file.endsWith('.json')){const r=readJson(file);records.push({id:r.id,parent:r.parentID||r.parent_id,directory:r.directory});}
 const children=new Map(),parents=new Map();for(const [parent,child]of [...edges,...records.filter(r=>r.parent).map(r=>[r.parent,r.id])]){
  if(!children.has(parent))children.set(parent,new Set());children.get(parent).add(child);if(!parents.has(child))parents.set(child,new Set());parents.get(child).add(parent);
 }
 const queue=[...ids];for(let i=0;i<queue.length;i++)for(const child of children.get(queue[i])||[]){
  if(typeof child!=='string'||!(client==='codex'?UUID:OCID).test(child))throw new Error('关联子会话 ID 异常，未删除');
  if(!ids.has(child)){ids.add(child);queue.push(child);}
 }
 const identity=new Map([...ids].map(id=>[id,new Map()]));for(const request of chosen)identity.get(request.id).set(request.directoryKey,request.directoryKey);
 for(const record of records)if(ids.has(record.id)){const key=directoryKey(record.directory);if(key)identity.get(record.id).set(key,displayDirectory(record.directory));}
 for(const [id,directories]of identity){
  if(directories.size>1)throw new Error('相同会话 ID 在多个目录出现，无法安全判定删除范围');
  if(!selected.has(id)&&[...(parents.get(id)||[])].some(parent=>!ids.has(parent)))throw new Error('关联子会话同时关联未选会话，无法安全判定删除范围');
 }
 const rollouts=new Set(),expectedRollouts=new Map(),fileKey=p=>process.platform==='win32'?p.toLowerCase():p;
 for(const record of records)if(ids.has(record.id)){
  if(record.file)rollouts.add(record.file);
  if(record.rollout){const p=checkedPath(root,record.rollout,{allowMissing:true}),rel=path.relative(root,p),key=fileKey(p);if(!p.endsWith('.jsonl')||!['sessions','archived_sessions'].includes(rel.split(path.sep)[0]))throw new Error('会话数据库中的记录路径异常');
   if(expectedRollouts.has(key)&&expectedRollouts.get(key).id!==record.id)throw new Error('会话文件与数据库身份不匹配：多个会话指向同一记录文件，未删除');expectedRollouts.set(key,{id:record.id,path:p});rollouts.add(p);
  }
 }
 for(const record of records)if(record.rollout&&!ids.has(record.id)&&typeof record.rollout==='string'){
  const key=fileKey(path.resolve(displayDirectory(record.rollout)));if(expectedRollouts.has(key))throw new Error('会话文件与数据库身份不匹配：多个会话指向同一记录文件，未删除');
 }
 for(const {path:file,id}of expectedRollouts.values())if(fs.existsSync(file)&&!records.some(r=>r.file&&fileKey(r.file)===fileKey(file)&&r.id===id))throw new Error('会话文件与数据库身份不匹配，未删除');
 const scope=[...ids].sort().map(id=>{const [key,directory]=[...(identity.get(id))][0]||[];return{id,directoryKey:key||'',directory:directory||'',parents:[...(parents.get(id)||[])].sort()};});
 return{ids,scope,directories:scopeDirectories(scope,selected),rollouts:[...rollouts].sort(),dbs:files};
}
export async function planSessionDeletion(paths,requests){
 if(!Array.isArray(requests)||!requests.length||requests.length>100)throw new Error('每次请选择 1–100 个会话');
 const unique=[...new Map(requests.map(r=>[`${r.client}:${r.id}`,r])).values()];const group=unique[0].directoryKey;
 if(!group||unique.some(r=>r.directoryKey!==group))throw new Error('批量删除只能包含当前项目目录的会话');
 // Check SQLite and every sidecar before even the read-only index scan opens a connection.
 for(const client of new Set(unique.map(r=>r.client)))if(['codex','opencode'].includes(client))dbFiles(path.resolve(paths[client]),client);
 const fresh=await scanSessions(paths,{clients:[...new Set(unique.map(r=>r.client))]});
 for(const r of unique){if(!['codex','claude','opencode'].includes(r.client)||!(r.client==='opencode'?OCID:UUID).test(r.id))throw new Error('会话ID无效');if(!fresh.sessions.some(s=>s.client===r.client&&s.id===r.id&&s.directoryKey===group))throw new Error('会话已变化或不属于当前目录，请刷新后重试');if(fresh.sessions.some(s=>s.client===r.client&&s.id===r.id&&s.directoryKey!==group))throw new Error('相同会话 ID 在多个目录出现，无法安全判定删除范围');}
 const groups=[],fileActions=new Map(),rewrites=new Map(),dbActions=[],allIds=new Set(),artifactCandidates=new Map();
 function addFile(root,file){if(!fs.existsSync(file))return;const p=checkedTree(root,file);fileActions.set(p,{root,path:p,stamp:fs.statSync(p).isDirectory()?'dir:'+listTree(root,path.relative(root,p)).map(f=>`${f}:${fingerprint(f)}`).sort().join('|'):fingerprint(p)});}
 function addRewrite(root,file,change){if(change.content===null)return;file=checkedPath(root,file);rewrites.set(file,{root,path:file,...change});}
 function addReferencedArtifact(root,value,allowedFolders){
  if(typeof value!=='string'||!path.isAbsolute(value)||!fs.existsSync(value))return;
  const p=path.normalize(value);
  for(const folder of allowedFolders){
   const relative=path.relative(path.join(root,folder),p);
   if(relative&&!relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative)){
    checkedPath(root,p);if(!fs.statSync(p).isFile())throw new Error('关联附件路径指向目录，拒绝扩大删除范围');
    artifactCandidates.set(p,{root,path:p});return;
   }
  }
 }
 const artifactKeys=new Set(['path','file_path','filePath','outputPath','output_path','outputFile','attachment_path','image_path']);
 function artifactRefs(value){
  if(Array.isArray(value))return value.flatMap(artifactRefs);
  if(!value||typeof value!=='object')return [];
  return Object.entries(value).flatMap(([key,v])=>artifactKeys.has(key)&&typeof v==='string'?[v]:v&&typeof v==='object'?artifactRefs(v):[]);
 }
 function addJson(root,file,ids){if(!fs.existsSync(file))return;file=checkedPath(root,file);if(fs.statSync(file).size>64*1024*1024)throw new Error('共享会话索引过大，未执行删除');const text=fs.readFileSync(file,'utf8');if(includesId(text,ids))addRewrite(root,file,transformIndex(text,{kind:'json',ids:[...ids]}));}
 for(const client of ['codex','claude','opencode']){
  const chosen=unique.filter(r=>r.client===client);if(!chosen.length)continue;
  const root=path.resolve(paths[client]);const related=client==='claude'?{ids:new Set(chosen.map(r=>r.id)),scope:chosen.map(r=>({id:r.id,directoryKey:r.directoryKey,directory:fresh.sessions.find(s=>s.client===client&&s.id===r.id&&s.directoryKey===group).directory,parents:[]})),rollouts:[],dbs:[]}:relatedIds(root,client,chosen),ids=related.ids;for(const id of ids)allIds.add(id);
  const directories=related.directories||scopeDirectories(related.scope,ids);
  const groupSummary={client,selected:chosen.length,related:ids.size-chosen.length,ids:[...ids],scope:related.scope,directories};groups.push(groupSummary);
  for(const file of related.dbs){const db=new DatabaseSync(file,{readOnly:true});try{const queries=queriesFor(db,client,ids,related.rollouts);const count=queries.reduce((n,q)=>n+Number(db.prepare(`SELECT count(*) AS n FROM ${quote(q.table)} WHERE ${q.where}`).get(...q.args).n),0);if(count)dbActions.push({root,path:file,client,queries,count,targetStamp:databaseTargetStamp(db,queries)});}finally{db.close();}}
  // Known client backup folders are included, not left as undeleted transcript copies.
  for(const entry of fs.readdirSync(root,{withFileTypes:true}))if(entry.isDirectory()&&/^backups?(?:[-_.]|$)/i.test(entry.name))for(const file of listTree(root,entry.name)){
   const name=path.basename(file);
   if(includesId(name,ids)&&!(/\.(sqlite|db)(?:\.|$)/.test(name)))addFile(root,file);
   else if(/^(history|session_index)\.jsonl(?:\..*)?$/.test(name))addRewrite(root,file,filterLines(file,ids));
   else if(name==='sessions-index.json'||/^\.codex-global-state\.json(?:\..*)?$/.test(name))addJson(root,file,ids);
  }
  if(client==='codex'){
   for(const file of related.rollouts)addFile(root,file);
   // Clean only attachment files actually referenced by rows, and only under known data roots.
   for(const file of related.dbs){const db=new DatabaseSync(file,{readOnly:true});try{const t=schema(db).find(t=>t.name==='thread_attachments');if(t?.cols.includes('payload'))for(const row of db.prepare(`SELECT payload FROM thread_attachments WHERE thread_id IN (${[...ids].map(()=>'?').join(',')})`).all(...ids)){let payload;try{payload=JSON.parse(row.payload);}catch{continue;}for(const value of artifactRefs(payload))addReferencedArtifact(root,value,['attachments','thread-attachments']);}}finally{db.close();}}
   for(const folder of ['sessions','archived_sessions'])for(const file of listTree(root,folder))if([...ids].some(id=>path.basename(file).includes(id)))addFile(root,file);
   for(const name of fs.readdirSync(root).filter(n=>/^(history|session_index)\.jsonl(?:\..*)?$/.test(n))){const file=path.join(root,name);addRewrite(root,file,filterLines(file,ids));}
   for(const folder of ['log','logs'])for(const file of listTree(root,folder))if(/\.(log|jsonl|txt)(?:\..*)?$/.test(file))addRewrite(root,file,filterLines(file,ids,{plain:true}));
   for(const folder of ['shell_snapshots','shell-snapshots','thread-writer-locks'])for(const file of listTree(root,folder))if(includesId(path.basename(file),ids))addFile(root,file);
   for(const name of fs.readdirSync(root).filter(n=>/^\.codex-global-state\.json(?:\..*)?$/.test(n)))addJson(root,path.join(root,name),ids);
  }
  if(client==='claude'){
   for(const file of listTree(root,'projects')){
    const rel=path.relative(path.join(root,'projects'),file).split(path.sep),basename=path.basename(file);
    if(rel.some(part=>ids.has(part))||[...ids].some(id=>basename===id+'.jsonl'||basename.startsWith(id+'.jsonl.'))){
     if(basename.endsWith('.jsonl')){
      if(fs.statSync(file).size>256*1024*1024)throw new Error('所选会话文件超过安全解析上限，未删除；请使用客户端原生工具处理');
      for(const line of fs.readFileSync(file,'utf8').split('\n')){let record;try{record=JSON.parse(line);}catch{continue;}
       if(typeof record.slug==='string'&&/^[A-Za-z0-9_-]+$/.test(record.slug))addReferencedArtifact(root,path.join(root,'plans',record.slug+'.md'),['plans']);
       for(const value of artifactRefs(record))addReferencedArtifact(root,value,['paste-cache','shell-snapshots']);
      }
     }addFile(root,file);continue;
    }
    if(basename==='sessions-index.json')addJson(root,file,ids);
   }
   // Remove the session-owned trees, including tool results and subagent transcripts, after validating every descendant.
   const projects=path.join(root,'projects');if(fs.existsSync(projects))for(const d of fs.readdirSync(projects,{withFileTypes:true}))if(d.isDirectory())for(const id of ids)addFile(root,path.join(projects,d.name,id));
   for(const folder of ['file-history','session-env','tasks','todos','debug','sessions','shell-snapshots','plans','tool-results','backups','daemon/attach-journal','daemon/dispatch','daemon/pty-pids']){
    const base=path.join(root,folder);if(!fs.existsSync(base))continue;
    for(const entry of fs.readdirSync(base))if([...ids].some(id=>entry===id||entry.startsWith(id+'-')||entry.startsWith(id+'.')))addFile(root,path.join(base,entry));
    if(['sessions','backups'].includes(folder))for(const file of listTree(root,folder))if(/\.json(?:\.backup\..*)?$/.test(file)){
     const text=fs.readFileSync(file,'utf8');if(!includesId(text,ids))continue;const data=readJson(file);if(folder==='sessions'&&targetRef(data,ids))addFile(root,file);else addJson(root,file,ids);
    }
   }
   for(const folder of ['tasks','teams','daemon/dispatch','daemon/pty-pids'])for(const file of listTree(root,folder)){if(path.extname(file)!=='.json')continue;const text=fs.readFileSync(file,'utf8');if(!includesId(text,ids))continue;const value=readJson(file);if(targetRef(value,ids))addFile(root,file);else addJson(root,file,ids);}
   for(const name of fs.readdirSync(root).filter(n=>/^history\.jsonl(?:\..*)?$/.test(n))){const file=path.join(root,name);addRewrite(root,file,filterLines(file,ids));}
   // Only known Claude config locations, never a guessed <custom-data-dir>.json sibling.
   const configs=[path.join(root,'.claude.json')];if(path.basename(root).toLowerCase()==='.claude')configs.push(path.join(path.dirname(root),'.claude.json'));
   for(const config of configs)if(fs.existsSync(config))addJson(path.dirname(config),config,ids);
   addJson(root,path.join(root,'daemon','roster.json'),ids);
   for(const name of ['daemon.log','auto-retry.log']){const file=path.join(root,name);if(fs.existsSync(file))addRewrite(root,file,filterLines(file,ids,{plain:true}));}
  }
  if(client==='opencode'){
   const messageIds=new Set();
   for(const file of related.dbs){const db=new DatabaseSync(file,{readOnly:true});try{
    const tables=schema(db);if(tables.some(t=>t.name==='message'&&t.cols.includes('session_id')))for(const row of db.prepare(`SELECT id FROM message WHERE session_id IN (${[...ids].map(()=>'?').join(',')})`).all(...ids))messageIds.add(row.id);
    for(const table of ['part','message'])if(tables.some(t=>t.name===table&&t.cols.includes('session_id')&&t.cols.includes('data')))for(const row of db.prepare(`SELECT data FROM ${table} WHERE session_id IN (${[...ids].map(()=>'?').join(',')})`).all(...ids)){let value;try{value=JSON.parse(row.data);}catch{continue;}for(const v of artifactRefs(value))addReferencedArtifact(root,v,['tool-output']);}
   }finally{db.close();}}
   const storageFiles=listTree(root,'storage');for(const file of storageFiles){const parts=path.relative(path.join(root,'storage'),file).split(path.sep);if(parts[0]==='message'&&parts.some(p=>ids.has(p)))messageIds.add(path.basename(file).replace(/\.json$/,''));}
   for(const file of storageFiles){const parts=path.relative(path.join(root,'storage'),file).split(path.sep),basename=path.basename(file).replace(/\.json$/,'');if(parts.some(p=>ids.has(p)||messageIds.has(p))||ids.has(basename)||messageIds.has(basename))addFile(root,file);}
   for(const folder of ['tool-output','log'])for(const file of listTree(root,folder)){if(includesId(path.basename(file),ids))addFile(root,file);else if(folder==='log')addRewrite(root,file,filterLines(file,ids,{plain:true}));}
  }
 }
 // Reference-only artifacts (paste cache, plans, attachments, tool output) can be shared.
 // Refuse rather than remove another session's data. Transcript text never directly becomes a delete instruction.
 for(const artifact of artifactCandidates.values()){
  const client=['codex','claude','opencode'].find(c=>path.resolve(paths[c])===artifact.root);
  const ids=new Set(groups.find(g=>g.client===client)?.ids||[]);
  const referenced=text=>text.includes(path.basename(artifact.path));
  const scheduled=file=>[...fileActions.values()].some(a=>file===a.path||file.startsWith(a.path+path.sep));
  const transcriptFolders=client==='claude'?['projects']:client==='codex'?['sessions','archived_sessions']:['storage'];
  for(const folder of transcriptFolders)for(const file of listTree(artifact.root,folder)){
   if(scheduled(file)||!(/\.jsonl$|\.json$/.test(file)))continue;
   if(fs.statSync(file).size>256*1024*1024)throw new Error('其他会话过大，无法核实关联附件是否独占，未执行删除');
   if(referenced(fs.readFileSync(file,'utf8')))throw new Error('关联附件被未选会话引用；为避免误删，未执行删除。请单独处理共享附件');
  }
  for(const dbFile of client==='claude'?[]:dbFiles(artifact.root,client)){
   const db=new DatabaseSync(dbFile,{readOnly:true});
   try{
    const tables=schema(db),checks=client==='codex'?[['thread_attachments','thread_id','payload']]:[['message','session_id','data'],['part','session_id','data']];
    for(const [table,field,data]of checks)if(tables.some(t=>t.name===table&&t.cols.includes(field)&&t.cols.includes(data))){
     const sql=`SELECT ${quote(data)} AS body FROM ${quote(table)} WHERE ${quote(field)} NOT IN (${[...ids].map(()=>'?').join(',')})`;
     for(const row of db.prepare(sql).iterate(...ids))if(referenced(String(row.body||'')))throw new Error('关联附件被未选会话引用；为避免误删，未执行删除');
    }
   }finally{db.close();}
  }
  addFile(artifact.root,artifact.path);
 }
 // A file inside an already scheduled tree must not be separately deleted or rewritten.
 const deletions=[...fileActions.values()].filter(a=>![...fileActions.values()].some(parent=>parent.path!==a.path&&a.path.startsWith(parent.path+path.sep)));
 const updates=[...rewrites.values()].filter(a=>!deletions.some(d=>a.path===d.path||a.path.startsWith(d.path+path.sep)));
 const token=digest(JSON.stringify({requests:unique,scope:groups.map(g=>[g.client,g.scope]),files:deletions.map(a=>[a.path,a.stamp]),updates:updates.map(a=>[a.path,a.targetStamp]),dbs:dbActions.map(a=>[a.path,a.targetStamp])}));
 return {requests:unique,directoryKey:group,groups,files:deletions,updates,dbs:dbActions,token,allIds:[...allIds]};
}
export function deletionSummary(plan){
 const related=plan.groups.reduce((n,g)=>n+g.related,0),directories=new Map(),details=[];let crossDirectoryRelated=0;
 const names={codex:'Codex',claude:'Claude Code',opencode:'OpenCode'};
 for(const group of plan.groups){details.push(names[group.client]||group.client);for(const item of group.directories){
  const key=item.directoryKey,entry=directories.get(key)||{directoryKey:key,directory:item.directory,count:0,selected:0,related:0};for(const field of ['count','selected','related'])entry[field]+=item[field];directories.set(key,entry);
  if(key&&key!==plan.directoryKey)crossDirectoryRelated+=item.related;
  details.push(item.directory+'：'+(item.selected?'所选 '+item.selected+' 个会话':'')+(item.selected&&item.related?'，':'')+(item.related?'关联子会话 '+item.related+' 个':''));
 }}
 return{token:plan.token,count:plan.requests.length,related,crossDirectoryRelated,directories:[...directories.values()],files:plan.files.length,indexes:plan.updates.length,databases:plan.dbs.length,groups:plan.groups.map(g=>({client:g.client,count:g.selected,related:g.related})),details,detailsLabel:'查看涉及的项目目录',text:'将永久删除所选 '+plan.requests.length+' 个会话'+(related?'及 '+related+' 个关联子会话':'')+'，不经过回收站，无法撤销。',warning:(crossDirectoryRelated?'包含其他项目目录中的 '+crossDirectoryRelated+' 个关联子会话，将一并删除；只清理会话记录，项目文件保留。':'')+'无需退出 CLI。若所选会话仍在对话，客户端可能再次保存新记录。'};
}
export async function deleteSessionsPermanently(paths,requests,{expected,onProgress=()=>{}}={}){
 onProgress('validating');const plan=await planSessionDeletion(paths,requests);if(!expected||plan.token!==expected)throw new Error('所选会话记录在确认后发生变化，请稍后重试；无需退出其他 CLI');
 const result={deleted:0,partial:false,errors:[],warnings:[],ids:plan.allIds};const opened=[];let indexes=null;
 try{
  // Lock the shared files first. New data written by other sessions before the lock is merged, not overwritten.
  onProgress('deleting');indexes=await lockIndexFiles(plan.updates);
  const updates=plan.updates.map(action=>{
   const current=indexes.contents.get(action.path),changed=transformIndex(current,action.transform);
   if(changed.targetStamp!==action.targetStamp)throw new Error('所选会话的共享记录正在变化，请稍后重试');
   return {...action,content:changed.content??current};
  });
  // Brief database write locks, rather than a blanket process-name ban. Other open readers are allowed.
  for(const action of plan.dbs){
   checkedDatabase(action.root,action.path);const db=new DatabaseSync(action.path);opened.push({db,action,committed:false});
   db.exec('PRAGMA busy_timeout=3000; PRAGMA foreign_keys=OFF; PRAGMA secure_delete=ON; BEGIN IMMEDIATE;');
   if(databaseTargetStamp(db,action.queries)!==action.targetStamp)throw new Error('所选会话数据库记录在确认后变化，请稍后重试');
  }
  for(const item of opened){
   for(const t of schema(item.db))if(/USING\s+fts5/i.test(t.sql||''))item.db.prepare(`INSERT INTO ${quote(t.name)} (${quote(t.name)}, rank) VALUES ('secure-delete', 1)`).run();
   for(const q of item.action.queries)item.db.prepare(`DELETE FROM ${quote(q.table)} WHERE ${q.where}`).run(...q.args);
  }
  for(const action of plan.files){checkedTree(action.root,action.path);const stamp=fs.statSync(action.path).isDirectory()?'dir:'+listTree(action.root,path.relative(action.root,action.path)).map(f=>`${f}:${fingerprint(f)}`).sort().join('|'):fingerprint(action.path);if(stamp!==action.stamp)throw new Error('所选会话文件正在变化，请稍后重试');}
  for(const action of plan.files){result.partial=true;permanentRemove(action.root,action.path);}
  if(updates.length){result.partial=true;await indexes.write(updates);}
  for(const item of opened){item.db.exec('COMMIT');item.committed=true;result.partial=true;}
  // Index locks cover only the merge; vacuum/checkpoint can wait on unrelated readers without blocking file appenders.
  if(indexes){await indexes.release();indexes=null;}
  onProgress('cleaning');
  // Keep compatibility with other live readers: clean free pages now if possible; report deferred cleanup, never claim it happened.
  for(const item of opened){
   for(const q of item.action.queries)if(Number(item.db.prepare(`SELECT count(*) AS n FROM ${quote(q.table)} WHERE ${q.where}`).get(...q.args).n))throw new Error('所选会话记录被客户端重新写入，删除未完成');
   try{
    const before=item.db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
    if(before?.busy){result.warnings.push('记录已删除；数据库被其他会话读取，历史 WAL 清理暂未完成。');continue;}
    item.db.exec('VACUUM');const after=item.db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();if(after?.busy)result.warnings.push('记录已删除；数据库清理暂被其他会话占用。');
   }catch{result.warnings.push('记录已删除；数据库空闲页清理暂被其他会话占用。');}
  }
  for(const action of plan.files)if(fs.existsSync(action.path))throw new Error('所选会话文件被客户端重新创建，删除未完成');
  result.deleted=plan.requests.length;result.partial=false;result.removed=plan.groups.map(g=>({client:g.client,ids:g.ids}));
 }catch(e){
  for(const item of opened)if(!item.committed){try{item.db.exec('ROLLBACK');}catch{}}
  const message=/database is locked|SQLITE_BUSY/i.test(e.message)?'所选会话数据库暂被写入占用，请稍后重试，无需退出所有 CLI':e.message;
  result.errors.push(message);if(!result.partial)throw new Error(message);
 }finally{
  for(const item of opened){try{item.db.close();}catch{}}
  if(indexes){try{await indexes.release();}catch{result.warnings.push('会话索引锁释放异常，请刷新核对结果。');}}
 }
 result.warnings=[...new Set(result.warnings)];return result;
}
