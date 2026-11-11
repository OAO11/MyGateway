import assert from 'node:assert/strict';
import test from 'node:test';
import {saveClientRouting} from '../src/renderer/client-save-controller.ts';

function fixture(result={autoSync:[{client:'codex',status:'success'}]}){
 const events=[];
 const deps={api:async(method,payload)=>{events.push([method,payload]);if(result instanceof Error)throw result;return result;},routing:{payload:client=>({client}),discard:client=>events.push(['discard',client])},applications:{close:client=>events.push(['close',client])},refresh:async()=>events.push(['refresh']),showResult:r=>events.push(['result',r]),scrollToTop:()=>events.push(['top'])};
 return {events,deps};
}
test('successful save closes only the saved client before refresh can capture open state',async()=>{
 const {events,deps}=fixture();await saveClientRouting('codex',deps);
 assert.deepEqual(events.slice(0,4),[['setClient',{client:'codex'}],['discard','codex'],['close','codex'],['refresh']]);
});
test('failed or cancelled synchronization stays expanded to show the error',async()=>{
 for(const status of ['error','cancelled']){const {events,deps}=fixture({autoSync:[{client:'codex',status}]});await saveClientRouting('codex',deps);assert.ok(!events.some(e=>e[0]==='close'));assert.ok(events.some(e=>e[0]==='refresh'));}
});
test('rejected save preserves configuration draft and expanded state',async()=>{
 const {events,deps}=fixture(Error('invalid model'));await assert.rejects(saveClientRouting('codex',deps),/invalid model/);assert.deepEqual(events,[['setClient',{client:'codex'}]]);
});

test('successful save scrolls to the page top after refresh, errors preserve position',async()=>{
 for(const status of ['synced','error','cancelled']){const {events,deps}=fixture({autoSync:[{client:'codex',status}]});await saveClientRouting('codex',deps);if(status==='synced'){assert.ok(events.findIndex(e=>e[0]==='top')>events.findIndex(e=>e[0]==='refresh'));}else assert.ok(!events.some(e=>e[0]==='top'));}
});
