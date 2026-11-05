import {effectiveLimits} from './model-limits.ts';
import {OFFICIAL_MODELS} from './official-models.ts';

// 1M changes effectiveLimits, never whether compaction is enabled.
export function autoCompactionPolicy(model){
 const {contextWindow}=effectiveLimits(model);
 return {contextWindow,thresholdTokens:Math.floor(contextWindow*90/100),percent:90,buffer:'10%'};
}
export function compactionInputBudget(model){
 return Math.min(effectiveLimits(model).maxInput,autoCompactionPolicy(model).thresholdTokens);
}
const claudeFamily=/claude-(?:opus|sonnet|haiku|fable|mythos)(?:[-./]|$)|^(?:opus|sonnet|haiku|fable|mythos)(?:\[1m\])?$/i;
// Claude prioritizes a saved canonical-name window over a gateway route window, even in the same file.
const claudeIds=OFFICIAL_MODELS.map(m=>m.id).filter(id=>id.startsWith('claude-')).sort((a,b)=>b.length-a.length);
export function claudeCanonicalModelId(value){
 const id=String(value).toLowerCase().replaceAll('.','-');
 return claudeIds.find(canonical=>{const at=id.indexOf(canonical),next=id[at+canonical.length];return at>=0&&(next===undefined||'-@:/_['.includes(next));})||null;
}
// Only documented native 1M variants, never arbitrary future names.
const nativeClaude1m=new Set(['claude-fable-5','claude-fable-5-1','claude-sonnet-5','claude-sonnet-5-5','claude-haiku-5-5','claude-opus-4-7','claude-opus-4-8','claude-opus-5','claude-opus-5-5']);
export function claudeUnknownContextWindow(rows){
 const windows=rows.filter(r=>effectiveLimits(r.model).contextWindow<1000000&&!claudeFamily.test(r.model.id)).map(r=>effectiveLimits(r.model).contextWindow);
 // Claude exposes one global declaration for unknown non-1M IDs. Use the smallest, never overstate a smaller model.
 return windows.length?Math.min(...windows):200000;
}
export function claudeCompactionWindow(model,unknownContextWindow = undefined){
 const {contextWindow}=effectiveLimits(model);
 const nativeWindow=contextWindow>=1000000||/\[1m\]/i.test(model.id)||nativeClaude1m.has(claudeCanonicalModelId(model.id))?1000000:
  claudeFamily.test(model.id)?200000:(unknownContextWindow??contextWindow);
 const threshold=Math.min(compactionInputBudget(model),Math.floor(nativeWindow*90/100));
 // Claude's documented setting range; smaller input budgets need an explicit limitation notice in the UI.
 return Math.max(100000,Math.min(1000000,threshold));
}
export const isGatewayModelId=id=>/^p_[a-f0-9]{12}\//.test(id);
export function managedClaudeCompactionIds(objects){
 const routes=[...new Set(objects.flatMap(o=>Object.keys(o.modelSettings||{})).filter(isGatewayModelId))];
 const canonical=new Set(routes.map(claudeCanonicalModelId).filter(Boolean));
 const aliases=objects.flatMap(o=>Object.keys(o.modelSettings||{})).filter(id=>canonical.has(claudeCanonicalModelId(id)));
 return [...new Set([...routes,...canonical,...aliases])];
}
export function claudeCompactionSettings(existing,rows){
 if(existing!=null&&(typeof existing!=='object'||Array.isArray(existing)))throw new Error('Claude modelSettings 必须是对象，未修改原配置');
 const settings=structuredClone(existing||{}),unknownWindow=claudeUnknownContextWindow(rows);
 const canonical=new Set([...Object.keys(settings).filter(isGatewayModelId),...rows.map(r=>r.id)].map(claudeCanonicalModelId).filter(Boolean));
 for(const id of Object.keys(settings)){
  if(!isGatewayModelId(id)&&!canonical.has(claudeCanonicalModelId(id)))continue;
  if(!settings[id]||typeof settings[id]!=='object'||Array.isArray(settings[id]))throw new Error('Claude 网关模型设置无效，未修改原配置');
  // Remove only the canonical/alias WINDOW override, not effort. Then the raw route window can win,
  // so 1M and 200K routes of the same native model do not inherit one shared canonical threshold.
  delete settings[id].autoCompactWindow;
  if(!Object.keys(settings[id]).length)delete settings[id];
 }
 for(const row of rows)settings[row.id]={...settings[row.id],autoCompactWindow:claudeCompactionWindow(row.model,unknownWindow)};
 return settings;
}
