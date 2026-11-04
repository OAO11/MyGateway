import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {providerDeletionTargets,removeProviders} from '../src/core/provider-deletion.js';
import {defaultState} from '../src/core/domain.js';
import {Store} from '../src/core/store.js';
import {createProvidersView} from '../src/renderer/providers-view.js';
const fixture=()=>{
 const state=defaultState();state.providers=['p_a','p_b','p_ab','p_c'].map((id,i)=>({id,name:['Alpha','Beta','Alpha Keep','Gamma'][i],enabled:i!==1,baseUrl:'https://fixture.invalid',protocols:['responses'],models:[{id:'m',listed:true}],secret:'fixture-'+id}));
 for(const client of Object.values(state.clients)){client.providerIds=['p_a','p_b','p_ab','p_c'];client.activeProviderId='p_a';client.modelIds=['p_a/m','p_b/m','p_ab/m','p_c/m'];client.defaultModel='p_b/m';}
 state.clients.pi.activeProviderId='p_c';state.clients.pi.defaultModel='p_c/m';return state;
};
test('batch deletion deduplicates IDs and removes only exact supplier routes/defaults for every client',()=>{
 const state=fixture(),before=structuredClone(state);assert.deepEqual(providerDeletionTargets(state,['p_a','p_b','p_a']).map(p=>p.id),['p_a','p_b']);assert.deepEqual(state,before);
 const result=removeProviders(state,['p_a','p_b','p_a']);assert.equal(result.count,2);assert.deepEqual(state.providers,before.providers.slice(2));
 for(const [id,client]of Object.entries(state.clients)){assert.deepEqual(client.providerIds,['p_ab','p_c']);assert.deepEqual(client.modelIds,['p_ab/m','p_c/m']);assert.equal(client.activeProviderId,id==='pi'?'p_c':'');assert.equal(client.defaultModel,id==='pi'?'p_c/m':'');}
 assert.equal(state.gatewayToken,before.gatewayToken);assert.deepEqual(state.syncStatus,before.syncStatus);
});
test('invalid or stale selections fail before any mutation; all-provider removal is supported',()=>{
 for(const ids of [undefined,'p_a',[],[null],[''],['p_a',42],['p_a','missing']]){const state=fixture(),before=structuredClone(state);assert.throws(()=>removeProviders(state,ids));assert.deepEqual(state,before);}
 const state=fixture();removeProviders(state,state.providers.map(p=>p.id));assert.deepEqual(state.providers,[]);for(const client of Object.values(state.clients)){assert.deepEqual(client.providerIds,[]);assert.deepEqual(client.modelIds,[]);assert.equal(client.activeProviderId,'');assert.equal(client.defaultModel,'');}
});
test('batch persists in one store update and disk failure retains the entire previous inventory/routes',t=>{
 const root=fs.mkdtempSync(path.resolve('.test-artifacts','provider-delete-store-'));t.after(()=>{assert.ok(fs.realpathSync(root).startsWith(fs.realpathSync('.test-artifacts')+path.sep));fs.rmSync(root,{recursive:true,force:true});});
 const store=new Store(root,{encrypt:x=>x,decrypt:x=>x});store.update(s=>Object.assign(s,fixture()));const previous=structuredClone(store.state),contents=fs.readFileSync(store.file,'utf8'),file=store.file;store.file=root;
 assert.throws(()=>store.update(s=>removeProviders(s,['p_a','p_b'])));assert.deepEqual(store.state,previous);assert.equal(fs.readFileSync(file,'utf8'),contents);
 store.file=file;store.update(s=>removeProviders(s,['p_a','p_b']));const reopened=new Store(root,{encrypt:x=>x,decrypt:x=>x});assert.deepEqual(reopened.state.providers.map(p=>p.id),['p_ab','p_c']);
});
const esc=value=>String(value??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
test('batch selection spans search results, select-all affects only visible rows, and deleted IDs are pruned',()=>{
 const state=fixture(),view=createProvidersView({getState:()=>state,esc,icon:()=>'',heading:(a,b,actions)=>actions,empty:()=>''});
 assert.match(view.render(),/data-action="delete-providers" disabled/);view.change({id:'',dataset:{providerSelect:'p_b'},checked:true});view.search('Alpha');view.change({id:'provider-select-all',dataset:{},checked:true});assert.deepEqual(view.selection(),['p_b','p_a','p_ab']);
 view.change({id:'provider-select-all',dataset:{},checked:false});assert.deepEqual(view.selection(),['p_b']);assert.match(view.render(),/删除已选（1）/);
 state.providers=state.providers.filter(p=>p.id!=='p_b');assert.deepEqual(view.selection(),[]);assert.match(view.render(),/data-action="delete-providers" disabled/);
});
