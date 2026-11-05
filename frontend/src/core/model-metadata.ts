import {MODEL_METADATA_SNAPSHOT}from'../data/model-metadata.ts';
import {findOfficialModel}from'./official-models.ts';
export const REASONING_LEVELS=['none','minimal','low','medium','high','xhigh','max','ultra'];
const indexed=new Map();for(const m of MODEL_METADATA_SNAPSHOT.models)if(!indexed.has(m.id.toLowerCase()))indexed.set(m.id.toLowerCase(),m);
export function modelMetadata(id,officialModelId){
 const exact=String(id||'').toLowerCase().split('/').at(-1).replace(/\[1m\]$/i,'').replace(/^gpt(?=\d)/,'gpt-');
 const official=findOfficialModel(id,officialModelId);
 const row=indexed.get(officialModelId||exact)||indexed.get(official?.id);
 if(row)return {...row,source:'models.dev',sourceUrl:MODEL_METADATA_SNAPSHOT.sourceUrl,reviewedAt:MODEL_METADATA_SNAPSHOT.reviewedAt};
 if(official)return {...official,source:'official',reasoning:null,inputModalities:['text']};
 return null;
}
export function normalizeModelSettings(model){
 const meta=modelMetadata(model.id,model.officialModelId);
 const saved=Array.isArray(model.reasoningLevels),savedModalities=Array.isArray(model.inputModalities);
 const discovered=meta?.reasoningLevels||[],preferred=discovered.includes('max')?discovered.filter(x=>REASONING_LEVELS.indexOf(x)>=REASONING_LEVELS.indexOf('high')):discovered;
 const advertised=(saved?model.reasoningLevels:preferred).filter(x=>REASONING_LEVELS.includes(x));
 const input=savedModalities?model.inputModalities:meta?.inputModalities||['text'];
 return {...model,displayName:model.displayName??model.id,requestModel:model.requestModel??model.id,
  reasoningLevels:REASONING_LEVELS.filter(x=>advertised.includes(x)),
  reasoningDefault:advertised.includes(model.reasoningDefault)?model.reasoningDefault:'auto',
  inputModalities:['text',...(input.includes('image')?['image']:[])],
  metadataSource:meta?.source||'unknown',metadataVendor:meta?.vendor||'',settingsManual:!!model.settingsManual};
}
export function applyRelayPreset(input){
 const meta=modelMetadata(input.id,input.officialModelId);
 if(!meta)return {...input};
 const gpt=meta.vendor.toLowerCase()==='openai'&&/^gpt-/.test(meta.id);
 const contextWindow=gpt?Math.min(meta.contextWindow,272000):meta.contextWindow;
 const maxOutput=Math.min(meta.maxOutput||8192,contextWindow-1);
 return {...input,contextWindow,maxOutput,maxInput:contextWindow-maxOutput,
  limitSources:{contextWindow:gpt?'relay':meta.source==='official'?'official':'community',maxOutput:meta.source==='official'?'official':'community',maxInput:'derived'},
  upstreamLimitFields:{},defaultProfile:'relay'};
}
export function formatTokens(n){if(!Number.isFinite(n))return '待确认';const base=n%1024===0?1024:1000;return n>=base*base?`${+(n/(base*base)).toFixed(2)}M`:n>=base?`${+(n/base).toFixed(1)}K`:String(n);}

// Auto keeps legacy behavior while always remaining inside the advertised selection.
export function resolvedReasoningDefault(model){
 const normalized=normalizeModelSettings(model),levels=normalized.reasoningLevels;
 return normalized.reasoningDefault!=='auto'?normalized.reasoningDefault:levels.includes('high')?'high':levels[0]||null;
}
export function reasoningSummary(model){
 const levels=normalizeModelSettings(model).reasoningLevels;
 if(!levels.length)return '不发送思考等级';
 if(levels.length===1)return levels[0];
 const start=REASONING_LEVELS.indexOf(levels[0]),end=REASONING_LEVELS.indexOf(levels.at(-1));
 return end-start+1===levels.length?`${levels[0]} → ${levels.at(-1)}`:levels.join(', ');
}
