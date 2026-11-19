import assert from 'node:assert/strict';
import test from 'node:test';
import {createUsageView} from '../src/features/usage/usage-view.ts';

function fixture(response){
 const requests=[];
 const api=async(method,payload)=>{requests.push({method,payload});return response;};
 const esc=value=>String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
 const view=createUsageView({api,esc,icon:()=>'',toast:()=>{},storage:null});
 return{view,requests};
}

const response={
 summary:{requests:1,succeeded:1,failed:0,knownUsage:1,partialUsage:0,unknownUsage:0,totalTokens:1234,inputTokens:800,newInputTokens:700,outputTokens:434,cacheReadTokens:0,cacheWriteTokens:0,knownInput:1,knownOutput:1,knownCache:0,knownDuration:0,knownFirstToken:0},
 counts:{requests:1,providers:1,models:1},chart:[],rows:[],totalRows:0,page:1,pageCount:1,snapshot:1,
 options:{providers:[],models:[],statuses:[]},
 topProviders:[{provider:'<Alpha>',totalTokens:1234,knownUsage:1}],
 topModels:[{model:'model-x',totalTokens:1234,knownUsage:1}],
};

test('usage view renders token rankings between the trend and detail table',async()=>{
 const {view,requests}=fixture(response);
 await view.refresh();
 const html=view.render();
 assert.ok(html.indexOf('usage-chart')<html.indexOf('usage-ranking-panel'));
 assert.ok(html.indexOf('usage-ranking-panel')<html.indexOf('usage-log-panel'));
 assert.match(html,/Top 供应商 Tokens/);
 assert.match(html,/Top 模型 Tokens/);
 assert.match(html,/&lt;Alpha&gt;/);
 assert.doesNotMatch(html,/<Alpha>/);
 assert.equal(requests[0].payload.range,'today');
});

test('usage rankings show a neutral empty state when nothing has reported token usage',async()=>{
 const {view}=fixture({...response,topProviders:[],topModels:[]});
 await view.refresh();
 assert.equal((view.render().match(/当前范围暂无已上报 Tokens/g)||[]).length,2);
});

test('usage status filters contain only result categories regardless of recorded HTTP codes',async()=>{
 const {view}=fixture({...response,options:{...response.options,statuses:[0,200,201,404,429,500,503]}});
 await view.refresh();

 const html=view.render();
 const statuses=html.match(/<select[^>]*id="usage-status"[^>]*>([\s\S]*?)<\/select>/)?.[1];
 assert.ok(statuses);
 assert.deepEqual([...statuses.matchAll(/<option value="([^"]+)"[^>]*>([^<]+)<\/option>/g)].map(([,value,label])=>[value,label]),[['all','全部状态'],['success','成功'],['errors','错误'],['failed','失败'],['cancelled','已取消']]);
});

test('provider drill-down and export preserve snapshot, model, date and return context',async()=>{
 const {view,requests}=fixture(response);
 const click=(action,props={})=>view.handle({closest:()=>({dataset:{usageAction:action,...props}})});
 await view.change({id:'usage-range',value:'yesterday'});await view.change({id:'usage-model',value:'model-x'});await click('tab',{usageTab:'models'});
 await click('keys',{provider:'alpha',model:'model-x'});assert.equal(requests.at(-1).payload.tab,'keys');
 await click('key-requests',{provider:'alpha',key:'ka'});await click('export');
 const exported=requests.at(-1);assert.equal(exported.method,'exportUsage');assert.deepEqual([exported.payload.range,exported.payload.model,exported.payload.keyId,exported.payload.snapshot],['yesterday','model-x','ka',1]);
 await click('clear-key');assert.equal(requests.at(-1).payload.tab,'keys');await click('clear-key');assert.deepEqual([requests.at(-1).payload.tab,requests.at(-1).payload.provider,requests.at(-1).payload.model],['models','all','model-x']);
});

test('usage submits every result category and resets obsolete HTTP selections',async()=>{
 const {view,requests}=fixture(response);
 for(const status of ['success','errors','failed','cancelled','all','200','404']){
  await view.change({id:'usage-status',value:status});
  assert.equal(requests.at(-1).payload.status,['200','404'].includes(status)?'all':status);
 }
});
