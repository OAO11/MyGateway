import {resolvedReasoningDefault}from'./model-metadata.js';
import { routesFor, fail } from './domain.js';
import { limitSourceInfo, effectiveLimits } from './model-limits.js';
import {compactionInputBudget} from './context-compaction.js';

// Codex 0.164.x / 0.166.x catalog: limits from verified vendor defaults / upstream / manual settings; tool capabilities remain conservative.
export function codexCatalog(state){
 return {models:routesFor(state,'codex').map((r,index)=>{const limits=effectiveLimits(r.model),levels=r.model.reasoningLevels||['high'];return ({
  slug:r.id,display_name:r.label,description:`固定供应商：${r.provider.name} · ${Math.round(limits.contextWindow/1000)}K 上下文（${r.model.context1m?'1M 手动启用':limitSourceInfo(r.model,'contextWindow').label}，需核实）`,
  visibility:'list',supported_in_api:true,priority:index+1,upgrade:null,
  context_window:limits.contextWindow,max_context_window:limits.contextWindow,
  auto_compact_token_limit:compactionInputBudget(r.model),effective_context_window_percent:100,
  default_reasoning_level:resolvedReasoningDefault(r.model),supported_reasoning_levels:levels.map(effort=>({effort,description:`${effort} · verify upstream support`})),
  default_reasoning_summary:'none',supports_reasoning_summaries:false,support_verbosity:false,
  supports_parallel_tool_calls:false,supports_image_detail_original:false,supports_search_tool:false,
  input_modalities:r.model.inputModalities||['text'],shell_type:'shell_command',truncation_policy:{mode:'bytes',limit:10000},
  experimental_supported_tools:[],service_tiers:[],additional_speed_tiers:[],default_service_tier:null,
  base_instructions:'You are a coding assistant working in the user workspace. Follow the user instructions and applicable AGENTS.md. Use the provided tools to inspect files, implement requested changes, and run relevant tests. Respect permission and approval boundaries. Never claim a command or test ran when it did not. Preserve unrelated user changes. Explain what changed and state any unverified limitations. Do not disclose secrets.',
 });})};
}
export function validateCatalogSize(catalog){if(Buffer.byteLength(JSON.stringify(catalog))>1024*1024)throw fail('Codex 目录超过 1 MiB，请减少启用的模型数');return catalog;}
