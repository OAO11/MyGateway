import assert from 'node:assert/strict';
import test from 'node:test';
import {createClientApplicationsView,clientManagementBusy} from '../src/features/clients/client-applications-view.ts';
import {createClientUpdateController} from '../src/features/clients/client-update-controller.ts';
import {clientUpdating} from '../src/core/client-update-state.ts';
import {clientUpdateView} from '../src/features/clients/client-update-view.ts';

function snapshot(status='updating'){
 return {clientsDetected:{codex:{installed:true,version:'1.0.0',path:'fixture/codex.cmd'}},clientInstallations:{codex:{canUninstall:true}},clientOperations:{codex:{status}},clientUpdates:{codex:{status:'available',latestVersion:'1.1.0',canUpdate:true}},clientUpdateBatch:{},paths:{codex:'fixture/config'},syncStatus:{}};
}
const esc=value=>String(value??'');
const view=state=>createClientApplicationsView({getState:()=>state,esc,icon:()=>'',routing:{render:()=>'<button>保存配置</button>'},syncBadge:()=>''});
const action=(html,name)=>html.match(new RegExp('<button[^>]*data-action="'+name+'"[^>]*data-client="codex"[^>]*>'))?.[0]??assert.fail('missing '+name);

test('the clients page lists detected installed clients only',()=>{
 const state=snapshot();
 state.clientsDetected.claude={installed:true,version:'2.0.0',path:'fixture/claude.cmd'};
 state.clientsDetected.opencode={installed:false,version:'未检测到'};
 state.clientsDetected.gemini={installed:true,version:'1.0.0',path:'fixture/gemini.cmd'};
 const html=view(state).render();
 assert.match(html,/data-client-app="codex"/);
 assert.match(html,/data-client-app="claude"/);
 assert.match(html,/data-client-app="gemini"/);
 assert.doesNotMatch(html,/data-client-app="opencode"|data-client-group="missing"|未安装/);
});

