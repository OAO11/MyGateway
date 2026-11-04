import {test} from 'node:test';import assert from 'node:assert/strict';import {clientUpdateView} from '../src/renderer/client-update-view.js';
const esc=s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
test('update UI distinguishes checking, current, available, failure and manual retry without implying forced updates',()=>{
 const state={clientsDetected:{codex:{installed:true,version:'0.164.0'}},clientUpdates:{codex:{status:'checking'}}};let html=clientUpdateView('codex',state,esc);assert.ok(html.includes('检查中'));assert.ok(!html.includes('data-action="update-client"'));
 state.clientUpdates.codex={status:'available',latestVersion:'0.166.0',canUpdate:true};html=clientUpdateView('codex',state,esc);assert.ok(html.includes('0.166.0'));assert.ok(html.includes('data-action="update-client"'));
 state.clientUpdates.codex={status:'check-error',error:'<offline>'};html=clientUpdateView('codex',state,esc);assert.ok(html.includes('&lt;offline>'));assert.ok(html.includes('失败'));assert.ok(!html.includes('最新稳定版'));
 state.clientUpdates.codex={status:'error',latestVersion:'0.166.0',canUpdate:true,error:'busy'};assert.ok(clientUpdateView('codex',state,esc).includes('重试更新'));
 state.clientUpdates.codex={status:'updated',currentVersion:'0.166.0'};assert.ok(clientUpdateView('codex',state,esc).includes('重启 CLI'));
});

test('bulk update toolbar counts supported upgrades and explains unsupported channels',async()=>{
 const {clientUpdateAllView}=await import('../src/renderer/client-update-view.js');const state={clientsDetected:{codex:{installed:true},claude:{installed:true},opencode:{installed:true}},clientUpdates:{codex:{status:'available',latestVersion:'1.1.0',canUpdate:true},claude:{status:'error',latestVersion:'1.1.0',canUpdate:true},opencode:{status:'available',latestVersion:'1.1.0',canUpdate:false}}};
 let html=clientUpdateAllView(state,esc);assert.ok(html.includes('全部升级（2）'));assert.ok(html.includes('另有 1 个'));assert.ok(html.includes('启动时及每4小时自动检查'));state.clientUpdates.codex.status='current';state.clientUpdates.claude.status='check-error';html=clientUpdateAllView(state,esc);assert.match(html,/data-action="update-all-clients" disabled/);
});
test('active batch disables individual and bulk updates as well as version checks between items',async()=>{
 const {clientUpdateAllView}=await import('../src/renderer/client-update-view.js');const state={clientsDetected:{codex:{installed:true}},clientUpdates:{codex:{status:'available',latestVersion:'1.1.0',canUpdate:true}},clientUpdateBatch:{running:true,total:3,completed:1,currentClient:'claude'}};
 const html=clientUpdateAllView(state,esc);assert.ok(html.includes('2/3'));assert.ok(html.includes('Claude Code'));assert.match(html,/data-action="update-all-clients" disabled/);const card=clientUpdateView('codex',state,esc);assert.match(card,/data-action="update-client" data-client="codex" disabled/);assert.match(card,/data-action="check-updates" disabled/);
});
test('bulk result keeps partial failure visible and escapes a preflight error',async()=>{
 const {clientUpdateAllView}=await import('../src/renderer/client-update-view.js');const state={clientUpdateBatch:{running:false,results:[{updated:true},{updated:false}]}};let html=clientUpdateAllView(state,esc);assert.ok(html.includes('成功 1 个，失败 1 个'));assert.ok(html.includes('手动重试'));state.clientUpdateBatch.error='<changed>';html=clientUpdateAllView(state,esc);assert.ok(html.includes('&lt;changed>'));assert.ok(!html.includes('<changed>'));
});

test('failure cards show a specific escaped cause and details action, including an unlaunchable detected client',()=>{
 const reason='Windows 版本不兼容\n错误输出：<unsafe> \"detail\"',state={clientsDetected:{claude:{installed:true,error:reason}},clientUpdates:{claude:{status:'check-error',error:reason}}};let html=clientUpdateView('claude',state,esc);assert.ok(html.includes('客户端无法运行'));assert.ok(html.includes('Windows 版本不兼容'));assert.ok(html.includes('data-action="client-error-details" data-client="claude"'));assert.ok(!html.includes('<unsafe>'));
 delete state.clientsDetected.claude.error;state.clientUpdates.claude={status:'error',latestVersion:'2.1.316',canUpdate:true,error:reason};html=clientUpdateView('claude',state,esc);assert.ok(html.includes('更新失败，可手动重试'));assert.ok(html.includes('重试更新'));assert.ok(html.includes('title="Windows 版本不兼容'));assert.ok(!html.includes('发现新版本'));
});
