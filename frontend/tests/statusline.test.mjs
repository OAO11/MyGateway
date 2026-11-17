import test from 'node:test';
import assert from 'node:assert/strict';
import {moveItem,moveWidget,patchWidget,addNativeItem,ansiParts,nativePreview,nativeItem} from '../src/features/settings/statusline/model.ts';
test('Claude editing preserves per-widget and global fields while moving across rows',()=>{
 const settings={lines:[[{id:'a',type:'model',future:'kept'},{id:'b',type:'git-branch'}],[]],futureGlobal:true};
 const edited=patchWidget(settings,'a',{color:'red'});
 assert.equal(edited.futureGlobal,true);assert.equal(edited.lines[0][0].future,'kept');assert.equal(settings.lines[0][0].color,undefined);
 const moved=moveWidget(edited.lines,0,0,1,0);assert.equal(moved[1][0].id,'a');assert.equal(moved[0][0].id,'b');
 assert.equal(moveWidget(moved,10,0,0,0),moved);
 assert.deepEqual(moveWidget([[{id:'a'},{id:'b'},{id:'c'}]],0,0,0,2)[0].map(w=>w.id),['b','c','a']);
});
test('Codex retains unknown items and aliases, prevents duplicates and preserves order',()=>{
 const list=['model-name','future-item','context-used'];assert.deepEqual(moveItem(list,2,0),['context-used','model-name','future-item']);
 assert.equal(addNativeItem(list,'future-item'),list);assert.deepEqual(list,['model-name','future-item','context-used']);
 assert.equal(nativeItem('session-id').type,'thread-id');assert.match(nativePreview(list),/GPT-5.4.*future-item.*18%/);
});
test('ANSI parser safely separates text from terminal styling and strips OSC controls',()=>{
 const parts=ansiParts('\x1b[38;5;30m模型 <script>alert(1)</script>\x1b[0m plain');
 assert.equal(parts[0].text,'模型 <script>alert(1)</script>');assert.equal(parts[0].style.color,'rgb(0,135,135)');assert.deepEqual(parts[1].style,{});
 const rgb=ansiParts('\x1b[1;38;2;10;20;30;48;5;232mhello\x1b[22;39;49m!');assert.equal(rgb[0].style.color,'rgb(10,20,30)');assert.equal(rgb[0].style.backgroundColor,'rgb(8,8,8)');assert.deepEqual(rgb[1].style,{});
 const osc=ansiParts('\x1b]8;;https://example.test\x07link\x1b]8;;\x07\x1b[2J');assert.equal(osc.map(p=>p.text).join(''),'link');
});
