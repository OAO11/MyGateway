import {CLIENTS,routesFor,availableModelsFor,routeId}from'./domain.js';import {clientConfigSignature}from'./config.js';
export function autoSyncPlan(state){return CLIENTS.flatMap(client=>{const hasRoutes=routesFor(state,client).length>0,status=state.syncStatus[client];if(!hasRoutes)return status?[{client,action:'restore'}]:[];return !status||status.signature!==clientConfigSignature(client,state)||status.lastError?[{client,action:'sync'}]:[];});}

// Changing only the mode must not drop the current explicit supplier from the group.
export function applyClientRouting(state,{client,mode,activeProviderId,providerIds=[],defaultModel='',modelIds}){
 if(!CLIENTS.includes(client)||!['direct','aggregate','providers'].includes(mode)||!Array.isArray(providerIds)||providerIds.some(id=>typeof id!=='string'))throw new Error('客户端接入选择无效');
 const prior=state.clients[client],valid=new Set(state.providers.map(p=>p.id));
 let selected=modelIds??prior.modelIds;if(selected!==undefined){
  if(!Array.isArray(selected)||selected.length>10000||selected.some(id=>typeof id!=='string'))throw new Error('客户端模型选择无效');
  selected=[...new Set(selected)];const available=new Set(state.providers.flatMap(p=>availableModelsFor(p,client).map(m=>routeId(p,m))));if(selected.some(id=>!available.has(id)))throw new Error('所选模型不存在、已停用或不支持此客户端协议，请重新选择');
 }
 let ids=[...new Set(providerIds)].filter(id=>valid.has(id));
 if(client!=='opencode'&&prior.mode==='direct'&&mode==='aggregate'){
  const active=state.providers.find(p=>p.id===(activeProviderId||prior.activeProviderId));
  if(active?.enabled&&availableModelsFor(active,client).some(m=>selected===undefined?m.clients?.includes(client):selected.includes(routeId(active,m))))ids=[...new Set([...ids,active.id])];
 }
 state.clients[client]={mode:client==='opencode'?'providers':mode,activeProviderId:valid.has(activeProviderId)?activeProviderId:'',providerIds:ids,defaultModel,...(selected===undefined?{}:{modelIds:selected})};
}
