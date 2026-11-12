import type {Session,SessionEntry,SessionTranscript} from '../../contracts.ts';
import {clientIcon} from '../clients/client-icons.ts';

export function transcriptItems(entries:SessionEntry[]){
 const calls=new Map<string,SessionEntry>(),items:SessionEntry[]=[];
 for(const raw of entries){
  const entry={...raw};
  if(entry.kind==='result'&&entry.callId&&calls.has(entry.callId)){
   const call=calls.get(entry.callId);call.output=[call.output,entry.output].filter(Boolean).join('\n\n');call.status=entry.status;call.truncated=call.truncated||entry.truncated;continue;
  }
  items.push(entry);
  if(entry.kind==='tool'&&entry.callId)calls.set(entry.callId,entry);
 }
 return items;
}
export function transcriptText(text:string,esc:(value:unknown)=>string){
 // Local transcripts are untrusted content. Never render HTML, execute code,
 // fetch attachment URLs, or turn recorded actions into live commands.
 const blocks=String(text||'').split(/(^```[^\r\n]*\r?\n[\s\S]*?^```\s*$)/m);
 return blocks.map(block=>{
  const fenced=block.match(/^```([^\r\n]*)\r?\n([\s\S]*?)\r?\n```\s*$/);
  if(fenced)return `<div class="transcript-code"><span>${esc(fenced[1]||'代码')}</span><pre><code>${esc(fenced[2])}</code></pre></div>`;
  return block?`<div class="transcript-text">${esc(block)}</div>`:'';
 }).join('');
}
const names={codex:'Codex',claude:'Claude Code',opencode:'OpenCode'};
const date=(value?:string)=>value&&!Number.isNaN(Date.parse(value))?new Date(value).toLocaleString():'';
const messageDate=(value?:string)=>value&&!Number.isNaN(Date.parse(value))?new Date(value).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}):'';
const statusLabel=(status?:string)=>({error:'失败',failed:'失败',success:'成功',completed:'已完成',running:'执行中',pending:'等待中'}[status||'']||'已记录');
export function createSessionTranscriptView({api,esc,icon,toast,onChange=()=>{},copyText=(text:string)=>navigator.clipboard.writeText(text)}){
 let session:Session|null=null,entries:SessionEntry[]=[],warnings:string[]=[],cursor='',hasMore=false,loading=false,error='',request=0,filter='all',search='',scrollTop=0,opened=new Set<string>(),openAll=false,focusHeading=false,resetViewport=false,resetExpansion=false;
 const active=()=>session!==null;
 async function load(reset=false){
  if(!session||loading)return;
  const ticket=++request,key=session.key;
  loading=true;error='';if(reset){resetViewport=true;resetExpansion=true;cursor='';entries=[];warnings=[];hasMore=false;scrollTop=0;opened.clear();}
  onChange();
  try{
   const result:SessionTranscript=await api('sessionTranscript',{key,directoryKey:session.directoryKey,cursor:reset?'':cursor});
   if(ticket!==request||session?.key!==key)return;
   const known=new Set(entries.map(e=>e.id));entries=[...entries,...result.entries.filter(e=>!known.has(e.id))];
   session=result.session;warnings=[...new Set([...warnings,...result.warnings])];cursor=result.nextCursor;hasMore=result.hasMore;
  }catch(e){if(ticket===request)error=e instanceof Error?e.message:String(e);}
  finally{if(ticket===request){loading=false;onChange();}}
 }
 async function open(next:Session){request++;session=next;entries=[];warnings=[];loading=false;filter='all';search='';openAll=false;focusHeading=true;await load(true);}
 function close(){request++;session=null;loading=false;entries=[];opened.clear();search='';error='';}
 function capture(root){
  const area=root.querySelector('.transcript-scroll');if(!area)return;
  if(!resetViewport)scrollTop=area.scrollTop;if(!resetExpansion)opened=new Set(Array.from(root.querySelectorAll('details[data-transcript-entry][open]'),(el:HTMLElement)=>el.dataset.transcriptEntry));
 }
 function restore(root){
  const area=root.querySelector('.transcript-scroll');if(!area)return;
  area.scrollTop=scrollTop;resetViewport=false;resetExpansion=false;
  if(focusHeading){root.querySelector('.transcript-heading')?.focus({preventScroll:true});focusHeading=false;}
 }
 function render(){
  if(!session)return '';
  const items=transcriptItems(entries),needle=search.trim().toLowerCase();
  const visible=items.filter(e=>(filter==='all'||(filter==='dialogue'?e.kind==='message':e.kind==='tool'||e.kind==='result'))&&(!needle||[e.text,e.name,e.input,e.output].join('\n').toLowerCase().includes(needle)));
  const questions=items.filter(e=>e.kind==='message'&&e.role==='user').length,tools=items.filter(e=>e.kind==='tool').length,failures=items.filter(e=>['error','failed'].includes(e.status)).length;
  const button=(action,label,disabled=false)=>`<button class="button secondary" type="button" data-transcript-action="${action}" ${disabled?'disabled':''}>${label}</button>`;
  return `<section class="transcript-page" aria-label="会话对话详情">
   <header class="session-page-header transcript-page-header"><div class="page-heading"><div class="transcript-heading" tabindex="-1"><h1>会话对话</h1><p>查看本地对话内容与工具执行记录。</p></div><div class="heading-actions">${button('back',icon('arrow-left')+'返回会话列表')}${button('refresh',icon('refresh')+'刷新',loading)}</div></div></header>
   <section class="panel transcript-panel" aria-label="对话记录">
   <div class="panel-head transcript-header"><div class="transcript-identity">${clientIcon(session.client)}<div><h2 title="${esc(session.title)}">${esc(session.title)}</h2><p>${names[session.client]}<span class="transcript-session-id" title="${esc(session.id)}">${esc(session.id)}</span></p></div></div><div class="transcript-header-actions">${button('resume',icon('copy')+'复制恢复命令',!session.resumable)}</div></div>
   <div class="transcript-meta"><span class="transcript-directory" title="${esc(session.directory)}">${icon('folder')}<span>${esc(session.directory)}</span></span><span>${esc(date(session.createdAt)||date(session.updatedAt))}</span>${session.model?`<span class="badge">${esc(session.model)}</span>`:''}<span class="transcript-counts">已加载 ${questions} 条用户消息 · ${tools} 次工具调用${failures?` · <strong>${failures} 次失败</strong>`:''}</span></div>
   <div class="transcript-toolbar"><div class="transcript-tabs" role="group" aria-label="内容筛选">${[['all','全部'],['dialogue','对话'],['tools','工具']].map(([value,label])=>`<button type="button" data-transcript-action="filter" data-value="${value}" aria-pressed="${filter===value}">${label}</button>`).join('')}</div><label class="transcript-search">${icon('search')}<input id="transcript-search" type="search" aria-label="搜索已加载内容" placeholder="搜索已加载内容…" value="${esc(search)}"></label><div class="transcript-toolbar-actions">${button('expand',openAll?'收起工具':'展开工具')}${button('bottom',icon('arrow-down')+'底部')}</div></div>
   ${warnings.map(w=>`<div class="transcript-warning" role="status">${esc(w)}</div>`).join('')}
   <div class="transcript-scroll" tabindex="0" aria-label="对话时间线" aria-busy="${loading}">
    ${visible.map(entry=>{
     if(entry.kind==='event')return `<div class="transcript-event">${esc(entry.text)} <time>${esc(date(entry.time))}</time></div>`;
     if(entry.kind==='message'){
      const user=entry.role==='user',name=user?'你':names[session.client];
      const avatar=user?'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/></svg>':clientIcon(session.client);
      return `<article class="transcript-message ${user?'is-user':'is-assistant'}" aria-label="${esc(name)}的消息"><div class="transcript-avatar" aria-hidden="true">${avatar}</div><div class="transcript-message-content"><div class="transcript-message-meta"><strong>${esc(name)}</strong><time title="${esc(date(entry.time))}">${esc(messageDate(entry.time))}</time><button type="button" class="transcript-copy" data-transcript-action="copy-message" data-message-id="${esc(entry.id)}" aria-label="复制消息" title="复制消息">${icon('copy')}</button>${entry.phase==='commentary'?'<span class="badge">执行过程</span>':''}</div><div class="transcript-bubble">${transcriptText(entry.text,esc)}</div></div></article>`;
     }
     const failed=['error','failed'].includes(entry.status);
     return `<details class="transcript-tool ${failed?'is-error':''}" data-transcript-entry="${esc(entry.id)}" ${opened.has(entry.id)?'open':''}><summary><span class="transcript-tool-dot"></span><strong>${esc(entry.name||'工具输出')}</strong><span class="transcript-tool-status">${statusLabel(entry.status)}</span><time>${esc(date(entry.time))}</time></summary>${opened.has(entry.id)?toolBody(entry):''}</details>`;
    }).join('')}
    ${!visible.length&&!loading&&!error?'<div class="transcript-empty">'+(entries.length?'没有匹配的内容。':'当前记录没有可展示的对话内容。')+'</div>':''}
    ${error?`<div class="transcript-load-error" role="alert">${esc(error)} ${button('retry','重试')}</div>`:''}
    <div class="transcript-load-more">${loading?'<span class="transcript-spinner" aria-hidden="true"></span><span role="status">正在读取对话记录…</span>':hasMore?button('more','加载后续记录'):entries.length?'<span>已到记录末尾</span>':''}</div>
   </div><footer class="transcript-footer">${icon('info')}<span>仅查看本地保存的消息与执行记录${hasMore?' · 还有后续记录，可继续加载':''}</span></footer>
   </section>
  </section>`;
 }
 function toolBody(entry){
  const output=entry.output||'',input=entry.input||'';
  return `<div class="transcript-tool-body">${input?`<div class="transcript-code"><span>参数 / 命令</span><pre><code>${esc(prettyInput(input))}</code></pre></div>`:''}${output?`<div class="transcript-code"><span>输出结果</span><pre><code>${esc(output)}</code></pre></div>`:'<p class="transcript-muted">当前已加载记录中尚无输出。</p>'}${entry.truncated?'<p class="transcript-muted">内容较长，部分文本已截断。</p>':''}</div>`;
 }
 function toggle(target){
  if(!session||!target?.matches?.('details[data-transcript-entry]'))return false;
  const id=target.dataset.transcriptEntry;
  if(target.open){
   opened.add(id);
   if(!target.querySelector('.transcript-tool-body')){const entry=transcriptItems(entries).find(entry=>entry.id===id);if(entry)target.insertAdjacentHTML('beforeend',toolBody(entry));}
  }else{opened.delete(id);target.querySelector('.transcript-tool-body')?.remove();}
  return true;
 }
 async function handle(target){
  const button=target.closest('[data-transcript-action]');if(!button||button.disabled)return false;
  switch(button.dataset.transcriptAction){
   case 'back':close();break;
   case 'more':case 'retry':await load(entries.length===0);break;
   case 'refresh':await load(true);break;
   case 'filter':filter=button.dataset.value;scrollTop=0;resetViewport=true;break;
   case 'expand':openAll=!openAll;opened=openAll?new Set(transcriptItems(entries).filter(e=>e.kind==='tool'||e.kind==='result').map(e=>e.id)):new Set();resetExpansion=true;break;
   case 'bottom':{const area=target.closest('.transcript-page')?.querySelector('.transcript-scroll');if(area){area.scrollTop=area.scrollHeight;scrollTop=area.scrollTop;}break;}
   case 'copy-message':{
    const entry=entries.find(e=>e.kind==='message'&&e.id===button.dataset.messageId);
    if(entry){try{await copyText(entry.text||'');toast('消息已复制');}catch{toast('复制失败，请选择消息后按 Ctrl+C',true);}}
    break;
   }
   case 'resume':await api('copySession',{key:session.key,directoryKey:session.directoryKey,type:'command'});toast('恢复命令已复制；请在对应项目目录的终端执行');break;
  }return true;
 }
 function input(target){if(target.id!=='transcript-search')return false;search=target.value;scrollTop=0;resetViewport=true;return true;}
 return {active,open,close,render,handle,input,capture,restore,toggle};
}
function prettyInput(value:string){try{return JSON.stringify(JSON.parse(value),null,2);}catch{return value;}}
