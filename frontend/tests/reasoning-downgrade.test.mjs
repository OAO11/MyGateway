import assert from 'node:assert/strict';
import test from 'node:test';
import {createGlobalLogsView} from '../src/features/logs/global-logs-view.ts';

const samples=[
 // Client request, forwarded request, upstream report, visible line, source to find on hover.
 [' MAX ','max','Max','max','上游回报：max'],
 ['max','max',null,'max','上游回报：未上报'],
 [undefined,'high',undefined,'high','网关转发：high'], // Historical row without evidence columns.
 [null,null,'none','none','上游回报：none'],
 ['xhigh',null,null,'xhigh','网关转发：无记录'],
 ['max','xhigh',null,'max->xhigh','网关转发：xhigh'],
 ['max','max','xhigh','max->xhigh','上游回报：xhigh'],
 [null,'max','high','max->high','网关转发：max'],
 ['max','xhigh','high','max->high','上游回报：high'],
 ['max',null,'high','max->high','网关转发：无记录'],
 ['high','max','ultra','ultra','上游回报：ultra'],
 ['max','high','max','max','上游回报：max'],
 ['max','low','high','max->high','网关转发：low'],
 ['max','budget:2048','high','high','网关转发：预算 2048 Tokens'],
 ['max','budget:2048',null,'—','网关转发：预算 2048 Tokens'],
 ['auto','minimal','<untrusted>','minimal','网关转发：minimal'],
 [null,null,null,'—','上游回报：未上报'],
 ['auto','unknown','<untrusted>','—','客户端请求：无记录'],
];

test('the independent effort column shows only the initial and final level, with sources on hover',async()=>{
 const rows=samples.map(([requestedReasoningEffort,reasoningEffort,reportedReasoningEffort],i)=>({id:String(i),model:'example',provider:'fixture',client:'codex',outcome:'success',status:200,requestedReasoningEffort,reasoningEffort,reportedReasoningEffort}));
 const view=createGlobalLogsView({api:async()=>({rows,page:1,pageCount:1}),esc:String,icon:()=>'',toast:()=>{}});
 await view.refresh();const html=view.render(),cells=[...html.matchAll(/<td class="log-effort-cell">([\s\S]*?)<\/td>/g)];
 assert.equal(cells.length,samples.length);
 samples.forEach(([,,,expected,source],i)=>{
  const line=cells[i][1].match(/<span\b([^>]*)>([^<]*)<\/span>/);
  assert.ok(line,`row ${i}: missing effort`);
  assert.equal(line[2],expected,`row ${i}`);
  assert.equal(/\beffort-drop\b/.test(line[1]),expected.includes('->'));
  assert.ok(line[1].match(/\btitle="([^"]+)"/)?.[1].includes(source),`row ${i}: missing ${source}`);
 });
 assert.doesNotMatch(html,/<untrusted>/);
 assert.doesNotMatch(html.replace(/<td class="log-effort-cell">[\s\S]*?<\/td>/g,''),/class="log-effort\b|effort-drop/);
});

test('only evidence of upstream rerouting adds a second model line',async()=>{
 const model='org/gpt-6-astra', routeId='p_test/k_test/'+model+'?effort=max', base={model,routeId,clientModel:routeId,upstreamModel:model};
 const fixtures=[
  [{...base,reportedModel:'gpt-6-luna'},model,'gpt-6-luna'],
  [{...base,reportedModel:model},model,null],
  [{...base,reportedModel:''},model,null],
  [{...base,client:'claude',clientModel:routeId+'[1m]',reportedModel:model},model,null],
  [{...base,upstreamModel:'local-mapping',reportedModel:'local-mapping'},model,null],
  [{...base,clientModel:'a/real/client-alias',reportedModel:'gpt-6-luna'},'a/real/client-alias','gpt-6-luna'],
  [{model:'historic'},'historic',null],
 ];
 const rows=fixtures.map(([fields],i)=>({id:String(i),provider:'Test',client:'codex',status:200,outcome:'success',...fields}));
 const view=createGlobalLogsView({api:async()=>({rows,page:1,pageCount:1}),esc:String,icon:()=>'',toast:()=>{}});
 await view.refresh();const html=view.render();
 assert.deepEqual([...html.matchAll(/<th>([^<]+)<\/th>/g)].map(m=>m[1]),['时间','供应商 / 应用','模型','思考强度','流 / 协议','Tokens / 耗时','详情','操作']);
 const cells=[...html.matchAll(/<td class="log-model-cell">([\s\S]*?)<\/td>/g)].map(m=>m[1].replace(/<[^>]*>/g,''));
 assert.deepEqual(cells,fixtures.map(([,first,second])=>first+(second?'上游路由：'+second:'')));
});

test('details distinguish a missing report from history and keep the full client selector',async t=>{
 const body={innerHTML:''};
 const dialog={querySelector:()=>body,showModal:()=>{}};
 const previous=globalThis.document;
 globalThis.document={querySelector:sel=>sel==='#log-detail-dialog'?dialog:null};
 t.after(()=>{if(previous===undefined)delete globalThis.document;else globalThis.document=previous;});
 for(const [reportedModel,label] of [[null,'当时未记录'],['','未上报'],['luna','luna']]){
  const row={id:'r',client:'codex',model:'astra',clientModel:'p_x/astra',upstreamModel:'astra',reportedModel};
  const view=createGlobalLogsView({api:async()=>({rows:[row],page:1,pageCount:1}),esc:String,icon:()=>'',toast:()=>{}});
  await view.refresh();await view.handle({closest:()=>({dataset:{globalAction:'detail',logId:'r'}})});
  assert.ok(body.innerHTML.includes(`<dt>上游回报模型</dt><dd>${label}</dd>`));
  assert.ok(body.innerHTML.includes('<dt>客户端请求模型</dt><dd>p_x/astra</dd>'));
  assert.ok(body.innerHTML.includes('<dt>网关转发目标模型</dt><dd>astra</dd>'));
 }
});
