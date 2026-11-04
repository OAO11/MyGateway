// Validate the complete selection before touching inventory or client routing.
export function providerDeletionTargets(state,ids){
 if(!Array.isArray(ids)||!ids.length||ids.length>10000||ids.some(id=>typeof id!=='string'||!id||id.length>128))throw new Error('请选择有效的供应商');
 const unique=[...new Set(ids)],providers=new Map(state.providers.map(provider=>[provider.id,provider]));
 if(unique.some(id=>!providers.has(id)))throw new Error('部分供应商已不存在，请刷新列表后重新选择');
 return unique.map(id=>providers.get(id));
}
export function removeProviders(state,ids){
 const targets=providerDeletionTargets(state,ids),removed=new Set(targets.map(provider=>provider.id));
 const removedModel=value=>typeof value==='string'&&removed.has(value.split('/')[0]);
 state.providers=state.providers.filter(provider=>!removed.has(provider.id));
 for(const client of Object.values(state.clients)){
  client.providerIds=client.providerIds.filter(id=>!removed.has(id));
  if(removed.has(client.activeProviderId))client.activeProviderId='';
  if(Array.isArray(client.modelIds))client.modelIds=client.modelIds.filter(model=>!removedModel(model));
  if(removedModel(client.defaultModel))client.defaultModel='';
 }
 return{deleted:true,count:targets.length,ids:[...removed]};
}
