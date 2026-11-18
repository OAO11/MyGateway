import assert from 'node:assert/strict';
import test from 'node:test';
import {createSettingsView} from '../src/features/settings/settings-view.ts';
import {appSidebarVersion} from '../src/features/settings/app-update-view.ts';
import {installedClientIds} from '../src/core/client-registry.ts';

function settings(status='checking',hasToken=false,installed=[]){
 const state={runtime:{port:17890,dataDir:'test-data'},appUpdates:{hasToken},appUpdate:{status,supported:true},backups:[],clientsDetected:Object.fromEntries(installed.map(client=>[client,{installed:true}]))};
 const view=createSettingsView({getState:()=>state,esc:value=>String(value??''),heading:()=>'',names:{codex:'Codex',claude:'Claude Code'},installedClientIds});
 return {state,view};
}
const button=(html,action)=>html.match(new RegExp('<button[^>]*data-action="'+action+'"[^>]*>'))?.[0]??assert.fail('Missing '+action);

test('sidebar version follows the latest GitHub release and distinguishes the installed version',()=>{
 assert.deepEqual(appSidebarVersion({currentVersion:'0.4.56',latestVersion:'v0.4.57',status:'available'}),{
  text:'v0.4.57',title:'GitHub 最新版本 v0.4.57；当前运行版本 v0.4.56'
 });
 assert.deepEqual(appSidebarVersion({currentVersion:'0.4.57',latestVersion:'0.4.57',status:'current'}),{
  text:'v0.4.57',title:'当前运行版本与 GitHub 最新稳定版一致（v0.4.57）'
 });
});

test('sidebar version falls back to the local build if GitHub version is unavailable or malformed',()=>{
 assert.deepEqual(appSidebarVersion({currentVersion:'0.4.56',latestVersion:'',status:'checking'}),{
  text:'v0.4.56',title:'正在检查 GitHub 最新版本；当前运行版本 v0.4.56'
 });
 assert.deepEqual(appSidebarVersion({currentVersion:'0.4.56',latestVersion:'latest',status:'error'}),{
  text:'v0.4.56',title:'GitHub 最新版本暂不可用；当前运行版本 v0.4.56'
 });
 assert.deepEqual(appSidebarVersion({currentVersion:'0.4.56',latestVersion:'01.2.3',status:'error'}),{
  text:'v0.4.56',title:'GitHub 最新版本暂不可用；当前运行版本 v0.4.56'
 });
});

test('configuration backups only list installed routing clients',()=>{
 const {state,view}=settings('idle',false,['codex']);
 state.backups=[{client:'codex'},{client:'claude'}];
 const html=view.render();
 assert.match(html,/<h3>Codex<\/h3>/);
 assert.doesNotMatch(html,/<h3>Claude Code<\/h3>/);
 assert.match(html,/data-client="codex"/);
 assert.doesNotMatch(html,/data-client="claude"/);
});

test('configuration backups show an empty state when no supported client is installed',()=>{
 const {view}=settings();
 assert.match(view.render(),/未检测到已安装且支持配置管理的客户端/);
});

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
 assert.match(view.render(),/正在校验更新包/);
 state.appUpdate.status='installing';
 assert.match(view.render(),/正在安装更新/);
 assert.match(view.render(),/自动重新打开/);
 assert.doesNotMatch(view.render(),/data-action="install-app-update"/);
});

test('retrying downloads keep the progress and controls locked',()=>{
 const {state,view}=settings('downloading',true);
 Object.assign(state.appUpdate,{downloaded:15*1024*1024,total:20*1024*1024,progress:75,retrying:true,attempt:2,maxAttempts:3,available:true});
 const html=view.render();
 assert.match(html,/正在重新连接（第 2\/3 次尝试）/);
 assert.match(html,/<progress[^>]*value="75"/);
 assert.match(html,/15.0 MB \/ 20.0 MB/);
 assert.match(button(html,'check-app-update'),/disabled/);
 assert.match(button(html,'save-app-update-settings'),/disabled/);
 assert.doesNotMatch(html,/data-action="install-app-update"/);
 state.appUpdate.retrying=false;
 assert.doesNotMatch(view.render(),/正在重新连接/);
});

test('failed downloads offer a direct retry without another release check',()=>{
 const {state,view}=settings('error',true);
 Object.assign(state.appUpdate,{available:true,error:'下载失败，已尝试 3 次'});
 const html=view.render();
 assert.match(html,/下载失败，已尝试 3 次/);
 assert.match(html,/重试更新/);
 assert.doesNotMatch(button(html,'install-app-update'),/disabled/);
 assert.doesNotMatch(button(html,'check-app-update'),/disabled/);
 assert.doesNotMatch(button(html,'save-app-update-settings'),/disabled/);
 state.appUpdate.available=false;
 assert.doesNotMatch(view.render(),/data-action="install-app-update"/);
});


test('program updates and runtime upgrades show the selected package type',()=>{
 const {state,view}=settings('downloading',true);
 state.appUpdate.packageKind='program';
 assert.match(view.render(),/正在下载程序更新包/);
 assert.doesNotMatch(view.render(),/正在下载安装包/);
 state.appUpdate.packageKind='setup';
 assert.match(view.render(),/正在下载安装包（含运行库）/);
});


test('background updates are announced outside settings without opening a modal',async()=>{
const {renderAppUpdateNotice}=await import('../src/features/settings/app-update-view.ts');
 const {backgroundViewKey}=await import('../src/renderer/refresh-controller.ts');
 const before={runtime:{},appUpdate:{supported:true,status:'current',available:false,showNotice:false}};
 const after={...before,appUpdate:{supported:true,status:'available',available:true,showNotice:true,latestVersion:'0.4.27'}};
 for(const page of ['overview','clients','sessions','providers'])assert.equal(backgroundViewKey(before,page),backgroundViewKey(after,page),'update detection must not rebuild '+page);
 const render=update=>renderAppUpdateNotice(update,String,()=> '');
 assert.equal(render(before.appUpdate),'');assert.match(render(after.appUpdate),/发现新版本 v0.4.27/);assert.match(render(after.appUpdate),/立即更新/);assert.doesNotMatch(render(after.appUpdate),/<dialog/);
 assert.equal(render({...after.appUpdate,showNotice:false}),'');
 assert.match(settings('current',true).view.render(),/每 5 分钟自动检查/);
});
