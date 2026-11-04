import fs from'node:fs';import path from'node:path';import{createRequire}from'node:module';import{DatabaseSync}from'node:sqlite';import{cleanUsageRecord,usageQuery,usageDeletionIds}from'./usage-domain.js';
const require=createRequire(import.meta.url),{safePath,ensureDirectory}=require('../desktop/storage.cjs');
const columns=['id','startedAt','client','providerId','provider','model','endpoint','status','outcome','durationMs','firstTokenMs','streaming','inputTokens','newInputTokens','outputTokens','cacheReadTokens','cacheWriteTokens','reasoningTokens','totalTokens','usageState','usageNote','reasoningEffort','upstreamStatus','errorMessage'];
const agg=`COUNT(*) AS requests,SUM(CASE WHEN outcome='success' THEN 1 ELSE 0 END) AS succeeded,SUM(CASE WHEN outcome='success' THEN 0 ELSE 1 END) AS failed,COUNT(totalTokens) AS knownUsage,SUM(CASE WHEN usageState='partial' THEN 1 ELSE 0 END) AS partialUsage,SUM(CASE WHEN usageState='missing' THEN 1 ELSE 0 END) AS unknownUsage,SUM(totalTokens) AS totalTokens,SUM(inputTokens) AS inputTokens,SUM(newInputTokens) AS newInputTokens,SUM(outputTokens) AS outputTokens,SUM(cacheReadTokens) AS cacheReadTokens,SUM(cacheWriteTokens) AS cacheWriteTokens,COUNT(inputTokens) AS knownInput,COUNT(outputTokens) AS knownOutput,SUM(CASE WHEN cacheReadTokens IS NOT NULL AND inputTokens IS NOT NULL THEN cacheReadTokens END) AS comparableCache,SUM(CASE WHEN cacheReadTokens IS NOT NULL AND inputTokens IS NOT NULL THEN inputTokens END) AS comparableInput,COUNT(CASE WHEN cacheReadTokens IS NOT NULL AND inputTokens IS NOT NULL THEN 1 END) AS knownCache,AVG(durationMs) AS avgDurationMs,AVG(firstTokenMs) AS avgFirstTokenMs`;
const summarize=row=>({...row,cacheHitRate:row.comparableInput>0?row.comparableCache/row.comparableInput:null,successRate:row.requests?row.succeeded/row.requests:null});
function predicates(q,snapshot,{dimensions=true}={}){
 const where=['seq<=?'],args=[snapshot];
 if(q.start!==null){where.push('startedAt>=?');args.push(q.start);}
 if(q.end!==null){where.push('startedAt<?');args.push(q.end);}
 if(q.client!=='all'){where.push('client=?');args.push(q.client);}
 if(dimensions&&q.provider){where.push('providerId=?');args.push(q.provider==='unrouted'?'':q.provider);}
 if(dimensions&&q.model){where.push('model=?');args.push(q.model);}
 if(q.search){where.push("(model LIKE ? ESCAPE '!' OR provider LIKE ? ESCAPE '!' OR errorMessage LIKE ? ESCAPE '!' OR id LIKE ? ESCAPE '!')");const pattern='%'+q.search.replace(/[!%_]/g,ch=>'!'+ch)+'%';args.push(pattern,pattern,pattern,pattern);}
 if(q.status==='success')where.push("outcome='success'");else if(q.status==='errors')where.push("outcome!='success'");else if(q.status==='cancelled')where.push("outcome='cancelled'");else if(q.status!=='all'){where.push('status=?');args.push(Number(q.status));}
 return{sql:where.join(' AND '),args};
}
export class UsageDatabase{
 constructor(dataRoot){
  this.dir=path.join(path.resolve(dataRoot),'usage');ensureDirectory(this.dir);this.file=path.join(this.dir,'usage.sqlite');for(const suffix of ['','-wal','-shm','-journal'])safePath(this.file+suffix);
  this.db=new DatabaseSync(this.file);try{this.db.exec('PRAGMA busy_timeout=3000;');const version=this.db.prepare('PRAGMA user_version').get().user_version;if(![0,1,2].includes(version))throw new Error('用量数据库版本不支持，未清空原数据');
   this.db.exec(`PRAGMA journal_mode=WAL;PRAGMA synchronous=FULL;CREATE TABLE IF NOT EXISTS usage_requests(seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT NOT NULL UNIQUE,startedAt INTEGER NOT NULL,client TEXT NOT NULL,providerId TEXT NOT NULL,provider TEXT NOT NULL,model TEXT NOT NULL,endpoint TEXT NOT NULL,status INTEGER NOT NULL,outcome TEXT NOT NULL,durationMs REAL,firstTokenMs REAL,streaming INTEGER NOT NULL,inputTokens INTEGER,newInputTokens INTEGER,outputTokens INTEGER,cacheReadTokens INTEGER,cacheWriteTokens INTEGER,reasoningTokens INTEGER,totalTokens INTEGER,usageState TEXT NOT NULL,usageNote TEXT);CREATE INDEX IF NOT EXISTS usage_started ON usage_requests(startedAt DESC,seq DESC);CREATE INDEX IF NOT EXISTS usage_dimensions ON usage_requests(client,providerId,model,startedAt DESC);CREATE INDEX IF NOT EXISTS usage_status ON usage_requests(status,startedAt DESC);`);
   this.db.exec('BEGIN IMMEDIATE;');try{const existing=new Set(this.db.prepare('PRAGMA table_info(usage_requests)').all().map(c=>c.name));for(const[name,type]of[['reasoningEffort','TEXT'],['upstreamStatus','INTEGER'],['errorMessage','TEXT']])if(!existing.has(name))this.db.exec(`ALTER TABLE usage_requests ADD COLUMN ${name} ${type};`);this.db.exec('PRAGMA user_version=2;COMMIT;');}catch(e){this.db.exec('ROLLBACK;');throw e;}
   this.insert=this.db.prepare(`INSERT OR IGNORE INTO usage_requests(${columns.join(',')}) VALUES(${columns.map(()=>'?').join(',')})`);
  }catch(e){this.db.close();throw e;}
 }
 record(input){const row=cleanUsageRecord(input);this.insert.run(...columns.map(c=>row[c]??null));}
 prepareDeletion(input){
  const ids=usageDeletionIds(input),placeholders=ids.map(()=>'?').join(',');
  const count=this.db.prepare(`SELECT COUNT(*) AS n FROM usage_requests WHERE id IN (${placeholders})`).get(...ids).n;
  if(count!==ids.length)throw new Error('部分日志已不存在，请刷新后重新选择；本次未删除任何记录。');
  return{ids,count};
 }
 deleteRecords(input){
  const ids=usageDeletionIds(input),placeholders=ids.map(()=>'?').join(',');
  this.db.exec('BEGIN IMMEDIATE;');
  try{
   const count=this.db.prepare(`SELECT COUNT(*) AS n FROM usage_requests WHERE id IN (${placeholders})`).get(...ids).n;
   if(count!==ids.length)throw new Error('部分日志已不存在，请刷新后重新选择；本次未删除任何记录。');
   const result=this.db.prepare(`DELETE FROM usage_requests WHERE id IN (${placeholders})`).run(...ids);
   this.db.exec('COMMIT;');return{deleted:Number(result.changes)};
  }catch(error){this.db.exec('ROLLBACK;');throw error;}
 }
 query(input={}){
  const q=usageQuery(input),db=this.db,snapshot=q.snapshot??Number(db.prepare('SELECT COALESCE(MAX(seq),0) AS n FROM usage_requests').get().n),p=predicates(q,snapshot),where=' WHERE '+p.sql;
  const summary=summarize(db.prepare(`SELECT ${agg} FROM usage_requests${where}`).get(...p.args));
  const counts=db.prepare(`SELECT COUNT(DISTINCT providerId) AS providers,MIN(startedAt) AS first,MAX(startedAt) AS last FROM usage_requests${where}`).get(...p.args);counts.models=db.prepare(`SELECT COUNT(*) AS n FROM (SELECT providerId,model FROM usage_requests${where} GROUP BY providerId,model)`).get(...p.args).n;
  const totalRows=q.tab==='requests'?summary.requests:q.tab==='providers'?counts.providers:counts.models,pageCount=Math.max(1,Math.ceil(totalRows/q.pageSize)),page=Math.min(q.page,pageCount),offset=(page-1)*q.pageSize;
  let rows;
  if(q.tab==='requests')rows=db.prepare(`SELECT ${columns.join(',')},CASE WHEN streaming=1 AND firstTokenMs IS NOT NULL AND outputTokens>0 AND durationMs>firstTokenMs THEN outputTokens*1000.0/(durationMs-firstTokenMs) END AS tokensPerSecond FROM usage_requests${where} ORDER BY startedAt DESC,seq DESC LIMIT ? OFFSET ?`).all(...p.args,q.pageSize,offset);
  else{
   const groups=q.tab==='providers'?'providerId':'providerId,model';
   rows=db.prepare(`SELECT providerId,substr(MAX(printf('%020d',seq)||provider),21) AS provider,${q.tab==='models'?'model,':''}${agg},MAX(startedAt) AS lastAt FROM usage_requests${where} GROUP BY ${groups} ORDER BY requests DESC,providerId${q.tab==='models'?',model':''} LIMIT ? OFFSET ?`).all(...p.args,q.pageSize,offset).map(summarize);
  }
  const spanStart=q.start??counts.first??Date.now(),spanEnd=q.end??(counts.last??spanStart)+1,days=(spanEnd-spanStart)/86400000,bucket=days<=2?'hour':days>180?'month':'day';
  const format=bucket==='hour'?'%Y-%m-%dT%H:00':bucket==='month'?'%Y-%m':'%Y-%m-%d';
  const chartRows=db.prepare(`SELECT strftime('${format}',startedAt/1000,'unixepoch','localtime') AS label,COUNT(*) AS requests,SUM(totalTokens) AS tokens,COUNT(totalTokens) AS knownUsage FROM usage_requests${where} GROUP BY label ORDER BY label`).all(...p.args);
  const chart=fillChart(chartRows,spanStart,spanEnd,bucket);
  const opts=predicates(q,snapshot,{dimensions:false}),op=' WHERE '+opts.sql;
  const providers=db.prepare(`SELECT providerId AS id,substr(MAX(printf('%020d',seq)||provider),21) AS name FROM usage_requests${op} GROUP BY providerId ORDER BY name`).all(...opts.args);
  const models=db.prepare(`SELECT DISTINCT model FROM usage_requests${op}${q.provider?' AND providerId=?':''} ORDER BY model`).all(...opts.args,...(q.provider?[q.provider==='unrouted'?'':q.provider]:[])).map(r=>r.model);
  const statuses=db.prepare(`SELECT DISTINCT status FROM usage_requests${op} ORDER BY status`).all(...opts.args).map(r=>r.status);
  const all=db.prepare('SELECT COUNT(*) AS total,MIN(startedAt) AS first FROM usage_requests').get();
  return{summary,rows,chart,bucket,counts:{requests:summary.requests,providers:counts.providers,models:counts.models},totalRows,page,pageSize:q.pageSize,pageCount,snapshot,options:{providers,models,statuses},history:{total:all.total,first:all.first,retention:'all'},refreshedAt:new Date().toISOString()};
 }
 close(){if(!this.db)return;try{this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');}finally{this.db.close();this.db=null;}}
}
function fillChart(rows,start,end,bucket){
 const format=d=>{const y=d.getFullYear(),m=String(d.getMonth()+1).padStart(2,'0'),day=String(d.getDate()).padStart(2,'0');return bucket==='month'?`${y}-${m}`:bucket==='day'?`${y}-${m}-${day}`:`${y}-${m}-${day}T${String(d.getHours()).padStart(2,'0')}:00`;};
 const date=new Date(start);if(bucket==='hour')date.setMinutes(0,0,0);else{date.setHours(0,0,0,0);if(bucket==='month')date.setDate(1);}const map=new Map(rows.map(r=>[r.label,r])),result=[];
 for(let i=0;date.getTime()<end&&i<2400;i++){const label=format(date);if(!result.some(r=>r.label===label))result.push(map.get(label)||{label,requests:0,tokens:0,knownUsage:0});if(bucket==='hour')date.setTime(date.getTime()+3600000);else if(bucket==='day')date.setDate(date.getDate()+1);else date.setMonth(date.getMonth()+1);}
 // Very long histories aggregate by month above; never discard populated buckets.
 for(const r of rows)if(!result.some(b=>b.label===r.label))result.push(r);return result.sort((a,b)=>a.label.localeCompare(b.label));
}
