import {CLIENT_LABELS} from '../../core/client-registry.ts';
import {clientManagementBusy,clientUpdateTargets} from '../../core/client-update-state.ts';

// Keep the clicked client locked before the first backend snapshot arrives.
export function createClientUpdateController({getState,invoke,refresh,onChange,onNotice=(message:string,error:boolean)=>{}}){
 let pending: {targets:string[];all:boolean}|null=null,batchError='';
 let checking=false,checkMessage='',checkFailed=false,checkedAt='';
 const errors=new Map<string,string>();
 function snapshot(){
  const state=getState();if(!state)return state;
  const result={...state,clientCheck:{running:checking,message:checkMessage,failed:checkFailed,checkedAt},clientOperations:{...state.clientOperations},clientUpdates:{...state.clientUpdates}};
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
  if(pending||checking||clientManagementBusy(getState()))return;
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
 async function check(){
  if(pending||checking||clientManagementBusy(getState()))return;
  checking=true;checkMessage='';checkFailed=false;onChange();
  let result,failure;
  try{result=await invoke('refreshClients');}catch(error){failure=error;}
  try{await refresh();}catch(error){failure??=error;}
  checking=false;
  if(failure){
   checkFailed=true;checkMessage='检查更新失败：'+(failure instanceof Error?failure.message:String(failure));
  }else{
   checkedAt=new Date().toISOString();
   checkFailed=!!result.failed;
   const discovered=result.newClients?.length?'发现新客户端：'+result.newClients.map(client=>CLIENT_LABELS[client]||client).join('、')+'；':'';
   checkMessage=discovered+(result.checked?'已检查 '+result.checked+' 个已安装客户端版本':'未检测到已安装的客户端')+(result.failed?'，'+result.failed+' 个版本检查失败，可重新检查':'');
  }
  onChange();onNotice(checkMessage,checkFailed);
 }
 return{snapshot,run,check};
}
