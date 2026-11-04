import{effectiveLimits,limitSourceInfo}from'../core/model-limits.js';
import {mountProviderFilter} from './provider-filter.js';
export function createModelPlazaView({getState,esc,icon,heading}){
 let query='',providerId='all',viewport=null,filterControl=null;
 const context=()=>JSON.stringify({query,providerId});
 function render(){
  const providers=(getState().providers||[]).filter(provider=>provider.enabled!==false);
  if(providerId!=='all'&&!providers.some(provider=>provider.id===providerId))providerId='all';
  const inventory=providers.flatMap(provider=>(provider.models||[]).filter(model=>model.listed!==false).map(model=>({provider,model})));
  const term=query.trim().toLocaleLowerCase(),rows=inventory.filter(({provider,model})=>(providerId==='all'||provider.id===providerId)&&[model.id,model.displayName,model.requestModel,provider.name].some(value=>String(value||'').toLocaleLowerCase().includes(term)));
  const count=rows.length===inventory.length?`共 ${inventory.length} 个模型`:`显示 ${rows.length} / ${inventory.length} 个模型`;
  const cards=rows.map(({provider,model})=>{
   const limits=effectiveLimits(model),source=model.context1m?{title:'供应商模型已启用 1M 窗口。',label:'已启用 1M'}:limitSourceInfo(model,'contextWindow'),levels=model.reasoningLevels||[];
   const number=value=>Number(value).toLocaleString('en-US');
   return`<article class="plaza-card" data-plaza-model="${esc(provider.id+'/'+model.id)}"><div class="plaza-card-top"><span class="plaza-provider" title="${esc(provider.name)}">${esc(provider.name)}</span><span class="badge ready">已启用</span></div><h2 title="${esc(model.displayName||model.id)}">${esc(model.displayName||model.id)}</h2><code class="plaza-model-id" title="${esc(model.id)}">${esc(model.id)}</code>${model.requestModel&&model.requestModel!==model.id?`<small class="plaza-request-model">请求模型：${esc(model.requestModel)}</small>`:''}<div class="plaza-tags">${(provider.protocols||[]).map(protocol=>`<span>${esc({responses:'Responses',messages:'Messages',chat:'Chat'}[protocol]||protocol)}</span>`).join('')}${model.inputModalities?.includes('image')?'<span>图片输入</span>':''}${model.context1m?'<span class="plaza-one-million">1M 窗口</span>':''}</div><dl class="plaza-limits"><div title="${esc(source.title)}"><dt>上下文</dt><dd>${number(limits.contextWindow)}<small>${esc(source.label)}</small></dd></div><div><dt>最大输出</dt><dd>${number(limits.maxOutput)}</dd></div></dl><div class="plaza-reasoning"><span>思考等级</span><strong>${levels.length?esc(levels.join(' / ')):'自动'}${model.reasoningDefault&&model.reasoningDefault!=='auto'?`<small>默认 ${esc(model.reasoningDefault)}</small>`:''}</strong></div><div class="plaza-card-actions"><button type="button" class="text-button" data-action="edit" data-id="${esc(provider.id)}">${icon('edit')}管理模型</button><button type="button" class="button secondary small" data-action="page" data-page="clients">配置客户端 ${icon('arrow')}</button></div></article>`;
  }).join('');
  const empty=inventory.length===0?`<div class="empty plaza-empty"><img class="plaza-art" src="../../assets/ui/model-empty.png" alt=""><h3>暂无可展示的模型</h3><p>启用供应商并收录模型后，即可在这里查看。</p><button type="button" class="button primary small" data-action="page" data-page="providers">${icon('plus')}前往供应商</button></div>`:`<div class="empty plaza-empty"><h3>没有匹配的模型</h3><p>试试其他关键词或供应商。</p><button type="button" class="button secondary small" data-plaza-action="reset">清空筛选</button></div>`;
  return heading('模型广场','浏览已启用供应商的收录模型，查看各供应商的模型参数。',`<button type="button" class="button secondary" data-action="page" data-page="providers">${icon('providers')}管理供应商</button>`)+`<section id="model-plaza" data-plaza-context="${esc(context())}"><form id="plaza-filter-form" class="plaza-toolbar"><div class="plaza-search">${icon('search')}<input id="plaza-search" type="search" maxlength="200" aria-label="搜索模型" placeholder="搜索模型名称、ID 或供应商" value="${esc(query)}"><button type="submit" class="button primary small">搜索</button></div><div class="plaza-provider-filter"><select id="plaza-provider" aria-label="模型供应商"><option value="all">全部供应商</option>${providers.map(provider=>`<option value="${esc(provider.id)}" ${providerId===provider.id?'selected':''}>${esc(provider.name)}</option>`).join('')}</select></div><span class="plaza-count" role="status">${count}</span></form>${cards?`<div class="plaza-grid">${cards}</div>`:empty}</section>`;
 }
 function captureViewport(root){
  const area=root.querySelector('#model-plaza');if(!area)return;
  const input=root.querySelector('#plaza-search'),active=root.ownerDocument?.activeElement,trigger=root.querySelector('#plaza-provider-trigger'),menu=root.querySelector('#plaza-provider-menu');
  viewport={context:area.dataset.plazaContext,top:root.scrollTop,focus:active===input?{kind:'search',value:input.value,start:input.selectionStart,end:input.selectionEnd}:active===trigger?{kind:'provider'}:null,filter:menu?{open:menu.matches(':popover-open'),activeValue:menu.querySelector('.is-active')?.dataset.value,scrollTop:menu.scrollTop}:null};
  filterControl?.destroy();filterControl=null;
 }
 function restoreViewport(root){
  const previous=viewport;viewport=null;
  const filter=filterControl=mountProviderFilter(root.querySelector('#plaza-provider'));
  if(!previous)return;
  root.scrollTop=previous.context===context()?previous.top:0;
  if(previous.focus?.kind==='search'){
   const input=root.querySelector('#plaza-search');if(input){input.value=previous.focus.value;input.focus({preventScroll:true});input.setSelectionRange(previous.focus.start,previous.focus.end);}
  }else if(previous.focus?.kind==='provider')filter?.focus();
  if(previous.filter?.open&&previous.context===context())filter?.restore(previous.filter);
 }

 return{render,captureViewport,restoreViewport,search:value=>query=String(value||'').slice(0,200),change:target=>{if(target.id!=='plaza-provider')return false;providerId=target.value;return true;},reset:()=>{query='';providerId='all';}};
}
