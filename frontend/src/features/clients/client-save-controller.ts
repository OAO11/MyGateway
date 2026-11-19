// Close only after persistence and automatic synchronization have completed.
export async function saveClientRouting(client,{api,routing,applications,refresh,showResult,scrollToTop}){
 const result=await api('setClient',routing.payload(client));
 if(result?.cancelled)return;
 routing.discard(client);
 const succeeded=!(result?.autoSync||[]).some(item=>['error','cancelled'].includes(item.status));
 if(succeeded)applications.close(client);
 await refresh();
 if(succeeded)scrollToTop();
 showResult(result);
}
