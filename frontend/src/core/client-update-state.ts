import type {ClientStatus} from '../contracts.ts';

export function clientUpdating(state,client){
 if(state.clientOperations?.[client]?.status==='updating'||state.clientUpdates?.[client]?.status==='updating')return true;
 const batch=state.clientUpdateBatch;
 return !!(batch?.running&&(batch.targets||[batch.currentClient]).includes(client)&&!batch.results?.some(result=>result.client===client));
}
export function clientOperationsBusy(state){
 return !!state.clientUpdateBatch?.running||Object.values<ClientStatus>(state.clientOperations||{}).some(value=>['planning','installing','updating','uninstalling'].includes(value.status))||Object.values<ClientStatus>(state.clientUpdates||{}).some(value=>value.status==='updating');
}
export function clientManagementBusy(state){
 return clientOperationsBusy(state)||Object.values<ClientStatus>(state.clientUpdates||{}).some(value=>value.status==='checking');
}
export function clientUpdateTargets(state){
 return Object.entries<ClientStatus>(state.clientUpdates||{}).filter(([client,value])=>state.clientsDetected?.[client]?.installed&&['available','error'].includes(value.status)&&value.latestVersion&&value.canUpdate).map(([client])=>client);
}
