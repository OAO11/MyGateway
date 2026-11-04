import {buildPiFiles}from'./pi-config.js';
import {parseConfig,getField,setField,same,managedPaths,renderConfig,cleanupEmptyManagedParents}from'./managed-config.js';
import {effectiveLimits} from './model-limits.js';
import {claudeCompactionSettings,claudeUnknownContextWindow,compactionInputBudget} from './context-compaction.js';
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import {createHash} from 'node:crypto';
import TOML from '@iarna/toml';import {parse as parseJsonc,modify,applyEdits} from 'jsonc-parser';
import {CLIENTS,routesFor,fail} from './domain.js';import {atomicWrite} from './store.js';import {codexCatalog,validateCatalogSize} from './catalog.js';
const hash=x=>createHash('sha256').update(x).digest('hex');
const read=p=>fs.existsSync(p)?fs.readFileSync(p,'utf8').replace(/^\uFEFF/,''):'';
export function clientPaths({home=os.homedir(),env=process.env}={}){
 const codexHome=env.CODEX_HOME||path.join(home,'.codex'),claudeHome=env.CLAUDE_CONFIG_DIR||path.join(home,'.claude');
 const opDir=path.join(env.XDG_CONFIG_HOME||path.join(home,'.config'),'opencode');
 return {codex:path.resolve(codexHome,'config.toml'),codexCatalog:path.resolve(codexHome,'my-gateway-models.json'),
 pi:path.resolve(env.PI_CODING_AGENT_DIR||path.join(home,'.pi','agent'),'settings.json'),piModels:path.resolve(env.PI_CODING_AGENT_DIR||path.join(home,'.pi','agent'),'models.json'),
 claude:path.resolve(claudeHome,'settings.json'),opencode:path.resolve(env.OPENCODE_CONFIG||(fs.existsSync(path.join(opDir,'opencode.jsonc'))?path.join(opDir,'opencode.jsonc'):path.join(opDir,'opencode.json')))};
}
function jsonFile(p,reader=read){const text=reader(p)||'{}';const errors=[];const obj=parseJsonc(text,errors,{allowTrailingComma:true,disallowComments:false});if(errors.length||!obj||Array.isArray(obj)||typeof obj!=='object')throw fail(`配置文件 JSON/JSONC 无效，未修改：${p}`);return {text,obj};}
function patched(text,edits){for(const [keys,value]of edits)text=applyEdits(text,modify(text,keys,value,{formattingOptions:{insertSpaces:true,tabSize:2,eol:'\n'}}));return text;}
export function buildClientFiles(client,state,paths,{reader=read}={}){
 const rows=routesFor(state,client);if(!rows.length)throw fail('此客户端没有可用模型，请先选择供应商与模型');
 const root=`http://127.0.0.1:${state.port}`;const selected=rows.find(r=>r.id===state.clients[client].defaultModel)||rows[0];
 if(client==='codex'){
  let c;try{c=TOML.parse(reader(paths.codex));}catch{throw fail('Codex TOML 解析失败，未修改原文件');}
  c.model_provider='my_gateway';c.model=selected.id;
  c.model_catalog_json=paths.codexCatalog;
  // Remove global capability overrides so switching between differently sized models uses per-model metadata.
  for(const k of ['model_context_window','model_auto_compact_token_limit','model_auto_compact_token_limit_scope','model_supports_reasoning_summaries','model_reasoning_effort','model_reasoning_summary','model_verbosity'])delete c[k];
  c.model_providers||={};c.model_providers.my_gateway={name:'My Gateway',base_url:root+'/codex/v1',wire_api:'responses',requires_openai_auth:false,
   experimental_bearer_token:state.gatewayToken,model_catalog_url:root+'/codex/v1/models',request_max_retries:0,stream_max_retries:0,supports_websockets:false};
  const catalog=validateCatalogSize(codexCatalog(state));
  // Local file deliberately takes precedence: reliable startup without official discovery.
  return [{path:paths.codexCatalog,content:JSON.stringify(catalog,null,2)},{path:paths.codex,content:TOML.stringify(c)}];
 }
 if(client==='claude'){
  const {text,obj}=jsonFile(paths.claude,reader);const env={...obj.env};
  for(const k of Object.keys(env))if(/^ANTHROPIC_(BASE_URL|AUTH_TOKEN|API_KEY|MODEL|SMALL_FAST_MODEL|DEFAULT_.*_MODEL(?:_NAME)?|CUSTOM_HEADERS|CUSTOM_MODEL_OPTION.*)$/.test(k)||/^CLAUDE_CODE_USE_/.test(k)||/^CLAUDE_CODE_(MAX_CONTEXT_TOKENS|DISABLE_1M_CONTEXT|AUTO_COMPACT_WINDOW)$/.test(k)||k==='CLAUDE_AUTOCOMPACT_PCT_OVERRIDE')delete env[k];
  const modelName=r=>effectiveLimits(r.model).contextWindow>=1000000&&!/\[1m\]$/i.test(r.id)?r.id+'[1m]':r.id;
  const defaultId=modelName(selected);
  Object.assign(env,{ANTHROPIC_BASE_URL:root+'/claude',ANTHROPIC_AUTH_TOKEN:state.gatewayToken,
   ANTHROPIC_DEFAULT_OPUS_MODEL:defaultId,ANTHROPIC_DEFAULT_SONNET_MODEL:defaultId,ANTHROPIC_DEFAULT_HAIKU_MODEL:defaultId,ANTHROPIC_DEFAULT_FABLE_MODEL:defaultId,
   ANTHROPIC_SMALL_FAST_MODEL:defaultId,CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1',CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY:'0',CLAUDE_CODE_DISABLE_1M_CONTEXT:'0',
   DISABLE_AUTOUPDATER:'1',DISABLE_AUTO_COMPACT:'0',DISABLE_COMPACT:'0',CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT:'0',
   CLAUDE_CODE_MAX_CONTEXT_TOKENS:String(claudeUnknownContextWindow(rows)),
   NO_PROXY:addNoProxy(env.NO_PROXY||process.env.NO_PROXY||''),no_proxy:addNoProxy(env.no_proxy||process.env.no_proxy||'')});
  const edits=[[['env'],env],[['model'],defaultId],[['modelPicker'],{replaceBuiltInOptions:true,options:rows.map(r=>({model:modelName(r),label:r.label,description:`固定路由 · ${Math.round(effectiveLimits(r.model).contextWindow/1000)}K（需上游支持）`}))}],
   [['availableModels'],rows.map(modelName)],[['apiKeyHelper'],undefined],[['modelOverrides'],undefined],[['autoCompactEnabled'],true],[['autoCompactWindow'],undefined],[['modelSettings'],claudeCompactionSettings(obj.modelSettings,rows)]];
  return [{path:paths.claude,content:patched(text,edits)}];
 }
 if(client==='opencode'){
  const {text,obj}=jsonFile(paths.opencode,reader);const provider={...obj.provider};for(const k of Object.keys(provider))if(k.startsWith('my-gateway-'))delete provider[k];
  const npmMap={chat:'@ai-sdk/openai-compatible',responses:'@ai-sdk/openai',messages:'@ai-sdk/anthropic'};
  for(const r of rows){const protocol=r.model.opencodeProtocol,key=`my-gateway-${r.provider.id}-${protocol}`;
   provider[key]||={name:r.provider.name+(r.provider.protocols.length>1?` · ${protocol}`:''),npm:npmMap[protocol],options:{baseURL:`${root}/opencode/${r.provider.id}/v1`,apiKey:state.gatewayToken},models:{}};
   provider[key].models[r.id]={id:r.id,name:r.model.displayName||r.model.id,limit:{context:effectiveLimits(r.model).contextWindow,input:compactionInputBudget(r.model),output:effectiveLimits(r.model).maxOutput}};
  }
  const keys=Object.keys(provider).filter(k=>k.startsWith('my-gateway-'));
  if(Array.isArray(obj.enabled_providers)&&keys.some(k=>!obj.enabled_providers.includes(k)))throw fail('OpenCode enabled_providers 限制阻止新供应商，请先在现有配置管理工具中解除冲突');
  if(Array.isArray(obj.disabled_providers)&&keys.some(k=>obj.disabled_providers.includes(k)))throw fail('OpenCode disabled_providers 禁用了本工具的供应商，请先解除冲突');
  // OpenCode 1.19.4 ignores buffer percentages. A per-model usable input budget
  // drives its native overflow/compaction check; reserved=0 avoids a second global margin.
  const chosen=`my-gateway-${selected.provider.id}-${selected.model.opencodeProtocol}/${selected.id}`;
  return [{path:paths.opencode,content:patched(text,[[['provider'],provider],[['model'],chosen],[['autoupdate'],false],[['compaction','auto'],true],[['compaction','reserved'],0],[['compaction','buffer'],undefined]])}];
 }
 if(client==='pi')return buildPiFiles(state,paths,rows,selected,{reader});
 throw fail('未知客户端');
}
function addNoProxy(value){return [...new Set([...value.split(',').filter(Boolean),'127.0.0.1','localhost'])].join(',');}

