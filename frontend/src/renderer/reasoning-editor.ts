import {query, queryAll} from "../dom.ts";
import {mountSelect}from'./history-select.ts';
import {REASONING_LEVELS,normalizeModelSettings,reasoningSummary}from'../core/model-metadata.ts';

// A top-layer popover lives outside the table's scroll clipping, but inside the modal's focus scope.
export function createReasoningEditor({getModel,onChange}){
 const pop=query('#reasoning-popover'),search=query('#reasoning-search');
 const list=query('#reasoning-options'),select=query('#reasoning-default');
 const notice=query('#reasoning-status');
 let index=null,trigger=null,defaultSelect=null;
 const isOpen=()=>pop.matches(':popover-open');
 function position(){
  if(!trigger?.isConnected||!isOpen())return;
  const r=trigger.getBoundingClientRect(),gap=5,pad=8,width=Math.min(246,innerWidth-2*pad);
  const below=innerHeight-r.bottom-pad,above=r.top-pad;
  const height=Math.min(410,Math.max(above,below)-gap);
  pop.style.width=`${width}px`;pop.style.maxHeight=`${Math.max(180,height)}px`;
  const h=pop.getBoundingClientRect().height;
  pop.style.left=`${Math.max(pad,Math.min(r.left,innerWidth-width-pad))}px`;
  pop.style.top=`${Math.max(pad,Math.min(below>=h?r.bottom+gap:r.top-h-gap,innerHeight-h-pad))}px`;
 }
 function render({focusLevel}: {focusLevel?:string}={}){
  const model=getModel(index);if(!model){close();return;}
  const chosen=model.reasoningLevels||[],q=search.value.trim().toLowerCase();
  const scroll=list.scrollTop;
  const rows=REASONING_LEVELS.filter(level=>level.includes(q));
  list.innerHTML=rows.length?rows.map(level=>`<button type="button" role="option" aria-selected="${chosen.includes(level)}" tabindex="-1" class="reasoning-option ${chosen.includes(level)?'chosen':''}" data-reasoning-level="${level}"><span class="reasoning-check" aria-hidden="true">${chosen.includes(level)?'✓':''}</span><span>${level}</span></button>`).join(''):'<div class="reasoning-empty">没有匹配的思考等级</div>';
  list.scrollTop=scroll;
  const defaultFocused=document.activeElement===query('#reasoning-default-trigger');
  defaultSelect?.destroy(true);
  select.innerHTML=`<option value="auto">自动</option>${chosen.map(level=>`<option value="${level}">${level}</option>`).join('')}`;
  select.value=model.reasoningDefault||'auto';
  defaultSelect=mountSelect(select);
  if(defaultFocused)query('#reasoning-default-trigger').focus({preventScroll:true});
  if(trigger?.isConnected){trigger.querySelector('.reasoning-summary').textContent=reasoningSummary(model);trigger.title=`可用：${chosen.join(', ')||'无'}；默认：${model.reasoningDefault==='auto'?'自动':model.reasoningDefault}`;}
  onChange(index,model);
  position();
  if(focusLevel)list.querySelector<HTMLButtonElement>(`[data-reasoning-level="${focusLevel}"]`)?.focus({preventScroll:true});
 }
 function close(){defaultSelect?.destroy(true);defaultSelect=null;if(isOpen())pop.hidePopover();}
 function open(button,modelIndex){
  if(isOpen()&&button===trigger){close();return;}
  close();index=modelIndex;trigger=button;
  const model=getModel(index);Object.assign(model,normalizeModelSettings(model));
  search.value='';notice.textContent='';render();
  trigger.setAttribute('aria-expanded','true');(pop.showPopover as (options?:{source:HTMLElement})=>void)({source:trigger});position();search.focus({preventScroll:true});
 }
 pop.addEventListener('beforetoggle',event=>{if(event.newState==='closed')trigger?.setAttribute('aria-expanded','false');});
 search.addEventListener('input',()=>{notice.textContent='';render();});
 search.addEventListener('keydown',event=>{
  if(event.key==='ArrowDown'||event.key==='ArrowUp'){
   event.preventDefault();const options=[...list.querySelectorAll<HTMLButtonElement>('[role=option]')];(event.key==='ArrowDown'?options[0]:options.at(-1))?.focus({preventScroll:true});
  }
 });
 list.addEventListener('click',event=>{
  const option=(event.target as HTMLElement).closest<HTMLElement>('[data-reasoning-level]');if(!option)return;
  const model=getModel(index),level=option.dataset.reasoningLevel,oldDefault=model.reasoningDefault;
  const choices=new Set(model.reasoningLevels);choices.has(level)?choices.delete(level):choices.add(level);
  model.reasoningLevels=REASONING_LEVELS.filter(value=>choices.has(value));
  model.reasoningDefault=choices.has(oldDefault)?oldDefault:'auto';model.settingsManual=true;
  notice.textContent=oldDefault!=='auto'&&model.reasoningDefault==='auto'?'原默认等级已取消，默认已改为自动。':'';
  render({focusLevel:level});
 });
 list.addEventListener('keydown',event=>{
  const options=[...list.querySelectorAll<HTMLButtonElement>('[role=option]')],current=options.indexOf(event.target as HTMLButtonElement);let next;
  if(event.key==='ArrowDown')next=(current+1)%options.length;
  else if(event.key==='ArrowUp')next=(current-1+options.length)%options.length;
  else if(event.key==='Home')next=0;
  else if(event.key==='End')next=options.length-1;
  else return;
  if(options[next]){event.preventDefault();options[next].focus();}
 });
 select.addEventListener('change',()=>{
  const model=getModel(index);model.reasoningDefault=model.reasoningLevels.includes(select.value)?select.value:'auto';model.settingsManual=true;notice.textContent='';render();
 });
 // Do not submit the enclosing provider form from the search input.
 search.addEventListener('keydown',event=>{if(event.key==='Enter')event.preventDefault();});
 window.addEventListener('resize',position);
 document.addEventListener('scroll',event=>{if(isOpen()&&!pop.contains(event.target as Node))position();},true);
 return {open,close};
}
