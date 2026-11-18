import {visibleClientIds, CLIENT_LABELS} from '../../core/client-registry.ts';
import {routesFor} from '../../core/routing.ts';
import {clientUpdateView, clientUpdateAllView, clientUpdateProgress} from '../clients/client-update-view.ts';
import {clientUpdating} from '../../core/client-update-state.ts';

// Local vector artwork stays sharp at Windows display scaling levels.
const shapes = {
 grid: '<rect x="7" y="7" width="14" height="14" rx="4"/><rect x="25" y="7" width="14" height="14" rx="4"/><rect x="7" y="25" width="14" height="14" rx="4"/><rect x="25" y="25" width="14" height="14" rx="4"/>',
 cube: '<path d="m23 5 17 9-17 10L6 14Z"/><path d="m6 17 15 9v17L6 34Z"/><path d="m25 26 15-9v17l-15 9Z"/>',
 person: '<circle cx="23" cy="14" r="8"/><path d="M8 39c0-10 6-15 15-15s15 5 15 15v2H8Z"/>',
 activity: '<path d="M5 24h9l5-14 8 28 5-14h9" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>',
 rocket: '<path d="M17 28c-1-8 8-18 22-21 1 13-7 23-15 24Z"/><path d="m17 17-8 2-3 10 11-3M29 31l-2 9-10 3 3-12" opacity=".65"/><circle cx="30" cy="16" r="4" fill="#e6f2ff"/><path d="m13 33-6 7m9-3-4 6" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"/>',
 server: '<rect x="7" y="8" width="32" height="12" rx="4"/><rect x="7" y="27" width="32" height="12" rx="4"/><path d="M13 14h1m5 0h13M13 33h1m5 0h13" fill="none" stroke="#eaf3ff" stroke-width="2.5" stroke-linecap="round"/>'
};

function artwork(kind) {
 const id = `overview-${kind}-fill`;
 return `<span class="overview-art overview-art-${kind}" aria-hidden="true"><svg viewBox="0 0 46 46" fill="url(#${id})"><defs><linearGradient id="${id}" x1="0" y1="0" x2=".7" y2="1"><stop stop-color="#71bdff"/><stop offset=".5" stop-color="#4081ff"/><stop offset="1" stop-color="#3455ed"/></linearGradient></defs>${shapes[kind]}</svg></span>`;
}

// Keep a model's decorative colour stable across providers and routing changes.
function modelTone(id) {
 let hash = 0;
 for (const char of id) hash = (hash * 31 + char.codePointAt(0)) >>> 0;
 return ['mint', 'violet', 'blue'][hash % 3];
}

