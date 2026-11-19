import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {createOverviewView} from '../src/features/workbench/overview-view.ts';
import {renderClientModelList} from '../src/features/workbench/client-model-list.ts';
import {createClientApplicationsView} from '../src/features/clients/client-applications-view.ts';
import {APP_IDS,CLIENT_IDS} from '../src/core/client-registry.ts';

const esc=value=>String(value??'');
function snapshot(installed=[]){
 return {providers:[],clients:Object.fromEntries(CLIENT_IDS.map(id=>[id,{mode:'direct',providerIds:[],modelIds:[]}])),clientsDetected:Object.fromEntries(installed.map(id=>[id,{installed:true,version:'1.0.0'}])),syncStatus:{},backups:[],runtime:{requestCount:0},clientOperations:{},clientUpdates:{},clientUpdateBatch:{}};
}
const overview=state=>createOverviewView({getState:()=>state,esc,icon:()=>'',clientLogo:()=>'',syncBadge:()=>'',providerTable:()=>'<table data-provider-table></table>'}).render();
const applications=state=>createClientApplicationsView({getState:()=>state,esc,icon:()=>'',routing:{render:()=>''},syncBadge:()=>''}).render();
const ids=(html,attribute)=>[...html.matchAll(new RegExp(attribute+'="([^" ]+)"','g'))].map(match=>match[1]);

test('workbench removes the promotional heading and keeps navigation through the overview stats',()=>{
 for(const withProvider of [false,true]){
  const state=snapshot(['claude','codex']);
  if(withProvider)state.providers=[{id:'one',enabled:true,models:[],protocols:['responses']}];
  const html=overview(state);
  assert.match(html,/<h2 id="overview-tools-title">客户端<\/h2>/);
  assert.doesNotMatch(html,/你的编程工具|overview-providers|overview-provider-list|data-provider-table|从你的第一个供应商开始/);
  assert.doesNotMatch(html,/让每个模型，各就其位|添加供应商|data-action="add"|overview-heading/);
  assert.match(html,/aria-label="供应商 /);
  assert.match(html,/data-client-card="claude"/);
 }
});

test('workbench client cards list configured models grouped by provider',()=>{
 const state=snapshot(['codex']);
 state.providers=[
  {id:'one',name:'供应商A',enabled:true,protocols:['responses'],models:[{id:'a1',displayName:'模型1',listed:true},{id:'a2',displayName:'模型2',listed:true}]},
  {id:'two',name:'供应商B',enabled:true,protocols:['responses'],models:[{id:'b1',displayName:'模型3',listed:true}]}
 ];
 state.clients.codex={mode:'aggregate',providerIds:['one','two'],modelIds:['one/a1','one/a2','two/b1']};
 const html=overview(state);
 assert.match(html,/aria-label="供应商A的已配置模型"><li[^>]*>模型1<\/li><li[^>]*>模型2<\/li><\/ul>/);
 assert.match(html,/aria-label="供应商B的已配置模型"><li[^>]*>模型3<\/li><\/ul>/);
 assert.doesNotMatch(html,/3 个模型/);
});

test('all workbench client cards share the same provider and model list component and styling',async()=>{
 const state=snapshot(CLIENT_IDS);
 state.providers=[{id:'one',name:'供应商A',enabled:true,protocols:['responses','messages','chat'],models:[{id:'model-a',displayName:'模型A',listed:true}]}];
 for(const client of CLIENT_IDS)state.clients[client]={mode:'aggregate',providerIds:['one'],modelIds:['one/model-a']};
 const html=overview(state);
 assert.equal((html.match(/class="client-provider-models"/g)||[]).length,CLIENT_IDS.length);
 for(const client of CLIENT_IDS)assert.match(html,new RegExp(`data-client-card="${client}"`));
 const htmlEsc=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
 assert.equal(renderClientModelList([{provider:{name:'<供应商>'},models:new Set(['模型&'])}],htmlEsc),'<div class="client-provider-models"><span class="client-provider-name">&lt;供应商&gt;</span><ul class="client-provider-model-names" aria-label="&lt;供应商&gt;的已配置模型"><li class="client-model-chip">模型&amp;</li></ul></div>');
 const css=await readFile(new URL('../src/renderer/dashboard.css',import.meta.url),'utf8');
 assert.doesNotMatch(css,/\.client-logo\.opencode(?:\s|\{|\.)/);
 assert.doesNotMatch(css,/\.client-card\[data-client-card=['"]claude['"]\] \.client-(?:provider-models|model-chip)/);
});

test('workbench uses compact client update states and omits successful batch summaries',()=>{
 const state=snapshot(['codex']);
 state.clientUpdates.codex={status:'updated',currentVersion:'1.1.0',latestVersion:'1.1.0'};
 state.clientUpdateBatch={results:[{client:'codex',updated:true}]};
 const html=overview(state);
 assert.match(html,/client-update-compact/);
 assert.match(html,/当前已是最新稳定版/);
 assert.doesNotMatch(html,/已更新至 1\.1\.0|请重启 CLI|上次全部升级/);
});

test('workbench preserves actionable update notices and failed batch summaries',()=>{
 const state=snapshot(['codex']);
 state.clientUpdates.codex={status:'available',latestVersion:'1.2.0',canUpdate:true};
 state.clientUpdateBatch={results:[{client:'codex',updated:false}]};
 const html=overview(state);
 assert.match(html,/发现新版本 1\.2\.0/);
 assert.match(html,/data-action="update-client" data-client="codex"/);
 assert.match(html,/上次全部升级：成功 0 个，失败 1 个/);
});

test('the clients menu only lists detected applications in registry order',()=>{
 for(const installed of [[],['claude','codex','opencode'],['codex'],['pi','gemini','codex'],['opencode','pi']]){
  const state=snapshot(installed);
  const menu=ids(applications(state),'data-client-app');
  assert.deepEqual(menu,APP_IDS.filter(id=>installed.includes(id)),JSON.stringify(installed));
 }
});

test('a configured optional client remains visible after it is no longer installed',()=>{
 const state=snapshot(['codex']);state.syncStatus.pi={dirty:false};
 const cards=ids(overview(state),'data-client-card');
 assert.deepEqual(cards,['codex','claude','opencode','pi']);
 assert.equal(cards.includes('gemini'),false);
});

test('workbench total opens all retained logs instead of a previous filter',()=>{
 const state=snapshot(['codex']);state.runtime.requestCount=123;
 const html=overview(state);assert.match(html,/累计请求 123/);assert.match(html,/data-page="global-logs" data-log-scope="all"/);assert.doesNotMatch(html,/本次请求/);
});
