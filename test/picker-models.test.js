import assert from 'node:assert/strict';import {test}from'node:test';
import {modelMetadata,applyRelayPreset,normalizeModelSettings}from'../src/core/model-metadata.js';
import {makeProvider,mergeDiscoveredModels,defaultState,routesFor,resolveRoute}from'../src/core/domain.js';
import {codexCatalog}from'../src/core/catalog.js';

test('model discovery supplements known metadata and applies a labelled 272K reseller preset',()=>{
 const [m]=mergeDiscoveredModels([],[{id:'gpt-6-astra'}]);
 assert.equal(m.contextWindow,272000);assert.equal(m.limitSources.contextWindow,'relay');assert.equal(m.metadataSource,'models.dev');
 assert.ok(m.reasoningLevels.includes('max'));assert.ok(m.inputModalities.includes('image'));
 const meta=modelMetadata(m.id);assert.equal(meta.vendor,'openai');assert.equal(meta.contextWindow,1050000);
});
test('metadata matching never manufactures capacities for unknown aliases',()=>{
 assert.equal(modelMetadata('mystery-gpt-6-astra'),null);
 const [m]=mergeDiscoveredModels([],[{id:'mystery-gpt-6-astra'}]);assert.equal(m.contextWindow,128000);assert.equal(m.limitSources.contextWindow,'default');
});
test('upstream/manual/legacy windows are never replaced by a relay preset on refresh',()=>{
 const [up]=mergeDiscoveredModels([],[{id:'gpt-6-astra',context_window:800000}]);assert.equal(up.contextWindow,800000);
 const old={id:'gpt-6-astra',clients:[],contextWindow:1050000,maxOutput:128000,limitSources:{contextWindow:'official',maxOutput:'official'}};
 const [same]=mergeDiscoveredModels([old],[{id:old.id}]);assert.equal(same.contextWindow,1050000);
 const explicit=applyRelayPreset({...old,context1m:true});assert.equal(explicit.contextWindow,272000);assert.equal(explicit.context1m,true);
});
test('menu name differs from request model, reasoning and image settings propagate into Codex catalog',()=>{
 const p=makeProvider({name:'A',baseUrl:'https://example.invalid',protocols:['responses'],models:[{id:'gpt-6-astra',displayName:'主力模型',requestModel:'channel/astra-real',clients:['codex'],reasoningLevels:['high','xhigh','max'],inputModalities:['text','image'],settingsManual:true}]});
 const s=defaultState();s.providers=[p];s.clients.codex.activeProviderId=p.id;const route=routesFor(s,'codex')[0];
 assert.equal(route.label,'主力模型(A)');assert.equal(resolveRoute(s,'codex',route.id,'responses').model.requestModel,'channel/astra-real');
 const c=codexCatalog(s).models[0];assert.equal(c.display_name,'主力模型(A)');assert.deepEqual(c.supported_reasoning_levels.map(x=>x.effort),['high','xhigh','max']);assert.deepEqual(c.input_modalities,['text','image']);
});
test('stored manual settings and independent client selections survive metadata refresh',()=>{
 const [m]=mergeDiscoveredModels([],[{id:'gpt-6-astra'}]);Object.assign(m,{displayName:'Work',requestModel:'deployment-1',reasoningLevels:['high'],inputModalities:['text'],settingsManual:true,clients:['codex','opencode']});
 const [again]=mergeDiscoveredModels([m],[{id:m.id}]);assert.equal(again.displayName,'Work');assert.equal(again.requestModel,'deployment-1');assert.deepEqual(again.reasoningLevels,['high']);assert.deepEqual(again.inputModalities,['text']);assert.deepEqual(again.clients,['codex','opencode']);
});