export function clientConfigSignature(client,state){
 try{
  const paths={codex:'config.toml',codexCatalog:'my-gateway-models.json',claude:'settings.json',opencode:'opencode.json',pi:'pi-settings.json',piModels:'pi-models.json'};
  const files=buildClientFiles(client,state,paths,{reader:()=>''});return hash(JSON.stringify(files));
 }catch{return hash(`unavailable:${client}`);}
}
export function reconcileSyncStatus(state){
 for(const client of CLIENTS){const status=state.syncStatus?.[client];if(status?.signature)status.dirty=status.signature!==clientConfigSignature(client,state);}
 return state;
}
export class ConfigSync{
 constructor(dir,paths,codec={encrypt:x=>x,decrypt:x=>x}){this.dir=path.join(dir,'backups');this.paths=paths;this.codec=codec;}
 journal(client){if(!CLIENTS.includes(client))throw fail('未知客户端');return path.join(this.dir,client+'.json');}
 readJournal(client){const p=this.journal(client);if(!fs.existsSync(p))return null;const j=JSON.parse(fs.readFileSync(p,'utf8'));const allowed=[this.paths[client],...(client==='codex'?[this.paths.codexCatalog]:client==='pi'?[this.paths.piModels]:[])];if(!Array.isArray(j.files)||j.files.some(f=>!allowed.includes(f.path)))throw fail('备份路径与当前客户端目录不匹配');return j;}
 list(){return CLIENTS.flatMap(c=>{const j=this.readJournal(c);return j?[{client:c,time:j.time,files:j.files.map(f=>f.path)}]:[];});}
 decode(value){return value===null?null:Buffer.from(this.codec.decrypt(value),'base64');}
 encode(value){return value===null?null:this.codec.encrypt(Buffer.from(value).toString('base64'));}
 plan(client,state,restoring=false){
  if(fs.existsSync(this.journal(client)+'.pending'))throw fail('检测到上次配置写入未完成，已保留加密备份；请先处理 pending 记录，避免覆盖现场');
  const journal=this.readJournal(client);if(restoring&&!journal)throw fail('此客户端没有可恢复的备份');
  const generated=restoring?journal.files.map(f=>({path:f.path,content:this.decode(f.original)?.toString('utf8')||''})):buildClientFiles(client,state,this.paths);
  const conflicts=[],files=[];
  for(const target of generated){
   const prior=journal?.files.find(f=>f.path===target.path),exists=fs.existsSync(target.path),bytes=exists?fs.readFileSync(target.path):null;
   const catalog=client==='pi'&&target.path===this.paths.piModels?'pi-models':client==='codex'&&target.path===this.paths.codexCatalog;
   const currentText=bytes?.toString('utf8').replace(/^\uFEFF/,'')||'',current=parseConfig(currentText,client,catalog),desired=parseConfig(target.content,client,catalog);
   const originalBytes=prior?this.decode(prior.original):bytes;
   const original=parseConfig(originalBytes?.toString('utf8').replace(/^\uFEFF/,'')||'',client,catalog);
   let baseline=null;
   if(prior?.applied)baseline=parseConfig(this.decode(prior.applied).toString('utf8'),client,catalog);
   else if(prior&&bytes&&hash(bytes)===prior.hash)baseline=current;
   const intent=prior?.desired?parseConfig(this.decode(prior.desired).toString('utf8'),client,catalog):baseline;
   // Recompute ownership from supported schemas; never trust arbitrary paths in an editable journal.
   const paths=managedPaths(client,[original,current,desired,baseline||{}],catalog);
   const edits=[];
   for(const keys of paths){
    const c=getField(current,keys),d=getField(desired,keys),b=baseline?getField(baseline,keys):null;
    if(same(c,d))continue;
    // A CLI may save a different default model locally. Keep a valid local choice while the app's default is unchanged.
    const softModel=!restoring&&keys.length===1&&keys[0]==='model'&&baseline&&intent&&same(d,getField(intent,keys))&&typeof c.value==='string';
    const validModel=softModel&&(client==='claude'?desired.availableModels?.includes(c.value):client==='codex'?routesFor(state,'codex').some(r=>r.id===c.value):Object.entries(desired.provider||{}).some(([pid,p])=>Object.keys(p.models||{}).some(mid=>`${pid}/${mid}`===c.value)));
    if(softModel&&validModel)continue;
    const changed=prior&&(!baseline||!same(c,b));
    if(changed)conflicts.push({file:target.path,field:keys.join('.')||'(模型目录)',reason:baseline?'受管字段已被外部修改':'旧版备份缺少逐字段基线'});
    edits.push({keys,field:d});
   }
   const cleanedEdits=cleanupEmptyManagedParents(current,desired,paths,edits);
   let content=cleanedEdits.length?renderConfig(currentText,client,cleanedEdits,catalog):currentText;
   if(restoring&&prior&&baseline&&same(current,baseline)){let unmanaged=structuredClone(current),oldUnmanaged=structuredClone(original);for(const keys of paths){unmanaged=setField(unmanaged,keys,{exists:false});oldUnmanaged=setField(oldUnmanaged,keys,{exists:false});}if(same(unmanaged,oldUnmanaged))content=originalBytes;}
   if(restoring&&prior&&originalBytes===null&&content!==null){const restored=parseConfig(content?.toString()||'',client,catalog),containers=new Set(paths.filter(p=>p.length>1).map(p=>p[0]));if(Object.keys(restored).every(k=>containers.has(k)&&restored[k]&&typeof restored[k]==='object'&&!Array.isArray(restored[k])&&!Object.keys(restored[k]).length))content=null;}
   // Track current desired ownership only; baseline is the merged output actually installed.
   files.push({path:target.path,content:content===null?null:Buffer.from(content),before:bytes,original:originalBytes,desired:Buffer.from(target.content),managedPaths:paths});
  }
  const token=hash(JSON.stringify({client,restoring,journal:journal?hash(JSON.stringify(journal)):null,files:files.map(f=>[f.path,f.before===null?null:hash(f.before),f.content===null?null:hash(f.content)])}));
  return {client,files,conflicts,token,journal,restoring};
 }
 preview(client,state,restoring=false){const p=this.plan(client,state,restoring);return{client,token:p.token,conflicts:p.conflicts,files:p.files.map(f=>f.path),legacy:!!p.journal&&p.journal.version!==2};}
 execute(plan,{expected,force=false}={}){
  if(expected&&expected!==plan.token)throw fail('配置在预览后再次变化，请重新确认后重试');
  if(plan.conflicts.length&&!force)throw fail('配置存在受管字段冲突，请预览并确认合并：'+plan.conflicts.map(c=>c.field).join('、'));
  const jp=this.journal(plan.client),time=new Date().toISOString();
  // Always preserve a separate encrypted pre-write snapshot, including external edits and legacy state.
  const safety=path.join(this.dir,'safety',`${plan.client}-${Date.now()}-${Math.random().toString(16).slice(2)}.json`);
  atomicWrite(safety,JSON.stringify({time,client:plan.client,files:plan.files.map(f=>({path:f.path,content:this.encode(f.before)}))},null,2));
  const journal={version:2,client:plan.client,time,files:plan.files.map(f=>({path:f.path,hash:f.content===null?null:hash(f.content),original:this.encode(f.original),applied:this.encode(f.content),desired:this.encode(f.desired),managedPaths:f.managedPaths}))};
  atomicWrite(jp+'.pending',JSON.stringify(journal,null,2));
  const written=[];
  try{
   for(const f of plan.files){const actual=fs.existsSync(f.path)?fs.readFileSync(f.path):null;if((actual===null)!==(f.before===null)||(actual&&hash(actual)!==hash(f.before)))throw fail('配置在写入前再次变化，请重试');}
   for(const f of plan.files){if(f.content===null){if(fs.existsSync(f.path))fs.unlinkSync(f.path);}else atomicWrite(f.path,f.content);written.push(f);}
   if(plan.restoring)fs.unlinkSync(jp);else atomicWrite(jp,JSON.stringify(journal,null,2));
  }catch(e){for(const f of written){const actual=fs.existsSync(f.path)?fs.readFileSync(f.path):null;if((actual===null)!==(f.content===null)||(actual&&hash(actual)!==hash(f.content)))continue;if(f.before===null){if(fs.existsSync(f.path))fs.unlinkSync(f.path);}else atomicWrite(f.path,f.before);}throw e;}
  finally{if(fs.existsSync(jp+'.pending'))fs.unlinkSync(jp+'.pending');}
  return {client:plan.client,files:plan.files.map(f=>f.path),time,restored:plan.restoring};
 }
 apply(client,state,options){return this.execute(this.plan(client,state),options);}
 restore(client,options){return this.execute(this.plan(client,null,true),options);}
 matches(client,state){try{const p=this.plan(client,state);return !p.conflicts.length&&p.files.every(f=>f.before!==null&&f.content!==null&&same(parseConfig(f.before.toString(),client,f.path===this.paths.codexCatalog),parseConfig(f.content.toString(),client,f.path===this.paths.codexCatalog)));}catch{return false;}}
}
