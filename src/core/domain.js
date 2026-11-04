import {CLIENT_IDS,clientProtocol}from'./client-registry.js';
import {routeId,routesFor,availableModelsFor}from'./routing.js';
export {routeId,routesFor,availableModelsFor}from'./routing.js';
import {normalizeModelSettings}from'./model-metadata.js';
import { randomUUID, randomBytes } from 'node:crypto';
import { LIMIT_DEFAULTS, UPSTREAM_LIMIT_FIELDS, limitNumber, limitSources, upstreamLimitFields, prepareModelLimits, effectiveLimits } from './model-limits.js';

export const CLIENTS = CLIENT_IDS;
export const PROTOCOLS = ['responses', 'messages', 'chat'];
export const fail = (message, status = 400) => Object.assign(new Error(message), { status });
export function defaultState() {
 return { version:1, port:17890, gatewayToken:randomBytes(32).toString('hex'), providers:[], clients:{
  codex:{mode:'direct',activeProviderId:'',providerIds:[]},
  claude:{mode:'direct',activeProviderId:'',providerIds:[]},
  opencode:{mode:'providers',activeProviderId:'',providerIds:[]},
  pi:{mode:'direct',activeProviderId:'',providerIds:[],modelIds:[]}
 }, syncStatus:{}, launchAtLogin:false };
}
export function validateBaseUrl(value) {
 let u; try {u=new URL(String(value).trim());} catch {throw fail('请输入有效的 HTTP / HTTPS 上游地址');}
 if (!['http:','https:'].includes(u.protocol)||u.username||u.password||u.search||u.hash) throw fail('上游地址不允许内嵌凭据、查询参数或片段');
 if(/\/(responses(?:\/compact)?|messages(?:\/count_tokens)?|chat\/completions|models)\/?$/.test(u.pathname))throw fail('请填写站点或 /v1 根地址，不要填写完整模型接口路径');
 return u.href.replace(/\/+$/,'');
}
export function validateModel(input) {
 const id=String(input.id||'').trim();
 if(!id||id.length>250||/[\x00-\x1f]/.test(id))throw fail('模型 ID 不能为空或含控制字符');
 const m=normalizeModelSettings(prepareModelLimits({...input,id}));
 for(const [key,value]of [['菜单名',m.displayName],['请求模型',m.requestModel]])if(typeof value!=='string'||!value.trim()||value.length>250||/[\x00-\x1f]/.test(value))throw fail(`${key}不能为空或含控制字符`);
 const {contextWindow,maxOutput,maxInput}=m;
 if(!Number.isInteger(contextWindow)||contextWindow<1024||contextWindow>10000000||!Number.isInteger(maxOutput)||maxOutput<1||maxOutput>=contextWindow)throw fail(`${id}: 上下文需在 1024–10000000 之间，最大输出必须小于上下文`);
 if(!Number.isInteger(maxInput)||maxInput<1||maxInput>contextWindow-maxOutput)throw fail(`${id}: 最大输入预算必须为正整数，且输入加预留输出不得超过上下文`);
 if(m.context1m&&maxOutput>=1000000)throw fail(`${id}: 1M 窗口不足以容纳当前最大输出，请先调整输出`);
 const sources=m.limitSources;
 const capabilitySource=Object.values(sources).every(s=>s==='upstream')?'upstream':Object.values(sources).every(s=>s==='manual')?'manual':'unverified';
 return {id,listed:m.listed!==false,displayName:m.displayName.trim(),requestModel:m.requestModel.trim(),reasoningLevels:m.reasoningLevels,reasoningDefault:m.reasoningDefault,inputModalities:m.inputModalities,settingsManual:m.settingsManual,metadataSource:m.metadataSource,metadataVendor:m.metadataVendor,defaultProfile:m.defaultProfile||'preserved',clients:[...new Set((m.clients||[]).filter(x=>CLIENTS.includes(x)))],contextWindow,maxInput,maxOutput,context1m:m.context1m,
  ...(m.officialModelId?{officialModelId:m.officialModelId}:{}),
  limitSources:sources,upstreamLimitFields:upstreamLimitFields(m,sources),capabilitySource,missing:!!m.missing,
  opencodeProtocol:PROTOCOLS.includes(m.opencodeProtocol)?m.opencodeProtocol:'chat'};
}
export function makeProvider(input, prior) {
 const name=String(input.name||'').trim();
 if(!name||name.length>60) throw fail('供应商名称需为 1–60 个字符');
 const protocols=[...new Set((input.protocols||[]).filter(x=>PROTOCOLS.includes(x)))];
 if(!protocols.length) throw fail('请至少选择一种上游协议');
 const models=(input.models||[]).map(validateModel);
 if(new Set(models.map(m=>m.id)).size!==models.length) throw fail('同一供应商内模型 ID 不能重复');
 return {id:prior?.id||'p_'+randomUUID().replaceAll('-','').slice(0,12),name,baseUrl:validateBaseUrl(input.baseUrl),
  kind:['newapi','sub2api','custom'].includes(input.kind)?input.kind:prior?.kind||'custom',
  protocols,authMode:['bearer','x-api-key'].includes(input.authMode)?input.authMode:'bearer',
  enabled:input.enabled!==false, models,lastDiscovery:input.lastDiscovery||prior?.lastDiscovery||null,
  secret:prior?.secret||'',createdAt:prior?.createdAt||new Date().toISOString()};
}
export function migrateClientSelections(state){
 for(const p of state.providers)for(const m of p.models)if(typeof m.listed!=='boolean')m.listed=!!m.clients?.length;
 for(const client of CLIENTS){const c=state.clients[client]||=(structuredClone(defaultState().clients[client]));if(Array.isArray(c.modelIds))continue;c.modelIds=state.providers.flatMap(p=>p.models.filter(m=>m.clients?.includes(client)).map(m=>routeId(p,m)));}
 return state;
}
export function resolveRoute(state,client,id,protocol,providerId) {
 // Claude may attach [1m]; keep it as client metadata, never send it to an upstream alias.
 let row=routesFor(state,client,providerId).find(r=>r.id===id);
 if(!row&&client==='claude'&&/\[1m\]$/i.test(id)) row=routesFor(state,client,providerId).find(r=>r.id===id.slice(0,-4)&&effectiveLimits(r.model).contextWindow>=1000000);
 if(!row) throw fail('模型或供应商不可用，请重新选择模型；不会自动切换供应商',404);
 if(!row.provider.protocols.includes(protocol)||(client==='codex'&&protocol!=='responses')||(client==='claude'&&protocol!=='messages')||(['opencode','pi'].includes(client)&&clientProtocol(client,row.provider,row.model)!==protocol)) throw fail('此模型未启用请求所需的原生协议',400);
 return row;
}
function returnedLimit(item,field,contextWindow) {
 for(const key of UPSTREAM_LIMIT_FIELDS[field]){
  const value=limitNumber(item[key]);
  const valid=field==='contextWindow'?value>=1024&&value<=10000000:value>=1&&value<contextWindow;
  if(Number.isSafeInteger(value)&&valid)return {value,key};
 }
 return null;
}
export function mergeDiscoveredModels(old, discovered) {
 const map=new Map(old.map(m=>[m.id,m]));const seen=new Set();const result=[];
 for(const raw of discovered){
  const item=typeof raw==='string'?{id:raw}:raw;
  if(!item||typeof item!=='object')continue;
  const id=String(item.id||item.slug||'').trim();
  if(!id||seen.has(id))continue;seen.add(id);
  const prior=map.get(id);
  const model=validateModel(prior||{id,clients:[],listed:false});
  model.missing=false;
  for(const field of Object.keys(LIMIT_DEFAULTS)){
   // Legacy provenance is ambiguous. Never overwrite a possible manual override.
   if(['manual','unknown'].includes(model.limitSources[field]))continue;
   const upstream=returnedLimit(item,field,field==='maxInput'?model.contextWindow-model.maxOutput+1:model.contextWindow);
   if(upstream){
    model[field]=upstream.value;model.limitSources[field]='upstream';model.upstreamLimitFields[field]=upstream.key;
   }else if(field==='maxOutput'&&model.maxOutput>=model.contextWindow){
    model.maxOutput=Math.min(LIMIT_DEFAULTS.maxOutput,model.contextWindow-1);
    model.limitSources.maxOutput='default';delete model.upstreamLimitFields.maxOutput;
   }
  }
  result.push(validateModel(model));
 }
 for(const m of old)if(!seen.has(m.id))result.push({...validateModel(m),missing:true});
 return result;
}
export function upstreamUrl(base, endpoint) {
 const u=new URL(validateBaseUrl(base));
 u.pathname=u.pathname.replace(/\/+$/,'').replace(/\/v1$/,'')+'/v1/'+endpoint;
 return u;
}
export function publicState(state) {
 const out=structuredClone(state); delete out.gatewayToken;
 out.providers=out.providers.map(({secret,...p})=>({...p,hasKey:!!secret})); return out;
}
