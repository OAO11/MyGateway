import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultState, makeProvider, routeId, routesFor, resolveRoute, mergeDiscoveredModels, validateBaseUrl } from '../src/core/domain.js';

test('direct selects one supplier; aggregate keeps duplicates and cannot fail over', () => {
  const s = defaultState();
  for (const name of ['A', 'B']) s.providers.push(makeProvider({name,baseUrl:'https://example.com/v1',protocols:['responses'],models:[{id:'gpt6.1-sol',clients:['codex'],contextWindow:128000,maxOutput:8192}]}));
  const [a,b] = s.providers;
  s.clients.codex = {mode:'direct',activeProviderId:a.id,providerIds:[a.id,b.id]};
  assert.equal(routesFor(s,'codex').length,1);
  assert.equal(routesFor(s,'codex')[0].label,'gpt6.1-sol(A)');
  assert.throws(()=>resolveRoute(s,'codex',routeId(b,b.models[0]),'responses'),/不可用/);
  s.clients.codex.mode='aggregate';
  assert.equal(routesFor(s,'codex').length,2);
  assert.equal(resolveRoute(s,'codex',routeId(b,b.models[0]),'responses').provider.id,b.id);
  assert.throws(()=>resolveRoute(s,'codex','gpt6.1-sol','responses'),/不可用/);
  assert.throws(()=>resolveRoute(s,'codex',routeId(a,a.models[0]),'messages'),/协议/);
});

test('discovery preserves user choices; missing upstream models are retained but flagged', () => {
 const prior=[{id:'x',clients:['codex'],contextWindow:1000000,maxOutput:16000}];
 const out=mergeDiscoveredModels(prior,[{id:'x'},{id:'y'}]);
 assert.equal(out[0].contextWindow,1000000); assert.deepEqual(out[0].clients,['codex']);
 assert.deepEqual(out[1].clients,[]);
 assert.equal(mergeDiscoveredModels(prior,[])[0].missing,true);
});

test('URLs reject credentials, query strings, and fragments',()=>{
 assert.equal(validateBaseUrl('https://example.com/v1/'),'https://example.com/v1');
 for(const x of ['file:///x','https://user:pass@example.com','https://example.com/?key=secret','https://example.com/#x']) assert.throws(()=>validateBaseUrl(x));
});
