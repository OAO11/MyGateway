import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import {UsageDatabase} from '../src/core/usage-db.js';
import {UsageService} from '../src/core/usage-service.js';
const base=path.resolve('.test-artifacts/log-deletion');fs.mkdirSync(base,{recursive:true});
const row=(id,extra={})=>({id,startedAt:Date.now(),client:'codex',providerId:'p1',provider:'测试供应商',model:'test-model',status:200,outcome:'success',durationMs:20,inputTokens:10,outputTokens:5,totalTokens:15,...extra});
function fixture(t){const dir=fs.mkdtempSync(path.join(base,'case-'));t.after(()=>{assert.equal(path.dirname(fs.realpathSync(dir)),fs.realpathSync(base));fs.rmSync(dir,{recursive:true,force:true});});return dir;}
test('single and batch log deletion persist and update summaries, groups and snapshots',t=>{
 const dir=fixture(t);let db=new UsageDatabase(dir);
 try{for(const id of ['a','b','c'])db.record(row(id));const snapshot=db.query({range:'all'}).snapshot;
  assert.deepEqual(db.deleteRecords(['a']),{deleted:1});assert.equal(db.query({range:'all'}).summary.totalTokens,30);
  db.record(row('new',{providerId:'p2',provider:'保留供应商'}));assert.deepEqual(db.deleteRecords(['b','c']),{deleted:2});
  assert.equal(db.query({range:'all',snapshot}).totalRows,0);assert.equal(db.query({range:'all',tab:'providers'}).totalRows,1);
  db.close();db=new UsageDatabase(dir);const result=db.query({range:'all'});assert.deepEqual(result.rows.map(r=>r.id),['new']);assert.equal(result.summary.requests,1);assert.equal(result.summary.totalTokens,15);
 }finally{db.close();}
});
test('stale or invalid deletion selections fail atomically and cannot broaden the target',t=>{
 const db=new UsageDatabase(fixture(t));try{db.record(row('keep'));db.record(row('other'));
  for(const ids of [[],null,'keep',['keep',null],['keep','missing'],['keep',"' OR 1=1 --"],Array.from({length:1001},(_,i)=>String(i))]){assert.throws(()=>db.deleteRecords(ids));assert.equal(db.query({range:'all'}).totalRows,2);}
  assert.throws(()=>db.deleteRecords(['other','other']));assert.deepEqual(db.deleteRecords(['other']),{deleted:1});assert.equal(db.query({range:'all'}).rows[0].id,'keep');
 }finally{db.close();}
});
test('worker serializes record and delete operations and reports durable results',async t=>{
 const service=new UsageService(fixture(t));try{await service.record(row('one'));await service.record(row('two'));assert.deepEqual(await service.deleteRecords(['one']),{deleted:1});assert.deepEqual((await service.query({range:'all'})).rows.map(r=>r.id),['two']);await assert.rejects(service.deleteRecords(['two','missing']));assert.equal((await service.query({range:'all'})).totalRows,1);}finally{await service.close();}
});
