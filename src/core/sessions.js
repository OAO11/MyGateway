import fs from'node:fs';import path from'node:path';import os from'node:os';import {DatabaseSync}from'node:sqlite';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_ID=/^[A-Za-z0-9][A-Za-z0-9_-]{4,150}$/;
export function sessionPaths({home=os.homedir(),env=process.env}={}){return{codex:path.resolve(env.CODEX_HOME||path.join(home,'.codex')),claude:path.resolve(env.CLAUDE_CONFIG_DIR||path.join(home,'.claude')),opencode:path.resolve(env.OPENCODE_DATA_DIR||path.join(env.XDG_DATA_HOME||path.join(home,'.local','share'),'opencode'))};}
export function displayDirectory(value){
 if(typeof value!=='string'||/[\x00-\x1f\x7f]/.test(value))return '';
 let v=value.replace(/^\\\\\?\\UNC\\/i,'\\\\').replace(/^\\\\\?\\/,'');
 if(/^[a-zA-Z]:[\\/]/.test(v)||/^\\\\[^\\]+\\[^\\]+/.test(v)){v=path.win32.normalize(v.replaceAll('/','\\'));if(!/^[a-zA-Z]:\\$/.test(v))v=v.replace(/\\+$/,'');return v;}
 return value;
}
export function directoryKey(value){
 const v=displayDirectory(value);
 if(!v||!( /^[a-zA-Z]:[\\/]/.test(v)||/^\\\\[^\\]+\\[^\\]+/.test(v)))return null;
 return v.toLowerCase();
}
const clean=s=>String(s||'').replace(/[\x00-\x1f\x7f]/g,' ').trim().slice(0,180);
const iso=(value,fallback)=>{const n=typeof value==='number'?(value<100000000000?value*1000:value):Date.parse(value);return new Date(Number.isFinite(n)?n:fallback||Date.now()).toISOString();};
function titleFrom(content){if(typeof content==='string')return clean(content);if(Array.isArray(content))return clean(content.filter(p=>p?.type==='text').map(p=>p.text).join(' '));return '';}
export function resumeCommand(session,executable){
 if(!['codex','claude','opencode'].includes(session.client)||!(session.client==='opencode'?SAFE_ID:UUID).test(session.id))throw new Error('会话 ID 无效，不能生成恢复命令');
 if(!directoryKey(session.directory))throw new Error('会话目录无效或不是 Windows 绝对路径');
 const quote=value=>"'"+value.replaceAll("'","''")+"'";
 const command=executable&&directoryKey(executable)?`& ${quote(executable)}`:session.client;
 const cli=session.client==='codex'?`${command} resume ${quote(session.id)}`:session.client==='claude'?`${command} --resume ${quote(session.id)}`:`${command} --session ${quote(session.id)}`;
 return `& { Set-Location -LiteralPath ${quote(displayDirectory(session.directory))} -ErrorAction Stop; ${cli} }`;
}
export function sessionGroups(sessions){const map=new Map();for(const s of sessions){if(!s.directoryKey)continue;const g=map.get(s.directoryKey)||{key:s.directoryKey,directory:s.directory,count:0,updatedAt:s.updatedAt};g.count++;if(s.updatedAt>g.updatedAt)g.updatedAt=s.updatedAt;map.set(g.key,g);}return [...map.values()].sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));}
function listFiles(root,depth=5,limit=5000){const out=[];let limited=false;function walk(dir,d){if(out.length>=limit){limited=true;return;}let entries;try{entries=fs.readdirSync(dir,{withFileTypes:true});}catch{return;}for(const e of entries){if(e.isSymbolicLink())continue;const p=path.join(dir,e.name);if(e.isDirectory()&&d>0)walk(p,d-1);else if(e.isFile()&&e.name.endsWith('.jsonl'))out.push(p);if(out.length>=limit){limited=true;break;}}}walk(root,depth);return{files:out,limited};}
function readJsonLines(file,maxBytes=1024*1024,tail=false){
 const stat=fs.statSync(file),fd=fs.openSync(file,'r');try{const size=Math.min(stat.size,maxBytes),start=tail?Math.max(0,stat.size-size):0,buf=Buffer.alloc(size);fs.readSync(fd,buf,0,size,start);let text=buf.toString('utf8');if(start)text=text.slice(text.indexOf('\n')+1);const lines=text.split('\n');if(!tail&&stat.size>size)lines.pop();const records=[];for(const l of lines){if(!l.trim())continue;try{records.push(JSON.parse(l));}catch{}}return records;}finally{fs.closeSync(fd);}
}
function dbRows(file,table){const db=new DatabaseSync(file,{readOnly:true});try{db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=1000;');const columns=db.prepare(`PRAGMA table_info(${table})`).all().map(x=>x.name);return{columns,query:(fields,where,order)=>db.prepare(`SELECT ${fields.filter(f=>columns.includes(f)).map(f=>'"'+f+'"').join(',')} FROM ${table} ${where||''} ORDER BY ${order} DESC LIMIT 5001`).all(),close:()=>db.close()};}catch(e){db.close();throw e;}}
export async function scanSessions(paths,{clients=['codex','claude','opencode']}={}){
 const included=new Set(clients);if([...included].some(c=>!['codex','claude','opencode'].includes(c)))throw new Error('未知客户端扫描范围');
 const sessions=[],warnings=[],sources=[];let truncated=false;
 const add=(client,data)=>{const id=data.id;if(typeof id!=='string'||!(client==='opencode'?SAFE_ID:UUID).test(id))return;const key=directoryKey(data.directory);const row={client,id,directory:displayDirectory(data.directory||''),directoryKey:key,title:clean(data.title)||'(未命名会话)',updatedAt:iso(data.updatedAt,data.mtime),createdAt:iso(data.createdAt,data.mtime),model:clean(data.model),source:data.source||client,resumable:!!key};row.key=`${client}:${id}:${key||'unknown'}`;sessions.push(row);};
 // Codex SQLite is authoritative when available; no prompt/message table is queried.
 if(included.has('codex')){
 let codexDb=false;
 if(fs.existsSync(paths.codex)){
  const dbs=fs.readdirSync(paths.codex).filter(n=>/^state_\d+\.sqlite$/.test(n)).sort((a,b)=>Number(b.match(/\d+/)[0])-Number(a.match(/\d+/)[0]));
  if(dbs.length){let conn;try{conn=dbRows(path.join(paths.codex,dbs[0]),'threads');if(!['id','cwd','title'].every(c=>conn.columns.includes(c)))throw new Error('schema');const where=conn.columns.includes('archived')?'WHERE archived = 0':'';const rows=conn.query(['id','cwd','title','source','created_at','updated_at','created_at_ms','updated_at_ms','model','name'],where,conn.columns.includes('updated_at_ms')?'updated_at_ms':'updated_at');truncated||=rows.length>5000;for(const r of rows.slice(0,5000)){if(r.source?.includes('subagent'))continue;add('codex',{id:r.id,directory:r.cwd,title:r.name||r.title,createdAt:r.created_at_ms||r.created_at,updatedAt:r.updated_at_ms||r.updated_at,model:r.model,source:'Codex SQLite'});}codexDb=true;sources.push({client:'codex',source:'SQLite',count:rows.length});}catch{warnings.push('Codex 数据库读取失败，尝试本地 JSONL；可能被占用或版本结构变化。');}finally{conn?.close();}}
 }
 if(!codexDb){const result=listFiles(path.join(paths.codex,'sessions'));truncated||=result.limited;for(const file of result.files){try{const records=readJsonLines(file,512*1024);const meta=records.find(r=>r.type==='session_meta')?.payload;if(!meta||JSON.stringify(meta.source||'').includes('subagent'))continue;const title=records.find(r=>r.type==='event_msg'&&r.payload?.type==='user_message')?.payload?.message;add('codex',{id:meta.id,directory:meta.cwd,title,createdAt:meta.timestamp,mtime:fs.statSync(file).mtimeMs,source:'Codex JSONL'});}catch{}}sources.push({client:'codex',source:'JSONL',count:result.files.length});}
 }
 if(included.has('claude')){
 // Claude history provides a cwd hint only; never guess a directory by replacing hyphens in folder names.
 const history=new Map();const historyFile=path.join(paths.claude,'history.jsonl');if(fs.existsSync(historyFile)){try{for(const r of readJsonLines(historyFile,8*1024*1024,true))if(r.sessionId&&r.project)history.set(r.sessionId,{directory:r.project,title:r.display,timestamp:r.timestamp});}catch{warnings.push('Claude history 索引不可读，将只扫描会话记录。');}}
 const projects=path.join(paths.claude,'projects');let claudeCount=0;
 if(fs.existsSync(projects)){for(const d of fs.readdirSync(projects,{withFileTypes:true})){if(!d.isDirectory()||d.isSymbolicLink())continue;const base=path.join(projects,d.name);let entries;try{entries=fs.readdirSync(base,{withFileTypes:true});}catch{continue;}
  for(const f of entries){if(!f.isFile()||!f.name.endsWith('.jsonl')||!UUID.test(f.name.slice(0,-6)))continue;if(claudeCount>=5000){truncated=true;break;}claudeCount++;try{const file=path.join(base,f.name),id=f.name.slice(0,-6),stat=fs.statSync(file);const records=readJsonLines(file),tail=stat.size>1024*1024?readJsonLines(file,128*1024,true):records;const sameRecords=records.filter(r=>r.sessionId===id&&!r.isSidechain),meta=sameRecords.find(r=>r.cwd);const user=sameRecords.find(r=>r.type==='user'&&!r.isMeta&&r.message);const name=[...tail].reverse().find(r=>r.type==='custom-title'||r.type==='summary');const hint=history.get(id);add('claude',{id,directory:meta?.cwd||hint?.directory,title:name?.customTitle||name?.summary||titleFrom(user?.message?.content)||hint?.title,createdAt:meta?.timestamp||stat.birthtimeMs,updatedAt:stat.mtimeMs,source:'Claude JSONL'});}catch{warnings.push('部分 Claude 会话正在写入或不可读，已跳过。');}}
 if(claudeCount>=5000)break;}}sources.push({client:'claude',source:'JSONL',count:claudeCount});
 }
 if(included.has('opencode')){
 let ocDb=false;const ocfile=path.join(paths.opencode,'opencode.db');
 if(fs.existsSync(ocfile)){let conn;try{conn=dbRows(ocfile,'session');if(!['id','directory','title'].every(c=>conn.columns.includes(c)))throw new Error('schema');const clauses=[];if(conn.columns.includes('parent_id'))clauses.push('parent_id IS NULL');if(conn.columns.includes('time_archived'))clauses.push('(time_archived IS NULL OR time_archived=0)');const rows=conn.query(['id','directory','title','time_created','time_updated','model'],clauses.length?'WHERE '+clauses.join(' AND '):'','time_updated');truncated||=rows.length>5000;for(const r of rows.slice(0,5000))add('opencode',{id:r.id,directory:r.directory,title:r.title,createdAt:r.time_created,updatedAt:r.time_updated,model:r.model,source:'OpenCode SQLite'});ocDb=true;sources.push({client:'opencode',source:'SQLite',count:rows.length});}catch{warnings.push('OpenCode 数据库读取失败，尝试旧存储目录。');}finally{conn?.close();}}
 if(!ocDb){const root=path.join(paths.opencode,'storage','session');let count=0;if(fs.existsSync(root)){legacyProjects:for(const project of fs.readdirSync(root,{withFileTypes:true})){if(!project.isDirectory()||project.isSymbolicLink())continue;for(const f of fs.readdirSync(path.join(root,project.name),{withFileTypes:true})){if(!f.isFile()||!f.name.endsWith('.json'))continue;if(count>=5000){truncated=true;break legacyProjects;}try{const file=path.join(root,project.name,f.name);if(fs.statSync(file).size>1024*1024)continue;const r=JSON.parse(fs.readFileSync(file,'utf8'));if(r.parentID||r.time?.archived)continue;add('opencode',{id:r.id,directory:r.directory,title:r.title,createdAt:r.time?.created,updatedAt:r.time?.updated,source:'OpenCode JSON'});count++;}catch{}}}}sources.push({client:'opencode',source:'JSON',count});}
 }
 const dedup=new Map();for(const s of sessions.sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)))if(!dedup.has(s.key))dedup.set(s.key,s);const unique=[...dedup.values()];
 return {sessions:unique,groups:sessionGroups(unique),unknownCount:unique.filter(s=>!s.directoryKey).length,warnings:[...new Set(warnings)],truncated,sources,scannedAt:new Date().toISOString()};
}
