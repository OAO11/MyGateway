import {createHistorySelects} from '../../renderer/history-select.ts';
import {renderAppUpdateProgress} from './app-update-view.ts';
import {MENU_ITEMS,normalizeMenuOrder} from '../../core/preferences.ts';

const menuIcons={overview:'dashboard',providers:'providers',models:'layers',clients:'plug','global-logs':'logs',sessions:'history',scripts:'code',usage:'chart',settings:'sliders'};
const menuColors={overview:'blue',providers:'purple',models:'green',clients:'orange','global-logs':'cyan',sessions:'purple',scripts:'green',usage:'blue',settings:'purple'};
const saveIcon='<i aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 3h12l4 4v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z"/><path d="M7 3v6h10V3M7 21v-8h10v8M14 4v3"/></svg></i>';
const dragIcon='<svg viewBox="0 0 12 20" aria-hidden="true"><g fill="currentColor"><circle cx="3" cy="4" r="1.6"/><circle cx="9" cy="4" r="1.6"/><circle cx="3" cy="10" r="1.6"/><circle cx="9" cy="10" r="1.6"/><circle cx="3" cy="16" r="1.6"/><circle cx="9" cy="16" r="1.6"/></g></svg>';
const arrowIcon=direction=>'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+(direction==='up'?'M12 19V5m-5 5 5-5 5 5':'M12 5v14m-5-5 5 5 5-5')+'"/></svg>';