export function createOverviewView({getState, esc, icon, clientLogo, syncBadge}) {
 function clientCard(client, state) {
  const routes = routesFor(state, client);
  const config = state.clients[client];
  const detected = state.clientsDetected?.[client];
  const version = detected?.version || (detected?.installed === false ? '尚未安装' : '正在检测…');
  const mode = client === 'opencode' ? '独立供应商' : config.mode === 'aggregate' ? '聚合模式' : '直连模式';
  const update = clientUpdateView(client, state, esc, {compact: true}),locked=clientUpdating(state,client);
  const providerTones = new Map(state.providers.map((provider, index) => [provider.id, index % 5]));
  const modelsByProvider = new Map();
  for (const route of routes) {
   let entry = modelsByProvider.get(route.provider.id);
   if (!entry) {
    entry = {provider: route.provider, models: new Map()};
    modelsByProvider.set(route.provider.id, entry);
   }
   const name = route.model.displayName || route.model.id;
   entry.models.set(route.model.routeKey?.label ? `${name} (${route.model.routeKey.label})` : name, modelTone(route.model.id));
  }
  const modelList = [...modelsByProvider.values()].map(({provider, models}) =>
   `<div class="client-provider-models" data-provider-tone="${providerTones.get(provider.id) ?? 0}"><span class="client-provider-name">${esc(provider.name)}</span><ul class="client-provider-model-names" aria-label="${esc(provider.name)}的已配置模型">${[...models].map(([name, tone]) => `<li class="client-model-chip client-capsule" data-model-tone="${tone}">${esc(name)}</li>`).join('')}</ul></div>`
  ).join('');
  return `<article class="client-card" data-client-card="${client}" aria-label="${CLIENT_LABELS[client]}">
   <div class="client-top">${clientLogo(client)}<div class="client-name"><span class="client-heading-chip client-capsule" data-model-tone="${client === 'claude' ? 'peach' : client === 'opencode' ? 'violet' : 'blue'}">${CLIENT_LABELS[client]}${clientUpdateProgress(client,state,esc)}</span><small class="client-version-chip client-capsule">${esc(version)}</small></div>${syncBadge(client)}</div>
   ${update || (locked?'':`<div class="client-update client-update-missing client-update-compact"><div class="client-update-message"><span class="client-update-label client-capsule" data-model-tone="neutral">${detected?.installed === false ? '安装客户端，开始使用你的模型' : '正在检测本机客户端…'}</span></div><div class="client-update-actions"><button type="button" class="text-button" data-action="page" data-page="clients">${detected?.installed === false ? '前往安装' : '管理客户端'} ${icon('arrow')}</button></div></div>`)}
   <dl class="client-body">
    <div class="client-detail"><dt><span class="client-detail-label client-capsule" data-model-tone="violet">${icon('grid')}路由模式</span></dt><dd><span class="client-route-mode client-capsule" data-model-tone="${client === 'opencode' ? 'mint' : config.mode === 'aggregate' ? 'blue' : 'violet'}">${mode}<span class="client-route-chevron" aria-hidden="true"></span></span></dd></div>
    <div class="client-detail client-model-detail"><dt><span class="client-detail-label client-capsule">${icon('layers')}可用模型</span></dt><dd class="client-model-list" aria-label="${esc(CLIENT_LABELS[client])}已配置的供应商和模型">${modelList || '<span class="client-model-empty">尚未选择</span>'}</dd></div>
   </dl>
   <div class="client-card-bottom"><code>/${client === 'opencode' ? 'models' : 'model'}</code><button type="button" class="text-button" data-action="page" data-page="clients" ${locked?'disabled':''}>配置接入 ${icon('arrow')}</button></div>
  </article>`;
 }

 function render() {
  const state = getState();
  const clients = visibleClientIds(state);
  const models = state.providers.filter(provider => provider.enabled !== false).reduce((total, provider) => total + provider.models.filter(model => model.listed !== false).length, 0);
  const synced = clients.filter(client => state.syncStatus[client] && !state.syncStatus[client].dirty).length;
  const requests = state.runtime.requestCount || 0;
  const stats = [
   {label: '供应商', value: state.providers.length, unit: '个', note: '统一管理你的上游渠道', art: 'grid', target: 'providers'},
   {label: '模型广场', value: models, unit: '个', note: '浏览各供应商已收录模型', art: 'cube', target: 'models'},
   {label: '已接入客户端', value: synced, unit: '/ ' + clients.length, note: '显式保存同步，随时可恢复', art: 'person', target: 'clients'},
   {label: '累计请求', value: requests, unit: '次', note: requests ? '与全局日志全部记录一致' : '等待第一个模型请求', art: 'activity', target: 'global-logs'}
  ];
  return `<div class="overview-dashboard">
   <section class="stats" aria-label="工作台概览">${stats.map(stat => `<button type="button" class="stat stat-link" data-action="page" data-page="${stat.target}" ${stat.target==='global-logs'?'data-log-scope="all"':''} aria-label="${stat.label} ${stat.value}${stat.unit}，查看详情"><span class="stat-label">${artwork(stat.art)}<span>${stat.label}</span><span class="stat-arrow">${icon('arrow')}</span></span><span class="stat-value">${stat.value}<small>${stat.unit}</small></span><span class="stat-note">${stat.note}</span></button>`).join('')}</section>
   <section class="overview-tools" aria-labelledby="overview-tools-title"><div class="section-heading"><h2 id="overview-tools-title">客户端</h2><button type="button" class="text-button" data-action="page" data-page="clients">管理接入 ${icon('arrow')}</button></div>
    ${clientUpdateAllView(state, esc, artwork('rocket'))}
    <div class="client-grid">${clients.map(client => clientCard(client, state)).join('')}</div>
   </section>
  </div>`;
 }
 return {render};
}
