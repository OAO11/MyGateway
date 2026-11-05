// Associate the trigger with its popover before pointer light-dismiss runs.
// The click handler owns positioning and toggling; cancel the native second toggle.
export function bindPopoverToggle(trigger,popover,toggle){
 trigger.popoverTargetElement=popover;
 const onClick=event=>{event.preventDefault();toggle();};
 trigger.addEventListener('click',onClick);
 return()=>{
  trigger.removeEventListener('click',onClick);
  if(trigger.popoverTargetElement===popover)trigger.popoverTargetElement=null;
 };
}
