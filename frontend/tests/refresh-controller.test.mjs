import assert from 'node:assert/strict';
import test from 'node:test';
import {createRefreshController,backgroundViewKey} from '../src/renderer/refresh-controller.ts';
const deferred=()=>{let resolve,reject;const promise=new Promise((ok,no)=>{resolve=ok;reject=no;});return {promise,resolve,reject};};
const tick=()=>new Promise(resolve=>setImmediate(resolve));
test('slow refreshes never overlap and repeated requests share a single follow-up',async()=>{
 const pending=[deferred(),deferred()];let calls=0,active=0,max=0;
 const c=createRefreshController({refresh:async()=>{const current=calls++;active++;max=Math.max(max,active);await pending[current].promise;active--;}});
 const first=c.run({live:true}),next=Array.from({length:20},()=>c.run({live:true}));assert.equal(calls,1);
 pending[0].resolve();await first;assert.equal(calls,2);pending[1].resolve();await Promise.all(next);assert.equal(max,1);assert.equal(calls,2);
});
test('an explicit refresh wins over queued background refreshes',async()=>{
 const first=deferred(),seen=[];const c=createRefreshController({refresh:async({live})=>{seen.push(live);if(seen.length===1)await first.promise;}});
 const a=c.run({live:true}),b=c.run({live:true}),d=c.run();first.resolve();await Promise.all([a,b,d]);assert.deepEqual(seen,[true,false]);
});
test('event bursts are throttled and hidden windows refresh once when visible',async()=>{
 let hidden=false,task=null,calls=0,cancelled=0;
 const c=createRefreshController({refresh:async()=>calls++,isHidden:()=>hidden,schedule:fn=>{assert.equal(task,null);task=fn;return 1;},cancel:()=>{task=null;cancelled++;}});
 for(let i=0;i<100;i++)c.notify();assert.equal(calls,0);const callback=task;task=null;callback();await tick();assert.equal(calls,1);
 c.notify();hidden=true;c.visibilityChanged();assert.equal(cancelled,1);for(let i=0;i<100;i++)c.notify();assert.equal(task,null);
 hidden=false;c.visibilityChanged();await tick();assert.equal(calls,2);c.visibilityChanged();await tick();assert.equal(calls,2);c.dispose();
});
test('a failed refresh releases the queue and later actions still complete',async()=>{
 const first=deferred();let calls=0;const c=createRefreshController({refresh:async()=>{if(++calls===1)await first.promise;}});
 const a=c.run(),b=c.run();const failed=assert.rejects(a,/network/);first.reject(Error('network'));await failed;await b;assert.equal(calls,2);
});
test('request progress does not invalidate unrelated pages but real state changes do',()=>{
 const original={providers:[{id:'one'}],appUpdate:{progress:0},sessionStatus:{scannedAt:'one'},runtime:{running:true,requestCount:0,usage:{savedThisRun:0},scripts:{instances:[],logs:{failed:0}}}};
 const next=structuredClone(original);next.runtime.requestCount=3;next.runtime.usage.savedThisRun=3;next.appUpdate.progress=30;
 for(const page of ['sessions','providers','models','clients'])assert.equal(backgroundViewKey(original,page),backgroundViewKey(next,page));
 for(const page of ['overview','usage','global-logs','settings'])assert.notEqual(backgroundViewKey(original,page),backgroundViewKey(next,page));
 next.providers.push({id:'two'});assert.notEqual(backgroundViewKey(original,'providers'),backgroundViewKey(next,'providers'));
 const scan=structuredClone(original);scan.sessionStatus.scannedAt='two';assert.notEqual(backgroundViewKey(original,'sessions'),backgroundViewKey(scan,'sessions'));
});
