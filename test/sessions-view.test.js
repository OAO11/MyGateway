import assert from'node:assert/strict';import{test}from'node:test';
import{createSessionsView}from'../src/renderer/sessions-view.js';
const key=(group,client='all',query='',page=0)=>JSON.stringify([group,client,query,page]);
const esc=s=>String(s??'').replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;').replaceAll('>','&gt;');
function fixture(){const sessions=Array.from({length:76},(_,i)=>({key:'claude/'+i,id:String(i),title:'Session '+i,client:'claude',directory:i===75?'D:\\B':'D:\\A',directoryKey:i===75?'b':'a',updatedAt:'2026-10-30T00:00:00Z',resumable:true}));const data={sessions,groups:[{key:'a',directory:'D:\\A',count:75},{key:'b',directory:'D:\\B',count:1}],warnings:[]};const calls=[];const view=createSessionsView({api:async(method,payload)=>{calls.push({method,payload});return method==='sessions'?data:{};},esc,icon:()=>'',toast:()=>{}});return{view,data,calls};}
const directory=group=>({closest:selector=>selector==='[data-session-directory]'?{dataset:{sessionDirectory:group}}:null});
const action=(name,sessionKey)=>({closest:selector=>selector==='[data-session-action]'?{dataset:{sessionAction:name,sessionKey},disabled:false}:null});
function root(viewKey,{left=0,right=0}={}){const directory={scrollTop:left,scrollLeft:3},records={scrollTop:right,scrollLeft:5,dataset:{sessionViewKey:viewKey}};return{scrollTop:29,scrollLeft:11,directory,records,querySelector:selector=>selector==='.session-directories'?directory:selector==='.session-records'?records:null};}
test('session list and empty state always expose the same independent keyboard-scrollable region',async()=>{
 const {view}=fixture();await view.refresh();let html=view.render();assert.ok(html.includes('class="session-records"'));assert.ok(html.includes('tabindex="0"'));assert.ok(html.includes('data-session-view-key='));await view.handle(directory('a'));html=view.render();assert.ok(html.includes('class="session-records"'));assert.ok(html.indexOf('class="session-pagination"')>html.indexOf('</table></div>'));
});
test('same directory selection/copy/refresh preserves both scroll positions while page cannot drift',async()=>{
 const {view}=fixture();await view.refresh();await view.handle(directory('a'));view.render();
 view.captureViewport(root(key('a'),{left:950,right:630}));view.filter({dataset:{sessionSelect:'claude/2'},checked:true});await view.handle(action('copy-id','claude/2'));await view.refresh();view.render();
 const next=root(key('a'));view.restoreViewport(next);assert.equal(next.directory.scrollTop,950);assert.equal(next.records.scrollTop,630);assert.equal(next.records.scrollLeft,5);assert.equal(next.scrollTop,0);
});
test('capture after changing directory never assigns old record offset to the new project',async()=>{
 const {view}=fixture();await view.refresh();await view.handle(directory('a'));view.render();const old=root(key('a'),{left:1100,right:1900});
 await view.handle(directory('b'));view.captureViewport(old);view.render();const next=root(key('b'));view.restoreViewport(next);assert.equal(next.directory.scrollTop,1100);assert.equal(next.records.scrollTop,0);assert.equal(next.records.scrollLeft,0);
});
test('client/search/page transitions reset only records; same-context rerenders keep both panes',async()=>{
 const {view}=fixture();await view.refresh();await view.handle(directory('a'));view.render();
 view.filter({id:'session-client-filter',value:'claude',dataset:{}});view.captureViewport(root(key('a'),{left:730,right:900}));view.render();const filtered=root(key('a','claude'));view.restoreViewport(filtered);assert.equal(filtered.directory.scrollTop,730);assert.equal(filtered.records.scrollTop,0);
 await view.handle(action('next'));view.captureViewport(root(key('a','claude'),{left:730,right:900}));view.render();const paged=root(key('a','claude','',1));view.restoreViewport(paged);assert.equal(paged.directory.scrollTop,730);assert.equal(paged.records.scrollTop,0);
 view.filter({id:'session-search',value:'Session 7',dataset:{}});view.captureViewport(root(key('a','claude','',1),{left:730,right:900}));view.render();const searched=root(key('a','claude','Session 7'));view.restoreViewport(searched);assert.equal(searched.directory.scrollTop,730);assert.equal(searched.records.scrollTop,0);
});
test('a non-session page cannot overwrite saved session viewport',async()=>{
 const {view}=fixture();await view.refresh();await view.handle(directory('a'));view.render();view.captureViewport(root(key('a'),{left:888,right:555}));view.captureViewport({querySelector:()=>null});const next=root(key('a'));view.restoreViewport(next);assert.equal(next.directory.scrollTop,888);assert.equal(next.records.scrollTop,555);
});

test('runtime notices join the height-bounded header rather than consuming additional pane height',async()=>{
 const {view}=fixture();await view.refresh();const html=view.render('<div class="notice">Fixture status</div>');assert.ok(html.startsWith('<div class="session-page-header"><div class="notice">Fixture status</div>'));assert.ok(html.indexOf('Fixture status')<html.indexOf('class="session-layout"'));
});

