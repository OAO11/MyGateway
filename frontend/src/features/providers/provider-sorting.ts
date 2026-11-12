import {moveProvider} from '../../core/provider-order.ts';

type Options = {
 root: HTMLElement;
 getOrder: () => string[];
 save: (order: string[]) => Promise<unknown>;
 onSaved: () => void;
 onError: (error: Error) => void;
 onSettled: () => Promise<void>;
 onCancel: () => void;
};

export function mountProviderSorting({root,getOrder,save,onSaved,onError,onSettled,onCancel}: Options) {
 let source: string | null = null, saving = false, frame = 0, pointerX = 0, pointerY = 0;
 const rowAt = (element: EventTarget | null) => element instanceof Element ? element.closest<HTMLElement>('.provider-records [data-provider-row]') : null;
 const rows = () => [...root.querySelectorAll<HTMLElement>('.provider-records [data-provider-row]')];
 const clearMarkers = () => rows().forEach(row => row.classList.remove('provider-drop-before','provider-drop-after'));
 function mark(row: HTMLElement | null) {
  clearMarkers();
  if (row && row.dataset.providerRow !== source) row.classList.add(pointerY >= row.getBoundingClientRect().top + row.offsetHeight / 2 ? 'provider-drop-after' : 'provider-drop-before');
 }
 function endDrag() {
  source = null;
  cancelAnimationFrame(frame);
  clearMarkers();
  rows().forEach(row => row.classList.remove('provider-dragging'));
 }
 function autoScroll() {
  if (!source) return;
  const records = root.querySelector<HTMLElement>('.provider-records');
  if (records) {
   const rect = records.getBoundingClientRect();
   if (pointerX >= rect.left && pointerX <= rect.right && pointerY >= rect.top && pointerY <= rect.bottom) {
    const edge = 45, top = rect.top + (records.querySelector('thead')?.getBoundingClientRect().height || 0);
    const delta = pointerY < top + edge ? -Math.min(14,(top + edge - pointerY) / 3) : pointerY > rect.bottom - edge ? Math.min(14,(pointerY - rect.bottom + edge) / 3) : 0;
    if (delta) { records.scrollTop += delta; mark(rowAt(document.elementFromPoint(pointerX,pointerY))); }
   }
  }
  frame = requestAnimationFrame(autoScroll);
 }
 async function commit(from: string, target: string, after: boolean, keyboard = false) {
  const current = getOrder(), next = moveProvider(current,from,target,after);
  if (next.every((id,index) => id === current[index])) { endDrag(); onCancel(); return; }
  saving = true;
  endDrag();
  const records = root.querySelector('.provider-records');
  records?.setAttribute('aria-busy','true');
  try { await save(next); onSaved(); }
  catch (error) { onError(error as Error); }
  finally {
   saving = false;
   records?.removeAttribute('aria-busy');
   try {
    await onSettled();
    if (keyboard) [...root.querySelectorAll<HTMLElement>('[data-provider-drag]')].find(handle => handle.dataset.providerDrag === from)?.focus({preventScroll:true});
   } catch (error) { onError(error as Error); }
  }
 }
 root.addEventListener('dragstart',event => {
  const handle = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-provider-drag]') : null;
  if (!handle) return;
  if (saving || !event.dataTransfer) { event.preventDefault(); return; }
  source = handle.dataset.providerDrag;
  pointerX = event.clientX; pointerY = event.clientY;
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain',source);
  rowAt(handle)?.classList.add('provider-dragging');
  frame = requestAnimationFrame(autoScroll);
 });
 document.addEventListener('dragover',event => {
  if (!source) return;
  pointerX = event.clientX; pointerY = event.clientY;
  const row = rowAt(event.target);
  mark(row);
  if (row) { event.preventDefault(); if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'; }
 });
 root.addEventListener('drop',event => {
  const row = rowAt(event.target);
  if (!source || !row) return;
  event.preventDefault();
  void commit(source,row.dataset.providerRow,event.clientY >= row.getBoundingClientRect().top + row.offsetHeight / 2);
 });
 document.addEventListener('dragend',() => {
  const cancelled = source !== null;
  endDrag();
  if (cancelled && !saving) onCancel();
 });
 root.addEventListener('keydown',event => {
  if (!event.altKey || !['ArrowUp','ArrowDown'].includes(event.key)) return;
  const handle = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-provider-drag]') : null;
  if (!handle) return;
  event.preventDefault();
  if (saving || source) return;
  const visible = rows(), index = visible.indexOf(rowAt(handle)), after = event.key === 'ArrowDown';
  const target = visible[index + (after ? 1 : -1)];
  if (target) void commit(handle.dataset.providerDrag,target.dataset.providerRow,after,true);
 });
 return {isActive: () => source !== null || saving};
}
