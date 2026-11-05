import {query, queryAll} from "../dom.ts";
import {createHistorySelects} from './history-select.ts';
import {effectiveLimits} from '../core/model-limits.ts';
import {autoCompactionHint} from './context-compaction-view.ts';
import {availableModelsFor,routeId,routesFor} from '../core/routing.ts';
export function createClientRoutingView({getState,esc,icon}){
 const selects=createHistorySelects();
 const drafts=new Map(),scrolls=new Map(),openGroups=new Set();
 const get=client=>{if(!drafts.has(client))drafts.set(client,structuredClone(getState().clients[client]));return drafts.get(client);};
 const stateFor=client=>({...getState(),clients:{...getState().clients,[client]:get(client)}});
 const selected=(client,provider)=>client!=='opencode'&&get(client).mode==='direct'?get(client).activeProviderId===provider.id:get(client).providerIds.includes(provider.id);
 function capture(){selects.capture();for(const el of queryAll('[data-client-model-list]'))scrolls.set(el.dataset.clientModelList,el.scrollTop);for(const el of queryAll('[data-client-model-group]')){if(el.open)openGroups.add(el.dataset.clientModelGroup);else openGroups.delete(el.dataset.clientModelGroup);}}
 function restore(){if(document.body.dataset.page==='clients')selects.restore(query('#content'),'client-routing');for(const el of queryAll('[data-client-model-list]'))el.scrollTop=scrolls.get(el.dataset.clientModelList)||0;}
 function change(target){
  const c=target.dataset.client;if(!c)return false;const d=get(c);
  if(target.dataset.supplier){if(c!=='opencode'&&d.mode==='direct')d.activeProviderId=target.dataset.supplier;else d.providerIds=target.checked?[...new Set([...d.providerIds,target.dataset.supplier])]:d.providerIds.filter(id=>id!==target.dataset.supplier);if(target.checked)openGroups.add(c+':'+target.dataset.supplier);return true;}
  if(target.dataset.routeModel){d.modelIds??=[];d.modelIds=target.checked?[...new Set([...d.modelIds,target.dataset.routeModel])]:d.modelIds.filter(id=>id!==target.dataset.routeModel);if(target.checked){const p=target.dataset.provider;if(c!=='opencode'&&d.mode==='direct')d.activeProviderId=p;else d.providerIds=[...new Set([...d.providerIds,p])];openGroups.add(c+':'+p);}return true;}
  if(target.dataset.default){d.defaultModel=target.value;return true;}return false;
 }
 function mode(client,value){const d=get(client);if(d.mode==='direct'&&value==='aggregate'&&d.activeProviderId)d.providerIds=[...new Set([...d.providerIds,d.activeProviderId])];d.mode=value;}
 function render(client){
  const state=getState(),d=get(client),rows=routesFor(stateFor(client),client),pending=JSON.stringify(d)!==JSON.stringify(state.clients[client]);
  const direct=client!=='opencode'&&d.mode==='direct';
  const providers=state.providers.filter(p=>p.enabled!==false).map(p=>{
   const available=availableModelsFor(p,client),chosen=selected(client,p),group=client+':'+p.id,ids=new Set(d.modelIds||[]);
   const count=available.filter(m=>ids.has(routeId(p,m))).length,why=!p.models.some(m=>m.listed!==false)?'请先在供应商页收录模型':!available.length?'供应商协议与此客户端不兼容':'';
   return `<div class="client-provider-choice ${chosen?'is-selected':''}">
    <label class="supplier-option"><input type="${direct?'radio':'checkbox'}" name="supplier-${client}" aria-label="选择供应商 ${esc(p.name)}" data-supplier="${esc(p.id)}" data-client="${client}" ${chosen?'checked':''} ${why?'disabled':''}><strong>${esc(p.name)}</strong><small>${chosen?count:0} / ${available.length} 个模型</small></label>
    ${why?`<p class="client-model-empty">${esc(why)}</p>`:`<section class="client-model-group" data-client-model-group="${esc(group)}" aria-label="${esc(p.name)}的模型"><div class="client-model-heading">选择模型</div><div class="client-model-choices" data-client-model-list="${esc(group)}">${available.map(m=>{
     const id=routeId(p,m),hint=autoCompactionHint(m,client,rows.map(r=>r.model)),name=m.displayName||m.id,request=m.requestModel||m.id;
     return `<label class="client-model-choice ${chosen&&ids.has(id)?'is-selected':''}"><input type="checkbox" aria-label="选择模型 ${esc(name)}" data-route-model="${esc(id)}" data-provider="${esc(p.id)}" data-client="${client}" ${ids.has(id)?'checked':''}><span class="client-model-name">${esc(name)}${request!==name?`<small title="实际请求模型">${esc(request)}</small>`:''}</span><small class="client-model-limits" title="${esc(hint.title)}" data-client-compaction="${esc(id)}" data-client="${client}" data-threshold="${hint.budgetTokens}"><span class="client-context-badge">${m.context1m?'1M':Math.round(effectiveLimits(m).contextWindow/1000)+'K'} 上下文</span><span>自动压缩 ${hint.budgetTokens?.toLocaleString('en-US')||'待确认'}</span></small></label>`;
    }).join('')}</div></section>`}
   </div>`;
  }).join('');
  const status=pending?'接入选择尚未保存':state.syncStatus[client]?.dirty?'供应商或模型有变化，请保存同步更新此客户端':state.syncStatus[client]?'已保存接入配置':'尚未修改此客户端配置';
  return `<div class="client-routing-panel">
   <div class="client-routing-header"><div><h4>连接方式</h4><p>${client==='opencode'?'各供应商以独立 Provider 显示在 /models 中。':direct?'使用一家供应商提供的模型。':'汇集多家供应商，统一选择要使用的模型。'}</p></div>
    ${client==='opencode'?'<span class="client-routing-mode-label">多供应商</span>':`<div class="mode-toggle" role="group" aria-label="连接模式"><button type="button" class="${direct?'selected':''}" aria-pressed="${direct}" data-action="mode" data-mode="direct" data-client="${client}">${icon('plug')}直连模式</button><button type="button" class="${!direct?'selected':''}" aria-pressed="${!direct}" data-action="mode" data-mode="aggregate" data-client="${client}">${icon('grid')}聚合模式</button></div>`}
   </div>
   <p class="client-routing-note">${icon('info')}<span>选择供应商与模型，点击“保存并同步”后生效。</span></p>
   <div class="client-provider-options">${providers||'<p class="client-model-empty">还没有可用供应商，请先添加或启用供应商。</p>'}</div>
   <div class="client-selection-summary"><div class="client-selection-heading"><h4>已选模型<span class="client-selection-count">${rows.length}</span></h4>${pending?'<span class="client-unsaved-label">尚未保存</span>':''}</div>
    <div class="route-preview">${rows.map(r=>`<span class="model-chip" title="${esc(r.label)}"><span>${esc(r.model.displayName||r.model.id)}</span><small>${esc(r.provider.name)}</small></span>`).join('')||'<span class="client-selection-empty">尚未选择供应商与模型</span>'}</div>
    ${rows.length?`<label class="default-model-label" for="client-default-${client}">默认模型</label><select id="client-default-${client}" data-history-select aria-label="默认模型" data-default="${client}" data-client="${client}">${rows.map(r=>`<option value="${esc(r.id)}" ${d.defaultModel===r.id?'selected':''}>${esc(r.label)}</option>`).join('')}</select>`:''}
   </div>
   <div class="config-bottom"><small class="client-save-status ${pending?'is-pending':''}">${status}</small><div class="client-config-actions"><button type="button" class="button secondary small" data-action="discard-routing" data-client="${client}" ${pending?'':'disabled'}>取消更改</button><button type="button" class="button secondary small" data-action="restore" data-client="${client}" ${state.backups.some(x=>x.client===client)?'':'disabled'}>恢复原配置</button><button type="button" class="button primary small" data-action="save-routing" data-client="${client}">${icon('check')}保存并同步</button></div></div>
  </div>`;
 }
 function payload(client){const value=structuredClone(get(client)),available=new Set(getState().providers.flatMap(p=>availableModelsFor(p,client).map(m=>routeId(p,m))));value.modelIds=(value.modelIds||[]).filter(id=>available.has(id));const rows=routesFor({...getState(),clients:{...getState().clients,[client]:value}},client);if(!rows.some(r=>r.id===value.defaultModel))value.defaultModel=rows[0]?.id||'';return{client,...value};}
 return{render,change,mode,capture,restore,payload,discard:client=>drafts.delete(client),reset:()=>drafts.clear()};
}
