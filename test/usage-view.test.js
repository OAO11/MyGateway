import assert from'node:assert/strict';import{test}from'node:test';import{createUsageView}from'../src/renderer/usage-view.js';
const base={summary:{requests:831,knownUsage:831,totalTokens:100000,cacheHitRate:.8},rows:[],chart:[],bucket:'hour',counts:{requests:831,providers:3,models:7},totalRows:831,page:1,pageSize:20,pageCount:42,snapshot:831,options:{providers:[],models:[],statuses:[]},history:{total:831},refreshedAt:'2026-10-30T00:00:00Z'};
const action=(name,extra={})=>({closest:()=>({disabled:false,dataset:{usageAction:name,...extra}})});const esc=v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
test('usage UI renders full count, page size controls, cost-free metrics and unknown rather than zero',async()=>{const view=createUsageView({api:async()=>structuredClone(base),esc,icon:()=>'',toast:()=>{}});await view.refresh();const html=view.render();assert.ok(html.includes('共 831 条记录'));assert.ok(html.includes('/ 42'));assert.ok(html.includes('每页 100 条'));assert.ok(!html.includes('成本'));assert.ok(!html.includes('最近 200'));assert.ok(html.includes('缓存命中率'));});
test('pagination uses frozen snapshot; filter changes and explicit refresh start a fresh one',async()=>{const calls=[];const view=createUsageView({api:async(method,q)=>{calls.push(q);return{...structuredClone(base),page:q.page};},esc,icon:()=>'',toast:()=>{}});await view.refresh();await view.handle(action('next'));assert.equal(calls.at(-1).snapshot,831);assert.equal(calls.at(-1).page,2);await view.refresh({live:true});assert.equal(calls.at(-1).snapshot,831);await view.change({id:'usage-provider',value:'p_new'});assert.equal(calls.at(-1).snapshot,undefined);assert.equal(calls.at(-1).page,1);await view.handle(action('refresh'));assert.equal(calls.at(-1).snapshot,undefined);});
test('read failures do not show stale totals as if they matched a new filter',async()=>{let fail=false;const view=createUsageView({api:async()=>{if(fail)throw new Error('bad dates');return structuredClone(base);},esc,icon:()=>'',toast:()=>{}});await view.refresh();fail=true;await view.change({id:'usage-range',value:'custom'});const html=view.render();assert.ok(html.includes('bad dates'));assert.ok(!html.includes('共 831 条记录'));});
test('provider/model labels are escaped and cannot inject HTML into the statistics page',async()=>{const view=createUsageView({api:async()=>({...structuredClone(base),rows:[{id:'id',startedAt:Date.now(),client:'codex',provider:'<img src=x onerror=bad()>',model:'<script>bad()</script>',status:503,outcome:'http_error',inputTokens:null,newInputTokens:null,outputTokens:null,cacheReadTokens:null,cacheWriteTokens:null,firstTokenMs:null,durationMs:20,reasoningTokens:null,tokensPerSecond:null}]}),esc,icon:()=>'',toast:()=>{}});await view.refresh();const html=view.render();assert.ok(!html.includes('<script>'));assert.ok(!html.includes('<img src=x'));assert.ok(html.includes('&lt;script>'));});
test('page 1 live refresh advances snapshot but later pages stay frozen and no stale result wins',async()=>{const calls=[];let waitingResolve;let wait=false;const view=createUsageView({api:async(method,q)=>{calls.push(q);if(wait){wait=false;return new Promise(r=>waitingResolve=r);}return structuredClone(base);},esc,icon:()=>'',toast:()=>{}});await view.refresh();await view.refresh({live:true});assert.equal(calls.at(-1).snapshot,undefined);wait=true;const slow=view.refresh({reset:true});const fast=view.refresh({reset:true});await fast;waitingResolve({...structuredClone(base),summary:{...base.summary,requests:999},totalRows:999});await slow;assert.ok(view.render().includes('共 831 条记录'));});
test('an empty filtered result does not visually reset the selected numeric HTTP status',async()=>{const view=createUsageView({api:async()=>({...structuredClone(base),summary:{requests:0},totalRows:0,rows:[],options:{providers:[],models:[],statuses:[]}}),esc,icon:()=>'',toast:()=>{}});await view.refresh();await view.change({id:'usage-status',value:'503'});assert.ok(view.render().includes('value="503" selected'));assert.ok(view.render().includes('HTTP 503（当前无记录）'));});

