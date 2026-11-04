import {isPiGatewayKey}from'./pi-config.js';
import {managedClaudeCompactionIds}from'./context-compaction.js';
import TOML from'@iarna/toml';import {parse as parseJsonc,modify,applyEdits}from'jsonc-parser';
export function parseConfig(text,client,catalog=false){
 if(client==='codex'&&!catalog){try{return TOML.parse(text||'');}catch{throw new Error('Codex TOML 无效，未修改文件');}}
 const errors=[];const obj=parseJsonc(text||'{}',errors,{allowTrailingComma:true,disallowComments:false});if(errors.length||!obj||Array.isArray(obj)||typeof obj!=='object')throw new Error('配置 JSON/JSONC 无效，未修改文件');return obj;
}
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o||{},k);
export function getField(obj,keys){let value=obj;for(const k of keys){if(!own(value,k))return {exists:false};value=value[k];}return {exists:true,value};}
export function setField(obj,keys,field){if(!keys.length)return field.exists?structuredClone(field.value):{};let target=obj;for(const k of keys.slice(0,-1)){if(!target[k]||typeof target[k]!=='object'||Array.isArray(target[k]))target[k]={};target=target[k];}if(field.exists)target[keys.at(-1)]=structuredClone(field.value);else delete target[keys.at(-1)];return obj;}
function canonical(x){if(Array.isArray(x))return x.map(canonical);if(x&&typeof x==='object')return Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])]));return x;}
export const same=(a,b)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b));
export const unionPaths=(...groups)=>[...new Map(groups.flat().map(p=>[JSON.stringify(p),p])).values()];
export function managedPaths(client,objects,catalog=false){
 if(client==='pi'){
  if(catalog==='pi-models')return [...new Set(objects.flatMap(o=>Object.keys(o.providers||{})).filter(isPiGatewayKey))].map(key=>['providers',key]);
  const keys=(container)=>[...new Set(objects.flatMap(container).filter(isPiGatewayKey))];
  return [['defaultProvider'],['defaultModel'],['enabledModels'],['compaction','enabled'],...keys(o=>Object.keys(o.modelThinkingLevels||{})).map(key=>['modelThinkingLevels',key]),...keys(o=>Object.keys(o.compaction?.modelOverrides||{})).flatMap(key=>[['compaction','modelOverrides',key,'reserveTokens'],['compaction','modelOverrides',key,'keepRecentTokens']])];
 }
 if(catalog)return [[]];
 if(client==='codex')return ['model_provider','model','model_catalog_json','model_context_window','model_auto_compact_token_limit','model_auto_compact_token_limit_scope','model_supports_reasoning_summaries','model_reasoning_effort','model_reasoning_summary','model_verbosity'].map(k=>[k]).concat([['model_providers','my_gateway']]);
 if(client==='opencode')return [['model'],['autoupdate'],['compaction','auto'],['compaction','buffer'],['compaction','reserved'],...[...new Set(objects.flatMap(o=>Object.keys(o.provider||{})).filter(k=>k.startsWith('my-gateway-')))].map(k=>['provider',k])];
 const managedEnv=k=>/^ANTHROPIC_(BASE_URL|AUTH_TOKEN|API_KEY|MODEL|SMALL_FAST_MODEL|DEFAULT_.*_MODEL(?:_NAME)?|CUSTOM_HEADERS|CUSTOM_MODEL_OPTION.*)$/.test(k)||/^CLAUDE_CODE_USE_/.test(k)||/^CLAUDE_CODE_(MAX_CONTEXT_TOKENS|DISABLE_1M_CONTEXT|DISABLE_NONESSENTIAL_TRAFFIC|ENABLE_GATEWAY_MODEL_DISCOVERY|AUTO_COMPACT_WINDOW|DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT)$/.test(k)||['NO_PROXY','no_proxy','DISABLE_AUTOUPDATER','DISABLE_AUTO_COMPACT','DISABLE_COMPACT','CLAUDE_AUTOCOMPACT_PCT_OVERRIDE'].includes(k);
 return ['model','modelPicker','availableModels','apiKeyHelper','modelOverrides','autoCompactEnabled','autoCompactWindow'].map(k=>[k]).concat(managedClaudeCompactionIds(objects).map(k=>['modelSettings',k,'autoCompactWindow']),[...new Set(objects.flatMap(o=>Object.keys(o.env||{})).filter(managedEnv))].map(k=>['env',k]));
}
export function renderConfig(text,client,edits,catalog=false){
 if(edits.some(e=>e.keys.length===0))return JSON.stringify(edits.find(e=>!e.keys.length).field.value,null,2);
 if(client==='codex'&&!catalog){let obj=parseConfig(text,client);for(const e of edits)obj=setField(obj,e.keys,e.field);return TOML.stringify(obj);}
 let out=text||'{}';for(const e of edits){out=applyEdits(out,modify(out,e.keys,e.field.exists?e.field.value:undefined,{formattingOptions:{insertSpaces:true,tabSize:2,eol:'\n'}}));}return out;
}
export function managedChanged(current,baseline,paths){return paths.filter(p=>!same(getField(current,p),getField(baseline,p)));}

// Remove only empty managed ancestors that are absent from the desired config.
// Nonempty ancestors (effort, retention policies, foreign providers) and intentional original empty objects survive.
export function cleanupEmptyManagedParents(current,desired,paths,edits){
 const merged=structuredClone(current),out=[...edits];for(const edit of edits)setField(merged,edit.keys,edit.field);
 const parents=unionPaths(paths.flatMap(keys=>keys.slice(0,-1).map((_,i)=>keys.slice(0,i+1)))).sort((a,b)=>b.length-a.length);
 for(const keys of parents){const value=getField(merged,keys);if(!getField(desired,keys).exists&&value.exists&&value.value&&typeof value.value==='object'&&!Array.isArray(value.value)&&!Object.keys(value.value).length){const edit={keys,field:{exists:false}};out.push(edit);setField(merged,keys,edit.field);}}
 return out;
}
