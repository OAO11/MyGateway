import type {ClientStatus} from "../contracts.ts";
import {clientNames} from './client-icons.ts';
import {clientUpdating,clientOperationsBusy as updating} from '../core/client-update-state.ts';
export function clientUpdateProgress(client,state,esc){
 return clientUpdating(state,client)?`<span class="client-update-progress" data-client-update-progress="${client}" role="progressbar" aria-label="${esc(clientNames[client]||client)} 正在更新" title="正在更新，请稍候"><span aria-hidden="true"></span></span>`:'';
}
const checkingUpdates=state=>Object.values<ClientStatus>(state.clientUpdates||{}).some(s=>s.status==='checking');
export function clientUpdateView(client,state,esc){
 const s=state.clientUpdates?.[client],info=state.clientsDetected?.[client],installed=info?.installed;
 if(!installed||clientUpdating(state,client))return '';
 const checking=s?.status==='checking',busy=s?.status==='updating',available=!info.error&&['available','error'].includes(s?.status)&&s?.latestVersion;
 const error=s?.error||info.error||'',failed=!!error,status=busy?'正在更新…':checking?'正在检查新版本…':s?.status==='error'?'更新失败，可手动重试':info.error?'客户端无法运行':available?`发现新版本 ${s.latestVersion}`:s?.status==='updated'?`已更新至 ${s.currentVersion}，请重启 CLI`:s?.status==='current'?(s.latestVersion?.includes('-')?'当前已是最新发布版（预发布）':'当前已是最新稳定版'):s?.status==='check-error'?'版本检查失败，可重试':'自动检查新版本，安装由你决定';
 return `<div class="client-update ${failed?'failed':available?'available':''}" data-client-update="${client}" role="status"><div class="client-update-message"><span>${esc(status)}</span>${error?`<small class="client-update-error" title="${esc(error)}">${esc(error.split('\n')[0])}</small><button type="button" class="text-button client-update-details" data-action="client-error-details" data-client="${client}">查看失败详情</button>`:''}${available&&!s.canUpdate?`<small>${esc(s.reason)}</small>`:''}</div><div class="client-update-actions">${available&&s.canUpdate?`<button type="button" class="button primary small" data-action="update-client" data-client="${client}" ${updating(state)||checkingUpdates(state)?'disabled':''}>${s.status==='error'?'重试更新':'更新'}</button>`:''}<button type="button" class="text-button" data-action="check-updates" ${updating(state)||Object.values<ClientStatus>(state.clientUpdates||{}).some(s=>s.status==='checking')?'disabled':''}>${checking?'检查中…':'检查更新'}</button></div></div>`;
}

export function clientUpdateAllView(state,esc,emblem=''){
 const entries=Object.entries<ClientStatus>(state.clientUpdates||{}).filter(([client,s])=>state.clientsDetected?.[client]?.installed&&['available','error'].includes(s.status)&&s.latestVersion),targets=entries.filter(([,s])=>s.canUpdate),manual=entries.length-targets.length,batch=state.clientUpdateBatch,busy=updating(state),isChecking=checkingUpdates(state);
 let summary='';if(batch?.running)summary=`正在升级 ${Math.min(batch.completed+1,batch.total)}/${batch.total}${batch.currentClient?' · '+(clientNames[batch.currentClient]||batch.currentClient):''}`;
 else if(batch?.error)summary=batch.error;else if(batch?.results?.length){const failed=batch.results.filter(r=>!r.updated).length;summary=`上次全部升级：成功 ${batch.results.length-failed} 个，失败 ${failed} 个${failed?'；失败原因见各客户端，可手动重试':'；请重启 CLI'}`;}
 return `<div class="panel client-updates-toolbar" data-client-updates-toolbar>${emblem?`<span class="client-updates-emblem" aria-hidden="true">${emblem}</span>`:''}<div><strong>客户端更新</strong><small>启动时及每4小时自动检查；点击更新后自动执行</small>${summary?`<span class="client-update-summary" role="status">${esc(summary)}</span>`:''}${manual?`<small>另有 ${manual} 个客户端尚未确认 npm 安装，无法在此升级。</small>`:''}</div><div class="client-update-actions"><button type="button" class="button secondary small" data-action="check-updates" ${busy||isChecking?'disabled':''}>${isChecking?'检查中…':'检查更新'}</button><button type="button" class="button primary small" data-action="update-all-clients" ${busy||isChecking||!targets.length?'disabled':''} title="${esc(isChecking?'正在检查新版本':busy?'正在更新客户端':targets.length?'依次升级可更新客户端':'没有可在应用内升级的客户端')}">${batch?.running?'正在全部升级…':`全部升级${targets.length?'（'+targets.length+'）':''}`}</button></div></div>`;
}
