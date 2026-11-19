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
 ['max','xhigh',null,'max ＞ xhigh','网关转发：xhigh'],
 ['max','max','xhigh','max ＞ xhigh','上游回报：xhigh'],
 [null,'max','high','max ＞ high','网关转发：max'],
 ['max','xhigh','high','max ＞ xhigh ＞ high','上游回报：high'],
 ['max',null,'high','max ＞ high','网关转发：无记录'],
 ['high','max','ultra','ultra','上游回报：ultra'],
 ['max','high','max','max','上游回报：max'],
 ['max','low','high','max ＞ high','网关转发：low'],
 ['max','budget:2048','high','high','网关转发：预算 2048 Tokens'],
 ['max','budget:2048',null,'—','网关转发：预算 2048 Tokens'],
 ['auto','minimal','<untrusted>','minimal','网关转发：minimal'],
 [null,null,null,'—','上游回报：未上报'],
 ['auto','unknown','<untrusted>','—','客户端请求：无记录'],
];

test('each model name is followed by one evidence-based effort line, with sources on hover',async()=>{
 const rows=samples.map(([requestedReasoningEffort,reasoningEffort,reportedReasoningEffort],i)=>({id:String(i),model:'example',provider:'fixture',client:'codex',outcome:'success',status:200,requestedReasoningEffort,reasoningEffort,reportedReasoningEffort}));
 const view=createGlobalLogsView({api:async()=>({rows,page:1,pageCount:1}),esc:String,icon:()=>'',toast:()=>{}});
 await view.refresh();const html=view.render(),cells=[...html.matchAll(/<td class="log-model-cell">([\s\S]*?)<\/td>/g)];
 assert.equal(cells.length,samples.length);
 samples.forEach(([,,,expected,source],i)=>{
  const line=cells[i][1].match(/>example<\/span>\s*<small\b([^>]*)>([^<]*)<\/small>\s*$/);
  assert.ok(line,`row ${i}: missing effort line below the model name`);
  assert.equal(line[2],expected,`row ${i}`);
  assert.equal(/\beffort-drop\b/.test(line[1]),expected.includes('＞'));
  assert.ok(line[1].match(/\btitle="([^"]+)"/)?.[1].includes(source),`row ${i}: missing ${source}`);
 });
 assert.doesNotMatch(html,/<untrusted>/);
 assert.doesNotMatch(html.replace(/<td class="log-model-cell">[\s\S]*?<\/td>/g,''),/log-effort|effort-drop/);
});
