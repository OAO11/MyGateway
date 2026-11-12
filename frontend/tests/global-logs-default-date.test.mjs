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
