import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import TOML from '@iarna/toml';
import {defaultState,makeProvider,routeId} from '../src/core/domain.js';
import {effectiveLimits} from '../src/core/model-limits.js';
import {buildClientFiles,ConfigSync,clientPaths,clientConfigSignature} from '../src/core/config.js';
import {codexCatalog} from '../src/core/catalog.js';
import {clientVersionProblem} from '../src/core/client-versions.js';

function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gw-autocompact-')),paths=clientPaths({home:dir,env:{}});
 t.after(()=>{const resolved=fs.realpathSync(dir);assert.equal(path.dirname(resolved).toLowerCase(),fs.realpathSync(os.tmpdir()).toLowerCase());assert.ok(path.basename(resolved).startsWith('gw-autocompact-'));fs.rmSync(resolved,{recursive:true,force:true});});
 const s=defaultState(),p=makeProvider({name:'A',baseUrl:'https://upstream.invalid',protocols:['responses','messages','chat'],models:[
  {id:'large',contextWindow:272000,maxOutput:8192,context1m:true,clients:['codex','claude','opencode']},
  {id:'normal',contextWindow:272000,maxOutput:8192,clients:['codex','claude','opencode']},
  {id:'small',contextWindow:128000,maxOutput:8192,clients:['codex','claude','opencode']}
 ]});s.providers=[p];for(const c of Object.values(s.clients))c.activeProviderId=p.id;s.clients.opencode.providerIds=[p.id];
 return {s,p,dir,paths,sync:new ConfigSync(path.join(dir,'app'),paths)};
}
function write(file,value){fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,typeof value==='string'?value:JSON.stringify(value));}
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));

