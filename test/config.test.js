import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import TOML from '@iarna/toml';
import { defaultState,makeProvider } from '../src/core/domain.js';
import { buildClientFiles, ConfigSync, clientPaths } from '../src/core/config.js';
function cleanup(dir){const resolved=fs.realpathSync(dir),base=fs.realpathSync(os.tmpdir());assert.equal(path.dirname(resolved).toLowerCase(),base.toLowerCase());assert.ok(path.basename(resolved).startsWith('gw-config-'));fs.rmSync(resolved,{recursive:true,force:true});}
function setup(){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gw-config-'));const s=defaultState();const p=makeProvider({name:'A',baseUrl:'https://upstream.invalid/v1',protocols:['responses','messages','chat'],models:[{id:'gpt6.1-sol',clients:['codex','opencode']},{id:'claude-sonnet-test',clients:['claude'],contextWindow:1000000,maxOutput:8192}]});s.providers.push(p);for(const c of Object.values(s.clients)){c.activeProviderId=p.id;c.providerIds=[p.id];}return{dir,s,p,paths:clientPaths({home:dir,env:{}})};}
test('client configs preserve user permissions and never store upstream key',()=>{
 const {dir,s,paths}=setup();fs.mkdirSync(path.dirname(paths.codex),{recursive:true});fs.writeFileSync(paths.codex,'approval_policy = "on-request"\nmodel = "old"\n[features]\nmulti_agent = true\n');
 const files=buildClientFiles('codex',s,paths);const c=TOML.parse(files.find(f=>f.path===paths.codex).content);
 assert.equal(c.approval_policy,'on-request');assert.equal(c.features.multi_agent,true);assert.equal(c.model_provider,'my_gateway');assert.equal(c.model_providers.my_gateway.requires_openai_auth,false);
 assert.equal(c.model_providers.my_gateway.experimental_bearer_token,s.gatewayToken);
 const claude=JSON.parse(buildClientFiles('claude',s,paths)[0].content);
 assert.equal(claude.modelPicker.options[0].label,'claude-sonnet-test(A)');assert.ok(claude.env.ANTHROPIC_BASE_URL.includes('127.0.0.1'));
 const op=JSON.parse(buildClientFiles('opencode',s,paths)[0].content);assert.ok(Object.keys(op.provider).every(k=>k.startsWith('my-gateway-')));
 cleanup(dir);
});
test('sync makes backups, restores exactly, and refuses external edit conflicts',()=>{
 const {dir,s,paths}=setup();fs.mkdirSync(path.dirname(paths.claude),{recursive:true});const original='{\n "hooks": {}, "env":{"OTHER":"keep"}\n}';fs.writeFileSync(paths.claude,original);
 const sync=new ConfigSync(path.join(dir,'app'),paths);sync.apply('claude',s);assert.ok(sync.list().length);
 const changed=JSON.parse(fs.readFileSync(paths.claude,'utf8'));changed.env.ANTHROPIC_BASE_URL='https://external.invalid';fs.writeFileSync(paths.claude,JSON.stringify(changed));assert.throws(()=>sync.restore('claude'),/冲突/);
 const expected=buildClientFiles('claude',s,{...paths,claude:path.join(dir,'unused.json')})[0];
 // A fresh independent apply and restore must return the original bytes.
 fs.writeFileSync(paths.claude,original);const sync2=new ConfigSync(path.join(dir,'app2'),paths);sync2.apply('claude',s);sync2.restore('claude');assert.equal(fs.readFileSync(paths.claude,'utf8'),original);
 cleanup(dir);
});
test('configuration files with invalid syntax are never replaced',()=>{
 const {dir,s,paths}=setup();fs.mkdirSync(path.dirname(paths.claude),{recursive:true});fs.writeFileSync(paths.claude,'{invalid');
 assert.throws(()=>buildClientFiles('claude',s,paths));assert.equal(fs.readFileSync(paths.claude,'utf8'),'{invalid');cleanup(dir);
});

 test('repeated sync of a newly created config restores absence, not the first generated file',()=>{
 const {dir,s,paths}=setup();const sync=new ConfigSync(path.join(dir,'app'),paths);sync.apply('codex',s);sync.apply('codex',s);sync.restore('codex');assert.equal(fs.existsSync(paths.codex),false);assert.equal(fs.existsSync(paths.codexCatalog),false);cleanup(dir);
 });
