import assert from 'node:assert/strict';
import test from 'node:test';
import {saveClientRouting} from '../src/features/clients/client-save-controller.ts';
import {createClientRoutingView} from '../src/features/clients/client-routing-view.ts';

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

test('cancelling the external-edit confirmation keeps the draft and does not close the form',async()=>{
 const {events,deps}=fixture({cancelled:true});await saveClientRouting('codex',deps);assert.deepEqual(events,[['setClient',{client:'codex'}]]);
});

test('successful save scrolls to the page top after refresh, errors preserve position',async()=>{
 for(const status of ['synced','error','cancelled']){const {events,deps}=fixture({autoSync:[{client:'codex',status}]});await saveClientRouting('codex',deps);if(status==='synced'){assert.ok(events.findIndex(e=>e[0]==='top')>events.findIndex(e=>e[0]==='refresh'));}else assert.ok(!events.some(e=>e[0]==='top'));}
});

function viewportFixture(){
 const frames=new Map();let frameId=0;
 const content={scrollTop:640,querySelectorAll:()=>[],scrollTo({top}){this.scrollTop=top;}};
 globalThis.document={body:{dataset:{page:'clients'}},activeElement:null,querySelector:selector=>selector==='#content'?content:null,querySelectorAll:()=>[]};
 globalThis.requestAnimationFrame=callback=>{frames.set(++frameId,callback);return frameId;};
 globalThis.cancelAnimationFrame=id=>frames.delete(id);
 const routing=createClientRoutingView({getState:()=>({clients:{codex:{providerIds:[],modelIds:[]}},providers:[]}),esc:String,icon:()=>''});
 const flush=()=>{const pending=[...frames.values()];frames.clear();for(const callback of pending)callback();};
 return {content,routing,flush};
}
test('successful save stays at the top after deferred routing restoration and another refresh',async()=>{
 const {content,routing,flush}=viewportFixture(),{deps}=fixture();
 const refresh=async()=>{routing.capture();routing.restore();};
 await saveClientRouting('codex',{...deps,routing,refresh,scrollToTop:()=>routing.scrollToTop()});
 assert.equal(content.scrollTop,0);flush();assert.equal(content.scrollTop,0);
 await refresh();flush();assert.equal(content.scrollTop,0);
});
test('failed synchronization retains the viewport through deferred restoration',async()=>{
 const {content,routing,flush}=viewportFixture(),{deps}=fixture({autoSync:[{client:'codex',status:'error'}]});
 await saveClientRouting('codex',{...deps,routing,refresh:async()=>{routing.capture();routing.restore();},scrollToTop:()=>routing.scrollToTop()});
 flush();assert.equal(content.scrollTop,640);
});
test('pending client viewport restoration cannot scroll a different page',()=>{
 const {content,routing,flush}=viewportFixture();routing.capture();routing.restore();
 document.body.dataset.page='providers';content.scrollTop=120;flush();assert.equal(content.scrollTop,120);
});