test('session page removes requested explanatory copy without removing runtime error notices',async()=>{
 const {view}=fixture();await view.refresh();const html=view.render('<div class="notice">Actual storage conflict</div>');assert.ok(!html.includes('读取客户端本地会话'));assert.ok(!html.includes('浏览只读本地元数据'));assert.ok(!html.includes('class="tip-strip"'));assert.ok(html.includes('Actual storage conflict'));
});


test('a late deleting response cannot overwrite a newer idle session snapshot',async()=>{
 let finishOld;let count=0;const idle={sessions:[{key:'claude/1',id:'1',title:'fixture',client:'claude',directory:'D:/Fixture',directoryKey:'a',updatedAt:'2026-11-02',resumable:true}],groups:[{key:'a',directory:'D:/Fixture',count:1}],warnings:[],loading:false,deleting:false,scannedAt:'2026-11-02'};
 const view=createSessionsView({api:async()=>++count===2?new Promise(r=>finishOld=r):structuredClone(idle),esc,icon:()=>'',toast:()=>{}});await view.refresh();await view.handle(directory('a'));const old=view.refresh();await view.refresh();finishOld({...idle,deleting:true});await old;
 const html=view.render();assert.ok(!html.match(/data-session-action="delete-one"[^>]*disabled/),'stale deleting snapshot disabled row delete');assert.ok(!html.includes('处理中…'));
});

test('cancelled deletion reloads the final idle state rather than leaving buttons disabled',async()=>{
 let deleting=false,finish;const data={sessions:[{key:'claude/1',id:'1',title:'fixture',client:'claude',directory:'D:/Fixture',directoryKey:'a',updatedAt:'2026-11-02',resumable:true}],groups:[{key:'a',directory:'D:/Fixture',count:1}],warnings:[],scannedAt:'2026-11-02'};
 const view=createSessionsView({api:async method=>{if(method==='deleteSessions'){deleting=true;return new Promise(r=>finish=()=>{deleting=false;r({cancelled:true});});}return{...structuredClone(data),deleting,loading:false};},esc,icon:()=>'',toast:()=>{}});
 await view.refresh();await view.handle(directory('a'));const pending=view.handle(action('delete-one','claude/1'));await view.refresh();assert.ok(view.render().match(/data-session-action="delete-one"[^>]*disabled/));finish();await pending;assert.ok(!view.render().match(/data-session-action="delete-one"[^>]*disabled/),'cancelled request left cached deleting flag set');
});

test('failed deletion resets the local and backend busy flags before the next attempt',async()=>{
 let deleting=false,rejectDelete;const data={sessions:[{key:'claude/1',id:'1',title:'fixture',client:'claude',directory:'D:/Fixture',directoryKey:'a',updatedAt:'2026-11-02',resumable:true}],groups:[{key:'a',directory:'D:/Fixture',count:1}],warnings:[],scannedAt:'2026-11-02'};
 const view=createSessionsView({api:async method=>{if(method==='deleteSessions'){deleting=true;return new Promise((_,reject)=>rejectDelete=()=>{deleting=false;reject(new Error('Target changed'));});}return{...structuredClone(data),deleting,loading:false};},esc,icon:()=>'',toast:()=>{}});
 await view.refresh();await view.handle(directory('a'));const pending=view.handle(action('delete-one','claude/1'));await view.refresh();rejectDelete();await assert.rejects(pending,/Target changed/);assert.ok(!view.render().match(/data-session-action="delete-one"[^>]*disabled/),'failed request left deletion controls busy');
});


test('live scan and backend deletion still disable controls even when no local request is pending',async()=>{
 const {view,data}=fixture();await view.refresh();await view.handle(directory('a'));
 for(const state of ['loading','deleting']){data[state]=true;await view.refresh();assert.ok(view.render().match(/data-session-action="delete-one"[^>]*disabled/));data[state]=false;await view.refresh();assert.ok(!view.render().match(/data-session-action="delete-one"[^>]*disabled/));}
 view.filter({dataset:{sessionSelect:'claude/1'},checked:true});assert.ok(!view.render().match(/data-session-action="delete-selected"[^>]*disabled/));
});

test('session page size changes reset to page one, show page counts and select only visible records',async()=>{
 const {view,calls}=fixture();await view.refresh();await view.handle(directory('a'));
 for(const [size,count]of [[10,8],[20,4],[50,2],[100,1]]){view.filter({id:'session-page-size',value:String(size)});assert.equal((view.render().match(/data-session-select=/g)||[]).length,Math.min(size,75));assert.match(view.render(),new RegExp('共 '+count+' 页'));assert.ok(!view.render().includes('</strong></div><code>'));}
 view.filter({id:'session-page-size',value:'10'});await view.handle(action('next'));view.filter({id:'session-select-page',checked:true});assert.match(view.render(),/已选 10 个/);view.filter({id:'session-page-size',value:'20'});assert.match(view.render(),/1 \/ 4/);await view.handle(action('delete-selected'));assert.deepEqual(calls.find(call=>call.method==='deleteSessions').payload.keys,Array.from({length:10},(_,i)=>'claude/'+(i+10)));
});