const columnIds=['time','client','provider','model','input','output','cache-read','cache-write','cache-rate','speed','first-token','duration','status'];
const headers=html=>[...html.matchAll(/<th data-usage-column="([^"]+)"/g)].map(m=>m[1]);
const cell=(html,key)=>html.match(new RegExp('<td data-usage-cell="'+key+'"[^>]*>([\\s\\S]*?)</td>'))?.[1];
const record={id:'known',startedAt:Date.now(),client:'codex',provider:'供应商',model:'model',status:200,outcome:'success',inputTokens:1000,newInputTokens:200,outputTokens:120,cacheReadTokens:800,cacheWriteTokens:40,reasoningTokens:20,firstTokenMs:500,durationMs:2500,tokensPerSecond:60};
const storageFixture=raw=>{const values=new Map(raw===undefined?[]:[['usage.request-columns.v1',raw]]);return{getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)};};
test('request log has thirteen separate columns with total input, cache write/rate, HTTP success codes, zero and unknown values',async()=>{
 let row=record;
 const view=createUsageView({api:async()=>({...structuredClone(base),rows:[row]}),esc,icon:()=>'',toast:()=>{}});
 await view.refresh();let html=view.render();
 assert.deepEqual(headers(html),columnIds);assert.ok(!html.includes('usage-clients'));assert.ok(!html.includes('data-usage-client'));
 assert.ok(cell(html,'input').includes('1K'));assert.ok(cell(html,'cache-write').includes('40'));assert.ok(cell(html,'cache-rate').includes('80.0%'));assert.ok(cell(html,'status').includes('200'));assert.ok(cell(html,'speed').includes('60 tok/s'));
 row={...record,inputTokens:0,cacheReadTokens:0,cacheWriteTokens:0,status:503,outcome:'http_error'};await view.refresh();html=view.render();
 assert.equal(cell(html,'input'),'0');assert.equal(cell(html,'cache-read'),'0');assert.equal(cell(html,'cache-write'),'0');assert.equal(cell(html,'cache-rate'),'—');assert.ok(cell(html,'status').includes('503'));assert.ok(cell(html,'status').includes('上游错误'));
 row={...record,inputTokens:null,cacheReadTokens:null,cacheWriteTokens:null,status:0,outcome:'network_error'};await view.refresh();html=view.render();
 assert.equal(cell(html,'input'),'—');assert.equal(cell(html,'cache-write'),'—');assert.equal(cell(html,'cache-rate'),'—');assert.ok(cell(html,'status').includes('连接失败'));assert.ok(!cell(html,'status').includes('200'));
});
test('column selection persists across view recreation, keeps query snapshot/page unchanged and restores defaults',async()=>{
 const storage=storageFixture(),calls=[];
 const make=()=>createUsageView({storage,api:async(method,q)=>{calls.push(q);return{...structuredClone(base),page:q.page,rows:[record]};},esc,icon:()=>'',toast:()=>{}});
 const view=make();await view.refresh();await view.handle(action('next'));const count=calls.length;
 await view.change({dataset:{usageColumn:'provider'},checked:false});await view.change({dataset:{usageColumn:'cache-write'},checked:false});
 assert.equal(calls.length,count);assert.ok(!headers(view.render()).includes('provider'));assert.ok(!headers(view.render()).includes('cache-write'));
 const restored=make();await restored.refresh();assert.deepEqual(headers(restored.render()),columnIds.filter(id=>!['provider','cache-write'].includes(id)));
 await view.refresh({live:true});assert.equal(calls.at(-1).page,2);assert.equal(calls.at(-1).snapshot,831);
 await restored.handle(action('reset-columns'));assert.deepEqual(headers(restored.render()),columnIds);
 const defaults=make();await defaults.refresh();assert.deepEqual(headers(defaults.render()),columnIds);
});
test('invalid column preferences fall back safely and the final visible column cannot be hidden',async()=>{
 for(const raw of ['bad json','[]','{"version":1,"visible":[]}','{"version":1,"visible":["unknown"]}','{"version":9,"visible":["time"]}']){
  const view=createUsageView({storage:storageFixture(raw),api:async()=>({...structuredClone(base),rows:[record]}),esc,icon:()=>'',toast:()=>{}});await view.refresh();assert.deepEqual(headers(view.render()),columnIds);
 }
 const notices=[],storage=storageFixture('{"version":1,"visible":["time","invalid","time"]}');
 const view=createUsageView({storage,api:async()=>({...structuredClone(base),rows:[record]}),esc,icon:()=>'',toast:text=>notices.push(text)});await view.refresh();assert.deepEqual(headers(view.render()),['time']);
 await view.change({dataset:{usageColumn:'time'},checked:false});assert.deepEqual(headers(view.render()),['time']);assert.ok(notices.some(text=>text.includes('至少')));
});
