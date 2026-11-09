import assert from 'node:assert/strict';
import test from 'node:test';
import {createSettingsView} from '../src/renderer/settings-view.ts';

function settings(status='checking',hasToken=false){
 const state={runtime:{port:17890,dataDir:'test-data'},appUpdates:{hasToken},appUpdate:{status,supported:true},backups:[]};
 const view=createSettingsView({getState:()=>state,esc:value=>String(value??''),heading:()=>'',names:{},visibleClientIds:()=>[]});
 return {state,view};
}
const button=(html,action)=>html.match(new RegExp('<button[^>]*data-action="'+action+'"[^>]*>'))?.[0]??assert.fail('Missing '+action);

test('credentials remain editable while checking, including after a failed check',()=>{
 const {state,view}=settings();
 view.setGithubToken('draft-token');
 for(const status of ['checking','error']){
  state.appUpdate.status=status;
  assert.doesNotMatch(button(view.render(),'save-app-update-settings'),/disabled/);
  assert.equal(view.updateToken(),'draft-token');
 }
 assert.match(view.render(),/尚未保存更新凭据/);
});

test('saving prevents duplicate actions and retains the draft until success',()=>{
 const {view,state}=settings('checking',true);
 view.setGithubToken('draft-token');
 view.setUpdateTokenSaving(true);
 assert.match(button(view.render(),'save-app-update-settings'),/disabled/);
 assert.match(button(view.render(),'clear-app-update-token'),/disabled/);
 assert.match(view.render(),/保存中…/);
 // A failed save only ends the saving state; the user's input is retained.
 view.setUpdateTokenSaving(false);
 assert.equal(view.updateToken(),'draft-token');
 view.updateTokenSaved();
 state.appUpdates.hasToken=true;
 assert.equal(view.updateToken(),'');
 assert.match(view.render(),/更新凭据已加密保存/);
 assert.doesNotMatch(button(view.render(),'clear-app-update-token'),/disabled/);
});

test('credential controls are unavailable throughout download and installation',()=>{
 const {view,state}=settings('downloading',true);
 for(const status of ['downloading','verifying','installing']){
  state.appUpdate.status=status;
  const html=view.render();
  assert.match(button(html,'save-app-update-settings'),/disabled/);
  assert.match(button(html,'clear-app-update-token'),/disabled/);
  assert.match(html,/<input[^>]*id="github-update-token"[^>]*disabled/);
 }
});

test('a release check displays progress instead of the previous error',()=>{
 const {view,state}=settings();
 state.appUpdate.error='previous failed check';
 assert.match(view.render(),/正在检查 GitHub 新版本/);
 assert.doesNotMatch(view.render(),/previous failed check/);
});


test('download progress reports percentage and transferred size',()=>{
 const {state,view}=settings('downloading',true);
 Object.assign(state.appUpdate,{downloaded:5*1024*1024,total:20*1024*1024,progress:25});
 const html=view.render();
 assert.match(html,/<progress[^>]*value="25"[^>]*max="100"/);
 assert.match(html,/25%/);
 assert.match(html,/5.0 MB \/ 20.0 MB/);
 assert.match(button(html,'check-app-update'),/disabled/);
});

test('verification and installation explain the active phase',()=>{
 const {state,view}=settings('verifying',true);
 assert.match(view.render(),/正在校验安装包/);
 state.appUpdate.status='installing';
 assert.match(view.render(),/正在安装更新/);
 assert.match(view.render(),/自动重新打开/);
 assert.doesNotMatch(view.render(),/data-action="install-app-update"/);
});
