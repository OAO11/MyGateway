import test from 'node:test';
import assert from 'node:assert/strict';
import {availableModelsFor,routeId,routesFor} from '../src/core/routing.ts';
import {providerClientStatus} from '../src/core/client-readiness.ts';

const provider={id:'p_test',name:'any',enabled:true,protocols:['responses'],keyCount:2,keyRefs:[{id:'k_original',label:'github',legacy:true},{id:'k_second',label:'linuxdo'}],models:[{id:'claude-sonnet-4',listed:true,displayName:'claude-sonnet-4'}]};
test('each labeled key has a selectable stable model route',()=>{
 const models=availableModelsFor(provider,'codex');
 assert.deepEqual(models.map(m=>routeId(provider,m)),['p_test/claude-sonnet-4','p_test/k_second/claude-sonnet-4']);
 const state={providers:[provider],clients:{codex:{mode:'aggregate',providerIds:['p_test'],modelIds:models.map(m=>routeId(provider,m))}}};
 assert.deepEqual(routesFor(state,'codex').map(r=>r.label),['claude-sonnet-4 [any-github]','claude-sonnet-4 [any-linuxdo]']);
 assert.equal(providerClientStatus(provider,'codex',['p_test/k_second/claude-sonnet-4']).selectedCount,1);
});
test('removing primary key does not give its route to a surviving key',()=>{
 const changed={...provider,keyCount:1,keyRefs:[{...provider.keyRefs[1],label:'renamed'}]};
 const model=availableModelsFor(changed,'codex')[0];
 assert.equal(routeId(changed,model),'p_test/k_second/claude-sonnet-4');
 assert.equal(providerClientStatus(changed,'codex',['p_test/claude-sonnet-4']).selectedCount,0);
});
test('legacy multi-key data exposes the same deterministic identities as backend',()=>{
 const legacy={...provider,keyRefs:undefined};
 assert.deepEqual(availableModelsFor(legacy,'codex').map(m=>routeId(legacy,m)),['p_test/claude-sonnet-4','p_test/k_legacy_2/claude-sonnet-4']);
});