test('Codex uses independent 90 percent per-model thresholds, not an output-adjusted 95 percent',t=>{
 const {s}=fixture(t),models=codexCatalog(s).models;
 assert.deepEqual(models.map(m=>m.auto_compact_token_limit),[900000,244800,115200]);
 assert.deepEqual(models.map(m=>m.context_window),[1000000,272000,128000]);
});
test('Codex clears global compaction/window overrides including prefix-only counting',t=>{
 const {s,paths}=fixture(t);write(paths.codex,'model_context_window = 1000000\nmodel_auto_compact_token_limit = 990000\nmodel_auto_compact_token_limit_scope = "body_after_prefix"\n[features]\nunrelated = true\n');
 const config=TOML.parse(buildClientFiles('codex',s,paths).find(f=>f.path===paths.codex).content);
 for(const key of ['model_context_window','model_auto_compact_token_limit','model_auto_compact_token_limit_scope'])assert.equal(config[key],undefined,key);
 assert.equal(config.features.unrelated,true);
});
test('Claude explicitly enables auto-compaction with a different window for each selected route',t=>{
 const {s,p,paths}=fixture(t),config=JSON.parse(buildClientFiles('claude',s,paths)[0].content);
 assert.equal(config.autoCompactEnabled,true);
 assert.equal(config.autoCompactWindow,undefined,'a global threshold must not outlive a model switch');
 for(const [i,expected] of [900000,115200,115200].entries())assert.equal(config.modelSettings[routeId(p,p.models[i])].autoCompactWindow,expected);
 assert.equal(config.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS,'128000');
 assert.equal(config.env.DISABLE_AUTO_COMPACT,'0');assert.equal(config.env.DISABLE_COMPACT,'0');
 assert.equal(config.env.CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT,'0');
});
test('Claude removes stale disabling/global environment settings but preserves hooks, effort and foreign model settings',t=>{
 const {s,p,paths}=fixture(t),id=routeId(p,p.models[0]),stale='p_abcdef012345/removed';
 write(paths.claude,{autoCompactEnabled:false,autoCompactWindow:990000,env:{DISABLE_AUTO_COMPACT:'1',DISABLE_COMPACT:'1',CLAUDE_CODE_AUTO_COMPACT_WINDOW:'990000',CLAUDE_AUTOCOMPACT_PCT_OVERRIDE:'99',OTHER:'keep'},hooks:{keep:true},permissions:{deny:['Bash']},modelSettings:{[id]:{autoCompactWindow:999000,effortLevel:'high'},[stale]:{autoCompactWindow:980000,effortLevel:'low'},'claude-sonnet-4-6':{autoCompactWindow:150000,effortLevel:'medium'}}});
 const config=JSON.parse(buildClientFiles('claude',s,paths)[0].content);
 assert.equal(config.autoCompactEnabled,true);assert.equal(config.autoCompactWindow,undefined);
 assert.equal(config.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW,undefined);assert.equal(config.env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE,undefined);assert.equal(config.env.OTHER,'keep');
 assert.equal(config.modelSettings[id].autoCompactWindow,900000);assert.equal(config.modelSettings[id].effortLevel,'high');
 assert.equal(config.modelSettings[stale].autoCompactWindow,undefined);assert.equal(config.modelSettings[stale].effortLevel,'low');
 assert.deepEqual(config.modelSettings['claude-sonnet-4-6'],{autoCompactWindow:150000,effortLevel:'medium'});
 assert.deepEqual(config.hooks,{keep:true});assert.deepEqual(config.permissions,{deny:['Bash']});
});
test('OpenCode enables per-active-model percentage compaction without changing its real capability budgets',t=>{
 const {s,p,paths}=fixture(t);write(paths.opencode,{compaction:{auto:false,reserved:123456,keep:{tokens:2048},prune:false},permission:{bash:'ask'}});
 const config=JSON.parse(buildClientFiles('opencode',s,paths)[0].content);
 assert.deepEqual(config.compaction,{auto:true,reserved:0,keep:{tokens:2048},prune:false});assert.deepEqual(config.permission,{bash:'ask'});
 for(const row of p.models){const m=config.provider[`my-gateway-${p.id}-chat`].models[routeId(p,row)],l=effectiveLimits(row);assert.deepEqual(m.limit,{context:l.contextWindow,input:Math.min(l.maxInput,Math.floor(l.contextWindow*.9)),output:l.maxOutput});}
});
test('all three clients regenerate the threshold when 1M is cancelled or a manual window changes',t=>{
 const {s,p,paths}=fixture(t),signatures=Object.fromEntries(['codex','claude','opencode'].map(c=>[c,clientConfigSignature(c,s)]));
 p.models[0].context1m=false;p.models[0].contextWindow=200000;p.models[0].maxInput=191808;
 assert.equal(codexCatalog(s).models[0].auto_compact_token_limit,180000);
 assert.equal(JSON.parse(buildClientFiles('claude',s,paths)[0].content).modelSettings[routeId(p,p.models[0])].autoCompactWindow,115200);
 for(const client of ['codex','claude','opencode'])assert.notEqual(clientConfigSignature(client,s),signatures[client]);
});
test('Claude compaction changes are managed conflicts; forced merge preserves effort, restore recovers old disabling settings',t=>{
 const {s,p,paths,sync}=fixture(t),id=routeId(p,p.models[0]);
 const original={autoCompactEnabled:false,autoCompactWindow:980000,env:{DISABLE_COMPACT:'1',OTHER:'original'},modelSettings:{[id]:{autoCompactWindow:970000,effortLevel:'medium'}}};write(paths.claude,original);
 sync.apply('claude',s);const cur=read(paths.claude);cur.autoCompactEnabled=false;cur.modelSettings[id].autoCompactWindow=910000;cur.modelSettings[id].effortLevel='high';cur.env.OTHER='edited';write(paths.claude,cur);
 const preview=sync.preview('claude',s);assert.ok(preview.conflicts.some(c=>c.field==='autoCompactEnabled'));assert.ok(preview.conflicts.some(c=>c.field===`modelSettings.${id}.autoCompactWindow`));
 assert.throws(()=>sync.apply('claude',s),/冲突/);sync.apply('claude',s,{force:true,expected:preview.token});assert.equal(read(paths.claude).modelSettings[id].effortLevel,'high');
 sync.restore('claude');const restored=read(paths.claude);assert.equal(restored.autoCompactEnabled,false);assert.equal(restored.autoCompactWindow,980000);assert.equal(restored.env.DISABLE_COMPACT,'1');assert.equal(restored.env.OTHER,'edited');assert.equal(restored.modelSettings[id].autoCompactWindow,970000);assert.equal(restored.modelSettings[id].effortLevel,'high');
});
test('OpenCode manages only auto/buffer/reserved, preserving external retention edits across apply and restore',t=>{
 const {s,paths,sync}=fixture(t);write(paths.opencode,{compaction:{auto:false,buffer:'5%',reserved:5000,keep:{tokens:1000}}});sync.apply('opencode',s);
 const cur=read(paths.opencode);cur.compaction.keep.tokens=3000;write(paths.opencode,cur);assert.equal(sync.preview('opencode',s).conflicts.length,0);sync.apply('opencode',s);sync.restore('opencode');
 assert.deepEqual(read(paths.opencode).compaction,{auto:false,buffer:'5%',reserved:5000,keep:{tokens:3000}});
});
test('a disabled OpenCode auto-compaction flag is a managed conflict, not silently overwritten',t=>{
 const {s,paths,sync}=fixture(t);sync.apply('opencode',s);const cur=read(paths.opencode);cur.compaction.auto=false;write(paths.opencode,cur);
 assert.ok(sync.preview('opencode',s).conflicts.some(c=>c.field==='compaction.auto'));assert.throws(()=>sync.apply('opencode',s),/冲突/);
});
test('Codex prefix-only override restoration is tracked and unrelated external edits survive',t=>{
 const {s,paths,sync}=fixture(t);write(paths.codex,'model_auto_compact_token_limit_scope = "body_after_prefix"\n');sync.apply('codex',s);
 fs.appendFileSync(paths.codex,'\n[features]\nexternal = true\n');sync.restore('codex');const restored=TOML.parse(fs.readFileSync(paths.codex,'utf8'));assert.equal(restored.model_auto_compact_token_limit_scope,'body_after_prefix');assert.equal(restored.features.external,true);
});
test('clients too old for verified per-model/percentage settings are gated explicitly',()=>{
 assert.ok(clientVersionProblem('claude',{installed:true,version:'2.1.287'}));assert.equal(clientVersionProblem('claude',{installed:true,version:'2.1.288'}),null);
 assert.ok(clientVersionProblem('opencode',{installed:true,version:'1.19.3'}));assert.equal(clientVersionProblem('opencode',{installed:true,version:'1.19.4'}),null);assert.equal(clientVersionProblem('opencode',{installed:true,version:'2.0.0'}),null);
});

