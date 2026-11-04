import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {sessionPaths,directoryKey,scanSessions} from '../src/core/sessions.js';
import {planSessionDeletion,deletionSummary,deleteSessionsPermanently} from '../src/core/session-deletion.js';

const A='019f0000-1111-7222-8333-444444444444',B='019f0000-1111-7222-8333-444444444445',C='019f0000-1111-7222-8333-444444444446',D='019f0000-1111-7222-8333-444444444447';
const write=(file,data)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,typeof data==='string'?data:JSON.stringify(data));};
function fixture(){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'gw-cross-delete-')),paths=sessionPaths({home:path.join(root,'clients'),env:{}}),directories=['Alpha','Beta','Gamma'].map(name=>path.join(root,'projects',name));
 for(const folder of Object.values(paths))fs.mkdirSync(folder,{recursive:true});
 for(const folder of directories)write(path.join(folder,'source.txt'),'USER PROJECT SOURCE');
 return{root,paths,directories,request:(client,id)=>({client,id,directoryKey:directoryKey(directories[0])})};
}
function clean(f){const real=fs.realpathSync(f.root);assert.equal(path.dirname(real).toLowerCase(),fs.realpathSync(os.tmpdir()).toLowerCase());assert.ok(path.basename(real).startsWith('gw-cross-delete-'));fs.rmSync(real,{recursive:true,force:true});}
function transcript(f,id,directory,parent){const file=path.join(f.paths.codex,'sessions','2026',`rollout-${id}.jsonl`);write(file,JSON.stringify({type:'session_meta',payload:{id,cwd:directory,source:parent?{subagent:{thread_spawn:{parent_thread_id:parent}}}:'cli'}})+'\n');return file;}
function codexDatabase(f,name='state_5.sqlite'){
 const file=path.join(f.paths.codex,name),db=new DatabaseSync(file);
 db.exec('CREATE TABLE threads(id TEXT PRIMARY KEY,cwd TEXT,title TEXT,source TEXT,archived INT,created_at INT,updated_at INT,rollout_path TEXT);CREATE TABLE thread_spawn_edges(parent_thread_id TEXT,child_thread_id TEXT);CREATE TABLE thread_attachments(id TEXT,thread_id TEXT,payload TEXT)');
 return{file,db,add(id,directory,parent){const log=transcript(f,id,directory,parent);db.prepare('INSERT INTO threads VALUES(?,?,?,?,?,?,?,?)').run(id,directory,id,parent?JSON.stringify({subagent:{thread_spawn:{parent_thread_id:parent}}}):'cli',0,10,20,log);return log;}};
}
async function remove(f,requests){const plan=await planSessionDeletion(f.paths,requests);return{plan,result:await deleteSessionsPermanently(f.paths,requests,{expected:plan.token})};}
function projectsIntact(f){for(const folder of f.directories)assert.equal(fs.readFileSync(path.join(folder,'source.txt'),'utf8'),'USER PROJECT SOURCE');}

test('Codex deletion follows cross-project descendants and cycles, preserving unrelated sessions in those directories',async()=>{
 const f=fixture();try{
  const {db,file,add}=codexDatabase(f),[alpha,beta,gamma]=f.directories;
  const logs=[add(A,alpha),add(C,beta,A),add(D,gamma,C)],keep=add(B,beta);
  for(const [parent,child]of [[A,C],[C,D],[D,C]])db.prepare('INSERT INTO thread_spawn_edges VALUES(?,?)').run(parent,child);db.close();
  const requests=[f.request('codex',A)],plan=await planSessionDeletion(f.paths,requests),summary=deletionSummary(plan);
  assert.equal(summary.count,1);assert.equal(summary.related,2);assert.equal(summary.crossDirectoryRelated,2);
  assert.deepEqual(summary.directories.map(d=>[d.directoryKey,d.count]),[[directoryKey(alpha),1],[directoryKey(beta),1],[directoryKey(gamma),1]]);
  assert.ok(summary.warning.includes('其他项目目录'));assert.ok(summary.details.some(line=>line.includes(beta)));
  const result=await deleteSessionsPermanently(f.paths,requests,{expected:plan.token});assert.equal(result.deleted,1);assert.equal(result.partial,false);
  assert.deepEqual(new Set(result.removed[0].ids),new Set([A,C,D]));for(const log of logs)assert.equal(fs.existsSync(log),false);assert.equal(fs.existsSync(keep),true);
  const check=new DatabaseSync(file,{readOnly:true});try{assert.deepEqual(check.prepare('SELECT id FROM threads').all().map(r=>r.id),[B]);assert.equal(check.prepare('SELECT count(*) AS n FROM thread_spawn_edges').get().n,0);}finally{check.close();}projectsIntact(f);
 }finally{clean(f);}
});

