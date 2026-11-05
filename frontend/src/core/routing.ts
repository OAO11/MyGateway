import {CLIENT_IDS,clientProtocol}from'./client-registry.ts';
export function routeId(p,m) {return `${p.id}/${m.id}`;}
export function availableModelsFor(provider,client){
 if(provider.enabled===false)return[];
 return provider.models.filter(m=>m.listed!==false&&provider.protocols.includes(clientProtocol(client,provider,m)));
}
export function routesFor(state,client,providerId = undefined) {
 if(!CLIENT_IDS.includes(client))throw Object.assign(new Error('未知客户端'),{status:400});
 const c=state.clients[client];if(!c)return[];
 return state.providers.filter(p=>p.enabled&&(!providerId||p.id===providerId)&&
  (client==='opencode'?c.providerIds.includes(p.id):c.mode==='direct'?p.id===c.activeProviderId:c.providerIds.includes(p.id)))
  .flatMap(provider=>availableModelsFor(provider,client).filter(m=>Array.isArray(c.modelIds)?c.modelIds.includes(routeId(provider,m)):m.clients?.includes(client)).map(model=>({
   id:routeId(provider,model),label:`${model.displayName||model.id}(${provider.name})`,provider,model
  })));
}
