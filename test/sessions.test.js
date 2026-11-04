import assert from'node:assert/strict';import {test}from'node:test';import fs from'node:fs';import path from'node:path';import os from'node:os';import {DatabaseSync}from'node:sqlite';
import {scanSessions,sessionPaths,directoryKey,displayDirectory,resumeCommand,sessionGroups}from'../src/core/sessions.js';
const uid='019f0000-1111-7222-8333-444444444444';
function fixture(){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gw-session-'));return{dir,paths:sessionPaths({home:dir,env:{}})};}
function cleanup(dir){const real=fs.realpathSync(dir);assert.equal(path.dirname(real).toLowerCase(),fs.realpathSync(os.tmpdir()).toLowerCase());assert.ok(path.basename(real).startsWith('gw-session-'));fs.rmSync(real,{recursive:true,force:true});}
test('directory isolation normalizes Windows spelling but not sibling paths or repo names',()=>{
 assert.equal(directoryKey('D:\\Work\\A\\'),directoryKey('d:/work/a'));assert.equal(directoryKey('\\\\?\\D:\\Work\\A'),directoryKey('D:\\Work\\A'));
 assert.notEqual(directoryKey('D:\\Work\\A'),directoryKey('D:\\Work\\AB'));assert.notEqual(directoryKey('D:\\a\\repo'),directoryKey('D:\\b\\repo'));assert.equal(directoryKey('relative'),null);assert.equal(directoryKey('D:\\bad\x1b[2J'),null);
});
test('resume commands use explicit ID and exact directory with PowerShell escaping',()=>{
 const s={client:'claude',id:uid,directory:"D:\\O'Brien;$(malicious)\\repo"};const cmd=resumeCommand(s);assert.ok(cmd.includes("O''Brien;$(malicious)"));assert.ok(cmd.includes('--resume'));assert.ok(cmd.includes(uid));assert.ok(cmd.includes('-LiteralPath'));assert.ok(cmd.includes('-ErrorAction Stop'));assert.ok(!cmd.includes('--last'));assert.throws(()=>resumeCommand({...s,id:'x; bad'}));assert.throws(()=>resumeCommand({...s,directory:'relative'}));
 assert.ok(resumeCommand({client:'codex',id:uid,directory:'D:\\repo'}).includes('codex resume'));assert.ok(resumeCommand({client:'opencode',id:'ses_testABC',directory:'D:\\repo'}).includes('opencode --session'));
});
test('reads real SQLite session IDs, excludes archives/subagents, keeps project scopes distinct',async()=>{const f=fixture();try{
 fs.mkdirSync(f.paths.codex,{recursive:true});const c=new DatabaseSync(path.join(f.paths.codex,'state_5.sqlite'));c.exec('CREATE TABLE threads (id TEXT, cwd TEXT, title TEXT, source TEXT, archived INT, created_at INT, updated_at INT, model TEXT)');const q=c.prepare('INSERT INTO threads VALUES (?,?,?,?,?,?,?,?)');q.run(uid,'D:\\one\\repo','First','cli',0,10,20,'gpt');q.run('019f0000-1111-7222-8333-444444444445','D:\\two\\repo','Second','cli',0,10,25,'gpt');q.run('019f0000-1111-7222-8333-444444444446','D:\\one\\repo','Child','{"subagent":{}}',0,10,20,'gpt');c.close();
 fs.mkdirSync(f.paths.opencode,{recursive:true});const o=new DatabaseSync(path.join(f.paths.opencode,'opencode.db'));o.exec('CREATE TABLE session(id TEXT, directory TEXT, title TEXT, parent_id TEXT, time_archived INT, time_created INT, time_updated INT)');o.prepare('INSERT INTO session VALUES (?,?,?,?,?,?,?)').run('ses_test123','D:\\one\\repo','Open',null,null,10000,20000);o.close();
 const r=await scanSessions(f.paths);assert.equal(r.sessions.length,3);const groups=sessionGroups(r.sessions);assert.equal(groups.length,2);assert.equal(groups.find(g=>g.key===directoryKey('D:\\one\\repo')).count,2);
 }finally{cleanup(f.dir);}});
test('Claude JSONL recovers cwd/session ID without mixing children, ignores incomplete trailing line',async()=>{const f=fixture();try{
 const project=path.join(f.paths.claude,'projects','D--one-repo');fs.mkdirSync(project,{recursive:true});fs.writeFileSync(path.join(project,uid+'.jsonl'),[JSON.stringify({type:'mode',sessionId:uid}),JSON.stringify({type:'user',sessionId:uid,cwd:'D:\\one\\repo',timestamp:'2026-10-30T00:00:00Z',message:{content:'A useful session title'}}),'{"incomplete"'].join('\n'));
 fs.mkdirSync(path.join(project,uid,'subagents'),{recursive:true});fs.writeFileSync(path.join(project,uid,'subagents','agent-x.jsonl'),JSON.stringify({sessionId:'x',cwd:'D:\\evil'}));
 const r=await scanSessions(f.paths);assert.equal(r.sessions.length,1);assert.equal(r.sessions[0].id,uid);assert.equal(r.sessions[0].directory,'D:\\one\\repo');assert.equal(r.sessions[0].title,'A useful session title');assert.equal(Object.hasOwn(r.sessions[0],'messages'),false);
 }finally{cleanup(f.dir);}});
test('Codex JSONL fallback, unknown directory, and malformed records are safe',async()=>{const f=fixture();try{const d=path.join(f.paths.codex,'sessions','2026');fs.mkdirSync(d,{recursive:true});fs.writeFileSync(path.join(d,'rollout-a.jsonl'),JSON.stringify({type:'session_meta',payload:{id:uid,cwd:'D:\\repo',timestamp:'2026-10-30T00:00:00Z',source:'cli'}})+'\n'+JSON.stringify({type:'event_msg',payload:{type:'user_message',message:'Investigate issue'}}));fs.writeFileSync(path.join(d,'bad.jsonl'),'{bad');const r=await scanSessions(f.paths);assert.equal(r.sessions.length,1);assert.equal(r.sessions[0].id,uid);assert.equal(r.sessions[0].title,'Investigate issue');}finally{cleanup(f.dir);}});

test('resume can bypass shell aliases by invoking the detected CLI file explicitly',()=>{
 const cmd=resumeCommand({client:'claude',id:uid,directory:'D:\\repo'},'D:\\Tools With Space\\claude.cmd');assert.ok(cmd.includes("& 'D:\\Tools With Space\\claude.cmd' --resume"));assert.ok(!cmd.includes('dangerously'));
});

test('display and resume commands remove extended path prefixes including UNC',()=>{
 assert.equal(displayDirectory('\\\\?\\D:\\Work\\Repo'),'D:\\Work\\Repo');
 assert.equal(displayDirectory('\\\\?\\UNC\\server\\share\\Repo'),'\\\\server\\share\\Repo');
 assert.ok(!resumeCommand({client:'codex',id:uid,directory:'\\\\?\\D:\\Work\\Repo'}).includes('\\\\?\\'));
});

test('scoped deletion scan never touches uninvolved CLI stores',async()=>{
 const paths={claude:path.resolve('.test-artifacts/missing-cli-scan')};Object.defineProperty(paths,'codex',{get(){throw new Error('Codex must not be accessed');}});Object.defineProperty(paths,'opencode',{get(){throw new Error('OpenCode must not be accessed');}});
 const r=await scanSessions(paths,{clients:['claude']});assert.equal(r.sessions.length,0);assert.ok(r.sources.every(s=>s.client==='claude'));
});
