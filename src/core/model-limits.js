import {modelMetadata,applyRelayPreset}from'./model-metadata.js';
// Pure helpers shared by the main and isolated renderer processes.
import {findOfficialModel} from './official-models.js';
export const LIMIT_DEFAULTS={contextWindow:128000,maxOutput:8192,maxInput:119808};
export const LIMIT_SOURCES=['upstream','official','derived','default','manual','unknown','relay','community'];
export const UPSTREAM_LIMIT_FIELDS={contextWindow:['context_window','context_length'],maxOutput:['max_output_tokens'],maxInput:['max_input_tokens']};
export function limitNumber(value){
 if(typeof value!=='number'&&typeof value!=='string')return NaN;
 if(typeof value==='string'&&!value.trim())return NaN;
 const n=Number(value);return Number.isSafeInteger(n)?n:NaN;
}
export function limitSources(model){
 return Object.fromEntries(Object.keys(LIMIT_DEFAULTS).map(field=>{
  const source=model.limitSources?.[field];
  return [field,model[field]==null?(field==='maxInput'?'derived':'default'):LIMIT_SOURCES.includes(source)?source:'unknown'];
 }));
}
export function upstreamLimitFields(model,sources=limitSources(model)){
 return Object.fromEntries(Object.keys(LIMIT_DEFAULTS).flatMap(field=>{
  const key=model.upstreamLimitFields?.[field];
  return sources[field]==='upstream'&&UPSTREAM_LIMIT_FIELDS[field].includes(key)?[[field,key]]:[];
 }));
}
export function prepareModelLimits(input){
 const model={...input,limitSources:limitSources(input),upstreamLimitFields:upstreamLimitFields(input)};
 const official=findOfficialModel(input.id,input.officialModelId);
 if(official)model.officialModelId=official.id;else delete model.officialModelId;
 for(const field of ['contextWindow','maxOutput']){
  const eligible=input[field]==null||['default','official'].includes(model.limitSources[field]);
  if(eligible&&official){model[field]=official[field];model.limitSources[field]=field==='contextWindow'&&official.contextDerived?'derived':'official';}
  else if(input[field]==null){model[field]=LIMIT_DEFAULTS[field];model.limitSources[field]='default';}
  else model[field]=limitNumber(input[field]);
 }
 // Vendor output defaults cannot override a smaller reseller context. Label any computed adjustment.
 if(model.maxOutput>=model.contextWindow&&['default','official','derived'].includes(model.limitSources.maxOutput)){
  model.maxOutput=Math.min(LIMIT_DEFAULTS.maxOutput,model.contextWindow-1);
  model.limitSources.maxOutput='derived';
 }
 const budget=model.contextWindow-model.maxOutput;
 if(input.maxInput==null||['derived','default','official'].includes(model.limitSources.maxInput)){
  if(official?.maxInput&&official.maxInput<=budget){model.maxInput=official.maxInput;model.limitSources.maxInput='official';}
  else {model.maxInput=budget;model.limitSources.maxInput='derived';}
 }else model.maxInput=limitNumber(input.maxInput);
 model.context1m=input.context1m===true;
 // Supplement unknown exact IDs from the offline community snapshot. Existing explicit values survive.
 const meta=modelMetadata(input.id,input.officialModelId);
 if(!official&&meta){
  for(const field of ['contextWindow','maxOutput'])if(input[field]==null||model.limitSources[field]==='default'){
   model[field]=field==='maxOutput'?Math.min(meta[field]||8192,model.contextWindow-1):meta[field];model.limitSources[field]='community';
  }
  if(input.maxInput==null||['default','derived'].includes(model.limitSources.maxInput)){model.maxInput=model.contextWindow-model.maxOutput;model.limitSources.maxInput='derived';}
 }
 // Only new models acquire the reseller preset automatically. Stored official/manual/upstream values are preserved.
 if(input.contextWindow==null&&input.defaultProfile!=='official'&&meta?.vendor.toLowerCase()==='openai'&&/^gpt-/.test(meta.id)){
  const preset=applyRelayPreset(model);model.contextWindow=preset.contextWindow;model.limitSources.contextWindow=preset.limitSources.contextWindow;model.defaultProfile='relay';
  if(model.maxOutput>=model.contextWindow){model.maxOutput=Math.min(8192,model.contextWindow-1);model.limitSources.maxOutput='derived';}
  if(input.maxInput==null||['default','derived','official'].includes(model.limitSources.maxInput)){model.maxInput=model.contextWindow-model.maxOutput;model.limitSources.maxInput='derived';}
 }
 return model;
}
export function applyOfficialDefaults(input,selectedId){
 const official=findOfficialModel(input.id,selectedId||input.officialModelId);
 if(!official)throw new Error('未找到已核对的官方型号，请选择模板或手动设置');
 const model={...input,officialModelId:official.id,defaultProfile:'official',limitSources:{contextWindow:'official',maxOutput:'official',maxInput:official.maxInput?'official':'derived'},upstreamLimitFields:{}};
 model.contextWindow=official.contextWindow;model.maxOutput=official.maxOutput;model.maxInput=official.maxInput||official.contextWindow-official.maxOutput;
 if(official.contextDerived)model.limitSources.contextWindow='derived';
 return model;
}
export function effectiveLimits(input){
 const model=prepareModelLimits(input);
 const contextWindow=model.context1m===true?1000000:model.contextWindow;
 const maxOutput=model.maxOutput,budget=contextWindow-maxOutput;
 const inputSource=limitSources(model).maxInput;
 const maxInput=model.context1m===true&&!['manual','upstream','unknown'].includes(inputSource)?budget:Math.min(model.maxInput??budget,budget);
 return {contextWindow,maxInput,maxOutput};
}
export function limitSourceInfo(model,field){
 const source=limitSources(model)[field],upstreamKey=upstreamLimitFields(model)[field];
 const official=findOfficialModel(model.id,model.officialModelId);
 const officialText=official?`${official.id} · 核对 ${official.reviewedAt} · ${official.sourceUrl}`:'未匹配官方模板';
 return {source,label:{upstream:'上游返回',official:'官网默认',derived:field==='maxInput'?'计算输入预算':'计算值',default:'默认 · 未验证',manual:'手动设置',unknown:'旧值 · 来源未知',relay:'中转预设',community:'资料库'}[source],title:{
  upstream:`来自上游模型列表${upstreamKey?`的 ${upstreamKey}`:''}，属于上游声明，未经真实推理验证。`,
  official:`${officialText}。官网规格不保证中转供应商权限/限制。`,
  derived:field==='maxInput'?'为最大输出预留空间后的输入预算（总上下文减最大输出），不是官网额外声明的输入硬上限。':`按公开参数计算或为适应较小上下文调整，不是官网单列的原始值。${officialText}`,
  default:'上游和已核对官网目录没有有效数据，使用待确认默认值；不是上游容量证明。',
  manual:'此字段由你手动设置，刷新不会覆盖；仍需确认供应商实际支持。',
  unknown:'旧版/导入记录没有逐字段来源，保留原值不猜测。可明确应用中转预设或官网默认。',
  relay:'已识别 GPT 的中转保守预设（最高 272K），不是官网总窗口或上游实测；勾选 1M 可显式覆盖。',
  community:'来自离线 models.dev 公共模型资料库，不是此供应商返回或账户权限证明。' 
 }[source]};
}
