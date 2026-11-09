import {clientManagementBusy,clientUpdateTargets} from '../core/client-update-state.ts';

// Keep the clicked client locked before the first backend snapshot arrives.
export function createClientUpdateController({getState,invoke,refresh,onChange}){
 let pending: {targets:string[];all:boolean}|null=null,batchError='';
 const errors=new Map<string,string>();
 function snapshot(){
  const state=getState();if(!state)return state;
  const result={...state,clientOperations:{...state.clientOperations},clientUpdates:{...state.clientUpdates}};
  for(const [client,error] of errors){
   result.clientOperations[client]={status:'error',operation:'updating',error};
   result.clientUpdates[client]={...state.clientUpdates?.[client],status:'error',error};
  }
  if(batchError)result.clientUpdateBatch={...state.clientUpdateBatch,running:false,error:batchError};
  if(pending){
   if(pending.all){
    if(!state.clientUpdateBatch?.running)result.clientUpdateBatch={running:true,targets:pending.targets,total:pending.targets.length,completed:0,results:[]};
   }else{
    for(const client of pending.targets)result.clientOperations[client]={status:'updating',operation:'update'};
   }
  }
  return result;
 }
 async function run(client?:string){
  if(pending||clientManagementBusy(getState()))return;
  const targets=client?[client]:clientUpdateTargets(getState());
  if(!targets.length)return;
  for(const target of targets)errors.delete(target);
  batchError='';pending={targets,all:!client};onChange();
  const failed=error=>{const message=error instanceof Error?error.message:String(error);if(client)errors.set(client,message);else batchError=message;};
  try{await invoke(client?'updateClient':'updateAllClients',client);}
  catch(error){failed(error);}
  finally{
   try{await refresh();}catch(error){failed(error);}
   pending=null;onChange();
  }
 }
 return{snapshot,run};
}
