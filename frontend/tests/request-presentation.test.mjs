import assert from 'node:assert/strict';
import test from 'node:test';
import {createGlobalLogsView} from '../src/features/logs/global-logs-view.ts';
import {createUsageView} from '../src/features/usage/usage-view.ts';
import {requestTime,renderRequestTime} from '../src/renderer/request-time.ts';

const esc=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const startedAt=new Date(2026,10,17,9,8,7).getTime();
const response=row=>({rows:[{id:'r_display',client:'codex',provider:'Test',model:'model',endpoint:'responses',startedAt,...row}],summary:{requests:1},chart:[],counts:{requests:1,providers:1,models:1},page:1,pageCount:1,totalRows:1,options:{providers:[],models:[],statuses:[200,404]}});

for(const [name,create] of [['global logs',createGlobalLogsView],['usage',createUsageView]]){
 test(`${name} uses outcome-aware HTTP badges, including failed HTTP 200 streams`,async()=>{
  for(const [status,outcome,label] of [[200,'success',''],[201,'success',''],[200,'interrupted','响应中断'],[200,'stream_error','流内错误'],[404,'http_error','上游错误'],[0,'network_error','连接失败'],[200,'cancelled','客户端取消']]){
   const view=create({api:async()=>response({status,outcome}),esc,icon:()=>'',toast:()=>{},storage:null});
   await view.refresh();
   const html=view.render(),colour=outcome==='success'?'success':'error';
   assert.match(html,new RegExp(`<span class="http-status ${colour}"[^>]*>${status||'—'}<\\/span>`));
   if(label)assert.match(html,new RegExp(`<small class="request-outcome">${label}<\\/small>`));
   else assert.doesNotMatch(html,/class="request-outcome"/);
   assert.ok(html.includes(renderRequestTime(startedAt,esc)));
  }
 });
}

test('upstream HTTP status stays visible in global logs while usage reports the client-facing status',async()=>{
 const options={api:async()=>response({status:502,upstreamStatus:520,outcome:'http_error'}),esc,icon:()=>'',toast:()=>{},storage:null};
 const logs=createGlobalLogsView(options),usage=createUsageView(options);
 await Promise.all([logs.refresh(),usage.refresh()]);
 assert.match(logs.render(),/class="http-status error"[^>]*>520<\/span>/);
 assert.match(usage.render(),/class="http-status error"[^>]*>502<\/span>/);
});

test('global log metrics show first token, total time and reported output TPS in order',async()=>{
 const samples=[
  [{streaming:1,firstTokenMs:1300,durationMs:34470,tokensPerSecond:42.6},'首字 1.30s 总耗时 34.47s 输出TPS 42.6 tok/s'],
  [{streaming:1,firstTokenMs:0,durationMs:248,tokensPerSecond:8},'首字 0.00s 总耗时 0.25s 输出TPS 8.0 tok/s'],
  [{streaming:0,firstTokenMs:null,durationMs:500,tokensPerSecond:null},'首字 — 总耗时 0.50s 输出TPS —'],
  [{},'首字 — 总耗时 — 输出TPS —'],
 ];
 for(const [metrics,expected] of samples){
  const view=createGlobalLogsView({api:async()=>response({totalTokens:2000,inputTokens:600,outputTokens:1400,...metrics}),esc,icon:()=>'',toast:()=>{}});
  await view.refresh();
  const cell=view.render().match(/<td class="log-tokens">([\s\S]*?)<\/td>/)[1];
  assert.equal(cell.replace(/<[^>]+>/g,' ').trim().replace(/\s+/g,' '),expected);
  assert.match(cell,/title="[^"]*输入 600 \/ 输出 1,400/);
 }
});

test('timestamps use a consistent local format and invalid history has a neutral fallback',()=>{
 assert.equal(requestTime(startedAt).fullLabel,'2026-11-17 09:08:07');
 assert.match(renderRequestTime(startedAt,esc),/>2026-11-17 09:08:07<\/time>/);
 for(const value of [null,undefined,'','invalid']){
  const html=renderRequestTime(value,esc);
  assert.match(html,/>—<\/time>/);
  assert.doesNotMatch(html,/datetime=|Invalid Date|NaN/);
 }
});
