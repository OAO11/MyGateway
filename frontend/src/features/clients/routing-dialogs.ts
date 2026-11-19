import type {GatewayAPI, MethodResult} from '../../contracts.ts';
import {renderRequestTime} from '../../renderer/request-time.ts';
import {renderRequestStatus} from '../../renderer/request-status.ts';
import {mountSelect} from '../../renderer/history-select.ts';

type UI = {esc:(value:unknown)=>string; icon:(name:string)=>string};
type Change = MethodResult<'previewClient'>['changes'][number];
const changeLabels = {add:'新增', update:'修改', remove:'移除'};

function dialog(title:string,client:string,mark:string,{esc,icon}:UI) {
 const d=document.createElement('dialog');
 d.className='routing-dialog'; d.setAttribute('aria-label',`${client} · ${title}`);
 d.innerHTML=`<header class="dialog-heading"><span class="dialog-emblem" aria-hidden="true">${icon(mark)}</span><div><div class="eyebrow">${esc(client)}</div><h2>${title}</h2></div><button type="button" class="icon-button" data-dismiss aria-label="关闭弹窗">${icon('x')}</button></header><div class="routing-dialog-body"></div><footer class="dialog-footer"><button type="button" class="button secondary small" data-dismiss>关闭</button></footer>`;
 for(const btn of d.querySelectorAll<HTMLButtonElement>('[data-dismiss]')) btn.onclick=()=>d.close();
 d.addEventListener('close',()=>d.remove(),{once:true}); document.body.append(d); d.showModal();
 return {d,body:d.querySelector<HTMLElement>('.routing-dialog-body')!,footer:d.querySelector('footer')!};
}

export function previewMarkup(changes:Change[],{esc,icon}:UI) {
 if(!changes.length) return `<div class="routing-empty" role="status"><span class="routing-success">${icon('check')}</span><strong>配置已一致</strong><p>没有待写入的更改。</p></div>`;
 const files=new Map<string,Change[]>();
 for(const change of changes){const group=files.get(change.file)??[];group.push(change);files.set(change.file,group);}
 return [...files].map(([path,rows])=>`<section class="diff-file"><header><strong>${esc(path.split(/[\\/]/).pop())}</strong><span>${rows.length} 项更改</span></header><div class="diff-path">${esc(path)}</div><ul>${rows.map(c=>`<li><div class="diff-field"><span class="diff-kind ${c.kind}">${changeLabels[c.kind]}</span><code>${esc(c.field)}</code></div><div class="diff-values"><div><small>当前值</small><code>${esc(c.before)}</code></div><div><small>保存后</small><code>${esc(c.after)}</code></div></div>${c.field==='model_reasoning_effort'&&c.kind==='remove'?'<p class="diff-reason">移除全局推理等级，改用所选模型的配置。</p>':''}</li>`).join('')}</ul></section>`).join('');
}

export function openPreview(client:string,changes:Change[],ui:UI) {
 const {body}=dialog('配置差异预览',client,'layers',ui); body.innerHTML=previewMarkup(changes,ui);
}

export function routeMarkup(r:MethodResult<'routeInfo'>,esc:UI['esc']) {
 const facts=[['供应商',r.provider],['Key 标识',r.keyLabel],['请求模型',r.model],['协议',r.protocol]];
 return `<dl class="route-facts">${facts.map(([label,value])=>`<div><dt>${label}</dt><dd>${esc(value||'—')}</dd></div>`).join('')}</dl><div class="route-history"><strong>最近真实请求</strong>${r.last?.startedAt?`${renderRequestTime(r.last.startedAt,esc)} ${renderRequestStatus(r.last,esc)}`:'<span>暂无记录</span>'}</div>`;
}

export async function openInspector(client:string,clientLabel:string,routes:{id:string;label:string}[],defaultRoute:string,ui:UI & {api:GatewayAPI['invoke'];confirm:(title:string,text:string)=>Promise<boolean>}) {
 const {d,body,footer}=dialog('路由验证',clientLabel,'plug',ui),{api,esc,icon}=ui;
 if(!routes.length){body.innerHTML='<div class="routing-empty"><strong>暂无已保存的路由</strong><p>保存客户端的模型配置后即可验证。</p></div>';return;}
 body.innerHTML='<div class="route-choice"><label for="inspect-model-route">模型路由</label><select id="inspect-model-route" aria-label="模型路由"></select></div><div class="route-details" aria-live="polite"></div><div class="route-test-result" role="status" hidden></div>';
 const select=body.querySelector('select')!,details=body.querySelector<HTMLElement>('.route-details')!,result=body.querySelector<HTMLElement>('.route-test-result')!;
 for(const r of routes)select.add(new Option(r.label,r.id));select.value=routes.find(r=>r.id===defaultRoute)?.id??routes[0].id;
 const picker=mountSelect(select);d.addEventListener('close',()=>picker.destroy(),{once:true});
 const test=document.createElement('button');test.type='button';test.className='button primary small';test.innerHTML=icon('activity')+'验证一次';footer.append(test);
 let generation=0;
 const read=async()=>{
  const seq=++generation;test.disabled=true;result.hidden=true;details.textContent='正在读取路由…';
  try {const r=await api('routeInfo',{client,route:select.value});if(seq!==generation||!d.open)return;details.innerHTML=routeMarkup(r,esc);test.disabled=false;}
  catch(e){if(seq===generation&&d.open)details.textContent=e instanceof Error?e.message:String(e);}
 };
 select.onchange=()=>void read();
 test.onclick=async()=>{
  if(test.disabled)return;const route=select.value;test.disabled=select.disabled=true;picker.sync();
  try {
   if(!await ui.confirm('验证这条模型路由？','将发送一次真实请求，最多请求 16 个输出 Token，可能产生费用。')||!d.open)return;
   result.hidden=false;result.dataset.state='pending';result.textContent='正在验证…';
   const r=await api('testRoute',{client,route,confirmed:true});if(!d.open)return;
   result.dataset.state=r.ok?'success':'error';result.innerHTML=`<strong>${r.ok?'验证通过':'验证未通过'}</strong><span>HTTP ${esc(r.status||'—')}</span><code>请求 ID：${esc(r.requestId||'—')}</code>`;
  } catch(e){if(d.open){result.hidden=false;result.dataset.state='error';result.textContent=e instanceof Error?e.message:String(e);}}
  finally {if(d.open){select.disabled=test.disabled=false;picker.sync();}}
 };
 await read();
}
