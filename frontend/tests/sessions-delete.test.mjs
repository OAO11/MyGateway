import assert from 'node:assert/strict';
import test from 'node:test';
import {createSessionsView} from '../src/features/sessions/sessions-view.ts';
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
const esc=value=>String(value??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
const session=(id,client='codex',directoryKey='project')=>({id,client,directoryKey,key:`${client}:${id}:${directoryKey}`,directory:directoryKey,title:`Title ${id}`,updatedAt:'2026-11-12T01:00:00Z'});
const catalogue=sessions=>({sessions,groups:[...new Set(sessions.map(s=>s.directoryKey))].filter(Boolean).map(key=>({key,directory:key,count:sessions.filter(s=>s.directoryKey===key).length,updatedAt:sessions.find(s=>s.directoryKey===key).updatedAt})),warnings:[],scannedAt:'2026-11-12T01:00:00Z'});
const action=(name,key)=>({closest:selector=>selector==='[data-session-action]'?{dataset:{sessionAction:name,sessionKey:key}}:null});
const directory=key=>({closest:selector=>selector==='[data-session-directory]'?{dataset:{sessionDirectory:key}}:null});
const success=rows=>({deleted:rows.length,removed:rows.map(({client,id})=>({client,id})),partial:false,errors:[],warnings:[]});
async function fixture(rows){
 const deletion=deferred(),reads=[],paints=[],notices=[];let first=true;
 const view=createSessionsView({esc,icon:()=>'',toast:(...args)=>notices.push(args),onChange:()=>{if(!view.isDeleting())paints.push(view.render());},api:method=>{
  if(method==='deleteSessions')return deletion.promise;
  if(method==='sessions'){if(first){first=false;return Promise.resolve(catalogue(rows));}const read=deferred();reads.push(read);return read.promise;}
  throw Error(method);
 }});
 await view.refresh();await view.handle(directory('project'));
 return {view,deletion,reads,paints,notices};
}

test('single deletion paints immediately without waiting for a catalogue request',async()=>{
 const a=session('a'),b=session('b');const {view,deletion,reads,paints}=await fixture([a,b]);
 const pending=view.handle(action('delete-one',a.key));let finished=false;pending.then(()=>finished=true);
 deletion.resolve(success([a]));await new Promise(resolve=>setImmediate(resolve));
 assert.equal(view.isDeleting(),false);assert.equal(finished,true);
 assert.ok(paints.length);assert.doesNotMatch(paints[0],/Title a/);assert.match(paints[0],/Title b/);assert.match(paints[0],/共 1 个会话/);
 assert.equal(reads.length,1);reads[0].resolve(catalogue([b]));await pending;
});

test('batch deletion removes related identities across directories without affecting another client',async()=>{
 const rows=Array.from({length:11},(_,i)=>session(String(i))),child=session('child','codex','other'),sameID=session('10','claude');
 const {view,deletion}=await fixture([...rows,child,sameID]);
 view.filter({id:'session-page-size',value:'10'});await view.handle(action('next'));
 view.filter({dataset:{sessionSelect:rows[10].key},checked:true});view.filter({dataset:{sessionSelect:rows[9].key},checked:true});
 const pending=view.handle(action('delete-selected'));deletion.resolve({...success([rows[9],rows[10],child]),deleted:2});
 await new Promise(resolve=>setImmediate(resolve));
 const html=view.render();assert.doesNotMatch(html,new RegExp(`data-session-key="${rows[10].key}"`));assert.match(html,new RegExp(`data-session-key="${sameID.key}"`));assert.doesNotMatch(html,/data-session-directory="other"/);assert.match(html,/共 10 个会话/);
 assert.match(html,/共 1 页/);assert.match(html,/data-session-page="1"/); // The final page disappears after the batch is removed.
 assert.equal(view.isDeleting(),false);await pending;
});

test('partial deletion retains failed selections and ignores older refresh responses',async()=>{
 const a=session('a'),b=session('b');const {view,deletion,reads}=await fixture([a,b]);
 view.filter({dataset:{sessionSelect:a.key},checked:true});view.filter({dataset:{sessionSelect:b.key},checked:true});
 const pending=view.handle(action('delete-selected'));const stale=view.refresh();
 deletion.resolve({...success([a]),partial:true,errors:['b is busy']});await new Promise(resolve=>setImmediate(resolve));
 assert.equal(view.isDeleting(),false);assert.doesNotMatch(view.render(),/Title a/);assert.match(view.render(),/Title b/);assert.match(view.render(),/已选 1 个/);
 reads[0].resolve({...catalogue([a,b]),deleting:true});await stale;
 assert.doesNotMatch(view.render(),/Title a/);assert.match(view.render(),/b is busy/);
 reads[1].resolve(catalogue([b]));await pending;
});

test('removing the last session removes its empty directory immediately',async()=>{
 const a=session('a');const {view,deletion}=await fixture([a]);const pending=view.handle(action('delete-one',a.key));
 deletion.resolve(success([a]));await new Promise(resolve=>setImmediate(resolve));
 assert.equal(view.isDeleting(),false);assert.doesNotMatch(view.render(),/data-session-directory="project"/);assert.match(view.render(),/请选择一个项目目录/);await pending;
});

for(const outcome of ['cancel','error'])test(`${outcome} preserves rows and selection without waiting for refresh`,async()=>{
 const a=session('a');const {view,deletion}=await fixture([a]);view.filter({dataset:{sessionSelect:a.key},checked:true});
 const pending=view.handle(action('delete-selected'));const result=pending.catch(error=>error);
 if(outcome==='cancel')deletion.resolve({cancelled:true});else deletion.reject(Error('locked'));
 await new Promise(resolve=>setImmediate(resolve));assert.equal(view.isDeleting(),false);assert.match(view.render(),/Title a/);assert.match(view.render(),/已选 1 个/);
 if(outcome==='error')assert.match((await result).message,/locked/);else await result;
});
