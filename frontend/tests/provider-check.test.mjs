import assert from 'node:assert/strict';
import test from 'node:test';
import {createProvidersView} from '../src/features/providers/providers-view.ts';

const esc=value=>String(value??'');
const html=state=>createProvidersView({getState:()=>state,esc,icon:()=>'',heading:()=>'',empty:()=>''}).render();
const provider={id:'p1',name:'Relay',baseUrl:'https://relay.example/v1',enabled:true,protocols:['messages'],models:[{id:'m',listed:true}]};

test('any HTTP status counts as reachable and the page no longer claims to use the model catalogue',()=>{
 for(const httpStatus of [200,401,403,404,503]){
  const output=html({providers:[provider],providerChecks:{p1:{id:'p1',status:'success',httpStatus,latencyMs:21}}});
  assert.match(output,/连通成功/);
  assert.match(output,new RegExp('HTTP '+httpStatus));
  assert.doesNotMatch(output,/只探测上游地址是否可达/);
  assert.doesNotMatch(output,/测试失败|通过模型目录检查连通性/);
 }
});

test('unreachable checks show the probe failure reason without a status chip',()=>{
 const output=html({providers:[provider],providerChecks:{p1:{id:'p1',status:'error',httpStatus:null,latencyMs:8000,error:'连接超时（8 秒），请检查地址、代理与网络'}}});
 assert.match(output,/无法连通/);
 assert.match(output,/连接超时/);
 assert.doesNotMatch(output,/HTTP /);
});
