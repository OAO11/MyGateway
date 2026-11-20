import test from 'node:test';
import assert from 'node:assert/strict';
import {availableModelsFor,routeId,routesFor} from '../src/core/routing.ts';
import {providerClientStatus} from '../src/core/client-readiness.ts';
import {createClientRoutingView} from '../src/features/clients/client-routing-view.ts';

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

test('client inventory only offers listed rows from the key that returned them',()=>{
 const p={...provider,models:[{id:'a',keyId:'k_original',listed:true},{id:'shared',keyId:'k_original',listed:false},{id:'b',keyId:'k_second',listed:true},{id:'shared',keyId:'k_second',listed:true}]};
 assert.deepEqual(availableModelsFor(p,'codex').map(m=>routeId(p,m)),['p_test/a','p_test/k_second/b','p_test/k_second/shared']);
});

test('client picker presents channel groups and only selects visible valid routes',()=>{
 const model=(id,keyId)=>({id,keyId,listed:true,contextWindow:128000,maxInput:120000,maxOutput:8000});
 const p={...provider,models:[model('alpha','k_original'),model('shared','k_original'),model('beta','k_second'),model('shared','k_second')]};
 const state={providers:[p],clients:{codex:{mode:'aggregate',providerIds:[],modelIds:[]}},backups:[],syncStatus:{}};
 const view=createClientRoutingView({getState:()=>state,esc:String,icon:()=>''});
 const html=view.render('codex');
 assert.match(html,/class="client-channel-heading">github[\s\S]*data-route-model="p_test\/alpha"[\s\S]*class="client-channel-heading">linuxdo[\s\S]*data-route-model="p_test\/k_second\/beta"/);
 assert.doesNotMatch(html,/data-route-model="p_test\/(k_second\/alpha|beta)"/);
 view.input({dataset:{clientRoutingSearch:'codex'},value:'linuxdo'});
 const filtered=view.render('codex');assert.doesNotMatch(filtered,/data-route-model="p_test\/alpha"/);
 view.change({dataset:{client:'codex',routeModel:'p_test/k_second/shared',provider:p.id},checked:true});
 assert.deepEqual(view.payload('codex').modelIds,['p_test/k_second/shared']);
});
