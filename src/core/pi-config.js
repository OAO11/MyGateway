import {clientProtocol}from'./client-registry.js';
import {effectiveLimits}from'./model-limits.js';
import {compactionInputBudget}from'./context-compaction.js';
export const isPiGatewayKey=key=>/^my-gateway-p_[a-f0-9]{12}-(responses|messages|chat)(?:\/|$)/.test(key);
export const piProviderId=row=>`my-gateway-${row.provider.id}-${clientProtocol('pi',row.provider,row.model)}`;
const object=(value,label)=>{if(value!=null&&(!value||typeof value!=='object'||Array.isArray(value)))throw new Error(`Pi ${label} 必须是对象，未修改配置`);return value||{};};
const nativeLevels=['off','minimal','low','medium','high','xhigh','max'];
export function buildPiFiles(state,paths,rows,selected,{reader}){
 const load=file=>{try{return object(JSON.parse(reader(file)||'{}'),file);}catch{throw new Error('Pi 配置 JSON 无效，未修改：'+file);}};
 const models=load(paths.piModels),settings=load(paths.pi),providers={...object(models.providers,'providers')};
 const compaction={...object(settings.compaction,'compaction')},overrides={...object(compaction.modelOverrides,'compaction.modelOverrides')},levels={...object(settings.modelThinkingLevels,'modelThinkingLevels')};
 for(const target of [providers,overrides,levels])for(const key of Object.keys(target))if(isPiGatewayKey(key))delete target[key];
 const api={responses:'openai-responses',messages:'anthropic-messages',chat:'openai-completions'},enabled=[];
 for(const row of rows){
  const id=piProviderId(row),key=`${id}/${row.id}`,protocol=clientProtocol('pi',row.provider,row.model),limits=effectiveLimits(row.model),budget=compactionInputBudget(row.model);
  providers[id]||={name:row.provider.name,baseUrl:`http://127.0.0.1:${state.port}/pi${protocol==='messages'?'':'/v1'}`,api:api[protocol],apiKey:state.gatewayToken,authHeader:true,models:[]};
  const advertised=row.model.reasoningLevels||[],thinkingLevelMap=Object.fromEntries(nativeLevels.map(level=>[level,advertised.includes(level==='off'?'none':level)?(level==='off'?'none':level):null]));
  providers[id].models.push({id:row.id,name:row.label,reasoning:advertised.some(level=>level!=='none'),input:row.model.inputModalities||['text'],contextWindow:limits.contextWindow,maxTokens:limits.maxOutput,thinkingLevelMap});
  const defaultLevel=row.model.reasoningDefault==='none'?'off':row.model.reasoningDefault;if(nativeLevels.includes(defaultLevel)&&thinkingLevelMap[defaultLevel]!==null)levels[key]=defaultLevel;
  // Pi checks contextTokens > contextWindow - reserveTokens, separately for each model.
  overrides[key]={reserveTokens:limits.contextWindow-budget,keepRecentTokens:Math.min(20000,Math.floor(budget/2))};enabled.push(key);
 }
 models.providers=providers;Object.assign(settings,{defaultProvider:piProviderId(selected),defaultModel:selected.id,enabledModels:enabled,modelThinkingLevels:levels,compaction:{...compaction,enabled:true,modelOverrides:overrides}});
 return[{path:paths.piModels,content:JSON.stringify(models,null,2)},{path:paths.pi,content:JSON.stringify(settings,null,2)}];
}
