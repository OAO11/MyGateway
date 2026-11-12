import {query, queryAll} from "../../dom.ts";
import {clientApplicationGroups,CLIENT_REGISTRY} from '../../core/client-registry.ts';
import {clientIcon} from './client-icons.ts';
import {clientUpdateView,clientUpdateAllView,clientUpdateProgress,clientCheckProgress} from './client-update-view.ts';
import {clientUpdating,clientChecking,clientManagementBusy} from '../../core/client-update-state.ts';
export {clientManagementBusy} from '../../core/client-update-state.ts';
export function createClientApplicationsView({getState,esc,icon,routing,syncBadge}){
 const open=new Set();
 function capture(){for(const el of queryAll('[data-client-config]')){if(el.open)open.add(el.dataset.clientConfig);else open.delete(el.dataset.clientConfig);}}
 function render(){
  const state=getState(),busy=clientManagementBusy(state),{installed,missing}=clientApplicationGroups(state);
  function row(client){
   const locked=clientUpdating(state,client),checking=clientChecking(state,client),entry=CLIENT_REGISTRY[client],info=state.clientsDetected?.[client],cap=state.clientInstallations?.[client]||{},operation=state.clientOperations?.[client],error=operation?.error,detected=!!info,configurable=entry.routing&&!!info?.installed;
   const actions=info?.installed?`<button type="button" class="button danger secondary small" data-action="uninstall-client" data-client="${client}" ${busy||!cap.canUninstall?'disabled':''} title="${esc(cap.canUninstall?'卸载此 npm 客户端':cap.reason||'未确认当前 npm 安装，无法在此卸载')}">${icon('trash')}卸载</button>`:`<button type="button" class="button primary small" data-action="install-client" data-client="${client}" ${busy||!detected?'disabled':''}>${icon('download')}安装</button>`;
   const status=locked?'更新中…':checking?'检查中…':operation?.status==='installing'?'正在安装…':operation?.status==='uninstalling'?'正在卸载…':operation?.status==='planning'?'正在核对安装…':info?.installed?'已安装':detected?'未安装':'检测中…';
   const location=info?.installed?`<span class="client-install-path"><span>安装路径</span><code title="${esc(info.path)}">${esc(info.path)}</code></span>${cap.packageDirectory?`<span class="client-install-path package-path"><span>npm 包目录</span><code title="${esc(cap.packageDirectory)}">${esc(cap.packageDirectory)}</code></span>`:''}`:`<small class="client-install-channel">通过 npm 安装</small>`;
   const identity=`${clientIcon(client)}<span class="client-app-identity"><strong>${esc(entry.label)}${clientUpdateProgress(client,state,esc)}</strong>${location}</span>`;
   const summary=configurable?`<button type="button" class="client-app-summary" data-action="toggle-client-config" data-client="${client}" aria-label="${esc(entry.label)} 供应商与模型配置" aria-expanded="${open.has(client)}" aria-controls="client-config-${client}" ${locked?'disabled':''}>${identity}</button>`:identity;
   return `<article class="client-app" data-client-app="${client}"><div class="client-app-row">${summary}<div class="client-app-version" aria-busy="${checking}">${checking?clientCheckProgress(client,state,esc):`<code>${esc(info?.installed?info.version:'—')}</code>`}<span class="client-installed-label ${info?.installed?'installed':''}">${esc(status)}</span></div><div class="client-app-actions">${configurable?`<button type="button" class="button secondary small client-config-toggle" data-action="toggle-client-config" data-client="${client}" aria-expanded="${open.has(client)}" aria-controls="client-config-${client}" ${locked?'disabled':''}>配置</button>`:''}${actions}</div></div>${entry.packageName&&(info?.error||state.clientUpdates?.[client]&&!['current','updated','missing'].includes(state.clientUpdates[client].status))?clientUpdateView(client,state,esc):''}${error?`<div class="client-operation-error" role="status"><span title="${esc(error)}">${esc(error.split('\n')[0])}</span><button type="button" class="text-button" data-action="client-error-details" data-client="${client}">查看失败详情</button></div>`:''}${operation?.status==='uninstalled'&&operation.remainingPath?`<p class="client-install-note">已卸载所选位置，仍检测到另一处安装：${esc(operation.remainingPath)}</p>`:''}${configurable?`<details id="client-config-${client}" class="client-config" data-client="${client}" data-client-config="${client}" ${locked?'inert aria-disabled="true"':''} ${open.has(client)?'open':''}><summary><span>供应商与模型配置</span>${syncBadge(client)}<span class="client-config-chevron">⌄</span></summary><div class="client-config-content">${state.syncStatus?.[client]?.lastError?`<div class="error-banner">${esc(state.syncStatus[client].lastError)}</div>`:''}<fieldset class="client-config-fields" ${locked?'disabled':''}>${routing.render(client)}</fieldset><div class="config-path">配置文件：${esc(state.paths?.[client])}</div></div></details>`:''}</article>`;
  }
  function group(ids,label,key){return `<section class="client-app-group" data-client-group="${key}"><div class="client-group-heading"><h3>${label}<span>${ids.length}</span></h3><span>版本 / 状态</span></div><div class="client-app-list">${ids.length?ids.map(row).join(''):`<div class="client-group-empty">${key==='installed'?'尚未检测到已安装的客户端':'目录中的客户端均已安装'}</div>`}</div></section>`;}
  return clientUpdateAllView(state,esc,icon('info'))+group(installed,'已安装','installed')+group(missing,'未安装','missing');
 }
 function toggle(client){if(clientUpdating(getState(),client))return;const element=query('[data-client-config="'+client+'"]') as HTMLDetailsElement;if(!element)return;element.open=!element.open;for(const button of queryAll('[data-action="toggle-client-config"][data-client="'+client+'"]'))button.setAttribute('aria-expanded',String(element.open));if(element.open)open.add(client);else open.delete(client);}
 function close(client){
  open.delete(client);
  const element=query('[data-client-config="'+client+'"]') as HTMLDetailsElement;
  if(element)element.open=false;
  for(const button of queryAll('[data-action="toggle-client-config"][data-client="'+client+'"]'))button.setAttribute('aria-expanded','false');
 }
 function leave(){
  for(const el of queryAll('[data-client-config]'))close(el.dataset.clientConfig);
  open.clear();
 }
 return{render,capture,toggle,close,leave};
}
