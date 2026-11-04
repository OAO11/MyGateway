import {createReasoningEditor}from'./reasoning-editor.js';
import {autoCompactionHint,claudeCompactionPreviewModels}from'./context-compaction-view.js';
import {prepareModelLimits,effectiveLimits,limitSources,limitSourceInfo,upstreamLimitFields,applyOfficialDefaults}from'../core/model-limits.js';
import {modelMetadata,normalizeModelSettings,applyRelayPreset,formatTokens,reasoningSummary}from'../core/model-metadata.js';
import {OFFICIAL_MODELS,findOfficialModel}from'../core/official-models.js';

export function createModelEditor({getDraft,getState=()=>null,readDraft,api,toast,confirmAction,esc,icon}){
 const $=s=>document.querySelector(s);
 let active='codex',pickerSearch='',selectedOnly=false,beforePicker=null,fetching=false,expanded=new Set();
 const draft=()=>getDraft();
 const metadata=m=>modelMetadata(m.id,m.officialModelId);
 function selected(){return draft().models.map((m,i)=>({m,i})).filter(({m})=>m.listed!==false);}
 function candidates(){return draft().models.map((m,i)=>({m,i}));}
 function filtered(ignoreSelected=false){return candidates().filter(({m})=>(!selectedOnly||ignoreSelected||m.listed!==false)&&(m.id+' '+(m.displayName||'')).toLowerCase().includes(pickerSearch.toLowerCase()));}
 function normalize(m){return normalizeModelSettings(prepareModelLimits(m));}
 function applySelected(m,checked){m.listed=checked;}
 function source(m,field){const info=limitSourceInfo(m,field);return `<span class="limit-source ${info.source}" data-source-field="${field}" title="${esc(info.title)}">${esc(info.label)}</span>`;}
 function limitInput(m,i,field){const context=field==='contextWindow',oneM=m.context1m&&field!=='maxOutput';return `<div class="limit-cell"><input aria-label="${context?'上下文窗口':field==='maxInput'?'最大输入预算':'最大输出'}" type="number" min="${context?1024:1}" ${context?'max="10000000"':''} data-model="${i}" data-field="${field}" value="${oneM?effectiveLimits(m)[field]:m[field]}" ${oneM?'disabled':''}>${oneM?`<span class="limit-source manual" title="基础值 ${m[field]}，取消 1M 即恢复">${context?'1M 已启用':'1M 输入预算'}</span>`:source(m,field)}</div>`;}
 function compactionInfo(m,i){const h=autoCompactionHint(m,active,claudeCompactionPreviewModels(draft(),getState()));return `<small class="auto-compaction-hint" data-auto-compaction="${i}" data-target="${h.targetTokens??''}" data-threshold="${h.budgetTokens??''}" title="${esc(h.title)}"><span>${esc(h.label)}</span><span>${esc(h.detail)}</span></small>`;}
 const reasoningEditor=createReasoningEditor({getModel:index=>draft()?.models[index],onChange(index,model){
  const label=$(`#model-list [data-reasoning-default-label="${index}"]`);
  if(label)label.textContent=`默认：${model.reasoningDefault==='auto'?'自动':model.reasoningDefault}`;
 }});
 function reasoningControl(m,i){return `<button type="button" class="reasoning-trigger" data-reasoning-editor="${i}" data-model="${i}" data-field="reasoningLevels" aria-label="思考等级" aria-haspopup="dialog" aria-controls="reasoning-popover" aria-expanded="false" title="点击独立勾选等级并设置默认值"><span class="reasoning-summary">${esc(reasoningSummary(m))}</span><span aria-hidden="true">⌄</span></button><small class="reasoning-default-label" data-reasoning-default-label="${i}">默认：${m.reasoningDefault==='auto'?'自动':esc(m.reasoningDefault||'自动')}</small>`;}
 function advanced(m,i){const official=findOfficialModel(m.id,m.pendingOfficialModelId||m.officialModelId);return `<tr class="advanced-row" ${expanded.has(i)?'':'hidden'}><td colspan="7"><div class="advanced-grid"><label>最大输入预算 ${limitInput(m,i,'maxInput')}</label><label>最大输出 ${limitInput(m,i,'maxOutput')}</label><label>OpenCode 协议<select data-model="${i}" data-field="opencodeProtocol">${[['chat','Chat'],['responses','Responses'],['messages','Messages']].map(([v,l])=>`<option value="${v}" ${m.opencodeProtocol===v?'selected':''}>${l}</option>`).join('')}</select></label><label class="image-option"><input type="checkbox" data-model="${i}" data-field="image" ${m.inputModalities.includes('image')?'checked':''}>支持图片输入</label></div><div class="template-row"><select data-model="${i}" data-field="officialTemplate" aria-label="官网参数模板"><option value="">未匹配官网模板</option>${OFFICIAL_MODELS.map(o=>`<option value="${o.id}" ${official?.id===o.id?'selected':''}>${o.id}</option>`).join('')}</select><button type="button" class="text-button" data-apply-official="${i}">应用官网参数</button><button type="button" class="text-button" data-apply-relay="${i}" ${metadata(m)?'':'disabled'}>应用中转预设</button><span class="metadata-source">${metadata(m)?`元数据：${esc(metadata(m).source)} · ${esc(metadata(m).reviewedAt)}`:'未知模型，请手动确认'}</span></div><p class="advanced-note">输入/输出设置与 1M 开关对该供应商模型共享；改变请求模型不改变路由 ID。推理/图片资料未经过真实上游验证。</p></td></tr>`;}
 function render(){
  reasoningEditor.close();
  if(!draft())return;
  const rows=selected();$('#model-count').textContent=rows.length;$('#editor-client-name').textContent='供应商模型';
  $('#model-list').innerHTML=rows.length?`<table class="table selected-model-table"><thead><tr><th>菜单显示名</th><th>实际请求模型</th><th>上下文窗口</th><th>思考等级</th><th title="声明此供应商可使用 1M，取消恢复基础窗口">1M</th><th></th><th></th></tr></thead><tbody>${rows.map(({m,i})=>`<tr class="selected-model-row" data-selected-model="${i}"><td><input data-model="${i}" data-field="displayName" aria-label="菜单显示名" value="${esc(m.displayName||m.id)}"><small class="original-model-id" title="固定路由 ID 使用此原始模型 ID">${esc(m.id)}</small></td><td><input data-model="${i}" data-field="requestModel" aria-label="实际请求模型" value="${esc(m.requestModel||m.id)}" list="request-model-options"></td><td>${limitInput(m,i,'contextWindow')}${compactionInfo(m,i)}</td><td>${reasoningControl(m,i)}</td><td class="center"><input type="checkbox" aria-label="启用 1M" data-model="${i}" data-field="context1m" ${m.context1m?'checked':''}></td><td><button type="button" class="icon-button" data-advanced="${i}" aria-label="高级设置" title="高级参数">${icon('settings')}</button></td><td><button type="button" class="icon-button" data-remove-selected="${i}" aria-label="移除已选模型" title="从供应商模型库移除">${icon('trash')}</button></td></tr>${advanced(m,i)}`).join('')}</tbody></table>`:`<div class="selected-empty">供应商模型库还没有模型。点击「选择模型」从上游目录勾选，或手动添加。</div>`;
  $('#request-model-options').innerHTML=draft().models.map(m=>`<option value="${esc(m.id)}"></option>`).join('');
 }
 function redraw(){const el=$('#model-list'),top=el.scrollTop,left=el.scrollLeft;render();el.scrollTop=top;el.scrollLeft=left;}
 function renderPicker(){
  const rows=filtered(),all=candidates(),count=all.filter(({m})=>m.listed!==false).length;
  $('#picker-client').textContent='供应商模型库';
  $('#picker-protocol-note').hidden=true;$('#picker-summary').textContent=`已选 ${count} / 共 ${all.length}`;
  $('#picker-only-selected').checked=selectedOnly;$('#picker-refresh').disabled=fetching;
  $('#picker-models').innerHTML=rows.length?rows.map(({m,i})=>{
   const meta=metadata(m),sources=limitSources(m),known=m.context1m||meta||['manual','upstream'].includes(sources.contextWindow);
   const parts=[known?formatTokens(effectiveLimits(m).contextWindow):'上下文待确认',...(m.reasoningLevels.length||meta?.reasoning?['推理']:[]),...(m.inputModalities.includes('image')?['图片']:[])];
   return `<label class="picker-model-row"><input type="checkbox" data-picker-model="${i}" ${m.listed!==false?'checked':''}><span class="picker-model-name" title="${esc(m.id)}">${esc(m.id)}</span><span class="picker-model-caps" title="${esc(limitSourceInfo(m,'contextWindow').title)}">${parts.join(' · ')}</span><span class="picker-model-vendor">${esc(meta?.vendor||'未知')}</span></label>`;
  }).join(''):'<div class="picker-empty">没有匹配的模型</div>';
 }
 async function fetchModels(){if(fetching)return false;fetching=true;$('#discover').disabled=true;$('#picker-refresh').disabled=true;$('#form-error').textContent='';$('#picker-error').textContent='';try{
  const result=await api('discover',readDraft());draft().models=result.models.map(normalize);draft().lastDiscovery=result.lastDiscovery;return true;
 }catch(e){$('#form-error').textContent=e.message;$('#picker-error').textContent=e.message;return false;}finally{fetching=false;$('#discover').disabled=false;$('#picker-refresh').disabled=false;render();}}
 async function openPicker(){$('#picker-error').textContent='';if(!draft().models.length&&!await fetchModels())return;beforePicker=draft().models.filter(m=>m.listed!==false).map(m=>m.id);pickerSearch='';selectedOnly=false;$('#picker-search').value='';renderPicker();$('#model-picker-dialog').showModal();$('#picker-search').focus();}
 function closePicker(cancel){if(cancel&&beforePicker){const saved=new Set(beforePicker);for(const m of draft().models)m.listed=saved.has(m.id);}beforePicker=null;$('#model-picker-dialog').close();render();}
 const run=fn=>async e=>{try{await fn(e);}catch(error){toast(error.message,true);}};
 $('#discover').onclick=run(openPicker);$('#picker-refresh').onclick=run(async()=>{if(await fetchModels())renderPicker();});
 $('#picker-search').oninput=e=>{pickerSearch=e.target.value;renderPicker();};$('#picker-only-selected').onchange=e=>{selectedOnly=e.target.checked;renderPicker();};
 $('#picker-all').onclick=()=>{for(const {m}of filtered(true))applySelected(m,true);renderPicker();};$('#picker-none').onclick=()=>{for(const {m}of filtered(true))applySelected(m,false);renderPicker();};
 $('#picker-models').onchange=e=>{if(e.target.dataset.pickerModel!==undefined){applySelected(draft().models[+e.target.dataset.pickerModel],e.target.checked);renderPicker();}};
 $('#picker-done').onclick=()=>closePicker(false);$('#picker-cancel').onclick=()=>closePicker(true);$('#picker-close').onclick=()=>closePicker(true);$('#model-picker-dialog').oncancel=e=>{e.preventDefault();closePicker(true);};
 $('#manual-toggle').onclick=()=>{$('#manual-model-area').hidden=!$('#manual-model-area').hidden;if(!$('#manual-model-area').hidden)$('#manual-model').focus();};
 $('#add-model').onclick=run(()=>{const id=$('#manual-model').value.trim();if(!id)return;let m=draft().models.find(m=>m.id===id);if(!m){m=normalize({id,clients:[],listed:true,opencodeProtocol:readDraft().protocols.includes('responses')?'responses':readDraft().protocols.includes('messages')?'messages':'chat'});draft().models.push(m);}applySelected(m,true);$('#manual-model').value='';$('#manual-model-area').hidden=true;render();});
 // Native nested scrolling can remain latched to this table after dragging its scrollbar.
 // At either vertical boundary, hand the wheel to the provider body, including short lists.
 $('#model-list').addEventListener('wheel',event=>{
  if(event.defaultPrevented||event.ctrlKey||event.metaKey||event.shiftKey||!event.deltaY||Math.abs(event.deltaX)>Math.abs(event.deltaY))return;
  const list=event.currentTarget,outer=list.closest('.dialog-scroll');if(!outer)return;
  const down=event.deltaY>0,boundary=down?list.scrollTop+list.clientHeight>=list.scrollHeight-1:list.scrollTop<=1;if(!boundary)return;
  const delta=event.deltaY*(event.deltaMode===1?16:event.deltaMode===2?list.clientHeight:1);event.preventDefault();outer.scrollTop+=delta;
 },{passive:false});
 $('#model-list').addEventListener('input',e=>{
  const t=e.target,field=t.dataset.field,i=Number(t.dataset.model);if(t.dataset.model===undefined)return;const m=draft().models[i];
  if(['displayName','requestModel'].includes(field)){m[field]=t.value;return;}
  if(!['contextWindow','maxInput','maxOutput'].includes(field))return;
  m.limitSources=limitSources(m);m.upstreamLimitFields=upstreamLimitFields(m);m[field]=Number(t.value);m.limitSources[field]='manual';delete m.upstreamLimitFields[field];
  const badge=t.closest('.limit-cell').querySelector('[data-source-field]');if(badge)badge.outerHTML=source(m,field);
  if(field!=='maxInput'&&['derived','default','official'].includes(m.limitSources.maxInput)){m.maxInput=m.contextWindow-m.maxOutput;m.limitSources.maxInput='derived';const input=$(`#model-list [data-model="${i}"][data-field="maxInput"]`);if(input)input.value=m.context1m?effectiveLimits(m).maxInput:m.maxInput;}
  for(const {m,i} of selected()){const hint=$(`#model-list [data-auto-compaction="${i}"]`);if(hint)hint.outerHTML=compactionInfo(m,i);}
 });
 $('#model-list').addEventListener('change',run(e=>{const t=e.target,i=Number(t.dataset.model),field=t.dataset.field;if(t.dataset.model===undefined)return;const m=draft().models[i];
  if(field==='context1m'){if(t.checked&&m.maxOutput>=1000000){t.checked=false;throw new Error('最大输出必须小于 1M');}m.context1m=t.checked;redraw();}
  else if(field==='image'){m.inputModalities=t.checked?['text','image']:['text'];m.settingsManual=true;}
  else if(field==='opencodeProtocol')m.opencodeProtocol=t.value;
  else if(field==='officialTemplate')m.pendingOfficialModelId=t.value||undefined;
 }));
 $('#model-list').addEventListener('click',run(async e=>{
  const button=e.target.closest('button');if(!button)return;
  if(button.dataset.reasoningEditor!==undefined){reasoningEditor.open(button,+button.dataset.reasoningEditor);return;}
  if(button.dataset.removeSelected!==undefined){const model=draft().models[+button.dataset.removeSelected];if(await confirmAction('移除模型「'+(model.displayName||model.id)+'」？','将从当前供应商的已选模型列表移除此模型，保存供应商后生效。不会删除上游模型；之后可在选择模型中重新勾选。','delete')){applySelected(model,false);redraw();}return;}
  if(button.dataset.advanced!==undefined){const i=+button.dataset.advanced;expanded.has(i)?expanded.delete(i):expanded.add(i);redraw();return;}
  const official=button.dataset.applyOfficial,relay=button.dataset.applyRelay;if(official===undefined&&relay===undefined)return;
  const i=+(official??relay),m=draft().models[i];
  if(!await confirmAction(official!==undefined?'应用官网参数？':'应用中转预设？','将替换基础上下文与输入/输出参数，保留模型身份、思考设置和 1M。该操作不证明上游能力。'))return;
  draft().models[i]=normalize(official!==undefined?applyOfficialDefaults(m,m.pendingOfficialModelId):applyRelayPreset(m));delete draft().models[i].pendingOfficialModelId;redraw();
 }));
 $('#apply-relay-selected').onclick=run(async()=>{const matches=selected().filter(({m})=>metadata(m));if(!matches.length)return toast('当前已选模型没有可匹配资料');if(!await confirmAction('为已选模型应用中转预设？',`将更新 ${matches.length} 个模型的基础参数。已识别 GPT 窗口最高 272K；保留 1M 和菜单名。`))return;for(const {m,i}of matches)draft().models[i]=normalize(applyRelayPreset(m));redraw();});
 return {load(){active='codex';expanded.clear();$('#manual-model-area').hidden=true;draft().models=draft().models.map(normalize);render();},render,openPicker};
}
