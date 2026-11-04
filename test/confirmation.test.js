import {test} from 'node:test';import assert from 'node:assert/strict';import {createRequire} from 'node:module';
const {ConfirmationController}=createRequire(import.meta.url)('../src/desktop/confirmation.cjs');
const tick=()=>new Promise(r=>setImmediate(r));
test('confirmation cannot be bypassed by a foreign/stale ID, before presentation or during planning',async()=>{
 const c=new ConfirmationController(()=>{});let finish,ran=false;const task=c.request({title:'Delete',count:1},{prepare:()=>new Promise(r=>finish=r),execute:()=>{ran=true;return 1;}});await tick();const {id}=c.view();
 assert.equal(c.answer({id,confirmed:true}).accepted,false);c.answer({id,presented:true});assert.equal(c.answer({id,confirmed:true}).accepted,false);assert.equal(c.answer({id:'foreign',confirmed:true}).accepted,false);assert.equal(ran,false);
 finish({count:2,token:'private-token'});await tick();assert.equal(c.view().count,2);assert.ok(!JSON.stringify(c.view()).includes('private-token'));assert.equal(c.answer({id,confirmed:true}).accepted,true);const result=await task;assert.equal(result.result,1);assert.equal(ran,true);assert.equal(c.answer({id,confirmed:true}).accepted,false);
});
test('cancel while preparing leaves execution untouched and late planning cannot reopen the prompt',async()=>{
 const changes=[],c=new ConfirmationController(s=>changes.push(s));let finish,ran=false;const task=c.request({title:'Delete'},{prepare:()=>new Promise(r=>finish=r),execute:()=>ran=true});await tick();c.answer({id:c.view().id,confirmed:false});assert.deepEqual(await task,{cancelled:true});finish({token:'later'});await tick();assert.equal(c.view(),null);assert.equal(ran,false);assert.equal(changes.at(-1),null);
});
test('only one prompt is owned, cancellation is disabled during execution and progress stays in that prompt',async()=>{
 const c=new ConfirmationController(()=>{});let end;const task=c.request({title:'Delete'},{execute:async(_,progress)=>{progress('deleting');await new Promise(r=>end=r);return 3;}});await assert.rejects(c.request({title:'other'}),/确认/);const id=c.view().id;c.answer({id,presented:true});c.answer({id,confirmed:true});await tick();assert.equal(c.view().phase,'deleting');assert.equal(c.answer({id,confirmed:false}).accepted,false);assert.equal(c.busy,true);end();assert.equal((await task).result,3);assert.equal(c.busy,false);
});
test('a changed target error rejects without reporting a successful deletion; preparation errors only allow cancel',async()=>{
 const c=new ConfirmationController(()=>{});let task=c.request({title:'Delete'},{execute:()=>{throw new Error('目标变化');}});let id=c.view().id;c.answer({id,presented:true});c.answer({id,confirmed:true});await assert.rejects(task,/变化/);assert.equal(c.view(),null);
 task=c.request({title:'Delete'},{prepare:()=>{throw new Error('unreadable');}});await tick();assert.equal(c.view().phase,'error');id=c.view().id;c.answer({id,presented:true});assert.equal(c.answer({id,confirmed:true}).accepted,false);c.answer({id,confirmed:false});assert.deepEqual(await task,{cancelled:true});
});

test('prompt IPC requires the exact main frame and renderer URL, and unregisters on window close',async()=>{
 const {EventEmitter}=await import('node:events');const {attachConfirmation}=createRequire(import.meta.url)('../src/desktop/confirmation.cjs');
 const parent=new EventEmitter(),webContents=new EventEmitter(),url='file:///fixture/index.html',handlers=new Map();webContents.mainFrame={url};webContents.send=()=>{};parent.webContents=webContents;parent.isDestroyed=()=>false;
 const c=attachConfirmation(parent,{rendererUrl:url,ipcMain:{handle:(name,handler)=>handlers.set(name,handler),removeHandler:name=>handlers.delete(name)}}),state=handlers.get('gateway:prompt-state'),answer=handlers.get('gateway:prompt-answer');
 for(const event of [{sender:{},senderFrame:webContents.mainFrame},{sender:webContents,senderFrame:{url}},{sender:webContents,senderFrame:{url:'https://remote.invalid/'}}]){assert.throws(()=>state(event),/来源/);assert.throws(()=>answer(event,{confirmed:true}),/来源/);}
 const event={sender:webContents,senderFrame:webContents.mainFrame},pending=c.request({title:'Delete'});assert.ok(state(event).id);answer(event,{id:state(event).id,confirmed:false});assert.deepEqual(await pending,{cancelled:true});parent.emit('closed');assert.equal(handlers.size,0);
});

test('file selection can show a validation error and retry in the same presented prompt',async()=>{
 const c=new ConfirmationController(()=>{});let attempts=0;const task=c.request({kind:'file',title:'选择文件',file:{mode:'open',extensions:['json']}},{execute:(_,__,value)=>{attempts++;if(!value?.path)throw new Error('请选择文件');return value.path;}}),id=c.view().id;
 assert.equal(c.answer({id,confirmed:true,value:{path:'bypass'}}).accepted,false);c.answer({id,presented:true});c.answer({id,confirmed:true,value:{}});await tick();assert.equal(c.view().id,id);assert.equal(c.view().phase,'ready');assert.equal(c.view().error,'请选择文件');c.answer({id,confirmed:true,value:{path:'chosen.json'}});assert.equal((await task).result,'chosen.json');assert.equal(attempts,2);
});

test('prepared deletion scope replaces the initial text and exposes project details without its private token',async()=>{
 const c=new ConfirmationController(()=>{}),task=c.request({kind:'delete',text:'initial',details:[]},{prepare:()=>({text:'delete parent and 2 children',warning:'other project directories',details:['D:\\Alpha','D:\\Beta'],detailsLabel:'查看涉及的项目目录',token:'private-scope-token'})});
 await tick();const state=c.view();assert.equal(state.phase,'ready');assert.equal(state.text,'delete parent and 2 children');assert.equal(state.warning,'other project directories');assert.deepEqual(state.details,['D:\\Alpha','D:\\Beta']);assert.equal(state.detailsLabel,'查看涉及的项目目录');assert.ok(!JSON.stringify(state).includes('private-scope-token'));c.answer({id:state.id,confirmed:false});assert.deepEqual(await task,{cancelled:true});
});
