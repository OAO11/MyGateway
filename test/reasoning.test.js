import assert from 'node:assert/strict';import {test}from'node:test';
import {normalizeModelSettings,reasoningSummary}from'../src/core/model-metadata.js';
import {makeProvider,defaultState,mergeDiscoveredModels}from'../src/core/domain.js';
import {codexCatalog}from'../src/core/catalog.js';
function catalogFor(model){const p=makeProvider({name:'A',baseUrl:'https://example.invalid',protocols:['responses'],models:[{id:'gpt-6-astra',clients:['codex'],...model}]});const s=defaultState();s.providers=[p];s.clients.codex.activeProviderId=p.id;return {model:p.models[0],catalog:codexCatalog(s).models[0]};}

test('old reasoning selections migrate to automatic default without changing the choices',()=>{
 const m=normalizeModelSettings({id:'gpt-6-astra',reasoningLevels:['high','max']});assert.equal(m.reasoningDefault,'auto');assert.deepEqual(m.reasoningLevels,['high','max']);
 assert.equal(catalogFor(m).catalog.default_reasoning_level,'high');
});
test('arbitrary independent selections and explicit default reach the model catalog',()=>{
 const {model,catalog}=catalogFor({reasoningLevels:['ultra','minimal','high','minimal'],reasoningDefault:'ultra'});
 assert.deepEqual(model.reasoningLevels,['minimal','high','ultra']);assert.equal(model.reasoningDefault,'ultra');
 assert.deepEqual(catalog.supported_reasoning_levels.map(r=>r.effort),['minimal','high','ultra']);assert.equal(catalog.default_reasoning_level,'ultra');
});
test('removing or invalidating the selected default reverts to auto',()=>{
 for(const defaultValue of ['max','bogus',null]){const {model,catalog}=catalogFor({reasoningLevels:['low','high'],reasoningDefault:defaultValue});assert.equal(model.reasoningDefault,'auto');assert.equal(catalog.default_reasoning_level,'high');}
 assert.equal(catalogFor({reasoningLevels:['low','medium']}).catalog.default_reasoning_level,'low');
});
test('no selections sends no effort; none is a real selectable effort',()=>{
 const empty=catalogFor({reasoningLevels:[],reasoningDefault:'high'});assert.equal(empty.model.reasoningDefault,'auto');assert.deepEqual(empty.catalog.supported_reasoning_levels,[]);assert.equal(empty.catalog.default_reasoning_level,null);
 const none=catalogFor({reasoningLevels:['none','high'],reasoningDefault:'none'});assert.equal(none.catalog.default_reasoning_level,'none');assert.deepEqual(none.catalog.supported_reasoning_levels.map(r=>r.effort),['none','high']);
});
test('refresh preserves manual selections and the explicit default',()=>{
 const p=makeProvider({name:'A',baseUrl:'https://example.invalid',protocols:['responses'],models:[{id:'gpt-6-astra',clients:['codex'],reasoningLevels:['high','xhigh','max'],reasoningDefault:'max',settingsManual:true}]});
 const [m]=mergeDiscoveredModels(p.models,[{id:'gpt-6-astra'}]);assert.equal(m.reasoningDefault,'max');assert.deepEqual(m.reasoningLevels,['high','xhigh','max']);
});
test('two suppliers have independent model defaults',()=>{
 const s=defaultState();for(const [name,reasoningDefault]of [['A','max'],['B','high']])s.providers.push(makeProvider({name,baseUrl:'https://example.invalid',protocols:['responses'],models:[{id:'gpt-6-astra',clients:['codex'],reasoningLevels:['high','max'],reasoningDefault}]}));
 s.clients.codex.mode='aggregate';s.clients.codex.providerIds=s.providers.map(p=>p.id);
 assert.deepEqual(codexCatalog(s).models.map(m=>m.default_reasoning_level),['max','high']);
});


test('summary does not imply unselected intermediate levels',()=>{
 assert.equal(reasoningSummary({id:'x',reasoningLevels:['high','xhigh','max']}),'high → max');
 assert.equal(reasoningSummary({id:'x',reasoningLevels:['high','ultra']}),'high, ultra');
 assert.equal(reasoningSummary({id:'x',reasoningLevels:[]}),'不发送思考等级');
 assert.equal(reasoningSummary({id:'x',reasoningLevels:['none']}),'none');
});
