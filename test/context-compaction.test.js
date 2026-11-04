import assert from 'node:assert/strict';
import {test} from 'node:test';
import {validateModel} from '../src/core/domain.js';
import {effectiveLimits} from '../src/core/model-limits.js';
import {autoCompactionPolicy,claudeCompactionWindow,compactionInputBudget,claudeCanonicalModelId} from '../src/core/context-compaction.js';

const model = (contextWindow,extra={}) => validateModel({id:'custom',contextWindow,maxOutput:8192,...extra});
test('automatic compaction is 90 percent of the effective total window, independently of 1M',()=>{
 for(const [contextWindow,thresholdTokens] of [[1000000,900000],[272000,244800],[128000,115200],[200000,180000],[1050000,945000],[1024,921]]){
  const m=model(contextWindow,{maxOutput:Math.min(8192,contextWindow-1)});
  assert.deepEqual(autoCompactionPolicy(m),{contextWindow,thresholdTokens,percent:90,buffer:'10%'});
 }
});
test('1M overrides only the policy window; cancellation restores its original threshold and budgets',()=>{
 const m=model(272000),before=structuredClone(m),base=effectiveLimits(m);
 m.context1m=true;assert.equal(autoCompactionPolicy(m).thresholdTokens,900000);
 assert.equal(m.contextWindow,272000);assert.equal(m.maxInput,before.maxInput);assert.equal(m.maxOutput,before.maxOutput);
 m.context1m=false;assert.equal(autoCompactionPolicy(m).thresholdTokens,244800);assert.deepEqual(m,before);assert.deepEqual(effectiveLimits(m),base);
});
test('90 percent target does not silently rewrite a manual input cap or inflate output limits',()=>{
 const m=model(272000,{maxInput:100000,limitSources:{contextWindow:'manual',maxOutput:'manual',maxInput:'manual'},context1m:true});
 assert.equal(autoCompactionPolicy(m).thresholdTokens,900000);assert.equal(effectiveLimits(m).maxInput,100000);assert.equal(effectiveLimits(m).maxOutput,8192);
});
test('Claude settings respect its documented 100K-1M window setting bounds',()=>{
 assert.equal(claudeCompactionWindow(model(272000)),244800);
 assert.equal(claudeCompactionWindow(model(128000)),115200);
 assert.equal(claudeCompactionWindow(model(1000000)),900000);
 assert.equal(claudeCompactionWindow(model(1024,{maxOutput:1})),100000);
 assert.equal(claudeCompactionWindow(model(10000000)),900000);
});

test('the exported compaction input budget is the smaller of 90 percent and the original input budget',()=>{
 const normal=model(272000);assert.equal(compactionInputBudget(normal),244800);assert.equal(normal.maxInput,263808);
 assert.equal(compactionInputBudget({...normal,context1m:true}),900000);
 const capped=model(272000,{maxInput:100000,limitSources:{contextWindow:'manual',maxOutput:'manual',maxInput:'manual'},context1m:true});assert.equal(compactionInputBudget(capped),100000);
});

test('Claude native window inference accounts for recognized 200K variants and unrecognized gateway IDs',()=>{
 assert.equal(claudeCompactionWindow(model(272000,{id:'claude-sonnet-4-6'})),180000);
 assert.equal(claudeCompactionWindow(model(272000),128000),115200);
 assert.equal(claudeCompactionWindow(model(272000,{id:'claude-sonnet-5'})),244800);
});

test('Claude canonical names are matched from known provider/date/1M aliases without guessing arbitrary future versions',()=>{
 assert.equal(claudeCanonicalModelId('p_abcdef012345/claude-sonnet-4-6[1m]'),'claude-sonnet-4-6');
 assert.equal(claudeCanonicalModelId('anthropic/claude-sonnet-4.5-20250929'),'claude-sonnet-4-5');
 assert.equal(claudeCanonicalModelId('us.anthropic.claude-opus-4-8-v1:0'),'claude-opus-4-8');
 assert.equal(claudeCanonicalModelId('claude-sonnet-50'),null);assert.equal(claudeCanonicalModelId('gpt-fixture'),null);
});
