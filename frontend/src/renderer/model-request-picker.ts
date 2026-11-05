import {bindPopoverToggle} from './popover-toggle.ts';
// Editable model name with the same top-layer menu as the other provider controls.
export function mountModelRequestPicker(input,getOptions){
 const doc=input.ownerDocument,view=doc.defaultView,wrapper=input.parentElement,trigger=wrapper.querySelector('button');
 const menu=doc.createElement('div');menu.id=input.id+'-menu';menu.className='history-select-menu model-request-menu';menu.popover='auto';menu.setAttribute('role','listbox');menu.setAttribute('aria-label','实际请求模型候选');wrapper.after(menu);
 input.setAttribute('role','combobox');input.setAttribute('aria-autocomplete','list');input.setAttribute('aria-controls',menu.id);input.setAttribute('aria-haspopup','listbox');input.setAttribute('aria-expanded','false');
 trigger.setAttribute('aria-haspopup','listbox');trigger.setAttribute('aria-controls',menu.id);trigger.setAttribute('aria-expanded','false');
 let options=[],active=-1,query='';
 const isOpen=()=>menu.matches(':popover-open');
 function position(){
  const box=wrapper.getBoundingClientRect(),pad=8,gap=6,width=Math.min(Math.max(box.width,260),view.innerWidth-pad*2),total=Math.max(options.length,1)*40+14;
  const below=view.innerHeight-box.bottom-pad-gap,above=box.top-pad-gap,down=below>=Math.min(total,180)||below>=above;
  const height=Math.min(total,280,Math.max(0,down?below:above));
  Object.assign(menu.style,{width:width+'px',maxHeight:height+'px',left:Math.max(pad,Math.min(box.left,view.innerWidth-width-pad))+'px',top:(down?box.bottom+gap:box.top-height-gap)+'px'});
 }
 function highlight(index){
  active=index;const items=[...menu.querySelectorAll('[role="option"]')];items.forEach((item,i)=>item.classList.toggle('is-active',i===index));
  if(items[index]){input.setAttribute('aria-activedescendant',items[index].id);items[index].scrollIntoView({block:'nearest'});}else input.removeAttribute('aria-activedescendant');
 }
 function render(){
  options=[...new Set<string>(getOptions())].filter(id=>id.toLocaleLowerCase().includes(query.toLocaleLowerCase()));menu.replaceChildren();
  for(const [index,value]of options.entries()){
   const item=doc.createElement('div');item.id=menu.id+'-option-'+index;item.className='history-select-option';item.dataset.index=String(index);item.setAttribute('role','option');item.setAttribute('aria-selected',String(value===input.value));
   const text=doc.createElement('span');text.textContent=value;text.title=value;
   const check=doc.createElement('span');check.className='history-select-check';check.textContent='✓';check.setAttribute('aria-hidden','true');item.append(text,check);menu.append(item);
  }
  if(!options.length){const empty=doc.createElement('div');empty.className='model-request-empty';empty.textContent='没有匹配的模型，可继续使用手动输入的名称';menu.append(empty);}
  active=options.indexOf(input.value);highlight(active);position();
 }
 function open(filter=''){query=filter;render();if(!isOpen())menu.showPopover({source:trigger});input.setAttribute('aria-expanded','true');trigger.setAttribute('aria-expanded','true');highlight(active);}
 function close(){if(isOpen())menu.hidePopover();input.setAttribute('aria-expanded','false');trigger.setAttribute('aria-expanded','false');input.removeAttribute('aria-activedescendant');}
 function choose(index){if(options[index]===undefined)return;input.value=options[index];input.dispatchEvent(new view.Event('input',{bubbles:true}));input.dispatchEvent(new view.Event('change',{bubbles:true}));close();input.focus({preventScroll:true});}
 const onInput=()=>{if(doc.activeElement===input)open(input.value);};
 const onToggle=()=>{if(isOpen())close();else open();input.focus({preventScroll:true});};
 const onKey=event=>{
  if(event.key==='ArrowDown'||event.key==='ArrowUp'){
   event.preventDefault();if(!isOpen()){open();if(active<0)highlight(event.key==='ArrowDown'?0:options.length-1);}else if(options.length)highlight(active<0?(event.key==='ArrowDown'?0:options.length-1):(active+(event.key==='ArrowDown'?1:-1)+options.length)%options.length);
  }else if(event.key==='Enter'&&isOpen()){event.preventDefault();if(active>=0)choose(active);else close();}
  else if(event.key==='Escape'&&isOpen()){event.preventDefault();event.stopPropagation();close();}
  else if(event.key==='Tab')close();
 };
 const onFocusOut=(event:FocusEvent)=>{const next=event.relatedTarget as Node|null;if(next&&(wrapper.contains(next)||menu.contains(next)))return;queueMicrotask(()=>{if(!wrapper.contains(doc.activeElement)&&!menu.contains(doc.activeElement))close();});};
 const onScroll=event=>{if(isOpen()&&!menu.contains(event.target)){const box=wrapper.getBoundingClientRect(),body=input.closest('.dialog-scroll').getBoundingClientRect();if(box.bottom<body.top||box.top>body.bottom)close();else position();}};
 const onResize=()=>{if(isOpen())position();};
 input.addEventListener('input',onInput);input.addEventListener('keydown',onKey);const unbindToggle=bindPopoverToggle(trigger,menu,onToggle);wrapper.addEventListener('focusout',onFocusOut);
 menu.addEventListener('pointerdown',event=>{if(event.target.closest('[role="option"]'))event.preventDefault();});
 menu.addEventListener('click',event=>{const item=event.target.closest('[role="option"]');if(item){event.preventDefault();choose(Number(item.dataset.index));}});
 menu.addEventListener('beforetoggle',event=>{if(event.newState==='closed'){input.setAttribute('aria-expanded','false');trigger.setAttribute('aria-expanded','false');input.removeAttribute('aria-activedescendant');}});
 doc.addEventListener('scroll',onScroll,true);view.addEventListener('resize',onResize);
 return{destroy(){close();input.removeEventListener('input',onInput);input.removeEventListener('keydown',onKey);unbindToggle();wrapper.removeEventListener('focusout',onFocusOut);doc.removeEventListener('scroll',onScroll,true);view.removeEventListener('resize',onResize);menu.remove();}};
}
