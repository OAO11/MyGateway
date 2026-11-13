import assert from 'node:assert/strict';
import test from 'node:test';
import {createGlobalLogsView} from '../src/features/logs/global-logs-view.ts';

test('global logs query defaults to today with local date boundaries',async()=>{
 const requests=[];
 const view=createGlobalLogsView({
  api:async(method,payload)=>{requests.push({method,payload});return{rows:[],page:1,pageCount:1};},
  esc:String,icon:()=>'',toast:()=>{},getState:()=>({})
 });

 await view.refresh();

 const today=new Date();
 const localToday=`${today.getFullYear()}-${String(today.getMonth()+1).padStart(2,'0')}-${String(today.getDate()).padStart(2,'0')}`;
 assert.equal(requests[0].method,'usageQuery');
 assert.equal(requests[0].payload.range,'today');
 assert.equal(requests[0].payload.from,localToday);
 assert.equal(requests[0].payload.to,localToday);
});

test('advanced filters toggle in place and stay open across view renders',async()=>{
 const view=createGlobalLogsView({api:async()=>({rows:[],page:1,pageCount:1}),esc:String,icon:()=>'',toast:()=>{},getState:()=>({})});
 const panel={hidden:true};
 const attributes=new Map();
 const button={
  dataset:{globalAction:'advanced'},disabled:false,innerHTML:'',
  closest:selector=>selector==='#global-log-filter-form'?{querySelector:()=>panel}:null,
  setAttribute:(name,value)=>attributes.set(name,value),
 };
 const target={closest:()=>button};

 assert.equal(await view.handle(target),false);
 assert.equal(panel.hidden,false);
 assert.equal(attributes.get('aria-expanded'),'true');
 assert.doesNotMatch(view.render(),/global-log-filter-advanced\" hidden/);

 assert.equal(await view.handle(target),false);
 assert.equal(panel.hidden,true);
 assert.equal(attributes.get('aria-expanded'),'false');
 assert.match(view.render(),/global-log-filter-advanced\" hidden/);
});

test('a repeated click from a double-click does not immediately collapse advanced filters',async()=>{
 const view=createGlobalLogsView({api:async()=>({rows:[],page:1,pageCount:1}),esc:String,icon:()=>'',toast:()=>{},getState:()=>({})});
 const panel={hidden:true};
 const attributes=new Map();
 const button={
  dataset:{globalAction:'advanced'},disabled:false,innerHTML:'',
  closest:selector=>selector==='#global-log-filter-form'?{querySelector:()=>panel}:null,
  setAttribute:(name,value)=>attributes.set(name,value),
 };
 const target={closest:()=>button};

 assert.equal(await view.handle(target,{detail:1}),false);
 assert.equal(panel.hidden,false);
 assert.equal(await view.handle(target,{detail:2}),false);
 assert.equal(panel.hidden,false);
 assert.equal(attributes.get('aria-expanded'),'true');
});

test('a deliberate later click still collapses advanced filters even when the browser counts it as a multi-click',async()=>{
 const view=createGlobalLogsView({api:async()=>({rows:[],page:1,pageCount:1}),esc:String,icon:()=>'',toast:()=>{},getState:()=>({})});
 const panel={hidden:true};
 const button={dataset:{globalAction:'advanced'},disabled:false,innerHTML:'',closest:selector=>selector==='#global-log-filter-form'?{querySelector:()=>panel}:null,setAttribute(){}};
 const target={closest:()=>button},realNow=Date.now;
 let now=1000;Date.now=()=>now;
 try{
  await view.handle(target,{detail:1});assert.equal(panel.hidden,false);
  now+=400;await view.handle(target,{detail:2});assert.equal(panel.hidden,true);
  now+=400;await view.handle(target,{detail:3});assert.equal(panel.hidden,false);
 }finally{Date.now=realNow;}
});
