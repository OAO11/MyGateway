// Close only after persistence and automatic synchronization have completed.
export async function saveClientRouting(client,{api,routing,applications,refresh,showResult}){
 const result=await api('setClient',routing.payload(client));
 routing.discard(client);
 if(!(result?.autoSync||[]).some(item=>['error','cancelled'].includes(item.status)))applications.close(client);
 await refresh();
 showResult(result);
}
