import {effectiveLimits,limitSourceInfo} from '../core/model-limits.ts';
import {mountProviderFilter} from './provider-filter.ts';
import {createHistorySelects} from './history-select.ts';

const columnKey='models.columns.v1';
const columns=[
 {id:'provider',label:'供应商',width:150},
 {id:'model',label:'模型名称',width:240},
 {id:'context',label:'上下文',width:132},
 {id:'output',label:'最大输出',width:120},
 {id:'reasoning',label:'思考等级',width:188},
 {id:'protocols',label:'请求协议',width:160}
];
function savedColumns(storage){
 try{
  const saved=JSON.parse(storage?.getItem(columnKey)||'null');
  if(saved?.version===1&&Array.isArray(saved.visible)){
   const valid=columns.filter(column=>saved.visible.includes(column.id)).map(column=>column.id);
   if(valid.length)return new Set(valid);
  }
 }catch{}
 return new Set(columns.map(column=>column.id));
}
export function createModelPlazaView({getState,esc,icon,heading,storage,toast}){
 let query='',providerId='all',page=1,pageSize=20,pageCount=1,viewport=null,filterControl=null;
 let visibleColumns=savedColumns(storage),columnsOpen=false,focusTarget=null;
 const selects=createHistorySelects();
 const context=()=>JSON.stringify({query,providerId});
 function persistColumns(reset=false){
  try{if(reset)storage?.removeItem(columnKey);else storage?.setItem(columnKey,JSON.stringify({version:1,visible:[...visibleColumns]}));}
  catch{toast?.('显示列已调整，但偏好保存失败，重启后可能恢复默认。',true);}
 }
 function columnPicker(){
  return `<div class="plaza-column-picker"><button type="button" id="plaza-columns-toggle" class="button secondary small" data-plaza-action="columns" aria-expanded="${columnsOpen}" aria-controls="plaza-column-menu">${icon('columns')}显示列</button>${columnsOpen?`<div id="plaza-column-menu" class="plaza-column-menu" popover="manual" role="group" aria-label="模型广场显示列"><strong>显示列</strong><div class="plaza-column-options">${columns.map(column=>`<label><input type="checkbox" data-plaza-column="${column.id}" ${visibleColumns.has(column.id)?'checked':''} ${visibleColumns.size===1&&visibleColumns.has(column.id)?'disabled title="至少显示一列"':''}><span>${column.label}</span></label>`).join('')}</div><button type="button" data-plaza-action="reset-columns">恢复默认</button></div>`:''}</div>`;
 }
 function cell({provider,model},column){
  const limits=effectiveLimits(model),number=value=>Number(value).toLocaleString('en-US');
  if(column.id==='provider')return `<td><button type="button" class="plaza-provider-link" data-action="edit" data-id="${esc(provider.id)}" title="管理 ${esc(provider.name)} 的模型">${esc(provider.name)}</button></td>`;
  if(column.id==='model')return `<td><strong class="plaza-model-name" title="${esc(model.displayName||model.id)}">${esc(model.displayName||model.id)}</strong>${model.displayName&&model.displayName!==model.id?`<small class="plaza-model-alias" title="${esc(model.id)}">${esc(model.id)}</small>`:''}${model.requestModel&&model.requestModel!==model.id?`<small class="plaza-model-alias" title="${esc(model.requestModel)}">请求模型：${esc(model.requestModel)}</small>`:''}</td>`;
  if(column.id==='context'){
   const source=model.context1m?{title:'供应商模型已启用 1M 窗口。',label:'已启用 1M'}:limitSourceInfo(model,'contextWindow');
   return `<td class="plaza-number" title="${esc(source.title)}">${number(limits.contextWindow)}<small>${esc(source.label)}</small></td>`;
  }
  if(column.id==='output')return `<td class="plaza-number">${number(limits.maxOutput)}</td>`;
  if(column.id==='reasoning')return `<td><div class="plaza-levels">${model.reasoningLevels?.length?model.reasoningLevels.map(level=>`<span>${esc(level)}</span>`).join(''):'<span>自动</span>'}</div>${model.reasoningDefault&&model.reasoningDefault!=='auto'?`<small>默认 ${esc(model.reasoningDefault)}</small>`:''}</td>`;
  return `<td><div class="plaza-protocols">${(provider.protocols||[]).map(protocol=>`<span>${esc({responses:'Responses',messages:'Messages',chat:'Chat'}[protocol]||protocol)}</span>`).join('')||'—'}</div></td>`;
 }
 function render(){
  const providers=(getState().providers||[]).filter(provider=>provider.enabled!==false);
  if(providerId!=='all'&&!providers.some(provider=>provider.id===providerId)){providerId='all';page=1;}
  const inventory=providers.flatMap(provider=>(provider.models||[]).filter(model=>model.listed!==false).map(model=>({provider,model})));
  const term=query.trim().toLocaleLowerCase(),rows=inventory.filter(({provider,model})=>(providerId==='all'||provider.id===providerId)&&[model.id,model.displayName,model.requestModel,provider.name].some(value=>String(value||'').toLocaleLowerCase().includes(term)));
  pageCount=Math.max(1,Math.ceil(rows.length/pageSize));page=Math.min(page,pageCount);
  const count=rows.length===inventory.length?`共 ${inventory.length} 个模型`:`匹配 ${rows.length} / ${inventory.length} 个模型`;
  const visible=columns.filter(column=>visibleColumns.has(column.id)),slice=rows.slice((page-1)*pageSize,page*pageSize);
  const table=`<div class="plaza-records" tabindex="0" aria-label="模型列表"><table class="table plaza-table" data-min-width="${visible.reduce((sum,column)=>sum+column.width,0)}"><colgroup>${visible.map(column=>`<col data-width="${column.width}">`).join('')}</colgroup><thead><tr>${visible.map(column=>`<th scope="col" data-plaza-column="${column.id}">${column.label}</th>`).join('')}</tr></thead><tbody>${slice.map(row=>`<tr data-plaza-model="${esc(row.provider.id+'/'+row.model.id)}">${visible.map(column=>cell(row,column)).join('')}</tr>`).join('')}</tbody></table></div>`;
  const empty=inventory.length===0?`<div class="empty plaza-empty"><h3>暂无可展示的模型</h3><p>启用供应商并收录模型后，即可在这里查看。</p><button type="button" class="button primary small" data-action="page" data-page="providers">${icon('plus')}前往供应商</button></div>`:`<div class="empty plaza-empty"><h3>没有匹配的模型</h3><p>试试其他关键词或供应商。</p><button type="button" class="button secondary small" data-plaza-action="reset">清空筛选</button></div>`;
  const pagination=`<div class="plaza-pagination"><span role="status">共 ${rows.length} 个模型 · 共 ${pageCount} 页</span><select data-history-select id="plaza-page-size" aria-label="模型每页条数">${[10,20,50,100].map(size=>`<option value="${size}" ${size===pageSize?'selected':''}>每页 ${size} 条</option>`).join('')}</select><div class="plaza-pager"><button type="button" class="icon-button" data-plaza-action="previous" aria-label="模型上一页" ${page<=1?'disabled':''}>‹</button><input id="plaza-page" type="number" inputmode="numeric" min="1" max="${pageCount}" value="${page}" aria-label="模型页码"><span>/ ${pageCount}</span><button type="button" class="icon-button" data-plaza-action="next" aria-label="模型下一页" ${page>=pageCount?'disabled':''}>›</button></div></div>`;
  return `<section id="model-plaza" data-plaza-context="${esc(context())}" data-plaza-page="${page}" data-plaza-size="${pageSize}"><div class="plaza-page-top">`+heading('模型广场','浏览已启用供应商的收录模型，查看各供应商的模型参数。',`<button type="button" class="button secondary" data-action="page" data-page="providers">${icon('providers')}管理供应商</button>`)+`<form id="plaza-filter-form" class="plaza-toolbar"><div class="plaza-search">${icon('search')}<input id="plaza-search" type="search" maxlength="200" aria-label="搜索模型" placeholder="搜索模型名称、ID 或供应商" value="${esc(query)}"><button type="submit" class="button primary small">搜索</button></div><div class="plaza-provider-filter"><select id="plaza-provider" aria-label="模型供应商"><option value="all">全部供应商</option>${providers.map(provider=>`<option value="${esc(provider.id)}" ${providerId===provider.id?'selected':''}>${esc(provider.name)}</option>`).join('')}</select></div></form></div><section class="panel plaza-list-panel"><div class="plaza-list-toolbar"><span class="plaza-count" role="status">${count}</span><div class="plaza-list-actions"><button type="button" class="text-button" data-action="page" data-page="clients">配置客户端 ${icon('arrow')}</button>${columnPicker()}</div></div>${slice.length?table:empty}${pagination}</section></section>`;
 }
 function captureViewport(root){
  const area=root.querySelector('#model-plaza');if(!area)return;
  selects.capture();
  const input=root.querySelector('#plaza-search'),active=root.ownerDocument?.activeElement,trigger=root.querySelector('#plaza-provider-trigger'),menu=root.querySelector('#plaza-provider-menu');
  viewport={context:area.dataset.plazaContext,top:root.querySelector('.plaza-records')?.scrollTop||0,page:area.dataset.plazaPage,size:area.dataset.plazaSize,header:root.querySelector('.plaza-page-top')?.scrollTop||0,left:root.querySelector('.plaza-records')?.scrollLeft||0,focus:active===input?{kind:'search',value:input.value,start:input.selectionStart,end:input.selectionEnd}:active===trigger?{kind:'provider'}:null,filter:menu?{open:menu.matches(':popover-open'),activeValue:menu.querySelector('.is-active')?.dataset.value,scrollTop:menu.scrollTop}:null};
  if(!focusTarget&&active?.matches('input[data-plaza-column]'))focusTarget='input[data-plaza-column="'+active.dataset.plazaColumn+'"]';
  filterControl?.destroy();filterControl=null;
 }
 function restoreViewport(root){
  const previous=viewport;viewport=null;
  const filter=filterControl=mountProviderFilter(root.querySelector('#plaza-provider'));
  selects.restore(root,context());
  const table=root.querySelector('.plaza-table');
  if(table){table.style.minWidth=table.dataset.minWidth+'px';for(const col of table.querySelectorAll('col[data-width]'))col.style.width=col.dataset.width+'px';}
  if(previous){
   const header=root.querySelector('.plaza-page-top');if(header)header.scrollTop=previous.header;
   const records=root.querySelector('.plaza-records');if(records){records.scrollLeft=previous.left;records.scrollTop=previous.context===context()&&previous.page===String(page)&&previous.size===String(pageSize)?previous.top:0;}
   if(previous.focus?.kind==='search'){
    const input=root.querySelector('#plaza-search');if(input){input.value=previous.focus.value;input.focus({preventScroll:true});input.setSelectionRange(previous.focus.start,previous.focus.end);}
   }else if(previous.focus?.kind==='provider')filter?.focus();
   if(previous.filter?.open&&previous.context===context())filter?.restore(previous.filter);
  }
  const menu=root.querySelector('#plaza-column-menu');
  if(menu){
   const win=root.ownerDocument.defaultView,box=root.querySelector('#plaza-columns-toggle').getBoundingClientRect(),height=Math.min(330,win.innerHeight-16),below=win.innerHeight-box.bottom-8;
   Object.assign(menu.style,{position:'fixed',inset:'auto',margin:'0',width:'208px',maxHeight:height+'px',left:Math.max(8,Math.min(box.right-208,win.innerWidth-216))+'px',top:(below>=height?box.bottom+6:Math.max(8,box.top-height-6))+'px'});
   menu.showPopover();
  }
  if(focusTarget){root.querySelector(focusTarget)?.focus({preventScroll:true});focusTarget=null;}
 }
 function reset(){query='';providerId='all';page=1;}
 function handle(target){
  const button=target.closest('[data-plaza-action]');if(!button||button.disabled)return false;
  switch(button.dataset.plazaAction){
   case 'reset':reset();break;
   case 'columns':columnsOpen=!columnsOpen;focusTarget='#plaza-columns-toggle';break;
   case 'reset-columns':visibleColumns=new Set(columns.map(column=>column.id));persistColumns(true);focusTarget='#plaza-columns-toggle';break;
   case 'previous':page=Math.max(1,page-1);break;
   case 'next':page=Math.min(pageCount,page+1);break;
   default:return false;
  }
  return true;
 }
 function change(target){
  const column=target.dataset?.plazaColumn;
  if(column&&columns.some(item=>item.id===column)){
   if(!target.checked&&visibleColumns.size===1&&visibleColumns.has(column)){toast?.('至少显示一列',true);return true;}
   if(target.checked)visibleColumns.add(column);else visibleColumns.delete(column);
   persistColumns();focusTarget='input[data-plaza-column="'+column+'"]';return true;
  }
  if(target.id==='plaza-provider'){providerId=target.value;page=1;return true;}
  if(target.id==='plaza-page-size'&&[10,20,50,100].includes(Number(target.value))){pageSize=Number(target.value);page=1;return true;}
  if(target.id==='plaza-page'){
   const next=Number(target.value);
   if(Number.isSafeInteger(next)&&next>=1&&next<=pageCount)page=next;else toast?.('请输入有效页码',true);
   return true;
  }
  return false;
 }
 function dismissColumns(target,root){
  if(!columnsOpen||target.closest('.plaza-column-picker'))return false;
  columnsOpen=false;root.querySelector('#plaza-column-menu')?.remove();root.querySelector('#plaza-columns-toggle')?.setAttribute('aria-expanded','false');return true;
 }
 function escapeColumns(){if(!columnsOpen)return false;columnsOpen=false;focusTarget='#plaza-columns-toggle';return true;}
 return{render,captureViewport,restoreViewport,handle,change,dismissColumns,escapeColumns,search:value=>{query=String(value||'').slice(0,200);page=1;},reset};
}
