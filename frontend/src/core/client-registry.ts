// Application catalog and the independent set of supported gateway routing adapters.
export const CLIENT_REGISTRY={
 claude:{label:'Claude Code',command:'claude',packageName:'@anthropic-ai/claude-code',protocol:'messages',alwaysVisible:true,routing:true,help:'https://code.claude.com/docs/en/setup'},
 codex:{label:'Codex',command:'codex',packageName:'@openai/codex',protocol:'responses',alwaysVisible:true,routing:true,help:'https://developers.openai.com/codex/cli/'},
 opencode:{label:'OpenCode',command:'opencode',packageName:'opencode-ai',alwaysVisible:true,routing:true,help:'https://opencode.ai/docs/'},
 gemini:{label:'Gemini CLI',command:'gemini',packageName:'@google/gemini-cli',help:'https://geminicli.com/docs/get-started/installation/'},
 grok:{label:'Grok Build',command:'grok',packageName:'@xai-official/grok',help:'https://x.ai/cli'},
 openclaw:{label:'OpenClaw',command:'openclaw',packageName:'openclaw',help:'https://docs.openclaw.ai/install'},
 pi:{label:'Pi',command:'pi',packageName:'@earendil-works/pi-coding-agent',legacyPackages:['@mariozechner/pi-coding-agent'],routing:true,help:'https://github.com/earendil-works/pi'},
 minimax:{label:'MiniMax Code',command:'mcode',packageName:'@minimax-ai/code',allowScripts:['@minimax-ai/code','better-sqlite3'],help:'https://github.com/MiniMax-AI/minimax-code'},
 kimi:{label:'Kimi Code',command:'kimi',packageName:'@moonshot-ai/kimi-code',help:'https://www.kimi.com/code/docs/en/kimi-code-cli/guides/getting-started'},
 deepseek:{label:'DeepSeek Harness',command:'dsh',packageName:'@deepseek-ai/dsh',preview:true,help:'https://github.com/deepseek-ai/deepseek-harness'}
};
export const APP_IDS=Object.keys(CLIENT_REGISTRY);
// Keep adapter order stable: installed applications do not imply gateway protocol support.
export const CLIENT_IDS=['codex','claude','opencode','pi'];
export const CLIENT_LABELS=Object.fromEntries(APP_IDS.map(id=>[id,CLIENT_REGISTRY[id].label]));
export const CLIENT_PACKAGES=Object.fromEntries([...CLIENT_IDS,...APP_IDS.filter(id=>!CLIENT_IDS.includes(id))].filter(id=>CLIENT_REGISTRY[id].packageName).map(id=>[id,CLIENT_REGISTRY[id].packageName]));
export function installedClientIds(state){return APP_IDS.filter(id=>CLIENT_IDS.includes(id)&&state.clientsDetected?.[id]?.installed===true);}
export function clientProtocol(client,provider,model){
 const entry=CLIENT_REGISTRY[client];if(!entry?.routing)return null;if(entry.protocol)return entry.protocol;
 if(client==='opencode')return model.opencodeProtocol||'chat';
 return ['responses','messages','chat'].find(protocol=>provider.protocols.includes(protocol))||null;
}
// Both pages use the application catalog order, with installed clients first.
export function clientApplicationGroups(state){return {installed:APP_IDS.filter(id=>state.clientsDetected?.[id]?.installed),missing:APP_IDS.filter(id=>!state.clientsDetected?.[id]?.installed)};}
export function visibleClientIds(state){const {installed,missing}=clientApplicationGroups(state);return [...installed,...missing].filter(id=>CLIENT_IDS.includes(id)).filter(id=>CLIENT_REGISTRY[id].alwaysVisible||state.clientsDetected?.[id]?.installed||state.syncStatus?.[id]||state.backups?.some(b=>b.client===id)||state.clients?.[id]?.modelIds?.length);}
