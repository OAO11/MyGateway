import {CLIENT_IDS,clientProtocol}from'./client-registry.ts';
export function keyRefs(p){return p.keyRefs?.length?p.keyRefs:Array.from({length:Math.max(1,p.keyCount||0)},(_,i)=>({id:`k_legacy_${i+1}`,label:(p.keyCount||0)>1?`key-${i+1}`:'',legacy:i===0}));}
export function keyLabel(p,m){return m.routeKey?.label?`${p.name}-${m.routeKey.label}`:p.name;}
export function routeId(p,m) {return m.routeKey&&!m.routeKey.legacy?`${p.id}/${m.routeKey.id}/${m.id}`:`${p.id}/${m.id}`;}
export function availableModelsFor(provider,client){
 if(provider.enabled===false)return[];
 const models=provider.models.filter(m=>m.listed!==false&&!(m.keyId&&m.missing&&m.catalogSeen&&!m.pinned)&&provider.protocols.includes(clientProtocol(client,provider,m)));
 return keyRefs(provider).flatMap(routeKey=>models.filter(m=>!m.keyId||m.keyId===routeKey.id).map(m=>({...m,routeKey})));
}
export function routesFor(state,client,providerId = undefined) {
 if(!CLIENT_IDS.includes(client))throw Object.assign(new Error('未知客户端'),{status:400});
 const c=state.clients[client];if(!c)return[];
 return state.providers.filter(p=>p.enabled&&(!providerId||p.id===providerId)&&
  (client==='opencode'?c.providerIds.includes(p.id):c.mode==='direct'?p.id===c.activeProviderId:c.providerIds.includes(p.id)))
  .flatMap(provider=>availableModelsFor(provider,client).filter(m=>Array.isArray(c.modelIds)?c.modelIds.includes(routeId(provider,m)):m.clients?.includes(client)).map(model=>({
   id:routeId(provider,model),label:`${model.displayName||model.id} [${keyLabel(provider,model)}]`,provider,model
  })));
}
