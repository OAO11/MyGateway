import assert from 'node:assert/strict';
import test from 'node:test';
import {createModelEditor} from '../src/renderer/model-editor.ts';

const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
const model=(id,listed=false)=>({id,listed,clients:[],displayName:id});
function fixture(api){
 const elements=new Map();
 const element=selector=>{if(!elements.has(selector))elements.set(selector,{innerHTML:'',textContent:'',value:'',open:false,disabled:false,hidden:false,scrollTop:0,attributes:{},addEventListener(){},querySelectorAll(){return [];},matches(){return false;},setAttribute(k,v){this.attributes[k]=String(v);},getAttribute(k){return this.attributes[k];},showModal(){this.open=true;},close(){this.open=false;},focus(){},closest(){return {scrollTop:0};}});return elements.get(selector);};
 globalThis.document={querySelector:element,querySelectorAll:()=>[],addEventListener(){}};
 globalThis.window={addEventListener(){}};
 let draft={id:'provider-one',models:[model('existing',true)]};
 const errors=[];
 const editor=createModelEditor({getDraft:()=>draft,readDraft:()=>structuredClone(draft),api,toast:message=>errors.push(message),confirmAction:async()=>true,esc:value=>String(value??'').replaceAll('<','&lt;'),icon:()=>''});
 editor.load();
 return {editor,element,errors,get draft(){return draft;},set draft(value){draft=value;}};
}

test('every picker opening fetches upstream even with saved models and exposes new entries',async()=>{
 let count=0;const f=fixture(async(method,payload)=>{assert.equal(method,'discover');assert.equal(payload.id,'provider-one');count++;return {models:[...payload.models,model('new-'+count)],lastDiscovery:'now-'+count};});
 await f.editor.openPicker();assert.equal(count,1);assert.match(f.element('#picker-models').innerHTML,/new-1/);
 assert.equal(f.draft.models[0].listed,true);assert.equal(f.draft.models[1].listed,false);
 f.element('#picker-done').onclick();await f.editor.openPicker();assert.equal(count,2);assert.match(f.element('#picker-models').innerHTML,/new-2/);
});

test('opens immediately with sync feedback, blocks stale choices, and does not duplicate requests',async()=>{
 const pending=deferred();let calls=0;const f=fixture(()=>{calls++;return pending.promise;});
 const opening=f.editor.openPicker();assert.equal(f.element('#model-picker-dialog').open,true);
 assert.equal(f.element('#picker-models').getAttribute('aria-busy'),'true');assert.equal(f.element('#picker-done').disabled,true);
 assert.match(f.element('#picker-models').innerHTML,/disabled/);assert.match(f.element('#picker-sync-status').textContent,/同步/);
 await f.editor.openPicker();assert.equal(calls,1);
 pending.resolve({models:[model('fresh')],lastDiscovery:'now'});await opening;
 assert.equal(f.element('#picker-models').getAttribute('aria-busy'),'false');assert.equal(f.element('#picker-done').disabled,false);
});

test('failed synchronization preserves existing settings and allows explicit retry',async()=>{
 let calls=0;const f=fixture(async()=>{if(++calls===1)throw Error('HTTP 503');return {models:[model('existing',true),model('recovered')],lastDiscovery:'now'};});
 const previous=structuredClone(f.draft.models);await f.editor.openPicker();
 assert.equal(f.element('#model-picker-dialog').open,true);assert.deepEqual(f.draft.models,previous);
 assert.match(f.element('#picker-error').textContent,/HTTP 503/);assert.match(f.element('#picker-error').textContent,/保留/);
 assert.equal(f.element('#picker-refresh').disabled,false);await f.element('#picker-refresh').onclick();
 assert.match(f.element('#picker-models').innerHTML,/recovered/);assert.equal(f.element('#picker-error').textContent,'');
});

test('cancel restores original selection while keeping newly discovered candidates unselected',async()=>{
 const f=fixture(async()=>({models:[model('existing',true),model('new')],lastDiscovery:'now'}));await f.editor.openPicker();
 f.draft.models[0].listed=false;f.draft.models[1].listed=true;f.element('#picker-cancel').onclick();
 assert.deepEqual(f.draft.models.map(m=>m.listed),[true,false]);assert.equal(f.element('#model-picker-dialog').open,false);
});

