import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import {execFile}from'node:child_process';import assert from 'node:assert/strict';
import {defaultState,makeProvider}from'../src/core/domain.js';import {buildClientFiles,clientPaths}from'../src/core/config.js';import {detectClients}from'../src/core/detect.js';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mygw-opencode-'));const paths=clientPaths({home:dir,env:{}}),s=defaultState();
for(const name of ['A','B']){const p=makeProvider({name,baseUrl:'http://127.0.0.1:1',protocols:['chat'],models:[{id:'gpt6.1-sol',clients:['opencode'],opencodeProtocol:'chat',context1m:name==='A'}]});s.providers.push(p);s.clients.opencode.providerIds.push(p.id);}
for(const f of buildClientFiles('opencode',s,paths)){fs.mkdirSync(path.dirname(f.path),{recursive:true});fs.writeFileSync(f.path,f.content);}
const detected=await detectClients();const exe=detected.opencode.path;
const env={...process.env,OPENCODE_CONFIG:paths.opencode,XDG_CONFIG_HOME:path.join(dir,'.config'),XDG_DATA_HOME:path.join(dir,'data'),XDG_CACHE_HOME:path.join(dir,'cache'),OPENCODE_DISABLE_AUTOUPDATE:'1',OPENCODE_DISABLE_MODELS_FETCH:'1',HOME:dir,USERPROFILE:dir};
delete env.OPENCODE_CONFIG_CONTENT;delete env.OPENCODE_CONFIG_DIR;
const out=await new Promise((resolve,reject)=>execFile('cmd.exe',['/d','/s','/c',`""${exe}" models --verbose"`],{windowsHide:true,windowsVerbatimArguments:true,env,cwd:dir,timeout:30000,maxBuffer:4*1024*1024},(e,o,stderr)=>e?reject(new Error(e.message+'\n'+stderr)):resolve(o)));
const parsed=[];let depth=0,start=-1,inString=false,escape=false;
for(let i=0;i<out.length;i++){const c=out[i];if(inString){if(escape)escape=false;else if(c==='\\')escape=true;else if(c==='"')inString=false;continue;}if(c==='"'&&depth){inString=true;continue;}if(c==='{'){if(depth++===0)start=i;}if(c==='}'&&depth&&--depth===0)parsed.push(JSON.parse(out.slice(start,i+1)));}
const a=parsed.find(m=>m.providerID?.includes(s.providers[0].id)),b=parsed.find(m=>m.providerID?.includes(s.providers[1].id));
assert.deepEqual(a?.limit,{context:1000000,input:872000,output:128000});assert.deepEqual(b?.limit,{context:272000,input:144000,output:128000});
for(const p of s.providers)assert.ok(out.includes(`my-gateway-${p.id}-chat/${p.id}/gpt6.1-sol`),out);
fs.mkdirSync('.test-artifacts',{recursive:true});fs.writeFileSync('.test-artifacts/opencode-models.txt',out);console.log('OPENCODE REAL CLIENT MODELS PASS: independent A and B providers');
