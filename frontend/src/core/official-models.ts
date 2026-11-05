// Official documentation snapshot, reviewed 2026-10-29. Never fetched during inference.
// Values describe the model vendor, not the entitlement/capacity of a reseller route.
export const OFFICIAL_REVIEWED_AT='2026-10-29';
const openai=(ids,contextWindow,maxOutput)=>ids.map(id=>({id,vendor:'OpenAI',contextWindow,maxOutput,sourceUrl:`https://developers.openai.com/api/docs/models/${id}`}));
const claude=(ids,contextWindow,maxOutput,sourceUrl)=>ids.map(id=>({id,vendor:'Anthropic',contextWindow,maxOutput,sourceUrl}));
export const OFFICIAL_MODELS=[
 ...openai(['gpt-5','gpt-5-mini','gpt-5-nano','gpt-5.1','gpt-5.1-codex','gpt-5.1-codex-max','gpt-5.2','gpt-5.2-codex','gpt-5.3-codex'],400000,128000),
 ...openai(['gpt-5.4','gpt-5.6-sol','gpt-6-astra','gpt-6.1-sol'],1050000,128000),
 ...openai(['gpt-4.1','gpt-4.1-mini','gpt-4.1-nano'],1047576,32768),
 ...openai(['gpt-4o','gpt-4o-mini'],128000,16384),
 ...openai(['o3','o4-mini'],200000,100000),
 ...claude(['claude-fable-5-1','claude-fable-5','claude-mythos-5-1','claude-mythos-5','claude-mythos-preview','claude-opus-5-5','claude-opus-5','claude-opus-4-8','claude-opus-4-7','claude-opus-4-6','claude-sonnet-5-5','claude-sonnet-5','claude-sonnet-4-6','claude-haiku-5-5'],1000000,128000,'https://platform.claude.com/docs/en/build-with-claude/context-windows#context-window-sizes-by-model'),
 ...['opus','sonnet','haiku'].map(line=>({id:`claude-${line}-4-5`,vendor:'Anthropic',contextWindow:200000,maxOutput:64000,sourceUrl:`https://platform.claude.com/docs/en/models/${line}-4-5/overview`})),
 // Google publishes input and output limits separately, rather than a combined total.
 // Our total is explicitly derived, not misrepresented as an official combined limit.
 ...['gemini-2.5-pro','gemini-2.5-flash'].map(id=>({id,vendor:'Google',contextWindow:1048576+65536,maxInput:1048576,maxOutput:65536,contextDerived:true,sourceUrl:`https://ai.google.dev/gemini-api/docs/models/${id}`})),
 {id:'glm-5',vendor:'Z.ai',contextWindow:200000,maxOutput:128000,sourceUrl:'https://docs.bigmodel.cn/cn/guide/models/text/glm-5'},
 ...['deepseek-flash','deepseek-v4-pro'].map(id=>({id,vendor:'DeepSeek',contextWindow:1000000,maxOutput:384000,sourceUrl:'https://api-docs.deepseek.com/quick_start/pricing'}))
].map(m=>({...m,reviewedAt:OFFICIAL_REVIEWED_AT}));
const aliases={
 'claude-opus-4-5-20251101':'claude-opus-4-5',
 'claude-sonnet-4-5-20250929':'claude-sonnet-4-5',
 'claude-haiku-4-5-20251001':'claude-haiku-4-5'
};
export function findOfficialModel(id,selectedId){
 if(selectedId)return OFFICIAL_MODELS.find(m=>m.id===selectedId)||null;
 let normalized=String(id||'').toLowerCase().split('/').at(-1).replace(/\[1m\]$/i,'');
 // Only normalize the common omitted hyphen spelling; never fuzzy-match a model family.
 normalized=normalized.replace(/^gpt(?=\d)/,'gpt-');
 return OFFICIAL_MODELS.find(m=>m.id===(aliases[normalized]||normalized))||null;
}
