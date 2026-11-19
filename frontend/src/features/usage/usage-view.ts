import {chartTime,mountChartTooltip} from '../../renderer/chart-time.ts';
import type {UsageStatus} from "../../contracts.ts";
import {renderRequestTime} from '../../renderer/request-time.ts';
import {requestStatusFilters,normalizeRequestStatus,requestOutcomeLabel,renderRequestStatus} from '../../renderer/request-status.ts';
import {createDatePickers,dateRange} from '../../renderer/date-picker.ts';
import {createHistorySelects} from '../../renderer/history-select.ts';
import {renderPagination} from '../../renderer/pagination.ts';
import{clientIcon,clientNames}from'../clients/client-icons.ts';
const quantity=(value,compact=false)=>value===null||value===undefined?'—':compact&&value>=1e6?`${(value/1e6).toFixed(2).replace(/\.00$/,'')}M`:compact&&value>=1e3?`${(value/1e3).toFixed(1).replace(/\.0$/,'')}K`:Number(value).toLocaleString('en-US');
const percent=v=>v===null||v===undefined?'—':(v*100).toFixed(1)+'%';
const seconds=v=>v===null||v===undefined?'—':(v/1000).toFixed(v<1000?2:1)+'s';
const usageNotes={capture_limit:'响应超出用量捕获上限',invalid_usage:'上游用量字段无效',invalid_payload:'响应格式无法解析',unsupported_content_type:'不支持的响应内容类型',unsupported_encoding:'不支持的响应压缩',decode_failed:'压缩响应解析失败',decode_timeout:'解压用量超时',incomplete_stream:'流未完成，已上报用量可能不完整',local_rejection:'请求未送至上游'};
function localDate(d=new Date()){return`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;}
const columnPreferenceKey='usage.request-columns.v1';
const requestColumns=[
 {id:'time',label:'时间',width:170},
 {id:'client',label:'应用',width:118},
 {id:'provider',label:'供应商',width:125},
 {id:'model',label:'模型',width:168},
 {id:'input',label:'输入',width:76,numeric:true,hint:'总输入 Tokens，包含缓存命中和缓存写入'},
 {id:'output',label:'输出',width:76,numeric:true},
 {id:'cache-read',label:'缓存命中',width:76,numeric:true,hint:'缓存读取 Tokens'},
 {id:'cache-write',label:'缓存写入',width:76,numeric:true,hint:'缓存创建 Tokens；未上报时显示 —'},
 {id:'cache-rate',label:'缓存命中率',width:90,numeric:true,hint:'本条请求的缓存读取 Tokens ÷ 总输入 Tokens；未上报或总输入为 0 时显示 —'},
 {id:'speed',label:'速度',width:92,numeric:true,hint:'输出 Tokens ÷ 首次内容至响应结束的秒数，仅流式请求可用，包含推理输出'},
 {id:'first-token',label:'首字',width:74,numeric:true,hint:'从请求进入网关到首个文本、推理或工具参数内容的等待；不把心跳当首字'},
 {id:'duration',label:'总耗时',width:78,numeric:true,hint:'网关收到请求至终止事件（非流式至响应结束），包含网络等待，可能与上游内部计时不同'},
 {id:'status',label:'状态码',width:94,hint:'请求 HTTP 状态码；无 HTTP 响应时显示 —，错误原因见提示'}
];
function savedColumns(storage){
 try{
  const saved=JSON.parse(storage?.getItem(columnPreferenceKey)||'null');
  if(saved?.version===1&&Array.isArray(saved.visible)){
   const valid=requestColumns.filter(column=>saved.visible.includes(column.id)).map(column=>column.id);
   if(valid.length)return new Set(valid);
  }
 }catch{}
 return new Set(requestColumns.map(column=>column.id));
}
export function createUsageView({api,esc,icon,toast,storage}){
 let data=null,dataContext=null,rowsContext=null,error='',loading=false,serial=0,chartMetric='tokens',viewport=null;
 let visibleColumns=savedColumns(storage),columnsOpen=false,focusTarget=null,columnScroll=0;
 const selects=createHistorySelects(),dates=createDatePickers();
 const filters={range:'today',from:localDate(),to:localDate(),provider:'all',model:'all',status:'all',coverage:'all',keyId:'',tab:'requests',page:1,pageSize:20};
 const drillParents: Array<Pick<typeof filters,'provider'|'model'|'tab'|'keyId'|'page'>>=[];
 const context=()=>JSON.stringify(filters);
 function resetFilters(){serial++;drillParents.length=0;Object.assign(filters,{range:'today',from:localDate(),to:localDate(),provider:'all',model:'all',status:'all',coverage:'all',keyId:'',tab:'requests',page:1});data=null;dataContext=null;rowsContext=null;error='';viewport=null;loading=false;}
 const selection=()=>JSON.stringify([filters.range,filters.from,filters.to,filters.provider,filters.model,filters.status,filters.coverage,filters.keyId]);
 function captureViewport(root){
  selects.capture();dates.capture();
  const el=root.querySelector('.usage-records'),scroll=root.querySelector('.usage-scroll');if(el)viewport={top:scroll?.scrollTop||0,left:el.scrollLeft,key:el.dataset.usageSelection,tab:el.dataset.usageTab,height:el.getBoundingClientRect().height};
  const options=root.querySelector('.usage-column-options');if(options)columnScroll=options.scrollTop;
  const focused=root.ownerDocument?.activeElement;
  if(!focusTarget&&focused?.matches('input[data-usage-column]'))focusTarget='input[data-usage-column="'+focused.dataset.usageColumn+'"]';
  if(!focusTarget&&focused?.id==='usage-columns-toggle')focusTarget='#usage-columns-toggle';
 }
 function restoreViewport(root){
 mountChartTooltip(root);
  selects.restore(root,context());dates.restore(root,context());
  const el=root.querySelector('.usage-records');
  const table=root.querySelector('.usage-request-table');
  if(table){table.style.minWidth=table.dataset.usageMinWidth+'px';for(const col of table.querySelectorAll('col[data-usage-width]'))col.style.width=col.dataset.usageWidth+'px';}
  if(el&&viewport&&el.dataset.usageSelection===viewport.key){
   // Keep the old table's space while its replacement is loading so the list stays in view.
   if(loading)el.style.minHeight=viewport.height+'px';
   const scroll=root.querySelector('.usage-scroll');if(scroll)scroll.scrollTop=viewport.top;
   el.scrollLeft=el.dataset.usageTab===viewport.tab?viewport.left:0;
  }
  const menu=root.querySelector('#usage-column-menu');
  if(menu){
   const win=root.ownerDocument.defaultView,box=root.querySelector('#usage-columns-toggle').getBoundingClientRect(),bottom=win.innerHeight-8,below=bottom-box.bottom-6,above=box.top-14;
   const down=below>=Math.min(440,above),height=Math.min(440,down?below:above);
   Object.assign(menu.style,{position:'fixed',inset:'auto',margin:'0',width:'208px',maxHeight:Math.max(80,height)+'px',left:Math.max(8,Math.min(box.right-208,win.innerWidth-216))+'px',top:(down?box.bottom+6:Math.max(8,box.top-height-6))+'px'});
   if(!menu.matches(':popover-open'))menu.showPopover();
  }
  const options=root.querySelector('.usage-column-options');if(options)options.scrollTop=columnScroll;
  if(focusTarget){root.querySelector(focusTarget)?.focus({preventScroll:true});focusTarget=null;}
 }
 function persistColumns(reset=false){
  try{if(reset)storage?.removeItem(columnPreferenceKey);else storage?.setItem(columnPreferenceKey,JSON.stringify({version:1,visible:[...visibleColumns]}));}
  catch{toast('显示列已调整，但偏好保存失败，重启后可能恢复默认。',true);}
 }
 function columnPicker(){
  return '<div class="usage-column-picker"><button type="button" id="usage-columns-toggle" class="icon-button" data-usage-action="columns" aria-label="选择显示列" title="选择显示列" aria-expanded="'+columnsOpen+'" aria-controls="usage-column-menu">'+icon('columns')+'</button>'+(columnsOpen?'<div id="usage-column-menu" class="usage-column-menu" popover="manual" role="group" aria-label="请求日志显示列"><strong>显示列</strong><div class="usage-column-options">'+requestColumns.map(column=>'<label><input type="checkbox" data-usage-column="'+column.id+'" '+(visibleColumns.has(column.id)?'checked':'')+' '+(visibleColumns.size===1&&visibleColumns.has(column.id)?'disabled title="至少显示一列"':'')+'><span>'+column.label+'</span></label>').join('')+'</div><button type="button" data-usage-action="reset-columns">恢复默认</button></div>':'')+'</div>';
 }
 function requestCell(row,column){
  let value='',title='',className=column.numeric?'usage-number':'';
  if(column.id==='time')value=renderRequestTime(row.startedAt,esc);
  else if(column.id==='client')value='<span class="usage-client-name">'+clientIcon(row.client)+esc(row.client==='claude'?'Claude':clientNames[row.client]||row.client)+'</span>';
  else if(column.id==='provider'){title=row.provider;className='cell-truncate';value=esc(row.provider);}
  else if(column.id==='model'){title=row.model+' · '+(row.endpoint||'');className='cell-truncate';value='<code>'+esc(row.model)+'</code>';}
  else if(['input','output','cache-read','cache-write'].includes(column.id)){
   const key={input:'inputTokens',output:'outputTokens','cache-read':'cacheReadTokens','cache-write':'cacheWriteTokens'}[column.id],count=row[key];
   title=count==null?'用量未知或未上报':quantity(count);value=quantity(count,true);
   if(column.id==='output'&&row.reasoningTokens!=null)title+=' · 其中推理 '+quantity(row.reasoningTokens);
  }
  else if(column.id==='cache-rate')value=percent(row.inputTokens>0&&row.cacheReadTokens!=null?row.cacheReadTokens/row.inputTokens:null);
  else if(column.id==='speed')value=row.tokensPerSecond==null?'—':quantity(Math.round(row.tokensPerSecond))+' tok/s';
  else if(column.id==='first-token')value=seconds(row.firstTokenMs);
  else if(column.id==='duration')value=seconds(row.durationMs);
  else if(column.id==='status'){
   const outcome=requestOutcomeLabel(row.outcome);
   title=[outcome,row.usageNote&&(usageNotes[row.usageNote]||'用量未知'),row.errorMessage].filter(Boolean).join(' · ');
   value=renderRequestStatus(row,esc);
  }
  if(column.id==='time')value='<button class="metric-link" data-usage-action="detail" data-record="'+esc(row.id)+'" title="查看请求对账明细">'+value+'</button>'+(filters.coverage==='incomplete'?'<small>'+esc(row.coverageReason||'原因未知')+'</small>':'');
  return '<td data-usage-cell="'+column.id+'" class="'+className+'"'+(title?' title="'+esc(title)+'"':'')+'>'+value+'</td>';
 }
 function requestTable(rows){
  const columns=requestColumns.filter(column=>visibleColumns.has(column.id));
  return '<table class="table usage-table usage-request-table" data-usage-min-width="'+columns.reduce((sum,column)=>sum+column.width,0)+'"><colgroup>'+columns.map(column=>'<col data-usage-width="'+column.width+'">').join('')+'</colgroup><thead><tr>'+columns.map(column=>'<th data-usage-column="'+column.id+'" class="'+(column.numeric?'usage-number':'')+'"'+(column.hint?' title="'+esc(column.hint)+'"':'')+'>'+column.label+'</th>').join('')+'</tr></thead><tbody>'+rows.map(row=>'<tr data-usage-record="'+esc(row.id)+'">'+columns.map(column=>requestCell(row,column)).join('')+'</tr>').join('')+'</tbody></table>';
 }
 async function refresh({reset=false,live=false}={}){
  const request=++serial,selected=selection(),requested={...filters};loading=true;
  try{const snapshot=!reset&&data&&dataContext===selected&&(live?filters.page>1:true)?data.snapshot:undefined;const next=await api('usageQuery',{...requested,snapshot});if(request!==serial)return;data=next;dataContext=selected;rowsContext=JSON.stringify({...requested,page:next.page});filters.page=next.page;error='';}
  catch(e){if(request===serial){error=e.message||'用量统计读取失败';data=null;}}
  finally{if(request===serial)loading=false;}
 }
 const option=(v,name,current)=>`<option value="${esc(v)}" ${String(v)===String(current)?'selected':''}>${esc(name)}</option>`;
 function valueCell(value,extra=''){return `<td class="usage-number" title="${value==null?'用量未知或未上报':esc(quantity(value))}${extra?esc(' · '+extra):''}">${quantity(value,true)}</td>`;}
 function render(runtime:UsageStatus={},notices=''){
  const stats=data?.summary,counts=data?.counts||{requests:0,providers:0,models:0},busy=loading;
  const storageWarning=runtime.error||runtime.failedWrites?`<div class="error-banner" role="alert">${esc(runtime.error||'部分请求用量保存失败')} ${runtime.failedWrites?`本次有 ${runtime.failedWrites} 条保存未确认，统计可能不完整。`:''}</div>`:'';
  const filtersHtml=`<div class="usage-filters"><select data-history-select id="usage-range" aria-label="统计日期" ${busy?'disabled':''}>${[['today','当天'],['yesterday','昨天'],['7d','近7天'],['30d','近30天'],['all','全部时间'],['custom','自定义日期']].map(([v,n])=>option(v,n,filters.range)).join('')}</select><select data-history-select id="usage-provider" aria-label="统计供应商" ${busy?'disabled':''}>${option('all','全部供应商',filters.provider)}${filters.provider!=='all'&&!(data?.options.providers||[]).some(p=>(p.id||'unrouted')===filters.provider)?option(filters.provider,(filters.provider==='unrouted'?'未路由':filters.provider)+'（当前无记录）',filters.provider):''}${(data?.options.providers||[]).map(p=>option(p.id||'unrouted',p.name,filters.provider)).join('')}</select><select data-history-select id="usage-model" aria-label="统计模型" ${busy?'disabled':''}>${option('all','全部模型',filters.model)}${filters.model!=='all'&&!(data?.options.models||[]).includes(filters.model)?option(filters.model,filters.model+'（当前无记录）',filters.model):''}${(data?.options.models||[]).map(m=>option(m,m,filters.model)).join('')}</select>${filters.range==='custom'?dateRange({prefix:'usage',from:filters.from,to:filters.to,esc}):''}</div>`;
  const known=stats?.knownUsage||0,total=stats?.requests||0,cacheCount=stats?.knownCache||0;
  const metrics=`<div class="usage-metrics"><div><i class="metric-art metric-blue">${icon('chart')}</i><span>总请求数</span><strong id="usage-total-requests">${quantity(stats?.requests??0)}</strong><small>当前筛选全部记录</small></div><div><i class="metric-art metric-green">${icon('layers')}</i><span title="总输入（含缓存）+ 输出；仅累加上游实际上报的完整用量，不是费用">总 Tokens ${icon('info')}</span><strong id="usage-total-tokens"><button class="metric-link" data-usage-action="exact" title="${quantity(stats?.totalTokens)} · 复制精确值">${quantity(stats?.totalTokens,true)}</button></strong><small><button class="metric-link" data-usage-action="coverage" title="查看未完整请求" ${!total||known===total?'disabled':' '}>${known}/${total} 条完整用量</button>${stats?.partialUsage?` · ${stats.partialUsage} 条部分上报`:''}</small></div><div><i class="metric-art metric-purple">${icon('history')}</i><span title="缓存读取 Tokens ÷ 总输入 Tokens，只比较两项均上报的请求">缓存命中率 ${icon('info')}</span><strong id="usage-cache-rate">${percent(stats?.cacheHitRate)}</strong><small>${cacheCount}/${total} 条可计算</small></div><div><i class="metric-art metric-orange">${icon('check')}</i><span>请求成功率</span><strong id="usage-success-rate">${percent(stats?.successRate)}</strong><small>${stats?.failed||0} 条失败 / 中断 / 取消</small></div></div><div class="usage-token-breakdown"><span>总输入 <b>${quantity(stats?.inputTokens,true)}</b></span><span title="总输入减缓存读取，包含缓存写入">新增输入 <b>${quantity(stats?.newInputTokens,true)}</b></span><span>输出 <b>${quantity(stats?.outputTokens,true)}</b></span><span>缓存读取 <b>${quantity(stats?.cacheReadTokens,true)}</b></span><span>缓存写入 <b>${quantity(stats?.cacheWriteTokens,true)}</b></span></div>`;
  const chart=`<div class="usage-chart-head"><strong>${chartMetric==='tokens'?'已上报 Tokens':'请求数'} · 按${data?.bucket==='hour'?'小时':data?.bucket==='month'?'月':'天'}</strong><div class="usage-chart-switch"><button data-usage-action="chart" data-usage-metric="tokens" class="${chartMetric==='tokens'?'active':''}">Tokens</button><button data-usage-action="chart" data-usage-metric="requests" class="${chartMetric==='requests'?'active':''}">请求数</button></div></div>${chartSvg(data?.chart||[],chartMetric,esc,data?.bucket||'hour')}`;
  const ranking=(title,items,key)=>{const maxTokens=Math.max(1,...items.map(item=>Number(item.totalTokens)||0));const rows=items.length?`<ol class="usage-rank-list">${items.map((item,index)=>{const name=item[key]||'未路由供应商',tokens=Number(item.totalTokens)||0,width=Math.max(0,Math.min(100,tokens/maxTokens*100));return`<li><span class="usage-rank-position">${index+1}</span><div class="usage-rank-entry"><strong title="${esc(name)}">${esc(name)}</strong><span class="usage-rank-track"><i style="width:${width}%"></i></span></div><b title="${quantity(tokens)} Tokens">${quantity(tokens,true)}</b></li>`;}).join('')}</ol>`:`<div class="usage-rank-empty">${busy?'正在统计…':error?'暂不可用':'当前范围暂无已上报 Tokens'}</div>`;return`<section class="usage-ranking-group"><div class="usage-ranking-heading"><h3>${title}</h3><span>按已上报用量</span></div>${rows}</section>`;};
  const rankings=`<section class="panel usage-ranking-panel" aria-label="用量排行统计" aria-busy="${busy}"><div class="usage-ranking-columns">${ranking('Top 供应商 Tokens',data?.topProviders||[],'provider')}${ranking('Top 模型 Tokens',data?.topModels||[],'model')}</div></section>`;
  const tabs=`<div class="usage-table-toolbar"><div class="usage-tabs" role="tablist" aria-label="统计视图">${[['requests','请求日志'],['providers','供应商'],['models','模型']].map(([t,n])=>`<button role="tab" aria-selected="${filters.tab===t}" class="${filters.tab===t?'active':''}" data-usage-action="tab" data-usage-tab="${t}" ${busy?'disabled':''}>${n} <span>${quantity(counts[t])}</span></button>`).join('')}</div><div class="usage-table-controls">${filters.coverage==='incomplete'?'<button class="text-button" data-usage-action="coverage">未完整 ×</button>':''}${filters.keyId||filters.tab==='keys'?'<button class="text-button" data-usage-action="clear-key">返回上一级</button>':''}<button class="icon-button" data-usage-action="export" ${busy||!data?'disabled':' '} title="导出当前范围的脱敏 CSV" aria-label="导出对账 CSV">${icon('download')}</button><select data-history-select id="usage-status" aria-label="请求状态" ${busy?'disabled':''}>${[['all','全部状态'],...requestStatusFilters].map(([v,n])=>option(v,n,filters.status)).join('')}</select>${filters.tab==='requests'?columnPicker():''}</div></div>`;
  const currentRows=rowsContext===context()?data?.rows:[];
  let rows='';if(currentRows?.length){if(filters.tab==='requests')rows=requestTable(currentRows);
   else rows=`<table class="table usage-table usage-group-table"><thead><tr><th>供应商${filters.tab==='models'?' / 模型':''}</th><th>请求数</th><th>成功率</th><th>总 Tokens</th><th>新增输入</th><th>输出</th><th>缓存命中率</th><th>平均首字</th><th>平均耗时</th></tr></thead><tbody>${currentRows.map(r=>`<tr><td title="${esc(r.provider+(r.model?' / '+r.model:''))}"><button class="text-button" data-usage-action="${filters.tab==='keys'?'key-requests':'keys'}" data-provider="${esc(r.providerId||'unrouted')}" data-model="${esc(r.model||'')}" data-key="${esc(r.keyId||'unknown')}">${esc(filters.tab==='keys'?(r.keyId?(r.keyLabel||'默认 Key'):'历史 Key 未知'):r.provider)}</button>${r.model?`<code>${esc(r.model)}</code>`:''}</td>${valueCell(r.requests)}<td class="usage-number">${percent(r.successRate)}</td>${valueCell(r.totalTokens,`${r.knownUsage}/${r.requests} 条完整用量`)}${valueCell(r.newInputTokens)}${valueCell(r.outputTokens)}<td class="usage-number">${percent(r.cacheHitRate)}</td><td class="usage-number">${seconds(r.avgFirstTokenMs)}</td><td class="usage-number">${seconds(r.avgDurationMs)}</td></tr>`).join('')}</tbody></table>`;
  }else rows=`<div class="usage-empty"><strong>${busy?'正在读取统计…':error?'暂时无法读取用量记录':'当前筛选范围暂无请求记录'}</strong><small>${error?'请稍后刷新重试。':'可更换日期或筛选条件。'}</small></div>`;
  const footer=renderPagination({summary:`共 ${quantity(data?.totalRows??0)} ${filters.tab==='requests'?'条记录':'项'} · 共 ${data?.pageCount||1} 页`,page:filters.page,pageCount:data?.pageCount||1,pageSize:filters.pageSize,actionAttribute:'data-usage-action',pageAttribute:'data-usage-page',sizeId:'usage-page-size',sizeLabel:'每页记录数',className:'pagination-bar usage-pagination',disabled:busy});
  return`<div class="usage-page-top"><div class="usage-heading"><div><h1><span class="usage-heading-emblem">${icon('chart')}</span>用量统计</h1><p>查看模型使用情况，支持多维度统计分析</p></div><button class="button secondary small" data-usage-action="refresh" ${busy?'disabled':''}>${icon('refresh')}${busy?'读取中…':'刷新'}</button></div>${notices}${storageWarning}${error?`<div class="error-banner" role="alert">${esc(error)}</div>`:''}${filtersHtml}</div><div class="usage-scroll" tabindex="0" aria-label="用量详情和请求列表"><section class="panel usage-overview">${metrics}<div class="usage-chart">${chart}</div></section>${rankings}<section class="panel usage-log-panel">${tabs}<div class="usage-records" tabindex="0" aria-label="用量统计记录" data-usage-context="${esc(context())}" data-usage-selection="${esc(selection())}" data-usage-tab="${filters.tab}" aria-busy="${busy}">${rows}</div>${footer}</section></div><div class="usage-footnote">${icon('info')}<span>Tokens 来自上游响应的 usage；首字和耗时为网关本地观测，包含网络等待。<small>完整历史保存在当前数据目录；不按条数自动清理。— 表示用量未知或未上报，不含费用。${data?.refreshedAt?'上次读取 '+renderRequestTime(data.refreshedAt,esc):''}${filters.page>1?' · 翻页保持当前快照，刷新可查看新请求。':''}</small></span></div>`;
 }
 async function handle(target){
  const b=target.closest('[data-usage-action]');if(!b||b.disabled)return false;
  const action=b.dataset.usageAction;
  if(action==='detail'){const row=data?.rows?.find(r=>r.id===b.dataset.record);if(!row)return false;const dlg=document.querySelector<HTMLDialogElement>('#log-detail-dialog');const items=[['请求 ID',row.id],['上游请求 ID',row.upstreamRequestId||'未上报'],['请求时间',new Date(row.startedAt).toLocaleString()],['供应商 / Key',row.provider],['客户端所选模型',row.clientModel||'未记录'],['发往上游的模型',row.upstreamModel||'未记录'],['协议',row.endpoint],['来源',row.requestSource==='route-test'?'手动验证':'客户端'],['完整 Tokens',quantity(row.totalTokens)],['用量状态',row.coverageReason||'未知']];dlg.querySelector('.log-detail-body').innerHTML='<dl>'+items.map(([k,v])=>'<dt>'+esc(k)+'</dt><dd>'+esc(v)+'</dd>').join('')+'</dl>';dlg.showModal();return false;}
  if(action==='exact'){if(data?.summary?.totalTokens!=null){const s=String(data.summary.totalTokens);try{await navigator.clipboard.writeText(s);toast('已复制：'+s);}catch{toast('精确 Tokens：'+s);}}return false;}
  if(action==='export'){const r=await api('exportUsage',{...filters,snapshot:data?.snapshot});if(!r.cancelled)toast(`已导出 ${r.count} 条记录`);return false;}
  if(['coverage','keys','key-requests','clear-key'].includes(action)){
   if(loading)return false;
   if(action==='coverage'){filters.coverage=filters.coverage==='incomplete'?'all':'incomplete';filters.tab='requests';filters.page=1;}
   else if(action==='clear-key'){Object.assign(filters,drillParents.pop()||{keyId:'',tab:'providers',page:1});}
   else{const {provider,model,tab,keyId,page}=filters;drillParents.push({provider,model,tab,keyId,page});filters.provider=b.dataset.provider;filters.model=b.dataset.model||model;filters.keyId=action==='keys'?'':b.dataset.key;filters.tab=action==='keys'?'keys':'requests';filters.page=1;}
   await refresh({reset:true});return true;
  }
  if(action==='columns'){columnsOpen=!columnsOpen;focusTarget='#usage-columns-toggle';return false;}
  if(action==='reset-columns'){visibleColumns=new Set(requestColumns.map(column=>column.id));persistColumns(true);focusTarget='#usage-columns-toggle';return false;}
  if(loading)return false;
  if(action==='chart'){chartMetric=b.dataset.usageMetric;return false;}
  if(action==='refresh'){filters.page=1;await refresh({reset:true});return true;}
  if(['first','previous','page','next','last'].includes(action)){filters.page=action==='first'?1:action==='last'?(data?.pageCount||1):action==='page'?Number(b.dataset.usagePage):filters.page+(action==='next'?1:-1);await refresh();return true;}
  if(action==='tab'){columnsOpen=false;drillParents.length=0;filters.tab=b.dataset.usageTab;filters.keyId='';filters.page=1;await refresh();return true;}
  return false;
 }
 async function change(target){
  const column=target.dataset?.usageColumn;
  if(column&&requestColumns.some(item=>item.id===column)){
   if(!target.checked&&visibleColumns.has(column)&&visibleColumns.size===1){toast('至少显示一列',true);return true;}
   if(target.checked)visibleColumns.add(column);else visibleColumns.delete(column);
   persistColumns();focusTarget='input[data-usage-column="'+column+'"]';return true;
  }
  const names={'usage-range':'range','usage-provider':'provider','usage-model':'model','usage-status':'status','usage-from':'from','usage-to':'to','usage-page-size':'pageSize'};
  const key=names[target.id];if(!key||loading)return false;const previous=filters[key];filters[key]=['page','pageSize'].includes(key)?Number(target.value):target.value;if(key==='status')filters.status=normalizeRequestStatus(filters.status);
  if(filters.range==='custom'&&filters.from>filters.to){filters[key]=previous;toast('开始日期不能晚于结束日期',true);return true;}if(key==='provider'||key==='model'){drillParents.length=0;filters.keyId='';if(key==='provider')filters.model='all';if(filters.tab==='keys')filters.tab='providers';}if(key!=='page')filters.page=1;
  if(key==='page'&&(!Number.isSafeInteger(filters.page)||filters.page<1||filters.page>(data?.pageCount||1))){filters.page=previous;toast('请输入有效页码',true);return true;}
  await refresh({reset:!['page','pageSize'].includes(key)});return true;
 }
 function dismissColumns(target,root){
  if(!columnsOpen||target.closest('.usage-column-picker'))return false;
  columnsOpen=false;root.querySelector('#usage-column-menu')?.remove();root.querySelector('#usage-columns-toggle')?.setAttribute('aria-expanded','false');return true;
 }
 function escapeColumns(){if(!columnsOpen)return false;columnsOpen=false;focusTarget='#usage-columns-toggle';return true;}
 return{refresh,render,handle,change,resetFilters,captureViewport,restoreViewport,dismissColumns,escapeColumns};
}
function chartSvg(buckets,metric,esc,bucket){
 const width=1000,height=157,left=48,right=15,top=14,bottom=29,plotWidth=width-left-right,plotHeight=height-top-bottom,max=Math.max(1,...buckets.map(b=>Number(metric==='tokens'?b.tokens:b.requests)||0)),step=plotWidth/Math.max(1,buckets.length),tick=Math.max(1,Math.ceil(buckets.length/12));
 const guides=[0,.5,1].map(r=>{const y=top+plotHeight*(1-r);return`<line x1="${left}" x2="${width-right}" y1="${y}" y2="${y}" stroke="#edf1f6"/><text x="${left-10}" y="${y+4}" text-anchor="end">${quantity(Math.round(max*r),true)}</text>`;}).join('');
 const bars=buckets.map((b,i)=>{
  const value=metric==='tokens'?b.tokens:b.requests,unknown=value===null&&b.requests>0,h=unknown?4:Math.max(0,(value||0)/max*plotHeight),x=left+i*step+step*.12,time=chartTime(b.label,bucket),tokens=b.tokens===null?'未上报':quantity(b.tokens),requests=quantity(b.requests);
  return`<g tabindex="0" role="img" data-chart-title="${esc(time.title)}" data-chart-zone="${esc(time.zone)}" data-chart-tokens="${esc(tokens)}" data-chart-requests="${esc(requests)}" aria-label="${esc(time.title)}，${esc(requests)} 次请求，${esc(tokens)} Tokens"><rect class="usage-chart-hit" x="${(left+i*step).toFixed(2)}" y="${top}" width="${step.toFixed(2)}" height="${plotHeight}" fill="transparent"/><rect class="usage-chart-bar" x="${x.toFixed(2)}" y="${(top+plotHeight-h).toFixed(2)}" width="${Math.max(.3,step*.76).toFixed(2)}" height="${h.toFixed(2)}" rx="${Math.min(2,step/8)}" fill="${unknown?'#ccd5df':'#0896b1'}"/>${i%tick===0?`<text x="${(x+step*.38).toFixed(2)}" y="${height-7}" text-anchor="middle">${esc(time.axis)}</text>`:''}</g>`;
 }).join('');
 return`<svg class="usage-chart-svg" viewBox="0 0 ${width} ${height}" role="group" aria-label="${metric==='tokens'?'Tokens':'请求数'}趋势，${buckets.length}个时间分段，使用本地时间">${guides}${bars}</svg>`;
}
