import assert from 'node:assert/strict';import {test}from'node:test';import TOML from '@iarna/toml';import fs from'node:fs';import os from'node:os';import path from'node:path';
import {OFFICIAL_MODELS,findOfficialModel}from'../src/core/official-models.js';
import {effectiveLimits,applyOfficialDefaults}from'../src/core/model-limits.js';
import {validateModel,mergeDiscoveredModels,makeProvider,defaultState,resolveRoute,routeId}from'../src/core/domain.js';
import {codexCatalog}from'../src/core/catalog.js';import {buildClientFiles,clientPaths}from'../src/core/config.js';

test('official defaults distinguish total context, derived input budget and output',()=>{
 const [gpt,claude,sol,unknown]=['gpt-5.2','claude-sonnet-4-5','gpt6.1-sol','gpt-super-custom'].map(id=>validateModel({id,defaultProfile:'official'}));
 assert.equal(gpt.contextWindow,400000);assert.equal(gpt.maxOutput,128000);assert.equal(gpt.maxInput,272000);assert.equal(gpt.limitSources.maxInput,'derived');
 assert.equal(claude.contextWindow,200000);assert.equal(claude.maxOutput,64000);assert.equal(claude.maxInput,136000);
 assert.equal(sol.contextWindow,1050000);assert.equal(sol.id,'gpt6.1-sol');assert.equal(unknown.contextWindow,128000);assert.equal(unknown.officialModelId,undefined);
});
test('matching uses exact versions, explicit known date aliases or explicit template selection only',()=>{
 assert.equal(findOfficialModel('vendor/gpt6.1-sol').id,'gpt-6.1-sol');assert.equal(findOfficialModel('claude-sonnet-4-5-20250929').id,'claude-sonnet-4-5');
 for(const id of ['claude-sonnet-9','claude-sonnet-4-5-custom','gpt-5.2-99991231','my-gpt-5.2','qwen-unverified'])assert.equal(findOfficialModel(id),null);
 const model=applyOfficialDefaults({id:'alias-a',clients:[]},'gpt-5.2');assert.equal(model.id,'alias-a');assert.equal(model.contextWindow,400000);
 assert.ok(OFFICIAL_MODELS.every(m=>m.sourceUrl.startsWith('https://')&&m.reviewedAt));
});
test('manual and upstream limits take precedence over vendor defaults; old unknown values remain intact',()=>{
 const [up]=mergeDiscoveredModels([],[{id:'gpt-5.2',context_window:300000,max_output_tokens:32000,max_input_tokens:250000}]);assert.equal(up.contextWindow,300000);assert.equal(up.maxInput,250000);assert.equal(up.maxOutput,32000);
 const old=validateModel({id:'gpt-5.2',contextWindow:128000,maxOutput:8192});assert.equal(old.contextWindow,128000);assert.equal(old.limitSources.contextWindow,'unknown');
 const refreshed=mergeDiscoveredModels([old],[{id:'gpt-5.2'}])[0];assert.equal(refreshed.contextWindow,128000);
});
test('1M override does not mutate baseline or increase output, and turns off reversibly',()=>{
 const m=validateModel({id:'gpt-5.2'});const base=structuredClone(m);m.context1m=true;
 assert.deepEqual(effectiveLimits(m),{contextWindow:1000000,maxInput:872000,maxOutput:128000});assert.equal(m.contextWindow,272000);assert.equal(m.maxInput,144000);
 m.context1m=false;assert.deepEqual(effectiveLimits(m),effectiveLimits(base));
 const refreshed=mergeDiscoveredModels([{...m,context1m:true}],[{id:m.id}])[0];assert.equal(refreshed.context1m,true);
});
test('manual input cap is honored, and impossible 1M/output combinations are rejected',()=>{
 const m=validateModel({id:'gpt-5.2',maxInput:100000,limitSources:{maxInput:'manual'},context1m:true});assert.equal(effectiveLimits(m).maxInput,100000);
 assert.throws(()=>validateModel({id:'custom',contextWindow:2000000,maxOutput:1500000,context1m:true}),/1M/);
});
test('1M is scoped to one supplier model and propagates into all three client configurations',()=>{
 const s=defaultState();for(const name of ['A','B']){const p=makeProvider({name,baseUrl:'https://example.invalid',protocols:['responses','messages'],models:[{id:'gpt-5.2',clients:['codex','opencode'],opencodeProtocol:'responses',context1m:name==='A'},{id:'claude-sonnet-4-5',clients:['claude'],context1m:name==='A'}]});s.providers.push(p);}
 for(const c of Object.values(s.clients)){c.mode='aggregate';c.providerIds=s.providers.map(p=>p.id);c.activeProviderId=s.providers[0].id;}
 const catalog=codexCatalog(s);assert.equal(catalog.models[0].context_window,1000000);assert.equal(catalog.models[0].effective_context_window_percent,100);assert.equal(catalog.models[1].context_window,272000);assert.ok(catalog.models[0].auto_compact_token_limit>272000);
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gw-1m-')),paths=clientPaths({home:dir,env:{}});
 const oc=JSON.parse(buildClientFiles('opencode',s,paths)[0].content);const models=Object.values(oc.provider).flatMap(p=>Object.values(p.models));assert.deepEqual(models[0].limit,{context:1000000,input:872000,output:128000});
 const cc=JSON.parse(buildClientFiles('claude',s,paths)[0].content);assert.ok(cc.modelPicker.options[0].model.endsWith('[1m]'));assert.ok(!cc.modelPicker.options[1].model.endsWith('[1m]'));assert.notEqual(cc.env.CLAUDE_CODE_DISABLE_1M_CONTEXT,'1');
 const a=s.providers[0],b=s.providers[1];assert.equal(resolveRoute(s,'claude',routeId(a,a.models[1])+'[1m]','messages').provider.id,a.id);assert.throws(()=>resolveRoute(s,'claude',routeId(b,b.models[1])+'[1m]','messages'));
 const resolved=fs.realpathSync(dir);assert.equal(path.dirname(resolved).toLowerCase(),fs.realpathSync(os.tmpdir()).toLowerCase());assert.ok(path.basename(resolved).startsWith('gw-1m-'));fs.rmSync(resolved,{recursive:true,force:true});
});


test('official metadata cannot silently replace upstream or manual input/output on refresh',()=>{
 let [m]=mergeDiscoveredModels([],[{id:'gpt-5.2',context_window:400000,max_output_tokens:64000,max_input_tokens:300000}]);
 assert.equal(m.contextWindow,400000);assert.equal(m.maxOutput,64000);assert.equal(m.maxInput,300000);
 [m]=mergeDiscoveredModels([m],[{id:'gpt-5.2'}]);assert.equal(m.maxOutput,64000);assert.equal(m.maxInput,300000);
 const overridden=applyOfficialDefaults(m);assert.equal(overridden.maxOutput,128000);assert.equal(overridden.maxInput,272000);
 const before=structuredClone(overridden);overridden.context1m=true;const saved=validateModel(overridden);assert.equal(saved.context1m,true);assert.equal(saved.contextWindow,before.contextWindow);
});

test('Google separate input/output limits are labeled rather than called official total context',()=>{
 const m=validateModel({id:'gemini-2.5-pro'});assert.equal(m.maxInput,1048576);assert.equal(m.maxOutput,65536);assert.equal(m.contextWindow,1114112);assert.equal(m.limitSources.contextWindow,'derived');assert.equal(m.limitSources.maxInput,'official');
});
