import {saveClientRouting} from '../features/clients/client-save-controller.ts';
import {chooseText,messageDialog,toolsDialog} from './maintenance-dialog.ts';
import {routesFor as savedRoutes} from '../core/routing.ts';
import {clientPageMarkupForNavigation} from '../features/clients/client-page-navigation.ts';
import {clientSyncBadge} from '../features/clients/client-sync-badge.ts';
import {createRefreshController,backgroundViewKey} from './refresh-controller.ts';
import {createPointerRenderGate} from './pointer-render-gate.ts';
import {applyPageContext} from './page-context.ts';
import {THEME_PRESETS,applyTheme,currentTheme,normalizeTheme,sameTheme,themeSwatch} from '../core/theme.ts';
import './session-transcript.css';
import {appSidebarVersion,appUpdateBusy,renderAppUpdateNotice} from '../features/settings/app-update-view.ts';
import type {GatewayMethod, MethodResult, AppSnapshot} from "../contracts.ts";
import {eventElement, formField} from "../dom.ts";
import {query, queryAll} from "../dom.ts";
import {createHistorySelects} from './history-select.ts';
const providerSelects=createHistorySelects();
import {mountCodeEditor} from './code-editor.ts';
import {createClientApplicationsView}from'../features/clients/client-applications-view.ts';
import {createClientUpdateController} from '../features/clients/client-update-controller.ts';
import{createModelPlazaView}from'../features/models/model-plaza-view.ts';
import{createSettingsView}from'../features/settings/settings-view.ts';import{createProvidersView}from'../features/providers/providers-view.ts';
import {CLIENT_LABELS,installedClientIds}from'../core/client-registry.ts';
import {mountProviderSorting} from '../features/providers/provider-sorting.ts';
import{createGlobalLogsView}from'../features/logs/global-logs-view.ts';
import {createClientRoutingView}from'../features/clients/client-routing-view.ts';
import {mountActionConfirmation}from'./action-confirmation.ts';
import {createOverviewView} from '../features/workbench/overview-view.ts';
import {createScriptsView}from'../features/scripts/scripts-view.ts';
import {createUsageView}from'../features/usage/usage-view.ts';
import {clientIcon}from'../features/clients/client-icons.ts';
import {createSessionsView}from'../features/sessions/sessions-view.ts';
import {clientReadiness}from'../core/client-readiness.ts';
import {createModelEditor}from'./model-editor.ts';
import { prepareModelLimits, effectiveLimits } from '../core/model-limits.ts';
import { mountReactModules, type ReactModules } from '../app/react-modules.tsx';
const icons={
 'arrow-left':'<path d="M19 12H5m7-7-7 7 7 7"/>',
 'arrow-down':'<path d="M12 5v14m-7-7 7 7 7-7"/>',
 eye:'<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
 'eye-off':'<path d="m3 3 18 18M9.8 5.2A12 12 0 0 1 12 5c6.5 0 10 7 10 7a19 19 0 0 1-3.1 3.8M6.1 6.1A22 22 0 0 0 2 12s3.5 7 10 7a12 12 0 0 0 5.1-1.2M10 10a3 3 0 0 0 4 4"/>',
 link:'<path d="M10 13a5 5 0 0 0 7 .3l3-3a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7-.3l-3 3a5 5 0 0 0 7 7l2-2"/>',
 globe:'<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 9h18M3 15h18"/>',
 save:'<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h12l4 4v12a2 2 0 0 1-2 2Z"/><path d="M7 3v6h10V3M7 21v-8h10v8"/>',
 copy:'<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 8V3H3v13h5"/>',
 expand:'<path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5"/>',
 dashboard:'<rect x="3" y="3" width="7" height="10" rx="1.5"/><rect x="14" y="3" width="7" height="6" rx="1.5"/><rect x="3" y="17" width="7" height="4" rx="1.5"/><rect x="14" y="13" width="7" height="8" rx="1.5"/>',
 providers:'<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v7c0 4 16 4 16 0V5M4 12v7c0 4 16 4 16 0v-7"/>',
 plug:'<path d="M8 3v5m8-5v5M6 8h12v3a6 6 0 0 1-12 0Zm6 9v4M3 8h18"/>',
 history:'<path d="M3 11a9 9 0 1 1 2.5 7M3 4v7h7m2-4v6l4 2"/>',
 code:'<path d="m7 7-5 5 5 5m10-10 5 5-5 5M14 3l-4 18"/>',
 logs:'<path d="M14 3H5v18h14V8Zm0 0v5h5M8 12h8M8 16h8M8 8h2"/>',
 columns:'<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16M15 4v16"/>',
 chart:'<path d="M3 3v18h18M7 16v-5m5 5V7m5 9V4"/>',
 sliders:'<path d="M4 5h5m4 0h7M4 12h9m4 0h3M4 19h2m4 0h10"/><circle cx="11" cy="5" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="8" cy="19" r="2"/>',
 folder:'<path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
 search:'<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
 grid:'<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
 server:'<rect x="3" y="3" width="18" height="7" rx="2"/><rect x="3" y="14" width="18" height="7" rx="2"/><path d="M7 6.5h.01M7 17.5h.01M11 6.5h6M11 17.5h6"/>',
 terminal:'<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 9 3 3-3 3m6 0h4"/>',
 activity:'<path d="M3 12h4l3-8 4 16 3-8h4"/>',
 settings:'<path d="m9 3-.6 2.2-2 .9-2-.7-2 3.4L4 10.5v3L2.4 15l2 3.4 2-.6 2 .9L9 21h4l.6-2.3 2-.9 2 .6 2-3.4-1.5-1.5v-3l1.5-1.7-2-3.4-2 .7-2-.9L13 3Z"/><circle cx="11" cy="12" r="3"/>',
 shield:'<path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6Z"/><path d="m8 12 3 3 5-6"/>',
 power:'<path d="M12 2v9m-5-6a8 8 0 1 0 10 0"/>',
 lock:'<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v2"/>',
 plus:'<path d="M12 5v14M5 12h14"/>',
 arrow:'<path d="M5 12h14m-5-5 5 5-5 5"/>',
 refresh:'<path d="M20 8a8 8 0 0 0-14-3L3 8m0-5v5h5M4 16a8 8 0 0 0 14 3l3-3m0 5v-5h-5"/>',
 x:'<path d="m6 6 12 12M6 18 18 6"/>',
 info:'<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10v.01"/>',
 edit:'<path d="m15 4 5 5M4 20l5-1L21 7a2 2 0 0 0-4-4L5 15Z"/>',
 trash:'<path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/>',
 upload:'<path d="M12 16V3m-5 5 5-5 5 5M4 16v5h16v-5"/>',
 download:'<path d="M12 3v13m-5-5 5 5 5-5M4 16v5h16v-5"/>',
 layers:'<path d="m12 3 10 6-10 6L2 9Zm-10 12 10 6 10-6M2 15l10 6 10-6"/>',
 check:'<path d="m5 12 4 4L19 6"/>',
 palette:'<path d="M12 3a9 9 0 1 0 0 18c1.4 0 2-1 2-2 0-1.5-1-1.7-1-3 0-1.1.9-2 2-2h2.5A3.5 3.5 0 0 0 21 10.5C21 6.4 17 3 12 3Z"/><circle cx="7.5" cy="11.5" r="1"/><circle cx="10" cy="7.5" r="1"/><circle cx="15" cy="7.5" r="1"/>'
};
const icon=name=>`<i>${svg(name)}</i>`;const svg=name=>`<svg viewBox="0 0 24 24" aria-hidden="true">${icons[name]||icons.grid}</svg>`;
function hydrateIcons(){queryAll('[data-icon]').forEach(e=>e.innerHTML=svg(e.dataset.icon));}
const $=query;const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let renderedViewKey='',renderedPage='',sessionsStatusKey='';
let state:AppSnapshot;let page='overview',draft=null,search='',toastTimer,clientSetupTarget=null;const names=CLIENT_LABELS;
const pageNames={sessions:'会话记录',overview:'工作台',providers:'供应商',models:'模型广场',clients:'客户端',statusline:'客户端状态栏',scripts:'自定义脚本',usage:'用量统计','global-logs':'全局日志',settings:'设置与备份'};
function api<K extends GatewayMethod>(method:K,payload?:unknown):Promise<MethodResult<K>> {return window.gateway.invoke(method,payload);}
function toast(text,error=false){const e=$('#toast');e.textContent=text;e.className='show'+(error?' error':'');clearTimeout(toastTimer);toastTimer=setTimeout(()=>e.className='',error?6500:4000);}
async function action(fn){try{return await fn();}catch(e){toast(e.message,true);}}
async function confirmAction(title,text,kind = "confirm"){const answer=await api('confirmAction',{title,text,kind});return!answer.cancelled;}
function showAutoSync(result){const outcomes=result?.autoSync||[];const errors=outcomes.filter(x=>['error','cancelled'].includes(x.status));if(errors.length){toast('接入选择已保存，配置同步未完成：'+errors.map(x=>`${names[x.client]} ${x.error||'已取消'}`).join('；'),true);}else toast(outcomes.length?'已保存并同步 '+outcomes.map(x=>names[x.client]).join('、')+'。'+outcomes.map(x=>x.message||'请重新加载客户端配置').join(' '):'已保存，客户端配置无需更新');}
const sessionsView=createSessionsView({api,esc,icon,toast,onChange:()=>{if(page==='sessions')render();}});
const usageView=createUsageView({api,esc,icon,toast,storage:window.localStorage});
const globalLogsView=createGlobalLogsView({api,esc,icon,toast,getState:()=>state});
const scriptsView=createScriptsView({api,esc,icon,toast,refreshApp:()=>refresh()});
function syncBadge(c){return clientSyncBadge(state,c,esc);}
function clientLogo(c){return `<span class="client-logo ${c}">${clientIcon(c)}</span>`;}
function empty(title,desc,button=false){return `<div class="empty"><div class="empty-art"><img src="/assets/ui/provider-empty.png" alt=""></div><h3>${title}</h3><p>${desc}</p>${button?`<button class="button secondary" data-action="add">${icon('plus')}添加第一个供应商</button>`:''}</div>`;}
function heading(title,desc,buttons=''){return `<div class="page-heading">${title==='客户端'?`<span class="heading-emblem">${icon('plug')}</span>`:''}<div><h1>${title}</h1><p>${desc}</p></div><div class="heading-actions">${buttons}</div></div>`;}
const providersView=createProvidersView({getState:()=>state,esc,icon,heading,empty});
const clientUpdates=createClientUpdateController({getState:()=>state,invoke:api,refresh:()=>refresh(),onChange:()=>render(),onNotice:toast});
const overviewView=createOverviewView({getState:()=>clientUpdates.snapshot(),esc,icon,clientLogo,syncBadge});
function overview(){return overviewView.render();}
function providersPage(){return providersView.render();}
const modelPlazaView=createModelPlazaView({getState:()=>state,esc,icon,heading,storage:window.localStorage,toast});
const clientRouting=createClientRoutingView({getState:()=>state,esc,icon});
const clientApplications=createClientApplicationsView({getState:()=>clientUpdates.snapshot(),esc,icon,routing:clientRouting,syncBadge});
function clientsPage(){return heading('客户端','管理本机客户端的安装、版本与模型接入。')+clientApplications.render();}
const settingsView=createSettingsView({getState:()=>state,esc,heading,names,installedClientIds,icon});
function settingsPage(){return settingsView.render();}
const reactModules:ReactModules=mountReactModules({activePage:page,providerCount:0,menuOrder:undefined},target=>action(()=>navigate(target)));
const providerSorting=mountProviderSorting({root:query('#content')!,getOrder:()=>state.providers.map(provider=>provider.id),save:order=>api('saveProviderOrder',order),onSaved:()=>toast('供应商顺序已保存'),onError:error=>toast(error.message,true),onSettled:()=>refresh(),onCancel:()=>render()});
function renderUpdateNotice(){
 const update=state?.appUpdate,version=$('#app-version');
 if(version){const display=appSidebarVersion(update);version.textContent=display.text;version.title=display.title;version.setAttribute('aria-label',display.title);}
 const slot=$('#app-update-notice');if(!slot)return;
 const html=renderAppUpdateNotice(update,esc,icon);
 slot.innerHTML=html;slot.hidden=!html;
}
// Switching pages paints the target at once from data already in memory; the snapshot and
// page queries then run in the background and repaint only what changed. Waiting for them
// first left the old page on screen (under the new page's styles) for a whole IPC round trip.
function navigate(target){
 if(page===target)return refresh();
 const pageMarkup=clientPageMarkupForNavigation(page,target,{captureDraft:()=>clientRouting.capture(),collapse:()=>clientApplications.leave(),render:clientsPage});
 const content=$('#content');settingsView.captureControls();providersView.captureViewport(content);sessionsView.captureViewport(content);usageView.captureViewport(content);globalLogsView.captureViewport(content);scriptsView.captureViewport(content);modelPlazaView.captureViewport(content);
 // Search conditions belong to one visit: coming back to a page starts from its defaults.
 ({models:()=>modelPlazaView.resetFilters(),'global-logs':()=>globalLogsView.resetFilters(),usage:()=>usageView.resetFilters(),sessions:()=>sessionsView.resetFilters()})[page]?.();
 page=target;applyPageContext(page,{body:document.body,breadcrumb:$('#breadcrumb'),names:pageNames});
 // Start loading first so the immediate paint shows the page's loading state instead of an empty one.
 const pending=refresh();
 if(!renderNow({capture:false}))reactModules.update({activePage:page,providerCount:state?.providers.length??0,menuOrder:state?.menuOrder,...(pageMarkup===undefined?{}:{pageMarkup})});
 $('#content')?.scrollTo({top:0,left:0,behavior:'instant'});
 if(target==='clients')clientRouting.scrollToTop();
 return pending;
}
function renderNow({capture=true}={}){
 if(!state||confirmationUI.isOpen()||sessionsView.isDeleting()||providerSorting.isActive())return false;
 applyPageContext(page,{body:document.body,breadcrumb:$('#breadcrumb'),names:pageNames});
 renderUpdateNotice();
 const gatewayAddress=query('#gateway-address');if(gatewayAddress)gatewayAddress.textContent='本地网关 · 127.0.0.1:'+state.runtime.port;
 // navigate() captures the outgoing page itself; the DOM still shows that page, not this one.
 const content=$('#content');if(capture){settingsView.captureControls();if(page==='clients')clientApplications.capture();clientRouting.capture();providersView.captureViewport(content);sessionsView.captureViewport(content);usageView.captureViewport(content);globalLogsView.captureViewport(content);scriptsView.captureViewport(content);modelPlazaView.captureViewport(content);}
 const toggle=$('#gateway-toggle');toggle.classList.toggle('is-running',state.runtime.running);toggle.classList.toggle('is-stopped',!state.runtime.running);toggle.setAttribute('aria-pressed',String(state.runtime.running));toggle.setAttribute('aria-label',state.runtime.running?'关闭本地网关':'开启本地网关');toggle.title=state.runtime.running?'关闭本地网关':'开启本地网关';
 $('#runtime').className='status-pill'+(state.runtime.running?'':' off');
 $('#runtime').innerHTML=`<span class="dot"></span>${state.runtime.running?'本地网关运行中':'网关已停止'}`;
 const notices=(state.runtime.lastError?`<div class="error-banner">${esc(state.runtime.lastError)}</div>`:'')+(['conflict','cleanup-pending'].includes(state.runtime.storage?.migration?.status)?`<div class="notice" role="status">${esc(state.runtime.storage.migration.message)}（详情见设置与备份）</div>`:'');
 // Session alerts share the bounded header; multiple warnings cannot squeeze the list out of the window.
 const markup=page==='sessions'?sessionsView.render(notices):page==='usage'?usageView.render(state.runtime.usage,notices):page==='global-logs'?globalLogsView.render(state.runtime.usage,notices):notices+({overview,providers:providersPage,models:()=>modelPlazaView.render(),clients:clientsPage,statusline:()=>'',scripts:()=>scriptsView.render(),settings:settingsPage}[page]());
 reactModules.update({activePage:page,providerCount:state.providers.length,menuOrder:state.menuOrder,pageMarkup:markup});
 hydrateIcons();settingsView.restoreControls(content,page==='settings');clientRouting.restore();if(page==='providers')providersView.restoreViewport(content);if(page==='sessions')sessionsView.restoreViewport(content);if(page==='usage')usageView.restoreViewport(content);if(page==='global-logs')globalLogsView.restoreViewport(content);if(page==='scripts')scriptsView.restoreViewport(content);if(page==='models')modelPlazaView.restoreViewport(content);
 renderedPage=page;renderedViewKey=backgroundViewKey(state,page);
 return true;
}
const pointerRenderGate=createPointerRenderGate(()=>{renderNow();});
function render(){pointerRenderGate.request();}
const refreshController=createRefreshController({refresh:refreshCurrent,onError:error=>toast(error.message,true),isHidden:()=>document.hidden});
function refresh(options={}){return refreshController.run(options);}
async function refreshCurrent({live=false}={}){
 // Page data does not depend on the snapshot, so an explicit refresh loads both at once.
 const target=page,early=live?null:target==='usage'?usageView.refresh({live:true}):target==='global-logs'?globalLogsView.refresh({live}):null;
 const next=await api('snapshot');state=next;renderUpdateNotice();
 // The saved theme wins unless a change made here is still being saved.
 if(!themeSaving&&next.theme?.preset){const saved=normalizeTheme(next.theme);if(!sameTheme(saved,currentTheme()))applyTheme(saved);}
 if(target!==page)return;
 if(live&&document.hidden){refreshController.notify();return;}
 const key=backgroundViewKey(state,target);
 const needsRender=!live||renderedPage!==target||key!==renderedViewKey||['usage','global-logs','scripts'].includes(target);
 if(!needsRender)return;
 if(target==='sessions'){
  const statusKey=JSON.stringify(state.sessionStatus);
  if(!live||statusKey!==sessionsStatusKey){await sessionsView.refresh();sessionsStatusKey=statusKey;}
 }
 if(target==='usage')await (early||usageView.refresh({live:true}));
 if(target==='global-logs')await (early||globalLogsView.refresh({live}));
 if(target==='scripts')await scriptsView.refresh(state.providers,{live:true});
 if(target!==page)return;
 if(!$('#provider-dialog').open&&!(page==='settings'&&['gateway-port','network-mode','network-mode-trigger','network-proxy','github-update-token','theme-hue','theme-sat'].includes((document.activeElement as HTMLElement)?.id)))render();
}
let themeSaving=0;
async function saveTheme(value){const theme=applyTheme(value);themeSaving++;try{await api('saveTheme',theme);}finally{themeSaving--;}return theme;}
function customTheme(){return {preset:'custom',hue:Number((document.getElementById('theme-hue') as HTMLInputElement).value),saturation:Number((document.getElementById('theme-sat') as HTMLInputElement).value)};}
function openProvider(id: string = undefined,client='codex',chooseModels=false){clientSetupTarget=chooseModels?client:null;draft=id?structuredClone(state.providers.find(p=>p.id===id)):{name:'',kind:'custom',baseUrl:'',authMode:'bearer',protocols:['responses','messages','chat'],models:[],enabled:true,keyCount:0};draft.models=draft.models.map(prepareModelLimits);const f=$('#provider-form');providerSelects.reset();f.reset();formField(f,"name").value=draft.name;formField(f,"baseUrl").value=draft.baseUrl;formField(f,"authMode").value=draft.authMode;for(const p of ['responses','messages','chat'])formField(f,p).checked=draft.protocols.includes(p);resetProviderKey();renderSavedProviderKeys();query('#provider-api-key').placeholder=draft.keyCount?'输入要追加的新 API Key（可留空）':'sk-…（仅在本机加密保存）';updateProviderKeyCount();$('#provider-title').textContent=id?'编辑供应商':'添加供应商';$('#form-error').textContent='';modelEditor.load();$('#provider-dialog').showModal();providerSelects.restore(f,'provider');hydrateIcons();formField(f,'name').focus({preventScroll:true});f.querySelector<HTMLElement>('.dialog-scroll').scrollTo({top:0,left:0,behavior:'instant'});$('#provider-dialog').scrollTop=0;if(chooseModels&&id)action(()=>modelEditor.openPicker());}
const MAX_PROVIDER_KEYS=20;
const keyToggle=(label='显示 API Key')=>`<button type="button" class="provider-key-toggle" data-provider-key-toggle aria-label="${label}" aria-pressed="false" title="${label}">${icon('eye')}</button>`;
const keyLabelInput=(value='')=>`<input class="provider-key-label" data-key-label type="text" value="${esc(value)}" maxlength="60" aria-label="Key 标识" placeholder="标识，如 github">`;
function savedProviderKeyRows(){return Array.from(queryAll('[data-saved-key]')) as HTMLElement[];}
// Saved keys stay encrypted in the backend: each row only carries its position and loads the value when revealed.
function renderSavedProviderKeys(){const list=query('#provider-key-list'),first=list.querySelector('.provider-key-row'),count=Number(draft?.keyCount??(draft?.hasKey?1:0));for(let index=0;index<count;index++){const row=document.createElement('div'),label=`已保存的第 ${index+1} 个 API Key`;row.className='provider-key-row';row.dataset.savedKey=String(index);row.innerHTML=`${keyLabelInput(draft.keyRefs?.[index]?.label||'')}<span class="provider-key-field"><input name="key" data-saved-key-input type="password" readonly autocomplete="off" spellcheck="false" aria-label="${label}" placeholder="${label}（点击右侧图标查看）">${keyToggle()}</span><button type="button" class="icon-button provider-key-remove" data-remove-provider-key aria-label="移除${label}" title="移除这个已保存的 API Key，保存供应商后生效">${icon('x')}</button>`;list.insertBefore(row,first);}}
function updateProviderKeyCount(){const saved=savedProviderKeyRows().length,inputs=Array.from(queryAll('[data-provider-key]')),entered=inputs.filter(input=>input.value.trim()).length,total=saved+entered;query('#provider-key-count').textContent=draft?.id?`保留已保存 ${saved} 个，新增 ${entered} 个（共 ${total}/${MAX_PROVIDER_KEYS}）`:`${entered}/${MAX_PROVIDER_KEYS} 个 API Key`;query('#add-provider-key').disabled=saved+inputs.length>=MAX_PROVIDER_KEYS;inputs.forEach(input=>{input.disabled=saved>=MAX_PROVIDER_KEYS;});}
function setProviderKeyVisible(button:HTMLElement,input:HTMLInputElement,show:boolean){input.type=show?'text':'password';const label=show?'隐藏 API Key':'显示 API Key';button.setAttribute('aria-pressed',String(show));button.setAttribute('aria-label',label);button.title=label;button.innerHTML=icon(show?'eye-off':'eye');}
function resetProviderKey(){const first=query('#provider-api-key');queryAll('#provider-key-list .provider-key-row').forEach(row=>{if(!row.contains(first))row.remove();});first.value='';first.closest('.provider-key-row').querySelector<HTMLInputElement>('[data-key-label]').value='';first.disabled=false;setProviderKeyVisible(query('#provider-key-toggle'),first,false);}
$('#provider-dialog').addEventListener('close',resetProviderKey);
query('#add-provider-key').addEventListener('click',()=>{const list=query('#provider-key-list');if(savedProviderKeyRows().length+list.querySelectorAll('[data-provider-key]').length>=MAX_PROVIDER_KEYS){query('#form-error').textContent=`同一供应商最多添加${MAX_PROVIDER_KEYS}个 API Key`;return;}const row=document.createElement('div');row.className='provider-key-row';row.innerHTML=`${keyLabelInput()}<span class="provider-key-field"><input name="key" data-provider-key type="password" autocomplete="new-password" spellcheck="false" aria-label="要追加的 API Key" placeholder="输入要追加的 API Key">${keyToggle()}</span><button type="button" class="icon-button provider-key-remove" data-remove-provider-key aria-label="移除这行 API Key" title="移除这行 API Key">${icon('x')}</button>`;list.append(row);updateProviderKeyCount();row.querySelector<HTMLInputElement>('[data-provider-key]').focus();});
query('#provider-key-list').addEventListener('input',updateProviderKeyCount);
query('#provider-key-list').addEventListener('click',event=>{const button=eventElement(event)?.closest<HTMLButtonElement>('button');if(!button)return;const row=button.closest<HTMLElement>('.provider-key-row');if(button.hasAttribute('data-remove-provider-key')){row?.remove();updateProviderKeyCount();return;}if(!button.hasAttribute('data-provider-key-toggle'))return;const input=row?.querySelector<HTMLInputElement>('[data-provider-key],[data-saved-key-input]');if(!input)return;const show=input.type==='password',owner=draft,saved=row.dataset.savedKey;if(!show||saved===undefined||input.value){setProviderKeyVisible(button,input,show);return;}action(async()=>{button.disabled=true;try{const result=await api('getProviderKey',{id:owner.id,index:Number(saved)});if(draft!==owner||!row.isConnected)return;input.value=result.key;setProviderKeyVisible(button,input,true);}finally{button.disabled=false;}});});
// One label wraps the whole key list; without this a click on the counter, the help text or a gap would move focus to the first row.
query('#provider-key-list').closest('label')?.addEventListener('click',event=>{if(!eventElement(event)?.closest('input,button'))event.preventDefault();});
function readDraft(){const f=$('#provider-form'),fresh=Array.from(queryAll('[data-provider-key]')).filter(input=>input.value.trim());return {...draft,name:formField(f,"name").value,baseUrl:formField(f,"baseUrl").value,keys:fresh.map(input=>input.value.trim()),newKeyLabels:fresh.map(input=>input.closest('.provider-key-row').querySelector<HTMLInputElement>('[data-key-label]').value.trim()),savedKeyLabels:Object.fromEntries(savedProviderKeyRows().map(row=>[row.dataset.savedKey,row.querySelector<HTMLInputElement>('[data-key-label]').value.trim()])),savedKeyIds:Object.fromEntries(savedProviderKeyRows().filter(row=>draft.keyRefs?.[Number(row.dataset.savedKey)]).map(row=>[row.dataset.savedKey,draft.keyRefs[Number(row.dataset.savedKey)].id])),...(draft?.id?{keepKeys:savedProviderKeyRows().map(row=>Number(row.dataset.savedKey))}:{}),authMode:formField(f,"authMode").value,protocols:['responses','messages','chat'].filter(p=>formField(f,p).checked)};}
async function updateClient(c,patch){const r=await api('setClient',{client:c,...state.clients[c],...patch});await refresh();showAutoSync(r);}
async function doSync(c){const r=await api('sync',c);if(r.cancelled)return;toast(r.message);await refresh();}
async function restore(c){if(!await confirmAction(`恢复 ${names[c]} 原配置？`,'恢复首次接管前的网关受管字段，保留后来修改的其他设置。遇到受管字段冲突会再次确认。'))return;const result=await api('restore',c);if(result.cancelled)return;toast(result.message||'原配置已恢复，请重启客户端');await refresh();}
document.addEventListener('click',e=>{const b=eventElement(e)?.closest<HTMLButtonElement>('[data-action]');if(!b||b.disabled)return;action(async()=>{switch(b.dataset.action){
 case 'page':if(b.dataset.logScope==='all')globalLogsView.resetFilters();await navigate(b.dataset.page);break;
 case 'provider-first':providersView.goToPage(1);render();break;
 case 'provider-prev':providersView.movePage(-1);render();break;
 case 'provider-page':providersView.goToPage(Number(b.dataset.providerPageNum));render();break;
 case 'provider-next':providersView.movePage(1);render();break;
 case 'provider-last':providersView.goToPage(Number.MAX_SAFE_INTEGER);render();break;
 case 'test-provider':case 'test-providers':{const ids=b.dataset.action==='test-provider'?[b.dataset.id]:providersView.selection();b.disabled=true;const result=await api('checkProviders',ids);await refresh();const succeeded=result.filter(item=>item.status==='success').length,failed=result.filter(item=>item.status==='error').length;toast('连通性测试完成：可达 '+succeeded+' 个'+(failed?'，无法连通 '+failed+' 个':''),!!failed);break;}
 case 'menu-up':settingsView.move(b.dataset.menuId,-1);render();break;case 'menu-down':settingsView.move(b.dataset.menuId,1);render();break;case 'menu-default':settingsView.reset();render();break;
 case 'save-menu-order':await api('saveMenuOrder',settingsView.payload());settingsView.saved();await refresh();toast('菜单顺序已保存');break;
 case 'save-gateway-port':{const port=$('#gateway-port').value;settingsView.setPort(port);settingsView.setSaving(true);render();try{const result=await api('saveGatewayPort',port);settingsView.portSaved();await refresh();const errors=(result.autoSync||[]).filter(item=>['error','cancelled'].includes(item.status));toast(result.running===false?'端口已保存，恢复网关时生效':'网关端口 '+result.port+' 已立即生效，无需重启网关'+(errors.length?'；部分客户端尚未同步，请在客户端页重试':result.autoSync?.length?'；请重启已接入的 CLI 读取新地址':''),!!errors.length);}finally{settingsView.setSaving(false);await refresh();}break;}
 case 'save-network-settings':{const mode=($('#network-mode') as HTMLSelectElement).value;settingsView.setNetworkMode(mode);settingsView.setProxy(($('#network-proxy') as HTMLInputElement).value);const result=await api('saveNetworkSettings',settingsView.networkPayload());settingsView.networkSaved();await refresh();toast(result.saved?'网络设置已保存，后续请求立即使用':'网络设置保存失败',!result.saved);break;}
 case 'save-app-update-settings':case 'clear-app-update-token':{
  if(settingsView.isUpdateTokenSaving())break;
  const clear=b.dataset.action==='clear-app-update-token';
  settingsView.setGithubToken(($('#github-update-token') as HTMLInputElement).value);
  const token=settingsView.updateToken();
  settingsView.setUpdateTokenSaving(true);render();
  try{
   const result=await api('saveAppUpdateSettings',clear?{clearToken:true}:{token});
   if(!result.saved)throw new Error(clear?'更新凭据清除失败':'更新凭据保存失败');
   if(clear)settingsView.clearUpdateToken();else settingsView.updateTokenSaved();
   toast(clear?'更新凭据已清除':token.trim()?'更新凭据已加密保存，正在重新检查更新':'已保留原更新凭据');
  }finally{settingsView.setUpdateTokenSaving(false);await refresh();}
  break;
 }
 case 'check-app-update':{const result=await api('checkAppUpdate');await refresh();toast(result.started?'正在检查 GitHub 新版本':'更新检查或安装正在进行，请稍候');break;}
 case 'dismiss-app-update':await api('dismissAppUpdate');await refresh();break;
 case 'install-app-update':{if(appUpdateBusy(state.appUpdate))break;state.appUpdate={...state.appUpdate,status:'downloading',downloaded:0,progress:0,total:0,retrying:false,attempt:1,error:''};render();try{await api('installAppUpdate');}finally{await refresh();}break;}
 case 'theme-preset':{const preset=THEME_PRESETS.find(item=>item.id===b.dataset.themeId);if(!preset)break;const pending=saveTheme({preset:preset.id});render();await pending;toast('主题已切换为「'+preset.label+'」');break;}
 case 'add':openProvider();break;
 case 'edit':openProvider(b.dataset.id);break;
 case 'client-models':await navigate('clients');break;
 case 'start-gateway':if(!state.runtime.running)await api('toggleGateway');await refresh();break;
 case 'enable':{const p=state.providers.find(p=>p.id===b.dataset.id);const r=await api('saveProvider',{...p,enabled:!p.enabled});await refresh();showAutoSync(r);break;}
 case 'delete':case 'delete-providers':{b.disabled=true;try{const batch=b.dataset.action==='delete-providers',r=await api(batch?'deleteProviders':'deleteProvider',batch?providersView.selection():b.dataset.id);if(!r.cancelled){await refresh();showAutoSync(r);}}finally{if(b.isConnected)b.disabled=false;}}break;
 case 'mode':clientRouting.mode(b.dataset.client,b.dataset.mode);render();break;
 case 'discard-routing':clientRouting.discard(b.dataset.client);render();break;
 case 'preview-routing':{const r=await api('previewClient',clientRouting.payload(b.dataset.client));messageDialog('受管配置差异',r.changes?.join('\n')||'没有需要写入的字段。');break;}
 case 'inspect-routing':{const client=b.dataset.client,rows=savedRoutes(state,client);if(!rows.length){toast('请先保存此客户端的模型配置');break;}const {d,body,footer}=toolsDialog('实际模型路由');const select=document.createElement('select');select.setAttribute('aria-label','已保存的模型路由');for(const r of rows) select.add(new Option(r.label,r.id));select.value=rows.find(row=>row.id===state.clients[client].defaultModel)?.id||rows[0].id;const output=document.createElement('p');const test=document.createElement('button');test.className='button primary small';test.textContent='验证一次（可能计费）';body.append(select,output);footer.append(test);let serial=0;const info=async()=>{const seq=++serial;test.disabled=true;try{const r=await api('routeInfo',{client,route:select.value});if(seq!==serial||!d.open)return;output.textContent=r.message+'\n最近真实请求：'+(r.last?new Date(r.last.startedAt).toLocaleString()+' · '+r.last.outcome+' · HTTP '+r.last.status:'暂无同一路由记录');test.disabled=false;}catch(e){if(seq===serial)output.textContent=e.message;}};select.onchange=()=>void info();test.onclick=()=>void action(async()=>{const route=select.value;select.disabled=test.disabled=true;try{if(!await confirmAction('发送一次真实模型测试？','固定此路由发送一条最多请求 16 个输出 Token 的消息，可能计费。'))return;const r=await api('testRoute',{client,route,confirmed:true});output.textContent=r.message+'\n'+(r.ok?'验证通过':'未验证通过')+' · HTTP '+(r.status||'—')+'\n请求 ID：'+(r.requestId||'—');}finally{select.disabled=test.disabled=false;}});await info();break;}
 case 'preset-save':case 'preset-apply':case 'preset-delete':{const op=b.dataset.action.slice(7),options=state.routingPresetNames||[];if(op!=='save'&&!options.length){toast('暂无已保存的路由预设');break;}const name=await chooseText(op==='save'?'保存当前路由预设':op==='apply'?'选择要应用的路由预设':'删除路由预设',op==='save'?null:options);if(!name)break;if(op!=='save'&&!await confirmAction(op==='apply'?'应用这组客户端路由？':'删除此预设？',name))break;const r=await api('routingPreset',{op,name});await refresh();if(op==='apply')showAutoSync(r);else toast(op==='save'?'路由预设已保存':'预设已删除');break;}
 case 'archive-export':case 'archive-restore':{const restore=b.dataset.action==='archive-restore';if(state.runtime.running&&!restore){toast('请先暂停网关再备份，以取得一致的用量快照',true);break;}const password=await chooseText(restore?'输入备份密码':'设置备份密码（至少 12 个字符）',null,true);if(!password)break;if(!restore&&password!==await chooseText('再次输入备份密码',null,true)){toast('两次密码不一致，未创建备份',true);break;}const r=await api('profileArchive',{op:restore?'restore':'export',password});if(r.message)messageDialog(restore?'已验证恢复副本':'备份完成',r.message);break;}
 case 'save-routing':{b.disabled=true;try{await saveClientRouting(b.dataset.client,{api,routing:clientRouting,applications:clientApplications,refresh,showResult:showAutoSync,scrollToTop:()=>{if(page==='clients')clientRouting.scrollToTop();}});}finally{if(b.isConnected)b.disabled=false;}break;}
 case 'sync':await doSync(b.dataset.client);break;
 case 'restore':await restore(b.dataset.client);break;
 case 'toggle-client-config':clientApplications.toggle(b.dataset.client);break;
 case 'install-client':{const r=await api('installClient',b.dataset.client);if(!r.cancelled)toast(`已安装 ${names[b.dataset.client]} ${r.version}`);await refresh();break;}
 case 'uninstall-client':{const r=await api('uninstallClient',b.dataset.client);if(!r.cancelled)toast(r.remainingPath?'已卸载所选位置，检测到另一处安装':'已卸载 '+names[b.dataset.client]);await refresh();break;}
 case 'update-client':await clientUpdates.run(b.dataset.client);break;
 case 'update-all-clients':await clientUpdates.run();break;
 case 'client-error-details':await api('showClientErrorDetails',b.dataset.client);break;
 case 'check-updates':await clientUpdates.check();break;

 case 'import-legacy':{const result=await api('importLegacyData');if(!result.cancelled){toast(result.message||'旧数据导入完成');await refresh();}break;}
 case 'open-data':await api('openData');break;
 case 'import':{const r=await api('importProviders');if(r.count)toast(`已导入 ${r.count} 个供应商`);await refresh();break;}
 case 'export':{const r=await api('exportProviders');if(!r.cancelled)toast('供应商模板已导出，不包含 Key');break;}
 }});});
