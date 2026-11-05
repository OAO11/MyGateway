import {MENU_ITEMS,normalizeMenuOrder} from '../core/preferences.ts';

const menuIcons={overview:'dashboard',providers:'providers',models:'layers',clients:'plug','global-logs':'logs',sessions:'history',scripts:'code',usage:'chart',settings:'sliders'};
const menuColors={overview:'blue',providers:'purple',models:'green',clients:'orange','global-logs':'cyan',sessions:'purple',scripts:'green',usage:'blue',settings:'purple'};
const saveIcon='<i aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 3h12l4 4v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z"/><path d="M7 3v6h10V3M7 21v-8h10v8M14 4v3"/></svg></i>';
const dragIcon='<svg viewBox="0 0 12 20" aria-hidden="true"><g fill="currentColor"><circle cx="3" cy="4" r="1.6"/><circle cx="9" cy="4" r="1.6"/><circle cx="3" cy="10" r="1.6"/><circle cx="9" cy="10" r="1.6"/><circle cx="3" cy="16" r="1.6"/><circle cx="9" cy="16" r="1.6"/></g></svg>';
const arrowIcon=direction=>'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+(direction==='up'?'M12 19V5m-5 5 5-5 5 5':'M12 5v14m-5-5 5 5 5-5')+'"/></svg>';

export function createSettingsView({getState,esc,heading,names,visibleClientIds,icon=(name?:string)=>''}) {
 let menuDraft=null,portDraft=null,saving=false;
 const order=()=>menuDraft||normalizeMenuOrder(getState().menuOrder);
 function move(id,direction) {
  const items=[...order()],index=items.indexOf(id),target=index+direction;
  if(index<0||target<0||target>=items.length)return;
  [items[index],items[target]]=[items[target],items[index]];menuDraft=items;
 }
 function render() {
  const state=getState(),migration=state.runtime.storage?.migration;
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
   '<section class="panel settings-panel settings-menu-panel" aria-label="菜单排序"><div class="panel-head"><h3><span class="settings-emblem">'+icon('layers')+'</span>菜单排序</h3><span class="stat-note">'+icon('info')+'拖动排序，或使用上移 / 下移</span></div><div class="menu-sort-list">'+menuRows+'</div><div class="settings-actions"><button class="button secondary small" data-action="menu-default">恢复默认顺序</button><button class="button primary small" data-action="save-menu-order" '+(menuDraft?'':'disabled')+'>'+saveIcon+'保存菜单顺序</button></div></section>'+
   '<section class="panel settings-panel settings-storage-panel"><div class="panel-head"><h3><span class="settings-emblem">'+icon('shield')+'</span>桌面与存储</h3></div><div class="settings-row"><div><h3>关闭窗口后驻留托盘</h3><p>点击托盘图标重新打开；从托盘菜单退出会停止网关。</p></div><span class="badge ready">已启用</span></div><div class="settings-row"><div><h3>登录 Windows 时启动</h3><p>便携程序需保留在固定位置，启动后隐藏到托盘。</p></div><input id="autostart" type="checkbox" class="toggle" aria-label="登录 Windows 时启动" '+(state.launchAtLogin?'checked':'')+'></div><div class="settings-row"><div><h3>上游密钥与备份加密</h3><p>供应商、模型与脚本配置保存到 SQLite；密钥与备份使用 AES-256-GCM 加密。迁移或备份数据时须同时保留 encryption.key。</p></div><span class="badge ready">AES-256-GCM</span></div><div class="settings-row data-directory-row"><div><h3>数据目录</h3><p class="storage-path">'+esc(state.runtime.dataDir)+'</p>'+warning+'</div><div class="settings-actions"><button class="button secondary small" data-action="import-legacy">导入旧版数据</button><button class="button secondary small" data-action="open-data">打开目录</button></div></div></section>'+
   '<section class="panel settings-panel settings-backup-panel"><div class="panel-head"><h3><span class="settings-emblem">'+icon('history')+'</span>客户端配置备份</h3><span class="stat-note">恢复受管字段，保留无关修改</span></div>'+backupRows+'</section>';
 }
 return {
  render,move,
  drop(from,to){const items=[...order()],index=items.indexOf(from),target=items.indexOf(to);if(index<0||target<0||index===target)return;items.splice(index,1);items.splice(target,0,from);menuDraft=items;},
  reset:()=>menuDraft=normalizeMenuOrder(),payload:()=>[...order()],saved:()=>menuDraft=null,
  setPort:value=>portDraft=value,port:()=>portDraft??getState().runtime.port,portSaved:()=>portDraft=null,setSaving:value=>saving=value
 };
}
