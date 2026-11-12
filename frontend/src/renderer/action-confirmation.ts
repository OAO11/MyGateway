import {query, queryAll} from "../dom.ts";
import {mountFilePicker} from './file-picker.ts';
import {clientIcon,clientNames} from '../features/clients/client-icons.ts';
export function mountActionConfirmation({onClosed=()=>{}}={}){
 const dialog=query('#action-dialog'),$=id=>dialog.querySelector(id);let current=null,request=0;
 const files=mountFilePicker(dialog,{getCurrent:()=>current});
 const phases={preparing:'正在核对所选会话和关联记录…',validating:'正在校验所选内容…',deleting:'正在删除记录和索引…',cleaning:'正在清理数据库残留，请稍候…',updating:'正在更新客户端并验证版本…',installing:'正在安装客户端并检测实际路径…',uninstalling:'正在卸载所选客户端…'};
 function display(state){
  const wasOpen=dialog.open,changed=current?.id!==state?.id;current=state;
  if(!state){if(dialog.open)dialog.close();if(wasOpen)onClosed();return;}
  dialog.dataset.phase=state.phase;dialog.dataset.kind=state.kind;
  const scriptImport=state.kind==='file'&&state.file?.mode==='open'&&state.file.extensions?.includes('js')&&state.file.extensions?.includes('cjs');dialog.dataset.filePurpose=scriptImport?'script-import':'';
  $('#delete-title').textContent=state.title;$('#delete-text').textContent=state.text;$('#delete-warning').textContent=state.warning;$('#delete-warning').hidden=!state.warning?.trim();$('#delete-directory').textContent=state.directory;$('#delete-directory').hidden=!state.directory;
  const details=$('#action-details');details.querySelector('summary').textContent=state.detailsLabel||'查看涉及字段与详情';details.hidden=!(state.details?.length);$('#action-details-content').textContent=(state.details||[]).join('\n');if(changed)details.open=false;files.show(state,changed);
  const groups=$('#delete-groups');groups.replaceChildren();for(const g of state.groups||[]){const row=document.createElement('div');row.className='delete-group';row.dataset.client=g.client;const mark=document.createElement('span');mark.className='delete-mark';mark.innerHTML=clientIcon(g.client);const text=document.createElement('span');const name=document.createElement('strong');name.textContent=(clientNames[g.client]||g.client)+'：';text.append(name);text.append(`所选 ${g.count} 个会话${g.related?`，另有 ${g.related} 个关联子会话`:''}；删除文件及已识别索引，不另存会话备份。`);row.append(mark,text);groups.append(row);}
  const busy=['validating','deleting','cleaning','updating','installing','uninstalling'].includes(state.phase);$('#delete-confirm').disabled=state.phase!=='ready';$('#delete-cancel').disabled=busy;$('#action-close').disabled=busy;
  $('#delete-cancel').hidden=state.kind==='info';$('#delete-confirm').textContent=busy?(state.kind==='install'?'安装中…':state.kind==='uninstall'?'卸载中…':state.kind==='update'?'更新中…':state.kind==='delete'?'删除中…':'处理中…'):state.confirmLabel;$('#delete-confirm').className='button '+(['delete','uninstall'].includes(state.kind)?'danger':'primary');
  const progress=phases[state.phase]||'';$('#delete-progress').textContent=progress;$('#delete-progress').hidden=!progress;$('#delete-error').textContent=state.error;$('#delete-error').hidden=!state.error;
  if(!dialog.open)dialog.showModal();if(changed){$(scriptImport?'#file-directory':state.kind==='info'?'#delete-confirm':'#delete-cancel').focus();window.gateway.answerPrompt({id:state.id,presented:true}).catch(()=>{});}
 }
 async function answer(confirmed){if(!current)return;const id=current.id;await window.gateway.answerPrompt({id,confirmed,...(current.kind==='file'?{value:files.value()}: {})});}
 $('#action-close').onclick=()=>answer(false);$('#delete-cancel').onclick=()=>answer(false);$('#delete-confirm').onclick=()=>answer(true);dialog.addEventListener('cancel',e=>{e.preventDefault();answer(false);});
 window.gateway.onPrompt(state=>{request++;display(state);});const initial=++request;window.gateway.promptState().then(state=>{if(initial===request)display(state);});
 return{isOpen:()=>dialog.open};
}