$('#content').addEventListener('click',e=>{if(page==='sessions'&&(eventElement(e)?.closest<HTMLElement>('[data-transcript-action]')||eventElement(e)?.closest<HTMLElement>('[data-session-action]')||eventElement(e)?.closest<HTMLElement>('[data-session-directory]')))action(async()=>{try{await sessionsView.handle(e.target);}finally{if(page==='sessions')render();}});});
$('#content').addEventListener('submit',e=>{if(eventElement(e)?.id==='plaza-filter-form'){e.preventDefault();modelPlazaView.search(eventElement(e)?.querySelector<HTMLInputElement>('#plaza-search').value);render();return;}if(eventElement(e)?.id!=='global-log-filter-form')return;e.preventDefault();action(async()=>{const pending=globalLogsView.search(eventElement(e)?.querySelector<HTMLInputElement>('#global-log-search').value);render();await pending;render();});});
$('#content').addEventListener('click',e=>{const button=page==='global-logs'&&eventElement(e)?.closest<HTMLElement>('[data-global-action]');if(!button)return;if(button.dataset.globalAction==='advanced'){void globalLogsView.handle(e.target,e);return;}action(async()=>{const pending=globalLogsView.handle(e.target,e);render();if(await pending)render();});});
document.addEventListener('pointerdown',e=>{if(page==='usage')usageView.dismissColumns(e.target,$('#content'));if(page==='models')modelPlazaView.dismissColumns(e.target,$('#content'));});
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&((page==='usage'&&usageView.escapeColumns())||(page==='models'&&modelPlazaView.escapeColumns()))){e.preventDefault();render();}});
$('#content').addEventListener('click',e=>{if(page==='usage'&&eventElement(e)?.closest<HTMLElement>('[data-usage-action]'))action(async()=>{const pending=usageView.handle(e.target);render();if(await pending)render();});});
$('#content').addEventListener('click',e=>{if(page==='scripts'&&eventElement(e)?.closest<HTMLElement>('[data-script-action]'))action(async()=>{if(await scriptsView.handle(e.target))render();});});
$('#gateway-toggle').onclick=()=>action(async()=>{const result=await api('toggleGateway');await refresh();if((result.autoSync||[]).some(x=>['error','cancelled'].includes(x.status)))showAutoSync(result);else toast(result.message);});
$('#content').addEventListener('change',e=>action(async()=>{const t=eventElement(e) as HTMLInputElement;if(page==='models'&&modelPlazaView.change(t)){render();return;}if(page==='global-logs'){if(t.id==='global-log-search')return;const pending=globalLogsView.change(t);render();if(await pending)render();return;}if(page==='scripts'){if(await scriptsView.change(t))render();return;}if(page==='usage'){const pending=usageView.change(t);render();if(await pending)render();return;}if(page==='sessions'&&sessionsView.filter(t)){render();return;}if(page==='clients'&&clientRouting.change(t)){render();return;}if(page==='providers'&&providersView.change(t)){render();return;}if(page==='settings'&&['theme-hue','theme-sat'].includes(t.id)){await saveTheme(customTheme());render();return;}if(page==='settings'&&t.id==='network-mode'){settingsView.setNetworkMode(t.value);render();return;}if(page==='settings'&&t.id==='network-proxy'){settingsView.setProxy(t.value);return;}if(page==='settings'&&t.id==='github-update-token'){settingsView.setGithubToken(t.value);return;}if(t.id==='autostart'){try{await api('setAutostart',t.checked);}finally{await refresh();}}}));
$('#content').addEventListener('input',e=>{if(['theme-hue','theme-sat'].includes(eventElement(e)?.id)){const theme=applyTheme(customTheme()),preview=document.querySelector<HTMLElement>('.theme-custom-preview');if(preview)preview.style.background=themeSwatch(theme);return;}if(page==='clients'&&clientRouting.input(eventElement(e))){render();return;}if(page==='sessions'&&['session-search','transcript-search'].includes(eventElement(e)?.id)){const id=eventElement(e).id,pos=(eventElement(e) as HTMLInputElement)?.selectionStart;sessionsView.filter(e.target);render();const input=(query('#'+id) as HTMLInputElement);input.focus();input.setSelectionRange(pos,pos);return;}if(eventElement(e)?.id==='gateway-port'){settingsView.setPort((eventElement(e) as HTMLInputElement)?.value);return;}if(eventElement(e)?.id==='network-proxy'){settingsView.setProxy((eventElement(e) as HTMLInputElement)?.value);return;}if(eventElement(e)?.id==='github-update-token'){settingsView.setGithubToken((eventElement(e) as HTMLInputElement)?.value);return;}if(eventElement(e)?.id==='provider-search'){providersView.search((eventElement(e) as HTMLInputElement)?.value);const start=(eventElement(e) as HTMLInputElement)?.selectionStart;render();$('#provider-search').focus();$('#provider-search').setSelectionRange(start,start);}});
function closeProvider(){modelEditor.close();$('#provider-dialog').close();draft=null;clientSetupTarget=null;refresh().catch(e=>toast(e.message,true));}
$('#close-dialog').onclick=closeProvider;$('#cancel-dialog').onclick=closeProvider;$('#provider-dialog').addEventListener('cancel',()=>{modelEditor.close();draft=null;setTimeout(()=>refresh(),0);});
const modelEditor=createModelEditor({getDraft:()=>draft,getState:()=>state,readDraft,api,toast,confirmAction,esc,icon});
$('#provider-form').onsubmit=async e=>{e.preventDefault();$('#save-provider').disabled=true;$('#form-error').textContent='';try{const result=await api('saveProvider',readDraft());closeProvider();await refresh();showAutoSync(result);}catch(e){$('#form-error').textContent=e.message;}finally{$('#save-provider').disabled=false;}};
window.gateway.onChange(()=>refreshController.notify());
document.addEventListener('visibilitychange',()=>refreshController.visibilityChanged());
document.addEventListener('pointerdown',event=>pointerRenderGate.pointerDown(event.pointerId),true);
window.addEventListener('pointerup',event=>pointerRenderGate.pointerUp(event.pointerId),true);
window.addEventListener('pointercancel',event=>pointerRenderGate.pointerUp(event.pointerId),true);
window.addEventListener('blur',()=>pointerRenderGate.cancelAll());
window.addEventListener('pagehide',()=>refreshController.dispose());
$('#content').addEventListener('toggle',event=>{if(page==='sessions')sessionsView.toggle(event.target);},true);
const confirmationUI=mountActionConfirmation({onClosed:()=>{render();refresh().catch(e=>toast(e.message,true));}});
scriptsView.initEditor();mountCodeEditor({confirmAction,toast});hydrateIcons();refresh().catch(e=>toast(e.message,true));

let draggedMenu=null;$('#content').addEventListener('dragstart',event=>{const item=eventElement(event)?.closest<HTMLElement>('[data-menu-item]');if(item){draggedMenu=item.dataset.menuItem;event.dataTransfer.effectAllowed='move';event.dataTransfer.setData('text/plain',draggedMenu);}});$('#content').addEventListener('dragover',event=>{if(draggedMenu&&eventElement(event)?.closest<HTMLElement>('[data-menu-item]'))event.preventDefault();});$('#content').addEventListener('drop',event=>{const item=eventElement(event)?.closest<HTMLElement>('[data-menu-item]');if(item&&draggedMenu){event.preventDefault();settingsView.drop(draggedMenu,item.dataset.menuItem);draggedMenu=null;render();}});$('#content').addEventListener('dragend',()=>draggedMenu=null);

$('#content').addEventListener('click',event=>{if(page==='models'&&modelPlazaView.handle(event.target))render();});

$('#content').addEventListener('click',event=>{if(page==='clients'&&clientRouting.handle(event.target))render();});
