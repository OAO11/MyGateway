import assert from 'node:assert/strict';
import test from 'node:test';
import {createGlobalLogsView} from '../src/features/logs/global-logs-view.ts';

test('only downward, observed edges appear in the model cell',async()=>{
 const samples=[
  ['max','xhigh','high',['网关转发降档：max → xhigh','上游回报较低：xhigh → high']],
  ['max','max','xhigh',['上游回报较低：max → xhigh']],
  ['max','high',null,['网关转发降档：max → high']],
  [null,'max','high',['上游回报较低：max → high']],
  ['high','max','ultra',[]],['MAX','max','max',[]],['max','max',null,[]],
  ['max',null,'high',[]],[null,'high',null,[]],['auto','high','unknown',[]],
  ['max','budget:2048','high',[]],['unexpected','high','<untrusted>',[]],
 ];
 const rows=samples.map(([requestedReasoningEffort,reasoningEffort,reportedReasoningEffort],i)=>({id:String(i),model:'example',provider:'fixture',client:'codex',outcome:'success',status:200,requestedReasoningEffort,reasoningEffort,reportedReasoningEffort}));
 const view=createGlobalLogsView({api:async()=>({rows,page:1,pageCount:1}),esc:String,icon:()=>'',toast:()=>{}});
 await view.refresh();const html=view.render(),cells=[...html.matchAll(/<td class="log-model-cell">([\s\S]*?)<\/td>/g)];
 assert.equal(cells.length,samples.length);
 samples.forEach((sample,i)=>assert.deepEqual([...cells[i][1].matchAll(/<small[^>]*>([^<]+)<\/small>/g)].map(m=>m[1]),sample[3]));
 assert.doesNotMatch(html.replace(/<td class="log-model-cell">[\s\S]*?<\/td>/g,''),/网关转发降档|上游回报较低/);
});