test('a smaller real input cap triggers native Codex and OpenCode compaction earlier, never beyond its capability budget',t=>{
 const {s,p,paths}=fixture(t);p.models[0].maxInput=100000;p.models[0].limitSources.maxInput='manual';
 assert.equal(codexCatalog(s).models[0].auto_compact_token_limit,100000);
 const config=JSON.parse(buildClientFiles('opencode',s,paths)[0].content);assert.equal(config.provider[`my-gateway-${p.id}-chat`].models[routeId(p,p.models[0])].limit.input,100000);
 assert.equal(p.models[1].maxInput,263808,'base capability is not overwritten by the CLI compaction budget');
});

test('Claude gives a single unknown 272K model its real window, while recognized 200K variants compact at 180K',t=>{
 const {s,p,paths}=fixture(t);p.models=[p.models[1]];let config=JSON.parse(buildClientFiles('claude',s,paths)[0].content);
 assert.equal(config.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS,'272000');assert.equal(config.modelSettings[routeId(p,p.models[0])].autoCompactWindow,244800);
 p.models[0].id='claude-sonnet-4-6';config=JSON.parse(buildClientFiles('claude',s,paths)[0].content);assert.equal(config.modelSettings[routeId(p,p.models[0])].autoCompactWindow,180000);
});

test('restoring new compaction fields leaves no empty managed model-setting containers behind',t=>{
 const {s,paths,sync}=fixture(t);const original={env:{OTHER:'keep'},hooks:{keep:true}};write(paths.claude,original);sync.apply('claude',s);sync.restore('claude');assert.deepEqual(read(paths.claude),original);
 const op={permission:{bash:'ask'}};write(paths.opencode,op);sync.apply('opencode',s);sync.restore('opencode');assert.deepEqual(read(paths.opencode),op);
});
test('removing a Claude route prunes only its empty owned settings, not externally edited effort',t=>{
 const {s,p,paths,sync}=fixture(t);sync.apply('claude',s);const old=read(paths.claude),id=routeId(p,p.models[1]);old.modelSettings[id].effortLevel='high';write(paths.claude,old);p.models[1].clients=p.models[1].clients.filter(c=>c!=='claude');p.models[2].clients=p.models[2].clients.filter(c=>c!=='claude');sync.apply('claude',s);const applied=read(paths.claude);assert.deepEqual(applied.modelSettings[id],{effortLevel:'high'});assert.equal(applied.modelSettings[routeId(p,p.models[2])],undefined);
});