export function createSettingsView({getState,esc,heading,names,visibleClientIds,icon=(name?:string)=>''}) {
 const selects=createHistorySelects();
 let menuDraft=null,portDraft=null,networkModeDraft=null,proxyDraft=null,githubTokenDraft=null,saving=false,updateTokenSaving=false;
 const order=()=>menuDraft||normalizeMenuOrder(getState().menuOrder);
 function move(id,direction) {
  const items=[...order()],index=items.indexOf(id),target=index+direction;
  if(index<0||target<0||target>=items.length)return;
  [items[index],items[target]]=[items[target],items[index]];menuDraft=items;
 }
 function render() {
  const state=getState(),migration=state.runtime.storage?.migration,network=state.network||{mode:'system',proxyUrl:''},update=state.appUpdate||{status:'idle',available:false,showNotice:false,supported:true,currentVersion:'',latestVersion:'',error:'',progress:0,downloaded:0,total:0};
  const networkMode=networkModeDraft??network.mode, proxy=proxyDraft??network.proxyUrl;
  const updateBusy=['checking','downloading','verifying','installing'].includes(update.status);
  const updateTokenLocked=updateTokenSaving||['downloading','verifying','installing'].includes(update.status);
  const updateTokenNote=updateTokenSaving?'正在保存凭据…':state.appUpdates?.hasToken?'更新凭据已加密保存。留空保存不会更换凭据。':'尚未保存更新凭据。粘贴 Token 后请点击保存凭据。';
  const updateAction=updateBusy?(update.status==='checking'?'检查中…':update.status==='downloading'?'下载中…':update.status==='verifying'?'校验中…':'正在安装…'):'检查更新';
  const updateMessage=!update.supported?'当前运行目录不是 Setup 安装版，自动更新需要安装包写入当前安装目录。':update.status==='checking'?'正在检查 GitHub 新版本…':update.status==='available'&&update.available?'发现新版本 v'+esc(update.latestVersion)+(update.packageKind==='program'?'，将下载小型程序更新包，自动重启后生效。':'，此版本需安装完整 Setup 更新运行库。')+'现有数据会保留。':update.status==='current'?'当前已是最新版本。':['downloading','verifying','installing'].includes(update.status)?'更新只替换程序文件，现有数据会保留。':update.error?esc(update.error):update.checkedAt?'上次检查：'+esc(update.checkedAt):'启动后及运行期间每 5 分钟自动检查新版本。';
  const warning=migration&&['conflict','cleanup-pending'].includes(migration.status)?'<p class="storage-status warn">'+esc(migration.message)+'</p>':'';
  const items=order();
  const menuRows=items.map((id,index)=>{
   const label=MENU_ITEMS.find(item=>item.id===id).label;
   return '<div class="menu-sort-row" draggable="true" data-menu-item="'+id+'"><span class="menu-drag" aria-hidden="true">'+dragIcon+'</span><span class="menu-item-emblem" data-menu-color="'+menuColors[id]+'">'+icon(menuIcons[id])+'</span><strong>'+label+'</strong><div class="menu-sort-controls"><button type="button" class="icon-button" data-action="menu-up" data-menu-id="'+id+'" aria-label="上移'+label+'" '+(index?'':'disabled')+'>'+arrowIcon('up')+'</button><button type="button" class="icon-button" data-action="menu-down" data-menu-id="'+id+'" aria-label="下移'+label+'" '+(index===items.length-1?'disabled':'')+'>'+arrowIcon('down')+'</button></div></div>';
  }).join('');
  const backupRows=visibleClientIds(state).map(client=>{
   const hasBackup=state.backups.some(item=>item.client===client);
   return '<div class="settings-row"><div><h3>'+esc(names[client])+'</h3><p>'+(hasBackup?'已加密备份接管前配置。':'尚未接管，没有修改客户端文件。')+'</p></div><button class="button secondary small" data-action="restore" data-client="'+esc(client)+'" '+(hasBackup?'':'disabled')+'>恢复原配置</button></div>';
  }).join('');
  return heading('设置与备份','管理网关端口、菜单顺序和本地配置。')+
   '<section class="panel settings-panel settings-gateway-panel" aria-label="网关设置"><div class="panel-head"><h3><span class="settings-emblem">'+icon('globe')+'</span>网关</h3><span class="badge settings-running '+(state.runtime.running?'ready':'disabled')+'">'+icon(state.runtime.running?'check':'power')+(state.runtime.running?'运行中':'已停止')+'</span></div><div class="settings-row gateway-port-row"><div class="gateway-port-description"><h3>监听端口</h3><p>本地地址 <code>http://127.0.0.1:'+state.runtime.port+'</code>。修改并保存后立即生效，无需重启网关。保存时同步已接入客户端；已运行的 CLI 需重启以读取新地址。</p></div><div class="port-controls"><input id="gateway-port" type="number" min="1" max="65535" step="1" aria-label="网关端口" value="'+esc(portDraft??state.runtime.port)+'" '+(saving?'disabled':'')+'><button class="button primary small" data-action="save-gateway-port" '+(saving?'disabled':'')+'>'+saveIcon+(saving?'正在保存…':'保存端口并同步')+'</button></div></div></section>'+
   '<section class="panel settings-panel settings-network-panel" aria-label="网络与更新"><div class="panel-head"><h3><span class="settings-emblem">'+icon('link')+'</span>网络与更新</h3><span class="stat-note">上游请求和版本检查使用同一网络设置</span></div><div class="settings-row"><div><h3>本地代理地址</h3><p>用于模型获取、供应商测速、网关转发和 GitHub 更新。跟随系统会优先读取环境代理，并在 Windows 上读取系统代理。</p></div><div class="settings-control-stack network-address-controls"><select id="network-mode" data-history-select class="settings-select" aria-label="代理模式"><option value="system" '+(networkMode==='system'?'selected':'')+'>跟随系统代理</option><option value="manual" '+(networkMode==='manual'?'selected':'')+'>手动代理</option><option value="direct" '+(networkMode==='direct'?'selected':'')+'>直连</option></select><input id="network-proxy" aria-label="本地代理地址" class="settings-text-input" type="text" placeholder="例如 http://127.0.0.1:7897" value="'+esc(proxy)+'" '+(networkMode==='manual'?'':'disabled')+'><button class="button primary small" data-action="save-network-settings">'+saveIcon+'保存网络设置</button></div></div><div class="settings-row"><div><h3>GitHub 更新凭据</h3><p>当前仓库为私有仓库。填写具有该仓库 Contents 读取权限的 Token 后，才能自动读取 Releases；凭据只在本机加密保存，保存后自动检查更新。</p><p role="status" aria-live="polite">'+updateTokenNote+'</p></div><div class="settings-control-stack"><input id="github-update-token" class="settings-text-input" type="password" placeholder="'+(state.appUpdates?.hasToken?'已保存，留空不更换':'粘贴 GitHub Token')+'" value="'+esc(githubTokenDraft??'')+'" '+(updateTokenLocked?'disabled':'')+'><div class="settings-inline-actions"><button class="button primary small" data-action="save-app-update-settings" '+(updateTokenLocked?'disabled':'')+'>'+saveIcon+(updateTokenSaving?'保存中…':'保存凭据')+'</button><button class="button secondary small" data-action="clear-app-update-token" '+(state.appUpdates?.hasToken&&!updateTokenLocked?'':'disabled')+'>清除凭据</button></div></div></div><div class="settings-row update-status-row"><div><h3>应用更新</h3><p>运行期间每 5 分钟自动检查，新版本会显示在左下角。</p><p>'+updateMessage+'</p>'+renderAppUpdateProgress(update)+'</div><div class="settings-inline-actions">'+(update.supported&&['available','error'].includes(update.status)&&update.available?'<button class="button primary small" data-action="install-app-update" '+(updateBusy?'disabled':'')+'>'+icon('download')+(update.status==='error'?'重试更新':'立即更新')+'</button>':'')+(update.supported&&update.status==='available'&&update.available?'<button class="button secondary small" data-action="dismiss-app-update">稍后更新</button>':'')+'<button class="button secondary small" data-action="check-app-update" '+(updateBusy?'disabled':'')+'>'+icon('refresh')+updateAction+'</button></div></div></section>'+
   '<section class="panel settings-panel settings-menu-panel" aria-label="菜单排序"><div class="panel-head"><h3><span class="settings-emblem">'+icon('layers')+'</span>菜单排序</h3><span class="stat-note">'+icon('info')+'拖动排序，或使用上移 / 下移</span></div><div class="menu-sort-list">'+menuRows+'</div><div class="settings-actions"><button class="button secondary small" data-action="menu-default">恢复默认顺序</button><button class="button primary small" data-action="save-menu-order" '+(menuDraft?'':'disabled')+'>'+saveIcon+'保存菜单顺序</button></div></section>'+
   '<section class="panel settings-panel settings-storage-panel"><div class="panel-head"><h3><span class="settings-emblem">'+icon('shield')+'</span>桌面与存储</h3></div><div class="settings-row"><div><h3>关闭窗口后驻留托盘</h3><p>点击托盘图标重新打开；从托盘菜单退出会停止网关。</p></div><span class="badge ready">已启用</span></div><div class="settings-row"><div><h3>登录 Windows 时启动</h3><p>便携程序需保留在固定位置，启动后隐藏到托盘。</p></div><input id="autostart" type="checkbox" class="toggle" aria-label="登录 Windows 时启动" '+(state.launchAtLogin?'checked':'')+'></div><div class="settings-row"><div><h3>上游密钥与备份加密</h3><p>供应商、模型与脚本配置保存到 SQLite；密钥与备份使用 AES-256-GCM 加密。迁移或备份数据时须同时保留 encryption.key。</p></div><span class="badge ready">AES-256-GCM</span></div><div class="settings-row data-directory-row"><div><h3>数据目录</h3><p class="storage-path">'+esc(state.runtime.dataDir)+'</p>'+warning+'</div><div class="settings-actions"><button class="button secondary small" data-action="import-legacy">导入旧版数据</button><button class="button secondary small" data-action="open-data">打开目录</button></div></div></section>'+
   '<section class="panel settings-panel settings-backup-panel"><div class="panel-head"><h3><span class="settings-emblem">'+icon('history')+'</span>客户端配置备份</h3><span class="stat-note">恢复受管字段，保留无关修改</span></div><p class="stat-note">历史快照总共保留最近 5 份，启动和保存后自动清理旧快照；恢复原配置所需的基准备份单独保留。</p>'+backupRows+'</section>';
 }
 return {
  render,move,
  captureControls:()=>selects.capture(),
  restoreControls(root,active){if(active)selects.restore(root,'settings');else selects.reset();},
  drop(from,to){const items=[...order()],index=items.indexOf(from),target=items.indexOf(to);if(index<0||target<0||index===target)return;items.splice(index,1);items.splice(target,0,from);menuDraft=items;},
  reset:()=>menuDraft=normalizeMenuOrder(),payload:()=>[...order()],saved:()=>menuDraft=null,
  setPort:value=>portDraft=value,port:()=>portDraft??getState().runtime.port,portSaved:()=>portDraft=null,setSaving:value=>saving=value,
  setNetworkMode:value=>networkModeDraft=value,setProxy:value=>proxyDraft=value,setGithubToken:value=>githubTokenDraft=value,
  networkPayload:()=>({mode:networkModeDraft??(getState().network?.mode||'system'),proxyUrl:proxyDraft??(getState().network?.proxyUrl||'')}),
  setUpdateTokenSaving:value=>updateTokenSaving=value,isUpdateTokenSaving:()=>updateTokenSaving,
  updateToken:()=>githubTokenDraft??'',clearUpdateToken:()=>githubTokenDraft='',
  networkSaved:()=>{networkModeDraft=null;proxyDraft=null},updateTokenSaved:()=>githubTokenDraft=null
 };
}
