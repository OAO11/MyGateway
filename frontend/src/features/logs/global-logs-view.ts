import type {UsageRow,UsageStatus} from '../../contracts.ts';
import {REASONING_LEVELS} from '../../core/reasoning-levels.ts';
import {query} from '../../dom.ts';
import {renderRequestTime} from '../../renderer/request-time.ts';
import {requestStatusFilters,normalizeRequestStatus,requestOutcomeLabel,renderRequestStatus,renderHttpStatus} from '../../renderer/request-status.ts';
import {createDatePickers,dateRange} from '../../renderer/date-picker.ts';
import {createHistorySelects} from '../../renderer/history-select.ts';
import {clientIcon,clientNames} from '../clients/client-icons.ts';
import {visibleClientIds} from '../../core/client-registry.ts';
import {renderPagination} from '../../renderer/pagination.ts';
const number=v=>v==null?'—':Number(v).toLocaleString('en-US');
const duration=v=>v==null?'—':v<1000?Math.round(v)+' ms':(v/1000).toFixed(2)+' s';
const seconds=(ms?:number|null)=>ms==null?'—':(ms/1000).toFixed(2)+'s';
const outputRate=(tps?:number|null)=>tps==null?'—':tps.toFixed(1)+' tok/s';
const compact=v=>v==null?'—':v>=1e6?(v/1e6).toFixed(2)+'M':v>=1e3?(v/1e3).toFixed(1)+'K':number(v);
function modelEffort(row:UsageRow){
 const rank=(value?:string|null)=>typeof value==='string'?REASONING_LEVELS.indexOf(value.trim().toLowerCase()):-1;
 const requested=rank(row.requestedReasoningEffort),sent=rank(row.reasoningEffort),reported=rank(row.reportedReasoningEffort);
 const comparable=sent>=0||!row.reasoningEffort;
 const current=reported>=0?reported:sent>=0?sent:comparable?requested:-1;
 const initial=comparable&&requested>=0?requested:sent;
 const drop=current>=0&&initial>current;
 const budget=/^budget:([1-9]\d{0,12})$/.exec(row.reasoningEffort??'');
 const forwarded=REASONING_LEVELS[sent]??(budget?`预算 ${budget[1]} Tokens`:'无记录');
 const title=`思考强度\n客户端请求：${REASONING_LEVELS[requested]??'无记录'}\n网关转发：${forwarded}\n上游回报：${REASONING_LEVELS[reported]??'未上报'}`;
 return {text:drop?`${REASONING_LEVELS[initial]}->${REASONING_LEVELS[current]}`:REASONING_LEVELS[current]??'—',drop,title};
}
function modelRoute(row:UsageRow){
 const raw=row.clientModel?.trim(),route=row.routeId;
 // Strip only a resolved, gateway-owned selector. Provider model IDs may contain slashes themselves.
 const local=route&&raw&&(raw===route||(row.client==='claude'&&raw.toLowerCase()===(route+'[1m]').toLowerCase()));
 const name=(local?row.model:raw)||row.model||'—',sent=row.upstreamModel?.trim(),reported=row.reportedModel?.trim();
 const report=reported||(row.reportedModel==null?'当时未记录':'未上报');
 const title=`客户端请求：${raw||'当时未记录'}\n网关转发目标：${sent||'未记录'}\n上游回报：${report}`;
 return {name,report,title,routed:reported&&reported!==(sent||name)?reported:null};
}
const localDate=()=>{const d=new Date();return`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;};
export function createGlobalLogsView({api,esc,icon,toast,getState=()=>({})}){
 const selects=createHistorySelects(),dates=createDatePickers();
 const initial=()=>({range:'today',from:localDate(),to:localDate(),client:'all',provider:'all',model:'all',status:'all',search:'',requestId:'',upstreamRequestId:'',tab:'requests',page:1,pageSize:10});
 let filters=initial(),data=null,dataSelection='',error='',loading=false,serial=0,automatic=true,viewport=null,focus=null,deleting=false,advanced=false,advancedToggledAt=0;
 const selectedIds=new Set();
 const selection=()=>JSON.stringify({...filters,page:undefined,pageSize:undefined});
 const context=()=>JSON.stringify(filters);
 const option=(value,label,current)=>`<option value="${esc(value)}" ${String(value)===String(current)?'selected':''}>${esc(label)}</option>`;
 async function refresh({reset=false,live=false}={}){
  const clientRemoved=filters.client!=='all'&&!visibleClientIds(getState()||{}).includes(filters.client);
  if(clientRemoved){filters.client='all';filters.page=1;}
  if(live&&(!automatic||loading||deleting||selectedIds.size)&&!clientRemoved)return;
  const request=++serial,key=selection();loading=true;
  try{const snapshot=!reset&&data&&key===dataSelection&&(!live||filters.page>1)?data.snapshot:undefined;const next=await api('usageQuery',{...filters,snapshot});if(request!==serial)return;data=next;dataSelection=key;filters.page=next.page;error='';}
  catch(e){if(request===serial){data=null;error=e.message||'全局日志读取失败';}}
  finally{if(request===serial)loading=false;}
 }
 function captureViewport(root){
  selects.capture();dates.capture();const records=root.querySelector('.global-log-records');
  if(records)viewport={top:records.scrollTop,left:records.scrollLeft,key:records.dataset.logContext};
  const active=root.ownerDocument?.activeElement;focus=active?.id&&root.contains(active)&&active.matches('input')?{id:active.id,value:active.value,start:active.selectionStart,end:active.selectionEnd}:null;
 }
 function restoreViewport(root){
  selects.restore(root,context());dates.restore(root,context());
  const records=root.querySelector('.global-log-records'),selectPage=root.querySelector('#global-log-select-page');
  if(selectPage){const count=(data?.rows||[]).filter(row=>selectedIds.has(row.id)).length;selectPage.indeterminate=count>0&&count<(data?.rows.length||0);}
  if(records&&viewport?.key===records.dataset.logContext){records.scrollTop=viewport.top;records.scrollLeft=viewport.left;}
  if(focus){const input=root.querySelector('#'+focus.id);if(input&&!input.disabled){input.value=focus.value;input.focus({preventScroll:true});if(['text','search'].includes(input.type))input.setSelectionRange(focus.start,focus.end);}}
 }
 function resultText(row){return row.outcome==='success'?'请求完成':row.errorMessage||(row.upstreamStatus?`上游 HTTP ${row.upstreamStatus}，未记录错误说明`:row.outcome==='cancelled'?'客户端已取消请求':row.outcome==='rejected'?'请求未送至上游':'未记录错误说明');}
 function renderRows(){return(data?.rows||[]).map(row=>{
  const success=row.outcome==='success',label=requestOutcomeLabel(row.outcome);
  const effort=modelEffort(row),model=modelRoute(row);
  return `<tr data-global-record="${esc(row.id)}" class="${selectedIds.has(row.id)?'is-selected':''} ${success?'':'has-error'}">
   <td class="log-check-column"><input type="checkbox" data-global-select="${esc(row.id)}" aria-label="选择日志 ${esc(row.id)}" ${selectedIds.has(row.id)?'checked':''} ${deleting?'disabled':''}></td>
   <td>${renderRequestTime(row.startedAt,esc)}<span class="log-state ${success?'success':row.outcome==='cancelled'?'neutral':'failure'}">${esc(label)}</span></td>
   <td class="log-source-cell"><strong title="${esc(row.provider)}">${esc(row.provider)}</strong><small class="usage-client-name">${clientIcon(row.client)}${esc(clientNames[row.client]||row.client)}</small></td>
   <td class="log-model-cell"><span class="log-model-badge" title="${esc(model.title)}">${esc(model.name)}</span>${model.routed?`<small class="log-model-route" title="${esc(model.title)}">上游路由：${esc(model.routed)}</small>`:''}</td>
   <td class="log-effort-cell"><span class="log-effort${effort.drop?' effort-drop':''}" title="${esc(effort.title)}">${esc(effort.text)}</span></td>
   <td><span class="log-stream-kind ${row.streaming?'is-stream':''}">${row.streaming?'流式':'非流式'}</span><small>${esc({responses:'Responses',messages:'Messages','chat/completions':'Chat',chat:'Chat'}[row.endpoint]||row.endpoint||'—')}</small></td>
   <td class="log-tokens"><dl class="log-metrics" title="总 Tokens ${number(row.totalTokens)} / 输入 ${number(row.inputTokens)} / 输出 ${number(row.outputTokens)} / 缓存读取 ${number(row.cacheReadTokens)} / 缓存写入 ${number(row.cacheWriteTokens)} / 推理 ${number(row.reasoningTokens)}">
    <dt>首字</dt><dd>${seconds(row.firstTokenMs)}</dd>
    <dt>总耗时</dt><dd>${seconds(row.durationMs)}</dd>
    <dt>输出TPS</dt><dd>${outputRate(row.tokensPerSecond)}</dd>
   </dl></td>
   <td class="global-result"><button type="button" class="log-detail-summary log-status-detail" data-global-action="detail" data-log-id="${esc(row.id)}" title="${esc(resultText(row))}" aria-label="查看请求详情：${esc(label)}">${renderRequestStatus(row,esc,row.upstreamStatus||row.status)}</button></td>
   <td class="log-row-actions"><button type="button" class="icon-button log-detail-button" data-global-action="detail" data-log-id="${esc(row.id)}" title="请求详情" aria-label="查看请求详情">${icon('info')}</button><button type="button" class="icon-button log-delete-button" data-global-action="delete-one" data-log-id="${esc(row.id)}" title="删除此条日志" aria-label="删除此条日志" ${deleting?'disabled':''}>${icon('trash')}</button></td>
  </tr>`;
 }).join('');}
 function render(runtime:UsageStatus={},notices=''){
  const selected=(items,current)=>current!=='all'&&!items.some(([v])=>v===current)?[[current,(current==='unrouted'?'未路由':current)+'（当前无记录）'],...items]:items;
  const providers=(data?.options?.providers||[]).map(p=>[p.id||'unrouted',p.name]),models=(data?.options?.models||[]).map(m=>[m,m]);
  const warning=runtime.error||runtime.failedWrites?`<div class="error-banner" role="alert">${esc(runtime.error||'部分日志保存失败')} ${runtime.failedWrites?`${runtime.failedWrites} 条保存未确认。`:''}</div>`:'';
  const rows=renderRows();
  return `<div class="global-log-top"><div class="global-log-heading"><div><h1>${icon('activity')}全局日志</h1></div><button class="button secondary small" data-global-action="refresh" ${loading?'disabled':''}>${icon('refresh')}刷新</button></div>${notices}${warning}${error?`<div class="error-banner" role="alert">${esc(error)}</div>`:''}
  <form id="global-log-filter-form" class="global-log-filter-card">
   <div class="global-log-filters">
    <select data-history-select id="global-log-range" aria-label="日志日期">${[['today','当天'],['yesterday','昨天'],['7d','近7天'],['30d','近30天'],['all','全部时间'],['custom','自定义日期']].map(([v,n])=>option(v,n,filters.range)).join('')}</select>
    <select data-history-select id="global-log-model" aria-label="日志模型">${[['all','全部模型'],...selected(models,filters.model)].map(([v,n])=>option(v,n,filters.model)).join('')}</select>
    <select data-history-select id="global-log-provider" aria-label="日志供应商">${[['all','全部供应商'],...selected(providers,filters.provider)].map(([v,n])=>option(v,n,filters.provider)).join('')}</select>
    <select data-history-select id="global-log-client" aria-label="日志客户端">${[['all','全部客户端'],...visibleClientIds(getState()||{}).map(client=>[client,clientNames[client]])].map(([v,n])=>option(v,n,filters.client)).join('')}</select>
    <select data-history-select id="global-log-status" aria-label="日志结果">${[['all','全部类型'],...requestStatusFilters].map(([v,n])=>option(v,n,filters.status)).join('')}</select>
    <button type="button" class="log-filter-expand" data-global-action="advanced" aria-expanded="${advanced}">${advanced?'收起':'更多筛选'} <span>${advanced?'⌃':'⌄'}</span></button>
   </div>
   ${filters.range==='custom'?`<div class="global-log-date-row">${dateRange({prefix:'global-log',from:filters.from,to:filters.to,esc})}</div>`:''}
   <div class="global-log-filter-advanced" ${advanced?'':'hidden'}><input type="text" id="global-log-request-id" maxlength="256" placeholder="请求 ID" aria-label="请求 ID" value="${esc(filters.requestId)}"><input type="text" id="global-log-upstream-id" maxlength="256" placeholder="上游请求 ID" aria-label="上游请求 ID" value="${esc(filters.upstreamRequestId)}"></div>
   <div class="global-log-filter-bottom"><div class="log-filter-stats"><span><i></i>请求 <b>${number(data?.summary?.requests||0)}</b></span><span><i></i>Tokens <b>${compact(data?.summary?.totalTokens)}</b></span><span><i></i>错误 <b>${number(data?.summary?.failed||0)}</b></span></div><label class="log-live"><input id="global-log-live" type="checkbox" ${automatic?'checked':''}><span>自动刷新</span><i class="log-live-dot ${automatic?'on':''}"></i></label><div class="log-search">${icon('search')}<input type="search" id="global-log-search" maxlength="200" placeholder="模型、供应商或错误信息" aria-label="搜索日志" value="${esc(filters.search)}"></div><button type="button" class="button secondary small" data-global-action="reset">重置</button><button type="submit" class="button primary small">搜索</button></div>
  </form></div>
  <section class="panel global-log-panel">
   ${selectedIds.size?`<div class="global-log-selection"><span>已选择 <b>${selectedIds.size}</b> 条日志</span><button type="button" class="text-button" data-global-action="clear-selection">取消选择</button><button type="button" class="button danger small" data-global-action="delete-selected" ${deleting?'disabled':''}>${icon('trash')}删除已选</button></div>`:''}
   <div class="global-log-records" data-log-context="${esc(context())}" aria-busy="${loading}" tabindex="0"><table class="global-log-table"><colgroup><col class="log-col-check"><col class="log-col-time"><col class="log-col-client"><col class="log-col-model"><col class="log-col-effort"><col class="log-col-stream"><col class="log-col-tokens"><col class="log-col-result"><col class="log-col-actions"></colgroup><thead><tr><th class="log-check-column"><input type="checkbox" id="global-log-select-page" aria-label="选择本页日志" ${(data?.rows?.length||0)&&(data?.rows||[]).every(r=>selectedIds.has(r.id))?'checked':''} ${deleting?'disabled':''}></th><th>时间</th><th>供应商 / 应用</th><th>模型</th><th>思考强度</th><th>流 / 协议</th><th>Tokens / 耗时</th><th>详情</th><th>操作</th></tr></thead><tbody>${rows||`<tr><td colspan="9"><div class="global-log-empty">${loading?'正在读取请求记录…':'当前筛选范围暂无请求记录，可更换日期或筛选条件。'}</div></td></tr>`}</tbody></table></div>
   ${renderPagination({summary:`共 ${number(data?.totalRows||0)} 条 · 共 ${number(data?.pageCount||1)} 页`,refreshed:data?.refreshedAt?'更新于 '+renderRequestTime(data.refreshedAt,esc):'',page:filters.page,pageCount:data?.pageCount||1,pageSize:filters.pageSize,actionAttribute:'data-global-action',pageAttribute:'data-log-page',sizeId:'global-log-page-size',sizeLabel:'日志每页条数',className:'pagination-bar global-log-pagination',disabled:loading})}
  </section>`;
 }
 async function handle(target,event:{detail?:number}={}){
  const button=target.closest('[data-global-action]');if(!button||button.disabled||loading||deleting)return false;const action=button.dataset.globalAction;
  if(action==='advanced'){
   // Only the second half of an accidental double-click is ignored; a deliberate follow-up click still toggles.
   const now=Date.now();if(event.detail>1&&now-advancedToggledAt<250)return false;
   advancedToggledAt=now;advanced=!advanced;
   const form=button.closest('#global-log-filter-form');
   const panel=form?.querySelector('.global-log-filter-advanced');
   if(panel)panel.hidden=!advanced;
   button.setAttribute('aria-expanded',String(advanced));
   button.innerHTML=`${advanced?'收起':'更多筛选'} <span>${advanced?'⌃':'⌄'}</span>`;
   return false;
  }
  if(action==='clear-selection'){selectedIds.clear();return true;}
  if(action==='delete-one'||action==='delete-selected'){
   const ids=action==='delete-one'?[button.dataset.logId]:[...selectedIds];if(!ids.length)return false;deleting=true;serial++;
   try{const result=await api('deleteGlobalLogs',ids);if(!result.cancelled){selectedIds.clear();await refresh({reset:true});toast(`已永久删除 ${result.deleted} 条日志`);}}
   catch(error){selectedIds.clear();await refresh({reset:true});toast(error.message||'日志删除失败',true);}
   finally{deleting=false;}return true;
  }
  if(action==='detail'){
   const row=data?.rows?.find(item=>item.id===button.dataset.logId);if(!row)return false;const dialog=query('#log-detail-dialog');
   const values=[['请求 ID',row.id],['上游请求 ID',row.upstreamRequestId||'未上报'],['请求时间',row.startedAt],['客户端',clientNames[row.client]||row.client],['供应商',row.provider],['客户端请求模型',row.clientModel||'当时未记录'],['路由配置模型',row.model||'—'],['网关转发目标模型',row.upstreamModel||'未记录'],['上游回报模型',modelRoute(row).report],['协议',row.endpoint||'—'],['请求方式',row.streaming?'流式':'非流式'],['客户端请求强度',row.requestedReasoningEffort||'未记录'],['网关转发强度',row.reasoningEffort||'未记录'],['上游回报强度',row.reportedReasoningEffort||'未上报'],['请求耗时',duration(row.durationMs)],['首字耗时',duration(row.firstTokenMs)],['输入 Tokens',number(row.inputTokens)],['输出 Tokens',number(row.outputTokens)],['缓存读取',number(row.cacheReadTokens)],['HTTP 状态',row.upstreamStatus||row.status||'—'],['结果',requestOutcomeLabel(row.outcome)],['错误说明',row.errorMessage||'—']];
   dialog.querySelector('.log-detail-body').innerHTML='<dl>'+values.map(([label,value])=>'<dt>'+esc(label)+'</dt><dd>'+(label==='HTTP 状态'?renderHttpStatus(row.upstreamStatus||row.status,row.outcome==='success',esc):label==='请求时间'?renderRequestTime(value,esc):esc(value))+'</dd>').join('')+'</dl>';dialog.showModal();return false;
  }
  if(action==='reset'){resetFilters();await refresh({reset:true});return true;}
  if(action==='refresh'){filters.page=1;await refresh({reset:true});return true;}
  if(['previous','next','first','last','page'].includes(action)){
   filters.page=action==='first'?1:action==='last'?(data?.pageCount||1):action==='page'?Number(button.dataset.logPage):Math.max(1,filters.page+(action==='next'?1:-1));await refresh();return true;
  }return false;
 }
 async function change(target){
  if(deleting)return false;
  if(target.id==='global-log-select-page'||target.dataset?.globalSelect){const ids=target.id==='global-log-select-page'?(data?.rows||[]).map(row=>row.id):[target.dataset?.globalSelect];if(target.checked&&new Set([...selectedIds,...ids]).size>500){toast('一次最多选择 500 条日志',true);return true;}for(const id of ids)target.checked?selectedIds.add(id):selectedIds.delete(id);return true;}
  if(target.id==='global-log-live'){automatic=target.checked;if(automatic)await refresh({live:true});return true;}
  const key={'global-log-client':'client','global-log-provider':'provider','global-log-model':'model','global-log-status':'status','global-log-range':'range','global-log-from':'from','global-log-to':'to','global-log-page-size':'pageSize','global-log-request-id':'requestId','global-log-upstream-id':'upstreamRequestId'}[target.id];
  if(!key)return false;if(['requestId','upstreamRequestId'].includes(key)){filters[key]=target.value.trim();return false;}
  const prior=filters[key];filters[key]=key==='pageSize'?Number(target.value):target.value;if(key==='status')filters.status=normalizeRequestStatus(filters.status);
  if(filters.range==='custom'&&filters.from>filters.to){filters[key]=prior;toast('开始日期不能晚于结束日期',true);return true;}
  if(key==='provider')filters.model='all';filters.page=1;selectedIds.clear();await refresh({reset:true});return true;
 }
 async function search(value){selectedIds.clear();filters.search=String(value||'').trim().slice(0,200);filters.requestId=query('#global-log-request-id')?.value.trim()||'';filters.upstreamRequestId=query('#global-log-upstream-id')?.value.trim()||'';filters.page=1;await refresh({reset:true});return true;}
 // The page size is a display preference, not a search condition, so it survives a reset.
 function resetFilters(){serial++;selectedIds.clear();filters={...initial(),pageSize:filters.pageSize};advanced=false;data=null;dataSelection='';viewport=null;focus=null;loading=false;}
 return{refresh,render,handle,change,search,captureViewport,restoreViewport,resetFilters,isAutomatic:()=>automatic};
}