test('Codex collects descendants across older databases and file metadata before computing the full graph',async()=>{
 const f=fixture();try{
  const [alpha,beta,gamma]=f.directories,older=codexDatabase(f,'state_4.sqlite');const grandchild=older.add(D,gamma,C);older.db.close();
  const latest=codexDatabase(f);const parent=latest.add(A,alpha),keep=latest.add(B,beta);latest.db.close();const child=transcript(f,C,beta,A);
  const {plan,result}=await remove(f,[f.request('codex',A)]);assert.equal(plan.groups[0].related,2);assert.equal(result.partial,false);
  for(const file of [parent,child,grandchild])assert.equal(fs.existsSync(file),false);assert.equal(fs.existsSync(keep),true);
  const check=new DatabaseSync(older.file,{readOnly:true});try{assert.equal(check.prepare('SELECT count(*) AS n FROM threads').get().n,0);}finally{check.close();}projectsIntact(f);
 }finally{clean(f);}
});

test('Codex file-only descendants in other directories are removed with their parent',async()=>{
 const f=fixture();try{const [alpha,beta,gamma]=f.directories,logs=[transcript(f,A,alpha),transcript(f,C,beta,A),transcript(f,D,gamma,C)],keep=transcript(f,B,beta);
  const {result}=await remove(f,[f.request('codex',A)]);assert.equal(result.deleted,1);for(const file of logs)assert.equal(fs.existsSync(file),false);assert.equal(fs.existsSync(keep),true);projectsIntact(f);
 }finally{clean(f);}
});

test('OpenCode database and old storage descendants across projects are removed; unrelated sessions and messages remain',async()=>{
 const f=fixture();try{
  const [alpha,beta,gamma]=f.directories,file=path.join(f.paths.opencode,'opencode.db'),db=new DatabaseSync(file);
  db.exec('CREATE TABLE session(id TEXT PRIMARY KEY,directory TEXT,title TEXT,parent_id TEXT,time_created INT,time_updated INT,time_archived INT);CREATE TABLE message(id TEXT,session_id TEXT,data TEXT)');
  for(const [id,directory,parent]of [['ses_parent',alpha,null],['ses_child',beta,'ses_parent'],['ses_other',beta,null]]){db.prepare('INSERT INTO session VALUES(?,?,?,?,?,?,?)').run(id,directory,id,parent,10,20,null);db.prepare('INSERT INTO message VALUES(?,?,?)').run('msg_'+id,id,'content '+id);}db.close();
  const legacy=path.join(f.paths.opencode,'storage','session','gamma','ses_grandchild.json');write(legacy,{id:'ses_grandchild',directory:gamma,parentID:'ses_child',time:{created:10000,updated:20000}});
  const message=path.join(f.paths.opencode,'storage','message','ses_grandchild','msg_grandchild.json');write(message,{id:'msg_grandchild',sessionID:'ses_grandchild'});
  const {plan,result}=await remove(f,[f.request('opencode','ses_parent')]);assert.equal(deletionSummary(plan).crossDirectoryRelated,2);assert.equal(result.partial,false);assert.equal(fs.existsSync(legacy),false);assert.equal(fs.existsSync(message),false);
  const check=new DatabaseSync(file,{readOnly:true});try{assert.deepEqual(check.prepare('SELECT id FROM session').all().map(r=>r.id),['ses_other']);assert.deepEqual(check.prepare('SELECT session_id FROM message').all().map(r=>r.session_id),['ses_other']);}finally{check.close();}projectsIntact(f);
 }finally{clean(f);}
});

test('OpenCode file-only cross-project descendants and their messages are removed without sweeping a project',async()=>{
 const f=fixture();try{
  const files=[];for(const [id,index,parentID]of [['ses_parent',0,null],['ses_child',1,'ses_parent'],['ses_grandchild',2,'ses_child'],['ses_other',1,null]]){const file=path.join(f.paths.opencode,'storage','session','p'+index,id+'.json');write(file,{id,directory:f.directories[index],parentID,title:id,time:{created:10000,updated:20000}});files.push([id,file]);write(path.join(f.paths.opencode,'storage','message',id,'msg_'+id+'.json'),{id:'msg_'+id,sessionID:id});}
  const {result}=await remove(f,[f.request('opencode','ses_parent')]);assert.equal(result.partial,false);for(const [id,file]of files)assert.equal(fs.existsSync(file),id==='ses_other');projectsIntact(f);
 }finally{clean(f);}
});

