import {query, queryAll} from "../dom.ts";
import {mountSelect}from'./history-select.ts';
import {mountModelRequestPicker}from'./model-request-picker.ts';
import {createReasoningEditor}from'./reasoning-editor.ts';
import {autoCompactionHint,claudeCompactionPreviewModels}from'../features/clients/context-compaction-view.ts';
import {prepareModelLimits,effectiveLimits,limitSources,limitSourceInfo,upstreamLimitFields,applyOfficialDefaults}from'../core/model-limits.ts';
import {modelMetadata,normalizeModelSettings,applyRelayPreset,formatTokens,reasoningSummary}from'../core/model-metadata.ts';
import {OFFICIAL_MODELS,findOfficialModel}from'../core/official-models.ts';
import {catalogGroups}from'../core/key-catalog.ts';

export function createModelEditor({getDraft,getState=()=>null,readDraft,api,toast,confirmAction,esc,icon}){
 const $=query;
 let active='codex',pickerSearch='',selectedOnly=false,beforePicker=null,fetching=false,fetchGeneration=0,expanded=new Set();
 let fieldControls=[];
 let catalogKeys=[];
 const selectionId=(id,keyId='')=>JSON.stringify([keyId,id]);
 const channelLabel=m=>catalogKeys.find(k=>k.id===m.keyId)?.label||'';
 const draft=()=>getDraft();
 const metadata=m=>modelMetadata(m.id,m.officialModelId);
 function selected(){return draft().models.map((m,i)=>({m,i})).filter(({m})=>m.listed!==false);}
 function candidates(){return draft().models.map((m,i)=>({m,i}));}
 function filtered(ignoreSelected=false){return candidates().filter(({m})=>(!selectedOnly||ignoreSelected||m.listed!==false)&&[m.id,m.displayName,channelLabel(m)].some(s=>(s||'').toLowerCase().includes(pickerSearch.toLowerCase())));}
 function normalize(m){return normalizeModelSettings(prepareModelLimits(m));}
 function applySelected(m,checked){m.listed=checked;}
 function source(m,field){const info=limitSourceInfo(m,field);return `<span class="limit-source ${info.source}" data-source-field="${field}" title="${esc(info.title)}">${esc(info.label)}</span>`;}
 function limitInput(m,i,field){const context=field==='contextWindow',oneM=m.context1m&&field!=='maxOutput';return `<div class="limit-cell"><input aria-label="${context?'上下文窗口':field==='maxInput'?'最大输入预算':'最大输出'}" type="number" min="${context?1024:1}" ${context?'max="10000000"':''} data-model="${i}" data-field="${field}" value="${oneM?effectiveLimits(m)[field]:m[field]}" ${oneM?'disabled':''}>${oneM?`<span class="limit-source manual" title="基础值 ${m[field]}，取消 1M 即恢复">${context?'1M 已启用':'1M 输入预算'}</span>`:source(m,field)}</div>`;}
 function compactionInfo(m,i){const h=autoCompactionHint(m,active,claudeCompactionPreviewModels(draft(),getState()));return `<small class="auto-compaction-hint" data-auto-compaction="${i}" data-target="${h.targetTokens??''}" data-threshold="${h.budgetTokens??''}" title="${esc(h.title)}"><span>${esc(h.label)}</span><span>${esc(h.detail)}</span></small>`;}
 const reasoningEditor=createReasoningEditor({getModel:index=>draft()?.models[index],onChange(index,model){
  const label=$(`#model-list [data-reasoning-default-label="${index}"]`);
  if(label)label.textContent=`默认：${model.reasoningDefault==='auto'?'自动':model.reasoningDefault}`;
 }});
 function reasoningControl(m,i){return `<button type="button" class="reasoning-trigger" data-reasoning-editor="${i}" data-model="${i}" data-field="reasoningLevels" aria-label="思考等级" aria-haspopup="dialog" aria-controls="reasoning-popover" popovertarget="reasoning-popover" aria-expanded="false" title="点击独立勾选等级并设置默认值"><span class="reasoning-summary">${esc(reasoningSummary(m))}</span><span class="history-select-chevron" aria-hidden="true"></span></button><small class="reasoning-default-label" data-reasoning-default-label="${i}">默认：${m.reasoningDefault==='auto'?'自动':esc(m.reasoningDefault||'自动')}</small>`;}
 function advanced(m,i){const official=findOfficialModel(m.id,m.pendingOfficialModelId||m.officialModelId);return `<section class="model-advanced" id="model-advanced-${i}" aria-label="高级参数" ${expanded.has(i)?'':'hidden'}><div class="advanced-grid"><label>最大输入预算 ${limitInput(m,i,'maxInput')}</label><label>最大输出 ${limitInput(m,i,'maxOutput')}</label><label>OpenCode 协议<select id="model-protocol-${i}" aria-label="OpenCode 协议" data-model="${i}" data-field="opencodeProtocol">${[['chat','Chat'],['responses','Responses'],['messages','Messages']].map(([v,l])=>`<option value="${v}" ${m.opencodeProtocol===v?'selected':''}>${l}</option>`).join('')}</select></label><label class="image-option"><input type="checkbox" data-model="${i}" data-field="image" ${m.inputModalities.includes('image')?'checked':''}>支持图片输入</label></div><div class="template-row"><div class="model-template-field"><label for="model-template-${i}">官网参数模板</label><select id="model-template-${i}" data-model="${i}" data-field="officialTemplate" aria-label="官网参数模板"><option value="">未匹配官网模板</option>${OFFICIAL_MODELS.map(o=>`<option value="${o.id}" ${official?.id===o.id?'selected':''}>${o.id}</option>`).join('')}</select></div><button type="button" class="text-button model-template-action" data-apply-official="${i}">应用官网参数</button><button type="button" class="text-button model-template-action" data-apply-relay="${i}" ${metadata(m)?'':'disabled'}>应用中转预设</button><span class="metadata-source">${metadata(m)?`元数据：${esc(metadata(m).source)} · ${esc(metadata(m).reviewedAt)}`:'未知模型，请手动确认'}</span></div><p class="advanced-note">输入/输出设置与 1M 开关对该供应商模型共享；改变请求模型不改变路由 ID。推理/图片资料未经过真实上游验证。</p></section>`;}
 function render(){
  reasoningEditor.close();
  fieldControls.forEach(control=>control.destroy(true));fieldControls=[];
  if(!draft())return;
  const rows=selected();$('#model-count').textContent=rows.length;$('#editor-client-name').textContent='供应商模型';
  $('#model-list').innerHTML=rows.length?`<div class="selected-model-cards" role="list" aria-label="已选模型">${rows.map(({m,i})=>`
   <article class="selected-model-card" role="listitem" data-selected-model="${i}" aria-label="${esc(m.displayName||m.id)}">
    <div class="model-card-heading">
     <div class="model-card-identity"><span class="model-card-mark" aria-hidden="true">${icon('grid')}</span><span class="original-model-id" title="原始模型 ID：${esc(m.id)}">${esc(m.id)}${channelLabel(m)?` · ${esc(channelLabel(m))}`:''}</span></div>
     <div class="model-card-actions">
      <label class="model-context-toggle" title="声明此供应商可使用 1M，取消恢复基础窗口"><input type="checkbox" aria-label="启用 1M" data-model="${i}" data-field="context1m" ${m.context1m?'checked':''}><span>1M 上下文</span></label>
      <button type="button" class="icon-button model-settings-button" data-advanced="${i}" aria-label="高级设置" aria-expanded="${expanded.has(i)}" aria-controls="model-advanced-${i}" title="高级参数">${icon('settings')}</button>
      <button type="button" class="icon-button model-remove-button" data-remove-selected="${i}" aria-label="移除已选模型" title="从供应商模型库移除">${icon('trash')}</button>
     </div>
    </div>
    <div class="model-fields">
     <label class="model-field">菜单显示名<input data-model="${i}" data-field="displayName" aria-label="菜单显示名" value="${esc(m.displayName||m.id)}"></label>
     <div class="model-field"><label for="model-request-${i}" class="model-field-label">实际请求模型</label><div class="model-request-control"><input id="model-request-${i}" data-model="${i}" data-field="requestModel" aria-label="实际请求模型" value="${esc(m.requestModel||m.id)}" autocomplete="off" spellcheck="false"><button type="button" class="model-request-toggle" aria-label="选择实际请求模型"><span class="history-select-chevron" aria-hidden="true"></span></button></div></div>
     <div class="model-field"><span class="model-field-label">上下文窗口</span>${limitInput(m,i,'contextWindow')}${compactionInfo(m,i)}</div>
     <div class="model-field"><span class="model-field-label">思考等级</span>${reasoningControl(m,i)}</div>
    </div>
    ${advanced(m,i)}
   </article>`).join('')}</div>`:`<div class="selected-empty">供应商模型库还没有模型。点击「选择模型」从上游目录勾选，或手动添加。</div>`;
  fieldControls=[...$('#model-list').querySelectorAll('select')].map(mountSelect);
  for(const input of $('#model-list').querySelectorAll<HTMLInputElement>('[data-field="requestModel"]'))fieldControls.push(mountModelRequestPicker(input,()=>[...new Set<string>(draft().models.filter(m=>!m.keyId||m.keyId===draft().models[Number(input.dataset.model)].keyId).map(m=>m.id))]));
  const manualKey=$('#manual-model-key'),previous=manualKey.value;
  manualKey.hidden=catalogKeys.length<2;
  manualKey.innerHTML='<option value="">选择渠道</option>'+catalogKeys.map((k,i)=>`<option value="${esc(k.id)}">${esc(k.label||`Key ${i+1}`)}</option>`).join('');
  manualKey.value=catalogKeys.some(k=>k.id===previous)?previous:'';
 }
 function redraw(){const scroll=$('#model-list').closest('.dialog-scroll'),top=scroll.scrollTop;render();scroll.scrollTop=top;}
 function renderPicker(){
  const rows=filtered(),all=candidates(),count=all.filter(({m})=>m.listed!==false).length;
  $('#picker-client').textContent='供应商模型库';
  $('#picker-protocol-note').hidden=true;$('#picker-summary').textContent=`已选 ${count} / 共 ${all.length}`;
  $('#picker-only-selected').checked=selectedOnly;
  for(const id of ['#discover','#picker-refresh','#picker-all','#picker-none','#picker-done'] as const)$(id).disabled=fetching;
  $('#picker-models').setAttribute('aria-busy',String(fetching));
  $('#picker-sync-status').hidden=!fetching;$('#picker-sync-status').textContent=fetching?'正在同步上游模型列表…':'';
  const rowHTML=({m,i})=>{
   const meta=metadata(m),sources=limitSources(m),known=m.context1m||meta||['manual','upstream'].includes(sources.contextWindow);
   const parts=[...(m.missing?['本次目录未返回']:[]),...(m.pinned?['手动固定']:[]),known?formatTokens(effectiveLimits(m).contextWindow):'上下文待确认',...(m.reasoningLevels.length||meta?.reasoning?['推理']:[]),...(m.inputModalities.includes('image')?['图片']:[])];
   return `<label class="picker-model-row"><input type="checkbox" data-picker-model="${i}" ${fetching?'disabled':''} ${m.listed!==false?'checked':''}><span class="picker-model-name" title="${esc(m.id)}">${esc(m.id)}</span><span class="picker-model-caps" title="${esc(limitSourceInfo(m,'contextWindow').title)}">${parts.join(' · ')}</span><span class="picker-model-vendor">${esc(meta?.vendor||'未知')}</span></label>`;
  };
  const groups=catalogGroups(catalogKeys,rows,({m})=>m.keyId,!pickerSearch&&!selectedOnly);
  $('#picker-models').innerHTML=(catalogKeys.length>1?groups.map(g=>`<section aria-label="${esc(g.label)}"><h4 class="catalog-key-heading">${esc(g.label)} <small>${g.rows.length}</small></h4>${g.rows.map(rowHTML).join('')||'<div class="picker-empty">暂无模型</div>'}</section>`).join(''):rows.map(rowHTML).join(''))||'<div class="picker-empty">没有匹配的模型</div>';
 }
 function invalidateFetch(){fetchGeneration++;fetching=false;for(const id of ['#discover','#picker-refresh','#picker-all','#picker-none','#picker-done'] as const)$(id).disabled=false;}
 async function fetchModels(){
  if(fetching||!draft()||!$('#model-picker-dialog').open)return false;
  const owner=draft(),generation=++fetchGeneration;
  const current=()=>generation===fetchGeneration&&draft()===owner&&$('#model-picker-dialog').open;
  fetching=true;$('#form-error').textContent='';$('#picker-error').textContent='';renderPicker();
  try{
   const result=await api('discover',readDraft());if(!current())return false;
   catalogKeys=result.catalogKeys??catalogKeys;owner.models=result.models.map(normalize);owner.lastDiscovery=result.lastDiscovery;$('#picker-error').textContent=result.warning||'';return true;
  }catch(error){
   if(current()){
    const message='同步上游模型失败，已保留本地列表；可点击右上角刷新重试：'+error.message;
    $('#form-error').textContent=message;$('#picker-error').textContent=message;
   }
   return false;
  }finally{if(current()){fetching=false;render();renderPicker();}}
 }
 async function openPicker(){
  if(!draft()||$('#model-picker-dialog').open)return;
  $('#picker-error').textContent='';beforePicker=new Set(draft().models.filter(m=>m.listed!==false).map(m=>selectionId(m.id,m.keyId)));
  pickerSearch='';selectedOnly=false;$('#picker-search').value='';renderPicker();
  $('#model-picker-dialog').showModal();$('#picker-search').focus();await fetchModels();
 }
 function closePicker(cancel){
  invalidateFetch();if(cancel&&beforePicker&&draft()){for(const m of draft().models)m.listed=beforePicker.has(selectionId(m.id,m.keyId))||beforePicker.has(selectionId(m.id));}
  beforePicker=null;$('#model-picker-dialog').close();render();
 }
 const run=fn=>async e=>{try{await fn(e);}catch(error){toast(error.message,true);}};
 $('#discover').onclick=run(openPicker);$('#picker-refresh').onclick=run(fetchModels);
 $('#picker-search').oninput=e=>{pickerSearch=(e.target as HTMLInputElement).value;renderPicker();};$('#picker-only-selected').onchange=e=>{selectedOnly=(e.target as HTMLInputElement).checked;renderPicker();};
 $('#picker-all').onclick=()=>{for(const {m}of filtered(true))applySelected(m,true);renderPicker();};$('#picker-none').onclick=()=>{for(const {m}of filtered(true))applySelected(m,false);renderPicker();};
 $('#picker-models').onchange=e=>{if((e.target as HTMLElement).dataset.pickerModel!==undefined){applySelected(draft().models[+(e.target as HTMLElement).dataset.pickerModel],(e.target as HTMLInputElement).checked);renderPicker();}};
 $('#picker-done').onclick=()=>closePicker(false);$('#picker-cancel').onclick=()=>closePicker(true);$('#picker-close').onclick=()=>closePicker(true);$('#model-picker-dialog').oncancel=e=>{e.preventDefault();closePicker(true);};
 $('#manual-toggle').onclick=()=>{$('#manual-model-area').hidden=!$('#manual-model-area').hidden;if(!$('#manual-model-area').hidden)$('#manual-model').focus();};
 $('#add-model').onclick=run(()=>{
  const id=$('#manual-model').value.trim();if(!id)return;
  const keyId=catalogKeys.length===1?catalogKeys[0].id:$('#manual-model-key').value;
  if(catalogKeys.length>1&&!keyId)throw new Error('请选择手动模型所属的渠道');
  let m=draft().models.find(m=>m.id===id&&m.keyId===keyId)||draft().models.find(m=>m.id===id&&!m.keyId);
  if(!m){const protocols=readDraft().protocols;m=normalize({id,clients:[],listed:true,opencodeProtocol:protocols.includes('responses')?'responses':protocols.includes('messages')?'messages':'chat'});draft().models.push(m);}
  m.keyId=keyId||undefined;m.pinned=true;applySelected(m,true);$('#manual-model').value='';$('#manual-model-area').hidden=true;render();
 });
 $('#model-list').addEventListener('input',e=>{
  const t=e.target as HTMLInputElement,field=t.dataset.field,i=Number(t.dataset.model);if(t.dataset.model===undefined)return;const m=draft().models[i];
  if(['displayName','requestModel'].includes(field)){m[field]=t.value;return;}
  if(!['contextWindow','maxInput','maxOutput'].includes(field))return;
  m.limitSources=limitSources(m);m.upstreamLimitFields=upstreamLimitFields(m);m[field]=Number(t.value);m.limitSources[field]='manual';delete m.upstreamLimitFields[field];
  const badge=t.closest('.limit-cell').querySelector('[data-source-field]');if(badge)badge.outerHTML=source(m,field);
  if(field!=='maxInput'&&['derived','default','official'].includes(m.limitSources.maxInput)){m.maxInput=m.contextWindow-m.maxOutput;m.limitSources.maxInput='derived';const input=$(`#model-list [data-model="${i}"][data-field="maxInput"]`);if(input instanceof HTMLInputElement)input.value=String(m.context1m?effectiveLimits(m).maxInput:m.maxInput);}
  for(const {m,i} of selected()){const hint=$(`#model-list [data-auto-compaction="${i}"]`);if(hint)hint.outerHTML=compactionInfo(m,i);}
 });
 $('#model-list').addEventListener('change',run(e=>{const t=e.target as HTMLInputElement,i=Number(t.dataset.model),field=t.dataset.field;if(t.dataset.model===undefined)return;const m=draft().models[i];
  if(field==='context1m'){if(t.checked&&m.maxOutput>=1000000){t.checked=false;throw new Error('最大输出必须小于 1M');}m.context1m=t.checked;redraw();}
  else if(field==='image'){m.inputModalities=t.checked?['text','image']:['text'];m.settingsManual=true;}
  else if(field==='opencodeProtocol')m.opencodeProtocol=t.value;
  else if(field==='officialTemplate')m.pendingOfficialModelId=t.value||undefined;
 }));
 $('#model-list').addEventListener('click',run(async e=>{
  const button=e.target.closest('button');if(!button)return;
  if(button.dataset.reasoningEditor!==undefined){e.preventDefault();reasoningEditor.open(button,+button.dataset.reasoningEditor);return;}
  if(button.dataset.removeSelected!==undefined){const model=draft().models[+button.dataset.removeSelected];if(await confirmAction('移除模型「'+(model.displayName||model.id)+'」？','将从当前供应商的已选模型列表移除此模型，保存供应商后生效。不会删除上游模型；之后可在选择模型中重新勾选。','delete')){model.pinned=false;applySelected(model,false);redraw();}return;}
  if(button.dataset.advanced!==undefined){const i=+button.dataset.advanced;expanded.has(i)?expanded.delete(i):expanded.add(i);redraw();return;}
  const official=button.dataset.applyOfficial,relay=button.dataset.applyRelay;if(official===undefined&&relay===undefined)return;
  const i=+(official??relay),m=draft().models[i];
  if(!await confirmAction(official!==undefined?'应用官网参数？':'应用中转预设？','将替换基础上下文与输入/输出参数，保留模型身份、思考设置和 1M。该操作不证明上游能力。'))return;
  draft().models[i]=normalize(official!==undefined?applyOfficialDefaults(m,m.pendingOfficialModelId):applyRelayPreset(m));delete draft().models[i].pendingOfficialModelId;redraw();
 }));
 return {close:()=>closePicker(true),load(){invalidateFetch();beforePicker=null;catalogKeys=draft().keyRefs??[];$('#model-picker-dialog').close();$('#picker-error').textContent='';active='codex';expanded.clear();$('#manual-model-area').hidden=true;draft().models=draft().models.map(normalize);render();},render,openPicker};
}
