import {bindPopoverToggle} from './popover-toggle.ts';
const calendarIcon='<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4M17 3v4M3 11h18"/></svg>';
const iso=date=>`${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
const parse=value=>new Date(value+'T12:00:00');
export function dateRange({prefix,from,to,esc}){
 return `<div class="date-range" role="group" aria-label="自定义日期范围">${[['from','开始日期',from],['to','结束日期',to]].map(([key,label,value],index)=>`${index?'<span class="date-range-separator">至</span>':''}<div class="date-field"><span>${label}</span><input hidden type="date" data-date-input id="${prefix}-${key}" value="${esc(value)}" aria-label="${label}"><button type="button" class="date-trigger" id="${prefix}-${key}-trigger" data-date-for="${prefix}-${key}" aria-label="选择${label}" aria-haspopup="dialog" aria-expanded="false">${calendarIcon}<span>${esc(value.replaceAll('-',' / '))}</span><i class="history-select-chevron" aria-hidden="true"></i></button></div>`).join('')}</div>`;
}
function mountCalendar(trigger){
 const doc=trigger.ownerDocument,win=doc.defaultView,input=doc.getElementById(trigger.dataset.dateFor);
 const popup=doc.createElement('div');popup.className='date-calendar';popup.id=input.id+'-calendar';popup.popover='auto';popup.setAttribute('role','dialog');popup.setAttribute('aria-label',input.getAttribute('aria-label'));while(trigger.nextElementSibling?.matches('.date-calendar'))trigger.nextElementSibling.remove();trigger.after(popup);trigger.setAttribute('aria-controls',popup.id);
 let cursor=parse(input.value),month=new Date(cursor.getFullYear(),cursor.getMonth(),1,12);
 const opened=()=>popup.matches(':popover-open');
 const close=()=>{if(opened())popup.hidePopover();trigger.setAttribute('aria-expanded','false');};
 const position=()=>{const box=trigger.getBoundingClientRect(),width=Math.min(310,win.innerWidth-16);popup.style.width=width+'px';popup.style.left=Math.max(8,Math.min(box.left,win.innerWidth-width-8))+'px';popup.style.maxHeight=(win.innerHeight-16)+'px';const height=popup.offsetHeight||350;popup.style.top=Math.max(8,Math.min(box.bottom+8,win.innerHeight-height-8))+'px';};
 const choose=value=>{close();trigger.focus({preventScroll:true});if(input.value!==value){input.value=value;trigger.querySelector('span').textContent=value.replaceAll('-',' / ');input.dispatchEvent(new win.Event('change',{bubbles:true}));}};
 function draw(focus=false){
  const start=new Date(month);start.setDate(1-(start.getDay()+6)%7);const today=iso(new Date());
  const days=Array.from({length:42},(_,i)=>{const date=new Date(start);date.setDate(start.getDate()+i);const value=iso(date);return `<button type="button" data-date-value="${value}" class="date-day${date.getMonth()!==month.getMonth()?' outside':''}${value===input.value?' selected':''}${value===today?' today':''}" tabindex="${value===iso(cursor)?'0':'-1'}" aria-label="${date.getFullYear()}年${date.getMonth()+1}月${date.getDate()}日" aria-pressed="${value===input.value}" ${value===today?'aria-current="date"':''}>${date.getDate()}</button>`;}).join('');
  popup.innerHTML=`<div class="date-calendar-heading"><button type="button" data-date-month="-1" aria-label="上个月">‹</button><strong aria-live="polite">${month.getFullYear()} 年 ${month.getMonth()+1} 月</strong><button type="button" data-date-month="1" aria-label="下个月">›</button></div><div class="date-weekdays" aria-hidden="true">${['一','二','三','四','五','六','日'].map(d=>'<span>'+d+'</span>').join('')}</div><div class="date-days">${days}</div><div class="date-calendar-footer"><span>选择${input.id.endsWith('-from')?'开始':'结束'}日期</span><button type="button" data-date-today>今天</button></div>`;
  if(opened())position();if(focus)popup.querySelector('[data-date-value="'+iso(cursor)+'"]')?.focus({preventScroll:true});
 }
 function open(){if(opened())return;cursor=parse(input.value);month=new Date(cursor.getFullYear(),cursor.getMonth(),1,12);draw();popup.showPopover({source:trigger});position();trigger.setAttribute('aria-expanded','true');popup.querySelector('[tabindex="0"]')?.focus({preventScroll:true});}
 const unbindToggle=bindPopoverToggle(trigger,popup,()=>opened()?close():open());
 popup.onclick=event=>{const button=event.target.closest('button');if(!button)return;if(button.dataset.dateValue){choose(button.dataset.dateValue);return;}if(button.hasAttribute('data-date-today')){choose(iso(new Date()));return;}if(button.dataset.dateMonth){month.setMonth(month.getMonth()+Number(button.dataset.dateMonth));cursor=new Date(month);draw(true);}};
 popup.onkeydown=event=>{
  if(event.key==='Escape'){event.preventDefault();close();trigger.focus({preventScroll:true});return;}
  const shifts={ArrowLeft:-1,ArrowRight:1,ArrowUp:-7,ArrowDown:7};
  if(event.target.dataset.dateValue&&(event.key in shifts||['PageUp','PageDown','Home','End'].includes(event.key))){event.preventDefault();cursor=parse(event.target.dataset.dateValue);if(event.key in shifts)cursor.setDate(cursor.getDate()+shifts[event.key]);else if(event.key==='Home')cursor.setDate(cursor.getDate()-(cursor.getDay()+6)%7);else if(event.key==='End')cursor.setDate(cursor.getDate()+6-(cursor.getDay()+6)%7);else{const day=cursor.getDate();cursor.setDate(1);cursor.setMonth(cursor.getMonth()+(event.key==='PageUp'?-1:1));cursor.setDate(Math.min(day,new Date(cursor.getFullYear(),cursor.getMonth()+1,0).getDate()));}month=new Date(cursor.getFullYear(),cursor.getMonth(),1,12);draw(true);}
 };
 popup.addEventListener('toggle',()=>trigger.setAttribute('aria-expanded',String(opened())));
 const resize=()=>{if(opened())position();};const scroll=event=>{if(opened()&&!popup.contains(event.target)){const box=trigger.getBoundingClientRect();if(box.bottom<0||box.top>win.innerHeight)close();else position();}};
 win.addEventListener('resize',resize);doc.addEventListener('scroll',scroll,true);
 return{capture:()=>({id:input.id,open:opened(),cursor:iso(cursor),month:iso(month),focused:doc.activeElement===trigger||popup.contains(doc.activeElement)}),restore(state){if(state.open){open();cursor=parse(state.cursor);month=parse(state.month);draw(state.focused);}else if(state.focused)trigger.focus({preventScroll:true});},destroy(){close();popup.remove();unbindToggle();win.removeEventListener('resize',resize);doc.removeEventListener('scroll',scroll,true);}};
}
export function createDatePickers(){
 let controls=[],saved=[],mountedContext='',savedContext='';
 return{capture(){if(!controls.length)return;savedContext=mountedContext;saved=controls.map(c=>c.capture());controls.forEach(c=>c.destroy());controls=[];},restore(root,context){mountedContext=context;controls.forEach(c=>c.destroy());controls=[...root.querySelectorAll('[data-date-for]')].map(trigger=>{const control=mountCalendar(trigger),state=saved.find(s=>s.id===trigger.dataset.dateFor);if(state&&savedContext===context)control.restore(state);return control;});saved=[];}};
}