test('a descendant ID copied into a different project is ambiguous and cannot be deleted',async()=>{
 const f=fixture();try{const [alpha,beta,gamma]=f.directories,{db,add}=codexDatabase(f),parent=add(A,alpha),child=add(C,beta,A);db.close();const copy=path.join(f.paths.codex,'sessions','copy',`rollout-${C}.jsonl`);write(copy,JSON.stringify({type:'session_meta',payload:{id:C,cwd:gamma,source:{subagent:{thread_spawn:{parent_thread_id:A}}}}}));
  await assert.rejects(()=>planSessionDeletion(f.paths,[f.request('codex',A)]),/多个目录/);for(const file of [parent,child,copy])assert.equal(fs.existsSync(file),true);
 }finally{clean(f);}
});

test('a cross-project descendant also owned by an unselected parent blocks the whole operation',async()=>{
 const f=fixture();try{const [alpha,beta]=f.directories,{db,add}=codexDatabase(f),parent=add(A,alpha),child=add(C,beta,A),keep=add(B,beta);db.prepare('INSERT INTO thread_spawn_edges VALUES(?,?)').run(B,C);db.close();
  await assert.rejects(()=>planSessionDeletion(f.paths,[f.request('codex',A)]),/未选会话/);for(const file of [parent,child,keep])assert.equal(fs.existsSync(file),true);
 }finally{clean(f);}
});

test('a cross-project child sharing an attachment with an unrelated session blocks the whole operation',async()=>{
 const f=fixture();try{const [alpha,beta]=f.directories,{db,add}=codexDatabase(f),parent=add(A,alpha),child=add(C,beta,A),keep=add(B,beta),artifact=path.join(f.paths.codex,'attachments','shared.txt');write(artifact,'SHARED');for(const id of [C,B])db.prepare('INSERT INTO thread_attachments VALUES(?,?,?)').run(id,id,JSON.stringify({filePath:artifact}));db.close();
  await assert.rejects(()=>planSessionDeletion(f.paths,[f.request('codex',A)]),/未选会话/);for(const file of [parent,child,keep,artifact])assert.equal(fs.existsSync(file),true);
 }finally{clean(f);}
});

test('new cross-project descendants after confirmation require a new confirmation and remove nothing',async()=>{
 const f=fixture();try{const [alpha,beta,gamma]=f.directories,{db,add}=codexDatabase(f),parent=add(A,alpha),child=add(C,beta,A);db.close();const requests=[f.request('codex',A)],plan=await planSessionDeletion(f.paths,requests),grandchild=transcript(f,D,gamma,C);
  await assert.rejects(()=>deleteSessionsPermanently(f.paths,requests,{expected:plan.token}),/确认后发生变化/);for(const file of [parent,child,grandchild])assert.equal(fs.existsSync(file),true);
 }finally{clean(f);}
});

test('moving an associated child to a new directory after confirmation changes the approved scope',async()=>{
 const f=fixture();try{const [alpha,beta,gamma]=f.directories,parent=transcript(f,A,alpha),child=transcript(f,C,beta,A),requests=[f.request('codex',A)],plan=await planSessionDeletion(f.paths,requests);transcript(f,C,gamma,A);
  await assert.rejects(()=>deleteSessionsPermanently(f.paths,requests,{expected:plan.token}),/确认后发生变化/);assert.equal(fs.existsSync(parent),true);assert.equal(fs.existsSync(child),true);
 }finally{clean(f);}
});

test('explicit batch selection still cannot mix unrelated project directories',async()=>{
 const f=fixture();try{const [alpha,beta]=f.directories,parent=transcript(f,A,alpha),other=transcript(f,B,beta);
  await assert.rejects(()=>planSessionDeletion(f.paths,[f.request('codex',A),{client:'codex',id:B,directoryKey:directoryKey(beta)}]),/批量删除只能/);assert.equal(fs.existsSync(parent),true);assert.equal(fs.existsSync(other),true);
 }finally{clean(f);}
});

test('a cross-project child rollout path outside the client data root remains forbidden',async()=>{
 const f=fixture();try{const [alpha,beta]=f.directories,{db,add}=codexDatabase(f),parent=add(A,alpha),child=add(C,beta,A),outside=path.join(beta,'source.txt');db.prepare('UPDATE threads SET rollout_path=? WHERE id=?').run(outside,C);db.close();
  await assert.rejects(()=>planSessionDeletion(f.paths,[f.request('codex',A)]),/客户端数据目录/);for(const file of [parent,child,outside])assert.equal(fs.existsSync(file),true);projectsIntact(f);
 }finally{clean(f);}
});
