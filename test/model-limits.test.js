import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeDiscoveredModels, validateModel, makeProvider } from '../src/core/domain.js';

const discover = data => mergeDiscoveredModels([], data);
test('IDs alone use unverified defaults independently of model names',()=>{
 const rows=discover([{id:'gpt-test-1m'},'claude-test']);
 for(const m of rows){assert.equal(m.contextWindow,128000);assert.equal(m.maxOutput,8192);assert.deepEqual(m.limitSources,{contextWindow:'default',maxOutput:'default',maxInput:'derived'});}
});
test('each limit records only the upstream field actually present',()=>{
 const [both,context,output]=discover([
  {id:'both',context_window:1000000,max_output_tokens:32000},
  {id:'context',context_length:'200000'},
  {id:'output',max_output_tokens:16000}
 ]);
 assert.deepEqual(both.limitSources,{contextWindow:'upstream',maxOutput:'upstream',maxInput:'derived'});
 assert.deepEqual(both.upstreamLimitFields,{contextWindow:'context_window',maxOutput:'max_output_tokens'});
 assert.deepEqual(context.limitSources,{contextWindow:'upstream',maxOutput:'default',maxInput:'derived'});
 assert.deepEqual(context.upstreamLimitFields,{contextWindow:'context_length'});
 assert.deepEqual(output.limitSources,{contextWindow:'default',maxOutput:'upstream',maxInput:'derived'});
 assert.equal(output.maxOutput,16000);
});
test('invalid or contradictory upstream metadata is not advertised as a returned capacity',()=>{
 for(const value of [true,0,-1,1.5,'not a number',{},'Infinity']){
  const [m]=discover([{id:'invalid',context_window:value,max_output_tokens:value}]);
  assert.deepEqual(m.limitSources,{contextWindow:'default',maxOutput:'default',maxInput:'derived'});
 }
 const [tiny]=discover([{id:'tiny',context_window:4096,max_output_tokens:8192}]);
 assert.equal(tiny.contextWindow,4096);assert.equal(tiny.maxOutput,4095);
 assert.deepEqual(tiny.limitSources,{contextWindow:'upstream',maxOutput:'default',maxInput:'derived'});
 assert.equal(tiny.upstreamLimitFields.maxOutput,undefined);
 const [alias]=discover([{id:'alias',context_window:'bad',context_length:64000}]);assert.equal(alias.contextWindow,64000);
});
test('editing one field preserves the other source; provider save persists provenance',()=>{
 const [m]=discover([{id:'x',context_window:200000,max_output_tokens:16000}]);
 m.contextWindow=1000000;m.limitSources.contextWindow='manual';delete m.upstreamLimitFields.contextWindow;
 const p=makeProvider({name:'A',baseUrl:'https://example.invalid',protocols:['responses'],models:[m]});
 assert.deepEqual(p.models[0].limitSources,{contextWindow:'manual',maxOutput:'upstream',maxInput:'derived'});
 assert.deepEqual(p.models[0].upstreamLimitFields,{maxOutput:'max_output_tokens'});
});
test('refresh preserves manual limits while updating unmodified upstream or default values',()=>{
 const [m]=discover([{id:'x',context_window:200000}]);m.contextWindow=1000000;m.limitSources.contextWindow='manual';
 const [refreshed]=mergeDiscoveredModels([m],[{id:'x',context_window:300000,max_output_tokens:32000}]);
 assert.equal(refreshed.contextWindow,1000000);assert.equal(refreshed.maxOutput,32000);
 assert.deepEqual(refreshed.limitSources,{contextWindow:'manual',maxOutput:'upstream',maxInput:'derived'});
 const [next]=mergeDiscoveredModels([refreshed],[{id:'x',max_output_tokens:64000}]);assert.equal(next.maxOutput,64000);
});
test('old aggregate capabilitySource cannot prove either individual value origin',()=>{
 for(const capabilitySource of ['manual','upstream','unverified']){
  const old={id:'old',clients:[],contextWindow:1000000,maxOutput:16000,capabilitySource};
  const m=validateModel(old);assert.deepEqual(m.limitSources,{contextWindow:'unknown',maxOutput:'unknown',maxInput:'derived'});
  const [again]=mergeDiscoveredModels([old],[{id:'old',context_window:200000,max_output_tokens:8192}]);
  assert.equal(again.contextWindow,1000000);assert.equal(again.maxOutput,16000);
  assert.deepEqual(again.limitSources,{contextWindow:'unknown',maxOutput:'unknown',maxInput:'derived'});
 }
});
test('invalid explicitly configured values are rejected, not silently defaulted',()=>{
 for(const value of [0,-1,true,'bad'])assert.throws(()=>validateModel({id:'bad',contextWindow:value}));
 const m=validateModel({id:'new'});assert.deepEqual(m.limitSources,{contextWindow:'default',maxOutput:'default',maxInput:'derived'});
});
test('refresh rejects a smaller context that conflicts with an existing manual output limit',()=>{
 const [m]=discover([{id:'x',context_window:200000,max_output_tokens:16000}]);m.maxOutput=64000;m.limitSources.maxOutput='manual';
 assert.throws(()=>mergeDiscoveredModels([m],[{id:'x',context_window:32000}]),/上下文/);
 assert.equal(m.contextWindow,200000);assert.equal(m.maxOutput,64000);
});
