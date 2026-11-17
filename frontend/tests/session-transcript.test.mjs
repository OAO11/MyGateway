import assert from 'node:assert/strict';
import test from 'node:test';
import {createSessionTranscriptView,transcriptItems,transcriptText} from '../src/features/sessions/session-transcript-view.ts';
import {createSessionsView} from '../src/features/sessions/sessions-view.ts';
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const session={key:'codex:one',client:'codex',id:'one',title:'测试会话',directory:'D:\\Projects',directoryKey:'d:\\projects',updatedAt:'2026-11-10T03:00:00Z',resumable:true};
const result=(entries=[],extra={})=>({session,entries,hasMore:false,nextCursor:'',warnings:[],...extra});
const action=(name,value)=>({closest:selector=>selector==='[data-transcript-action]'?{dataset:{transcriptAction:name,value},disabled:false}:null});
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};

test('tool calls pair with later results across pages without duplicating output',()=>{
 const entries=[{id:'1',kind:'tool',name:'exec',callId:'c1',input:'{}'},{id:'2',kind:'message',role:'assistant',text:'checking'},{id:'3',kind:'result',callId:'c1',output:'failed',status:'error'}];
 const items=transcriptItems(entries);assert.equal(items.length,2);assert.equal(items[0].output,'failed');assert.equal(items[0].status,'error');assert.equal(entries[0].output,undefined);
 assert.equal(transcriptItems([{id:'4',kind:'result',callId:'missing',output:'older call'}]).length,1);
});

