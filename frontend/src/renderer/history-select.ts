import {bindPopoverToggle} from './popover-toggle.ts';
// Keep native select values and change events while presenting a shared desktop menu.
export function mountSelect(select) {
 const document=select.ownerDocument, window=document.defaultView;
 const trigger=document.createElement('button');
 trigger.type='button';trigger.id=select.id+'-trigger';trigger.className='history-select-trigger';
 for(const [name,value] of Object.entries({role:'combobox','aria-label':select.getAttribute('aria-label')||'选择筛选条件','aria-haspopup':'listbox','aria-controls':select.id+'-menu','aria-expanded':'false'}))trigger.setAttribute(name,value);
 trigger.disabled=select.disabled;
 const label=document.createElement('span');label.textContent=select.selectedOptions[0]?.textContent||'';trigger.title=label.textContent;
 const arrow=document.createElement('span');arrow.className='history-select-chevron';arrow.setAttribute('aria-hidden','true');trigger.append(label,arrow);
 const menu=document.createElement('div');menu.id=select.id+'-menu';menu.className='history-select-menu';menu.popover='auto';menu.setAttribute('role','listbox');menu.setAttribute('aria-label',trigger.getAttribute('aria-label'));
 const options=[...select.options].map((option,index)=>{
  const item=document.createElement('div');item.id=select.id+'-option-'+index;item.className='history-select-option';item.dataset.value=option.value;item.setAttribute('role','option');item.setAttribute('aria-selected',String(option.selected));item.setAttribute('aria-disabled',String(option.disabled));
  const text=document.createElement('span');text.textContent=option.textContent;text.title=option.textContent;
  const check=document.createElement('span');check.className='history-select-check';check.textContent='✓';check.setAttribute('aria-hidden','true');item.append(text,check);menu.append(item);return item;
 });
 // An unchanged page keeps its DOM across renders, including controls mounted earlier: replace them instead of stacking another copy.
 while(select.nextElementSibling?.matches('.history-select-trigger,.history-select-menu'))select.nextElementSibling.remove();
 select.hidden=true;select.after(trigger,menu);
 let active=Math.max(0,select.selectedIndex),prefix='',typedAt=0;
 const isOpen=()=>menu.matches(':popover-open');
 function highlight(index,scroll=true){
  if(!options[index])return;active=index;
  options.forEach((item,i)=>item.classList.toggle('is-active',i===active));
  trigger.setAttribute('aria-activedescendant',options[active].id);
  if(scroll)options[active].scrollIntoView({block:'nearest'});
 }
 function position(){
  const box=trigger.getBoundingClientRect(),margin=8,width=Math.min(Math.max(box.width,160),window.innerWidth-2*margin),total=options.length*40+14;
  const below=window.innerHeight-box.bottom-margin,above=box.top-margin,down=below>=Math.min(total,200)||below>=above;
  const height=Math.min(total,300,Math.max(0,down?below:above));
  Object.assign(menu.style,{width:width+'px',left:Math.max(margin,Math.min(box.left,window.innerWidth-width-margin))+'px',top:(down?box.bottom+6:box.top-height-6)+'px',maxHeight:height+'px'});
 }
 function close(){if(isOpen())menu.hidePopover();trigger.setAttribute('aria-expanded','false');trigger.removeAttribute('aria-activedescendant');}
 function open(){if(trigger.disabled||!options.length||isOpen())return;position();menu.showPopover({source:trigger});trigger.setAttribute('aria-expanded','true');highlight(active);}
 function choose(index){
  if(!options[index]||select.options[index].disabled)return;
  const value=options[index].dataset.value;active=index;label.textContent=select.options[index].textContent;trigger.title=label.textContent;options.forEach((item,i)=>item.setAttribute('aria-selected',String(i===index)));close();trigger.focus({preventScroll:true});
  if(select.value!==value){select.value=value;select.dispatchEvent(new window.Event('change',{bubbles:true}));}
 }
 const unbindToggle=bindPopoverToggle(trigger,menu,()=>isOpen()?close():open());
 trigger.addEventListener('keydown',event=>{
  const key=event.key;
  if(['ArrowDown','ArrowUp','Home','End'].includes(key)){
   event.preventDefault();const wasOpen=isOpen();open();
   if(key==='Home'||key==='End'){const indexes=options.map((_,i)=>i).filter(i=>!select.options[i].disabled);highlight(key==='Home'?indexes[0]:indexes.at(-1));}
   else if(wasOpen){const step=key==='ArrowDown'?1:-1;for(let i=1;i<=options.length;i++){const index=(active+step*i+options.length)%options.length;if(!select.options[index].disabled){highlight(index);break;}}}
  }else if(key==='Enter'||key===' '){event.preventDefault();if(isOpen())choose(active);else open();}
  else if(key==='Escape'||key==='Tab'){if(isOpen()){if(key==='Escape'){event.preventDefault();event.stopPropagation();}close();}}
  else if(key.length===1&&!event.ctrlKey&&!event.altKey&&!event.metaKey){
   event.preventDefault();const now=Date.now();prefix=now-typedAt>700?key:prefix+key;typedAt=now;open();
   const term=prefix.toLocaleLowerCase();for(let i=1;i<=options.length;i++){const index=(active+i)%options.length;if(!select.options[index].disabled&&select.options[index].textContent.trim().toLocaleLowerCase().startsWith(term)){highlight(index);break;}}
  }
 });
 menu.addEventListener('pointerdown',event=>{if(event.target.closest('[role="option"]'))event.preventDefault();});
 menu.addEventListener('click',event=>{const item=event.target.closest('[role="option"]');if(item){event.preventDefault();choose(options.indexOf(item));}});
 menu.addEventListener('beforetoggle',event=>{trigger.setAttribute('aria-expanded',String(event.newState==='open'));if(event.newState==='closed')trigger.removeAttribute('aria-activedescendant');});
 menu.addEventListener('toggle',()=>{trigger.setAttribute('aria-expanded',String(isOpen()));if(!isOpen())trigger.removeAttribute('aria-activedescendant');});
 const sync=()=>{active=Math.max(0,select.selectedIndex);label.textContent=select.selectedOptions[0]?.textContent||'';trigger.title=label.textContent;trigger.disabled=select.disabled;options.forEach((item,i)=>item.setAttribute('aria-selected',String(i===select.selectedIndex)));};
 select.addEventListener('change',sync);
 const onResize=()=>{if(isOpen())position();};
 const onScroll=event=>{if(isOpen()&&!menu.contains(event.target)){const box=trigger.getBoundingClientRect();if(box.bottom<0||box.top>window.innerHeight)close();else position();}};
 window.addEventListener('resize',onResize);document.addEventListener('scroll',onScroll,true);
 return{
  sync,
  capture:()=>({id:select.id,focused:document.activeElement===trigger,open:isOpen(),activeValue:options[active]?.dataset.value,scrollTop:menu.scrollTop}),
  restore(state,sameContext){if(state.focused)trigger.focus({preventScroll:true});if(state.open&&sameContext){const index=options.findIndex(item=>item.dataset.value===state.activeValue);if(index>=0)active=index;open();menu.scrollTop=state.scrollTop;}},
  destroy(remove=false){close();unbindToggle();select.removeEventListener('change',sync);window.removeEventListener('resize',onResize);document.removeEventListener('scroll',onScroll,true);if(remove){trigger.remove();menu.remove();select.hidden=false;}}
 };
}
export function createHistorySelects(){
 let controls=[],saved=[],mountedContext='',savedContext='';
 return{
  reset(){controls.forEach(control=>control.destroy(true));controls=[];saved=[];mountedContext="";savedContext="";},
  capture({remove=false}={}){if(!controls.length)return;saved=controls.map(control=>control.capture());savedContext=mountedContext;controls.forEach(control=>control.destroy(remove));controls=[];},
  restore(root,context){
   mountedContext=context;controls.forEach(control=>control.destroy());
   controls=[...(root.querySelectorAll?.('select[data-history-select]')||[])].map(select=>{const control=mountSelect(select),state=saved.find(state=>state.id===select.id);if(state)control.restore(state,context===savedContext);return control;});
   saved=[];
  }
 };
}
