export function mountFilePicker(dialog,{getCurrent,onChange=()=>{}}){
 const $=id=>dialog.querySelector(id),box=$('#file-picker');let sequence=0,listing=null,choosingId=null;
 const error=text=>{$('#file-error').textContent=text;};
 const join=(directory,name)=>directory.replace(/[\\/]+$/,'')+'\\'+name;
 async function browse(directory,offset=0){
  const state=getCurrent();if(state?.kind!=='file')return;
  const id=state.id,request=++sequence,list=$('#file-list');error('');
  list.setAttribute('aria-busy','true');$('#file-status').textContent='正在读取文件夹…';
  try{
   const result=await window.gateway.invoke('browseFiles',{id,directory,query:$('#file-search').value,offset});
   if(request!==sequence||getCurrent()?.id!==id)return;
   listing=result;$('#file-directory').value=result.directory;list.replaceChildren();
   for(const item of result.entries){
    const button=document.createElement('button');button.type='button';button.className='file-entry';
    button.dataset.name=item.name;button.dataset.directory=String(item.directory);button.title=item.name;
    button.setAttribute('aria-label',(item.directory?'打开文件夹 ':'选择文件 ')+item.name);
    if(!item.directory){
     const selected=join(result.directory,item.name)===$('#file-path').value;
     button.setAttribute('aria-pressed',String(selected));if(selected)button.classList.add('selected');
    }
    const chevron=document.createElement('span');chevron.className='file-entry-chevron';chevron.textContent=item.directory?'▸':'';chevron.setAttribute('aria-hidden','true');
    const icon=document.createElement('span');icon.className=item.directory?'file-entry-icon':'file-entry-selection';icon.setAttribute('aria-hidden','true');
    const name=document.createElement('span');name.className='file-entry-name';name.textContent=item.name;
    if(item.directory)button.append(chevron);
    button.append(icon,name);
    if(!item.directory){const selectedLabel=document.createElement('span');selectedLabel.className='file-entry-selected-label';selectedLabel.textContent='已选择';selectedLabel.setAttribute('aria-hidden','true');button.append(selectedLabel);}
    button.onclick=()=>{
     const full=join(result.directory,item.name);
     if(item.directory){$('#file-search').value='';browse(full);}
     else{
      $('#file-path').value=full;
      list.querySelectorAll('.selected').forEach(entry=>{entry.classList.remove('selected');entry.setAttribute('aria-pressed','false');});
      button.classList.add('selected');button.setAttribute('aria-pressed','true');
     }
    };
    list.append(button);
   }
   if(!result.entries.length){const empty=document.createElement('div');empty.className='file-list-empty';empty.textContent='此文件夹没有匹配文件';list.append(empty);}
   $('#file-status').textContent=result.total?`共 ${result.total} 项，显示 ${result.offset+1}–${result.offset+result.entries.length}`:'此文件夹没有匹配文件';
   const ready=getCurrent()?.phase==='ready';
   $('#file-prev').disabled=!ready||result.offset===0;$('#file-next').disabled=!ready||result.offset+result.entries.length>=result.total;
  }catch(e){
   if(request!==sequence||getCurrent()?.id!==id)return;
   error(e.message);$('#file-status').textContent='读取失败，请输入其他文件夹路径。';
  }finally{
   if(request===sequence&&getCurrent()?.id===id){list.setAttribute('aria-busy','false');onChange();}
  }
 }
 function show(state,changed){
  box.hidden=state.kind!=='file';if(box.hidden){sequence++;return;}
  if(changed){
   listing=null;$('#file-list').replaceChildren();
   $('#file-path').value=state.file.mode==='save'?join(state.file.directory,state.file.defaultName):'';
   $('#file-directory').value=state.file.directory;$('#file-search').value='';$('#file-overwrite').checked=false;
   $('#file-overwrite-label').hidden=state.file.mode!=='save';$('#file-path-label').firstChild.textContent=state.file.mode==='save'?'保存路径':'所选文件路径';
   $('#file-types').textContent='文件类型：'+state.file.extensions.map(extension=>'.'+extension).join(' / ');browse(state.file.directory);
  }
  $('#file-choose-directory').textContent=state.file.mode==='open'?'选择文件…':'选择文件夹…';
  for(const input of box.querySelectorAll('input,button'))input.disabled=state.phase!=='ready';
  $('#file-choose-directory').disabled=state.phase!=='ready'||choosingId===state.id;
  $('#file-prev').disabled=state.phase!=='ready'||!listing||listing.offset===0;
  $('#file-next').disabled=state.phase!=='ready'||!listing||listing.offset+listing.entries.length>=listing.total;
 }
 $('#file-choose-directory').onclick=async()=>{
  const state=getCurrent();if(state?.kind!=='file'||state.phase!=='ready'||choosingId!==null)return;
  choosingId=state.id;
  const button=$('#file-choose-directory');button.disabled=true;error('');
  try{
   const result=await window.gateway.invoke(state.file.mode==='open'?'chooseFile':'chooseFileDirectory',{id:state.id,directory:$('#file-directory').value});
   if(getCurrent()?.id===state.id&&getCurrent()?.phase==='ready'&&!result.cancelled){
    sequence++;$('#file-search').value='';
    if('path' in result)$('#file-path').value=result.path;
    await browse(result.directory);
   }
  }
  catch(e){if(getCurrent()?.id===state.id)error(e.message);}
  finally{choosingId=null;button.disabled=getCurrent()?.phase!=='ready';}
 };
 $('#file-go').onclick=()=>browse($('#file-directory').value);
 $('#file-up').onclick=()=>{if(listing){$('#file-search').value='';browse(listing.parent);}};
 $('#file-search').oninput=()=>browse($('#file-directory').value);
 $('#file-prev').onclick=()=>browse($('#file-directory').value,Math.max(0,(listing?.offset||0)-200));
 $('#file-next').onclick=()=>browse($('#file-directory').value,(listing?.offset||0)+200);
 $('#file-directory').onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();browse(event.target.value);}};
 $('#file-list').onkeydown=event=>{
  if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
  const entries=[...$('#file-list').querySelectorAll('button')],index=entries.indexOf(document.activeElement);
  const next=event.key==='Home'?0:event.key==='End'?entries.length-1:Math.max(0,Math.min(entries.length-1,index+(event.key==='ArrowDown'?1:-1)));
  if(entries[next]){event.preventDefault();entries[next].focus();}
 };
 return{show,value:()=>({path:$('#file-path').value.trim(),overwrite:$('#file-overwrite').checked})};
}