test('the clients page shows an empty installed state when no clients are detected',()=>{
 const state=snapshot();state.clientsDetected={};
 const html=view(state).render();
 assert.match(html,/尚未检测到已安装的客户端/);
 assert.doesNotMatch(html,/data-client-app="/);
 assert.doesNotMatch(html,/data-client-group="missing"|未安装/);
});

test('the backend updating state locks every configuration entry and shows inline progress',()=>{
 const state=snapshot(),html=view(state).render();
 assert.equal(clientManagementBusy(state),true);
 assert.match(action(html,'toggle-client-config'),/disabled/);
 assert.match(action(html,'uninstall-client'),/disabled/);
 assert.match(html,/data-client-update-progress="codex"/);
 assert.match(html,/<fieldset[^>]*disabled/);
 assert.match(html,/<details[^>]*inert/);
 assert.equal(clientUpdateView('codex',state,esc),'');
});

test('completed and failed updates restore configuration and uninstall actions',()=>{
 for(const status of ['updated','error']){
  const state=snapshot(status);
  state.clientUpdates.codex.status=status==='updated'?'updated':'error';
  state.clientOperations.codex.operation='updating';
  if(status==='error')state.clientOperations.codex.error='Update failed';
  const html=view(state).render();
  assert.doesNotMatch(action(html,'toggle-client-config'),/disabled/);
  assert.doesNotMatch(action(html,'uninstall-client'),/disabled/);
  assert.doesNotMatch(html,/data-client-update-progress="codex"/);
 }
});

test('queued batch clients remain locked until their own update completes',()=>{
 const state=snapshot('updated');
 state.clientUpdateBatch={running:true,targets:['codex','claude'],results:[]};
 assert.match(action(view(state).render(),'toggle-client-config'),/disabled/);
 state.clientUpdateBatch.results=[{client:'codex',updated:true}];
 assert.doesNotMatch(action(view(state).render(),'toggle-client-config'),/disabled/);
});

const deferred=()=>{let resolve,reject;const promise=new Promise((ok,fail)=>{resolve=ok;reject=fail;});return {promise,resolve,reject};};

test('a click locks controls immediately and rejects duplicate updates before backend events',async()=>{
 const state=snapshot('idle'),request=deferred();let calls=0,painted=false;
 const controller=createClientUpdateController({getState:()=>state,invoke:async(method,client)=>{assert.equal(method,'updateClient');assert.equal(client,'codex');calls++;return request.promise;},refresh:async()=>{state.clientOperations.codex={status:'updated'};state.clientUpdates.codex.status='updated';},onChange:()=>{painted=true;}});
 const running=controller.run('codex');
 assert.equal(painted,true);
 const html=view(controller.snapshot()).render();
 assert.match(action(html,'toggle-client-config'),/disabled/);
 assert.match(action(html,'uninstall-client'),/disabled/);
 assert.match(html,/data-client-update-progress="codex"/);
 await controller.run('codex');assert.equal(calls,1);
 request.resolve({version:'1.1.0'});await running;
 assert.equal(clientUpdating(controller.snapshot(),'codex'),false);
 assert.doesNotMatch(action(view(controller.snapshot()).render(),'uninstall-client'),/disabled/);
});

test('a rejected update restores controls and leaves the error in the card',async()=>{
 const state=snapshot('idle');
 const controller=createClientUpdateController({getState:()=>state,invoke:async()=>{throw Error('Cannot reach npm');},refresh:async()=>{},onChange:()=>{}});
 await controller.run('codex');
 const html=view(controller.snapshot()).render();
 assert.doesNotMatch(action(html,'toggle-client-config'),/disabled/);
 assert.doesNotMatch(action(html,'uninstall-client'),/disabled/);
 assert.match(html,/Cannot reach npm/);
 assert.match(html,/重试更新/);
});

test('batch updates lock targets immediately and unlock completed clients from live results',async()=>{
 const state=snapshot('idle'),request=deferred();
 const controller=createClientUpdateController({getState:()=>state,invoke:async method=>{assert.equal(method,'updateAllClients');return request.promise;},refresh:async()=>{state.clientUpdateBatch.running=false;},onChange:()=>{}});
 const running=controller.run();
 assert.equal(clientUpdating(controller.snapshot(),'codex'),true);
 state.clientUpdateBatch={running:true,targets:['codex'],results:[{client:'codex',updated:true}]};
 state.clientOperations.codex={status:'updated'};
 state.clientUpdates.codex.status='updated';
 assert.equal(clientUpdating(controller.snapshot(),'codex'),false);
 request.resolve({updated:1,failed:0});await running;
 assert.equal(clientManagementBusy(controller.snapshot()),false);
});


const checkButton=html=>html.match(/<button[^>]*data-action="check-updates"[^>]*>/)?.[0]??assert.fail('missing check button');

test('the client list has one shared check action, including update and error rows',()=>{
 const state=snapshot('idle');
 state.clientsDetected.claude={installed:true,version:'1.0.0'};
 state.clientUpdates.claude={status:'check-error',error:'Registry unavailable'};
 const html=view(state).render();
 assert.equal((html.match(/data-action="check-updates"/g)||[]).length,1);
 assert.doesNotMatch(clientUpdateView('codex',state,esc),/data-action="check-updates"/);
 assert.match(html,/Registry unavailable/);
});

test('checking animates immediately during local discovery and rejects duplicate actions',async()=>{
 const state=snapshot('idle'),request=deferred(),notices=[];let calls=0,paints=0;
 const controller=createClientUpdateController({getState:()=>state,invoke:async method=>{assert.equal(method,'refreshClients');calls++;return request.promise;},refresh:async()=>{state.clientUpdates.codex={status:'current'};},onChange:()=>paints++,onNotice:(message,error)=>notices.push({message,error})});
 const running=controller.check();
 assert.ok(paints>0);
 const checking=controller.snapshot(),html=view(checking).render();
 assert.equal(clientManagementBusy(checking),true);
 assert.match(checkButton(html),/disabled/);
 assert.match(checkButton(html),/aria-busy="true"/);
 assert.match(html,/class="client-check-spinner"/);
 assert.match(html,/<div class="client-app-version"[^>]*>[^]*?data-client-check-progress="codex"/);
 assert.match(html,/检查中…/);
 assert.doesNotMatch(html,/data-client-update-progress="codex"/);
 assert.doesNotMatch(html,/data-client-check-progress="opencode"/);
 assert.match(action(html,'uninstall-client'),/disabled/);
 await controller.check();await controller.run('codex');assert.equal(calls,1);
 // Fresh snapshots arriving during the slow local scan must not clear progress.
 state.clientUpdates.codex={status:'available',latestVersion:'1.1.0',canUpdate:true};
 assert.match(view(controller.snapshot()).render(),/data-client-check-progress="codex"/);
 request.resolve({checked:1,failed:0,newClients:[]});await running;
 const finished=view(controller.snapshot()).render();
 assert.doesNotMatch(checkButton(finished),/disabled/);
 assert.doesNotMatch(finished,/data-client-check-progress/);
 assert.match(finished,/<code>1.0.0<\/code>/);
 assert.match(finished,/已检查 1 个已安装客户端版本/);
 assert.match(finished,/上次检查/);
 assert.equal(notices.length,1);
 assert.match(notices[0].message,/已检查 1 个已安装客户端版本/);
 assert.equal(notices[0].error,false);
});

test('check failures stop progress and report the problem, then allow retry',async()=>{
 const state=snapshot('idle'),notices=[];let attempts=0;
 const controller=createClientUpdateController({getState:()=>state,invoke:async()=>{if(attempts++===0)throw Error('Network unavailable');return {checked:0,failed:0,newClients:[]};},refresh:async()=>{},onChange:()=>{},onNotice:(message,error)=>notices.push({message,error})});
 await controller.check();
 const failed=view(controller.snapshot()).render();
 assert.doesNotMatch(checkButton(failed),/disabled/);
 assert.doesNotMatch(failed,/data-client-check-progress/);
 assert.match(failed,/Network unavailable/);
 assert.equal(notices[0].error,true);
 await controller.check();
 assert.equal(attempts,2);
 assert.equal(notices[1].error,false);
 assert.match(notices[1].message,/未检测到已安装的客户端/);
});

test('partial failures and newly discovered clients appear in the shared completion notice',async()=>{
 const state=snapshot('idle'),notices=[];
 const controller=createClientUpdateController({getState:()=>state,invoke:async()=>({checked:3,failed:1,newClients:['claude']}),refresh:async()=>{},onChange:()=>{},onNotice:(message,error)=>notices.push({message,error})});
 await controller.check();
 assert.match(notices[0].message,/Claude Code/);
 assert.match(notices[0].message,/已检查 3 个已安装客户端版本/);
 assert.match(notices[0].message,/1 个版本检查失败/);
 assert.equal(notices[0].error,true);
 assert.doesNotMatch(checkButton(view(controller.snapshot()).render()),/disabled/);
});

test('background checks use the same version spinners and disabled check action',()=>{
 const state=snapshot('idle');state.clientUpdates.codex={status:'checking'};
 const html=view(state).render();
 assert.match(checkButton(html),/disabled/);
 assert.match(html,/data-client-check-progress="codex"/);
 assert.match(html,/检查中…/);
 state.clientUpdates.codex={status:'check-error',error:'Timeout'};
 assert.doesNotMatch(view(state).render(),/data-client-check-progress/);
});

test('a snapshot refresh failure clears the checking lock and never reports success',async()=>{
 const state=snapshot('idle'),notices=[];
 const controller=createClientUpdateController({getState:()=>state,invoke:async()=>({checked:1,failed:0}),refresh:async()=>{throw Error('Snapshot unavailable');},onChange:()=>{},onNotice:(message,error)=>notices.push({message,error})});
 await controller.check();
 assert.equal(clientManagementBusy(controller.snapshot()),false);
 assert.equal(notices.length,1);assert.equal(notices[0].error,true);
 assert.match(notices[0].message,/Snapshot unavailable/);
});


test('updating Codex keeps Claude configuration controls available',()=>{
 const state=snapshot();
 state.clientsDetected.claude={installed:true,version:'1.0.0'};
 const html=view(state).render();
 const claude=html.match(/<article[^>]*data-client-app="claude"[\s\S]*?<\/article>/)?.[0];
 assert.ok(claude);
 assert.doesNotMatch(claude.match(/<button[^>]*data-action="toggle-client-config"[^>]*>/)?.[0]||assert.fail('missing Claude configuration'),/disabled/);
 assert.doesNotMatch(claude,/<fieldset[^>]*disabled|<details[^>]*inert/);
 assert.match(claude,/保存配置/);
 assert.match(action(html,'toggle-client-config'),/disabled/);
});
