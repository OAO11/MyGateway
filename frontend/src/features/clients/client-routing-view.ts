import {query, queryAll} from '../../dom.ts';
import {createHistorySelects} from '../../renderer/history-select.ts';
import {effectiveLimits} from '../../core/model-limits.ts';
import {autoCompactionHint} from './context-compaction-view.ts';
import {availableModelsFor, routeId, routesFor, keyLabel, keyRefs} from '../../core/routing.ts';
import {catalogGroups} from '../../core/key-catalog.ts';

export function createClientRoutingView({getState, esc, icon}) {
 const selects = createHistorySelects();
 const drafts = new Map(), views = new Map(), scrolls = new Map();
 let focus = null, activeElement = null, contentScroll = 0, restoreFrame = null;
 const get = client => {
  if (!drafts.has(client)) {
   const value = structuredClone(getState().clients[client]);
   value.providerIds ??= [];
   value.modelIds ??= routesFor(getState(), client).map(row => row.id);
   drafts.set(client, value);
  }
  return drafts.get(client);
 };
 const view = client => {
  if (!views.has(client)) views.set(client, {query: '', onlySelected: false, providerId: ''});
  return views.get(client);
 };
 const stateFor = client => ({...getState(), clients: {...getState().clients, [client]: get(client)}});
 const isDirect = client => client !== 'opencode' && get(client).mode === 'direct';
 const selected = (client, provider) => isDirect(client) ? get(client).activeProviderId === provider.id : get(client).providerIds.includes(provider.id);
 const matches = (model, text) => [model.id, model.displayName, model.requestModel, model.routeKey?.label].some(value => String(value || '').toLocaleLowerCase().includes(text));
 function providerRows(client) {
  const ids = new Set(get(client).modelIds), filter = view(client), text = filter.query.trim().toLocaleLowerCase();
  return getState().providers.filter(provider => provider.enabled !== false).map(provider => {
   const available = availableModelsFor(provider, client), chosen = selected(client, provider);
   const count = chosen ? available.filter(model => ids.has(routeId(provider, model))).length : 0;
   const nameMatches = provider.name.toLocaleLowerCase().includes(text);
   const models = available.filter(model => (!text || nameMatches || matches(model, text)) && (!filter.onlySelected || chosen && ids.has(routeId(provider, model))));
   const why = !provider.models.some(model => model.listed !== false) ? '请先在供应商页收录模型' : !available.length ? '供应商协议与此客户端不兼容' : '';
   return {provider, available, models, chosen, count, why, visible: (!text || nameMatches || models.length > 0) && (!filter.onlySelected || count > 0)};
  });
 }
 function updateDefault(client) {
  const draft = get(client), rows = routesFor(stateFor(client), client);
  if (!rows.some(row => row.id === draft.defaultModel)) draft.defaultModel = rows[0]?.id || '';
 }
 function enableProvider(client, providerId) {
  const draft = get(client);
  if (isDirect(client)) draft.activeProviderId = providerId;
  else draft.providerIds = [...new Set([...draft.providerIds, providerId])];
 }
 function removeProvider(client, providerId) {
  const draft = get(client);
  draft.providerIds = draft.providerIds.filter(id => id !== providerId);
  if (draft.activeProviderId === providerId) draft.activeProviderId = '';
  draft.modelIds = draft.modelIds.filter(id => !id.startsWith(providerId + '/'));
 }
 function setModels(client, provider, models, checked) {
  const draft = get(client), ids = new Set(models.map(model => routeId(provider, model)));
  if (checked && ids.size) {
   draft.modelIds = [...new Set([...draft.modelIds, ...ids])];
   enableProvider(client, provider.id);
  } else {
   draft.modelIds = draft.modelIds.filter(id => !ids.has(id));
   if (!availableModelsFor(provider, client).some(model => draft.modelIds.includes(routeId(provider, model)))) removeProvider(client, provider.id);
  }
  view(client).providerId = provider.id;
  updateDefault(client);
 }
 function capture() {
  selects.capture();
  focus = null;
  if (document.body.dataset.page !== 'clients') return;
  contentScroll = query('#content')?.scrollTop || 0;
  const input = document.activeElement as HTMLInputElement;
  activeElement = input?.matches?.('input[type=checkbox][data-route-model], input[type=checkbox][data-supplier]') ? {provider: input.dataset.provider || input.dataset.supplier || '', route: input.dataset.routeModel || ''} : null;
  if (input?.dataset.clientRoutingSearch) focus = {client: input.dataset.clientRoutingSearch, start: input.selectionStart, end: input.selectionEnd};
  for (const element of queryAll('[data-client-routing-scroll]')) scrolls.set(element.dataset.clientRoutingScroll, element.scrollTop);
 }
 function cancelRestore() {
  if (restoreFrame !== null) cancelAnimationFrame(restoreFrame);
  restoreFrame = null;
 }
 function scrollToTop() {
  cancelRestore();
  contentScroll = 0;
  focus = null;
  activeElement = null;
  query('#content')?.scrollTo({top: 0, left: 0, behavior: 'instant'});
 }
 function restore() {
  cancelRestore();
  if (document.body.dataset.page !== 'clients') return;
  selects.restore(query('#content'), 'client-routing');
  for (const element of queryAll('[data-client-routing-scroll]')) element.scrollTop = scrolls.get(element.dataset.clientRoutingScroll) || 0;
  for (const element of queryAll('[data-client-provider-partial]')) (element as HTMLInputElement).indeterminate = true;
  if (focus) {
   const input = query(`[data-client-routing-search="${focus.client}"]`) as HTMLInputElement;
   input?.focus({preventScroll: true});
   input?.setSelectionRange(focus.start, focus.end);
  }
  const content = query('#content');
  if (content) content.scrollTop = contentScroll;
  const restoreScroll = () => {
   restoreFrame = null;
   if (document.body.dataset.page !== 'clients') return;
   for (const element of queryAll('[data-client-routing-scroll]')) element.scrollTop = scrolls.get(element.dataset.clientRoutingScroll) || 0;
   if (content) content.scrollTop = contentScroll;
   if (activeElement) {
    const checkbox = query(`input[data-route-model=\"${CSS.escape(activeElement.route)}\"]`) || query(`input[data-supplier=\"${CSS.escape(activeElement.provider)}\"]`);
    (checkbox as HTMLElement)?.focus?.({preventScroll:true});
   }
  };
  restoreFrame = requestAnimationFrame(restoreScroll);
 }
 function change(target) {
  const client = target.dataset.client;
  if (!client) return false;
  if (target.dataset.clientRoutingOnlySelected !== undefined) {
   view(client).onlySelected = target.checked;
   return true;
  }
  const draft = get(client);
  if (target.dataset.supplier) {
   const provider = getState().providers.find(item => item.id === target.dataset.supplier);
   if (!provider || !availableModelsFor(provider, client).length) return false;
   if (target.checked) setModels(client, provider, availableModelsFor(provider, client), true);
   else { removeProvider(client, provider.id); updateDefault(client); }
   view(client).providerId = provider.id;
   return true;
  }
  if (target.dataset.routeModel) {
   const provider = getState().providers.find(item => item.id === target.dataset.provider);
   const model = provider && availableModelsFor(provider, client).find(item => routeId(provider, item) === target.dataset.routeModel);
   if (!model) return false;
   setModels(client, provider, [model], target.checked);
   return true;
  }
  if (target.dataset.default) { draft.defaultModel = target.value; return true; }
  return false;
 }
 function input(target) {
  if (!target?.dataset.clientRoutingSearch) return false;
  view(target.dataset.clientRoutingSearch).query = target.value;
  return true;
 }
 function handle(target) {
  const button = target instanceof Element ? target.closest<HTMLElement>('[data-client-routing-action]') : null;
  if (!button || (button as HTMLButtonElement).disabled) return false;
  const client = button.dataset.client, filter = view(client);
  switch (button.dataset.clientRoutingAction) {
   case 'focus-provider': filter.providerId = button.dataset.provider; return true;
   case 'clear-filters': filter.query = ''; filter.onlySelected = false; return true;
   case 'select-models': case 'clear-models': {
    const row = providerRows(client).find(item => item.provider.id === button.dataset.provider);
    if (row) setModels(client, row.provider, row.models, button.dataset.clientRoutingAction === 'select-models');
    return true;
   }
  }
  return false;
 }
 function mode(client, value) {
  const draft = get(client), rows = routesFor(stateFor(client), client);
  if (isDirect(client) && value === 'aggregate' && draft.activeProviderId) draft.providerIds = [...new Set([...draft.providerIds, draft.activeProviderId])];
  if (value === 'direct' && !rows.some(row => row.provider.id === draft.activeProviderId)) draft.activeProviderId = rows[0]?.provider.id || '';
  draft.mode = value;
  updateDefault(client);
 }
 function render(client) {
  const state = getState(), draft = get(client), filter = view(client), rows = routesFor(stateFor(client), client);
  const pending = JSON.stringify(draft) !== JSON.stringify(state.clients[client]), direct = isDirect(client);
  const entries = providerRows(client), visible = entries.filter(row => row.visible);
  const active = visible.find(row => row.provider.id === filter.providerId) || visible.find(row => row.count > 0) || visible[0];
  filter.providerId = active?.provider.id || '';
  const ids = new Set(draft.modelIds), selectedProviders = entries.filter(row => row.count > 0).length;
  const scrollContext = encodeURIComponent(filter.query.trim().toLocaleLowerCase()) + (filter.onlySelected ? ':selected' : ':all');
  const providers = visible.map(({provider, available, count, why}) => {
   const checked = count > 0 && count === available.length;
   const partial = count > 0 && count < available.length;
   return `<div class="client-provider-option ${count ? 'is-selected' : ''} ${provider.id === active?.provider.id ? 'is-active' : ''}">
    <input type="checkbox" name="supplier-${client}" aria-label="选择供应商 ${esc(provider.name)} 的全部模型" aria-checked="${partial ? 'mixed' : checked}" data-supplier="${esc(provider.id)}" data-client="${client}" ${checked ? 'checked' : ''} ${partial ? 'data-client-provider-partial' : ''} ${why ? 'disabled' : ''}>
    <button type="button" class="client-provider-name" data-client-routing-action="focus-provider" data-client="${client}" data-provider="${esc(provider.id)}" aria-pressed="${provider.id === active?.provider.id}" title="${esc(why || provider.name)}"><strong>${esc(provider.name)}</strong><span>${why ? esc(why) : `已选 ${count} / ${available.length} 个模型`}</span></button>
    <span class="client-provider-arrow" aria-hidden="true">›</span>
   </div>`;
  }).join('');
  const modelChoice = model => {
   const id = routeId(active.provider, model), chosen = active.chosen && ids.has(id);
   const hint = autoCompactionHint(model, client, rows.map(row => row.model)), name = `${model.displayName || model.id} [${keyLabel(active.provider, model)}]`, request = model.requestModel || model.id;
   return `<label class="client-model-choice ${chosen ? 'is-selected' : ''}"><input type="checkbox" aria-label="选择模型 ${esc(name)}" data-route-model="${esc(id)}" data-provider="${esc(active.provider.id)}" data-client="${client}" ${chosen ? 'checked' : ''}><span class="client-model-name">${esc(name)}${request !== name ? `<small title="实际请求模型">${esc(request)}</small>` : ''}</span><small class="client-model-limits" title="${esc(hint.title)}" data-client-compaction="${esc(id)}" data-client="${client}" data-threshold="${hint.budgetTokens}"><span class="client-context-badge">${model.context1m ? '1M' : Math.round(effectiveLimits(model).contextWindow / 1000) + 'K'} 上下文</span><span>自动压缩 ${hint.budgetTokens?.toLocaleString('en-US') || '待确认'}</span></small></label>`;
  };
  const keys=active?keyRefs(active.provider):[];
  const models=keys.length>1?catalogGroups<ReturnType<typeof availableModelsFor>[number]>(keys,active.models,m=>m.routeKey.id).map(g=>`<h5 class="client-channel-heading">${esc(g.label)} <small>${g.rows.length}</small></h5>${g.rows.map(modelChoice).join('')}`).join(''):active?.models.map(modelChoice).join('');
  const recovering = state.backups.some(item => item.client === client && item.pending);
  const status = recovering ? '上次配置写入中断，等待同步或恢复' : pending ? '接入选择尚未保存' : state.syncStatus[client]?.dirty ? '供应商或模型有变化，请保存同步更新此客户端' : state.syncStatus[client] ? '已保存接入配置' : '尚未修改此客户端配置';
  return `<div class="client-routing-panel">
   <div class="client-routing-header"><div><h4>连接方式</h4><p>${client === 'opencode' ? '各供应商以独立 Provider 显示在 /models 中。' : direct ? '最多选择一家供应商，点击已选的勾选框可取消。' : '汇集多家供应商，统一选择要使用的模型。'}</p></div>
    ${client === 'opencode' ? '<span class="client-routing-mode-label">多供应商</span>' : `<div class="mode-toggle" role="group" aria-label="连接模式"><button type="button" class="${direct ? 'selected' : ''}" aria-pressed="${direct}" data-action="mode" data-mode="direct" data-client="${client}">${icon('plug')}直连模式</button><button type="button" class="${!direct ? 'selected' : ''}" aria-pressed="${!direct}" data-action="mode" data-mode="aggregate" data-client="${client}">${icon('grid')}聚合模式</button></div>`}
   </div>
   <p class="client-routing-note">${icon('info')}<span>勾选供应商可全选兼容模型，也可单独勾选模型。点击“保存并同步”后生效。</span></p>
   <div class="client-picker-toolbar"><label class="client-picker-search">${icon('search')}<input type="search" data-client-routing-search="${client}" data-client="${client}" aria-label="搜索供应商或模型" placeholder="搜索供应商或模型" value="${esc(filter.query)}"></label><label class="client-picker-selected"><input type="checkbox" data-client-routing-only-selected data-client="${client}" ${filter.onlySelected ? 'checked' : ''}><span>只看已选</span></label><span class="client-picker-total">已选 ${selectedProviders} 家 / ${rows.length} 个模型</span></div>
   <div class="client-provider-picker">
    <section class="client-provider-sidebar" aria-label="供应商列表"><div class="client-picker-heading"><h4>供应商</h4><span>${visible.length} / ${entries.length} 家</span></div><div class="client-provider-options" data-client-routing-scroll="${client}:providers:${esc(scrollContext)}">${providers || `<div class="client-picker-empty"><span>${entries.length ? '没有符合条件的供应商' : '还没有可用供应商，请先添加或启用供应商'}</span>${entries.length ? `<button type="button" data-client-routing-action="clear-filters" data-client="${client}">清除筛选</button>` : ''}</div>`}</div></section>
    <section class="client-model-pane" aria-label="${active ? esc(active.provider.name) + '的模型' : '模型列表'}"><div class="client-picker-heading"><div class="client-model-heading"><h4>${active ? esc(active.provider.name) : '选择模型'}</h4><span>${active ? `已选 ${active.count} / ${active.available.length} 个模型${filter.query.trim() || filter.onlySelected ? ` · 当前显示 ${active.models.length} 个` : ''}` : '在左侧选择供应商查看模型'}</span></div><div class="client-model-bulk"><button type="button" data-client-routing-action="select-models" data-client="${client}" data-provider="${active ? esc(active.provider.id) : ''}" ${active?.models.length ? '' : 'disabled'}>全选${filter.query.trim() || filter.onlySelected ? '结果' : ''}</button><button type="button" data-client-routing-action="clear-models" data-client="${client}" data-provider="${active ? esc(active.provider.id) : ''}" ${active?.models.some(model => active.chosen && ids.has(routeId(active.provider, model))) ? '' : 'disabled'}>取消选择</button></div></div><div class="client-model-choices" data-client-model-list="${client}:${active ? esc(active.provider.id) : ''}" data-client-routing-scroll="${client}:models:${active ? esc(active.provider.id) : ''}:${esc(scrollContext)}">${models || `<p class="client-model-empty">${active?.why ? esc(active.why) : active ? '当前筛选范围暂无模型，可更换关键词或关闭“只看已选”' : '选择供应商后，可在这里查看和勾选模型'}</p>`}</div></section>
   </div>
   <div class="client-selection-summary"><div class="client-selection-heading"><h4>已选模型<span class="client-selection-count">${rows.length}</span></h4>${pending ? '<span class="client-unsaved-label">尚未保存</span>' : ''}</div>
    <div class="route-preview">${rows.map(row => `<span class="model-chip" title="${esc(row.label)}"><span>${esc(row.model.displayName || row.model.id)}</span><small>${esc(keyLabel(row.provider,row.model))}</small></span>`).join('') || '<span class="client-selection-empty">尚未选择供应商与模型</span>'}</div>
    ${rows.length ? `<label class="default-model-label" for="client-default-${client}">默认模型</label><select id="client-default-${client}" data-history-select aria-label="默认模型" data-default="${client}" data-client="${client}">${rows.map(row => `<option value="${esc(row.id)}" ${draft.defaultModel === row.id ? 'selected' : ''}>${esc(row.label)}</option>`).join('')}</select>` : ''}
   </div>
   <div class="config-bottom"><small class="client-save-status ${pending ? 'is-pending' : ''}">${status}</small><div class="client-config-actions"><button type="button" class="icon-button" data-action="inspect-routing" data-client="${client}" title="查看已保存的路由或手动验证" aria-label="查看实际路由">${icon('plug')}</button><button type="button" class="text-button" data-action="preview-routing" data-client="${client}">预览差异</button><button type="button" class="button secondary small" data-action="discard-routing" data-client="${client}" ${pending ? '' : 'disabled'}>取消更改</button><button type="button" class="button secondary small" data-action="restore" data-client="${client}" ${state.backups.some(item => item.client === client) ? '' : 'disabled'}>恢复原配置</button><button type="button" class="button primary small" data-action="save-routing" data-client="${client}">${icon('check')}保存并同步</button></div></div>
  </div>`;
 }
 function payload(client) {
  const value = structuredClone(get(client)), state = getState();
  const available = new Set(state.providers.filter(provider => selected(client, provider)).flatMap(provider => availableModelsFor(provider, client).map(model => routeId(provider, model))));
  value.modelIds = value.modelIds.filter(id => available.has(id));
  value.providerIds = value.providerIds.filter(id => value.modelIds.some(model => model.startsWith(id + '/')));
  if (!value.modelIds.some(id => id.startsWith(value.activeProviderId + '/'))) value.activeProviderId = '';
  const rows = routesFor({...state, clients: {...state.clients, [client]: value}}, client);
  if (!rows.some(row => row.id === value.defaultModel)) value.defaultModel = rows[0]?.id || '';
  return {client, ...value};
 }
 return {render, change, input, handle, mode, capture, restore, scrollToTop, payload, discard: client => drafts.delete(client), reset: () => drafts.clear()};
}
