import assert from 'node:assert/strict';
import test from 'node:test';
import {createOverviewView} from '../src/features/workbench/overview-view.ts';
import {createClientApplicationsView} from '../src/features/clients/client-applications-view.ts';
import {CLIENT_IDS} from '../src/core/client-registry.ts';

const esc=value=>String(value??'');
function snapshot(installed=[]){
 return {providers:[],clients:Object.fromEntries(CLIENT_IDS.map(id=>[id,{mode:'direct',providerIds:[],modelIds:[]}])),clientsDetected:Object.fromEntries(installed.map(id=>[id,{installed:true,version:'1.0.0'}])),syncStatus:{},backups:[],runtime:{requestCount:0},clientOperations:{},clientUpdates:{},clientUpdateBatch:{}};
}
const overview=state=>createOverviewView({getState:()=>state,esc,icon:()=>'',clientLogo:()=>'',syncBadge:()=>'',providerTable:()=>'<table data-provider-table></table>'}).render();
const applications=state=>createClientApplicationsView({getState:()=>state,esc,icon:()=>'',routing:{render:()=>''},syncBadge:()=>''}).render();
const ids=(html,attribute)=>[...html.matchAll(new RegExp(attribute+'="([^" ]+)"','g'))].map(match=>match[1]);

test('workbench ends with clients and omits the bottom supplier list',()=>{
 for(const withProvider of [false,true]){
  const state=snapshot(['claude','codex']);
  if(withProvider)state.providers=[{id:'one',enabled:true,models:[],protocols:['responses']}];
  const html=overview(state);
  assert.match(html,/<h2 id="overview-tools-title">客户端<\/h2>/);
  assert.doesNotMatch(html,/你的编程工具|overview-providers|overview-provider-list|data-provider-table|从你的第一个供应商开始/);
  assert.match(html,/data-action="add"/);
  assert.match(html,/aria-label="供应商 /);
  assert.match(html,/data-client-card="claude"/);
 }
});

test('workbench clients follow the same installed-first order as the clients menu',()=>{
 for(const installed of [[],['claude','codex','opencode'],['codex'],['pi','gemini','codex'],['opencode','pi']]){
  const state=snapshot(installed);
  const cards=ids(overview(state),'data-client-card');
  const menu=ids(applications(state),'data-client-app');
  assert.deepEqual(cards,menu.filter(id=>cards.includes(id)),JSON.stringify(installed));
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
