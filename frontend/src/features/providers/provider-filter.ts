import {bindPopoverToggle} from '../../renderer/popover-toggle.ts';
// Enhance the supplier select with a styled, keyboard-accessible popover.
// The select remains the source of truth for the existing filtering behavior.
export function mountProviderFilter(select) {
 if (!select) return null;
 const document = select.ownerDocument;
 const trigger = document.createElement('button');
 trigger.type = 'button';
 trigger.id = 'plaza-provider-trigger';
 trigger.className = 'provider-select-trigger';
 trigger.setAttribute('role', 'combobox');
 trigger.setAttribute('aria-label', '模型供应商');
 trigger.setAttribute('aria-haspopup', 'listbox');
 trigger.setAttribute('aria-controls', 'plaza-provider-menu');
 trigger.setAttribute('aria-expanded', 'false');
 const label = document.createElement('span');
 label.textContent = select.selectedOptions[0]?.textContent || '全部供应商';
 trigger.append(label);
 const chevron = document.createElement('span');
 chevron.className = 'provider-select-chevron';
 chevron.setAttribute('aria-hidden', 'true');
 trigger.append(chevron);
 const menu = document.createElement('div');
 menu.id = 'plaza-provider-menu';
 menu.className = 'provider-select-menu';
 menu.popover = 'auto';
 menu.setAttribute('role', 'listbox');
 menu.setAttribute('aria-label', '选择供应商');
 const items = [...select.options].map((option, index) => {
  const item = document.createElement('div');
  item.id = 'plaza-provider-option-' + index;
  item.className = 'provider-select-option';
  item.dataset.value = option.value;
  item.setAttribute('role', 'option');
  item.setAttribute('aria-selected', String(option.selected));
  const name = document.createElement('span');
  name.textContent = option.textContent;
  name.title = option.textContent;
  item.append(name);
  const mark = document.createElement('span');
  mark.className = 'provider-select-check';
  mark.setAttribute('aria-hidden', 'true');
  mark.textContent = '✓';
  item.append(mark);
  menu.append(item);
  return item;
 });
 // An unchanged page keeps its DOM across renders, including controls mounted earlier: replace them instead of stacking another copy.
 while (select.nextElementSibling?.matches('.provider-select-trigger,.provider-select-menu')) select.nextElementSibling.remove();
 select.hidden = true;
 select.after(trigger, menu);
 let active = Math.max(0, select.selectedIndex), prefix = '', lastTyped = 0;
 const isOpen = () => menu.matches(':popover-open');
 function highlight(index, scroll = true) {
  active = Math.max(0, Math.min(items.length - 1, index));
  items.forEach((item, index) => item.classList.toggle('is-active', index === active));
  trigger.setAttribute('aria-activedescendant', items[active].id);
  if (scroll) items[active].scrollIntoView({block: 'nearest'});
 }
 function close() {
  if (isOpen()) menu.hidePopover();
  trigger.setAttribute('aria-expanded', 'false');
  trigger.removeAttribute('aria-activedescendant');
 }
 function position() {
  const box = trigger.getBoundingClientRect();
  const viewport = document.defaultView;
  const availableBelow = viewport.innerHeight - box.bottom - 16;
  const below = availableBelow >= Math.min(items.length * 44 + 14, 220);
  const room = Math.max(60, below ? availableBelow : box.top - 16);
  const height = Math.min(300, room, items.length * 44 + 14);
  menu.style.width = box.width + 'px';
  menu.style.left = Math.max(8, Math.min(box.left, viewport.innerWidth - box.width - 8)) + 'px';
  menu.style.top = (below ? box.bottom + 8 : box.top - height - 8) + 'px';
  menu.style.maxHeight = height + 'px';
 }
 function open() {
  if(isOpen())return;
  position();menu.showPopover({source:trigger});
  trigger.setAttribute('aria-expanded', 'true');
  highlight(active);
 }
 function choose(index) {
  const value = items[index].dataset.value;
  close();
  trigger.focus({preventScroll: true});
  if (select.value !== value) {
   select.value = value;
   select.dispatchEvent(new Event('change', {bubbles: true}));
  }
 }
 const unbindToggle=bindPopoverToggle(trigger,menu,()=>isOpen()?close():open());
 menu.addEventListener('toggle', () => {
  trigger.setAttribute('aria-expanded', String(isOpen()));
  if (!isOpen()) {trigger.removeAttribute('aria-activedescendant');}
 });
 menu.addEventListener('pointerdown', event => {if (event.target.closest('[role="option"]')) event.preventDefault();});
 menu.addEventListener('click', event => {
  const item = event.target.closest('[role="option"]');
  if (item) choose(items.indexOf(item));
 });
 trigger.addEventListener('keydown', event => {
  if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
   event.preventDefault();
   if (!isOpen()) {open(); if (event.key === 'Home') highlight(0); else if (event.key === 'End') highlight(items.length - 1); return;}
   highlight(event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (active + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length);
  } else if (event.key === 'Enter' || event.key === ' ') {
   event.preventDefault();
   if (isOpen()) choose(active); else open();
  } else if (event.key === 'Escape' || event.key === 'Tab') {
   if (isOpen()) {if (event.key === 'Escape') event.preventDefault();close();}
  } else if (event.key.length === 1 && !event.ctrlKey && !event.altKey && !event.metaKey) {
   event.preventDefault();
   const now = Date.now();prefix = now - lastTyped > 700 ? event.key : prefix + event.key;lastTyped = now;
   open();
   const start = active + 1;
   const index = items.findIndex((_, step) => items[(start + step) % items.length].textContent.trim().toLocaleLowerCase().startsWith(prefix.toLocaleLowerCase()));
   if (index >= 0) highlight((start + index) % items.length);
  }
 });
 const onResize=()=>{if(isOpen())position();};
 const onScroll=event=>{if(!isOpen()||menu.contains(event.target))return;const box=trigger.getBoundingClientRect(),area=trigger.closest('.plaza-page-top')?.getBoundingClientRect();if(area&&(box.bottom<area.top||box.top>area.bottom))close();else position();};
 document.addEventListener('scroll',onScroll,true);document.defaultView.addEventListener('resize',onResize);
 return {
  destroy(){close();unbindToggle();document.removeEventListener('scroll',onScroll,true);document.defaultView.removeEventListener('resize',onResize);},
  focus: () => trigger.focus({preventScroll: true}),
  restore(state) {
   const index = items.findIndex(item => item.dataset.value === state.activeValue);
   if (index >= 0) active = index;
   open();menu.scrollTop = state.scrollTop || 0;
  }
 };
}
