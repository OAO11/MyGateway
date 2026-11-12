import type {AppUpdateStatus} from '../../contracts.ts';

export const appUpdateBusy=(update:Partial<AppUpdateStatus>)=>['downloading','verifying','installing'].includes(update.status);
const bytes=(value:number)=>{
 const size=Math.max(0,Number(value)||0);
 if(size>=1024**3)return (size/1024**3).toFixed(2)+' GB';
 if(size>=1024**2)return (size/1024**2).toFixed(1)+' MB';
 if(size>=1024)return (size/1024).toFixed(1)+' KB';
 return Math.round(size)+' B';
};
export function renderAppUpdateProgress(update:Partial<AppUpdateStatus>){
 if(!appUpdateBusy(update))return '';
 if(update.status==='verifying')return '<div class="app-update-progress" role="status">正在校验更新包，请稍候…</div>';
 if(update.status==='installing')return '<div class="app-update-progress" role="status">正在安装更新，完成后会自动重新打开。供应商、脚本、用量统计和全局日志会保留。</div>';
 const progress=Math.max(0,Math.min(100,Math.floor(Number(update.progress)||0)));
 const attempt=Math.max(1,Math.floor(Number(update.attempt)||1)),maxAttempts=Math.max(attempt,Math.floor(Number(update.maxAttempts)||3));
 const label=update.retrying?'下载中断，正在重新连接（第 '+attempt+'/'+maxAttempts+' 次尝试）':(update.packageKind==='program'?'正在下载程序更新包':'正在下载安装包（含运行库）');
 const size=bytes(update.downloaded)+(update.total>0?' / '+bytes(update.total):'');
 return '<div class="app-update-progress"><div class="app-update-progress-label"><span role="status">'+label+'</span><strong>'+progress+'%</strong></div><progress value="'+progress+'" max="100" aria-label="更新包下载进度">'+progress+'%</progress><div class="app-update-progress-size">'+size+'</div></div>';
}

// Mounted in the persistent sidebar, independent of the currently open page.
export function renderAppUpdateNotice(update:Partial<AppUpdateStatus>|undefined,esc,icon){
 if(!update||(!appUpdateBusy(update)&&(!update.showNotice||!update.available)))return '';
 if(appUpdateBusy(update))return '<div class="app-update-notice"><div class="app-update-notice-title">正在更新 My Gateway</div>'+renderAppUpdateProgress(update)+'</div>';
 return '<div class="app-update-notice" role="status" aria-live="polite"><div class="app-update-notice-title">发现新版本 v'+esc(update.latestVersion)+'</div><div class="app-update-notice-text">'+(update.status==='error'?esc(update.error):'可立即更新，现有数据会保留。')+'</div><div class="app-update-notice-actions"><button type="button" class="button primary small" data-action="install-app-update">'+icon('download')+(update.status==='error'?'重试更新':'立即更新')+'</button><button type="button" class="text-button" data-action="dismiss-app-update">稍后更新</button></div></div>';
}