test('transcript markup never executes recorded HTML or loads attachments',()=>{
 const html=transcriptText('<img src=x onerror=alert(1)>\n```html\n<script>bad()</script>\n```',esc);
 assert.doesNotMatch(html,/<img|<script|onerror="/);assert.match(html,/&lt;img/);assert.match(html,/<pre><code>/);
});

test('opening shows loading immediately, supports filtering and retrying subsequent pages',async()=>{
 const pending=deferred();let calls=0,lastPayload,changed=0;
 const view=createSessionTranscriptView({esc,icon:()=>'',toast:()=>{},onChange:()=>changed++,api:async(method,payload)=>{
  lastPayload=payload;calls++;if(calls===1)return pending.promise;if(calls===2)throw Error('读取暂时失败');return result([{id:'2',kind:'result',callId:'c1',output:'Process exited with code 1',status:'error'}]);
 }});
 const opening=view.open(session);assert.match(view.render(),/正在读取对话记录/);assert.ok(changed>0);
 pending.resolve(result([{id:'1',kind:'tool',name:'exec',callId:'c1',input:'{"cmd":"test"}'},{id:'m',kind:'message',role:'user',text:'hello'}],{hasMore:true,nextCursor:'123'}));await opening;
 assert.match(view.render(),/加载后续记录/);
 await view.handle(action('more'));assert.equal(lastPayload.cursor,'123');assert.match(view.render(),/读取暂时失败/);
 await view.handle(action('retry'));assert.equal(lastPayload.cursor,'123');assert.match(view.render(),/1 次失败/);assert.equal((view.render().match(/data-transcript-entry=/g)||[]).length,1);
 await view.handle(action('filter','dialogue'));assert.doesNotMatch(view.render(),/data-transcript-entry=/);assert.match(view.render(),/hello/);
 await view.handle(action('filter','tools'));assert.doesNotMatch(view.render(),/transcript-bubble/);await view.handle(action('expand'));assert.match(view.render(),/Process exited with code 1/);
 view.input({id:'transcript-search',value:'no match'});assert.match(view.render(),/没有匹配的内容/);
 await view.handle(action('back'));assert.equal(view.active(),false);
});

test('late responses cannot reopen a closed conversation or replace a new selection',async()=>{
 const first=deferred(),second=deferred();let count=0;
 const view=createSessionTranscriptView({esc,icon:()=>'',toast:()=>{},api:()=>++count===1?first.promise:second.promise});
 const a=view.open(session);view.close();const b=view.open({...session,key:'codex:two',title:'另一个会话'});
 second.resolve({...result([{id:'new',kind:'message',role:'user',text:'new content'}]),session:{...session,key:'codex:two',title:'另一个会话'}});await b;
 first.resolve(result([{id:'old',kind:'message',role:'user',text:'stale content'}]));await a;
 assert.match(view.render(),/另一个会话/);assert.doesNotMatch(view.render(),/stale content/);
});

test('the session title and action button both open details and preserve list selection',async()=>{
 const view=createSessionsView({esc,icon:()=>'',toast:()=>{},api:async method=>method==='sessions'?{sessions:[session],groups:[{key:session.directoryKey,directory:session.directory,count:1}],warnings:[]}:result([{id:'1',kind:'message',role:'user',text:'hello'}])});
 await view.refresh();await view.handle({closest:selector=>selector==='[data-session-directory]'?{dataset:{sessionDirectory:session.directoryKey}}:null});
 const html=view.render();assert.equal((html.match(/data-session-action="view"/g)||[]).length,2);
 await view.handle({closest:selector=>selector==='[data-session-action]'?{dataset:{sessionAction:'view',sessionKey:session.key}}:null});assert.match(view.render(),/对话时间线/);
 await view.handle(action('back'));assert.match(view.render(),/当前目录/);assert.match(view.render(),/测试会话/);
});


test('collapsed tool bodies are generated only when opened and stay safe after filtering',async()=>{
 const view=createSessionTranscriptView({esc,icon:()=>'',toast:()=>{},api:async()=>result([{id:'long',kind:'tool',name:'exec',input:'{"cmd":"test"}',output:'<script>unsafe()</script>'+('large output '.repeat(4000))}])});
 await view.open(session);assert.ok(view.render().length<10000);assert.doesNotMatch(view.render(),/large output|unsafe/);
 let body=null;const target={dataset:{transcriptEntry:'long'},open:true,matches:()=>true,querySelector:()=>body,insertAdjacentHTML:(_position,html)=>{body={html,remove:()=>{body=null;}};}};
 view.toggle(target);assert.match(body.html,/&lt;script&gt;/);assert.doesNotMatch(body.html,/<script>/);assert.match(body.html,/large output/);
 const same=body;view.toggle(target);assert.equal(body,same);
 assert.match(view.render(),/large output/);target.open=false;view.toggle(target);assert.equal(body,null);assert.doesNotMatch(view.render(),/large output/);
 view.input({id:'transcript-search',value:'large output'});assert.match(view.render(),/data-transcript-entry="long"/);assert.doesNotMatch(view.render(),/没有匹配的内容/);
});


test('chat bubbles include avatars, timestamps and copy the exact original message safely',async()=>{
 const copied=[],notices=[];
 const raw='<img src=x onerror=alert(1)>\n```js\nconst x = 1;\n```';
 const view=createSessionTranscriptView({esc,icon:()=>'',toast:(...args)=>notices.push(args),copyText:async text=>copied.push(text),api:async()=>result([{id:'u',kind:'message',role:'user',text:'Question',time:'2026-11-11T02:30:00Z'},{id:'a',kind:'message',role:'assistant',text:raw,time:'2026-11-11T02:31:00Z'}])});
 await view.open(session);const html=view.render();
 assert.match(html,/transcript-message is-user/);assert.match(html,/transcript-message is-assistant/);
 assert.equal((html.match(/class="transcript-avatar"/g)||[]).length,2);
 assert.equal((html.match(/aria-label="复制消息"/g)||[]).length,2);
 assert.match(html,/2026-11-11 \d{2}:\d{2}:00/);assert.match(html,/&lt;img/);assert.doesNotMatch(html,/<img src=x/);
 await view.handle({closest:()=>({dataset:{transcriptAction:'copy-message',messageId:'a'}})});
 assert.deepEqual(copied,[raw]);assert.deepEqual(notices,[['消息已复制']]);
});

test('clipboard failures stay visible without changing the conversation',async()=>{
 const notices=[];const view=createSessionTranscriptView({esc,icon:()=>'',toast:(...args)=>notices.push(args),copyText:async()=>{throw Error('denied');},api:async()=>result([{id:'a',kind:'message',role:'assistant',text:'Keep me'}])});
 await view.open(session);await view.handle({closest:()=>({dataset:{transcriptAction:'copy-message',messageId:'a'}})});
 assert.match(view.render(),/Keep me/);assert.equal(notices[0][1],true);
});
