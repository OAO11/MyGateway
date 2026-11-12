import assert from 'node:assert/strict';
import test from 'node:test';
import {createPointerRenderGate} from '../src/renderer/pointer-render-gate.ts';

function createFrameQueue(){
 const callbacks=new Map();let next=0;
 return{
  callbacks,
  schedule(callback){const id=++next;callbacks.set(id,callback);return id;},
  cancel(id){callbacks.delete(id);},
  flush(){const tasks=[...callbacks.values()];callbacks.clear();for(const callback of tasks)callback(0);},
 };
}

test('defers background renders until the pointer interaction and click have settled',()=>{
 const frames=createFrameQueue();let renders=0;
 const gate=createPointerRenderGate(()=>renders++,frames.schedule,frames.cancel);

 gate.pointerDown(1);
 gate.request();
 gate.request();
 assert.equal(renders,0);

 gate.pointerUp(1);
 gate.request();
 assert.equal(renders,0);
 frames.flush();
 assert.equal(renders,1);
});

test('renders immediately outside pointer interactions and recovers from cancellation',()=>{
 const frames=createFrameQueue();let renders=0;
 const gate=createPointerRenderGate(()=>renders++,frames.schedule,frames.cancel);

 gate.request();
 assert.equal(renders,1);
 gate.pointerDown(2);
 gate.request();
 gate.cancelAll();
 assert.equal(renders,1);
 frames.flush();
 assert.equal(renders,2);
});

test('a new pointer press postpones an already scheduled render',()=>{
 const frames=createFrameQueue();let renders=0;
 const gate=createPointerRenderGate(()=>renders++,frames.schedule,frames.cancel);

 gate.pointerDown(3);
 gate.request();
 gate.pointerUp(3);
 gate.pointerDown(4);
 assert.equal(frames.callbacks.size,0);
 frames.flush();
 assert.equal(renders,0);
 gate.pointerUp(4);
 frames.flush();
 assert.equal(renders,1);
});
