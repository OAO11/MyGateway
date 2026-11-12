import {autoCompactionPolicy,compactionInputBudget,claudeCompactionWindow,claudeUnknownContextWindow} from '../../core/context-compaction.ts';

import {routesFor} from '../../core/routing.ts';

// Inventory edits affect only routes already selected on the client page.
export function claudeCompactionPreviewModels(draft,state){
 if(!state)return[];const next={...state,providers:[...(state.providers||[]).filter(p=>p.id!==draft.id),draft]};
 return routesFor(next,'claude').map(r=>r.model);
}

export function autoCompactionHint(model,client,peerModels=[model]){
 const policy=autoCompactionPolicy(model),budget=compactionInputBudget(model);
 if(!Number.isSafeInteger(policy.contextWindow)||policy.contextWindow<1024||!Number.isSafeInteger(budget)||budget<1)return {targetTokens:null,budgetTokens:null,label:'自动压缩',detail:'请输入有效窗口',title:'窗口和输入/输出预算有效后计算自动压缩目标。'};
 const unknownWindow=claudeUnknownContextWindow(peerModels.map(model=>({model})));
 const tokens=n=>n.toLocaleString('en-US'),budgetTokens=client==='claude'?claudeCompactionWindow(model,unknownWindow):budget;
 const limited=client==='claude'&&budgetTokens>budget;
 const title=`默认自动压缩，与 1M 开关无关。总窗口 ${tokens(policy.contextWindow)} tokens 的 90% 目标为 ${tokens(policy.thresholdTokens)}。`+
  (budget<policy.thresholdTokens?`当前输入预算较小，导出阈值 ${tokens(budget)} tokens，提前压缩以保留输出空间。`:`导出压缩预算 ${tokens(budget)} tokens。`)+
  (budgetTokens<budget?`当前 CLI 原生阈值 ${tokens(budgetTokens)} tokens，按其实际窗口提前压缩。`:'')+
  (client==='claude'&&claudeCompactionWindow(model,unknownWindow)<claudeCompactionWindow(model)?'混合自定义模型共用一个 CLI 窗口声明，按已选模型的最小窗口提前压缩。':'')+
  (limited?'Claude Code 原生窗口设置至少 100K，此预算无法保证精确 90%；请增大窗口/输入预算或降低输出预留。':'CLI 自身模型上限或保留空间可能使压缩更早。')+
  '保存并同步配置后重启 CLI；原生压缩会生成摘要而非仅删消息，需要上游支持该 CLI 的摘要请求。';
 return {targetTokens:policy.thresholdTokens,budgetTokens,label:limited?'自动压缩 · CLI 下限':'自动压缩 · 90% 目标',detail:`${tokens(policy.thresholdTokens)} tokens`,title};
}
