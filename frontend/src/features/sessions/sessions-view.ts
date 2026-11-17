import type {SessionData,SessionDeletionResult} from "../../contracts.ts";
import {renderRequestTime} from '../../renderer/request-time.ts';
import {createHistorySelects} from '../../renderer/history-select.ts';
import {PAGINATION_PAGE_SIZES,renderPagination} from '../../renderer/pagination.ts';
import {createSessionTranscriptView} from './session-transcript-view.ts';
import {clientIcon}from'../clients/client-icons.ts';
export function createSessionsView({api,esc,icon,toast,onChange=()=>{}}){
 const selects=createHistorySelects();
 const transcript=createSessionTranscriptView({api,esc,icon,toast,onChange});
 const names={codex:'Codex',claude:'Claude Code',opencode:'OpenCode'};
 let data:SessionData={sessions:[],groups:[],warnings:[]},group='',client='all',query='',page=0,pageSize=50,selectedKeys=new Set<string>(),viewport=null,deletionNotice='',pendingDeletion=false,refreshRequest=0;
 // Capture the DOM's rendered context, not the next selection (handle/filter runs before render).
 function captureViewport(root){
  if(root.querySelector('.transcript-page')){transcript.capture(root);return;}
  selects.capture();
  const list=root.querySelector('.session-directories'),records=root.querySelector('.session-records');if(!list||!records)return;
  viewport={directoryTop:list.scrollTop,directoryLeft:list.scrollLeft,recordsTop:records.scrollTop,recordsLeft:records.scrollLeft,viewKey:records.dataset.sessionViewKey,search:root.ownerDocument?.activeElement?.id==='session-search'?{value:root.ownerDocument.activeElement.value,start:root.ownerDocument.activeElement.selectionStart,end:root.ownerDocument.activeElement.selectionEnd}:null};
 }
 function restoreViewport(root){
  if(transcript.active()){transcript.restore(root);return;}
  const list=root.querySelector('.session-directories'),records=root.querySelector('.session-records');if(!list||!records)return;
  if(viewport){list.scrollTop=viewport.directoryTop;list.scrollLeft=viewport.directoryLeft;const sameView=viewport.viewKey===records.dataset.sessionViewKey;records.scrollTop=sameView?viewport.recordsTop:0;records.scrollLeft=sameView?viewport.recordsLeft:0;}
  root.scrollTop=0;root.scrollLeft=0;
  const search=root.querySelector('#session-search');if(search&&viewport?.search){search.value=viewport.search.value;search.focus({preventScroll:true});search.setSelectionRange(viewport.search.start,viewport.search.end);}
  selects.restore(root,records.dataset.sessionViewKey);
 }
 async function refresh(){const request=++refreshRequest,next=await api('sessions');if(request!==refreshRequest)return;data=next.loading&&!next.scannedAt?{...data,loading:true,deleting:next.deleting,error:next.error}:next;if(group&&!data.loading&&!data.deleting&&!data.groups.some(g=>g.key===group)){group='';selectedKeys.clear();}const valid=new Set((data.sessions||[]).filter(s=>s.directoryKey===group).map(s=>s.key));selectedKeys=new Set([...selectedKeys].filter(key=>valid.has(key)));}
 // Apply only identities confirmed by the backend; failed or cancelled rows stay visible.
 function applyDeletion(result:SessionDeletionResult){
  const removed=new Set((result.removed||[]).map(s=>JSON.stringify([s.client,s.id])));
  const sessions=data.sessions.filter(s=>!removed.has(JSON.stringify([s.client,s.id])));
  const groups=new Map<string,SessionData['groups'][number]>();let unknownCount=0;
  for(const s of sessions){
   if(!s.directoryKey){unknownCount++;continue;}
   const g=groups.get(s.directoryKey);
   if(g){g.count++;if(s.updatedAt>g.updatedAt)g.updatedAt=s.updatedAt;}
   else groups.set(s.directoryKey,{key:s.directoryKey,directory:s.directory,count:1,updatedAt:s.updatedAt});
  }
  data={...data,sessions,groups:[...groups.values()].sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)),unknownCount,deleting:false};
  if(group&&!groups.has(group))group='';
  const valid=new Set(sessions.filter(s=>s.directoryKey===group).map(s=>s.key));
  selectedKeys=new Set([...selectedKeys].filter(key=>valid.has(key)));
 }
 function render(notices=''){
  if(transcript.active())return transcript.render();
  const groups=data.groups||[],selected=groups.find(g=>g.key===group);
  const matches=matchingSessions();
  const pageCount=Math.max(1,Math.ceil(matches.length/pageSize));if(page>=pageCount)page=pageCount-1;
  const rows=matches.slice(page*pageSize,page*pageSize+pageSize),busy=data.loading||data.deleting||pendingDeletion;
  const viewKey=esc(JSON.stringify([group,client,query,page,pageSize]));
  return `<div class="session-page-header">${notices}<div class="page-heading"><div><h1>会话记录</h1><p>查看和管理您的会话记录</p></div><button class="button secondary" data-session-action="refresh" ${busy?'disabled':''}>${icon('refresh')}${data.deleting||pendingDeletion?'处理中…':data.loading?'扫描中…':'刷新会话'}</button></div>

  ${data.error?`<div class="error-banner">${esc(data.error)}</div>`:''}${deletionNotice?`<div class="notice session-delete-notice" role="status">${esc(deletionNotice)}</div>`:''}${data.truncated?'<div class="notice">会话记录较多，本次扫描已达到上限；未展示的记录不会被删除。</div>':''}
  ${(data.warnings||[]).map(w=>`<div class="notice">${esc(w)}</div>`).join('')}
  </div><div class="session-layout"><aside class="session-directories" tabindex="0" aria-label="项目目录"><div class="session-directory-heading">${icon('folder')}项目目录 <span class="count">${groups.length}</span><span class="session-directory-more" aria-hidden="true">···</span></div>${groups.map(g=>`<button class="session-directory ${g.key===group?'active':''}" data-session-directory="${esc(g.key)}" title="${esc(g.directory)}">${icon('folder')}<span>${esc(g.directory)}</span><small>${g.count}</small></button>`).join('')||`<div class="session-empty">${data.loading?'正在扫描本地会话…':'未找到本地会话记录'}</div>`}</aside>
  <section class="panel session-content"><div class="panel-head"><div><h3>${icon('layers')}${selected?'当前目录':'请选择一个项目目录'}</h3>${selected?`<p class="session-current-dir" title="${esc(selected.directory)}">${esc(selected.directory)}</p>`:''}</div><span class="stat-note">${selected?matches.length+' 个会话':'不混合展示其他目录会话'}</span></div>
  ${selected?`<div class="session-filter"><select data-history-select id="session-client-filter" aria-label="会话客户端"><option value="all">全部客户端</option>${Object.entries(names).map(([v,n])=>`<option value="${v}" ${client===v?'selected':''}>${n}</option>`).join('')}</select><div class="session-search-field"><input type="search" id="session-search" aria-label="搜索会话" placeholder="搜索标题或会话 ID…" value="${esc(query)}">${icon('search')}</div></div><div class="session-selection-bar"><label><input type="checkbox" id="session-select-page" ${rows.length&&rows.every(s=>selectedKeys.has(s.key))?'checked':''} ${busy||!rows.length?'disabled':''}>选择本页</label><span>已选 ${selectedKeys.size} 个（最多 100）</span><button class="text-button" data-session-action="clear-selection" ${busy?'disabled':''}>清空选择</button><button class="button danger small" data-session-action="delete-selected" ${busy||!selectedKeys.size?'disabled':''}>${icon('trash')}永久删除已选</button></div>
  <div class="session-records" data-session-view-key="${viewKey}" tabindex="0" role="region" aria-label="当前项目会话列表">${rows.length?`<table class="table session-table"><thead><tr><th class="session-check-column"></th><th>会话标题</th><th>客户端</th><th>最后更新</th><th>操作</th></tr></thead><tbody>${rows.map(s=>`<tr><td class="session-check-column"><input type="checkbox" aria-label="选择会话 ${esc(s.id)}" data-session-select="${esc(s.key)}" ${selectedKeys.has(s.key)?'checked':''} ${busy?'disabled':''}></td><td><div class="session-title">${clientIcon(s.client)}<button class="session-open-title" data-session-action="view" data-session-key="${esc(s.key)}" title="查看对话：${esc(s.title)}" ${busy?'disabled':''}>${esc(s.title)}</button></div></td><td><span class="session-client-name" title="${names[s.client]}">${names[s.client]}</span></td><td>${renderRequestTime(s.updatedAt,esc)}</td><td><div class="session-actions"><button class="text-button" data-session-action="view" data-session-key="${esc(s.key)}" ${busy?'disabled':''}>查看对话</button><button class="text-button" data-session-action="copy-id" data-session-key="${esc(s.key)}" ${busy?'disabled':''}>复制 ID</button><button class="button secondary small" data-session-action="copy-command" data-session-key="${esc(s.key)}" ${s.resumable&&!busy?'':'disabled'}><span aria-hidden="true">▶</span>复制恢复命令</button><button class="text-button delete-session" data-session-action="delete-one" data-session-key="${esc(s.key)}" ${busy?'disabled':''}>永久删除</button></div></td></tr>`).join('')}</tbody></table>`:'<div class="session-empty">当前目录没有匹配的会话。</div>'}</div>
  ${renderPagination({summary:`共 ${matches.length} 个会话 · 共 ${pageCount} 页`,page:page+1,pageCount,pageSize,actionAttribute:'data-session-action',pageAttribute:'data-session-page',sizeId:'session-page-size',sizeLabel:'会话每页条数',className:'pagination-bar session-pagination',sizeText:size=>`${size} 条/页`})}`:`<div class="session-records" data-session-view-key="${viewKey}" tabindex="0" role="region" aria-label="当前项目会话列表"><div class="session-empty">从左侧选择精确目录。相同文件夹名、父子目录和其他工作树不会合并。</div></div>`}</section></div>
  <div class="session-footnote">${icon('info')}<span>${data.scannedAt?'上次扫描 '+renderRequestTime(data.scannedAt,esc):''} · ${data.unknownCount||0} 个目录不明或非 Windows 会话未列入目录分组。恢复使用本机客户端命令。永久删除不是物理安全擦除，不处理系统快照或用户另行导出的副本。</span></div>`;
 }
 function matchingSessions(){return(data.sessions||[]).filter(s=>s.directoryKey===group&&(client==='all'||s.client===client)&&(`${s.title} ${s.id}`).toLowerCase().includes(query.toLowerCase()));}
 async function handle(target){
  if(transcript.active())return transcript.handle(target);
  const directory=target.closest('[data-session-directory]');if(directory){group=directory.dataset.sessionDirectory;page=0;selectedKeys.clear();return true;}
  const b=target.closest('[data-session-action]');if(!b||b.disabled||pendingDeletion)return false;
  switch(b.dataset.sessionAction){
   case 'view':{const session=data.sessions.find(s=>s.key===b.dataset.sessionKey&&s.directoryKey===group);if(session)await transcript.open(session);break;}
   case 'clear-selection':selectedKeys.clear();break;
   case 'delete-one':case 'delete-selected':{
    const keys=b.dataset.sessionAction==='delete-one'?[b.dataset.sessionKey]:[...selectedKeys];
    pendingDeletion=true;refreshRequest++;
    try{
     const result:SessionDeletionResult=await api('deleteSessions',{keys,directoryKey:group});
     if(!result.cancelled){
      applyDeletion(result);
      const errors=(result.errors||[]).join('；');
      deletionNotice=result.partial?'删除未完整完成：'+errors:result.warnings?.length?`已删除 ${result.deleted} 个会话记录，但清理尚未全部完成：`+result.warnings.join('；'):'';
      if(result.partial)toast('部分删除未完成：'+errors,true);
      else if(result.warnings?.length)toast(`已删除 ${result.deleted} 个会话；${result.warnings.join('；')}`,true);
      else toast(`已永久删除 ${result.deleted} 个会话及其已识别关联记录`);
     }
    }finally{
     // Discard requests started before completion and paint before any reconciliation I/O.
     refreshRequest++;pendingDeletion=false;onChange();
     void refresh().then(()=>onChange()).catch(e=>toast(e.message,true));
    }
    break;
   }
   case 'refresh':await api('refreshSessions');await refresh();break;
   case 'first':page=0;break;
   case 'previous':page=Math.max(0,page-1);break;
   case 'page':page=Math.max(0,Number(b.dataset.sessionPage)-1);break;
   case 'next':page++;break;
   case 'last':page=Math.max(0,Math.ceil(matchingSessions().length/pageSize)-1);break;
   case 'copy-id':case 'copy-command':await api('copySession',{key:b.dataset.sessionKey,directoryKey:group,type:b.dataset.sessionAction==='copy-id'?'id':'command'});toast(b.dataset.sessionAction==='copy-id'?'会话 ID 已复制':'恢复命令已复制；请在对应项目目录的终端执行');break;
  }return true;
 }
 function filter(target){if(transcript.active())return transcript.input(target);if(target.id==='session-page-size'){const value=Number(target.value);if(PAGINATION_PAGE_SIZES.includes(value)){pageSize=value;page=0;}return true;}if(target.id==='session-select-page'){const matches=(data.sessions||[]).filter(s=>s.directoryKey===group&&(client==='all'||s.client===client)&&(`${s.title} ${s.id}`).toLowerCase().includes(query.toLowerCase())).slice(page*pageSize,page*pageSize+pageSize);if(target.checked&&new Set([...selectedKeys,...matches.map(s=>s.key)]).size>100){toast('一次最多选择 100 个会话',true);return true;}for(const s of matches)target.checked?selectedKeys.add(s.key):selectedKeys.delete(s.key);return true;}if(target.dataset.sessionSelect){if(target.checked){if(selectedKeys.size>=100){toast('一次最多选择 100 个会话',true);return true;}selectedKeys.add(target.dataset.sessionSelect);}else selectedKeys.delete(target.dataset.sessionSelect);return true;}if(target.id==='session-client-filter'){client=target.value;page=0;selectedKeys.clear();return true;}if(target.id==='session-search'){query=target.value;page=0;selectedKeys.clear();return true;}return false;}
 return {refresh,render,handle,filter,resetFilters(){client='all';query='';page=0;viewport=null;},captureViewport,restoreViewport,toggle:target=>transcript.toggle(target),isDeleting:()=>pendingDeletion};
}
