export function clientSyncBadge(state,client,esc=value=>String(value??'')){
 const autoSync=state.runtime?.autoSync;
 if(autoSync?.running&&autoSync.currentClient===client)return '<span class="badge">配置同步中</span>';
 const status=state.syncStatus?.[client];
 if(status?.lastError)return '<span class="badge warn" title="'+esc(status.lastError)+'">配置同步未完成</span>';
 return status&&!status.dirty?'<span class="badge ready">已同步</span>':status?.dirty?'<span class="badge warn">待重新同步</span>':'<span class="badge">尚未接入</span>';
}
