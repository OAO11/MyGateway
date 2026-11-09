import type {ClientStatus} from '../contracts.ts';

export function clientUpdating(state,client){
 if(state.clientOperations?.[client]?.status==='updating'||state.clientUpdates?.[client]?.status==='updating')return true;
 const batch=state.clientUpdateBatch;
 return !!(batch?.running&&(batch.targets||[batch.currentClient]).includes(client)&&!batch.results?.some(result=>result.client===client));
}
export function clientOperationsBusy(state){
 return !!state.clientUpdateBatch?.running||Object.values<ClientStatus>(state.clientOperations||{}).some(value=>['planning','installing','updating','uninstalling'].includes(value.status))||Object.values<ClientStatus>(state.clientUpdates||{}).some(value=>value.status==='updating');
}
export function clientChecksRunning(state){
 return !!state.clientCheck?.running||Object.values<ClientStatus>(state.clientUpdates||{}).some(value=>value.status==='checking');
}
export function clientChecking(state,client){
 return !!state.clientsDetected?.[client]?.installed&&(!!state.clientCheck?.running||state.clientUpdates?.[client]?.status==='checking');
}
export function clientManagementBusy(state){
 return clientOperationsBusy(state)||clientChecksRunning(state);
}
export function clientUpdateTargets(state){
 return Object.entries<ClientStatus>(state.clientUpdates||{}).filter(([client,value])=>state.clientsDetected?.[client]?.installed&&['available','error'].includes(value.status)&&value.latestVersion&&value.canUpdate).map(([client])=>client);
}
