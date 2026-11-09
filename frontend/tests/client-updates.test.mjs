import assert from 'node:assert/strict';
import test from 'node:test';
import {createClientApplicationsView,clientManagementBusy} from '../src/renderer/client-applications-view.ts';
import {createClientUpdateController} from '../src/renderer/client-update-controller.ts';
import {clientUpdating} from '../src/core/client-update-state.ts';
import {clientUpdateView} from '../src/renderer/client-update-view.ts';

function snapshot(status='updating'){
 return {clientsDetected:{codex:{installed:true,version:'1.0.0',path:'fixture/codex.cmd'}},clientInstallations:{codex:{canUninstall:true}},clientOperations:{codex:{status}},clientUpdates:{codex:{status:'available',latestVersion:'1.1.0',canUpdate:true}},clientUpdateBatch:{},paths:{codex:'fixture/config'},syncStatus:{}};
}
const esc=value=>String(value??'');
const view=state=>createClientApplicationsView({getState:()=>state,esc,icon:()=>'',routing:{render:()=>'<button>保存配置</button>'},syncBadge:()=>''});
const action=(html,name)=>html.match(new RegExp('<button[^>]*data-action="'+name+'"[^>]*data-client="codex"[^>]*>'))?.[0]??assert.fail('missing '+name);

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
