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

test('usage status filters exclude HTTP 200 but keep other response codes',async()=>{
 const {view}=fixture({...response,options:{...response.options,statuses:[200,500]}});
 await view.refresh();

 const html=view.render();
 const statuses=html.match(/<select[^>]*id="usage-status"[^>]*>([\s\S]*?)<\/select>/)?.[1];
 assert.ok(statuses);
 assert.match(statuses,/<option value="success"[^>]*>成功<\/option>/);
 assert.doesNotMatch(statuses,/<option value="200"/);
 assert.match(statuses,/<option value="500"[^>]*>HTTP 500<\/option>/);
});

test('legacy HTTP 200 usage filter selection maps to success',async()=>{
 const {view,requests}=fixture(response);
 await view.change({id:'usage-status',value:'200'});

 assert.equal(requests.at(-1).payload.status,'success');
});