test('a saved Claude canonical/alias window cannot override gateway route thresholds; effort and unselected families survive',t=>{
 const {s,p,paths}=fixture(t);p.models[0].id='claude-sonnet-4-6';
 write(paths.claude,{modelSettings:{'claude-sonnet-4-6':{autoCompactWindow:990000,effortLevel:'high'},'claude-sonnet-4-6[1m]':{autoCompactWindow:980000,maxEffortLevel:'high'},'claude-opus-4-6':{autoCompactWindow:150000,effortLevel:'low'}}});
 const config=JSON.parse(buildClientFiles('claude',s,paths)[0].content);assert.equal(config.modelSettings[routeId(p,p.models[0])].autoCompactWindow,900000);
 assert.deepEqual(config.modelSettings['claude-sonnet-4-6'],{effortLevel:'high'});assert.deepEqual(config.modelSettings['claude-sonnet-4-6[1m]'],{maxEffortLevel:'high'});assert.deepEqual(config.modelSettings['claude-opus-4-6'],{autoCompactWindow:150000,effortLevel:'low'});
});
test('Claude canonical-window edits are managed conflicts and restoration preserves a new effort value',t=>{
 const {s,p,paths,sync}=fixture(t);p.models[0].id='claude-sonnet-4-6';write(paths.claude,{modelSettings:{'claude-sonnet-4-6':{autoCompactWindow:990000,effortLevel:'medium'}}});sync.apply('claude',s);
 const cur=read(paths.claude);cur.modelSettings['claude-sonnet-4-6'].autoCompactWindow=995000;cur.modelSettings['claude-sonnet-4-6'].effortLevel='high';write(paths.claude,cur);
 const preview=sync.preview('claude',s);assert.ok(preview.conflicts.some(c=>c.field==='modelSettings.claude-sonnet-4-6.autoCompactWindow'));assert.throws(()=>sync.apply('claude',s),/冲突/);sync.apply('claude',s,{force:true,expected:preview.token});sync.restore('claude');
 assert.deepEqual(read(paths.claude).modelSettings['claude-sonnet-4-6'],{autoCompactWindow:990000,effortLevel:'high'});
});

test('manual-only CLI updates are managed, conflict checked and restored without blocking explicit updates',t=>{
 const {s,paths,sync}=fixture(t);const oldClaude={env:{DISABLE_AUTOUPDATER:'0',OTHER:'keep'}},oldOpenCode={autoupdate:true,compaction:{keep:{tokens:3000}}};write(paths.claude,oldClaude);write(paths.opencode,oldOpenCode);
 sync.apply('claude',s);sync.apply('opencode',s);assert.equal(read(paths.claude).env.DISABLE_AUTOUPDATER,'1');assert.equal(read(paths.claude).env.DISABLE_UPDATES,undefined);assert.equal(read(paths.opencode).autoupdate,false);
 const c=read(paths.claude);c.env.DISABLE_AUTOUPDATER='0';write(paths.claude,c);assert.ok(sync.preview('claude',s).conflicts.some(x=>x.field==='env.DISABLE_AUTOUPDATER'));
 const preview=sync.preview('claude',s);sync.apply('claude',s,{force:true,expected:preview.token});sync.restore('claude');sync.restore('opencode');assert.deepEqual(read(paths.claude),oldClaude);assert.deepEqual(read(paths.opencode),oldOpenCode);
});

test('validated Codex update retains configuration readiness while unverified versions stay explicit',()=>{for(const version of ['0.164.0','0.166.0'])assert.equal(clientVersionProblem('codex',{installed:true,version}),null);assert.ok(clientVersionProblem('codex',{installed:true,version:'0.167.0'}));});
