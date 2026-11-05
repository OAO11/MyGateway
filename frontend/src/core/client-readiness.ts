import {clientProtocol,CLIENT_LABELS}from'./client-registry.ts';
export {CLIENT_LABELS}from'./client-registry.ts';
import {routeId}from'./routing.ts';
import {clientVersionProblem}from'./client-versions.ts';


// This is a pure explanation of current state, not authorization or a substitute for route validation.
export function providerClientStatus(provider,client,modelIds = undefined){
 const name=CLIENT_LABELS[client];if(!name)throw new Error('未知客户端');
 const protocols=provider.protocols||[],models=(provider.models||[]).filter(m=>m.listed!==false);
 const protocolSupported=client==='codex'?protocols.includes('responses'):client==='claude'?protocols.includes('messages'):protocols.some(p=>['chat','responses','messages'].includes(p));
 const candidates=['opencode','pi'].includes(client)?models.filter(m=>protocols.includes(clientProtocol(client,provider,m))):models;
 const candidateCount=candidates.length,selectedCount=candidates.filter(m=>Array.isArray(modelIds)?modelIds.includes(routeId(provider,m)):m.clients?.includes(client)).length;
 let reason='ready',message=`已为 ${name} 选择 ${selectedCount} 个模型`;
 if(provider.enabled===false){reason='provider_disabled';message='此供应商已停用';}
 else if(!protocolSupported){reason='protocol_missing';message=client==='claude'?'供应商未启用 Messages 协议':client==='codex'?'供应商未启用 Responses 协议':'供应商未启用支持的原生协议';}
 else if(!candidateCount){reason='no_compatible_models';message=client==='opencode'?'没有与所选 OpenCode 协议匹配的模型，请检查模型配置':'目录中还没有模型，请获取目录或手动添加';}
 else if(!selectedCount){reason='models_unselected';message=`已发现 ${candidateCount} 个候选，尚未为 ${name} 勾选模型`;}
 return {providerId:provider.id,name:provider.name,enabled:provider.enabled!==false,protocolSupported,candidateCount,selectedCount,selectable:reason==='ready',reason,message};
}
export function clientReadiness(state,client){
 const name=CLIENT_LABELS[client];if(!name)throw new Error('未知客户端');
 const providers=(state.providers||[]).map(p=>providerClientStatus(p,client,state.clients?.[client]?.modelIds));
 const enabled=providers.filter(p=>p.enabled),withModels=enabled.filter(p=>p.selectable),conf=state.clients?.[client]||{};
 const chosen=withModels.filter(p=>client!=='opencode'&&conf.mode==='direct'?p.providerId===conf.activeProviderId:conf.providerIds?.includes(p.providerId));
 const routeCount=chosen.reduce((n,p)=>n+p.selectedCount,0),candidateCount=enabled.reduce((n,p)=>n+p.candidateCount,0);
 const base={providers,routeCount,candidateCount,canSync:false};
 const blocked=(reason,message,action = undefined,providerId = undefined)=>({...base,reason,message,action,providerId});
 if(!providers.length)return blocked('no_providers',`还没有供应商，请先添加并为 ${name} 选择模型。`,'add-provider');
 if(!enabled.length)return blocked('providers_disabled',`供应商均已停用，请先启用需要用于 ${name} 的供应商。`,'manage-providers');
 if(!withModels.length){
  const p=enabled.find(p=>p.reason==='models_unselected')||enabled.find(p=>p.protocolSupported)||enabled[0];
  const reason=p.reason;
  const message=reason==='models_unselected'?`还未给 ${name} 选择模型。目录中有 ${candidateCount} 个候选；模型发现不等于已为客户端启用。`:p.message+'。';
  return blocked(reason,message,'select-models',p.providerId);
 }
 if(!routeCount){
  const message=client==='opencode'?'模型已选好，请勾选要添加到 OpenCode 的供应商。':conf.mode==='aggregate'?`${name} 的模型已选好，请在下方勾选参与聚合的供应商。`:`${name} 的模型已选好，请在下方选择唯一激活的供应商。`;
  return blocked('provider_unselected',message,'choose-provider');
 }
 if(state.runtime?.running===false)return blocked('gateway_stopped','模型和供应商已选好，请先启动本地网关再同步。','start-gateway');
 const info=state.clientsDetected?.[client];
 if(!info)return blocked('detecting',`正在检测 ${name} 版本，请稍候。`);
 const versionProblem=clientVersionProblem(client,info);
 if(versionProblem)return blocked(!info.installed?'client_missing':'version_unsupported',versionProblem,'refresh-clients');
 return {...base,canSync:true,reason:'ready',message:`${name} 已就绪，已配置 ${routeCount} 个模型；请在客户端页保存并同步，之后重启客户端。`};
}