test('closing and reopening ignores a late response without overwriting the newer list',async()=>{
 const old=deferred(),fresh=deferred();let calls=0;const f=fixture(()=>++calls===1?old.promise:fresh.promise);
 const first=f.editor.openPicker();f.element('#picker-cancel').onclick();const second=f.editor.openPicker();
 old.resolve({models:[model('obsolete')],lastDiscovery:'old'});await first;
 assert.equal(f.element('#picker-done').disabled,true);assert.doesNotMatch(f.element('#picker-models').innerHTML,/obsolete/);
 fresh.resolve({models:[model('current')],lastDiscovery:'new'});await second;
 assert.equal(f.draft.models[0].id,'current');assert.equal(f.draft.lastDiscovery,'new');
});

test('switching provider invalidates pending results and errors',async()=>{
 for(const reject of [false,true]){
  const pending=deferred();const f=fixture(()=>pending.promise);const request=f.editor.openPicker();
  f.draft={id:'provider-two',models:[model('other',true)]};f.editor.load();
  if(reject)pending.reject(Error('old provider error'));else pending.resolve({models:[model('wrong')],lastDiscovery:'old'});
  await request;assert.equal(f.draft.models[0].id,'other');assert.equal(f.element('#picker-error').textContent,'');assert.deepEqual(f.errors,[]);
 }
});

test('successful discovery replaces stale selections with only current upstream candidates',async()=>{
 const f=fixture(async()=>({models:[model('new')],lastDiscovery:'now'}));await f.editor.openPicker();
 assert.deepEqual(f.draft.models.map(m=>m.id),['new']);
 assert.doesNotMatch(f.element('#picker-models').innerHTML,/existing|上游未返回|本地保留/);
 assert.equal(f.element('#picker-summary').textContent,'已选 0 / 共 1');
 f.element('#picker-cancel').onclick();assert.deepEqual(f.draft.models.map(m=>m.id),['new']);
});

test('successful empty discovery clears the picker and its selected count',async()=>{
 const f=fixture(async()=>({models:[],lastDiscovery:'now'}));await f.editor.openPicker();
 assert.deepEqual(f.draft.models,[]);assert.equal(f.element('#picker-summary').textContent,'已选 0 / 共 0');
 assert.doesNotMatch(f.element('#picker-models').innerHTML,/existing/);
});


test('an empty new provider can recover from discovery failure in the open picker',async()=>{
 let calls=0;const f=fixture(async()=>{if(++calls===1)throw Error('请先输入 API Key');return {models:[model('first')],lastDiscovery:'now'};});
 f.draft.models=[];f.editor.load();await f.editor.openPicker();
 assert.equal(f.element('#model-picker-dialog').open,true);assert.match(f.element('#picker-error').textContent,/API Key/);
 await f.element('#picker-refresh').onclick();assert.equal(f.draft.models[0].id,'first');assert.equal(f.draft.models[0].listed,false);
});

test('closing the provider cancels synchronization and leaves no late writes or error notifications',async()=>{
 const pending=deferred();const f=fixture(()=>pending.promise);const opening=f.editor.openPicker();f.editor.close();f.draft=null;
 pending.resolve({models:[model('late')],lastDiscovery:'late'});await opening;
 assert.equal(f.element('#model-picker-dialog').open,false);assert.equal(f.element('#discover').disabled,false);assert.deepEqual(f.errors,[]);
});

test('same model on separate keys has independent choices, channel search and cancel',async()=>{
 const catalogKeys=[{id:'k1',label:'gpt不降智'},{id:'k2',label:'gpt渠道2'}];
 const models=[{...model('same',true),keyId:'k1'},{...model('same'),keyId:'k2'}];
 const f=fixture(async()=>({models:structuredClone(models),catalogKeys,lastDiscovery:'now'}));
 f.draft.keyRefs=catalogKeys;f.draft.models=structuredClone(models);f.editor.load();await f.editor.openPicker();
 assert.match(f.element('#picker-models').innerHTML,/gpt不降智[\s\S]*data-picker-model="0"[\s\S]*gpt渠道2[\s\S]*data-picker-model="1"/);
 f.element('#picker-search').oninput({target:{value:'渠道2'}});
 assert.doesNotMatch(f.element('#picker-models').innerHTML,/gpt不降智|data-picker-model="0"/);
 f.element('#picker-all').onclick();assert.deepEqual(f.draft.models.map(m=>m.listed),[true,true]);
 f.element('#picker-cancel').onclick();assert.deepEqual(f.draft.models.map(m=>m.listed),[true,false]);
});
